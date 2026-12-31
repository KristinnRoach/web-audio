// One voice's playback state and rendering, free of AudioWorklet globals. The caller
// passes in the sample rate, block position and random source; messages go out through
// `postMessage`, synchronously, in the order they occur.

import { findNearestZeroCrossing } from '@/worklets/shared/utils/findNearestZeroCrossing.js';
import { onePoleSmoothingCoefficient, onePoleSmooth } from '@/worklets/shared/dsp/smoothing.js';
import { PeriodLockStretcher } from '@/worklets/shared/dsp/period-lock-stretch.js';
import {
  GrainPool,
  MAX_OUTGOING_GRAINS,
  MAX_SPAWNED_GRAINS,
  OUTGOING_GRAIN,
  SPAWNED_GRAIN,
  windowGain,
} from './grain-pool.js';
import { EDGE_END, EDGE_LOOP, EDGE_NONE, isApproaching, Playhead } from './playhead.js';
import { PlaybackRegion } from './playback-region.js';
import { keytrackSemitones } from '@/worklets/shared/dsp/keytrack.js';
import { randomOffset } from '@/worklets/shared/dsp/random.js';
import {
  centsToMultiplier,
  DEFAULT_ROOT_MIDI_NOTE,
  midiNoteToRateMultiplier,
  rateMultiplierToMidiNote,
  semitonesToMultiplier,
} from '@/utils/music-theory/utils/core-utils.ts';
import { ClampedSourceReader } from '@/worklets/shared/dsp/source-reader.js';
import { SvfFilter } from '@/worklets/shared/dsp/svf-filter.js';
import { CUTOFF_SMOOTHING_SEC, HPF_Q, LPF_Q } from '@/constants/defaults/BiquadFilter.ts';
import { clampHz, maxSafeHz, MIN_HZ } from '@/nodes/params/audioparam-utils.ts';
import { VoiceEnvelopes } from './voice-envelopes.js';
import { VoiceFeedback } from './voice-feedback.js';
import { VoiceAm } from './voice-am.js';
import { readSource, SincKernel } from '@/worklets/shared/dsp/interpolation-kernels.js';
import { driftLoopEnd, driftRollInterval, quantizeLoopLength } from './loop-length.js';
import { PitchLoopGlide } from './pitch-loop-glide.js';

// Glides settle on their target within this many semitones (0.0001 cents).
const TUNING_SNAP_SEMITONES = 1e-6;
// Snap smoothed filter cutoffs once within this distance in Hz.
const CUTOFF_SNAP_HZ = 1e-3;
// Per-voice effect stage codes (ordered per voiceSignalChain).
const EFFECT_HPF = 1;
const EFFECT_LPF = 2;
const EFFECT_FEEDBACK = 3;
const EFFECT_AM = 4;
const EFFECT_STAGE_CODES = {
  hpf: EFFECT_HPF,
  lpf: EFFECT_LPF,
  feedback: EFFECT_FEEDBACK,
  am: EFFECT_AM,
};
const MAX_EFFECT_STAGES = 4;

const DEFAULT_PITCH_CUTOFF_SECONDS = 1 / 32.703;
// Loop jump and turn crossfade length in source samples (~5 ms at 48 kHz).
const LOOP_CROSSFADE_SAMPLES = 256; // reasonable: 32 - 1024
// Looping spawned-grain wrap/turn crossfade in output seconds, capped to a quarter of the loop.
const GRAIN_LOOP_CROSSFADE_SECONDS = 0.012; // reasonable: 0.005 - 0.025
// Crossfade at the edge where a loop moves to a new start, in output seconds, so it
// sounds the same at every note. Longer than a plain wrap to smooth scanning between
// different waveforms. Short loops can exceed MAX_OUTGOING_GRAINS while moving, dropping
// the oldest grain early; more grains made no audible difference in listening tests.
const LOOP_MOVE_CROSSFADE_SECONDS = 0.02; // reasonable: 0.005 - 0.05
// U-turn crossfade: a ping-pong or reverse-loop turn has no jump, but its slope
// reverses in one frame (a corner, audible at zero crossings). The crossfade
// rounds it off, at the cost of a brief level dip. Not standard sampler practice;
// false restores bare turns.
const LOOP_TURN_CROSSFADE = true;
// Source-domain fade into a loop's silence padding; not a note release.
const TAIL_FADE_SAMPLES = 64;
// Note-boundary de-click ramps, independent of pitch, direction and the musical
// amp envelope. Keep these in output frames; grain fades follow source position.
// Host stop: ~1.3 ms at 48 kHz.
const STOP_FADE_FRAMES = 64;
// Tiny opening ramp in output frames (~0.33 ms at 48 kHz).
const START_FADE_FRAMES = 16;
// Pan drift smoothing, so channel gains don't jump and click on a new roll. Tune by ear.
const PAN_DRIFT_SMOOTHING_SECONDS = 0.02;
// Spawned grain pitch (semitones) and detune (± cents) limits; defaults come from SamplePlayer.
const SPAWNED_GRAIN_MAX_PITCH_SEMITONES = 24;
const SPAWNED_GRAIN_MAX_DETUNE_CENTS = 50;
// Spawn gap randomness: ± this fraction of the average gap, so the average rate is grainDensity.
const SPAWN_GAP_RANDOM = 0.5;
// Loop drift depth at loopDurationDriftAmount 1, in octaves of loop length. A pitch loop's
// length is its pitch, so it drifts by semitones; a time loop by up to an octave.
const PITCH_LOOP_DRIFT_OCTAVES = 2 / 12;
const TIME_LOOP_DRIFT_OCTAVES = 1;
// Smoothing for the main and spawned grain mix gains when grainMix or the expected overlap changes.
const GRAIN_MIX_SMOOTHING_SECONDS = 0.02;

// Grain gains snap only when the remaining distance is strictly below 1e-6.
function smoothMixGain(value, target, coefficient) {
  const next = onePoleSmooth(value, target, coefficient);
  return Math.abs(target - next) < 1e-6 ? target : next;
}

// 1 inside [audibleStart, audibleEnd), ramping to 0 at either edge, 0 outside.
function audibleGain(position, audibleStart, audibleEnd) {
  if (audibleStart === -Infinity && audibleEnd === Infinity) return 1;
  const distance = Math.min(position - audibleStart, audibleEnd - position);
  return Math.max(0, Math.min(1, distance / TAIL_FADE_SAMPLES));
}

function panGain(channel, numChannels, pan) {
  if (numChannels !== 2) return 1;
  return channel === 0 ? 1 - Math.max(0, pan) : 1 - Math.max(0, -pan);
}

// Mean power of one spawned grain: its window (fades) times its random pan, sampled from
// the functions that shape it so this follows changes to either.
function spawnedGrainPower(shape, spread) {
  const steps = 64;
  let windowPower = 0;
  let panPower = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    windowPower += windowGain(t, 1, shape / 2) ** 2;
    const pan = (2 * t - 1) * spread;
    panPower += (panGain(0, 2, pan) ** 2 + panGain(1, 2, pan) ** 2) / 2;
  }
  return (windowPower / steps) * (panPower / steps);
}

/**
 * Resolves two raw points into an ordered range inside [lo, hi], at least
 * `minLength` long (or as long as the bounds allow). Points arrive raw from the
 * main thread, so either may be set first and they may be equal.
 */
// Reused result: callers read it immediately, and this runs per output frame.
const resolvedRange = [0, 0];
function resolveRange(a, b, lo, hi, minLength) {
  let start = Math.min(Math.max(Math.min(a, b), lo), hi);
  let end = Math.min(Math.max(Math.max(a, b), lo), hi);
  if (end - start < minLength) {
    // Grow the end, then pull the start back if the end hit the upper bound
    end = Math.min(start + minLength, hi);
    start = Math.max(lo, end - minLength);
  }
  resolvedRange[0] = start;
  resolvedRange[1] = end;
  return resolvedRange;
}

// Whether `other` has the same value for every field of `fields`.
function hasSameValues(fields, other) {
  for (const key in fields) {
    if (fields[key] !== other[key]) return false;
  }
  return true;
}

export class SamplePlayerVoice {
  #loopDriftEdgeCount = 0;
  #driftPending = true;
  #random;
  #postMessage;
  #panDriftEnabled;
  #panDriftCoefficient;
  #tuningMidiNoteTarget;
  #tuningCoefficient;
  #transposedMidiNote;
  #transposedMidiNoteTarget;
  #transposedCoefficient;
  #velocityGain;
  #pendingRetunes;
  #targetRegion;
  #playhead;
  #keytrackLoopAmount;
  // Ear-test prototype: scales the playhead rate (0 freezes).
  #playheadRateMultiplier = 1;
  #pitchLoopGlide;
  #positionParams;
  #trimRange;
  #previousRequestedLoop;
  #trimMessage;
  #loopMessage;
  #positionMessage;
  #mixInputCount;
  #idleLoopInputs;
  #idleLoopKey;
  #idleLoopPostTime;
  #loopQuantizePeriods;
  #zeroCrossings;
  #postedRanges;
  #grainsPostTime;
  #postedGrainCount;
  #needsStartPosition;
  #inLoop;
  #previousPlayheadRate;
  #currentLoopDrift; // octaves
  #currentPanDrift;
  #smoothedPanDrift;
  #released;
  #loopReleased;
  #stopFadeFrames;
  #constantFlags;
  #grainMix;
  #grainSeconds;
  #grainStartRandom;
  #grainDensity;
  #grainShape;
  #spawnCountdown;
  #grainLoop;
  #grainPitchSemitones;
  #grainDetuneCents;
  #grainSpread;
  #spawnedGrainPower;
  #grainLoopRegion;
  #mainGrainMixGain;
  #grainMixGain;
  #grainMixCoefficient;
  #loopShrinkLength;
  #stretching;
  #effectChain;
  #effectCount;
  #hasHpf;
  #hasLpf;
  #hasFeedback;
  #hasAm;
  #hpf;
  #lpf;
  #feedback;
  #am;
  #hpfCutoffTarget;
  #hpfCutoffSmoothed;
  #hpfCutoffCoefficient;
  #lpfCutoffTarget;
  #lpfCutoffSmoothed;
  #lpfCutoffCoefficient;

  /**
   * @param {Object} options
   * @param {number} options.sampleRate - Context sample rate
   * @param {() => number} options.random - Random values in [0, 1)
   * @param {(message: Object) => void} options.postMessage - Receives outgoing messages
   */
  constructor({ sampleRate, random, postMessage }) {
    this.sampleRate = sampleRate;
    this.#random = random;
    this.#postMessage = postMessage;

    // Only set properties that should persist across resets.
    this.buffer = null;

    this.loopEnabled = false;
    this.playbackDirection = 'forward';
    // Note-on starts at the loop instead of trim while looping is on.
    this.startFromLoop = false;
    // Note-off exits the loop at its boundary and continues to the trim end.
    this.loopUntilRelease = false;
    this.#panDriftEnabled = true;
    this.#panDriftCoefficient = onePoleSmoothingCoefficient(
      PAN_DRIFT_SMOOTHING_SECONDS,
      sampleRate,
    );

    this.reportPlayheadPosition = false;

    // Per-note values from voice:start. The voice glides tuningMidiNote in semitones and
    // plays it as tuningMultiplier, which the playbackRate param multiplies.
    this.tuningMidiNote = DEFAULT_ROOT_MIDI_NOTE;
    this.tuningMultiplier = 1;
    this.#tuningMidiNoteTarget = DEFAULT_ROOT_MIDI_NOTE;
    this.#tuningCoefficient = 1;
    // The transposed MIDI note glides alongside it for pitch-following effects (feedback, AM).
    this.#transposedMidiNote = DEFAULT_ROOT_MIDI_NOTE;
    this.#transposedMidiNoteTarget = DEFAULT_ROOT_MIDI_NOTE;
    this.#transposedCoefficient = 1;
    this.#velocityGain = 1;
    // Retunes waiting for their frames (setTuningMidiNote), in timestamp order.
    this.#pendingRetunes = [];

    // Gain is unity unless its slot is active; detune adds to the param (see voice-envelopes.js).
    this.envelopes = new VoiceEnvelopes(sampleRate);
    /** @type {import('@/worklets/shared/dsp/interpolation-kernels.js').InterpolationMode} */
    this.interpolation = 'hermite';
    this.enableEdgeFades = true; // Fade a grain out at every edge
    // The main grain, outgoing crossfade grains, and finite spawned grains.
    // Neutral starting values (positive placeholders for size/density); SamplePlayer sends
    // samplerParams defaults at init().
    this.grains = new GrainPool();
    this.#grainMix = 0;
    this.#grainSeconds = 0.1;
    this.#grainStartRandom = 0;
    this.#grainDensity = 1;
    this.#grainShape = 0;
    this.#spawnCountdown = 0;
    this.#grainLoop = false;
    this.#grainPitchSemitones = 0;
    this.#grainDetuneCents = 0;
    this.#grainSpread = 0;
    this.#spawnedGrainPower = spawnedGrainPower(this.#grainShape, this.#grainSpread);
    this.#grainMixCoefficient = onePoleSmoothingCoefficient(
      GRAIN_MIX_SMOOTHING_SECONDS,
      sampleRate,
    );
    // Reused per spawn: the loop region a looping spawned grain copies.
    this.#grainLoopRegion = {
      start: 0,
      length: 0,
      direction: 1,
      pingPong: false,
      edgeFadeLength: 0,
    };
    // Recompute the target region in place as the controls change.
    this.#targetRegion = new PlaybackRegion();
    // The playhead copies the target region at loop entry. Later changes are
    // heard at the next wrap or turn, or sooner when they pull its end in.
    this.#playhead = new Playhead();
    // Ping-pong turns around at both loop edges and overrides loop edge order.
    this.loopPingPong = false;
    // Keytrack loop. Resampling: 0 = loop length fixed in samples (loop time shortens as you
    // play higher), 1 = real-time loop duration constant across notes. Period stretch reverses this:
    // 0 = constant loop time, 1 = loop time / readRate.
    this.#keytrackLoopAmount = 0;

    this.timestretch = new PeriodLockStretcher(sampleRate);

    // Glide time constants for pitch loops, not arrival times (~95% after 3x).
    // 0 = immediate; SamplePlayer sends samplerParams defaults at init().
    this.#pitchLoopGlide = new PitchLoopGlide(sampleRate, 0, 0);

    this.#positionParams = {
      trimStartSamples: 0,
      trimEndSamples: 0,
      loopStartSamples: 0,
      loopEndSamples: 0,
    };
    this.#trimRange = { startSamples: 0, endSamples: 0, inverted: false };
    this.#previousRequestedLoop = { start: null, end: null, endOffset: 0 };
    this.#trimMessage = { type: 'trim:range', trimStart: 0, trimEnd: 0, inverted: false };
    // Declares every field render() writes: adding one there changes the shape and deopts render().
    this.#loopMessage = {
      type: 'loop:range',
      loopStart: 0,
      loopEnd: 0,
      isInPitchLoop: false,
      loopMode: 'forward',
    };
    this.#positionMessage = { type: 'voice:position', position: 0 };
    // Everything sounding this frame: the main grain, the timestretch fade-out head,
    // outgoing grains, and spawned grains with their edge fade tails.
    this.mixInputs = Array.from(
      { length: MAX_OUTGOING_GRAINS + 2 * MAX_SPAWNED_GRAINS + 2 },
      () => ({
        position: 0,
        gain: 1,
        rateMultiplier: 1,
        pan: 0,
        source: new ClampedSourceReader(),
        sincKernel: new SincKernel(),
      }),
    );
    this.#mixInputCount = 0;
    this.#idleLoopInputs = [];
    this.#idleLoopKey = [];

    // Neutral default: no effect stages active until configured (SamplePlayer posts its
    // voiceSignalChain and filter cutoffs at init()).
    this.#effectChain = new Int8Array(MAX_EFFECT_STAGES);
    this.#effectCount = 0;
    this.#hasHpf = false;
    this.#hasLpf = false;
    this.#hasFeedback = false;
    this.#hasAm = false;
    const defaultMaxHz = maxSafeHz(sampleRate);
    this.#hpf = new SvfFilter(sampleRate, 2, { cutoffHz: MIN_HZ, q: HPF_Q });
    this.#lpf = new SvfFilter(sampleRate, 2, { cutoffHz: defaultMaxHz, q: LPF_Q });
    this.#feedback = new VoiceFeedback(sampleRate, false);
    this.#am = new VoiceAm(sampleRate);
    this.#hpfCutoffTarget = MIN_HZ;
    this.#hpfCutoffSmoothed = MIN_HZ;
    this.#hpfCutoffCoefficient = onePoleSmoothingCoefficient(CUTOFF_SMOOTHING_SEC, sampleRate);
    this.#lpfCutoffTarget = defaultMaxHz;
    this.#lpfCutoffSmoothed = defaultMaxHz;
    this.#lpfCutoffCoefficient = onePoleSmoothingCoefficient(CUTOFF_SMOOTHING_SEC, sampleRate);

    // Initialize all playback state
    this.reset();
  }

  /**
   * Display and tests follow the main grain. During timestretch its read
   * position can differ from the playhead position.
   */
  get playheadPosition() {
    return this.grains.mainGrain.position;
  }

  // Moves the playhead and the main grain together.
  #moveTo(position) {
    this.#playhead.moveTo(position);
    this.grains.mainGrain.position = position;
  }

  // C5's wavelength, lowered to the shortest loop quantize period so periods above C5 keep their pitch.
  get minRangeSamples() {
    return Math.min(this.sampleRate / 523.25, this.#loopQuantizePeriods?.[0] ?? Infinity);
  }

  // Pitch cutoff in source samples: the longest loop that counts as a pitch loop.
  get pitchCutoff() {
    return (
      this.#loopQuantizePeriods?.at(-1) ??
      Math.floor(this.sampleRate * DEFAULT_PITCH_CUTOFF_SECONDS)
    );
  }

  // Rendering needs a note and a source; otherwise the voice is idle.
  get canRender() {
    return this.isPlaying && !!this.buffer?.[0]?.length;
  }

  // ===== CONTROLS =====

  setLoopQuantizePeriods(seconds) {
    // Seconds to samples, ascending: [0] is the shortest, at(-1) the longest.
    this.#loopQuantizePeriods = seconds
      .map((value) => value * this.sampleRate)
      .sort((a, b) => a - b);
  }

  setBuffer(buffer) {
    if (this.isPlaying) this.#halt();
    this.reset();
    for (const input of this.mixInputs) input.source.samples = null;
    this.#zeroCrossings = [];
    this.timestretch.setPeriods(null, 1);
    this.buffer = buffer ?? null;
  }

  setZeroCrossings(zeroCrossings) {
    this.#zeroCrossings = (zeroCrossings || []).map((timeSec) => timeSec * this.sampleRate);
  }

  setPitchPeriods(periods, hopSamples) {
    this.timestretch.setPeriods(periods, hopSamples);
  }

  /**
   * `options.tuningMidiNote` is the MIDI note to play the source at (the source's own
   * pitch at `DEFAULT_ROOT_MIDI_NOTE`). It glides there from `glideFromTuningMidiNote`,
   * in semitones, with a `glideSeconds` time constant (as setTargetAtTime on detune).
   * `velocity` is 0-127.
   */
  start(triggerId, timestamp, options = {}) {
    const {
      tuningMidiNote = DEFAULT_ROOT_MIDI_NOTE,
      transposedMidiNote = tuningMidiNote,
      velocity = 127,
      glideFromTuningMidiNote,
      glideFromTransposedMidiNote = glideFromTuningMidiNote,
      glideSeconds = 0,
    } = options;
    this.#tuningMidiNoteTarget = tuningMidiNote;
    this.#setTuningMidiNote(
      glideSeconds > 0 && glideFromTuningMidiNote !== undefined
        ? glideFromTuningMidiNote
        : tuningMidiNote,
    );
    this.#tuningCoefficient = onePoleSmoothingCoefficient(glideSeconds, this.sampleRate);
    this.#transposedMidiNoteTarget = transposedMidiNote;
    this.#transposedMidiNote =
      glideSeconds > 0 && glideFromTransposedMidiNote !== undefined
        ? glideFromTransposedMidiNote
        : transposedMidiNote;
    this.#transposedCoefficient = this.#tuningCoefficient;
    this.#pendingRetunes.length = 0;
    this.#velocityGain = Math.max(0, Math.min(1, velocity / 127));

    const wasPlaying = this.isPlaying;
    this.isPlaying = true;
    this.triggerId = triggerId;
    this.#hpf.reset();
    this.#lpf.reset();
    this.#feedback.trigger(wasPlaying);
    this.#am.trigger(wasPlaying);
    if (!wasPlaying) {
      this.#hpfCutoffSmoothed = this.#hpfCutoffTarget;
      this.#lpfCutoffSmoothed = this.#lpfCutoffTarget;
    }
    this.#resetNoteLoop();
    this.#postedRanges = {}; // each note posts its first resolved range
    this.#grainsPostTime = -1;
    this.#postedGrainCount = 0;

    // Set from the trim range on the first audible block
    this.#moveTo(0);
    this.#needsStartPosition = true;

    // Frame this note should sound at. A timestamp that has already passed
    // by the time the message arrives starts the note now.
    this.pendingStartFrame = timestamp ? Math.round(timestamp * this.sampleRate) : 0;
    this.startFadeFrames = 0;
    this.#clearStop(); // a new note supersedes the previous note's stop
    // Envelopes start on the note's first audible frame.
    this.envelopes.trigger(midiNoteToRateMultiplier(tuningMidiNote, DEFAULT_ROOT_MIDI_NOTE));
  }

  /**
   * Retunes the sounding note at `timestamp`, gliding in semitones with a `glideSeconds` time constant.
   * When `transposedMidiNote` is given, pitch-following voice effects (feedback, AM) retune with it.
   */
  setTuningMidiNote(timestamp, tuningMidiNote, glideSeconds = 0, transposedMidiNote) {
    this.#pendingRetunes.push({
      frame: timestamp ? Math.round(timestamp * this.sampleRate) : 0,
      tuningMidiNote,
      coefficient: onePoleSmoothingCoefficient(glideSeconds, this.sampleRate),
      transposedMidiNote,
    });
    this.#pendingRetunes.sort((a, b) => a.frame - b.frame);
  }

  #setTuningMidiNote(tuningMidiNote) {
    this.tuningMidiNote = tuningMidiNote;
    this.tuningMultiplier = midiNoteToRateMultiplier(tuningMidiNote, DEFAULT_ROOT_MIDI_NOTE);
  }

  get #isReleasing() {
    return this.#released || this.pendingReleaseFrame !== null;
  }

  /** Routes an envelope config to its target, or clears it with null. */
  setEnvelope(target, config) {
    // Without a gain envelope (or a loop-exit tail), a pending or running release would never end the note.
    const endsRelease = target === 'gain' && !config && this.envelopes.gain.active;
    const exitsToTail =
      this.#loopReleased ||
      (this.pendingReleaseFrame !== null && this.loopUntilRelease && this.loopEnabled);
    if (endsRelease && this.isPlaying && this.#isReleasing && !exitsToTail) this.stop(0);
    this.envelopes.set(target, config);
  }

  /**
   * Releases the note at `timestamp`: starts envelope release and, when `loopUntilRelease`
   * is enabled, exits the loop at its boundary so playback continues to the trim end.
   */
  release(timestamp) {
    const frame = timestamp ? Math.round(timestamp * this.sampleRate) : 0;
    if (this.pendingStartFrame && frame <= this.pendingStartFrame) return this.stop(timestamp);
    if (!this.envelopes.gain.active && !(this.loopUntilRelease && this.loopEnabled)) {
      return this.stop(timestamp);
    }
    if (!this.#released) {
      this.pendingReleaseFrame = Math.min(this.pendingReleaseFrame ?? Infinity, frame);
    }
  }

  get panDriftEnabled() {
    return this.#panDriftEnabled;
  }

  setPanDriftEnabled(enabled) {
    this.#panDriftEnabled = enabled;
    if (!enabled) this.#currentPanDrift = 0;
  }

  setLoopLengthGlide(seconds) {
    this.#pitchLoopGlide.setLengthGlide(seconds);
  }

  setLoopPositionGlide(seconds) {
    this.#pitchLoopGlide.setPositionGlide(seconds);
  }

  setKeytrackLoopAmount(amount) {
    if (!Number.isFinite(amount)) return;
    this.#keytrackLoopAmount = Math.max(0, Math.min(1, amount));
  }

  setPlayheadRateMultiplier(multiplier) {
    if (!Number.isFinite(multiplier)) return;
    this.#playheadRateMultiplier = Math.max(0, multiplier);
  }

  setTimestretchMode(mode) {
    const enabled = mode === 'period';
    // Params are sent again unchanged; that must not cut a jump's fade or move the playhead.
    if (enabled === this.timestretch.enabled) return;
    this.timestretch.setEnabled(enabled);
    // The playhead restarts from what is audible.
    this.#playhead.moveTo(this.grains.mainGrain.position);
  }

  /** Main / spawned grain balance in [0, 1]: 0 = main grain only, 1 = spawned grains only. */
  setGrainMix(mix) {
    if (!Number.isFinite(mix)) return;
    this.#grainMix = Math.max(0, Math.min(1, mix));
  }

  // Equal-power crossfade between the main grain and spawned grains. Grains are scaled by
  // the overlap the settings imply, not a live count, so the level doesn't pump, and by
  // the power their fades and pan take away, so grains alone match the main grain's level.
  #mainGrainMixTarget() {
    return Math.cos(this.#grainMix * Math.PI * 0.5);
  }

  #grainMixTarget() {
    const overlap = Math.min(MAX_SPAWNED_GRAINS, this.#grainDensity * this.#grainSeconds);
    return (
      Math.sin(this.#grainMix * Math.PI * 0.5) /
      Math.sqrt(Math.max(1, overlap) * this.#spawnedGrainPower)
    );
  }

  /** Spawned grain length in seconds. */
  setGrainSize(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    this.#grainSeconds = seconds;
  }

  /** Spawned grain start random in [0, 1]: 1 = up to ± half the region from the playhead. */
  setGrainStartRandom(amount) {
    if (!Number.isFinite(amount)) return;
    this.#grainStartRandom = Math.max(0, Math.min(1, amount));
  }

  /** Spawned grains started per second, on average. At most MAX_SPAWNED_GRAINS overlap,
  // so the actual rate tops out at MAX_SPAWNED_GRAINS / grainSize. */
  setGrainDensity(perSecond) {
    if (!Number.isFinite(perSecond) || perSecond <= 0) return;
    this.#grainDensity = perSecond;
    // Don't wait out a gap from a lower density.
    const maxGap = Math.round((1.5 * this.sampleRate) / this.#grainDensity);
    this.#spawnCountdown = Math.min(this.#spawnCountdown, maxGap);
  }

  /** Spawned grain window in [0, 1]: 0 = box, 1 = full Hann; each fade lasts shape / 2. */
  setGrainShape(shape) {
    if (!Number.isFinite(shape)) return;
    this.#grainShape = Math.max(0, Math.min(1, shape));
    this.#spawnedGrainPower = spawnedGrainPower(this.#grainShape, this.#grainSpread);
  }

  /**
   * Grain loop: a spawned grain that starts inside a loop wraps or turns inside
   * the initial region copied when it spawned. Off: it reads straight through.
   */
  setGrainLoop(enabled) {
    this.#grainLoop = Boolean(enabled);
  }

  /** Spawned grain pitch offset in semitones (-24 to 24). */
  setGrainPitch(semitones) {
    if (!Number.isFinite(semitones)) return;
    this.#grainPitchSemitones = Math.max(
      -SPAWNED_GRAIN_MAX_PITCH_SEMITONES,
      Math.min(SPAWNED_GRAIN_MAX_PITCH_SEMITONES, semitones),
    );
  }

  /** Spawned grain detune: random within ± this many cents (0-50). */
  setGrainDetune(cents) {
    if (!Number.isFinite(cents)) return;
    this.#grainDetuneCents = Math.max(0, Math.min(SPAWNED_GRAIN_MAX_DETUNE_CENTS, cents));
  }

  /** Spawned grain stereo spread: random pan offset within ± this (0-1). */
  setGrainSpread(spread) {
    if (!Number.isFinite(spread)) return;
    this.#grainSpread = Math.max(0, Math.min(1, spread));
    this.#spawnedGrainPower = spawnedGrainPower(this.#grainShape, this.#grainSpread);
  }

  /** Sets the ordered per-voice audio-thread effect stages (unknown stages are ignored). */
  setEffectChain(chain) {
    this.#effectCount = 0;
    this.#hasHpf = false;
    this.#hasLpf = false;
    this.#hasFeedback = false;
    this.#hasAm = false;
    if (chain) {
      for (const name of chain) {
        const code = EFFECT_STAGE_CODES[name];
        if (!code || this.#effectCount >= MAX_EFFECT_STAGES) continue;
        this.#effectChain[this.#effectCount++] = code;
        if (code === EFFECT_HPF) this.#hasHpf = true;
        else if (code === EFFECT_LPF) this.#hasLpf = true;
        else if (code === EFFECT_FEEDBACK) this.#hasFeedback = true;
        else if (code === EFFECT_AM) this.#hasAm = true;
      }
    }
    this.#hpf.reset();
    this.#lpf.reset();
    this.#feedback.reset();
    this.#feedback.setEnabled(this.#hasFeedback);
    this.#am.reset();
  }

  /** Sets the highpass cutoff in Hz; smooths while playing unless `smoothingTime <= 0`. */
  setHpfCutoff(hz, smoothingTime = CUTOFF_SMOOTHING_SEC) {
    if (!Number.isFinite(hz)) return;
    const clamped = clampHz(hz, this.sampleRate);
    this.#hpfCutoffTarget = clamped;
    if (!this.isPlaying || smoothingTime <= 0) {
      this.#hpfCutoffSmoothed = clamped;
      this.#hpfCutoffCoefficient = 1;
      this.#hpf.setCutoff(clamped);
    } else {
      this.#hpfCutoffCoefficient = onePoleSmoothingCoefficient(smoothingTime, this.sampleRate);
    }
  }

  /** Sets the lowpass cutoff in Hz; smooths while playing unless `smoothingTime <= 0`. */
  setLpfCutoff(hz, smoothingTime = CUTOFF_SMOOTHING_SEC) {
    if (!Number.isFinite(hz)) return;
    const clamped = clampHz(hz, this.sampleRate);
    this.#lpfCutoffTarget = clamped;
    if (!this.isPlaying || smoothingTime <= 0) {
      this.#lpfCutoffSmoothed = clamped;
      this.#lpfCutoffCoefficient = 1;
      this.#lpf.setCutoff(clamped);
    } else {
      this.#lpfCutoffCoefficient = onePoleSmoothingCoefficient(smoothingTime, this.sampleRate);
    }
  }

  /** Sets per-voice harmonic feedback amount macro in [0, 1]. */
  setFeedbackAmount(amount) {
    this.#feedback.setAmount(amount, this.isPlaying);
  }

  /** Sets per-voice harmonic feedback decay factor in [0, 1]. */
  setFeedbackDecay(value) {
    this.#feedback.setDecay(value);
  }

  /** Sets per-voice harmonic feedback lowpass cutoff in Hz (100–16000). */
  setFeedbackLowpassCutoff(hz, smoothingTime) {
    this.#feedback.setLowpassCutoff(hz, smoothingTime, this.isPlaying);
  }

  /** Sets per-voice harmonic feedback delay multiplier in [0.25, 4]. */
  setFeedbackPitchScale(scale, smoothingTime) {
    this.#feedback.setPitchScale(scale, smoothingTime, this.isPlaying);
  }

  /** Sets per-voice AM depth in [0, 1] (mapped to [0, 0.95]; 0 bypasses). */
  setAmDepth(depth) {
    this.#am.setDepth(depth, this.isPlaying);
  }

  /** Sets per-voice AM octave offset. */
  setAmOctaveOffset(octaves) {
    this.#am.setOctaveOffset(octaves);
  }

  /** Sets per-voice AM oscillator waveform and optional pulse duty cycle. */
  setAmWaveform(waveform, dutyCycle) {
    this.#am.setWaveform(waveform, dutyCycle);
  }

  // ===== METHODS =====

  reset() {
    this.isPlaying = false;
    this.#pendingRetunes.length = 0;
    this.pendingStartFrame = 0;
    this.startFadeFrames = 0;
    this.#clearStop();
    this.triggerId = 0;
    this.#postedGrainCount = 0;

    this.#needsStartPosition = false;
    this.#resetNoteLoop();
    this.#moveTo(0);
    this.timestretch.reset();
    this.#hpf.reset();
    this.#lpf.reset();
    this.#feedback.reset();
    this.#am.reset();
  }

  // Loop state each note starts from.
  #resetNoteLoop() {
    this.#playhead.reset();
    this.loopWrapped = false;
    this.#inLoop = false; // as of the previous frame
    this.isInPitchLoop = false;
    this.loopRegion = null;
    this.#previousPlayheadRate = 1;
    this.#loopShrinkLength = Infinity;
    this.#stretching = false;
    this.grains.reset();
    this.#spawnCountdown = 0;
    // Each note starts at its mix; mid-note changes are smoothed.
    this.#mainGrainMixGain = this.#mainGrainMixTarget();
    this.#grainMixGain = this.#grainMixTarget();
    this.#pitchLoopGlide.reset(); // new notes start on the target range
    this.#previousRequestedLoop.start = null;
    this.#previousRequestedLoop.end = null;
    this.#previousRequestedLoop.endOffset = 0;

    this.#loopDriftEdgeCount = 0;
    this.#driftPending = true;
    this.#currentLoopDrift = 0;
    this.#currentPanDrift = 0;
    this.#smoothedPanDrift = 0;
  }

  /**
   * Fades out from the frame of `timestamp`, then ends the note. A passed (or
   * missing) timestamp fades from the next rendered frame; a stop at or before
   * a pending start ends the note silently.
   */
  stop(timestamp) {
    const frame = timestamp ? Math.round(timestamp * this.sampleRate) : 0;
    if (this.pendingStartFrame && frame <= this.pendingStartFrame) return this.#halt();
    // The earliest stop wins, and a fade already under way keeps its progress.
    this.pendingStopFrame = Math.min(this.pendingStopFrame ?? Infinity, frame);
  }

  #clearStop() {
    this.pendingReleaseFrame = null;
    this.#released = false;
    this.#loopReleased = false;
    this.pendingStopFrame = null;
    this.#stopFadeFrames = 0;
  }

  // Every note that ends, by stop, playback boundary, or buffer swap, reports it once.
  #halt() {
    if (this.#postedGrainCount > 0) {
      this.#postedGrainCount = 0;
      this.#postMessage({ type: 'voice:grains', grains: [], triggerId: this.triggerId });
    }
    this.#postMessage({ type: 'voice:ended', triggerId: this.triggerId });
    this.isPlaying = false;
    this.#pendingRetunes.length = 0;
    this.pendingStartFrame = 0;
    this.#clearStop();
    this.#moveTo(0);
    this.#needsStartPosition = false;
  }

  #crossfadeLength(regionLength, moves, readRate) {
    // Loop moves use a fixed output duration. Convert it to source samples for the outgoing grain.
    if (moves) return LOOP_MOVE_CROSSFADE_SECONDS * this.sampleRate * readRate;
    return Math.min(LOOP_CROSSFADE_SAMPLES, regionLength / 4);
  }

  #handleBoundary(
    approachDirection,
    targetRegion,
    trimRange,
    timestretchActive,
    playheadRate,
    readRate,
    loopActive,
  ) {
    const playhead = this.#playhead;
    const direction = playhead.direction(approachDirection);
    const tailEnd = playhead.activeRegion.tailEnd;
    const edge = playhead.handleBoundary(
      approachDirection,
      playheadRate,
      loopActive,
      this.loopPingPong,
      targetRegion,
      trimRange,
    );
    if (edge === EDGE_NONE) return;

    if (this.enableEdgeFades && (!playhead.turnedAtEdge || LOOP_TURN_CROSSFADE)) {
      // The outgoing grain carries on past the edge in the pre-turn direction.
      const length = this.#crossfadeLength(playhead.previousRegionLength, playhead.moved, readRate);
      this.grains.fadeOut(direction, length, tailEnd);
    }
    if (edge === EDGE_END) return this.grains.endMainGrain();

    this.grains.mainGrain.position = playhead.position;
    if (timestretchActive) this.timestretch.reset();
    if (edge !== EDGE_LOOP) return;
    this.loopWrapped = true;
    // Wraps and turns both advance the drift cadence.
    this.#loopDriftEdgeCount++;
    this.#driftPending = true;
  }

  // Vary the gap between spawns so the grains don't pulse in unison.
  #maybeSpawnGrain(direction, readRate, regionStart, regionEnd, audibleStart, audibleEnd, loop) {
    if (this.#spawnCountdown > 0) this.#spawnCountdown--;
    if (this.grains.spawnedCount >= MAX_SPAWNED_GRAINS || this.#spawnCountdown > 0) return;

    const length = Math.max(1, Math.round(this.#grainSeconds * this.sampleRate));
    const fadeLength = length * this.#grainShape * 0.5;
    const regionLength = Math.max(0, regionEnd - regionStart);
    const offset = randomOffset(this.#random, this.#grainStartRandom * regionLength * 0.5);
    // Wrap starts past a region edge back inside, so they spread evenly instead of
    // piling up at the edges.
    const fromStart = this.#playhead.position + offset - regionStart;
    const position =
      regionLength > 0
        ? regionStart + (((fromStart % regionLength) + regionLength) % regionLength)
        : regionStart;
    const detuneCents =
      this.#grainPitchSemitones * 100 + randomOffset(this.#random, this.#grainDetuneCents);
    const rateMultiplier = detuneCents === 0 ? 1 : centsToMultiplier(detuneCents);
    const pan = randomOffset(this.#random, this.#grainSpread);

    if (loop) {
      loop.edgeFadeLength = this.enableEdgeFades
        ? Math.min(
            GRAIN_LOOP_CROSSFADE_SECONDS * this.sampleRate * Math.max(1, readRate * rateMultiplier),
            loop.length / 4,
          )
        : 0;
    }

    this.grains.spawn(
      position,
      direction,
      rateMultiplier,
      pan,
      length,
      fadeLength,
      audibleStart,
      audibleEnd,
      loop,
    );
    const gap =
      (this.sampleRate / this.#grainDensity) * (1 + randomOffset(this.#random, SPAWN_GAP_RANDOM));
    this.#spawnCountdown = Math.max(1, Math.round(gap));
  }

  #addMixInput(position, gain, rateMultiplier = 1, pan = 0) {
    const input = this.mixInputs[this.#mixInputCount++];
    input.position = position;
    input.gain = gain;
    input.rateMultiplier = rateMultiplier;
    input.pan = pan;
  }

  // Collects the mix inputs for one frame. The main grain, timestretch
  // fade head and outgoing grains resolve their nested crossfade into plain weights
  // (outermost to innermost, summing to 1); spawned grains add on top with their own
  // envelope gain, rate multiplier and pan.
  #collectMixInputs(tailGain, mainGrainMixGain, grainMixGain) {
    this.#mixInputCount = 0;
    const grains = this.grains;
    let remaining = mainGrainMixGain;
    for (let i = 0; i < grains.size; i++) {
      const grain = grains.grain(i);
      if (grain.kind !== OUTGOING_GRAIN) continue;
      const { position, audibleStart, audibleEnd, mix } = grain;
      this.#addMixInput(
        position,
        audibleGain(position, audibleStart, audibleEnd) * remaining * (1 - mix),
      );
      remaining *= mix;
    }
    if (this.timestretch.fadeOutPosition !== null) {
      const mix = this.timestretch.crossfadeMix;
      this.#addMixInput(this.timestretch.fadeOutPosition, tailGain * remaining * (1 - mix));
      remaining *= mix;
    }
    // Once the main grain stops, outgoing grains fade out to silence.
    if (grains.mainGrain.active) {
      this.#addMixInput(grains.mainGrain.position, tailGain * remaining);
    }
    for (let i = 0; i < grains.size; i++) {
      const grain = grains.grain(i);
      if (grain.kind !== SPAWNED_GRAIN) continue;
      const { position, audibleStart, audibleEnd, rateMultiplier, pan, tailLength } = grain;
      const gain = grain.gain * grainMixGain;
      if (gain <= 0) continue;
      if (tailLength > 0) {
        // A looping grain's edge fade: its tail reads on past the edge, fading out.
        const { tailPosition, tailMix } = grain;
        const tailGain = audibleGain(tailPosition, audibleStart, audibleEnd) * gain * (1 - tailMix);
        if (tailGain > 0) this.#addMixInput(tailPosition, tailGain, rateMultiplier, pan);
      }
      const mainGain = audibleGain(position, audibleStart, audibleEnd) * gain * grain.tailMix;
      if (mainGain <= 0) continue;
      this.#addMixInput(position, mainGain, rateMultiplier, pan);
    }
  }

  // Sums every mix input with its own read rate and pan offset.
  #mixInputs(channel, numChannels, readRate, effectivePan) {
    let sum = 0;
    for (let i = 0; i < this.#mixInputCount; i++) {
      const { source, sincKernel, position, gain, rateMultiplier, pan } = this.mixInputs[i];
      // Mono sources feed every output channel.
      source.samples = this.buffer[Math.min(channel, this.buffer.length - 1)];
      const inputReadRate = readRate * rateMultiplier;
      const value = readSource(this.interpolation, source, position, inputReadRate, sincKernel);
      const inputPan = pan === 0 ? effectivePan : Math.max(-1, Math.min(1, effectivePan + pan));
      sum += value * gain * panGain(channel, numChannels, inputPan);
    }
    return sum;
  }

  #findNearestZeroCrossing(position, direction = 'any', maxDistance = null) {
    return findNearestZeroCrossing(this.#zeroCrossings, position, direction, maxDistance);
  }

  // ===== CONVERSION UTILITIES =====

  /**
   * Convert sample index to a fraction of the buffer length
   * @param {number} sampleIndex - Sample index
   * @returns {number} - Fraction of the buffer length
   */
  #samplesToNormalized(sampleIndex) {
    if (!this.buffer || !this.buffer[0]) return 0;
    return sampleIndex / this.buffer[0].length;
  }

  /**
   * Extract and convert all position parameters from seconds to samples
   * @param {Object} parameters - AudioWorkletProcessor parameters
   * @param {number} sample - Frame in the block to read them at
   * @returns {Object} - Converted parameters in samples, a reused object
   */
  #extractPositionParams(parameters, sample = 0) {
    const samples = this.#positionParams;
    const { trimStart, trimEnd, loopStart, loopEnd } = parameters;
    // Keep edges fractional: a short range's length is its pitch, and flooring
    // rounded it to whole source samples (~5 cents at a C5-length loop). Playback
    // position and interpolation are already fractional; every consumer that
    // needs an index rounds locally.
    samples.trimStartSamples = this.#getSafeParam(trimStart, sample) * this.sampleRate;
    samples.trimEndSamples = this.#getSafeParam(trimEnd, sample) * this.sampleRate;
    samples.loopStartSamples = this.#getSafeParam(loopStart, sample) * this.sampleRate;
    samples.loopEndSamples = this.#getSafeParam(loopEnd, sample) * this.sampleRate;
    return samples;
  }

  // Trim and time loop edges snap inward to zero crossings, unless that would take the
  // range below the pitch cutoff: a short range keeps its length, which is its pitch.
  // Directional searches clamp to the outermost crossing, which can be outward.
  #snapStart(start, end) {
    const snapped = this.#findNearestZeroCrossing(start, 'right');
    return snapped >= start && end - snapped > this.pitchCutoff ? snapped : start;
  }

  #snapEnd(start, end) {
    const snapped = this.#findNearestZeroCrossing(end, 'left');
    return snapped <= end && snapped - start > this.pitchCutoff ? snapped : end;
  }

  /**
   * Calculate effective trim range in samples
   * @param {Object} params - Position parameters from #extractPositionParams
   * @returns {Object} - Effective start and end positions, a reused object
   */
  #calculateTrimRange(params) {
    const bufferLength = this.buffer?.[0]?.length || 0;
    // Loop points never move trim. Start past end plays the range backward.
    const resolved = resolveRange(
      params.trimStartSamples,
      params.trimEndSamples,
      0,
      bufferLength,
      this.minRangeSamples,
    );
    const start = this.#snapStart(resolved[0], resolved[1]);
    const end = this.#snapEnd(start, resolved[1]);

    const range = this.#trimRange;
    range.startSamples = start;
    range.endSamples = end;
    range.inverted = params.trimStartSamples > params.trimEndSamples;
    return range;
  }

  /**
   * Calculate effective loop range in samples with optional drift and glides.
   * Pass `applyGlide = false` (e.g. idle reporting) to resolve without mutating
   * glide or dirty-check state. `loopEndOffsetSamples` is modulation (e.g. the
   * loopEnd envelope), applied after base quantization and length glide so fast
   * envelopes are not lagged by `loopLengthGlide`.
   * @param {Object} params - Position parameters from #extractPositionParams
   * @param {Object} trimRange - Range from #calculateTrimRange
   * @param {number} driftAmount - Loop duration drift amount (0-1)
   * @param {number} readRate - Source samples per output frame, pitch modulation included
   * @param {boolean} applyGlide - Whether to advance/seed loop glide state
   * @param {number} loopEndOffsetSamples - Modulation offset on loopEnd in samples
   * @returns {PlaybackRegion} - Target region in source samples with drift applied.
   *   A reused object, valid until the call after next; copy it to keep it longer.
   */
  #calculateTargetRegion(
    params,
    trimRange,
    driftAmount = 0,
    readRate = 1,
    applyGlide = true,
    loopEndOffsetSamples = 0,
    loopActive = this.loopEnabled,
  ) {
    const { startSamples: trimStart, endSamples: trimEnd } = trimRange;
    const trimLength = trimEnd - trimStart;
    const bufferLength = this.buffer[0].length;
    // An unset loop end (9999 s) means the buffer end.
    const a = Math.min(Math.max(params.loopStartSamples, 0), bufferLength);
    const baseB = Math.min(Math.max(params.loopEndSamples, 0), bufferLength);
    const modB = Math.min(Math.max(baseB + loopEndOffsetSamples, 0), bufferLength);
    let calcLoopStart = Math.min(a, modB);
    let calcLoopEnd = Math.max(a, modB);
    const baseLength = Math.abs(baseB - a);

    // Loop type, decided once, from the modulated requested length. Nothing below
    // changes it: not trim, quantize, keytrack, snap or drift.
    const isPitchLoop = calcLoopEnd - calcLoopStart <= this.pitchCutoff;
    let pitchBaseLength = 0;
    // Glide can reduce the target length before the active region shrinks.
    // Keep the initial base length until the next wrap or turn.
    let shrinkExtra = 0;

    if (isPitchLoop) {
      // Quantize and glide the base length, then add modulation un-glided on top.
      // A zero-length loop (end dragged onto start) floors at minRangeSamples,
      // which quantization lifts to the shortest loop quantize period, if any.
      const baseTarget = quantizeLoopLength(
        Math.max(this.minRangeSamples, baseLength),
        this.#loopQuantizePeriods,
      );
      const glidedBase = applyGlide
        ? this.#pitchLoopGlide.glideLength(baseTarget, trimLength, loopActive)
        : Math.min(baseTarget, trimLength);
      const modDelta = calcLoopEnd - calcLoopStart - baseLength;
      const fittedLength = Math.min(
        Math.max(this.minRangeSamples, glidedBase + modDelta),
        trimLength,
      );
      pitchBaseLength = glidedBase;
      const initialRegion = this.#playhead.initialRegion;
      if (
        applyGlide &&
        this.#pitchLoopGlide.glidesLength &&
        initialRegion.baseLength > glidedBase
      ) {
        shrinkExtra =
          Math.min(
            Math.max(this.minRangeSamples, initialRegion.baseLength + modDelta),
            trimLength,
          ) - fittedLength;
      }
      const maxStart = trimEnd - fittedLength;
      const clampedStart = Math.min(Math.max(calcLoopStart, trimStart), maxStart);
      if (applyGlide) {
        const requestedSpan = params.loopEndSamples - params.loopStartSamples;
        const previous = this.#previousRequestedLoop;
        // Paired Float32 AudioParams lose precision when translated far into the buffer.
        const tolerance =
          Math.max(
            Math.abs(clampedStart),
            Math.abs(this.#pitchLoopGlide.start ?? 0),
            Math.abs(requestedSpan),
            1,
          ) *
          2 ** -22;
        const lengthUnchanged =
          Math.abs(requestedSpan - (previous.end - previous.start)) <= tolerance;
        calcLoopStart = this.#pitchLoopGlide.glidePosition(
          clampedStart,
          trimStart,
          maxStart,
          loopActive,
          lengthUnchanged,
        );
      } else {
        calcLoopStart = clampedStart;
      }
      calcLoopEnd =
        calcLoopStart === maxStart ? trimEnd : Math.min(calcLoopStart + fittedLength, trimEnd);
    } else {
      calcLoopStart = Math.min(Math.max(calcLoopStart, trimStart), trimEnd);
      calcLoopEnd = Math.min(Math.max(calcLoopEnd, trimStart), trimEnd);
      // Too little of it inside trim to be a time loop: loop the whole trim.
      if (calcLoopEnd - calcLoopStart <= this.pitchCutoff) {
        calcLoopStart = trimStart;
        calcLoopEnd = trimEnd;
      }
    }
    if (applyGlide) {
      this.#previousRequestedLoop.start = params.loopStartSamples;
      this.#previousRequestedLoop.end = params.loopEndSamples;
      this.#previousRequestedLoop.endOffset = loopEndOffsetSamples;
    }

    let baseDuration = calcLoopEnd - calcLoopStart;

    const keytrackAmount = isPitchLoop ? 0 : this.#keytrackLoopAmount;
    if (keytrackAmount > 0) {
      // Only time loops get here, so stretch applies whenever it is on.
      const depth = this.timestretch.canStretch ? -keytrackAmount : keytrackAmount;
      // MIDI note from the read rate: playbackRate, detune and pitch envelope included.
      const midiNote = rateMultiplierToMidiNote(readRate, DEFAULT_ROOT_MIDI_NOTE);
      const offset = keytrackSemitones(midiNote, depth);
      baseDuration = Math.max(1, Math.floor(baseDuration * semitonesToMultiplier(offset)));
      // Deliberately unclamped: a keytracked loop can be longer than the available audio
      // (above the root note when resampling, below it when stretched). The tail is padded
      // with silence in render() instead of collapsing to the buffer end.
      calcLoopEnd = calcLoopStart + baseDuration;
    }

    // Re-derive the duration after keytrack before drift sizes its minimum length.
    baseDuration = calcLoopEnd - calcLoopStart;

    // Only snap time loops: a pitch loop's length is its pitch. Up to trimEnd, so the start
    // can't snap into a keytracked loop's silent tail.
    if (!isPitchLoop) {
      calcLoopStart = this.#snapStart(calcLoopStart, Math.min(calcLoopEnd, trimEnd));
    }

    calcLoopEnd = this.#applyLoopDrift(
      calcLoopStart,
      calcLoopEnd,
      baseDuration,
      isPitchLoop,
      driftAmount,
      trimEnd,
      loopActive,
    );

    // Snap the end last: drift moves the wrap point, so snapping before drift
    // leaves the actual loop end off a zero crossing -> discontinuity click.
    // Skip the snap when the end sits in the silent tail: zero crossings only exist
    // inside the buffer, so snapping there would erase the padding.
    if (!isPitchLoop && calcLoopEnd <= trimEnd) {
      calcLoopEnd = this.#snapEnd(calcLoopStart, calcLoopEnd);
    }

    // Reused instead of a new object per output frame; the playhead keeps its own copies.
    const targetRegion = this.#targetRegion;
    targetRegion.start = calcLoopStart;
    targetRegion.length = calcLoopEnd - calcLoopStart;
    targetRegion.isPitchLoop = isPitchLoop;
    // Base length at loop entry, wrap or turn: a pitch loop's glided length before loopEnd
    // modulation; for a time loop, the length a pitch loop glide would start from.
    targetRegion.baseLength = isPitchLoop
      ? pitchBaseLength
      : loopEndOffsetSamples === 0
        ? targetRegion.length
        : baseLength;
    if (applyGlide) {
      this.#loopShrinkLength =
        shrinkExtra > 0 ? targetRegion.length + shrinkExtra : targetRegion.length;
    }
    // A target region extending past trimEnd plays silence past it.
    targetRegion.tailEnd = calcLoopEnd > trimEnd ? trimEnd : Infinity;
    // Seed glide state from the resolved time loop (or base length when modulation
    // temporarily pushed a pitch loop above pitchCutoff) so crossing into pitch range glides smoothly.
    if (applyGlide && !isPitchLoop)
      this.#pitchLoopGlide.seedTimeLoop(targetRegion.start, targetRegion.baseLength);
    return targetRegion;
  }

  #getSafeParam(paramArray, index, isConstant = paramArray.length === 1) {
    return isConstant ? paramArray[0] : paramArray[Math.min(index, paramArray.length - 1)];
  }

  #getConstantFlags(parameters) {
    this.#constantFlags ??= {
      playbackRate: true,
      detune: true,
    };

    this.#constantFlags.playbackRate = parameters.playbackRate.length === 1;
    this.#constantFlags.detune = parameters.detune.length === 1;

    return this.#constantFlags;
  }

  /**
   * Moves the loop end by the current iteration's drift, rolling it if needed.
   * @param {number} baseDuration - Loop duration in samples, before zero-crossing snaps
   * @returns {number} - Drifted loop end in samples
   */
  #applyLoopDrift(
    loopStart,
    loopEnd,
    baseDuration,
    isPitchLoop,
    driftAmount,
    playbackEnd,
    loopActive = this.loopEnabled,
  ) {
    if (driftAmount <= 0 || !loopActive) {
      this.#currentPanDrift = 0;
      return loopEnd;
    }

    if (this.#driftPending) this.#updateLoopDrift(driftAmount, baseDuration, isPitchLoop);

    return driftLoopEnd(loopStart, loopEnd, baseDuration, this.#currentLoopDrift, playbackEnd);
  }

  /** Checks whether to roll drift at note start and each loop boundary. */
  #updateLoopDrift(driftAmount, baseDuration, isPitchLoop) {
    const updateInterval = driftRollInterval(baseDuration, this.pitchCutoff);

    if (this.#loopDriftEdgeCount % updateInterval === 0) {
      const depthOctaves = isPitchLoop ? PITCH_LOOP_DRIFT_OCTAVES : TIME_LOOP_DRIFT_OCTAVES;
      this.#currentLoopDrift = randomOffset(this.#random, driftAmount * depthOctaves);
      const panDrift = randomOffset(this.#random, driftAmount);
      this.#currentPanDrift = this.#panDriftEnabled && this.#loopDriftEdgeCount > 0 ? panDrift : 0;
    }

    this.#driftPending = false;
  }

  /**
   * Posts display state (`loop:range`, `trim:range`, `voice:position`), tagged
   * with the current `triggerId`. Compared against the last posted message of
   * that type for this note, so a change skipped by the throttle (`interval`
   * seconds, ~30 Hz by default) is sent on a later block. Only a message actually
   * posted allocates; `fields` is reused by the caller.
   */
  #postRange(fields, blockTime, interval = 1 / 30) {
    this.#postedRanges ??= {};
    const posted = this.#postedRanges[fields.type];
    if (posted && hasSameValues(fields, posted.message)) return;
    if (blockTime - (posted?.time ?? -1) < interval) return;
    const message = { ...fields, triggerId: this.triggerId };
    this.#postedRanges[fields.type] = { message, time: blockTime };
    this.#postMessage(message);
  }

  /**
   * Resolves the loop range while idle, so the voice knows the snapped loop length
   * before the next note triggers its envelopes. Recomputed only when an input changed,
   * at most every `interval` seconds; a change skipped by the throttle is sent on a
   * later block, since the key only updates when a report is posted. No drift and unit
   * rate: drift is rolled per note, and the voice only uses this for the steady loop length.
   */
  reportIdle(parameters, blockTime, interval = 1 / 30) {
    if (!this.buffer?.[0]?.length) return;
    if (blockTime - (this.#idleLoopPostTime ?? -1) < interval) return;
    const key = this.#idleLoopKey;
    const inputs = this.#idleLoopInputs;
    inputs[0] = parameters.loopStart[0];
    inputs[1] = parameters.loopEnd[0];
    inputs[2] = parameters.trimStart[0];
    inputs[3] = parameters.trimEnd[0];
    inputs[4] = this.buffer;
    inputs[5] = this.#zeroCrossings;
    inputs[6] = this.#loopQuantizePeriods;
    inputs[7] = this.#keytrackLoopAmount;
    let changed = false;
    for (let i = 0; i < inputs.length; i++) {
      if (inputs[i] !== key[i]) changed = true;
    }
    if (!changed) return;
    // The inputs become the key; the old key is the next call's scratch.
    this.#idleLoopKey = inputs;
    this.#idleLoopInputs = key;
    this.#idleLoopPostTime = blockTime;

    const positionParams = this.#extractPositionParams(parameters);
    const targetRegion = this.#calculateTargetRegion(
      positionParams,
      this.#calculateTrimRange(positionParams),
      0,
      1,
      false,
    );
    // Posted directly, not through #postRange: its dedup compares against ranges
    // posted before a buffer reload, while the voice has cleared its copy. The key
    // check already limits this to real changes.
    this.#postMessage({
      type: 'loop:range',
      loopStart: targetRegion.start / this.sampleRate,
      loopEnd: targetRegion.end / this.sampleRate,
      // Resolved at read rate 1. The voice rescales the length by its read rate.
      keytrackAmount: targetRegion.isPitchLoop ? 0 : this.#keytrackLoopAmount,
      idle: true,
      triggerId: this.triggerId,
    });
  }

  // ===== RENDER =====

  /**
   * Adds one block to `outputChannels` (Float32Arrays shared by all voices), from
   * `blockFrame`/`blockTime`. Check `canRender` first; while it is false, call
   * `reportIdle()` instead.
   */
  render(outputChannels, parameters, blockFrame, blockTime) {
    const { sampleRate } = this;

    // ===== Scheduled start =====

    // Gate playback before any stateful preparation, such as loop-drift
    // generation, so silent lookahead blocks cannot change the first audible
    // block.
    let startOffset = 0;
    if (this.pendingStartFrame > blockFrame) {
      startOffset = this.pendingStartFrame - blockFrame;
      // Whole quantum is before the note: stay silent, leave all state untouched.
      if (startOffset >= outputChannels[0].length) return;
    }
    this.pendingStartFrame = 0;

    // ===== GET PARAM VALUES =====

    const masterGain = parameters.masterGain[0];

    const positionParams = this.#extractPositionParams(parameters, startOffset);

    const trimRange = this.#calculateTrimRange(positionParams);

    // Direction the voice travels outside a loop: 1 forward, -1 reverse. The
    // main grain reads the same source position in either direction, so a
    // direction change needs no position correction.
    const approachDirection =
      (this.playbackDirection === 'reverse') !== trimRange.inverted ? -1 : 1;
    const driftAmount = parameters.loopDurationDriftAmount[0];
    let targetRegion;
    let previousReadRate;

    const velocityGain = this.#velocityGain;

    const basePan = parameters.pan[0];
    const numChannels = outputChannels.length; // Always process all output channels

    const isConstant = this.#getConstantFlags(parameters);

    // Where reverse playback starts.
    const lastPosition = trimRange.endSamples - 1;
    const playhead = this.#playhead;
    const mainGrain = this.grains.mainGrain;

    this.#trimMessage.trimStart = trimRange.startSamples / sampleRate;
    this.#trimMessage.trimEnd = trimRange.endSamples / sampleRate;
    this.#trimMessage.inverted = trimRange.inverted;
    this.#postRange(this.#trimMessage, blockTime);

    // ===== AUDIO PROCESSING =====

    const mainGrainMixTarget = this.#mainGrainMixTarget();
    const grainMixTarget = this.#grainMixTarget();

    for (let sample = startOffset; sample < outputChannels[0].length; sample++) {
      const frame = blockFrame + sample;
      if (this.pendingReleaseFrame !== null && frame >= this.pendingReleaseFrame) {
        this.pendingReleaseFrame = null;
        this.#released = true;
        if (this.loopUntilRelease && this.loopEnabled) this.#loopReleased = true;
        else if (!this.envelopes.gain.active && this.pendingStopFrame === null) {
          this.pendingStopFrame = frame;
        }
      }
      const loopActive = this.loopEnabled && !this.#loopReleased;

      const startGain =
        this.startFadeFrames < START_FADE_FRAMES ? this.startFadeFrames++ / START_FADE_FRAMES : 1;
      let stopGain = 1;
      if (this.pendingStopFrame !== null && frame >= this.pendingStopFrame) {
        stopGain = 1 - ++this.#stopFadeFrames / STOP_FADE_FRAMES;
        if (stopGain <= 0) return this.#halt();
      }

      while (this.#pendingRetunes.length > 0 && frame >= this.#pendingRetunes[0].frame) {
        const retune = this.#pendingRetunes.shift();
        this.#tuningMidiNoteTarget = retune.tuningMidiNote;
        this.envelopes.tuningMultiplier = midiNoteToRateMultiplier(
          retune.tuningMidiNote,
          DEFAULT_ROOT_MIDI_NOTE,
        );
        this.#tuningCoefficient = retune.coefficient;
        if (retune.transposedMidiNote !== undefined) {
          this.#transposedMidiNoteTarget = retune.transposedMidiNote;
          this.#transposedCoefficient = retune.coefficient;
        }
      }
      if (this.tuningMidiNote !== this.#tuningMidiNoteTarget) {
        this.#setTuningMidiNote(
          onePoleSmooth(
            this.tuningMidiNote,
            this.#tuningMidiNoteTarget,
            this.#tuningCoefficient,
            TUNING_SNAP_SEMITONES,
          ),
        );
      }
      if (this.#transposedMidiNote !== this.#transposedMidiNoteTarget) {
        this.#transposedMidiNote = onePoleSmooth(
          this.#transposedMidiNote,
          this.#transposedMidiNoteTarget,
          this.#transposedCoefficient,
          TUNING_SNAP_SEMITONES,
        );
      }
      const baseReadRate =
        this.tuningMultiplier *
        Math.abs(this.#getSafeParam(parameters.playbackRate, sample, isConstant.playbackRate));

      // Apply envelope detune before computing the read rate. A wrap restarts
      // loop-synced envelopes on the first frame of the new pass.
      const envelopes = this.envelopes;
      envelopes.advance(
        this.#previousPlayheadRate,
        loopActive,
        this.loopWrapped,
        this.loopRegion,
        this.buffer[0].length,
        this.#inLoop,
        this.#released,
      );
      if (envelopes.gainDone && this.pendingStopFrame === null) {
        // The stop fade covers a tail that doesn't end at zero.
        this.pendingStopFrame = frame;
      }

      let detune = this.#getSafeParam(parameters.detune, sample, isConstant.detune);
      if (envelopes.detune.active) detune += envelopes.detune.value;
      const readRate = detune === 0 ? baseReadRate : baseReadRate * centsToMultiplier(detune);

      positionParams.loopStartSamples =
        this.#getSafeParam(parameters.loopStart, sample) * sampleRate;
      positionParams.loopEndSamples = this.#getSafeParam(parameters.loopEnd, sample) * sampleRate;
      const loopEndOffsetSamples = envelopes.loopEnd.active
        ? envelopes.loopEnd.value * sampleRate
        : 0;
      const effectiveLoopEndSamples =
        Math.min(positionParams.loopEndSamples, this.buffer[0].length) + loopEndOffsetSamples;

      // Short loops track their points per output frame because length sets pitch.
      // The 2x margin covers Float32 noise near the pitch cutoff. Longer loops update
      // once per block because per-frame zero-crossing snapping overran the audio thread.
      const rangeInputsChanged =
        positionParams.loopStartSamples !== this.#previousRequestedLoop.start ||
        positionParams.loopEndSamples !== this.#previousRequestedLoop.end ||
        loopEndOffsetSamples !== this.#previousRequestedLoop.endOffset ||
        readRate !== previousReadRate;
      const followsPointsPerFrame =
        targetRegion?.length < 2 * this.pitchCutoff ||
        Math.abs(effectiveLoopEndSamples - positionParams.loopStartSamples) < 2 * this.pitchCutoff;
      const driftPending = driftAmount > 0 && loopActive && this.#driftPending;
      if (
        !targetRegion ||
        (rangeInputsChanged && followsPointsPerFrame) ||
        this.#pitchLoopGlide.isGliding ||
        driftPending
      ) {
        targetRegion = this.#calculateTargetRegion(
          positionParams,
          trimRange,
          driftAmount,
          readRate,
          true,
          loopEndOffsetSamples,
          loopActive,
        );
        previousReadRate = readRate;
      }

      // Both directions play the source samples [startSamples, endSamples).
      if (this.#needsStartPosition) {
        this.#needsStartPosition = false;
        const fromLoop = this.startFromLoop && loopActive;
        const first = fromLoop ? targetRegion.start : trimRange.startSamples;
        const last = fromLoop ? Math.min(targetRegion.end - 1, lastPosition) : lastPosition;
        mainGrain.position = approachDirection < 0 ? last : first;
        this.timestretch.reset();
        playhead.startNote(trimRange.startSamples, trimRange.endSamples, mainGrain.position);
      }

      this.loopWrapped = false;

      const envelopeGain = envelopes.gain.active ? envelopes.gain.value : 1;

      // Direction follows loop points every frame even when bounds update once per block.
      // Turns wait for an edge.
      targetRegion.direction = positionParams.loopStartSamples > effectiveLoopEndSamples ? -1 : 1;

      const canStretch = this.timestretch.canStretch;
      const playing = mainGrain.active;
      // Wait for the main grain to reach the loop. When stretch is available,
      // the playhead must also have reached it.
      if (
        playing &&
        loopActive &&
        !(canStretch && isApproaching(playhead.position, approachDirection, targetRegion))
      ) {
        playhead.enterLoop(mainGrain.position, approachDirection, targetRegion);
      }
      const inLoop = loopActive && playhead.inLoop;
      this.#inLoop = inLoop;
      // Use the target region until loop entry, then follow the active region.
      const loopRegion = inLoop ? playhead.activeRegion : targetRegion;
      this.loopRegion = loopRegion;

      if (!loopActive) this.#currentPanDrift = 0;
      this.#smoothedPanDrift = onePoleSmooth(
        this.#smoothedPanDrift,
        this.#currentPanDrift,
        this.#panDriftCoefficient,
      );
      const envelopePan = envelopes.pan.active ? envelopes.pan.value : 0;
      const effectivePan = Math.max(
        -1,
        Math.min(1, basePan + this.#smoothedPanDrift + envelopePan),
      );

      const timestretchActive = !(inLoop && loopRegion.isPitchLoop) && canStretch;
      const playheadRate = (timestretchActive ? 1 : readRate) * this.#playheadRateMultiplier;

      if (playing) {
        playhead.pullEndIn(
          playhead.direction(approachDirection),
          loopActive,
          trimRange,
          this.#loopShrinkLength,
        );
        this.#handleBoundary(
          approachDirection,
          targetRegion,
          trimRange,
          timestretchActive,
          playheadRate,
          readRate,
          loopActive,
        );
      }
      if (this.grains.isSilent) {
        if (this.#effectCount === 0) return this.#halt();
        // Let the post-effect stop fade ramp any residual filter/feedback energy to zero,
        // bringing any later scheduled stop forward to the source's natural end.
        this.pendingStopFrame = Math.min(this.pendingStopFrame ?? Infinity, frame);
      }
      // After #handleBoundary so voice/range reports match the region selected at this edge.
      this.isInPitchLoop = inLoop && loopRegion.isPitchLoop;
      const direction = playhead.direction(approachDirection);
      this.#previousPlayheadRate = playheadRate;

      const timestretchJumpTarget = this.timestretch.prepareJump(
        timestretchActive,
        mainGrain.position,
        playhead.position,
        direction,
        readRate,
        playheadRate,
        inLoop ? loopRegion.start : trimRange.startSamples,
        inLoop ? Math.min(trimRange.endSamples, loopRegion.end) : trimRange.endSamples,
      );

      if (mainGrain.active && this.#grainMix > 0) {
        const regionStart = inLoop ? loopRegion.start : trimRange.startSamples;
        const regionEnd = inLoop
          ? Math.min(trimRange.endSamples, loopRegion.end)
          : trimRange.endSamples;
        let loop = null;
        if (inLoop && this.#grainLoop) {
          // A copy of the initial region, wrapping the way the playhead settles into.
          const initialRegion = playhead.initialRegion;
          loop = this.#grainLoopRegion;
          loop.start = initialRegion.start;
          loop.length = initialRegion.length;
          loop.direction = initialRegion.direction < 0 ? -approachDirection : approachDirection;
          loop.pingPong = this.loopPingPong;
        }
        // Silent past the trim edge it travels toward. A looping grain can turn, so it
        // follows the playhead's rule instead: its edge fades read past the loop edge,
        // and it is silent only in a loop's silent tail.
        this.#maybeSpawnGrain(
          direction,
          readRate,
          regionStart,
          regionEnd,
          loop || direction > 0 ? -Infinity : trimRange.startSamples,
          loop ? playhead.activeRegion.tailEnd : direction < 0 ? Infinity : trimRange.endSamples,
          loop,
        );
      }

      this.#mainGrainMixGain = smoothMixGain(
        this.#mainGrainMixGain,
        mainGrainMixTarget,
        this.#grainMixCoefficient,
      );
      this.#grainMixGain = smoothMixGain(
        this.#grainMixGain,
        grainMixTarget,
        this.#grainMixCoefficient,
      );
      // 1 inside the audio, ramping to 0 at the audio end, 0 through the silent tail
      this.#collectMixInputs(
        audibleGain(mainGrain.position, -Infinity, playhead.activeRegion.tailEnd),
        this.#mainGrainMixGain,
        this.#grainMixGain,
      );
      if (this.#effectCount > 0) {
        if (this.#hasHpf) {
          if (this.#hpfCutoffSmoothed !== this.#hpfCutoffTarget) {
            this.#hpfCutoffSmoothed = onePoleSmooth(
              this.#hpfCutoffSmoothed,
              this.#hpfCutoffTarget,
              this.#hpfCutoffCoefficient,
              CUTOFF_SNAP_HZ,
            );
          }
          this.#hpf.setCutoff(this.#hpfCutoffSmoothed);
        }
        if (this.#hasLpf) {
          if (this.#lpfCutoffSmoothed !== this.#lpfCutoffTarget) {
            this.#lpfCutoffSmoothed = onePoleSmooth(
              this.#lpfCutoffSmoothed,
              this.#lpfCutoffTarget,
              this.#lpfCutoffCoefficient,
              CUTOFF_SNAP_HZ,
            );
          }
          const lpfHz = envelopes.filter.active
            ? this.#lpfCutoffSmoothed * centsToMultiplier(envelopes.filter.value)
            : this.#lpfCutoffSmoothed;
          this.#lpf.setCutoff(lpfHz);
        }
        if (this.#hasFeedback) {
          this.#feedback.advanceFrame(this.#transposedMidiNote);
        }
        if (this.#hasAm) {
          this.#am.advanceFrame(this.#transposedMidiNote);
        }
      }
      // Generate output for each channel
      for (let channel = 0; channel < numChannels; channel++) {
        // Safety check: ensure output channel exists
        if (!outputChannels[channel]) continue;

        const mixed = this.#mixInputs(channel, numChannels, readRate, effectivePan);
        let finalSample = mixed * velocityGain * envelopeGain * masterGain;
        for (let i = 0; i < this.#effectCount; i++) {
          const stage = this.#effectChain[i];
          if (stage === EFFECT_AM) finalSample = this.#am.processChannel(finalSample);
          else if (stage === EFFECT_HPF)
            finalSample = this.#hpf.processHighpass(finalSample, channel);
          else if (stage === EFFECT_LPF)
            finalSample = this.#lpf.processLowpass(finalSample, channel);
          else if (stage === EFFECT_FEEDBACK)
            finalSample = this.#feedback.processChannel(finalSample, channel);
        }
        // Apply note-boundary de-click ramps after voice effects so stops and one-shot
        // ends don't hard-cut residual filter energy to zero.
        finalSample = finalSample * startGain * stopGain;

        // Basic hard limiting, per voice
        outputChannels[channel][sample] += Math.max(
          -1,
          Math.min(1, isFinite(finalSample) ? finalSample : 0),
        );
      }
      this.grains.advance(readRate);

      if (!timestretchActive) {
        this.timestretch.reset();
        // When stretching ends, align the playhead with the main grain to avoid a thump.
        // The gap can exceed one period when a keytracked loop extends beyond trim,
        // because period jumps stop at trim.
        if (this.#stretching) playhead.moveTo(mainGrain.position);
      }
      playhead.advance(direction, playheadRate);
      // While stretching, the main grain follows the playhead in period jumps.
      mainGrain.position = timestretchActive
        ? this.timestretch.advance(mainGrain.position, direction, readRate, timestretchJumpTarget)
        : playhead.position;
      this.#stretching = timestretchActive;
    }

    // Report the loop region at the last audible frame, still
    // throttled per voice. Loop mode is reported as requested.
    const playedRegion = this.loopRegion;
    this.#loopMessage.loopStart = playedRegion.start / sampleRate;
    this.#loopMessage.loopEnd = playedRegion.end / sampleRate;
    this.#loopMessage.isInPitchLoop = this.isInPitchLoop;
    this.#loopMessage.loopMode = this.loopPingPong
      ? 'pingPong'
      : targetRegion.direction < 0
        ? 'reverse'
        : 'forward';
    this.#postRange(this.#loopMessage, blockTime);

    // Playhead for display, ~60 Hz to match screen refresh.
    if (this.reportPlayheadPosition) {
      // Not clamped to 1: a keytracked loop can play silent padding past the buffer end.
      this.#positionMessage.position = Math.max(
        0,
        this.#samplesToNormalized(this.playheadPosition),
      );
      this.#postRange(this.#positionMessage, blockTime, 1 / 60);
      this.#postGrains(blockTime);
    }
  }

  /**
   * Posts `voice:grains`, ~60 Hz, for display: every active spawned grain's `position`
   * and spawn `start` (fractions of the sample), window `gain`, `pan` offset and `detuneCents`. One empty report follows the last
   * grain, then nothing until grains spawn again. Allocates only when it posts.
   */
  #postGrains(blockTime, interval = 1 / 60) {
    const count = this.grains.spawnedCount;
    if (count === 0 && this.#postedGrainCount === 0) return;
    if (blockTime - this.#grainsPostTime < interval) return;
    const grains = [];
    for (let i = 0; i < this.grains.size; i++) {
      const grain = this.grains.grain(i);
      if (grain.kind !== SPAWNED_GRAIN) continue;
      const { position, start, gain, pan, rateMultiplier } = grain;
      grains.push({
        position: this.#samplesToNormalized(position),
        start: this.#samplesToNormalized(start),
        gain,
        pan,
        detuneCents: 1200 * Math.log2(rateMultiplier),
      });
    }
    this.#grainsPostTime = blockTime;
    this.#postedGrainCount = count;
    this.#postMessage({ type: 'voice:grains', grains, triggerId: this.triggerId });
  }
}
