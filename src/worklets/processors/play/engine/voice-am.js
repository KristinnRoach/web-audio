// Per-voice amplitude modulation stage on the audio thread.
// Mirrors VoiceEffects AM: unipolar dip in [1 - safeDepth, 1] where safeDepth <= 0.95,
// driven by a note-following oscillator at transposedMidiNote + octaveOffset * 12.

import {
  DEFAULT_ROOT_MIDI_NOTE,
  midiNoteToFrequency,
} from '@/utils/music-theory/utils/core-utils.ts';
import { maxSafeHz } from '@/nodes/params/audioparam-utils.ts';
import { Oscillator } from '@/worklets/shared/dsp/oscillator.js';
import { onePoleSmooth, onePoleSmoothingCoefficient } from '@/worklets/shared/dsp/smoothing.js';

const MAX_AM_DEPTH = 0.95;
const MIN_OCTAVE_OFFSET = -4;
const MAX_OCTAVE_OFFSET = 3;
const DEPTH_SMOOTHING_SEC = 0.005;
const OCTAVE_OFFSET_SMOOTHING_SEC = 0.005;
const NOTE_SNAP_SEMITONES = 1e-6;
const PARAM_SNAP_EPSILON = 1e-5;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export class VoiceAm {
  #sampleRate;
  #maxHz;
  #oscillator;
  #enabled;
  #depthTarget = 0;
  #depthSmoothed = 0;
  #depthCoeff;
  #semitoneOffsetTarget = 0;
  #semitoneOffsetSmoothed = 0;
  #semitoneOffsetCoeff;
  #noteMidiNote = DEFAULT_ROOT_MIDI_NOTE;
  #noteMidiNoteTarget = DEFAULT_ROOT_MIDI_NOTE;
  #noteMidiNoteCoeff = 1;
  #currentFrequencyHz;
  #currentGain = 1;

  constructor(sampleRate, enabled = true) {
    this.#sampleRate = sampleRate;
    this.#maxHz = maxSafeHz(sampleRate);
    this.#enabled = Boolean(enabled);
    this.#oscillator = new Oscillator(sampleRate, { waveform: 'pulse', dutyCycle: 0.5 });
    this.#depthCoeff = onePoleSmoothingCoefficient(DEPTH_SMOOTHING_SEC, sampleRate);
    this.#semitoneOffsetCoeff = onePoleSmoothingCoefficient(
      OCTAVE_OFFSET_SMOOTHING_SEC,
      sampleRate,
    );
    this.#currentFrequencyHz = this.#computeFrequencyHz();
  }

  /** True while enabled in the chain and modulation depth is non-zero. */
  get isActive() {
    return this.#enabled && (this.#depthTarget > 0 || this.#depthSmoothed > 0);
  }

  get currentFrequencyHz() {
    return this.#currentFrequencyHz;
  }

  get currentGain() {
    return this.#currentGain;
  }

  /** Enables or disables this stage (matching the voice effect chain). */
  setEnabled(enabled) {
    this.#enabled = Boolean(enabled);
    if (!this.#enabled) this.#currentGain = 1;
  }

  /** Normalized depth in [0, 1], mapped to [0, 0.95]. Zero bypasses AM. */
  setDepth(depth, smoothingTime = DEPTH_SMOOTHING_SEC, isPlaying = false) {
    if (!Number.isFinite(depth)) return;
    const mapped = clamp(depth, 0, 1) * MAX_AM_DEPTH;
    this.#depthTarget = mapped;
    if (!isPlaying || smoothingTime <= 0) {
      this.#depthSmoothed = mapped;
      this.#depthCoeff = 1;
      if (mapped <= 0) this.#currentGain = 1;
    } else {
      this.#depthCoeff = onePoleSmoothingCoefficient(smoothingTime, this.#sampleRate);
    }
  }

  /** Octave offset added to the voice's transposed MIDI note (-4 to 3). */
  setOctaveOffset(octaves, smoothingTime = OCTAVE_OFFSET_SMOOTHING_SEC, isPlaying = false) {
    if (!Number.isFinite(octaves)) return;
    const semitones = clamp(octaves, MIN_OCTAVE_OFFSET, MAX_OCTAVE_OFFSET) * 12;
    this.#semitoneOffsetTarget = semitones;
    if (!isPlaying || smoothingTime <= 0) {
      this.#semitoneOffsetSmoothed = semitones;
      this.#semitoneOffsetCoeff = 1;
      this.#currentFrequencyHz = this.#computeFrequencyHz();
    } else {
      this.#semitoneOffsetCoeff = onePoleSmoothingCoefficient(smoothingTime, this.#sampleRate);
    }
  }

  /** Sets the oscillator waveform (`sine`, `triangle`, `sawtooth`, `square`, `pulse`) and optional duty cycle. */
  setWaveform(waveform, dutyCycle) {
    this.#oscillator.setWaveform(waveform, dutyCycle);
  }

  /** Starts a note: sets pitch target/glide and snaps parameters when starting from idle. */
  trigger(transposedMidiNote, glideFromTransposedMidiNote, glideSeconds = 0, wasPlaying = false) {
    this.#noteMidiNoteTarget = transposedMidiNote;
    this.#noteMidiNote =
      glideSeconds > 0 && glideFromTransposedMidiNote !== undefined
        ? glideFromTransposedMidiNote
        : transposedMidiNote;
    this.#noteMidiNoteCoeff = onePoleSmoothingCoefficient(glideSeconds, this.#sampleRate);

    if (!wasPlaying) {
      this.#depthSmoothed = this.#depthTarget;
      this.#semitoneOffsetSmoothed = this.#semitoneOffsetTarget;
    }
    this.#currentFrequencyHz = this.#computeFrequencyHz();
  }

  /** Retunes a sounding note without resetting oscillator phase. */
  retune(transposedMidiNote, glideSeconds = 0) {
    this.#noteMidiNoteTarget = transposedMidiNote;
    if (glideSeconds <= 0) {
      this.#noteMidiNote = transposedMidiNote;
      this.#noteMidiNoteCoeff = 1;
      this.#currentFrequencyHz = this.#computeFrequencyHz();
    } else {
      this.#noteMidiNoteCoeff = onePoleSmoothingCoefficient(glideSeconds, this.#sampleRate);
    }
  }

  /** Resets oscillator phase and snaps smoothed state; keeps configured parameters across buffer reloads. */
  reset() {
    this.#oscillator.reset(0);
    this.#depthSmoothed = this.#depthTarget;
    this.#semitoneOffsetSmoothed = this.#semitoneOffsetTarget;
    this.#currentFrequencyHz = this.#computeFrequencyHz();
    this.#currentGain = 1;
  }

  #computeFrequencyHz() {
    const hz = midiNoteToFrequency(this.#noteMidiNote + this.#semitoneOffsetSmoothed);
    return Math.min(hz, this.#maxHz);
  }

  /** Advances pitch/param smoothing and oscillator phase once per output frame (shared across channels). */
  advanceFrame() {
    let freqDirty = false;
    if (this.#noteMidiNote !== this.#noteMidiNoteTarget) {
      this.#noteMidiNote = onePoleSmooth(
        this.#noteMidiNote,
        this.#noteMidiNoteTarget,
        this.#noteMidiNoteCoeff,
        NOTE_SNAP_SEMITONES,
      );
      freqDirty = true;
    }
    if (this.#semitoneOffsetSmoothed !== this.#semitoneOffsetTarget) {
      this.#semitoneOffsetSmoothed = onePoleSmooth(
        this.#semitoneOffsetSmoothed,
        this.#semitoneOffsetTarget,
        this.#semitoneOffsetCoeff,
        PARAM_SNAP_EPSILON,
      );
      freqDirty = true;
    }
    if (freqDirty) {
      this.#currentFrequencyHz = this.#computeFrequencyHz();
    }
    if (this.#depthSmoothed !== this.#depthTarget) {
      this.#depthSmoothed = onePoleSmooth(
        this.#depthSmoothed,
        this.#depthTarget,
        this.#depthCoeff,
        PARAM_SNAP_EPSILON,
      );
    }

    if (!this.isActive) {
      this.#currentGain = 1;
      return;
    }

    const halfDepth = this.#depthSmoothed * 0.5;
    const osc = this.#oscillator.nextSample(this.#currentFrequencyHz);
    this.#currentGain = 1 - halfDepth + halfDepth * osc;
  }

  /** Applies the current frame's AM gain to one channel sample; bypasses when inactive. */
  processChannel(sample) {
    if (!this.isActive) return sample;
    return sample * this.#currentGain;
  }
}
