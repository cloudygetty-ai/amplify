import { LiveEngine, cleanFile } from './engine.js';
import { SourceClassifier } from './classifier.js';
import { Recorder } from './recorder.js';
import { Captions } from './captions.js';
import { Orb, drawScope } from './orb.js';
import { detectPitch, toNote } from './dsp.js';
import { PRESETS, SLIDERS, STAGES, EQ_BANDS, load, save } from './settings.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const press = (b, on) => b.setAttribute('aria-pressed', String(on));
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const s = load();
const orb = new Orb($('orb'));
const classifier = new SourceClassifier();
const pitchBuf = new Float32Array(4096), scopeBuf = new Float32Array(4096);
const mute = { voice: false, media: false };
let engine = null, starting = false, stats = null, floor = -60, recorder = null, timer = 0, raf = 0, lock = null, heardHowls = 0;

// ── Settings ─────────────────────────────────────────────────────
const commit = () => { engine?.apply(s); save(s); };
const fill = (i) => i.style.setProperty('--p', `${((i.value - i.min) / (i.max - i.min)) * 100}%`);

const sync = []; // each entry redraws one control from `s`
const syncAll = () => sync.forEach((f) => f());

function range(parent, label, opts, get, set, fmt, valueFirst) {
  const input = el('input', { type: 'range', ...opts }), out = el('output');
  const text = el('span', { textContent: label });
  parent.append(el('label', {}, ...(valueFirst ? [out, input, text] : [text, out, input])));
  const draw = () => { input.value = get(); out.textContent = fmt(get()); input.setAttribute('aria-valuetext', fmt(get())); fill(input); };
  input.addEventListener('input', () => { set(+input.value); draw(); commit(); });
  sync.push(draw);
}
const custom = () => { s.preset = ''; drawPresets(); };
for (const { key, label, min, max, step, fmt } of SLIDERS) {
  range($('sliders'), label, { min, max, step }, () => s[key], (v) => { s[key] = v; if (key in PRESETS.Studio) custom(); }, fmt);
}
EQ_BANDS.forEach((f, i) => range($('eq'), f >= 1000 ? `${f / 1000}k` : `${f}`, { min: -12, max: 12, step: 1 },
  () => s.eq[i], (v) => { s.eq[i] = v; custom(); }, (v) => (v > 0 ? `+${v}` : `${v}`), true));

for (const name of Object.keys(PRESETS)) {
  $('presets').append(el('button', { type: 'button', textContent: name, onclick: () => {
    Object.assign(s, structuredClone(PRESETS[name]), { preset: name }); syncAll(); commit();
  } }));
}
const drawPresets = () => [...$('presets').children].forEach((b) => press(b, b.textContent === s.preset));
sync.push(drawPresets);

for (const { key, label } of STAGES) {
  const b = el('button', { type: 'button', textContent: label, onclick: () => { s[key] = !s[key]; press(b, s[key]); commit(); } });
  $('stages').append(b); sync.push(() => press(b, s[key]));
}

const HINTS = {
  voice: 'Narrows to 100 Hz–4 kHz, where speech lives.',
  auto: 'Uses your tuning and estimates what it hears. TV speech can read as a voice.',
  media: 'Full range with gentle cleanup, for TV and music.',
};
sync.push(() => { [...$('source').children].forEach((b) => press(b, b.dataset.v === s.source)); $('sourceHint').textContent = HINTS[s.source]; });
$('source').onclick = ({ target }) => { if (target.dataset.v) { s.source = target.dataset.v; syncAll(); commit(); applyMute(); } };

for (const kind of ['voice', 'media']) {
  $(kind === 'voice' ? 'muteVoice' : 'muteMedia').onclick = () => {
    mute[kind] = !mute[kind];
    if (mute[kind]) mute[kind === 'voice' ? 'media' : 'voice'] = false;
    drawMute(); applyMute();
  };
}
const drawMute = () => { press($('muteVoice'), mute.voice); press($('muteMedia'), mute.media); };
function applyMute() {
  const now = s.source === 'auto' ? classifier.state.toLowerCase() : s.source;
  engine?.mute(!!mute[now]);
}

$('ultra').onclick = () => { s.ultra = !s.ultra; press($('ultra'), s.ultra); commit(); if (!engine) say(s.ultra ? 'Ultra is ready: up to 42 dB of lift.' : READY); };
sync.push(() => { press($('listen'), s.listen); $('listen').textContent = s.listen ? 'Sound on' : 'Sound off'; });
$('listen').onclick = () => { s.listen = !s.listen; syncAll(); commit(); };

// ── Messages ─────────────────────────────────────────────────────
const READY = 'Lifts quiet voices out of room noise.';
const say = (t) => { if ($('status').textContent !== t) $('status').textContent = t; };
let onDismiss = null;
function notice(text, bad = false, dismissed = null) {
  const n = $('notice');
  n.firstElementChild.textContent = text; n.classList.toggle('bad', bad); n.hidden = !text; onDismiss = dismissed;
}
$('notice').querySelector('button').onclick = () => { onDismiss?.(); notice(''); };

const MIC_ERRORS = {
  NotAllowedError: 'Amplify can’t use the microphone. Allow it for this site in your browser settings, then engage again.',
  NotFoundError: 'No microphone found. Connect one, then engage again.',
  NotReadableError: 'Another app is using the microphone. Close it, then engage again.',
};

// ── Engage ───────────────────────────────────────────────────────
async function engage() {
  if (starting) return;
  if (engine) return disengage();
  starting = true; notice(''); say('Opening the microphone');
  try {
    engine = await LiveEngine.start(s, { onStats, onLost: async (m) => { await disengage(); notice(m, true); } });
  } catch (err) {
    say(READY); notice(MIC_ERRORS[err.name] || err.message, true);
    return;
  } finally { starting = false; }
  floor = -60; heardHowls = 0; classifier.reset(); applyMute();
  engine.apply(s); // settings may have changed while the permission prompt was open
  engine.ctx.onstatechange = watchContext;
  live(true);
  timer = setInterval(analyse, 50);
  raf = requestAnimationFrame(frame);
  keepAwake(); listDevices();
  if (!s.headphonesOk) notice('Wear headphones. Through a speaker, the mic hears itself and can howl.', false, () => { s.headphonesOk = true; save(s); });
}

async function disengage() {
  if (!engine) return;
  const old = engine; engine = null; starting = true; // blocks a re-engage until teardown finishes
  clearInterval(timer); cancelAnimationFrame(raf);
  old.ctx.onstatechange = null;
  live(false);
  if (recorder) await finishRecording(); // before the stream dies, or the last second is lost
  old.stop(); stats = null; lock?.release().catch(() => {}); lock = null;
  orb.idle(); drawScope($('scope'), null);
  for (const id of ['sLift', 'sSnr', 'sPitch', 'sNote', 'sDelay']) $(id).textContent = '–';
  drawTraits(null); $('verdict').textContent = 'Not listening'; say(READY); notice('');
  starting = false;
}

function live(on) {
  $('engage').textContent = on ? 'Stop' : 'Engage'; press($('engage'), on);
  $('record').disabled = !on || !Recorder.supported(); $('relearn').disabled = !on;
  $('veil').classList.toggle('live', on);
}

const watchContext = () => {
  if (engine && engine.ctx.state !== 'running') notice('Audio was paused by your device. Tap anywhere to resume.');
  else if ($('notice').textContent.startsWith('Audio was paused')) notice('');
};
const wake = () => { if (engine && engine.ctx.state !== 'running') engine.ctx.resume().catch(() => {}); };
document.addEventListener('pointerdown', wake);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { wake(); if (engine) keepAwake(); } });
async function keepAwake() { try { lock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ } }

async function listDevices() {
  try {
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
    $('device').replaceChildren(new Option('Default', ''), ...mics.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId)));
    $('device').value = mics.some((d) => d.deviceId === s.device) ? s.device : '';
  } catch { /* the default mic still works */ }
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => engine && listDevices());
$('device').onchange = async () => { s.device = $('device').value; save(s); if (engine) { await disengage(); await engage(); } };
$('relearn').onclick = () => { engine?.recalibrate(); floor = -60; classifier.reset(); };
$('engage').onclick = engage;

// ── Live readouts ────────────────────────────────────────────────
function onStats(d) {
  stats = d;
  if (d.howls > heardHowls) { heardHowls = d.howls; notice('Feedback caught and turned down. Use headphones, or move the speaker away from the mic.'); }
}

const TRAITS = [['pauses', 'Pauses'], ['dynamics', 'Loud and soft'], ['melody', 'Pitch movement'], ['bass', 'Deep bass']];
const meters = Object.fromEntries(TRAITS.map(([k, label]) => {
  const m = el('meter', { min: 0, max: 1, value: 0 });
  $('traits').append(el('label', { textContent: label }, m));
  return [k, m];
}));
const drawTraits = (f) => TRAITS.forEach(([k]) => { meters[k].value = f ? f[k] : 0; });

const VERDICTS = { LISTENING: 'Listening', QUIET: 'Quiet', VOICE: 'Sounds like a voice', MEDIA: 'Sounds like TV or music', MIXED: 'Hard to tell' };
let spectrum, shown = 0, lastHz = 0;

function analyse() {
  if (!engine || !stats) return;
  const { raw, clean, ctx } = engine;
  if (stats.calibration < 1) { say('Learning the room. Stay quiet a moment.'); floor = stats.inDb; return; }

  clean.getFloatTimeDomainData(pitchBuf);
  const heard = stats.voice > 0.2 ? detectPitch(pitchBuf, ctx.sampleRate) : null;
  // Two readings in a row must agree; residual noise rarely repeats itself.
  const pitch = heard && Math.abs(heard.hz / lastHz - 1) < 0.12 ? heard : null;
  lastHz = heard?.hz ?? 0;
  spectrum ??= new Float32Array(raw.frequencyBinCount);
  raw.getFloatFrequencyData(spectrum);
  let bass = 0, rest = 1e-12;
  for (let k = 1, hz; (hz = (k * ctx.sampleRate) / raw.fftSize) < 4000 && k < spectrum.length; k++) {
    if (hz < 30) continue; // DC and handling rumble
    const p = 10 ** (spectrum[k] / 10); if (hz < 85) bass += p; else rest += p;
  }
  floor += (stats.inDb < floor ? 0.2 : 0.0005) * (stats.inDb - floor);
  const c = classifier.push({ rmsDb: stats.inDb, floorDb: floor, pitchHz: pitch?.hz, bassRatio: bass / (bass + rest) });
  applyMute();

  if (++shown % 4) return; // text at 5 Hz stays readable
  if (engine.muted) say('Muted');
  else if (stats.howling) say('Holding back feedback');
  else say(stats.speaking ? `Voice heard, lifted ${Math.round(stats.liftDb)} dB` : 'Listening for a voice');
  $('sLift').textContent = `${Math.round(stats.liftDb)} dB`;
  $('sSnr').textContent = `${Math.round(stats.snrDb)} dB`;
  $('sPitch').textContent = pitch ? `${Math.round(pitch.hz)} Hz` : '–';
  if (pitch) { const n = toNote(pitch.hz); $('sNote').textContent = `${n.name} ${n.cents > 0 ? '+' : ''}${n.cents}`; } else $('sNote').textContent = '–';
  $('sDelay').textContent = `${Math.round(engine.latencyMs)} ms`;
  $('verdict').textContent = s.source === 'auto' ? VERDICTS[c.state] : 'Locked by you';
  drawTraits(c.features);
  if (recorder) $('record').textContent = `Stop ${clock(recorder.seconds)}`;
}

function frame() {
  if (!engine) return;
  raf = requestAnimationFrame(frame);
  if (!$('veil').hidden) return;
  orb.draw({ raw: engine.raw, wet: engine.wet, voice: stats?.voice, calibration: stats?.calibration ?? 0, recording: !!recorder });
  drawScope($('scope'), engine.wet, scopeBuf);
}
addEventListener('resize', () => { if (!engine) { orb.idle(); drawScope($('scope'), null); } });

// ── Recordings ───────────────────────────────────────────────────
let unsaved = 0;
$('record').onclick = () => (recorder ? finishRecording() : startRecording());
function startRecording() {
  if (!engine) return;
  try { recorder = new Recorder(engine.tap.stream); }
  catch { notice('This browser couldn’t start a recording.', true); return; }
  press($('record'), true); $('record').textContent = 'Stop 0:00'; $('veil').classList.add('rec');
}
async function finishRecording() {
  const r = recorder; recorder = null;
  press($('record'), false); $('record').textContent = 'Record'; $('veil').classList.remove('rec');
  const take = await r.stop();
  if (take) addTake({ ...take, name: `Recording ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}` });
}

function addTake({ blob, original, seconds, ext, name }) {
  $('takesEmpty').hidden = true; unsaved++;
  const urls = [URL.createObjectURL(blob), original && URL.createObjectURL(original)];
  const audio = el('audio', { controls: true, preload: 'metadata', src: urls[0] });
  audio.setAttribute('aria-label', name);
  let fresh = true; const settled = () => { if (fresh) { fresh = false; unsaved--; } };
  const row = el('div', { className: 'row' });
  if (original) {
    const b = el('button', { type: 'button', textContent: 'Hear original', onclick: () => {
      const toOriginal = audio.src === urls[0], at = audio.currentTime, playing = !audio.paused;
      audio.src = urls[toOriginal ? 1 : 0]; audio.currentTime = at; if (playing) audio.play();
      b.textContent = toOriginal ? 'Hear cleaned' : 'Hear original'; press(b, toOriginal);
    } });
    row.append(b);
  }
  row.append(
    el('button', { type: 'button', textContent: 'Save', onclick: async () => { if (await saveFile(blob, `${name.replace(/[^\p{L}\p{N}]+/gu, '-')}.${ext}`)) settled(); } }),
    el('button', { type: 'button', textContent: 'Delete', onclick: () => {
      settled(); audio.pause(); item.remove(); urls.forEach((u) => u && URL.revokeObjectURL(u)); $('takesEmpty').hidden = !!$('takes').children.length;
    } }),
  );
  const item = el('li', {}, el('div', { className: 'take-name' }, el('span', { textContent: name }), el('span', { textContent: clock(seconds) })), audio, row);
  $('takes').prepend(item);
}

async function saveFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type.split(';')[0] });
  // On phones the share sheet is the only dependable way into Files or Voice Memos.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (err) { if (err.name === 'AbortError') return false; }
  }
  const a = el('a', { href: URL.createObjectURL(file), download: filename });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}
addEventListener('beforeunload', (e) => { if (recorder || unsaved > 0) e.preventDefault(); });

$('file').onchange = async () => {
  const file = $('file').files[0]; $('file').value = '';
  if (!file) return;
  const label = $('fileLabel'), text = label.querySelector('span');
  label.classList.add('busy'); $('file').disabled = true; text.textContent = 'Cleaning'; notice('');
  try {
    const { cleaned, original, seconds } = await cleanFile(file, s);
    addTake({ blob: cleaned, original, seconds, ext: 'wav', name: `${file.name.replace(/\.[^.]+$/, '')} cleaned` });
  } catch (err) { notice(err.message, true); $('notice').scrollIntoView({ block: 'center' }); }
  label.classList.remove('busy'); $('file').disabled = false; text.textContent = 'Clean up a file';
};

// ── Captions ─────────────────────────────────────────────────────
const lines = [];
const captions = new Captions({
  onLine(text) {
    lines.push({ at: new Date(), text });
    $('ccLines').append(el('li', { textContent: text }));
    if ($('ccLines').children.length > 200) $('ccLines').firstChild.remove();
    $('ccBox').scrollTop = $('ccBox').scrollHeight;
  },
  onInterim(t) { $('ccLive').textContent = t; $('ccBox').scrollTop = $('ccBox').scrollHeight; },
  onState(t, failed) { $('ccState').textContent = failed ? 'Off' : t; if (failed) { press($('captions'), false); notice(t, true); } },
});
$('captions').onclick = () => {
  if (!Captions.supported()) { notice('This browser has no speech recognition. Use Safari, Chrome or Edge for captions.', true); return; }
  if (captions.on) captions.stop(); else { $('ccPanel').hidden = false; captions.start(s.lang); }
  press($('captions'), captions.on);
};
$('ccLang').value = s.lang;
$('ccLang').onchange = () => { s.lang = $('ccLang').value; save(s); captions.setLang(s.lang); };
const transcript = () => lines.map((l) => `[${l.at.toLocaleTimeString()}] ${l.text}`).join('\n');
$('ccCopy').onclick = async ({ target }) => {
  if (!lines.length) return;
  try { await navigator.clipboard.writeText(transcript()); target.textContent = 'Copied'; setTimeout(() => { target.textContent = 'Copy'; }, 1200); }
  catch { notice('Copying was blocked. Use Save instead.', true); }
};
$('ccSave').onclick = () => lines.length && saveFile(new Blob([transcript()], { type: 'text/plain' }), 'amplify-captions.txt');
$('ccClear').onclick = () => { lines.length = 0; $('ccLines').replaceChildren(); $('ccLive').textContent = ''; };

// ── Views and keys ───────────────────────────────────────────────
$('compactBtn').onclick = () => press($('compactBtn'), document.body.classList.toggle('compact'));
function hide(on) { $('veil').hidden = !on; $('app').inert = on; (on ? $('unhide') : $('hideBtn')).focus(); }
$('hideBtn').onclick = () => hide(true);
$('unhide').onclick = () => hide(false);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hide($('veil').hidden); return; }
  if (e.target !== document.body || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const k = { ' ': 'engage', u: 'ultra', r: 'record', c: 'captions', s: 'listen' }[e.key.toLowerCase()];
  if (k) { e.preventDefault(); $(k).click(); }
});

syncAll(); drawScope($('scope'), null);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
