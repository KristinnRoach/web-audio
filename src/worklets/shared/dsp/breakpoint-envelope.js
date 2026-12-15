// Audio-thread breakpoint envelope: walks an EnvelopeShape (see
// nodes/modulators/envelope/envelope-shape.ts) one output frame at a time, as unitless
// values. The caller chooses the units and where to apply the values.
// ponytail: no loop restart bridge yet; a loop restart that cuts a pass mid-shape
// jumps to point 0.

import { onePoleSmooth, onePoleSmoothingCoefficient } from './smoothing.js';

// Exponential segments can't start or end at zero, so they suit positive shapes only.
const MIN_EXP_VALUE = 1e-4;

export class BreakpointEnvelope {
  #sampleRate;
  #curve = 'linear';
  #curveCoefficient = 0;
  #target = 0;
  // A held sustain follows its point's value in the current shape, so edits apply live.
  #holding = false;
  // ponytail: fixed ~10 ms smoothing, so sustain edits don't click
  #holdSmoothingCoefficient;

  constructor(sampleRate) {
    this.#sampleRate = sampleRate;
    // Read at every segment start, so a new shape takes effect at the next point.
    this.shape = null;
    // Time scale, read at every segment start like the shape. 2 plays twice as fast.
    this.timeScale = 1;
    this.value = 0;
    this.released = false;
    this.done = false;
    this.index = 0;
    this.remaining = 0;
    this.#holdSmoothingCoefficient = onePoleSmoothingCoefficient(0.01, sampleRate);
  }

  trigger() {
    if (!this.shape) return;
    this.released = false;
    this.done = false;
    this.value = this.shape.points[0].value;
    this.#beginSegment(0);
  }

  /** Holds the current value, then plays the points after `releasePoint` at their spacing. */
  release() {
    if (!this.shape || this.released) return;
    this.released = true;
    this.#beginSegment(this.shape.releasePoint);
  }

  /**
   * Aims the running segment at its end point's value in the current shape, keeping
   * its remaining time and curve, so a value edit lands without a jump.
   */
  retarget() {
    const to = this.remaining > 0 && this.shape?.points[this.index + 1];
    if (!to) return;
    this.#target = to.value;
    this.#curveCoefficient =
      this.#curve === 'exponential'
        ? (Math.max(to.value, MIN_EXP_VALUE) / this.value) ** (1 / this.remaining)
        : (to.value - this.value) / this.remaining;
  }

  /** Value for the current sample, then advances one sample. */
  next() {
    const value = this.value;
    const held = this.#holding && this.shape?.points[this.index];
    if (held) this.value = onePoleSmooth(this.value, held.value, this.#holdSmoothingCoefficient);
    if (this.remaining > 0) {
      if (this.#curve === 'exponential') this.value *= this.#curveCoefficient;
      else if (this.#curve === 'linear') this.value += this.#curveCoefficient;
      if (--this.remaining === 0) {
        this.value = this.#target;
        this.#beginSegment(this.index + 1);
      }
    }
    return value;
  }

  #beginSegment(index) {
    const { points, mode, sustainPoint } = this.shape;
    const last = points.length - 1;
    this.index = index;
    this.remaining = 0;
    this.#holding = false;

    if (index >= last) {
      if (mode.type === 'loop' && !this.released) {
        this.value = points[0].value;
        return this.#beginSegment(0);
      }
      this.done = this.released || mode.type === 'once';
      return;
    }
    // Hold until release.
    if (mode.type === 'sustain' && !this.released && index === sustainPoint) {
      this.#holding = true;
      return;
    }

    const from = points[index];
    const to = points[index + 1];
    const frames = Math.max(
      1,
      Math.round(((to.time - from.time) * this.#sampleRate) / this.timeScale),
    );
    this.#curve = from.curve ?? 'linear';
    this.#target = to.value;
    this.remaining = frames;

    if (this.#curve === 'exponential') {
      this.value = Math.max(this.value, MIN_EXP_VALUE);
      this.#curveCoefficient = (Math.max(to.value, MIN_EXP_VALUE) / this.value) ** (1 / frames);
    } else {
      this.#curveCoefficient = (to.value - this.value) / frames;
    }
  }
}
