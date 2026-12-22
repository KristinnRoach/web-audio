// Per-voice harmonic feedback stage, wrapping FeedbackDelay on the audio thread.
// Mirrors HarmonicFeedback + feedback-delay-processor.js: pitch-tracked delay line,
// pitch scale multiplier, internal lowpass, auto-gain, and per-note exponential decay.
// Preallocates stereo delay buffers lazily on first non-zero amount (never inside render).

import {
  DEFAULT_ROOT_MIDI_NOTE,
  midiNoteToFrequency,
} from '@/utils/music-theory/utils/core-utils.ts';
import { FeedbackDelay } from '@/worklets/processors/delay/FeedbackDelay.js';
import { onePoleSmooth, onePoleSmoothingCoefficient } from '@/worklets/shared/dsp/smoothing.js';

const AUTO_GAIN_STRENGTH = 2.5;
const MIN_FEEDBACK = 0.001;
const MAX_FEEDBACK = 0.999;
const MIN_DECAY = 0.15;
const MAX_DECAY = 1;
const MIN_DELAY_TIME = 0.00012656238799684143; // B8 natural in seconds
const MAX_DELAY_TIME = 2;
const MIN_LOWPASS_HZ = 100;
const MAX_LOWPASS_HZ = 16000;
const DEFAULT_LOWPASS_HZ = 10000;
const LOWPASS_SMOOTHING_SEC = 0.1;
const MIN_PITCH_SCALE = 0.25;
const MAX_PITCH_SCALE = 4;
// HarmonicFeedback.setDelayMultiplier uses glideTime = 0.75 s (~95% settled after 3 time constants).
const PITCH_SCALE_SMOOTHING_SEC = 0.25;
const DECAY_FLOOR = 0.01;
const NOTE_SNAP_SEMITONES = 1e-6;
const PARAM_SNAP_EPSILON = 1e-4;
const TAIL_SILENCE_THRESHOLD = 1e-4;
const TAIL_SILENCE_HOLD_SECONDS = 0.05;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function mapFeedbackMacro(amount) {
  if (amount <= 0) return 0;
  return MIN_FEEDBACK + (MAX_FEEDBACK - MIN_FEEDBACK) * Math.pow(amount, 0.25);
}

export class VoiceFeedback {
  #sampleRate;
  #delay;
  #enabled;
  #amountMacro = 0;
  #mappedAmount = 0;
  #decay = 1;
  #lowpassTarget = DEFAULT_LOWPASS_HZ;
  #lowpassSmoothed = DEFAULT_LOWPASS_HZ;
  #lowpassCoeff;
  #pitchScaleTarget = 1;
  #pitchScaleSmoothed = 1;
  #pitchScaleCoeff;
  #noteMidiNote = DEFAULT_ROOT_MIDI_NOTE;
  #noteMidiNoteTarget = DEFAULT_ROOT_MIDI_NOTE;
  #noteMidiNoteCoeff = 1;
  #decayActive = false;
  #decayFinished = false;
  #decayElapsedSeconds = 0;
  #currentDelayTime;
  #effectiveFeedbackAmount = 0;
  #framePeak = 0;
  #silentTailFrames = 0;

  constructor(sampleRate, enabled = true) {
    this.#sampleRate = sampleRate;
    this.#enabled = Boolean(enabled);
    this.#delay = new FeedbackDelay(sampleRate);
    this.#delay.setAutoGain(true, AUTO_GAIN_STRENGTH);
    this.#lowpassCoeff = onePoleSmoothingCoefficient(LOWPASS_SMOOTHING_SEC, sampleRate);
    this.#pitchScaleCoeff = onePoleSmoothingCoefficient(PITCH_SCALE_SMOOTHING_SEC, sampleRate);
    this.#currentDelayTime = clamp(
      1 / midiNoteToFrequency(DEFAULT_ROOT_MIDI_NOTE),
      MIN_DELAY_TIME,
      MAX_DELAY_TIME,
    );
  }

  /** True while enabled in the chain, delay buffers are allocated, and macro amount is above zero. */
  get isActive() {
    return this.#enabled && this.#amountMacro > 0 && this.#delay.initialized;
  }

  /** Enables or disables this stage (matching the voice effect chain) and lazily allocates buffers when needed. */
  setEnabled(enabled) {
    this.#enabled = Boolean(enabled);
    this.#ensureBuffers();
  }

  #ensureBuffers() {
    if (this.#enabled && this.#amountMacro > 0 && !this.#delay.initialized) {
      this.#delay.initializeBuffers(2);
    }
  }

  get currentDelayTime() {
    return this.#currentDelayTime;
  }

  get effectiveFeedbackAmount() {
    return this.#effectiveFeedbackAmount;
  }

  /** Macro amount in [0, 1]. Zero bypasses feedback and avoids buffer allocation until needed. */
  setAmount(amount, isPlaying = false) {
    if (!Number.isFinite(amount)) return;
    const clamped = clamp(amount, 0, 1);
    const wasOff = this.#amountMacro <= 0;
    this.#amountMacro = clamped;
    this.#mappedAmount = mapFeedbackMacro(clamped);

    if (clamped <= 0) {
      this.#effectiveFeedbackAmount = 0;
      this.#decayActive = false;
      this.#decayFinished = false;
      this.#silentTailFrames = 0;
      this.#delay.clear();
      return;
    }

    this.#ensureBuffers();
    if (wasOff && isPlaying) {
      this.#decayElapsedSeconds = 0;
      this.#decayActive = true;
      this.#decayFinished = false;
      this.#silentTailFrames = 0;
    }
  }

  /** Decay factor in [0, 1], mapped to [0.15, 1]. */
  setDecay(value) {
    if (!Number.isFinite(value)) return;
    const clamped = clamp(value, 0, 1);
    this.#decay = MIN_DECAY + clamped * (MAX_DECAY - MIN_DECAY);
  }

  /** Feedback loop lowpass cutoff in Hz (100–16000). */
  setLowpassCutoff(hz, smoothingTime = LOWPASS_SMOOTHING_SEC, isPlaying = false) {
    if (!Number.isFinite(hz) || hz < MIN_LOWPASS_HZ || hz > MAX_LOWPASS_HZ) return;
    this.#lowpassTarget = hz;
    if (!isPlaying || smoothingTime <= 0) {
      this.#lowpassSmoothed = hz;
      this.#lowpassCoeff = 1;
    } else {
      this.#lowpassCoeff = onePoleSmoothingCoefficient(smoothingTime, this.#sampleRate);
    }
  }

  /** Delay multiplier in [0.25, 4]. */
  setPitchScale(scale, smoothingTime = PITCH_SCALE_SMOOTHING_SEC, isPlaying = false) {
    if (!Number.isFinite(scale)) return;
    const clamped = clamp(scale, MIN_PITCH_SCALE, MAX_PITCH_SCALE);
    this.#pitchScaleTarget = clamped;
    if (!isPlaying || smoothingTime <= 0) {
      this.#pitchScaleSmoothed = clamped;
      this.#pitchScaleCoeff = 1;
      this.#updateDelayTime();
    } else {
      this.#pitchScaleCoeff = onePoleSmoothingCoefficient(smoothingTime, this.#sampleRate);
    }
  }

  /** Starts a note: clears stale delay audio, resets decay, and sets pitch target/glide. */
  trigger(transposedMidiNote, glideFromTransposedMidiNote, glideSeconds = 0, wasPlaying = false) {
    if (this.isActive) this.#delay.clear();
    this.#silentTailFrames = 0;
    this.#framePeak = 0;

    this.#noteMidiNoteTarget = transposedMidiNote;
    this.#noteMidiNote =
      glideSeconds > 0 && glideFromTransposedMidiNote !== undefined
        ? glideFromTransposedMidiNote
        : transposedMidiNote;
    this.#noteMidiNoteCoeff = onePoleSmoothingCoefficient(glideSeconds, this.#sampleRate);

    if (!wasPlaying) {
      this.#lowpassSmoothed = this.#lowpassTarget;
      this.#pitchScaleSmoothed = this.#pitchScaleTarget;
    }

    this.#decayElapsedSeconds = 0;
    this.#decayActive = this.#amountMacro > 0;
    this.#decayFinished = false;
    this.#updateDelayTime();
  }

  /** Retunes a sounding note without clearing delay audio or restarting decay. */
  retune(transposedMidiNote, glideSeconds = 0) {
    this.#noteMidiNoteTarget = transposedMidiNote;
    if (glideSeconds <= 0) {
      this.#noteMidiNote = transposedMidiNote;
      this.#noteMidiNoteCoeff = 1;
      this.#updateDelayTime();
    } else {
      this.#noteMidiNoteCoeff = onePoleSmoothingCoefficient(glideSeconds, this.#sampleRate);
    }
  }

  /** Clears delay buffers and decay state; keeps configured parameters across buffer reloads. */
  reset() {
    this.#delay.clear();
    this.#decayActive = false;
    this.#decayFinished = false;
    this.#decayElapsedSeconds = 0;
    this.#effectiveFeedbackAmount = 0;
    this.#framePeak = 0;
    this.#silentTailFrames = 0;
  }

  #updateDelayTime() {
    const baseDelay = Math.max(MIN_DELAY_TIME, 1 / midiNoteToFrequency(this.#noteMidiNote));
    this.#currentDelayTime = clamp(
      baseDelay * this.#pitchScaleSmoothed,
      MIN_DELAY_TIME,
      MAX_DELAY_TIME,
    );
  }

  /** Advances per-frame pitch/param smoothing and decay once per output frame (shared across channels). */
  advanceFrame() {
    this.#framePeak = 0;

    let delayDirty = false;
    if (this.#noteMidiNote !== this.#noteMidiNoteTarget) {
      this.#noteMidiNote = onePoleSmooth(
        this.#noteMidiNote,
        this.#noteMidiNoteTarget,
        this.#noteMidiNoteCoeff,
        NOTE_SNAP_SEMITONES,
      );
      delayDirty = true;
    }
    if (this.#pitchScaleSmoothed !== this.#pitchScaleTarget) {
      this.#pitchScaleSmoothed = onePoleSmooth(
        this.#pitchScaleSmoothed,
        this.#pitchScaleTarget,
        this.#pitchScaleCoeff,
        PARAM_SNAP_EPSILON,
      );
      delayDirty = true;
    }
    if (this.#lowpassSmoothed !== this.#lowpassTarget) {
      this.#lowpassSmoothed = onePoleSmooth(
        this.#lowpassSmoothed,
        this.#lowpassTarget,
        this.#lowpassCoeff,
        PARAM_SNAP_EPSILON,
      );
    }

    if (delayDirty) {
      this.#updateDelayTime();
    }

    if (!this.isActive) {
      this.#effectiveFeedbackAmount = 0;
      return;
    }

    if (this.#decayFinished) {
      this.#effectiveFeedbackAmount = 0;
      return;
    }

    let effective = this.#mappedAmount;
    if (this.#decayActive) {
      const delayCompensation = Math.min(100, 0.5 / this.#currentDelayTime);
      const timeConstant = Math.pow(this.#decay, 5) * 1000 * delayCompensation + 0.5;
      const decayFactor = Math.exp(-this.#decayElapsedSeconds / timeConstant);
      effective = this.#mappedAmount * decayFactor;
      this.#decayElapsedSeconds += 1 / this.#sampleRate;

      if (effective < DECAY_FLOOR) {
        this.#decayActive = false;
        this.#decayFinished = true;
        effective = 0;
      }
    }

    this.#effectiveFeedbackAmount = effective;
  }

  /** Processes one sample on `channel`; bypasses when inactive. */
  processChannel(sample, channel) {
    if (!this.isActive) return sample;
    const out = this.#delay.processSample(
      sample,
      channel,
      this.#effectiveFeedbackAmount,
      this.#currentDelayTime,
      this.#lowpassSmoothed,
    );
    const abs = Math.abs(out);
    if (abs > this.#framePeak) this.#framePeak = abs;
    return out;
  }

  /**
   * Call once per frame after `processChannel` when dry grains are silent.
   * Returns true once the feedback tail has decayed below the silence threshold
   * for at least one full delay period (minimum 50 ms).
   */
  updateTailSilence() {
    if (!this.isActive) return true;
    if (this.#framePeak < TAIL_SILENCE_THRESHOLD) {
      this.#silentTailFrames++;
    } else {
      this.#silentTailFrames = 0;
    }
    const holdSeconds = this.#decayFinished
      ? TAIL_SILENCE_HOLD_SECONDS
      : Math.max(TAIL_SILENCE_HOLD_SECONDS, this.#currentDelayTime * 1.1);
    return this.#silentTailFrames >= Math.ceil(holdSeconds * this.#sampleRate);
  }
}
