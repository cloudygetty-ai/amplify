// The ring reads clockwise from the top, 80 Hz to 8 kHz. Inner strokes: what the mic hears. Outer: what you hear.
const N = 96, LO = 80, HI = 8000;

export class Orb {
  constructor(canvas) {
    this.c = canvas; this.g = canvas.getContext('2d');
    this.a = new Float32Array(N); this.b = new Float32Array(N);
    this.idle();
  }

  fit() {
    const r = Math.min(3, devicePixelRatio || 1), s = Math.round(this.c.clientWidth * r);
    if (s && this.c.width !== s) this.c.width = this.c.height = s;
    return s;
  }

  read(node, into) {
    this.buf ??= new Float32Array(node.frequencyBinCount);
    node.getFloatFrequencyData(this.buf);
    const hz = node.context.sampleRate / node.fftSize;
    for (let i = 0; i < N; i++) {
      const lo = Math.floor((LO * (HI / LO) ** (i / N)) / hz), hi = Math.max(lo + 1, Math.ceil((LO * (HI / LO) ** ((i + 1) / N)) / hz));
      let m = -120;
      for (let k = lo; k < hi && k < this.buf.length; k++) m = Math.max(m, this.buf[k]);
      const v = Math.min(1, Math.max(0, (m + 95) / 70));
      into[i] += (v > into[i] ? 0.6 : 0.18) * (v - into[i]);
    }
  }

  draw({ raw, wet, voice = 0, calibration = 1, recording = false }) {
    this.read(raw, this.a); this.read(wet, this.b);
    this.paint(voice, calibration, recording);
  }

  idle() { this.a.fill(0); this.b.fill(0); this.paint(0, 1, false); }

  paint(voice, calibration, recording) {
    const s = this.fit(); if (!s) return;
    const g = this.g, c = s / 2, R = s * 0.355;
    g.clearRect(0, 0, s, s);
    const halo = g.createRadialGradient(c, c, R * 0.5, c, c, R * 1.38);
    halo.addColorStop(0, `rgba(200,157,76,${0.05 + voice * 0.3})`); halo.addColorStop(1, 'rgba(200,157,76,0)');
    g.fillStyle = halo; g.fillRect(0, 0, s, s);

    g.lineCap = 'round'; g.lineWidth = s * 0.0065;
    const strokes = (arr, r0, dir, color) => {
      g.strokeStyle = color; g.beginPath();
      for (let i = 0; i < N; i++) {
        const t = ((i + 0.5) / N) * Math.PI * 2 - Math.PI / 2, r1 = r0 + dir * s * (0.006 + arr[i] * 0.105);
        g.moveTo(c + Math.cos(t) * r0, c + Math.sin(t) * r0); g.lineTo(c + Math.cos(t) * r1, c + Math.sin(t) * r1);
      }
      g.stroke();
    };
    strokes(this.a, R - s * 0.012, -1, '#9079d6');
    strokes(this.b, R + s * 0.012, 1, '#e0b968');

    g.lineWidth = s * 0.004;
    g.strokeStyle = recording ? '#e2604a' : 'rgba(200,157,76,.55)';
    g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.stroke();
    if (calibration < 1) {
      g.lineWidth = s * 0.012; g.strokeStyle = '#f0e6d0';
      g.beginPath(); g.arc(c, c, R, -Math.PI / 2, -Math.PI / 2 + calibration * Math.PI * 2); g.stroke();
    }
  }
}

export function drawScope(canvas, node, buf) {
  const g = canvas.getContext('2d'), r = Math.min(2, devicePixelRatio || 1);
  const w = Math.round(canvas.clientWidth * r), h = Math.round(canvas.clientHeight * r);
  if (!w) return;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  g.clearRect(0, 0, w, h);
  g.strokeStyle = '#e0b968'; g.lineWidth = 1.5 * r; g.beginPath();
  if (node) {
    node.getFloatTimeDomainData(buf);
    const span = buf.length >> 1;
    let o = 1; while (o < span && !(buf[o - 1] <= 0 && buf[o] > 0)) o++; // rising zero crossing holds the trace still
    if (o === span) o = 0;
    for (let i = 0; i < span; i++) g.lineTo((i / span) * w, h / 2 - Math.max(-1, Math.min(1, buf[o + i] * 2.5)) * h * 0.46);
  } else { g.moveTo(0, h / 2); g.lineTo(w, h / 2); }
  g.stroke();
}
