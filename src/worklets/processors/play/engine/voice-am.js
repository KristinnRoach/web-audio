// Per-voice amplitude modulation stage on the audio thread.
// Unipolar dip in [1 - safeDepth, 1] where safeDepth <= 0.95, driven by a
// note-following oscillator at transposedMidiNote + octaveOffset * 12.

import {
  DEFAULT_ROOT_MIDI_NOTE,
  midiNoteToFrequency,
} from '@/utils/music-theory/utils/core-utils.ts';
import { maxSafeHz } from '@/nodes/params/audioparam-utils.ts';
import { Oscillator } from '@/worklets/shared/dsp/oscillator.js';
import { onePoleSmooth, onePoleSmoothingCoefficient } from '@/worklets/shared/dsp/smoothing.js';

const MAX_AM_DEPTH = 0.95;
const DEPTH_SMOOTHING_SEC = 0.005;
const DEPTH_SNAP_EPSILON = 1e-5;

export class VoiceAm {
  #maxHz;
  #oscillator;
  #depthCoeff;
  #depthTarget = 0;
  #depthSmoothed = 0;
  #semitoneOffset = 0;
  #midiNote = DEFAULT_ROOT_MIDI_NOTE;
  #currentFrequencyHz;
  #currentGain = 1;

  constructor(sampleRate) {
    this.#maxHz = maxSafeHz(sampleRate);
    this.#oscillator = new Oscillator(sampleRate, { waveform: 'pulse', dutyCycle: 0.5 });
    this.#depthCoeff = onePoleSmoothingCoefficient(DEPTH_SMOOTHING_SEC, sampleRate);
    this.#currentFrequencyHz = this.#computeFrequencyHz();
  }

  /** True while modulation depth is non-zero (or still smoothing down to zero). */
  get isActive() {
    return this.#depthTarget > 0 || this.#depthSmoothed > 0;
  }

  get currentFrequencyHz() {
    return this.#currentFrequencyHz;
  }

  /** Normalized depth in [0, 1], mapped to [0, 0.95]. Zero bypasses AM. */
  setDepth(depth, isPlaying = false) {
    if (!Number.isFinite(depth)) return;
    const mapped = Math.max(0, Math.min(1, depth)) * MAX_AM_DEPTH;
    this.#depthTarget = mapped;
    if (!isPlaying) this.#depthSmoothed = mapped;
  }

  /** Octave offset added to the voice's transposed MIDI note; jumps at once (the phase stays continuous). */
  setOctaveOffset(octaves) {
    if (!Number.isFinite(octaves)) return;
    this.#semitoneOffset = octaves * 12;
    this.#currentFrequencyHz = this.#computeFrequencyHz();
  }

  /** Sets the oscillator waveform (`sine`, `triangle`, `sawtooth`, `square`, `pulse`) and optional duty cycle. */
  setWaveform(waveform, dutyCycle) {
    this.#oscillator.setWaveform(waveform, dutyCycle);
  }

  /** Starts a note: snaps the smoothed depth when starting from idle. */
  trigger(wasPlaying = false) {
    if (!wasPlaying) this.#depthSmoothed = this.#depthTarget;
  }

  /** Resets oscillator phase and snaps the smoothed depth; keeps configured parameters across buffer reloads. */
  reset() {
    this.#oscillator.reset();
    this.#depthSmoothed = this.#depthTarget;
  }

  #computeFrequencyHz() {
    const hz = midiNoteToFrequency(this.#midiNote + this.#semitoneOffset);
    return Math.min(hz, this.#maxHz);
  }

  /** Follows the voice's (gliding) transposed MIDI note and advances smoothing and phase, once per output frame. */
  advanceFrame(transposedMidiNote) {
    if (this.#depthSmoothed !== this.#depthTarget) {
      this.#depthSmoothed = onePoleSmooth(
        this.#depthSmoothed,
        this.#depthTarget,
        this.#depthCoeff,
        DEPTH_SNAP_EPSILON,
      );
    }

    if (!this.isActive) return;

    if (this.#midiNote !== transposedMidiNote) {
      this.#midiNote = transposedMidiNote;
      this.#currentFrequencyHz = this.#computeFrequencyHz();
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
