---
'@kidlib/web-audio': minor
---

SamplePlayer now holds the value of every param in `samplerParams`.

- `getParams()` returns all current values.
- `params:changed` reports `{ values }` with only the values that changed, once per update. It also fires when loading a sample resets trim and loop, or `commitPitch()` changes the transpose.
- `applyParams()` stores a whole set before applying it, so key order no longer matters.
- Every param except trim and loop can be set before `init()`, including bus effects and LFOs. Loading a sample resets trim and loop.
- A rate set on a note-synced LFO is kept and used when sync is turned off.
- Modes and toggles are params too, so they can be read back and saved: `loopPingPong`, `startFromLoop`, `panDrift`, `gainLFOSync`, `pitchLFOSync`, `timestretchMode`, `feedbackMode`, `playbackDirection`, `amWaveform`, `legatoMode`, `legatoGlide`, `legatoIntervalMin` and `legatoIntervalMax`. Their setters still work.
- Every filter cutoff is a param: `voiceHighpassFilter` and `voiceLowpassFilter` on each voice, before the effects, and `busHighpassFilter` and `busLowpassFilter` after them.
- New param `amDutyCycle`, the width of the `pulse` AM waveform.
- Params with a fixed list of values have the kind `'choice'` and list them in `options`. Unknown values are ignored, by the setters too, except that `setModulationWaveform()` still falls back to `square`.
- The two ends of a legato interval can be in either order. An inverted interval used to match no notes.
- `params:changed` handlers get typed `values`.

**Breaking:**

- Descriptors no longer have `apply()`. Use `player.applyParams({ [key]: value })`.
- Descriptors have a `kind`: `'number'`, `'boolean'` or `'choice'`. `loopUntilRelease` and `grainLoop` are booleans; 0 and 1 are still accepted from saved data. Check `kind` before reading `min` or `max`. `label` is optional.
- `gainLFORate` and `pitchLFORate` are in Hz (0.1 to 100.1) and `pitchLFODepth` is in cents (0 to 200). Convert saved values with `rate * 100 + 0.1` and `depth * 200`.
- `loopDuration` is no longer a param. Use `setLoopDuration()`, or set `loopEnd`.
- `applyParams()` clamps out-of-range numbers instead of ignoring them, and setters clamp to the same ranges. Non-finite numbers are ignored, except by the trim and loop setters, which throw. `setAMModOctaveOffset()` still throws outside -4 to 3. `allowedValues` is only a suggestion for UI steps.
- Wider ranges, which move controls built from `min` and `max`: `transpose` ±24, `fineTune` ±100, `glide` up to 8, `loopLengthGlide` and `loopPositionGlide` up to 1, `delayTime` 0.001 to 2, `voiceLowpassFilter` from 20, `feedbackLpf` from 100, `feedbackDecay` from 0. The glides have a new `curve`, so the middle of the control is unchanged.
- `dryWet` 0.5 leaves both dry and wet at full level, matching a new player. It used to halve both.
- Defaults now apply to a new player. Reverb size starts at 0.5, delay time at 0.1 s, delay feedback at 0.2 and the LFO rates at 3.1 and 1.6 Hz. These are silent until a send or LFO depth is turned up. Both highpass filters start at 20 Hz; the voice one was 40.
- `lowpassFilter` is now `voiceLowpassFilter`. `highpassFilter` is replaced by `voiceHighpassFilter` and `busHighpassFilter`. Rename them in saved data.
- `setHpfCutoff()` sets the voice filters by default, like `setLpfCutoff()`. It used to set the bus filter; pass `'post'` for that. It also accepts `'all'`.
- The bus highpass now comes after the effects, next to the bus lowpass. It used to come before them.
- `getHpfCutoff()` and `getLpfCutoff()` return the voice cutoffs.
- Trim and loop setters do nothing until a sample is loaded.
- The `pulse` AM waveform has a 25% duty cycle by default. It was 50%, the same as `square`.
- `setModulationWaveform()` keeps the current duty cycle when none is given. It used to reset it.
- Removed `setDrive()`, `setClippingMacro()` and `setDryWetMix()`. Use the `distortion` and `dryWet` params, which overwrote them.
