export const EQ_BANDS = [125, 250, 500, 1000, 2000, 3200, 5000, 8000];

const base = { reduction: 18, maxLift: 24, gateDepth: 9, boost: 0, lowCut: 80, highCut: 7000, eq: [0, 0, 0, 0, 0, 0, 0, 0] };

export const PRESETS = {
  'Low voice':  { ...base, highCut: 6000, eq: [0, 0, -1, 0, 2, 3, 2, 0] },
  'Whisper':    { ...base, reduction: 14, maxLift: 32, gateDepth: 5, lowCut: 140, highCut: 8000, eq: [-6, -3, 0, 1, 3, 4, 3, 1] },
  'Conference': { ...base, maxLift: 18, gateDepth: 12, lowCut: 120, eq: [-3, -2, -1, 0, 2, 2, 1, 0] },
  'Studio':     { ...base, reduction: 10, maxLift: 9, gateDepth: 6, lowCut: 60, highCut: 16000 },
  'Distance':   { ...base, reduction: 22, maxLift: 34, gateDepth: 6, lowCut: 150, highCut: 5000, eq: [-6, -4, -2, 0, 3, 5, 3, 0] },
};

const db = (v) => `${v > 0 ? '+' : ''}${v} dB`;
const hz = (v) => (v >= 1000 ? `${+(v / 1000).toFixed(1)} kHz` : `${v} Hz`);

export const SLIDERS = [
  { key: 'maxLift',   label: 'Most lift',      min: 0,    max: 42,    step: 1,   fmt: db },
  { key: 'reduction', label: 'Noise removal',  min: 0,    max: 36,    step: 1,   fmt: (v) => `${v} dB` },
  { key: 'gateDepth', label: 'Hush between phrases', min: 0, max: 30, step: 1,   fmt: (v) => `${v} dB` },
  { key: 'boost',     label: 'Extra gain',     min: -12,  max: 20,    step: 1,   fmt: db },
  { key: 'lowCut',    label: 'Low cut',        min: 40,   max: 400,   step: 10,  fmt: hz },
  { key: 'highCut',   label: 'High cut',       min: 2000, max: 16000, step: 100, fmt: hz },
  { key: 'ceiling',   label: 'Loudest output', min: -24,  max: -1,    step: 1,   fmt: db },
  { key: 'volume',    label: 'Volume',         min: 0,    max: 100,   step: 1,   fmt: (v) => `${v}%` },
];

export const STAGES = [
  { key: 'lowCutOn',  label: 'Low cut' },
  { key: 'eqOn',      label: 'Equalizer' },
  { key: 'highCutOn', label: 'High cut' },
  { key: 'denoise',   label: 'Noise removal' },
  { key: 'gate',      label: 'Hush' },
  { key: 'leveler',   label: 'Lift' },
];

export const DEFAULT_SETTINGS = {
  preset: 'Low voice', ...PRESETS['Low voice'],
  ceiling: -6, volume: 100, ultra: false, listen: true, source: 'auto',
  lowCutOn: true, eqOn: true, highCutOn: true, denoise: true, gate: true, leveler: true,
  device: '', lang: 'en-US', headphonesOk: false,
};

// A source lock narrows or widens the band without overwriting the user's own sliders.
export function effective(s) {
  const e = { ...s };
  if (s.source === 'voice') { e.lowCut = Math.max(s.lowCut, 100); e.highCut = Math.min(s.highCut, 4000); }
  if (s.source === 'media') { e.lowCut = 60; e.highCut = 14000; e.reduction = Math.min(s.reduction, 8); e.maxLift = Math.min(s.maxLift, 12); e.gateDepth = Math.min(s.gateDepth, 4); }
  if (s.ultra) { e.maxLift = 42; e.leveler = true; e.reduction = Math.max(e.reduction, 24); }
  return e;
}

const KEY = 'amplify.v7';

export function load() {
  const out = structuredClone(DEFAULT_SETTINGS);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const k of Object.keys(out)) if (typeof saved[k] === typeof out[k]) out[k] = saved[k];
    if (!Array.isArray(out.eq) || out.eq.length !== EQ_BANDS.length || !out.eq.every(Number.isFinite)) out.eq = [...DEFAULT_SETTINGS.eq];
    if (!['auto', 'voice', 'media'].includes(out.source)) out.source = 'auto';
  } catch { return structuredClone(DEFAULT_SETTINGS); }
  out.ultra = false; // never start a session at extreme gain
  return out;
}

let timer;
export function save(s) {
  clearTimeout(timer);
  timer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ } }, 200);
}
