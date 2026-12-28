---
'@kidlib/web-audio': minor
---

Ported per-voice effects (HPF, LPF, harmonic feedback, and AM) and voice mixing into `SamplePlayerProcessor`, and added `loopUntilRelease` (#236, #237, #238, #241).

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
