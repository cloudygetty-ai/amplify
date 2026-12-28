# AMPLIFY — Sentinel Audio Engine v7

> Real-time low-voice isolation in the browser. Pulls quiet speech out of fans, A/C and room noise, lifts it to a clear level, and keeps everything else down.

**[→ Open App](https://amplify-lac-three.vercel.app)**

## What's new in v7

- **Real spectral noise removal** — STFT (512 / 50% overlap, sqrt-Hann) with SPP-MMSE noise tracking (Gerkmann & Hendriks) and a log-MMSE gain with a speech-presence-weighted floor. Learns the room by itself in ~0.1 s and keeps tracking it; cleans noise *under* the words, not just between them.
- **Speech gate (VAD)** — speech-band presence + SNR + level, with hysteresis (+3 / −2 dB) and adjustable hold. Modes: **OFF**, **SOFT** (−18 dB between words), **HARD** (silent unless someone speaks).
- **Voice Lift (AGC)** — raises quiet voices toward −20 dBFS, up to +45 dB in ULTRA, and only adapts while someone is talking, so silence is never pumped up.
- **Compressor + 1.5 ms lookahead limiter** — even syllables, no clipping (−1 dBFS ceiling).
- **AudioWorklet** — the whole engine runs off the main thread (inline Blob, still a single file). Falls back to the same engine on a ScriptProcessor in old browsers.
- **Recorder** — records exactly what you hear (WebM/Opus, or M4A on Safari) with playback and download.
- **Video mode** uses the same engine offline: denoise + hard gate, then the clarity chain.
- **Self-test** — open `/?selftest` to render a synthetic noisy voice through the real worklet and print the numbers.

## Signal chain

```
mic → HP → 60 Hz notch → mud cut → mid scoop → presence ×2 → air → de-ess → LP
    → VOICE ENGINE [ denoise → VAD gate → voice lift → compressor → limiter ] → out / recorder
```

Total algorithmic delay ≈ 12 ms at 48 kHz (plus the device's own audio latency). Use headphones to avoid feedback.

## Tests

```
npm test
```

Runs the DSP core (extracted straight from `index.html`) against synthetic speech + pink noise + fan hum: perfect reconstruction with all stages off, SNR gain, gap attenuation, hard-gate silence, AGC lift, limiter ceiling, sample rates, speed.

## Stack

Pure HTML + Web Audio API + AudioWorklet. No framework, no build step, no runtime dependencies.

## Deploy

Static site on Vercel. Any push to `main` auto-deploys; branches get preview URLs.
