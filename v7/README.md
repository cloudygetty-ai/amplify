# Amplify

Lifts quiet voices out of room noise, live in the browser. Record what you hear, caption it, or clean up an existing file.

Served at `/v7/`, beside the current app. Has no video extractor yet; that stays in the root app.

No framework, build step or dependencies. Audio is processed on the device; only captions use a remote service (the browser's own).

## Signal path

```
mic → low cut → 8-band EQ → high cut → noise removal → hush → lift → extra gain → howl guard → limiter → out / recorder
```

- **Noise removal**: 1024-point STFT with 75% overlap. Learns the room for 1.5 s, then keeps tracking it with a speech-presence estimator. Decision-directed Wiener gain.
- **Lift**: raises speech toward -20 dBFS. Driven by voice presence, so it does not pump up an empty room. Ultra allows 42 dB.
- **Limiter**: 3 ms look-ahead with a hard ceiling (-6 dBFS by default). Cannot be bypassed.
- **Howl guard**: ducks 30 dB when one pure tone holds, which is what feedback sounds like.

## Layout

| File | Job |
|---|---|
| `js/dsp.js` | All signal processing. Pure, runs in Node |
| `js/worklet.js` | Audio-thread wrapper around `dsp.js` |
| `js/engine.js` | Web Audio graph, live and file modes |
| `js/classifier.js` | Voice vs. TV/music estimate |
| `js/settings.js` | Presets, ranges, persistence |
| `js/recorder.js`, `js/captions.js`, `js/orb.js` | One feature each |
| `js/app.js` | DOM and state |

Adding a JS file? Add it to `SHELL` in `sw.js` too, and bump `CACHE`.

## Run

```sh
npm test      # DSP and classifier tests, Node 20+
npm start     # http://localhost:8080 (run both from v7/)
```

Keys: Space engage, U ultra, S sound, R record, C captions, Esc hide or show.

## Limits

- The voice/TV verdict is a heuristic. A TV newsreader is still a voice.
- Speech well below the room noise (about -5 dB SNR and under) is mostly lost.
- Pitch goes blank in heavy noise instead of guessing.
- Added delay is about 25 ms plus the device's own; Bluetooth adds much more.
- Hiding the screen keeps a dot visible while the mic is live. iOS may suspend audio when the phone locks.
- Many places, Pennsylvania included, require everyone's consent to record a private conversation.
