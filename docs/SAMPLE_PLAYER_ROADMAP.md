# Sample player roadmap

Goal: a small, stable sampler core that morphing, granular and anti-aliasing can build on, and that can later serve as a starting point for hardware, native apps and plugins (VST, CLAP). The web-audio library must keep working throughout.

## Core model

How the voice works today:

1. **Playhead:** tracks position and direction within the active region. It starts in the trim range and copies the target region at loop entry and each wrap or turn. The main grain reads at the playhead position, or near it during period stretch.
2. **Pitch loop vs time loop,** decided once per region:
   - **Pitch loop:** quantize, length and position glide. Morphing goes here.
   - **Time loop:** keytrack, zero-crossing snap, tempo sync later.
3. **Grains:** the main grain hands off to a fading outgoing grain at a wrap, turn or trim end. The voice collects mix inputs from grains and the timestretch fade head for each frame. Each input uses a `SourceReader` and an interpolation kernel.

Features that need the source buffer or playhead live in the voice; audio-in, audio-out effects can be separate processors. Add engine files when a feature arrives, and move code to `shared/` only once it is clearly generic.

## Steps

Each step is one or more small PRs with no audible change, unless noted.

1. **Safety net — complete:** render tests and a 16-voice timing baseline ([baseline](SAMPLE_PLAYER_BASELINE.md)).
2. **Cleanup — complete:** removed multiple-buffer playback and tempo sync; preserved in the `sample-player-before-cleanup` tag.
3. **Research — moved** to step 7.
4. **Split, then simplify — complete:** the voice has no AudioWorklet globals, pure loop stages, one list of mix inputs and a `PlaybackRegion` ([#145](https://github.com/KristinnRoach/web-audio/pull/145)–[#149](https://github.com/KristinnRoach/web-audio/pull/149)). Loop changes latch at the next wrap or turn ([#214](https://github.com/KristinnRoach/web-audio/pull/214)).

### 5. Loop phase and grains — in progress

Engine only; the `SamplePlayer` API stays as it is. Modelled on [Spotykach](https://github.com/Synthux-Academy/Spotykach) (MIT, C++ on the Daisy Seed).

- Replace the absolute playhead with a loop anchor plus a phase within the initial region — done: the playhead position is `initialRegion.start + phase`. Length glide takes effect at a wrap or turn.
- Use grains for every source of mix inputs. Outgoing and spawned grains share one grain model and list; the main grain and the timestretch fade head are still separate. `grainLoop` keeps spawned grains inside the loop region latched when they spawned (B); following the playhead's current region instead (C) would read that region in place of the copy. A unison stack (continuous copies, evenly detuned, period-locked to the main grain) was tried and dropped: detuned copies of the same audio at small offsets sound like a phaser or flanger.
- The playhead sets the timing. When stretch stops, the playhead moves to the main grain’s position (at most one period, more where a keytracked loop runs past trim). Deferred: a phase-aware handoff, loop entry on the playhead alone, and the timestretch fade head as a grain ([#222](https://github.com/KristinnRoach/web-audio/pull/222)).
- Play normal playback and loops as one system: use the same edge fade and direction rules for trim and loop boundaries.
- The active region can shrink while playing. An edit that pulls its boundary behind the playhead triggers the edge fade immediately.
- Open: the boundary between time loops and pitch loops should need no special case to cross smoothly.

### 6. Features

After step 5. Prototype each on a branch. Order is a suggestion.

- **A. Morphing:** for pitch loops, crossfade between region positions at the same phase. Reference: [#151](https://github.com/KristinnRoach/web-audio/pull/151) (conflicts with `main`). Keep position glide (`setLoopPositionGlide`, default 0) as an option: its tape-like pitch bend is intended.
- **C. Anti-aliasing:** Hermite and band-limited sinc kernels landed in [#162](https://github.com/KristinnRoach/web-audio/pull/162). Remaining: loop-aware source reads (short loops can read past their edges) and handling rates above 8, where sinc stops widening; start from `prototype/rate-8-loop-prefilter`. After A, since moving between band-limited tables at audio rate [can add sidebands](https://www.kvraudio.com/forum/viewtopic.php?p=8105138) (forum source, verify).
- **B. Granular:** more windows, for timestretch modes and simple effects such as detune and widening.
- **D. Audio-rate modulation:** move selected modulators to the audio thread when needed. Loop moves apply at each wrap or turn, so continuous position modulation needs its own path, such as a morph amount.

### 7. Port

Not needed for the features. Answer these in order, since each answer can change or cancel the ones below it. The render tests provide the reference output.

| #   | Question                                                                                                                                                                                 | Depends on |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | How should web and native share DSP? One native core compiled to WASM, separate JS and native engines checked against shared renders.                                                    | None       |
| 2   | Is keeping the JS engine beneficial after a port? Weigh fast prototyping, fallback and reference output against maintaining two engines.                                                 | 1          |
| 3   | If there is a native core, Rust or C++? Compare WASM, plugin and hardware tooling. Spotykach is one C++ reference, not a decision.                                                       | 1          |
| 4   | Where does sample memory live, and is `SharedArrayBuffer` needed? Compare per-voice copies, one shared store and shared memory, including the cross-origin isolation cost for consumers. | 1          |
| 5   | What engine boundary does this need? Run a small throwaway spike outside the refactor to check bundling, memory and CPU against JS.                                                      | 3, 4       |
| 6   | Port before or after the features?                                                                                                                                                       | 2, 5       |

Port-ready rules:

- The voice doesn't touch `port`, `currentTime` or `sampleRate` globals.
- No allocation while rendering: preallocate, and use plain numbers and typed arrays.
- No JS-specific tricks in DSP code.

## Voice ownership — complete

One processor per `SamplePlayer` owns the sample, allocation, notes, pitch, envelopes and per-voice effects, and mixes the voices to one stereo output. See the [processor contract](SAMPLE_PLAYER_PROCESSOR.md). Follow-ups: steal fades ([#170](https://github.com/KristinnRoach/web-audio/issues/170)), effect tails ([#239](https://github.com/KristinnRoach/web-audio/issues/239)), extra AM waveforms ([#245](https://github.com/KristinnRoach/web-audio/issues/245)) and bus effects and synced LFOs that follow notes from the main thread ([#246](https://github.com/KristinnRoach/web-audio/issues/246)).

## Later decisions

Not needed until we reach them:

- Morph frame spacing, and whether it snaps to the quantized period
- Anti-aliasing method and memory budget
- Grain count and envelope
- Live boundaries: let edits also extend the active region, if shrink only stops being enough (reference: `prototype/time-loop-mid-pass-edits`)
- Background analysis for `detectPitchPeriods`, if it is kept and must handle long recordings
- Splitting state machines out of `SamplePlayerVoice` (loop glides, drift, range reporting) if it gets crowded or before porting
- Hardware board
