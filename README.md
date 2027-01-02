# Amplify

> Real-time low-voice isolation in the browser. Pulls quiet speech out of fans, A/C and room noise, lifts it to a clear level, and keeps everything else down.

**[→ Open App](https://amplify-lac-three.vercel.app)**

## What's new in v7

- **Real spectral noise removal** — STFT (1024 / 75% overlap, sqrt-Hann) with SPP-MMSE noise tracking (Gerkmann & Hendriks) and a decision-directed Wiener gain. Learns the room by itself in ~0.5 s and keeps tracking it; cleans noise *under* the words, not just between them.
- **Speech gate (VAD)** — looks for speech in ~400 Hz slices instead of the whole band, so quiet voices near the noise floor still open it. Adjustable hold. Modes: **OFF**, **SOFT** (−9 dB between words), **HARD** (silent unless someone speaks).
- **Voice Lift (AGC)** — raises quiet voices toward −20 dBFS, up to +45 dB in ULTRA, and only adapts while someone is talking, so silence is never pumped up.
- **Compressor + 1.5 ms lookahead limiter** — even syllables, no clipping. The ceiling is −6 dBFS (−3 in ULTRA), to protect ears on headphones.
- **Feedback guard** — ducks 30 dB when one pure tone holds, which is what a howl looks like.
- **AudioWorklet** — the whole engine runs off the main thread (inline Blob, still a single file). Falls back to the same engine on a ScriptProcessor in old browsers.
- **Recorder** — records exactly what you hear (WebM/Opus, or M4A on Safari) with playback and download.
- **Video mode** uses the same engine offline: denoise + hard gate, then the clarity chain.
- **Self-test** — open `/?selftest` to render a synthetic noisy voice through the real worklet and print the numbers.

## Screen

One main screen: tap the owl to start or stop, say what you're listening to, record, caption, or fix a video. Everything technical sits under **Tweak the sound** and **Nerd stats**. Copy is plain and casual; keep it that way.

## Signal chain

```
mic → HP → 60 Hz notch → mud cut → mid scoop → presence ×2 → air → de-ess → LP
    → VOICE ENGINE [ denoise → VAD gate → voice lift → compressor → limiter ] → out / recorder
```

Total algorithmic delay ≈ 23 ms at 48 kHz (plus the device's own audio latency). Use headphones to avoid feedback.

## Tests

```
npm test
```

Runs the DSP core (extracted straight from `index.html`) against synthetic speech + pink noise + fan hum: perfect reconstruction with all stages off, SNR gain, gap attenuation, hard-gate silence, AGC lift, limiter ceiling, sample rates, speed. `tests/speech.test.mjs` adds a synthesized voice at four noise levels and fails if the gate cuts quiet speech.

## Stack

Pure HTML + Web Audio API + AudioWorklet. No framework, no build step, no runtime dependencies.

## Deploy

Static site on Vercel. Any push to `main` auto-deploys; branches get preview URLs.
