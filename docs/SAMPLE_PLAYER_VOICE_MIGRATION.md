# Voice migration plan

Goal: one audio-thread processor per `SamplePlayer` owns voices, allocation and lifecycle. `SampleVoice` (now `VoiceEffects`) and `SampleVoicePool` go away. Part of [the roadmap](SAMPLE_PLAYER_ROADMAP.md), "Voice ownership".

## Target

- `SamplePlayer` → one worklet node → `InstrumentBus`.
- Notes, buffer and settings go in on one port. Voice reports come back.
- Per-voice effects are engine stages, shared by all voices, reorderable.

## Steps

Steps 1–5 (including 4a and 4b) are merged. Each remaining step is one or more PRs that can be ear-tested.

- [x] 1. Pure allocator in the engine ([#184](https://github.com/KristinnRoach/web-audio/pull/184)).
- [x] 2. Allocate on the audio thread; main thread mirrors ([#185](https://github.com/KristinnRoach/web-audio/pull/185)).
- [x] 3. One processor, one output per voice. Effects stay on the main thread, wired to the outputs.
- [x] 4a. Fold `SampleVoicePool` into `SamplePlayer`; stateless settings posted once, untagged ([#188](https://github.com/KristinnRoach/web-audio/pull/188)). Contract: [SAMPLE_PLAYER_PROCESSOR.md](SAMPLE_PLAYER_PROCESSOR.md).
- [x] 5. Pitch settings on the audio thread; it computes every note's rate ([#189](https://github.com/KristinnRoach/web-audio/pull/189)).
- [x] 4b. Voice state mirror into plain records on `SamplePlayer`; `SampleVoice` keeps only its effect chain and is renamed `VoiceEffects` ([#190](https://github.com/KristinnRoach/web-audio/pull/190)).
- [x] 6. Port per-voice effects (`VoiceEffects`) into the engine, one PR each:
  - [x] Filters (HPF/LPF in the voice engine; dropped `outputs[2i + 1]`).
  - [x] Feedback (per-voice harmonic feedback reusing `FeedbackDelay.js`; restores `hpf → feedback → lpf` order in the engine).
  - [x] AM (per-voice PolyBLEP oscillator in `shared/dsp/oscillator.js` + `VoiceAm`; restores `am → hpf → feedback → lpf` order in the engine and removes main-thread AM note-following).
- [ ] 7. Mix voices in the processor; single stereo output. Delete `VoiceEffects` (move duplicate `voiceSignalChain` rejection from `VoiceEffects.ts` into `SamplePlayer` first).

## Removed along the way

- Step 3 (done): shared `pools` map, buffer barrier, per-attempt pool id, one buffer copy per voice.
- Step 4a (done): `SampleVoicePool`, the same setting posted once per voice, a second `pool:allNotesOff` on each load.
- Step 4b (done): the one-voice processor a lone `SampleVoice` made, its standalone note path (`trigger`, `release`, `stop`, `voice:release`) and its message bus.
- Step 5 (done): fallback rate round trip (`pitchId`, `noteId`), shared-pitch shortcut in `noteOn`.
- Step 6: per-voice `BiquadFilterNode`s, `outputs[2i + 1]` filter-envelope control outputs, and `VoiceEffects.getParam` (filters, done); per-voice `HarmonicFeedback` nodes and main-thread feedback note-following (feedback, done); per-voice AM `LFO` / `GainNode`s and main-thread AM note-following / transpose forwarding (AM, done).

## Open

- Extra AM waveforms beyond `sine`/`triangle`/`sawtooth`/`square`/`pulse` (exotic `CustomLibWaveform`s and `PeriodicWave`) are deferred until needed; unsupported values warn and fall back to `pulse` ([#245](https://github.com/KristinnRoach/web-audio/issues/245)).
- Exact steal timing needs a pending note while the outgoing note fades ([#170](https://github.com/KristinnRoach/web-audio/issues/170)).
- Per-voice effect tails need a shared voice-lifecycle contract; until then per-voice feedback stops with the voice ([#239](https://github.com/KristinnRoach/web-audio/issues/239)).
- Per-voice metering (`getGainStages`) needs a source after step 7.
- Scheduled offline notes require `await player.flushMessages()` before resuming rendering ([#187](https://github.com/KristinnRoach/web-audio/issues/187)); suspension alone does not establish delivery. Bus effects and synced LFOs still follow notes through main-thread reports ([#246](https://github.com/KristinnRoach/web-audio/issues/246)). See the [delivery contract](SAMPLE_PLAYER_PROCESSOR.md#offline-delivery).

## After step 7

- Recheck every item under Open: close what is resolved and make sure the rest has an issue.
- Recheck the issues written around `VoiceEffects` ([#61](https://github.com/KristinnRoach/web-audio/issues/61), [#62](https://github.com/KristinnRoach/web-audio/issues/62), [#63](https://github.com/KristinnRoach/web-audio/issues/63)).
- Delete this doc and its links in [the roadmap](SAMPLE_PLAYER_ROADMAP.md) and [the processor contract](SAMPLE_PLAYER_PROCESSOR.md).
