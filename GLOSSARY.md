# Glossary

Plain-English definitions for key terms in this project. Use these exact words in code, comments, and replies.

## Timing and movement

Shared units and movement terms across DSP code, docs and conversations.

- **Source vs output vs musical**: Qualify positions and clocks by domain whenever they appear together. **Source** (`sourcePosition`, `sourceSamples`) is a location inside loaded audio data. **Output** (`outputFrame`, `outputTime`) is the audio engine's continuous playback clock. **Musical** (`beatPosition`, `tempoBpm`, `seqStep`) is reserved for future tempo and sequencer timing.
  - _Avoid_: bare "buffer" when referring to a source position or a processing block.
- **Sample**: One amplitude value on one channel, or one index in a source recording.
  - _Not to confuse with_: **frame** (one instant across all channels) or **block** (a batch of frames).
- **Frame** (audio frame / output frame): One audio instant across all channels together (a stereo pair is 1 frame). At 48 kHz there are 48,000 output frames per second.
  - _Not to confuse with_: **block** (128 frames by default in Web Audio) or an **FFT frame** (always qualify non-audio-clock frames).
- **Block**: One batch of frames processed in a single DSP callback (128 frames by default in Web Audio).
  - _Avoid_: "buffer" for a processing block.
- **Rate** (`*Rate`): Unsigned source traversal rate (`>= 0`) in source samples per output frame. Prefix with what advances: `readRate` (a read head or grain reading waveform samples) and `playheadRate` (the playhead travelling through the region).
  - _Avoid_: "speed" or signed rates, except the consumer-facing `speed` sampler param for `playheadRateMultiplier`. Fixed standard exceptions with their own units are `sampleRate` (frames/sec), `grainDensity` (grains/sec), LFO `frequency` (Hz) and musical `tempo`.
- **Multiplier** (`*Multiplier`): Dimensionless scaling factor applied to a rate (`1` leaves it unchanged; e.g. `rateMultiplier`, `grainRateMultiplier`, `playheadRateMultiplier`, or envelope `timeScale`).
- **Tuning MIDI note** (`tuningMidiNote`): The MIDI note a voice plays the source at: `DEFAULT_ROOT_MIDI_NOTE` plus the transpose plus the played MIDI note's offset from it, scaled by the pitch keytrack depth (1 plays the transposed MIDI note, 0 the transposed root). The voice glides it in semitones and plays it as its **tuning multiplier** (`tuningMultiplier`, from `midiNoteToRateMultiplier`), which the `playbackRate` param multiplies and `detune` adds cents on top of.
  - _Avoid_: `noteRate`, or "playbackRate" for the tuning multiplier.
- **Direction** (`*Direction`): Travel orientation, `+1` or `-1` in DSP (`'forward'` or `'reverse'` in APIs). Moving a position is always `position += direction * rate`, so freezing at `rate = 0` preserves orientation.
- **Pitch**: Musical pitch or interval only — Hz, MIDI note, semitones or cents.
  - _Not to confuse with_: **rate** (a resampling ratio, not a musical unit).
- **MIDI note** (`midiNote`, `midiNotes`): A MIDI note number, fractional for glide or tuning. Qualify it by role: `transposedMidiNote` (after the transpose), `tuningMidiNote`, `rootMidiNote` (plays the source at its own pitch, `DEFAULT_ROOT_MIDI_NOTE` = 60), `glideFromMidiNote`. Convert only with the `core-utils` helpers (`midiNoteToRateMultiplier`, `midiNoteToFrequency`, `semitonesToMultiplier`, `centsToMultiplier`).
  - _Avoid_: bare `note`/`notes`, `midi` or `soundingNote` for a MIDI note number. Bare "note" is the musical event (note on to note end).
- **Transpose** (`transposeSemitones`): Semitones added to every played MIDI note: `transpose()` plus `fineTune()` cents / 100.
  - _Avoid_: "pitch offset".
- **Jump**: An abrupt single-frame value change with no smoothing or glide.
  - _Avoid_: bare "step" for DSP movement or abrupt jumps; reserve "step" for future musical sequencer steps.
- **Tension** (`tension`): How much an envelope segment bends on its way to the next point. 0 is a straight line, positive moves fast first and eases in, negative starts slow.
  - _Avoid_: "curve", "linear" or "exponential" as a segment type.

## Sample player processor

Internal to the worklet (`src/worklets/processors/play/`). The public API is `SamplePlayer`.

- **Processor**: The host-facing audio unit for one player. Handles commands and parameters from the runtime host, advances the pool, and drives block rendering for all voices. _(Here: `SamplePlayerProcessor`.)_
  - _Not to confuse with_: **node**, the main-thread side (`SamplePlayer` / `AudioWorkletNode`) that sends it messages and receives its reports.
- **Voice**: Plays one note at a time (`SamplePlayerVoice`). Holds one voice's host-independent playback state and DSP rendering.
  - _Not to confuse with_: **voice slot** (`VoiceSlot`), which tracks allocator state around a voice, or the **voice index** (the `voice` field on messages, which also picks output `2i` and `2i + 1`).
  - _Avoid_: "voice engine" or bare "engine" for one voice.
- **Voice slot**: `VoiceSlot`. One seat in the pool (`this.voiceSlots` on the processor). Tracks allocator state (`AVAILABLE` / `PLAYING` / `RELEASING`, `midiNote`, `triggerTimestamp`) and holds its `voice` (`SamplePlayerVoice`) and `postMessage` callback.
  - _Avoid_: bare "slot" outside `VoicePool` (use `voiceSlot` / `voiceSlots` for clarity).
- **Pool**: `VoicePool`. Queues note events until they are due, asks the **allocator** which **voice slot** to use, and holds the pitch settings (transpose, pitch keytrack) shared by every voice.
- **Allocator**: `VoiceAllocator`. Picks which **voice slot** (`voiceSlots`) a note event starts, steals, retunes or releases. Default: a free slot, else the oldest releasing slot, else the oldest playing one.
- **Pool command vs voice command**: `pool:*` messages are player-wide and go through the pool (`noteOn`, `noteOff`, legato, pitch). `voice:*` messages set up or control one voice, or all voices when no `voice` index is given.
- **Trigger**: One start of a voice, identified by `triggerId`. Reports such as `voice:started` and `voice:ended` carry it so the node can match them to the note it asked for.
  - _Not to confuse with_: **note**, the MIDI note and velocity that a trigger plays.
- **Release vs stop vs ended**: **Release** starts the envelope's fade-out; the voice keeps sounding. **Stop** cuts the sound at its timestamp, and the allocator treats the voice as free right away. **Ended** (`voice:ended`) is the report that a voice has gone silent and is free again.
- **Trim vs loop**: **Trim** (`trimStart`/`trimEnd`) sets which part of the sample can play at all. **Loop** (`loopStart`/`loopEnd`) sets the part that repeats while the note is held. Both are in seconds.
- **Playback direction**: `'forward'` or `'reverse'`, set with `voice:setPlaybackDirection` and stored as the voice's `playbackDirection`.
  - _Avoid_: `reversePlayback`.
- **Flush**: A `flush` message the processor answers with `flushed` once every earlier message is handled. Used to wait until queued commands have reached the audio thread.

## Loops

How `SamplePlayerVoice` turns `loopStart`/`loopEnd` into what it plays (`engine/loop-*.js`, `engine/pitch-loop-glide.js`, `sample-player-voice.js`).

- **Region** (`PlaybackRegion`): A section of the source described by its start and length in samples, plus loop settings.
  - **Target region** (`#targetRegion`): What the requested loop (`loopStart` and `loopEnd` in seconds) becomes after trim, quantize, glide, keytrack and drift.
  - **Initial region** (`initialRegion`): A snapshot of the trim bounds at note start or the target region at loop entry and each wrap or turn.
  - **Active region** (`activeRegion`): Starts as a copy of the initial region and can shrink as the playhead moves. The `loop:range` report follows the target region before loop entry and the active region in the loop.
- **Pitch loop vs time loop**: Decided once from the requested loop's length. A **pitch loop** is at or below the pitch cutoff, so it repeats fast enough to sound as a tone; it can be quantized and glided. A **time loop** is longer and repeats a passage; it can be keytracked.
  - _Avoid_: "audio-rate loop" or "short loop" for a pitch loop.
- **Pitch cutoff**: The longest loop that counts as a pitch loop: the longest loop quantize period, else about 31 ms (one cycle of C1). In code: `pitchCutoff`.
  - _Avoid_: "pitch preservation threshold", "short-loop cutoff".
- **Loop quantize periods**: The allowed pitch-loop lengths, sent with `voice:setLoopQuantizePeriods`. A pitch loop snaps to the nearest one.
  - _Avoid_: "scale" for this list.
- **Loop length glide vs loop position glide**: How quickly a pitch loop moves to a new length (`setLoopLengthGlide`) or a new start (`setLoopPositionGlide`). Both are time constants in seconds; 0 jumps at once.
- **Keytrack loop**: Controls how a time loop's length follows the played note (`keytrackLoopAmount`, 0–1). With resampling, 0 keeps the length fixed in samples and 1 keeps the duration fixed in seconds across notes. With period stretching active, 0 keeps the duration fixed in seconds and 1 makes the duration shorter at higher notes and longer at lower notes.
- **Loop drift**: Small random changes to the loop end, rolled again every few wraps or turns so repeats sound less mechanical (`loopDurationDriftAmount`).
  - _Not to confuse with_: **pan drift**, the same idea applied to stereo position.
- **Loop mode**: How the playhead passes a loop edge. **Forward** jumps to the other edge (**wrap**). **Reverse** (loop start after loop end) turns around once, then wraps. **Ping-pong** turns around at every edge (**turn**). Reported as `loopMode`; set by loop point order and `voice:setLoopPingPong`.
  - _Not to confuse with_: **playback direction**, which sets which way the playhead approaches the loop. Both can be `'reverse'` and they combine, so say "reverse loop" or "reverse playback", never bare "reverse".
  - _Avoid_: "backward" for the loop mode.
- **Loop crossfade**: The grain fade at a wrap or turn. Lasts up to a quarter of the initial region length, or `LOOP_MOVE_CROSSFADE_SECONDS` of output time when the loop moves to a new start.

## Playback

How a voice reads the source (`engine/grain-pool.js`, `engine/playhead.js`).

- **Playhead** (`Playhead`): Tracks a voice’s position and direction. Its position is `initialRegion.start + phase` in source samples. At a boundary it wraps, turns, continues to the trim end or stops.
- **Main grain** (`grains.mainGrain`): Reads the recording at the playhead position. During period stretch it jumps by whole periods to stay near the playhead. The displayed position (`voice.playheadPosition`) follows the main grain.
- **Grain**: One read of the source. An **outgoing grain** continues from the main grain’s old position and fades out. A **spawned grain** is a finite windowed read layered alongside the main grain, with its own start, detune and pan. With **grain loop** on, a grain spawned inside the loop wraps or turns in its own copy of the initial region, fading a **tail** read at each edge. Public `grain*` controls and `voice:grains` refer to spawned grains.
  - _Avoid_: "read window" or "`Window`" for a grain.
- **Mix input**: One contribution to a single output frame. The voice collects a source position, gain, rate multiplier and pan for each contribution, then sums the inputs for each channel. A grain and its fading tail can contribute two inputs.
- **Grain pool**: `GrainPool`. The main grain and one ordered list of grains: up to `MAX_OUTGOING_GRAINS` outgoing grains (mixed newest inside oldest, faded over source samples) and up to `MAX_SPAWNED_GRAINS` spawned grains (summed additively, windowed over output frames). Each grain is heard only inside its audible range.
- **Shrink only**: Edits can pull the active boundary inward. If the playhead is already past it, the boundary takes effect immediately. Loop moves, extensions and length glide take effect at the next wrap or turn. Trim, the `loopEnd` envelope and an immediate length jump (`loopLengthGlide` 0) can shorten the active region immediately.
- **Timestretch**: Changes playback duration without changing pitch (`timestretch` in the voice, `setTimestretchMode`). The implementation is swappable per mode; say "timestretch" unless a mode matters. Its **fade head** is the read that fades out after a jump.
  - **Period stretch**: The `'period'` mode (`PeriodLockStretcher`): repeats or skips whole pitch periods.
  - _Avoid_: bare "stretcher", and "stretch" for anything that isn't timestretch.

## Param value smoothing

- **Smoothing**: Moving a value toward a target over time so changes don't click (`shared/dsp/smoothing.js`). Name helpers by method (`onePoleSmooth`), state by result (`smoothed`).
  - _Avoid_: "interpolation", which means reading between samples or points.
- **Ramp**: A move from A to B over a fixed duration.
- **Glide**: Smoothing or a ramp between values heard as musical pitches, such as note glide and loop length and position glide.
