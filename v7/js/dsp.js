// Pure DSP. No Web Audio or DOM access, so it runs in the worklet, the page and Node tests.

export const db2lin = (db) => 10 ** (db / 20);
export const lin2db = (v) => 20 * Math.log10(Math.max(v, 1e-9));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ── FFT ──────────────────────────────────────────────────────────
export class FFT {
  constructor(n) {
    if (n < 2 || n & (n - 1)) throw new Error('FFT size must be a power of two');
    this.n = n;
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  forward(re, im) {
    const { n, cos, sin, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tr = re[l] * cos[k] + im[l] * sin[k];
          const ti = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tr; im[l] = im[j] - ti;
          re[j] += tr; im[j] += ti;
        }
      }
    }
  }

  // Swapping re/im turns the forward transform into the inverse.
  inverse(re, im) {
    this.forward(im, re);
    for (let i = 0; i < this.n; i++) { re[i] /= this.n; im[i] /= this.n; }
  }
}

// ── Voice engine ─────────────────────────────────────────────────
export const FFT_SIZE = 1024;
export const HOP = 256;

export const DEFAULTS = Object.freeze({
  denoise: true,      // spectral noise removal on/off
  reduction: 18,      // dB removed from bins judged to be noise
  gate: true,         // duck between phrases
  gateDepth: 12,      // dB of extra duck between phrases
  leveler: true,      // automatic lift of quiet speech
  maxLift: 24,        // dB the leveler may add
  target: -20,        // dBFS speech level the leveler aims for
  boost: 0,           // dB fixed gain after the leveler
  ceiling: -6,        // dBFS hard output limit
  howlGuard: true,    // duck on acoustic feedback
});

const window_ = (() => {
  const w = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) w[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE));
  return w;
})();
const VOICE_ON = 0.195; // slice presence in pure noise stays under this 99% of the time
const OLA_SCALE = (2 * HOP) / FFT_SIZE; // sqrt-Hann squared, 75% overlap, sums to 2

/**
 * Denoise → gate → leveler → boost → howl guard → look-ahead limiter.
 *
 * Noise tracking is the speech-presence-probability estimator (Gerkmann & Hendriks, 2012);
 * suppression is a decision-directed Wiener gain. The same presence probability drives the
 * gate and leveler, so room noise is never "lifted" the way a plain compressor lifts it.
 */
export class VoiceEngine {
  constructor(sampleRate, params = {}, noiseProfile = null) {
    this.sr = sampleRate;
    this.p = { ...DEFAULTS, ...params };
    this.fft = new FFT(FFT_SIZE);
    this.bins = FFT_SIZE / 2 + 1;
    const hopSec = HOP / sampleRate;
    this.hopSec = hopSec;

    this.in = new Float32Array(FFT_SIZE);
    this.ola = new Float32Array(FFT_SIZE);
    this.outHop = new Float32Array(HOP);
    this.fill = 0;
    this.re = new Float32Array(FFT_SIZE);
    this.im = new Float32Array(FFT_SIZE);

    this.noise = new Float32Array(this.bins);
    this.prevClean = new Float32Array(this.bins);
    this.presence = new Float32Array(this.bins);
    this.aNoise = 0.8 ** (hopSec / 0.016);
    this.aPresence = 0.9 ** (hopSec / 0.016);
    this.aDD = 0.98 ** (hopSec / 0.008);
    this.bandLo = Math.max(1, Math.round((120 * FFT_SIZE) / sampleRate));
    this.subBins = Math.max(4, Math.round((400 * FFT_SIZE) / sampleRate));
    this.bandHi = Math.min(this.bins - 1, Math.round((4000 * FFT_SIZE) / sampleRate));

    this.voice = 0;         // smoothed 0..1 voice presence
    this.hang = 0;
    this.silentSec = 0;
    this.level = 0;         // speech envelope (power)
    this.liftDb = 0;
    this.gateDb = 0;
    this.gain = 1;          // applied hop gain, interpolated per sample
    this.inPow = 0; this.outPeak = 0; this.snrDb = 0;

    this.look = Math.max(1, Math.round(sampleRate * 0.003));
    this.delay = new Float32Array(this.look);
    this.dPos = 0;
    this.env = 1;
    this.relCoef = 1 - Math.exp(-1 / (sampleRate * 0.08));
    this.peakHold = 0; this.holdLeft = 0;

    this.howlBin = -1; this.howlSec = 0; this.howlDb = 0; this.howls = 0;
    this.recalibrate(noiseProfile);
  }

  get latency() { return FFT_SIZE + this.look; }

  set(params) {
    for (const k of Object.keys(params)) if (k in this.p) this.p[k] = params[k];
  }

  /** Learn the room again, or adopt a known noise power spectrum. */
  recalibrate(profile = null) {
    this.prevClean.fill(0); this.presence.fill(0);
    this.calNeed = Math.round(1.5 / this.hopSec);
    this.calSeen = 0;
    if (profile) { this.noise.set(profile); this.calSeen = this.calNeed; }
    else this.noise.fill(0);
  }

  get calibration() { return Math.min(1, this.calSeen / this.calNeed); }

  process(input, output) {
    for (let i = 0; i < output.length; i++) {
      const x = input ? input[i] : 0;
      this.in[FFT_SIZE - HOP + this.fill] = Number.isFinite(x) ? x : 0;
      output[i] = this.limit(this.outHop[this.fill]);
      if (++this.fill === HOP) { this.fill = 0; this.frame(); }
    }
  }

  frame() {
    const { re, im, bins, noise, prevClean, presence, p } = this;
    let hopPow = 0;
    for (let i = FFT_SIZE - HOP; i < FFT_SIZE; i++) hopPow += this.in[i] ** 2;
    this.inPow = hopPow / HOP;

    for (let i = 0; i < FFT_SIZE; i++) { re[i] = this.in[i] * window_[i]; im[i] = 0; }
    this.fft.forward(re, im);

    const calibrating = this.calSeen < this.calNeed;
    const floor = p.denoise ? db2lin(-p.reduction) : 1;
    const XI1 = 31.6; // 15 dB prior SNR under "speech present"
    let sub = 0, subN = 0, sig = 0, noi = 0, best = 0, second = 0, bestSnr = 0, bandMax = 0, bandSum = 0, maxBin = -1;

    for (let k = 0; k < bins; k++) {
      const pow = re[k] * re[k] + im[k] * im[k] + 1e-12;

      if (calibrating) {
        // Real rooms are rarely silent on cue: track a mean, but refuse sudden jumps (someone speaking).
        const n = this.calSeen;
        const capped = n > 12 ? Math.min(pow, noise[k] * 6) : pow;
        noise[k] += (capped - noise[k]) / (n + 1);
      } else {
        const post = pow / (noise[k] + 1e-12);
        let pr = 1 / (1 + (1 + XI1) * Math.exp(-Math.min(60, (post * XI1) / (1 + XI1))));
        presence[k] = this.aPresence * presence[k] + (1 - this.aPresence) * pr;
        if (presence[k] > 0.99) pr = Math.min(pr, 0.99); // avoids deadlock after a level step
        const est = pr * noise[k] + (1 - pr) * pow;
        noise[k] = this.aNoise * noise[k] + (1 - this.aNoise) * est;
      }

      const nk = noise[k] + 1e-12;
      const post = pow / nk;
      const xi = this.aDD * (prevClean[k] / nk) + (1 - this.aDD) * Math.max(post - 1, 0);
      const w = xi / (1 + xi);
      prevClean[k] = w * w * pow;
      const g = Math.max(w, floor);
      re[k] *= g; im[k] *= g;
      if (k > 0 && k < bins - 1) { re[FFT_SIZE - k] = re[k]; im[FFT_SIZE - k] = -im[k]; }

      if (k >= this.bandLo && k <= this.bandHi) {
        sub += presence[k]; sig += pow; noi += noise[k];
        // Quiet speech pokes out of the noise in only a few places, so judge ~400 Hz slices, not the whole band.
        if (++subN === this.subBins || k === this.bandHi) {
          const m = sub / subN;
          if (m > best) { second = best; best = m; } else if (m > second) second = m;
          bestSnr = Math.max(bestSnr, sig / (noi + 1e-12));
          sub = sig = noi = subN = 0;
        }
      }
      if (k > 1) { bandSum += pow; if (pow > bandMax) { bandMax = pow; maxBin = k; } }
    }
    if (calibrating) this.calSeen++;

    this.updateVoice((best + second) / 2, bestSnr, calibrating);
    this.updateHowl(maxBin, bandMax / (bandSum + 1e-12));

    this.fft.inverse(re, im);
    let clean = 0;
    for (let i = 0; i < FFT_SIZE; i++) this.ola[i] += re[i] * window_[i] * OLA_SCALE;
    for (let i = 0; i < HOP; i++) clean += this.ola[i] ** 2;

    const target = this.nextGain(clean / HOP);
    for (let i = 0; i < HOP; i++) {
      this.outHop[i] = this.ola[i] * (this.gain + ((target - this.gain) * (i + 1)) / HOP);
    }
    this.gain = target;
    this.ola.copyWithin(0, HOP); this.ola.fill(0, FFT_SIZE - HOP);
    this.in.copyWithin(0, HOP);
  }

  updateVoice(presence, snrRatio, calibrating) {
    const snr = 10 * Math.log10(snrRatio + 1e-3);
    this.snrDb += 0.1 * (Math.max(0, snr) - this.snrDb);
    this.rawPresence = presence;
    const raw = calibrating ? 0 : clamp((presence - VOICE_ON) / 0.08, 0, 1);
    const a = raw > this.voice ? 0.35 : 0.06;
    this.voice += a * (raw - this.voice);
    if (this.voice > 0.35) this.hang = 0.25;
    else this.hang = Math.max(0, this.hang - this.hopSec);
  }

  get speaking() { return this.hang > 0; }

  nextGain(cleanPow) {
    const { p, hopSec } = this;
    if (this.speaking && this.voice > 0.35) {
      const a = 1 - Math.exp(-hopSec / (cleanPow > this.level ? 0.02 : 0.4));
      this.level += a * (cleanPow - this.level);
    }
    this.silentSec = this.speaking ? 0 : this.silentSec + hopSec;
    if (p.leveler) {
      if (this.speaking) {
        const want = clamp(p.target - 10 * Math.log10(this.level + 1e-10), 0, p.maxLift);
        const tau = want < this.liftDb ? 0.03 : 0.35; // drop fast, rise slowly
        this.liftDb += (1 - Math.exp(-hopSec / tau)) * (want - this.liftDb);
      } else if (this.silentSec > 1.5) this.liftDb *= Math.exp(-hopSec / 2.5); // do not sit on high gain in an empty room
    } else this.liftDb += (1 - Math.exp(-hopSec / 0.05)) * (0 - this.liftDb);

    const wantGate = p.gate && !this.speaking && this.calibration >= 1 ? -p.gateDepth : 0;
    this.gateDb += (1 - Math.exp(-hopSec / (wantGate < this.gateDb ? 0.12 : 0.01))) * (wantGate - this.gateDb);
    return db2lin(this.liftDb + this.gateDb + p.boost + this.howlDb);
  }

  // Feedback is a loud, near-pure tone that stays on one bin. Voices spread across harmonics and move.
  updateHowl(bin, purity) {
    const tonal = purity > 0.45 && this.outPeak > db2lin(this.p.ceiling - 12);
    if (this.p.howlGuard && tonal && Math.abs(bin - this.howlBin) <= 1) this.howlSec += this.hopSec;
    else this.howlSec = 0;
    this.howlBin = bin;
    if (this.howlSec > 0.35) {
      this.howlDb = -30; this.howlSec = 0; this.howls++;
    } else this.howlDb = Math.min(0, this.howlDb + this.hopSec * 12);
    this.outPeak *= 0.9;
  }

  // The held peak covers the look-ahead, so the output cannot pass the ceiling.
  limit(x) {
    const ceil = db2lin(this.p.ceiling);
    const a = Math.abs(x);
    if (a >= this.peakHold) { this.peakHold = a; this.holdLeft = this.look + 1; }
    else if (--this.holdLeft <= 0) this.peakHold = Math.max(a, this.peakHold * 0.999);
    const want = this.peakHold > ceil ? ceil / this.peakHold : 1;
    this.env += (want < this.env ? 5 / this.look : this.relCoef) * (want - this.env);
    const y = clamp(this.delay[this.dPos] * this.env, -ceil, ceil);
    this.delay[this.dPos] = x;
    this.dPos = (this.dPos + 1) % this.look;
    const m = Math.abs(y);
    if (m > this.outPeak) this.outPeak = m;
    return y;
  }

  stats() {
    return {
      voice: this.voice, speaking: this.speaking, liftDb: this.liftDb, gateDb: this.gateDb,
      snrDb: this.snrDb, inDb: 10 * Math.log10(this.inPow + 1e-10), calibration: this.calibration,
      howls: this.howls, howling: this.howlDb < -3,
    };
  }
}

/**
 * Noise profile for a recording: per-bin mean over its quietest 10% of frames.
 * Files often open mid-sentence, so "the first 1.5 s is room tone" does not hold for them.
 */
export function profileNoise(samples) {
  const fft = new FFT(FFT_SIZE), bins = FFT_SIZE / 2 + 1;
  const frames = [];
  for (let o = 0; o + FFT_SIZE <= samples.length; o += FFT_SIZE) {
    let e = 0;
    for (let i = 0; i < FFT_SIZE; i++) e += samples[o + i] ** 2;
    if (e > 1e-9) frames.push([e, o]); // digital silence says nothing about the room
  }
  if (frames.length < 10) return null;
  frames.sort((a, b) => a[0] - b[0]);
  const take = Math.max(5, Math.floor(frames.length * 0.1));
  const out = new Float32Array(bins), re = new Float32Array(FFT_SIZE), im = new Float32Array(FFT_SIZE);
  for (let f = 0; f < take; f++) {
    for (let i = 0; i < FFT_SIZE; i++) { re[i] = samples[frames[f][1] + i] * window_[i]; im[i] = 0; }
    fft.forward(re, im);
    for (let k = 0; k < bins; k++) out[k] += (re[k] ** 2 + im[k] ** 2) / take;
  }
  return out;
}

// ── Pitch (McLeod) ───────────────────────────────────────────────
const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

// Low-pass and thin out to about 12 kHz first: harmonics and hiss above ~1 kHz only blur the period.
function forPitch(buf, sampleRate) {
  const f = Math.max(1, Math.floor(sampleRate / 12000)), out = new Float32Array(Math.floor(buf.length / f));
  const a = 1 - Math.exp((-2 * Math.PI * 700) / sampleRate);
  let y1 = 0, y2 = 0;
  for (let i = 0; i < out.length * f; i++) {
    y1 += a * (buf[i] - y1); y2 += a * (y1 - y2);
    if (i % f === f - 1) out[(i / f) | 0] = y2;
  }
  return [out, sampleRate / f];
}

export function detectPitch(input, inputRate, minHz = 60, maxHz = 400, minClarity = 0.75) {
  const [buf, sampleRate] = forPitch(input, inputRate);
  const n = buf.length;
  let pow = 0;
  for (let i = 0; i < n; i++) pow += buf[i] ** 2;
  if (pow / n < 1e-7) return null;
  const lo = Math.floor(sampleRate / maxHz), hi = Math.min(Math.ceil(sampleRate / minHz), (n >> 1) + (n >> 2));
  const nsdf = new Float32Array(hi + 2);
  for (let t = lo - 1; t <= hi + 1; t++) {
    let ac = 0, m = 0;
    for (let i = 0; i + t < n; i++) { ac += buf[i] * buf[i + t]; m += buf[i] ** 2 + buf[i + t] ** 2; }
    nsdf[t] = m > 0 ? (2 * ac) / m : 0;
  }
  let best = 0;
  for (let t = lo; t <= hi; t++) if (nsdf[t] > nsdf[t - 1] && nsdf[t] >= nsdf[t + 1]) best = Math.max(best, nsdf[t]);
  if (best < minClarity) return null;
  for (let t = lo; t <= hi; t++) {
    const a = nsdf[t - 1], b = nsdf[t], c = nsdf[t + 1];
    if (b > a && b >= c && b >= best * 0.9) { // first strong peak avoids octave-down errors
      const d = a - 2 * b + c;
      return { hz: sampleRate / (t + (d ? (0.5 * (a - c)) / d : 0)), clarity: Math.min(1, b) };
    }
  }
  return null;
}

export function toNote(hz) {
  const midi = 69 + 12 * Math.log2(hz / 440), near = Math.round(midi);
  return { name: NOTES[((near % 12) + 12) % 12] + (Math.floor(near / 12) - 1), cents: Math.round((midi - near) * 100) };
}

// ── WAV ──────────────────────────────────────────────────────────
export function encodeWav(samples, sampleRate) {
  const v = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, clamp(samples[i], -1, 1) * 32767, true);
  return v.buffer;
}
