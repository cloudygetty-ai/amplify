// Web Audio wiring for live listening and file cleanup. No DOM access.
import { profileNoise, encodeWav, FFT_SIZE } from './dsp.js';
import { EQ_BANDS, effective } from './settings.js';

const WORKLET = new URL('./worklet.js', import.meta.url);
const ENGINE_KEYS = ['denoise', 'reduction', 'gate', 'gateDepth', 'leveler', 'maxLift', 'boost', 'ceiling'];
const pick = (e) => Object.fromEntries(ENGINE_KEYS.map((k) => [k, e[k]]));

function toneChain(ctx) {
  const hp = [0.54, 1.31].map((Q) => new BiquadFilterNode(ctx, { type: 'highpass', Q: 20 * Math.log10(Q) }));
  const eq = EQ_BANDS.map((frequency, i) => new BiquadFilterNode(ctx, {
    type: i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking',
    frequency: Math.min(frequency, ctx.sampleRate * 0.45), Q: 1.2,
  }));
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', Q: -3 });
  const nodes = [...hp, ...eq, lp];
  nodes.reduce((a, b) => (a.connect(b), b));
  return {
    input: nodes[0], output: lp,
    apply(e, at = 0) {
      const set = (param, v) => (at ? param.setTargetAtTime(v, at, 0.02) : (param.value = v));
      hp.forEach((n) => set(n.frequency, e.lowCutOn ? e.lowCut : 10));
      eq.forEach((n, i) => set(n.gain, e.eqOn ? e.eq[i] : 0));
      set(lp.frequency, Math.min(e.highCutOn ? e.highCut : 20000, ctx.sampleRate * 0.49));
    },
  };
}

const workletNode = (ctx, processorOptions) => new AudioWorkletNode(ctx, 'amplify', {
  numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', processorOptions,
});

export class LiveEngine {
  static async start(settings, { onStats, onLost }) {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      throw new Error('This browser can’t process live audio. Open Amplify over https in a current Safari, Chrome, Edge or Firefox.');
    }
    const self = new LiveEngine();
    // Create the context inside the tap, before any await, or iOS leaves it suspended.
    const ctx = self.ctx = new AudioContext({ latencyHint: 'interactive' });
    try {
      ctx.resume();
      if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
      const [stream] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: settings.device ? { ...audio, deviceId: { exact: settings.device } } : audio })
          .catch((err) => {
            if (settings.device && ['OverconstrainedError', 'NotFoundError'].includes(err.name)) return navigator.mediaDevices.getUserMedia({ audio });
            throw err;
          }).then((s) => (self.stream = s)),
        ctx.audioWorklet.addModule(WORKLET),
      ]);

      const src = ctx.createMediaStreamSource(stream);
      self.raw = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.5 });
      self.wet = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.5 });
      self.clean = new AnalyserNode(ctx, { fftSize: 4096 }); // before mute, for pitch
      self.tone = toneChain(ctx);
      self.dsp = workletNode(ctx, { params: pick(effective(settings)) });
      self.muteNode = new GainNode(ctx);
      self.speaker = new GainNode(ctx, { gain: 0 });
      self.tap = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 });

      src.connect(self.raw);
      src.connect(self.tone.input);
      self.tone.output.connect(self.dsp).connect(self.muteNode);
      self.dsp.connect(self.clean);
      self.muteNode.connect(self.wet);
      self.muteNode.connect(self.tap);
      self.muteNode.connect(self.speaker).connect(ctx.destination);

      self.dsp.port.onmessage = ({ data }) => onStats(data);
      self.dsp.onprocessorerror = () => onLost('The audio engine stopped unexpectedly. Engage again to restart it.');
      stream.getAudioTracks()[0].onended = () => onLost('The microphone was disconnected or taken by another app. Engage again to reconnect.');
      self.apply(settings);
      return self;
    } catch (err) { self.stop(); throw err; }
  }

  apply(settings) {
    const e = effective(settings), t = this.ctx.currentTime || 0.001;
    this.tone.apply(e, t);
    this.dsp.port.postMessage({ type: 'params', params: pick(e) });
    this.speaker.gain.setTargetAtTime(settings.listen ? (settings.volume / 100) ** 2 : 0, t, 0.03);
  }

  mute(on) { if (on !== this.muted) { this.muted = on; this.muteNode.gain.setTargetAtTime(on ? 0 : 1, this.ctx.currentTime, 0.03); } }
  recalibrate() { this.dsp.port.postMessage({ type: 'recalibrate' }); }

  get latencyMs() {
    const { ctx } = this;
    return 1000 * ((ctx.baseLatency || 0) + (ctx.outputLatency || 0) + FFT_SIZE / ctx.sampleRate + 0.003);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    if (this.dsp) this.dsp.port.onmessage = null;
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
  }
}

export const MAX_FILE_MIN = 30;

/** Runs a recording through the same chain. Returns WAV blobs so before and after compare like for like. */
export async function cleanFile(file, settings) {
  const probe = new OfflineAudioContext(1, 1, 48000);
  let audio;
  try { audio = await probe.decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error(`Your browser can’t read “${file.name}”. Try an M4A, MP3 or WAV file.`); }
  if (audio.duration > MAX_FILE_MIN * 60) throw new Error(`“${file.name}” is ${Math.round(audio.duration / 60)} minutes long. Trim it to ${MAX_FILE_MIN} minutes or less.`);

  const sr = audio.sampleRate, e = effective(settings);
  const toned = new OfflineAudioContext(1, audio.length, sr);
  const src1 = new AudioBufferSourceNode(toned, { buffer: audio });
  const mono = new GainNode(toned, { channelCount: 1, channelCountMode: 'explicit' });
  const tone = toneChain(toned);
  tone.apply(e);
  src1.connect(mono).connect(tone.input);
  tone.output.connect(toned.destination);
  src1.start();
  const mid = await toned.startRendering();

  // The engine sees the signal after the tone filters, so its noise profile must come from there too.
  const latency = FFT_SIZE + Math.max(1, Math.round(sr * 0.003));
  const out = new OfflineAudioContext(1, audio.length + latency, sr);
  await out.audioWorklet.addModule(WORKLET);
  const src2 = new AudioBufferSourceNode(out, { buffer: mid });
  src2.connect(workletNode(out, { offline: true, params: pick(e), noiseProfile: profileNoise(mid.getChannelData(0)) })).connect(out.destination);
  src2.start();
  const done = await out.startRendering();

  const before = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < d.length; i++) before[i] += d[i] / audio.numberOfChannels;
  }
  const wav = (s) => new Blob([encodeWav(s, sr)], { type: 'audio/wav' });
  return { cleaned: wav(done.getChannelData(0).subarray(latency)), original: wav(before), seconds: audio.duration };
}
