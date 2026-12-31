// Live voice vs. speaker/broadcast estimate. A heuristic, not a trained model: a TV newsreader is still
// a human voice, so this leans on what broadcast processing does to a signal (few gaps, flat level, bass).

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const RATE = 20;                 // frames per second the caller must feed
const WINDOW = RATE * 6;         // 6 s of history
const WARMUP = RATE * 3;

export class SourceClassifier {
  constructor() { this.reset(); }

  reset() { this.rms = []; this.pitch = []; this.bass = []; this.score = 0.6; this.state = 'LISTENING'; }

  /** frame: { rmsDb, floorDb, pitchHz|null, bassRatio 0..1 } at 20 Hz */
  push({ rmsDb, floorDb, pitchHz, bassRatio }) {
    const add = (a, v) => { a.push(v); if (a.length > WINDOW) a.shift(); };
    add(this.rms, rmsDb); add(this.pitch, pitchHz || 0); add(this.bass, bassRatio);

    const loud = this.rms.filter((d) => d > floorDb + 6);
    const active = loud.length / this.rms.length;
    if (loud.length < RATE) {
      this.state = this.rms.length < WARMUP ? 'LISTENING' : 'QUIET';
      return this.result(0, active, 0, 0, 0);
    }
    const sorted = [...this.rms].sort((a, b) => a - b);
    const range = sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.1)];
    const voiced = this.pitch.filter((h) => h > 0);
    const semis = voiced.map((h) => 12 * Math.log2(h / 100));
    const m = mean(semis);
    const wobble = Math.sqrt(mean(semis.map((s) => (s - m) ** 2)));

    const pauses = clamp01((1 - active) / 0.35);
    const dynamics = clamp01((range - 6) / 18);
    const melody = voiced.length > 8 ? clamp01(wobble / 2) * clamp01((14 - wobble) / 6) : 0;
    const bass = clamp01((mean(this.bass) - 0.1) / 0.4);
    const raw = 0.32 * pauses + 0.3 * dynamics + 0.22 * melody + 0.16 * (1 - bass);

    this.score += 0.06 * (raw - this.score);
    if (this.rms.length < WARMUP) this.state = 'LISTENING';
    // Separate enter/leave thresholds stop the verdict, and any mute tied to it, from flapping.
    else if (this.state === 'VOICE' ? this.score > 0.47 : this.score > 0.55) this.state = 'VOICE';
    else if (this.state === 'MEDIA' ? this.score < 0.45 : this.score < 0.37) this.state = 'MEDIA';
    else this.state = 'MIXED';
    return this.result(pauses, active, dynamics, melody, bass);
  }

  result(pauses, active, dynamics, melody, bass) {
    return { state: this.state, score: this.score, features: { pauses, dynamics, melody, bass } };
  }
}
