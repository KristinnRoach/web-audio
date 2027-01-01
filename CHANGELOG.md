# @kidlib/web-audio

## 0.15.1

### Patch Changes

- df66368: SamplePlayer distortion is less noisy. Sample noise, reverb tails and other quiet sound are boosted up to 6 dB less, and overall loudness on loud notes is about the same. Quiet sounds distort less than before.

## 0.15.0

### Minor Changes

- ad3db6f: SamplePlayer now holds the value of every param in `samplerParams`.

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

## 0.14.0

### Minor Changes

- 2e4baaf: **Breaking:** `EnvelopePoint` has a `tension` instead of a `curve`. It bends the segment to the next point, -100 to 100: 0 (the default) is a straight line, positive eases into the next point, negative starts slow. It works on every SamplePlayer envelope; pitch, filter, pan and loopEnd used to play as straight lines whatever their curve.

  To migrate, use no tension for `linear`, `tension: 4` for an amp `exponential`, and two points close together for `step`. A leftover `curve` is ignored.

  The default amp and filter envelopes use tension 4. The amp attack starts at zero and no longer jumps at the end, and fades to zero stay louder for longer than before. The filter opens and closes faster at first, where it used to move in straight lines.

  New `sampleEnvelopeShape(points, steps?)` returns points along a shape as the SamplePlayer plays it, for drawing envelope editors.

- 221a1e2: Breaking: the SamplePlayer `voice:started` event field `glideFromNote` is now `glideFromMidiNote`, matching `midiNote`.
- 221a1e2: SamplePlayer glides now move evenly in pitch (semitones) instead of in playback rate, so glides up and down have the same shape. Glide times keep their meaning as a time constant.
- 5249ea3: SamplePlayer can layer spawned grains over normal playback.

  - `setGrainMix()` / `grainMix` (0–1, default 0 = off): equal-power crossfade from normal playback to spawned grains alone.
  - `setGrainDensity()` / `grainDensity` (1–100 grains/s, default 20).
  - `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms).
  - `setGrainShape()` / `grainShape` (0.01–1, default 0.5): each Hann fade lasts `shape / 2`, 1 = full Hann.
  - `setGrainStartRandom()` / `grainStartRandom` (0–1, default 0.1): 0 adds no offset from the playhead. At 1 the random offset can reach half the loop or trim length in either direction. Starts wrap inside the region.
  - `setGrainLoop()` / `grainLoop` (off by default): grains spawned during a loop wrap or turn within that region, with a short fade at each edge.
  - `setGrainPitch()` / `grainPitch` (-24–24 semitones, default 0), `setGrainDetune()` / `grainDetune` (0–50 cents, default 12) and `setGrainSpread()` / `grainSpread` (0–1 pan, default 0.7).

  SamplePlayer scales spawned grains to keep their combined level close to normal playback. It estimates overlap from density and grain size (1–8 grains), accounts for fades and pan spread, and smooths level changes during a note.

  With position tracking on, SamplePlayer emits `voice:grains` at about 60 Hz while a voice has spawned grains, then sends one empty report. Each report includes `voiceId`, `midiNote` and `grains`. Each grain has a `position` and `start` as fractions of the sample, window `gain`, `pan` offset and `detuneCents`. When a grain loops, `start` stays at the spawn position.

- f4ce104: SamplePlayer now fades out at the trim end of a one-shot and sends `voice:ended` after the fade. Pulling the trim boundary inward or shortening a loop can end the active region sooner. Extending the trim leaves the current boundary in place. Turning looping off lets playback reach the loop boundary before continuing to the trim end.
- 8e6ebc8: SamplePlayer applies loop moves, extensions, mode changes and drift at the next wrap or turn. Shortening a loop can still pull the active boundary inward immediately. Moving a pitch loop to a new start uses a longer crossfade. `loop:range` reports the region currently in use.
- 4a5d492: Breaking: SamplePlayer `setPitchEnabled(boolean)` is replaced by `setPitchKeytrack(depth)` (-1 to 1, default 1) and the `pitchKeytrack` param. 1 tracks the keyboard as before, 0 plays every note at the sample's own pitch, and -1 inverts. Transpose and fine tune now also apply at 0, which pitch off ignored.
- 9943c04: SamplePlayer `loopLengthGlide` and `loopPositionGlide` now apply to all pitch loops (quantized or unquantized), crossing from a time loop into a pitch loop glides smoothly from the previous loop length, and the `loopEnd` envelope applies on top of the glided base length without being lagged by `loopLengthGlide`.
- d1ad384: SamplePlayer adds an experimental `setPlayheadRateMultiplier()` / `speed` param (0–2, default 1) that scales how fast playback moves through the sample. With timestretch on, pitch stays the same; with it off, pitch follows like tape. 0 freezes playback.
- 4b511cb: Add a SamplePlayer `loopEnd` envelope. A shape value of 1 offsets the configured loop end by 0.1 seconds at depth 1. The envelope starts when playback enters the loop. The default shape is flat at zero.
- 03ed4a6: Ported per-voice effects (HPF, LPF, harmonic feedback, and AM) and voice mixing into `SamplePlayerProcessor`, and added `loopUntilRelease` (#236, #237, #238, #241).

  - **Sustain loop release (`loopUntilRelease`):** Releasing a held note can now exit the loop at its boundary and play through to the trim end instead of stopping or looping indefinitely.
  - **Per-voice effects in the audio worklet:** HPF, LPF, harmonic feedback, and AM now run inside `SamplePlayerVoice` in `voiceSignalChain` order (`am → hpf → feedback → lpf` by default), removing main-thread per-voice effect nodes and note-following.
  - **Default feedback settings:** `SamplePlayer.init()` now applies `samplerParams` feedback defaults instead of leaving uninitialized worklet defaults (`feedbackAmount`: `0.5` → `0` / off; `pitchScale`: `1` → `0.5`; `decay`: raw `1` → macro `0.15` / ~`0.28` raw; `lowpass`: `10 kHz` → `6 kHz`). Only affects apps that did not set these values explicitly.
  - **Polyphonic feedback duration:** Per-voice feedback stops with the voice when the sample or amp envelope ends (monophonic bus feedback is unchanged; see #239).
  - **Per-voice AM waveforms:** Supports `sine`, `triangle`, `sawtooth`, `square`, and `pulse` (with optional `dutyCycle`, default `0.5`). Unsupported waveforms warn and fall back to `square`.
  - **Waveform exports (breaking):** Replaced `SUPPORTED_WAVEFORMS` / `SupportedWaveform` with `OSCILLATOR_WAVEFORMS` / `OscillatorWaveform`, which list only the shapes AM can play. `setModulationWaveform()` now accepts only `OscillatorWaveform` and `{ dutyCycle?: number }`; `PeriodicWave` and the other custom shapes are no longer in its type. Its default waveform is now `square` (was `triangle`), matching a player that never calls it.
  - **One stereo output:** Voices are mixed inside the worklet, at the same level as before.
  - **`getGainStages()`:** `voice.out` is now one node carrying the mix of all voices, with the same reading as before. The other `voice.*` stages (`worklet`, `am`, `hpf`, `feedback`, `lpf`) are gone.
  - **Option checks:** Duplicate `voiceSignalChain` nodes (`TypeError`) and a `polyphony` below 1 (`RangeError`) now throw from the `SamplePlayer` constructor instead of failing `init()`.
  - **Voice event ids:** `voiceId` and `senderId` are still unique strings per voice, but their format changed.

### Patch Changes

- 40e133e: SamplePlayer loop drift now varies the loop length in octaves: up to ±2 semitones on pitch loops and ±1 octave on longer loops at `loopDurationDrift` 1 (default now 0.1). Pan drift rolls its own random pan within ± the drift amount instead of following the loop length change. The `loopDurationDrift` default now applies without `applyParams`, and a drift amount set before `init()` is kept.
- 5249ea3: A shorter pitch loop length that glides (`loopLengthGlide` above 0) is now heard from the next loop cycle, like a longer one, instead of shrinking the current cycle while it glides. Trim, the `loopEnd` envelope and length steps (`loopLengthGlide` 0) still shorten the current cycle at once.
- 5bd76ee: Delay time changes now use a 200 ms smoothing time constant at every sample rate. Previously, smoothing took less time at higher sample rates.

  The SamplePlayer refactor shares DSP code across worklets and clarifies playback terminology. SamplePlayer playback and its public API are unchanged.

- 5e0a634: SamplePlayer `loop:range` events now report a reverse loop as `loopMode: 'reverse'` instead of `'backward'`.
- b7c2531: Remove the SamplePlayer worklet's maximum loop count. Enabled loops keep cycling while the voice plays.

  Pitch-loop legato responds to playback entering or leaving a pitch loop on the next render block, independently of throttled loop-range reports.

- 379918b: Fixed a possible audio dropout on the first note of a new `SamplePlayer`, and repeated slowdowns as each further voice played for the first time.

## 0.13.0

### Minor Changes

- 41b152e: Trim and loop range simplification:

  - Trim is independent of loop points: loop points never move trim, and inverted trim points (`trimStart > trimEnd`) reverse playback (consistent with inverted loop points).
  - Both pitch and time loops stay within trim (a keytracked time loop can still end in silence past it). The loop type comes from the requested length; trim no longer turns one into the other. A pitch loop keeps its quantized length as long as it fits in trim, shifting its position inside trim instead of clipping; a time loop clamps to trim and loops all of trim when too little of it is inside.
  - Moving trim past the playhead fades out instead of clicking, and moving trim over a sounding pitch loop no longer clicks.
  - Interpolation and loop crossfades can read a few milliseconds of audio outside trim, and a pitch loop pushed by a trim move sounds at its old place for up to 20 ms.
  - Trim points are no longer rounded to whole samples. `trimStart` and `trimEnd` are a-rate, read at a block's first audible frame, so a note scheduled on a trim change starts at the new trim start.

- 969776e: Emit `voice:retuned` (`voiceId`, `midiNote`, `timestamp`, `glideTime`) from `SamplePlayer` when a legato note or note-off fallback moves a playing voice to another note.
- 3f444c3: Remove the `note:off` event from `SamplePlayer`; listen to processor-driven `voice:releasing` and `voice:stopped` events instead.
- 969776e: Remove the `voice-pool:initialized` event from `SamplePlayer`; listen to `sample-player:initialized` instead (note that `sample-player:initialized` does not include the `voiceCount` payload field).
- e0736ca: Add `SamplePlayer.setStartFromLoop()`: while looping is on, notes start at the loop instead of the trim start.
  Getter: `SamplePlayer.startFromLoop`
- 9728736: Standardize trim and loop range naming on `SamplePlayer` and its worklet processor:

  - Rename `setSampleStartPoint()` / `setSampleEndPoint()` to `setTrimStart()` / `setTrimEnd()`.
  - Replace `getStartPoint()` / `getEndPoint()` with `trimStart` / `trimEnd` getters.
  - Rename `scrollLoopPoints()` to `scrollLoopPosition()`.
  - Remove the `loop-points:updated` event; use the per-voice `loop:range` report (emitted for active voices) or `loopStart` / `loopEnd` getters instead.
  - Rename `trim:range` message fields and worklet `startPoint` / `endPoint` AudioParams to `trimStart` / `trimEnd`.

- 37dcc13: Add `SamplePlayer.setTrimRange()` and rename `setLoopPoints()` to `setLoopRange()` for consistent range naming. Both setters schedule their two points at one shared event time.

### Patch Changes

- 0a3fd1e: `voice:position` is no longer clamped to 1, so the playhead follows a keytracked loop past the buffer end.

## 0.12.1

### Patch Changes

- 667ad70: Moving audio-rate (pitch-range) `SamplePlayer` loops sounds smoother.

## 0.12.0

### Minor Changes

- b53e6b6: Add `setGlobalAudioContext(context)` to share an existing `AudioContext` (e.g. with Tone.js).
- 2972692: Add `SamplePlayer.flushMessages()`. In offline renders, await it after posting notes and before `resume()`.
- b53e6b6: Instruments, effects and modulators accept any `BaseAudioContext`, including `OfflineAudioContext`. `SamplePlayer.context` and `InstrumentBus.context` are now typed `BaseAudioContext`.

### Patch Changes

- b53e6b6: Fix `SamplePlayer.dispose()` leaking bus effect and feedback nodes.
- d0c5580: Fix clipping and pumping on chords. Output is quieter (more headroom, bus compressor bypassed), but the `volume` default rises to 0.75. AM, amp LFO, distortion and feedback add less loudness at high settings. `setCompressorParams()` no longer affects the sound.
- 2972692: `SamplePlayer` runs all voices in one audio-thread processor that also allocates voices and computes pitch. Scheduled notes steal voices when they start, and `voice:*` events arrive a few ms after `play()`/`release()`.

## 0.11.0

### Minor Changes

- 6b9eb00: Add a pan envelope through `getEnvelope('pan')` and `updateEnvelope('pan', config)`, with shape values from -1 (left) to 1 (right). Loop-synced envelopes now stay aligned with sample loops when the main thread is busy. Live value edits reshape the current segment or held sustain; timing edits apply from the next point.

  Amp envelope `depth` now blends from unity gain at 0 to the full shape at 1. If the app used `depth` to control loudness, use `setVolume()` instead. `envelopeIds` now includes `'pan'` and returns a readonly array; copy it before modifying it.

### Patch Changes

- 2dace5c: Fix sample loading, analysis, and recording trims in Brave so they preserve the original audio and produce consistent results on repeated use.
- 3044d66: Reduce clicks at sample note starts and stops. Scheduled stops stay accurate when the main thread is busy, and released voices become available as soon as their amp tail and de-click fade finish.

## 0.10.0

### Minor Changes

- 2f20b7d: Decouple `Recorder` from `SamplePlayer` and rework its start/stop controls. `record:stop` carries the recorded `buffer`, so auto-stopped takes reach consumers without a destination.

  Breaking: remove `Recorder.connect()`, `Recorder.disconnect()`, `Recorder.destination`, and the `SampleLoader` type. Replace `recorder.connect(player)` with:

  ```ts
  recorder.onMessage('record:stop', ({ buffer }) => player.loadAudio(buffer));
  ```

  Breaking: `start()` records immediately. Waiting for sound moves to `arm()`, and `forceStart()` is gone (call `start()` while armed). The `useThreshold`, `startThreshold`, `autoStop`, `stopThreshold` and `silenceTimeoutMs` options are replaced:

  | Before                                                                  | After                                                            |
  | ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
  | `start()` (threshold on by default)                                     | `arm()`                                                          |
  | `start({ useThreshold: false })`                                        | `start()`                                                        |
  | `start({ startThreshold: -40 })`                                        | `arm({ startThresholdDb: -40 })`                                 |
  | `start({ autoStop: true, stopThreshold: -50, silenceTimeoutMs: 1000 })` | `arm({ stopOnSilence: { thresholdDb: -50, durationMs: 1000 } })` |
  | `forceStart()`                                                          | `start()` while armed                                            |

  Other changes:

  - `stop()` resolves `AudioBuffer | null`. It resolves `null` when idle, and when armed or still requesting input, which cancels the take. Calls while finalizing share one result. Capture and decode failures still reject and emit `record:error`.
  - `cancel()` also discards a take that is requesting input or finalizing. Pending startup calls settle without waiting for permission, and a pending `stop()` resolves `null` without waiting for decoding. Late input is released.
  - Repeated `start()`/`arm()` calls share a pending startup and leave an active take alone. `start()` after `dispose()` rejects.
  - States are `IDLE`, `REQUESTING_INPUT`, `ARMED`, `RECORDING` and `FINALIZING`; `STOPPED` is gone, a finished take returns to `IDLE`. `state-change` fires on every transition with `{ state, previousState }`, no longer `event`. `record:stopping` is removed, use `state-change` to `FINALIZING`. `record:armed` reports `thresholdDb` instead of `threshold`. New `record:error` reports failures, including ones after `start()` resolved.
  - `record:stop` fires once per take, after the take's input is released, so a handler can start the next take.
  - New `{ type: 'stream', stream }` input records a caller-supplied `MediaStream` without stopping its tracks. Microphone input takes `constraints`, merged over the music-friendly defaults (echo cancellation, gain control and noise suppression off).
  - The format is no longer forced to `audio/webm`; the browser picks one unless `mediaRecorderOptions.mimeType` is set, which is checked with `MediaRecorder.isTypeSupported()`.
  - `start()`/`arm()` reject before acquiring input for non-finite or positive dB values, a non-positive or non-finite `durationMs`, `stopOnSilence.thresholdDb` at or above `startThresholdDb`, an unsupported `mimeType`, an `AudioNode` from another context, or a stream without a live audio track. Display capture without an audio track rejects and releases the capture.
  - `createAudioRecorder()` returns the `Recorder` directly instead of a promise. Existing `await` calls keep working.
  - `onMessage()` is typed per event. `AudioRecorderState`, `RecorderEvents` and `RecorderArmOptions` are exported.
  - `stopOnSilence: true` (or `{}`) uses a stop threshold 6 dB below the start threshold and waits for 600 ms of continuous silence. Object options can override either setting. Silence stopping remains opt-in; the wait is included in the buffer and resets when sound returns.
  - `metering: true` enables typed `record:level` events with sampled `peakDb`, `rmsDb`, and the effective start/stop thresholds. Levels are dBFS with `-Infinity` for digital silence, reported approximately every 20 ms while armed or recording using the existing analyser. Timer throttling can delay updates in background tabs.
  - `setStartThresholdDb()` adjusts a pending/armed take without reacquiring input. Derived stop thresholds follow; explicit stop thresholds stay fixed and must remain lower. It does not change future takes. Room-noise calibration and adaptive defaults are tracked in https://github.com/KristinnRoach/web-audio/issues/167.

  Recording still goes through `MediaRecorder` and a decode, so lossless capture is not guaranteed and the initial attack before a trigger can be missed. Tracked in https://github.com/KristinnRoach/web-audio/issues/166.

- a05cd0a: Add room-noise calibration and metering before arming to `Recorder`.

  - `measureNoiseFloor({ input?, durationMs = 800, marginDb = 12 })` listens to the input and resolves `{ noiseFloorDb, startThresholdDb, stopThresholdDb }`, or `null` if cancelled. The floor is the 95th percentile of the sampled peaks; the suggested start threshold is `marginDb` above it, kept within -60..0 dB. Nothing is applied automatically: pass the result to `arm()`.
  - `monitor({ input? })` opens input and emits `record:level` without arming, in the new `MONITORING` state. `start()`/`arm()` while monitoring reuse the open input unless they name another. `cancel()` or `stop()` ends monitoring without `record:cancelled`. `isMonitoring` is added.
  - `stopOnSilence` only counts silence once the take has had sound. `start({ stopOnSilence: true })` in a quiet room now keeps recording until something is played, where it used to deliver a silent take after the wait.
  - `stopOnSilence: { trim: true }` cuts the silence wait off the end of a take that stopped on silence.
  - `record:level` reports `startThresholdDb: null` while monitoring, so its type is now `number | null`.
  - `RecorderMonitorOptions`, `RecorderNoiseOptions` and `RecorderNoiseMeasurement` are exported.
  - An unavailable explicit microphone `deviceId` now rejects instead of falling back to another input. Consumers decide whether to retry with the default microphone.
  - Device-list helpers no longer request microphone and camera access. Labels and the available device list may be limited until capture permission is granted.
  - Display input accepts native `getDisplayMedia()` options, with defaults that request and prefer audio for the chosen surface. The browser-required video tracks are immediately stopped. `RecorderDisplayOptions` is exported.

- 9291215: Sample playback now uses 4-point Hermite interpolation instead of linear. Add experimental `SamplePlayer.setInterpolation('linear' | 'hermite' | 'sinc')`; `'sinc'` band-limits reads when pitching up, at a much higher CPU cost.

## 0.9.0

### Minor Changes

- 7e122de: Remove `drive` and `clipping` from `samplerParams` to avoid overriding the distortion macro in parameter snapshots; `SamplePlayer.setDrive()` and `setClippingMacro()` remain available.
- 7e122de: Add `SamplePlayer.setLegato()` and exported `LegatoSettings` to retune held voices without retriggering, with optional interval limits, pitch-loop-only mode, and legato-only glide.
- 438bd1a: Split the loop glide into separate length and position controls.

  - `setLoopLengthGlide()` and `samplerParams.loopLengthGlide` replace `setLoopRampDuration()` and `samplerParams.loopRampDuration`.
  - `setLoopPositionGlide()` and `samplerParams.loopPositionGlide` add a glide for moving a quantized audio-rate loop through the sample without changing its length (`0` = instant, the default).
  - Fix a click when the trim end moves onto or behind a playing short loop.

- 55828f0: Add `SamplePlayer.getLoopPitchPeriods()` to read configured pitch-loop targets in seconds, shortest first, before playback-rate transposition. Pass a returned period to `setLoopDuration()` to select a pitch loop. The returned array is a copy and reflects `setLoopPitchQuantization()` settings, including those set before `init()`.
- 6c51ab0: Narrow the SamplePlayer public API while preserving sampler descriptor behavior.

  - Remove the legacy `setParam()`, `getParameterValue()`, and null-only `getAudioParam()` methods. Use `applyParams()`, `samplerParams`, or dedicated controls instead.
  - Replace mutable `gainLFO` and `pitchLFO` access with `setGainLFOFrequency()`, `setGainLFODepth()`, `setPitchLFOFrequency()`, and `setPitchLFODepth()`. Frequencies are in Hz; pitch depth is in cents.
  - Keep draft graph bookkeeping (`addIncoming`, `removeIncoming`, `connections`) private.
  - Remove the `audioNode` alias in favor of `output`, and the deprecated `setModulationAmount` alias in favor of `setModulationDepth`.
  - Audio routing accepts native nodes and wrappers exposing `input: AudioNode`, including `SamplePlayer`, without requiring legacy parameter APIs.

- 9672ba5: Add `setTimestretchMode('period')`: a timestretch that jumps whole pitch periods, for cleaner high notes on pitched samples. It also stretches inside backward and ping-pong loops. Audio without a clear pitch falls back to short splices. Selecting it runs pitch tracking on the main thread, about 0.05 s per second of audio, so it suits short samples; long recordings will stall the UI. `'off'` is unchanged.

  Breaking: remove `setTimestretchMode('splice')`. Use `'period'`.

- 7b4bc02: Remove unfinished multiple-source playback and unused sampler tempo sync.

  - `audio` and `loadAudio()` accept one input; `loadAudio()` returns `AudioBuffer | null`. Use `audiobuffer` instead of the removed `samples` getter. `MAX_SAMPLES` is removed.
  - Use `SampleVoice.loadBuffer()` in place of `SampleVoice.loadAudioData()`; layer independent voices for multiple sources.
  - Remove `setTempo()`, `syncLoopToTempo()`, the `tempo` getter/parameter and associated messages.

- 601184b: Add `SamplePlayer.disposed`; repeated disposal and late note calls are harmless, and loading or initializing after teardown rejects with `SamplePlayer is disposed`.

### Patch Changes

- 22a6a43: Loop keytrack now scales loop duration exponentially with playback rate. Amounts 0 and 1 sound the same as before; amounts in between change.
- 9918fee: Keep still-held keys sounding when the sustain pedal is lifted, preserve legato fallback, and keep pedal sustain independent of explicit hold.
- eaaa294: `SamplePlayer.transpose()` and `fineTune()` now retune feedback on held notes, on both the voices and the bus. Previously feedback stayed at the old pitch until the next note-on.

## 0.8.0

### Minor Changes

- 1a3fca6: - Add `SamplePlayer.transpose(semitones)` and `fineTune(cents)`, with `transpose` and `fineTune` params. Held notes retune too.
  - Add `SamplePlayer.commitPitch()` to bake transpose and fineTune into the samples. Posts `pitch:committed` with `{ semitones }`.
  - Add `SampleVoice.setPitchOffset(semitones)`.
  - Preprocessor auto-tune and `commitPitch` resample with a band-limited sinc instead of linear interpolation: no aliasing, flat highs, slower on long samples.
  - Breaking: remove `SamplePlayer.setRootNote`. Use `transpose(semitones)`.
  - Breaking: transposition persists across sample loads.
  - Breaking: rename `SamplePlayer.setScale` to `setLoopPitchQuantization`, remove `rootNote` and `tuningOffset` (shift `scale` intervals instead) and make all options optional.
  - Breaking: remove the `SamplePlayer.transposeSemitones` setter.
  - Breaking: remove `SampleVoice.setAllowedPeriods`, `setPlaybackRate`, `setStartPoint` and `setEndPoint`.
  - Breaking: `setSampleStartPoint` and `setSampleEndPoint` no longer post `start-point:updated` and `end-point:updated`.
  - Breaking: `note:off`, `voice:started` and `voice:stopped` report the played note, not the transposed one. `note:off` sends `{ midiNote }`.
  - Breaking: noise LFO waveforms run at `rate / harmonics`, so `setFrequency` sets the fastest jitter and the pattern repeats every `harmonics / rate` seconds. SamplePlayer gain and pitch LFOs default to colored noise.
- e19e3fe: Breaking: replace `setTimestretchEnabled(boolean)` with `setTimestretchMode('off' | 'splice')`.

### Patch Changes

- 74e4b9e: Add crossfades to timestretch correction jumps
- 88f4d6f: Add opt-in `loopSync` to `EnvelopeConfig`. A loop-mode sampler envelope then follows the audible sample loop: at `timeScale: 1`, a shape spanning the loaded buffer's duration plays once per loop, including the note's playback rate (overriding `playbackRateSync`). It restarts at each loop boundary and has no effect unless both the envelope and the sample are looping. Known issue: intermittent clicks at loop boundaries.
- c088436: Remove the unused `playbackPosition` AudioParam from sample voices. Use `enablePositionTracking(true)` and the `voice:position` message for the playhead.
- fcc2330: Add `durationRatio` to `SamplePlayer.updateEnvelope`: `1` uses the loaded sample's full duration, `0.5` uses half, and values above `1` extend beyond it. Requires a loaded sample and cannot be combined with `duration`.
- fcc2330: Reject invalid envelope scheduling inputs instead of interrupting a running envelope.

## 0.7.2

### Patch Changes

- e9a1bb2: Add `duration` to `SamplePlayer.updateEnvelope` to resize an envelope shape, and `SamplePlayer.getEnvelopeDuration(id)` to read it.
- 0e0ac24: Remove automatic gain compensation for short loops.
- 6af9b65: Reduce clicks when moving or resizing short loops.

## 0.7.1

### Patch Changes

- aed8207: Disable browser noise suppression and automatic gain control by default to preserve microphone recording clarity.
- 3e2d87f: SamplePlayer envelopes: Tweak default settings.

  samplerParams: Make loopDuration bipolar (normalized -1 to 1).

## 0.7.0

### Minor Changes

- 17d69ea: Sampler envelopes:

  - A disabled amp envelope plays the note as a gate (unity while held, ~10 ms fade on release) instead of going silent.
  - Velocity is applied once. It was applied twice before, which made soft notes too quiet.
  - Pitch and filter envelopes now modulate detune, so changing cutoff, glide or keytracking no longer overwrites a running envelope. When disabled, they reset detune to 0 on every trigger.
  - `EnvelopeConfig` accepts an optional `depth` (default 1: gain for amp, 1200 cents for pitch, 12000 cents for filter).

- 28a7c66: Loop modes:

  - Inverted loop points (start after end) now loop backward. They used to loop forward over the same region.
  - `SamplePlayer.setLoopPingPong(true)` turns loops around at both edges.
  - Modes are relative to the voice direction. `loop:range` reports `loopMode` (`'forward' | 'backward' | 'pingPong'`).

- 0a28979: Loop snapping to the scale runs in the audio processor.

  - New per-voice `loop:range` (`{ voiceId, midiNote, loopStart, loopEnd, loopMode }`) and `trim:range` (`{ voiceId, midiNote, startPoint, endPoint, inverted }`) messages report what a voice actually plays, in seconds. Key on `voiceId` and drop it on `voice:stopped`. `loop-points:updated` and the point getters still report raw values.
  - `voice:started` includes `voiceId`. Lifecycle messages no longer include the `voice` object; use `voiceId` and `midiNote`.
  - `setScale()`: the `normalize` option is removed, invalid options throw `RangeError`, and the default scale starts at C1 (pass `lowestOctave: 0` for the old range).
  - `setLoopRampDuration()` sets the glide time constant between snapped loop lengths (`0` = stepped, default `0.125`). `samplerParams.loopRampDuration` is now 0–0.5 s, linear. The `rampTime` argument is removed from `setLoopStart()`, `setLoopEnd()` and `setLoopDuration()`.
  - `scrollLoopPoints(start)` replaces the two-argument form.
  - `getAudioParam()` returns `null`.

- 0b2ce83: Sampler pitch LFO modulates `detune` instead of `playbackRate`, so its interval no longer depends on the base rate. `player.pitchLFO.setDepth()` now takes cents; the `pitchLFODepth` control keeps its normalized 0–1 value and displays its mapped depth in cents (0–200), with a curve of 2. The pitch LFO now defaults to a sine wave. LFO rate controls show their value in Hz, and the amp LFO rate control default is 0.05 (5.1 Hz).
- b86ffc4: Loop and trim points no longer clamp against each other.

  - Setters store values as given, clamped only to the sample length. Getters and `loop-points:updated` return the raw values, and start can be past end. Drop any app-side clamping.
  - Playback accepts either order. Inverted trim plays backward and inverted loop points loop backward. `cropSample` accepts either order.

- 17d69ea: API removals:

  - `SamplePlayer`: `mainOut` → `output`, `panic` → `releaseAll`, `sustainPedalOn`/`Off` → `setSustainPedal`. `outBus`/`outputBus` → effect setters (`setDistortionMacro`, `setDrive`, `setClippingMacro`, `setDelayTime`, `setDelayFeedback`). `voicePool` and `setLoopPoint` are now private; use `setLoopStart`/`setLoopEnd`/`setLoopDuration`.
  - `SamplePlayer.freezeActiveVoices`, `randomizeVelocity`, `debugcounter` and `isNormalized` are removed, as is `Recorder.init()`.
  - `inputController`: `registerNoteTarget` → `onNoteOn`/`onNoteOff`, and `midiSupported`/`supportInfo` → `getMidiSupportInfo()`.
  - `sendUpstreamMessage` is now private everywhere.
  - `setLoopEnabled` reapplies the value even when it is unchanged, which restores loop state after loading.

- 8771468: - `SamplePlayer.enablePositionTracking(true)` emits per-voice `voice:position` (`{ voiceId, midiNote, position }`, 0..1, ~60/s). It is off by default.
  - `voice:releasing` carries `releaseDuration` in seconds.
  - The `releaseTime` argument is removed from `releaseAll`, `SampleVoicePool.noteOff`/`allNotesOff` and `SampleVoice.release`. Release timing comes from the amp envelope.

### Patch Changes

- cf8c4ad: Short pitched loops follow loop point changes and scale-snap glides per sample instead of once per render block.
- 0a28979: Turning the loop off no longer releases playing voices. They play on through the trim range.
- ccb4ff9: Releasing a note during an exponential envelope attack no longer clicks: release, stop and sustain edits now hold the value the param is actually at, including mid-glide and for future-dated times.
- cfe7d97: Reverse playback now reads the sample at the playhead, not one sample behind.
- 17d69ea: Export `samplerParamPosition`. Unitless param readouts show knob position as a percentage. `loopDurationDrift` uses `curve: 2` with a default of 0.07, and `loopStart`/`loopEnd` precision goes from 0.0001 to 0.00001.
- 0a28979: Parameter changes on worklet nodes glide with a 5 ms time constant by default instead of stepping, to avoid clicks.

## 0.6.2

### Patch Changes

- 4204e4e: Remove `SamplePlayer.getMacro()` and `SamplePlayer.getMacrosAudioParam()`. The loop AudioParams remain available through `getAudioParam('loopStart' | 'loopEnd')`.

## 0.6.1

### Patch Changes

- 063ec4c: `MacroParam.getValue()` is replaced by the `value` getter. Loop pitch preservation now follows the longest period in the loop-end scale (it was fixed at C0), and amplitude compensation only applies to loops shorter than a C2 period.
- 0fa742e: `Recorder.start()` no longer arms or records when `dispose()` runs while it is still acquiring its input. The acquired stream is released instead. `start()` on a disposed recorder does nothing.

## 0.6.0

### Minor Changes

- 6afd27b: Breaking: `getAudioContext` is renamed `getGlobalAudioContext`, and `ensureAudioCtx` is removed; to wait for audio, call `await context.resume()` in your own gesture handler. The global context no longer sets a `sampleRate`, so it runs at the output device's native rate.

  Add `createGlobalAudioContext(options)` for options such as `sampleRate`. It throws while a global context is open; to change options, dispose your nodes and `await` the old context's `close()` first.

  Breaking: `new SamplePlayer(options)` requires `options.context` and throws without it; it no longer falls back to the global context. `createSamplePlayer` still uses the global context when none is given.

  `createSamplePlayer` no longer waits for a user gesture to resume the context, so it can resolve with the context still `suspended`. Audio starts on the next click, touch or key press; `await context.resume()` in a gesture handler if you need it running first.

  `setAudioOutputDevice` and `getCurrentOutputDeviceId` take an optional context. `SamplePlayer` warns and emits `context:closed` when its context closes. `createSamplePlayer` no longer detaches the `ArrayBuffer` passed to it. Importing the package no longer creates an `AudioContext`.

- 1e89f45: Breaking: exports with no known consumer are removed. They can come back once something uses them.

  - The `@kidlib/web-audio/components` entry point (`KnobElement`, `registerKnobElement`, `defineElement`).
  - `@kidlib/web-audio/io` now exports only `inputController`, `getMidiSupportInfo` and the types `NoteTarget`, `NoteEvent`, `ControlChangeEvent`. Everything else there is removed; `keymaps`, `DEFAULT_KEYMAP_KEY`, `getAudioInputDevices` and `getAudioOutputDevices` remain on the root entry.
  - `Envelope`, `envelopePresets`, `assertValidEnvelopeShape` and the types `EnvelopeClock`, `EnvelopeTriggerOptions`, `AutomatableParam`. Configure envelopes through `SamplePlayer`'s `getEnvelope` and `updateEnvelope`.
  - `Oscilloscope`, `DEFAULT`, `defaultKeymap`, `generateKeymap` and the types `LibNode`, `LibAudioNode`, `SamplerParamPatch`. `defaultKeymap` is still available as `keymaps.piano`.

- 6485643: Breaking: `SamplePlayer` loads audio through one method and uses "sample" instead of "layer".

  - `loadSample(buffer, options)` and `loadLayers(buffers, options)` → `loadAudio(audio, options)`. `audio` is one `ArrayBuffer | AudioBuffer` or an array of them, and the result is always an array (or `null`). The unused `modSampleRate` parameter is dropped, so preprocess options are the second argument.
  - `SampleLoader` now requires `loadAudio` instead of `loadSample`. The new `AudioInput` type is `ArrayBuffer | AudioBuffer`.
  - `layers` getter → `samples`
  - `SamplePlayer.MAX_LAYERS` → `SamplePlayer.MAX_SAMPLES`
  - `SamplePlayerOptions.audioBuffer` → `audio`, which takes the same input as `loadAudio`

  Breaking: `createSamplePlayer(buffer, options?)` → `createSamplePlayer(options?)`. Pass the audio as `{ audio }`. Calling it without audio now returns a player with nothing loaded instead of throwing; load some later with `loadAudio`.

  `AudioBuffer` samples whose sample rate differs from the player's context are now resampled to match, instead of throwing `RangeError` (sample 0) or being skipped (other samples). Encoded `ArrayBuffer` input was already converted by `decodeAudioData`, so both input types now load at the context's rate.

  `init()` now rejects when `audio` is given but nothing usable loads (for example an empty array or an invalid first `AudioBuffer`), instead of resolving with an empty player.

  A `SamplePlayer` whose `init()` fails, for example on an undecodable sample, now disposes itself instead of staying registered with its context listener attached.

  `cropSample()` crops all loaded samples to the same frame range, zero-padding shorter samples instead of dropping additional samples.

## 0.5.4

### Patch Changes

- ea3ac7b: `SamplePlayer.play()` and `release()` take an optional `secondsFromNow`, which schedules the note on the audio clock. It was already supported by the voice pool but not reachable from the player. Existing calls are unchanged.

## 0.5.3

### Patch Changes

- e3883a3: Audio-rate loops (61 ms or shorter) now keep their length at the SamplePlayer's playback-range edges (near start/end points). The playback range snaps to zero crossings, and clamping a loop into it shortened the loop, which detuned it off its snapped pitch or fell back to looping the whole range. Such a loop is now shifted into the range instead, as long as it fits.

## 0.5.2

### Patch Changes

- 01053c9: Pitch envelope values are now bipolar semitone offsets: `-1..1` spans one octave down to one octave up, and `0` is unison (previously the value multiplied the note's playback rate, so `1` was unison and the envelope could only bend down). The default pitch shape is flat at `0`. Non-step curves play exponentially in rate, so bends are linear in pitch.

  SamplePlayer setLpfCutoff defaults to "pre".

## 0.5.1

### Patch Changes

- f5feb08: Breaking envelope API renames since 0.5.0. There is no compatibility layer, and configs saved in the old shape have to be migrated by the caller.

  | 0.5.0                                                         | Now                                                                |
  | ------------------------------------------------------------- | ------------------------------------------------------------------ |
  | `getEnvelopeConfig(id)`                                       | `getEnvelope(id)`                                                  |
  | `applyEnvelopeConfig(id, config)`                             | `updateEnvelope(id, patch)`: shallow merge into the current config |
  | `setEnvelopeSync(id, sync)`                                   | `updateEnvelope(id, { playbackRateSync: sync })`                   |
  | `resetEnvelopes()`                                            | `resetEnvelope()` (with no id it resets all)                       |
  | `availableEnvelopeIds`                                        | `envelopeIds`                                                      |
  | `EnvelopeConfig.envelope`                                     | `EnvelopeConfig.shape`                                             |
  | `EnvelopeShape.sustain` / `.release`                          | `EnvelopeShape.sustainPoint` / `.releasePoint`                     |
  | `SampleEnvelopeId` `'amp-env'`, `'pitch-env'`, `'filter-env'` | `'amp'`, `'pitch'`, `'filter'`                                     |
  | `envelope:changed` `{ envelopeId, settings }`                 | `envelope:changed` `{ id, config }`                                |
  - `EnvelopeConfig` now carries `playbackRateSync`, so `getEnvelope` returns it, `envelope:changed` includes it and `resetEnvelope` turns it off.
  - `updateEnvelope` does a shallow merge, so a `shape` in the patch replaces the whole shape.

## 0.5.0

### Minor Changes

- c0e3511: Breaking envelope API changes since 0.4.2:

  - Replace `EnvelopeState` with `EnvelopeConfig`: `{ enabled, timeScale, envelope }`. Replace `PointEnvelopeShape` with `EnvelopeShape`: `{ points, mode, sustain, release }`. Rename `sustainIndex`/`releaseIndex` to `sustain`/`release`; remove `kind` and `valueRange`. Both indices are required. Set `mode` to `{ type: 'once' | 'sustain' | 'loop' }` instead of using `loop` and a nullable sustain index. Loops repeat the whole shape forward; reverse and ping-pong modes are no longer supported.
  - On `SamplePlayer`, rename `getEnvelopeState`/`applyEnvelopeState` to `getEnvelopeConfig`/`applyEnvelopeConfig`, and `availableEnvelopeTypes` to `availableEnvelopeIds`. Rename the `EnvelopeType` type to `SampleEnvelopeId`; the ID strings are unchanged.
  - Replace `SamplePlayer.getEnvelope`, `enableEnvelope`, `disableEnvelope`, `setEnvelopeLoop`, `setEnvelopeTimeScale`, `setEnvelopeSustainPoint`, `setEnvelopeReleasePoint`, `addEnvelopePoint`, `updateEnvelopePoint` and `deleteEnvelopePoint` with edits to a config followed by `applyEnvelopeConfig(id, config)`.
  - Set playback-rate synchronization separately with `setEnvelopeSync(id, enabled)`; `playbackRateSync` is no longer stored in the config. `envelope:changed` now carries `{ envelopeId, settings }` instead of `{ envelopeType, state }`; changing sync no longer emits this event.
  - `defaultEnvelopeState`, `CustomEnvelope` and `EnvelopeData` are no longer root exports. Use `getEnvelopeConfig` and `resetEnvelope`/`resetEnvelopes` for sampler defaults. For standalone playback, use `new Envelope(clock, param, shape)` with `trigger(time?, { base, depth, timeScale, shape?, fromPoint? })`, `release(time?)` and `stop(time?)`.
  - Added `envelopePresets.amplitude(seconds?)`, `envelopePresets.filter(seconds?)` and `assertValidEnvelopeShape`. Presets return shapes; amplitude now defaults to sustain mode. `EnvelopePoint.curve` also accepts `'step'`.

  The envelopes API is still being finalized and may change in subsequent pre-1.0 releases.

### Patch Changes

- e4d1f93: - `SamplePlayer.setLpfCutoff` now targets both pre- and post-FX filters by default; `setHpfCutoff` targets post-FX. Pass `'pre'` explicitly to retain the previous defaults.
  - Filter keytracking is off by default, and voice and bus filters use the same Q and cutoff smoothing.
  - Cutoff `glideTime` is now the ramp duration: positive values become a `glideTime / 3` time constant (previously a glide took ~3x as long as requested); omitted, non-positive, and non-finite values use default smoothing. Cutoff setters honor `cancelPrevious: false` to preserve scheduled automation.
  - The default voice chain places the LPF after feedback (`am -> hpf -> feedback -> lpf`).
  - `HarmonicFeedback.setDelay` and `setDelayMultiplier` treat non-positive and non-finite glide times as immediate changes.
  - Added the root `DEFAULT` export for shared library defaults.

## 0.4.2

### Patch Changes

- 5ef0d7a: No longer emits voice:started/voice:releasing/voice:stopped events

## 0.4.1

### Patch Changes

- 51d2e1b: Rework the voice lifecycle to fix stuck notes.

  Public API changes, all reachable through `SamplePlayer.voicePool`:

  - `SampleVoice.currMidiNote` is now `SampleVoice.midiNote`.
  - `SampleVoice.isActive` removed — read `state` instead.
  - `SampleVoice.activeNoteId` removed.
  - `SampleVoice.setMasterGain` removed, along with the polyphony gain compensation that called it.
  - `SampleVoicePool.availableVoices` and `assignedVoicesMidiMap` removed.
  - `SampleVoicePool.allocate()` no longer takes arguments.
  - `VoiceState` is now `AVAILABLE | PLAYING | RELEASING`, down from `NOT_READY | LOADED | PLAYING | RELEASING | STOPPING | STOPPED`. Loaded-ness is tracked separately, since a voice can be reloaded while sounding.

  Behaviour:

  - Voice completion is matched by `triggerId`, so a retrigger during the worklet round trip can no longer be ended by the previous note's message. This was the stuck-note cause.
  - State transitions are synchronous and no longer wait on processor acknowledgements. The pool derives its counts from the voices rather than keeping parallel sets that could disagree.
  - A repeated midinote can own several sounding voices, and at max polyphony the pool steals the oldest voice instead of dropping the new note.
  - `stop()` is a hard edge for now. The host-side 5 ms de-click ramp was removed because it only ever applied to host-initiated stops, while three of the four paths that end rendering are decided in the processor. Moving the fade there is tracked in #65.

  The `voice:started`, `voice:releasing` and `voice:stopped` upstream events are unchanged for now, but might be removed soon if a valuable use case is not found.

- f08ca69: Retune the bus compressor and limiter defaults: the old release times were short enough to modulate the waveform rather than its level, which pumped and distorted on low content. Removes polyphony gain compensation, so chords now sit louder relative to single notes.

## 0.4.0

### Minor Changes

- a19e0b9: Add the `@kidlib/web-audio/debug` entry point, exporting `monitorLevels`. `SamplePlayer`, `InstrumentBus`, `SampleVoicePool` and `SampleVoice` gain a `getGainStages()` method reporting per-stage peak, RMS and clip counts while audio runs.

  Removes `LevelMonitor` and the `startLevelMonitoring`, `stopLevelMonitoring` and `logLevels` methods. They rewired the graph to insert analysers and broke the signal path on any graph not wired straight to `ctx.destination`. Use `monitorLevels` instead.

  `clippingThreshold` now has a non-zero minimum; zero produced NaN.

### Patch Changes

- 1aeb8bf: Fix gain staging in the voice and distortion paths. A dry bypass around `HarmonicFeedback` doubled the voice output (+6 dB) even at zero feedback. The distortion worklet no longer hard-clips above 0 dBFS, and its clipped path normalizes to a fixed ceiling instead of scaling with the threshold, so the `distortion` macro no longer loses ~7 dB over the top of its travel.

  Distortion at high macro settings is louder than before.

## 0.3.10

### Patch Changes

- de48889: Expose AM modulation octave offset on SamplePlayer. Default is +1 octave, changing the AM modulator pitch for existing users.

## 0.3.9

### Patch Changes

- 34dea20: - Improve sampler timing and release behavior.
  - Notes scheduled with a future timestamp now honor the future start time correctly.
  - Looping voices stop reliably after retriggers or all-notes-off.
  - Looping-envelope releases produce audible clicks less often.

## 0.3.8

### Patch Changes

- c955fee: Loop and envelope fixes:

  - Short loops played above rate 1 now hold their pitch (forward and reverse).
  - Finer `loopStart`/`loopEnd` step resolution (`0.001` -> `0.0001`), needed for short loops in samples longer than ~1.9s.
  - Pan drift depth no longer varies with loop length, and is off for audio-rate loops.
  - Fix click on amp envelopes release start when sustain is enabled.

  Note: `loopEnd` now precedes `loopDuration` in `samplerParams`. Both write the loop end, so hosts applying params in declaration order will see `loopDuration` win. Defaults unchanged.

## 0.3.7

### Patch Changes

- 1a8faea: Reduce clicks in duration-preserved sample playback.

## 0.3.6

### Patch Changes

- b8c1479: `trimAudioBuffer` fade options

  `fadeMs` is now a required `{ in, out }`: milliseconds, `"default"` for the
  shortest fade that hides a cut at the buffer's sample rate, or `0` to skip that
  side. Replaces `PreProcessOptions.fadeInOutMs`. Neither symbol is exported from
  the package root.

## 0.3.5

### Patch Changes

- c2d8115: Rename pitch-detection `confidence` to `periodicity`

  - `PreProcessOptions.tune.minConfidence` -> `minPeriodicity` (new default 0.35)
  - `PreProcessResults.detectedPitch.confidence` -> `periodicity`

  Same value, new name: it measures whether the input is pitched at all, not
  whether the detected frequency is correct. Use it to reject noise, not to
  trust the note.

- 6184829: Remove redundant pitch-detection API

  - `detectSinglePitchAC` is no longer exported from the package root
  - `SamplePlayer.detectPitch` and `SamplePlayer.detectedPitchToTransposition` removed
  - the `sample:pitch-detected` message is gone

  Pitch detection stays available through the preprocess options on `loadSample`
  and `loadLayers`.

## 0.3.4

### Patch Changes

- 9d437bd: Breaking — constructor signatures now take an options object

  - createSamplePlayer(buffer, polyphony?, context?) → createSamplePlayer(buffer, options?)
  - new SamplePlayer(context, polyphony?, audioBuffer?) → new SamplePlayer(options?)
  - Both take { context?, polyphony?, audioBuffer?, voiceSignalChain? }. context now defaults to the global context instead of being required.

  New: configurable per-voice signal chain

  - voiceSignalChain accepts an ordered, duplicate-free subset of "feedback" | "am" | "hpf" | "lpf". [] bypasses all optional voice effects; omitted effects ignore their related controls. Duplicates throw TypeError.
  - New public types: SamplePlayerOptions, SampleVoiceChainNode.

  Behaviour changes

  - Default voice chain order is now lpf → hpf → am → feedback (was feedback → am → hpf → lpf). Existing patches using filters + AM/feedback will sound different.
  - Sample preprocessing: compression is off by default. Pitch detection and auto-HPF now run on a separate internally-compressed buffer, so detection accuracy is unchanged while the output path is no longer compressed.
  - Stopping a voice now cancels its in-flight envelope runs; stale envelope callbacks after stop no longer fire or mutate loop state.
  - Envelope param cancellation unified on cancelAndPinParamValue — removes the click when re-triggering during a setValueCurveAtTime (Chrome) and the Firefox cancelAndHoldAtTime gap.

  New API

  - SamplePlayer.availableEnvelopeTypes: EnvelopeType[] — envelope types present on the current voices (empty until the pool initializes; reflects which effects your voiceSignalChain includes). If 'lpf' is omitted from voice chain, filter-env is not available (for now)

## 0.3.3

### Patch Changes

- c425d1a: Fix filter keytracking, which moved cutoffs by the wrong amount. Filter cutoffs now match their configured value at unity playback rate and track pitch from there, so existing patches sound roughly an octave brighter on the HPF. LPF keytracking is on by default and no longer overwritten by the filter envelope.

## 0.3.2

### Patch Changes

- 76ee80a: - `defaultEnvelopeState(type: EnvelopeType, durationSeconds?: number): EnvelopeState` - Added a public helper for duration-scaled, serializable envelope defaults.
  - `SamplePlayer.resetEnvelope(type: EnvelopeType): void` - Added a method to reset one envelope using the current sample duration.
  - `SamplePlayer.resetEnvelopes(): void` - Added a method to reset all sample envelopes using the current sample duration.
  - `CustomEnvelope.getDefaults(envType: EnvelopeType, durationSeconds?: number)` - Removed; use `defaultEnvelopeState` instead.
  - `EnvelopeType` - Removed the unsupported `"loop-env"` and `"default-env"` literals.
  - `SampleEnvelopeType` - Removed; use `EnvelopeType` instead.

## 0.3.1

### Patch Changes

- 2d96f92: Improve envelope loop duration consistency so defaults to selected sample duration.

## 0.3.0

### Minor Changes

- ce36062: Add `SamplePlayer.getEnvelopeState()` / `applyEnvelopeState()` for serializable
  envelope snapshots, plus `EnvelopeState`, `PointEnvelopeShape` and
  `SampleEnvelopeType` exports. Every envelope mutator now emits a single
  `envelope:changed` message carrying the full state.

  `getEnvelope()` is deprecated. Prefer the state APIs.

  Envelope release behavior changed:

  - Looping envelopes no longer auto-release. The note is held until an explicit
    release, or until the loop is switched off, which fires the missed release.
  - Changing the sustain point mid-note resumes from the envelope's current
    position instead of restarting the curve, and now applies while looping too.

## 0.2.1

### Patch Changes

- 75982d0: Adjusting loop points for audiorate loop durations does not begin gliding towards target quantized pitch unless the target is closer to a different value then the current quantized value.

  `tuningOffset` on `setScale` now shifts the allowed periods upward in pitch for
  positive values. It previously shifted them down, opposite to every other semitone
  value in the package. It is also preserved across `setRootNote`, along with the octave range,
  `normalize`, and `snapToZeroCrossings`, which were all silently reset to defaults.

  Breaking for callers passing a nonzero `tuningOffset`: negate it to keep the old
  result.

## 0.2.0

### Minor Changes

- a6230a4: Breaking:

  - `SamplePlayer.enablePitch()` / `disablePitch()` → `setPitchEnabled(enabled: boolean)`.
  - Removed the `samplerToggles` export and the `SamplerToggleKey` / `SamplerToggleDescriptor`
    types. Call the player setters directly; labels and glyphs belong in the app.

## 0.1.6

### Patch Changes

- 1a06820: Add slider ARIA semantics, keyboard controls, and toggleable Shift-drag fine control to `KnobElement`.

## 0.1.5

### Patch Changes

- 92c5602: Improve geometric interpolation stability and preserve exact endpoint values.

## 0.1.4

### Patch Changes

- f63809c: Update WebMidi.js to 3.1.16 and rely on its bundled TypeScript declarations.
- 7bd3742: When compression is enabled, an explicit `threshold`, `ratio`, or `makeupGain` passed to `preProcessAudioBuffer` is now applied instead of being discarded when the crest factor analysis decides the audio doesn't need compression. The analysis only runs when none of the three are given.
- 960f10e: Rename `SamplerParamPatch` to `SamplerParams`; the old name stays as a deprecated alias for one minor. Replace the `TODO` types on `SampleLoader.loadSample` and `MacroParam.disconnect` with real signatures.
