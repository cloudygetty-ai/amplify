const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const FATAL = {
  'not-allowed': 'Captions need speech recognition permission. Allow it in your browser settings.',
  'service-not-allowed': 'Speech recognition is turned off on this device. Turn on Siri or Dictation, then try again.',
  'language-not-supported': 'Your browser can’t caption this language. Pick another.',
  'audio-capture': 'Captions can’t reach the microphone while another app is using it.',
};

export class Captions {
  static supported() { return !!Speech; }

  constructor({ onLine, onInterim, onState }) { Object.assign(this, { onLine, onInterim, onState }); this.on = false; this.fails = 0; }

  start(lang) { this.lang = lang; this.on = true; this.fails = 0; this.open(); }

  setLang(lang) { this.lang = lang; if (this.on && this.rec) this.rec.abort(); } // onend reopens in the new language

  open() {
    const rec = this.rec = new Speech();
    rec.continuous = rec.interimResults = true;
    rec.lang = this.lang;
    rec.onstart = () => this.onState('Listening');
    rec.onresult = (e) => {
      this.fails = 0;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim();
        if (e.results[i].isFinal) { if (t) this.onLine(t); } else interim += `${t} `;
      }
      this.onInterim(interim.trim());
    };
    rec.onerror = (e) => {
      if (FATAL[e.error]) { this.on = false; this.onState(FATAL[e.error], true); }
      else if (e.error === 'network') this.fails++;
    };
    rec.onend = () => {
      if (!this.on || this.rec !== rec) return;
      if (this.fails > 5) { this.on = false; this.onState('Captions lost the speech service. Check your connection, then turn them on again.', true); return; }
      this.retry = setTimeout(() => this.on && this.open(), 250 * 2 ** this.fails); // browsers end sessions on their own
    };
    try { rec.start(); } catch { this.on = false; this.onState('Captions couldn’t start. Turn them on again.', true); }
  }

  stop() {
    this.on = false;
    clearTimeout(this.retry);
    try { this.rec?.stop(); } catch { /* already stopped */ }
    this.onInterim(''); this.onState('Off');
  }
}
