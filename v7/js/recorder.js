const TYPES = [['audio/mp4', 'm4a'], ['audio/webm;codecs=opus', 'webm'], ['audio/ogg;codecs=opus', 'ogg']];

export class Recorder {
  static supported() { return typeof MediaRecorder !== 'undefined'; }

  constructor(stream) {
    const [mimeType, ext] = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t)) || ['', 'audio'];
    this.ext = ext;
    this.chunks = [];
    this.rec = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 128000 });
    this.rec.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.done = new Promise((res) => {
      this.rec.onstop = () => res(this.chunks.length ? { blob: new Blob(this.chunks, { type: this.rec.mimeType }), seconds: this.length, ext: this.ext } : null);
    });
    this.started = performance.now();
    this.rec.start(1000); // chunked, so a crash or lost mic keeps what was captured
  }

  get seconds() { return (performance.now() - this.started) / 1000; }

  stop() {
    this.length ??= this.seconds;
    if (this.rec.state !== 'inactive') this.rec.stop();
    return this.done;
  }
}
