# SamplePlayer ↔ SamplePlayerProcessor

The contract between `SamplePlayer` (main thread, `src/nodes/instruments/Sample/SamplePlayer.ts`) and its `SamplePlayerProcessor` (`src/worklets/processors/play/sample-player-processor.js`), as of [migration](SAMPLE_PLAYER_VOICE_MIGRATION.md) step 6 (filters, feedback, and AM). The processor holds the pitch settings and works out every note's tuning MIDI note; no main → processor message carries a rate.

This is an internal protocol. The processor registration name, worklet AudioParams, and port messages may change between releases. Apps should use `SamplePlayer` methods and events. Flag worklet changes in compatibility reviews only when they affect the public API or behavior.

## Node

`createSampleWorklet(context, voiceCount)` in `SamplePlayer.ts`; `voiceCount` is the player's `polyphony` (default 16).

- `processorOptions: { voiceCount }`, `numberOfInputs: 0`, `numberOfOutputs: voiceCount`.
- Output `i`: voice `i`'s stereo audio. The filter envelope modulates the voice's internal lowpass cutoff in cents directly inside the processor.
- AudioParams (`masterGain`, `pan`, `playbackRate`, `detune`, `loopStart`, `loopEnd`, `trimStart`, `trimEnd`, `loopDurationDriftAmount`) belong to the node and are shared by every voice. `SamplePlayer` sets them on its worklet: `trimStart`, `trimEnd`, `loopStart`, `loopEnd` (both at one event time when set together) and `loopDurationDriftAmount`; the pitch LFO drives `detune`.
- `trimStart`, `trimEnd`, `loopStart` and `loopEnd` are a-rate. Trim and time loops resolve once per block; loops shorter than twice the pitch cutoff follow their points per output frame. Loop points never move trim; both loop types stay within trim, except that a keytracked time loop can end in silence past it. The loop type comes from the requested length: a pitch loop keeps its quantized length (up to the trim length) and clamps its position into trim; a time loop clamps to trim, or loops all of trim when too little of it is inside. Inverted trim points (`trimStart > trimEnd`) reverse playback, XORed with the playback direction control.

## The `voice` tag

- Main → processor: a voice message with `voice: i` goes to voice `i`; one without `voice` goes to every voice. `pool:*` and `flush` are node-wide and ignore the tag.
- Processor → main: every report except `initialized`, `flushed` and `voice:loaded` carries the `voice` index it came from. `SamplePlayer` applies it to its record `voices[voice]`.
- `SamplePlayer` posts only untagged messages. Tagged messages remain for the voice tests in `src/worklets/processors/play/test/`, which drive voices directly.

## Main → processor

| type                              | fields                                                                                                     | tag      | sent by                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------- |
| `flush`                           | `id`                                                                                                       | untagged | `flushMessages()`                                                                   |
| `pool:noteOn`                     | `triggerId`, `timestamp`, `midiNote`, `velocity`, `glideTime`                                              | untagged | `play()`                                                                            |
| `pool:noteOff`                    | `midiNote`, `timestamp`                                                                                    | untagged | `release()`                                                                         |
| `pool:allNotesOff`                | `timestamp`                                                                                                | untagged | `releaseAll()`, so also every load and `dispose()`                                  |
| `pool:setLegato`                  | `value: LegatoSettings`                                                                                    | untagged | `init()`, `setLegato()`                                                             |
| `pool:setTransposeSemitones`      | `value` (semitones: transpose + fine tune)                                                                 | untagged | `init()`, `transpose()`, `fineTune()`, `commitPitch()`                              |
| `pool:setPitchKeytrack`           | `value` (keytrack depth, -1 to 1)                                                                          | untagged | `init()`, `setPitchKeytrack()`                                                      |
| `voice:setBuffer`                 | `buffer: Float32Array[]` (one per channel), `durationSeconds`                                              | untagged | `loadAudio()`, `cropSample()`, `commitPitch()`                                      |
| `voice:setZeroCrossings`          | `zeroCrossings: number[]`                                                                                  | untagged | same, when preprocessing found any                                                  |
| `voice:setPitchPeriods`           | `periods`, `hopSamples`                                                                                    | untagged | once per load while timestretch is `'period'`, or on switching to it                |
| `voice:setLoopQuantizePeriods`    | `value: number[]` (seconds)                                                                                | untagged | `init()`, `setLoopPitchQuantization()`                                              |
| `voice:setEnvelope`               | `target: 'gain' \| 'detune' \| 'pan' \| 'filter' \| 'loopEnd'`, `value`: resolved config or `null` (off)   | untagged | processor `initialized`, `updateEnvelope()`; `filter` only when the chain has `lpf` |
| `voice:setLoopLengthGlide`        | `value` (seconds)                                                                                          | untagged | `init()`, `setLoopLengthGlide()`                                                    |
| `voice:setLoopPositionGlide`      | `value` (seconds)                                                                                          | untagged | `init()`, `setLoopPositionGlide()`                                                  |
| `voice:reportPlayheadPosition`    | `value: boolean`                                                                                           | untagged | processor `initialized`, `enablePositionTracking()`                                 |
| `voice:setLoopEnabled`            | `value: boolean`                                                                                           | untagged | `init()`, `setLoopEnabled()`, sustain pedal                                         |
| `voice:setLoopPingPong`           | `value: boolean`                                                                                           | untagged | `setLoopPingPong()`                                                                 |
| `voice:setStartFromLoop`          | `value: boolean`                                                                                           | untagged | `init()`, `setStartFromLoop()`                                                      |
| `voice:setLoopUntilRelease`       | `value: boolean`                                                                                           | untagged | `init()`, `setLoopUntilRelease()`                                                   |
| `voice:setKeytrackLoopAmount`     | `value` (0..1)                                                                                             | untagged | `init()`, `setKeytrackLoopAmount()`                                                 |
| `voice:setPanDriftEnabled`        | `value: boolean`                                                                                           | untagged | `setPanDriftEnabled()`                                                              |
| `voice:setPlaybackDirection`      | `playbackDirection: 'forward' \| 'reverse'`                                                                | untagged | `setPlaybackDirection()`                                                            |
| `voice:setPlayheadRateMultiplier` | `value` (0..2)                                                                                             | untagged | `init()`, `setPlayheadRateMultiplier()`                                             |
| `voice:setTimestretchMode`        | `value: 'off' \| 'period'`                                                                                 | untagged | `init()`, `setTimestretchMode()`                                                    |
| `voice:setInterpolation`          | `value: 'linear' \| 'hermite' \| 'sinc'`                                                                   | untagged | `init()` if set before it, `setInterpolation()`                                     |
| `voice:setGrainMix`               | `value` (0..1 main / spawned grain balance, 0 = main grain only)                                           | untagged | `init()`, `setGrainMix()`                                                           |
| `voice:setGrainSize`              | `value` (seconds)                                                                                          | untagged | `init()`, `setGrainSize()`                                                          |
| `voice:setGrainStartRandom`       | `value` (0..1; 1 = ± half the loop region or trim range)                                                   | untagged | `init()`, `setGrainStartRandom()`                                                   |
| `voice:setGrainDensity`           | `value` (1..100 grains/s average)                                                                          | untagged | `init()`, `setGrainDensity()`                                                       |
| `voice:setGrainShape`             | `value` (0..1 window taper; each fade lasts `shape / 2`, 1 = full Hann)                                    | untagged | `init()`, `setGrainShape()`                                                         |
| `voice:setGrainLoop`              | `value` (boolean)                                                                                          | untagged | `init()`, `setGrainLoop()`                                                          |
| `voice:setGrainPitch`             | `value` (-24..24 semitones)                                                                                | untagged | `init()`, `setGrainPitch()`                                                         |
| `voice:setGrainDetune`            | `value` (0..50 ± cents)                                                                                    | untagged | `init()`, `setGrainDetune()`                                                        |
| `voice:setGrainSpread`            | `value` (0..1 ± pan)                                                                                       | untagged | `init()`, `setGrainSpread()`                                                        |
| `voice:setEffectChain`            | `value: SampleVoiceChainNode[]` (engine applies supported stages in order: `am`, `hpf`, `feedback`, `lpf`) | untagged | `init()`                                                                            |
| `voice:setHpfCutoff`              | `value` (Hz), optional `smoothingTime` (seconds; 0 jumps)                                                  | untagged | `init()`, `setHpfCutoff()` (`pre`)                                                  |
| `voice:setLpfCutoff`              | `value` (Hz), optional `smoothingTime` (seconds; 0 jumps)                                                  | untagged | `init()`, `setLpfCutoff()` (`pre`, `all`)                                           |
| `voice:setFeedbackAmount`         | `value` (0..1 macro; 0 bypasses)                                                                           | untagged | `init()`, `setFeedbackAmount()` (non-monophonic), `setFeedbackMode()`               |
| `voice:setFeedbackDecay`          | `value` (0..1)                                                                                             | untagged | `init()`, `setFeedbackDecay()`                                                      |
| `voice:setFeedbackLowpassCutoff`  | `value` (100..16000 Hz), optional `smoothingTime` (seconds; 0 jumps)                                       | untagged | `init()`, `setFeedbackLowpassCutoff()`                                              |
| `voice:setFeedbackPitchScale`     | `value` (0.25..4 delay multiplier), optional `smoothingTime` (seconds; 0 jumps)                            | untagged | `init()`, `setFeedbackPitchScale()`                                                 |
| `voice:setAmDepth`                | `value` (0..1, mapped to 0..0.95; 0 bypasses), optional `smoothingTime` (seconds; 0 jumps)                 | untagged | `init()`, `setModulationDepth('AM', ...)`                                           |
| `voice:setAmOctaveOffset`         | `value` (-4..3 octaves), optional `smoothingTime` (seconds; 0 jumps)                                       | untagged | `init()`, `setAMModOctaveOffset()`                                                  |
| `voice:setAmWaveform`             | `value`: `'sine' \| 'triangle' \| 'sawtooth' \| 'square' \| 'pulse'`, optional `dutyCycle`                 | untagged | `init()`, `setModulationWaveform('AM', ...)`                                        |

The processor also handles `voice:start` (`triggerId`, `timestamp`, `midiNote`, `velocity`, `glideTime`, `glideFromMidiNote`) and `voice:stop` (`timestamp`), tagged or not. Nothing on the main thread sends them; they stay because the voice tests start and stop voices with them (and read the first voice through the processor's `voiceSlot`/`voice` fields). `voice:start` gets its tuning MIDI note from the pool like a `pool:noteOn`.

## Processor → main

| type              | fields                                                                                                    | notes                                                                                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `flushed`         | `id`                                                                                                      | untagged acknowledgement of `flush`; all preceding port messages have been handled.                                                                                            |
| `initialized`     | none                                                                                                      | untagged, once, from the constructor. The player then posts the settings marked above.                                                                                         |
| `voice:loaded`    | `durationSeconds`, `time`                                                                                 | untagged, one per `voice:setBuffer`, after every addressed voice has the buffer (all voices when untagged; only the tagged voice otherwise). The player emits `sample:loaded`. |
| `voice:started`   | `triggerId`, `midiNote`, `velocity`, `timestamp`, `glideTime`, `glideFromMidiNote`                        | allocator picked this voice; posted before the voice starts, so it precedes its reports.                                                                                       |
| `voice:retuned`   | `midiNote`, `timestamp`, `glideTime`                                                                      | legato retune, tuning already set; also when a note-off returns to an earlier held note.                                                                                       |
| `voice:releasing` | none                                                                                                      |                                                                                                                                                                                |
| `voice:ended`     | `triggerId`                                                                                               | the note finished, or a buffer swap dropped it. The player emits `voice:stopped`.                                                                                              |
| `loop:range`      | `loopStart`, `loopEnd`, `triggerId`; playing: `loopMode`, `isInPitchLoop`; idle: `keytrackAmount`, `idle` | throttled; `idle` reports describe the next note and are dropped on the main thread.                                                                                           |
| `trim:range`      | `trimStart`, `trimEnd`, `inverted`, `triggerId`                                                           | throttled.                                                                                                                                                                     |
| `voice:position`  | `position` (fraction of the sample, can pass 1), `triggerId`                                              | ~60 Hz, only while position tracking is on.                                                                                                                                    |
| `voice:grains`    | `grains` (`position`, `start`, `gain`, `pan`, `detuneCents` per spawned grain), `triggerId`               | ~60 Hz while position tracking is on and grains sound; one empty report after the last.                                                                                        |

## Pitch

- `VoicePool` holds the transpose (`transposeSemitones`) and the pitch keytrack depth. A played MIDI note's tuning MIDI note is `DEFAULT_ROOT_MIDI_NOTE + transposeSemitones + keytrackSemitones(midiNote, pitchKeytrack)`: depth 1 plays the transposed MIDI note, 0 plays every note at the transposed root. The pool computes it for a started note and its glide origin, for legato and fallback retunes, and for a `voice:start`. The voice glides it in semitones (a one-pole with the glide time as time constant, like `setTargetAtTime` on detune), so glides up and down have the same shape, and plays it as `midiNoteToRateMultiplier(tuningMidiNote, DEFAULT_ROOT_MIDI_NOTE)`, which the `playbackRate` param multiplies.
- The glide origin is the last MIDI note applied, or the earlier held note a fallback returned to; 60 before the first note. `glideFromMidiNote` in `voice:started` is that played MIDI note, `null` without glide.
- A transpose or pitch keytrack change retunes voices that have a note at the processor's `currentTime` when handled, with a 0.001 s time constant.
- `InstrumentBus` keeps its own copy of the transpose offset for monophonic bus feedback. Per-voice feedback and AM run on the audio thread and follow `VoicePool`'s transposed MIDI note directly.

## Ordering the code relies on

- The port is FIFO. `voice:setBuffer` is posted before any `pool:noteOn` meant for it, so the note never reaches a voice without its audio; `play()` checks only that a buffer was posted, not that `voice:loaded` came back.
- `pool:allNotesOff` goes out before `voice:setBuffer`. Notes scheduled on the old buffer go with it.
- `voice:setPitchPeriods` follows `voice:setBuffer`: a new buffer clears the periods.
- Settings posted before `initialized` arrive are queued and applied in order; `initialized` only tells the player its voices are on defaults and need the player's envelopes and position tracking.
- `voice:started` is posted before the voice's first `loop:range`/`trim:range`, so the main thread knows the note's `triggerId` before ranges for it arrive.

### Offline delivery

`OfflineAudioContext.suspend(0)` pauses rendering, but posting a message and immediately calling `resume()` does not order its delivery before rendering. Rendering can finish before the processor receives the note ([#187](https://github.com/KristinnRoach/web-audio/issues/187)).

After setup and scheduling, await `player.flushMessages()` before resuming. It posts `flush` on the same FIFO port; the processor replies `flushed` after handling earlier messages. Scheduled notes have entered the queue, but still start only when due. This is independent of the constructor's `initialized` report, which does not acknowledge later commands.

`flushMessages()` requires completed `init()`. Calls have distinct ids; disposal rejects outstanding calls. It confirms only preceding port messages, not AudioParam automation, messages posted later, or main-thread AM/feedback and bus reactions to reports during rendering. Full offline effects timing remains separate work after migration step 6.

## Voice state on the main thread

`SamplePlayer.#receive` keeps one record per voice, `{ midiNote, triggerId, effects }`, and emits on the player's own bus. The audio thread (`VoicePool` / `VoiceSlot`) owns voice state and may be ahead of these records; `midiNote` is the last reported note, or null once it is reported ended. Voice reports go out with the voice's id as `senderId` and as `voiceId`. `sample:loaded` is the exception: its `senderId` is the last voice's and it has no `voiceId`.

| report                                                       | record                                                                                                            | upstream                                                                                                     |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `voice:started`                                              | a voice with `midiNote !== null` was stolen: `voice:stopped` for its old note first; then `midiNote`, `triggerId` | bus `followNote` and LFO sync, `voice:started` (`voiceId`, `midiNote`, `velocity`, `timestamp`, `glideTime`) |
| `voice:retuned`                                              | only while `midiNote !== null`: `midiNote`                                                                        | bus and LFOs follow, `voice:retuned` (`voiceId`, `midiNote`, `timestamp`, `glideTime`)                       |
| `voice:releasing`                                            | only while `midiNote !== null`                                                                                    | `voice:releasing` (`voiceId`, `midiNote`)                                                                    |
| `voice:ended`                                                | only for the current `triggerId` while `midiNote !== null`: `midiNote` null                                       | `voice:stopped` (`voiceId`, `midiNote`)                                                                      |
| `loop:range`, `trim:range`, `voice:position`, `voice:grains` | dropped when `idle`, when `midiNote === null`, or for another `triggerId`                                         | same type, `triggerId` replaced by `voiceId` and `midiNote`                                                  |

`dispose()` emits `voice:stopped` for every voice still sounding.

## Main-thread structure

| piece          | holds                                                                                                    | does                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `SamplePlayer` | the worklet, `voices[]` records, the buffer, legato and pitch settings, envelope configs, other settings | `init`, `loadAudio`, `dispose`; `play`, `release`, `releaseAll`; `#post` to and `#receive` from the processor; sets the worklet's AudioParams |
| `VoiceEffects` | one voice's passthrough wrapper (source → out), its `nodeId`                                             | built and wired in its constructor (output `i`); `connect`, `disconnect`, `getGainStages`, `dispose` (deleted in migration step 7)            |

## Usage

```ts
// SamplePlayer.init(), shortened
const worklet = createSampleWorklet(context, polyphony);
const voices = Array.from({ length: polyphony }, (_, voiceIndex) => ({
  midiNote: null,
  triggerId: 0,
  effects: new VoiceEffects(context, worklet, voiceIndex),
}));
// e.g. voice:started → voices[3] midiNote=60, effects follow, voice:started emitted upstream
worklet.port.onmessage = ({ data }) => this.#receive(data);

// play(60): untagged, the processor picks the voice when the note is due
worklet.port.postMessage({
  type: 'pool:noteOn',
  triggerId: 1,
  timestamp: context.currentTime,
  midiNote: 60,
  velocity: 100,
  glideTime: 0,
});
// ...later: { type: 'voice:started', voice: 3, triggerId: 1, midiNote: 60, ... }
```
