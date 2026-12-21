// Audio-thread breakpoint envelope: walks an EnvelopeShape (see
// nodes/modulators/envelope/envelope-shape.ts) one output frame at a time, as unitless
// values. The caller chooses the units and where to apply the values.
// ponytail: no loop restart bridge yet; a loop restart that cuts a pass mid-shape
// jumps to point 0.

import { onePoleSmooth, onePoleSmoothingCoefficient } from './smoothing.js';

// A segment is a tension curve, y = (1 - e^(-k t)) / (1 - e^(-k)), set by its point's
// `tension` k. It only bends time, so it works from and across zero. Positive k moves fast
// first and eases into the next point, like an analog envelope; negative k starts slow;
// 0 (the default) is linear, and so is anything below MIN_TENSION, where the formula
// nears 0 / 0. Keep in step with sampleEnvelopeShape in envelope-shape.ts.
const MIN_TENSION = 1e-3;

export class BreakpointEnvelope {
  #sampleRate;
  #target = 0;
  // Change per sample of a linear segment.
  #linearStep = 0;
  // Tension per sample of a bent segment, 0 when linear. A bent segment's value is
  // #from + #tensionScale * (1 - #tensionPhase).
  #tensionPerFrame = 0;
  #from = 0;
  #tensionPhase = 1;
  #tensionStep = 1;
  #tensionScale = 0;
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
    if (!this.shape || this.released || this.done) return;
    this.released = true;
    this.#beginSegment(this.shape.releasePoint);
  }

  /**
   * Applies a new shape live without a jump: keeps `index` in bounds if `points` shrank,
   * resumes from the current point if a held sustain no longer applies, and re-aims a
   * running segment at its end point's value over its remaining frames.
   */
  retarget() {
    const points = this.shape?.points;
    if (!points?.length) return;
    const last = points.length - 1;
    this.index = Math.min(this.index, last);
    if (this.#holding) {
      if (!this.#shouldHold(this.index)) this.#beginSegment(this.index);
      return;
    }
    if (this.remaining === 0) return;
    if (last === 0) {
      this.#beginSegment(0);
      return;
    }
    if (this.index >= last) this.index = last - 1;
    this.#startCurve(points[this.index + 1].value, this.remaining);
  }

  /** Value for the current sample, then advances one sample. */
  next() {
    const value = this.value;
    const held = this.#holding && this.shape?.points[this.index];
    if (held) this.value = onePoleSmooth(this.value, held.value, this.#holdSmoothingCoefficient);
    if (this.remaining > 0) {
      if (this.#tensionPerFrame !== 0) {
        this.#tensionPhase *= this.#tensionStep;
        this.value = this.#from + this.#tensionScale * (1 - this.#tensionPhase);
      } else this.value += this.#linearStep;
      if (--this.remaining === 0) {
        this.value = this.#target;
        this.#beginSegment(this.index + 1);
      }
    }
    return value;
  }

  #shouldHold(index) {
    const { points, mode, sustainPoint } = this.shape;
    return (
      mode.type === 'sustain' &&
      !this.released &&
      (index === sustainPoint || index >= points.length - 1)
    );
  }

  #beginSegment(index) {
    const { points, mode } = this.shape;
    const last = points.length - 1;
    this.index = Math.min(index, last);
    this.remaining = 0;
    this.#holding = false;

    // Hold until release.
    if (this.#shouldHold(this.index)) {
      this.#holding = true;
      return;
    }
    if (this.index >= last) {
      if (mode.type === 'loop' && !this.released && last > 0) {
        this.value = points[0].value;
        return this.#beginSegment(0);
      }
      this.done = this.released || mode.type === 'once' || last === 0;
      return;
    }

    const from = points[this.index];
    const to = points[this.index + 1];
    const frames = Math.max(
      1,
      Math.round(((to.time - from.time) * this.#sampleRate) / this.timeScale),
    );
    const tension = from.tension ?? 0;
    this.#tensionPerFrame = Math.abs(tension) < MIN_TENSION ? 0 : tension / frames;
    this.remaining = frames;
    this.#startCurve(to.value, frames);
  }

  /** Aims the current curve from the current value at `target`, `frames` from now. */
  #startCurve(target, frames) {
    this.#target = target;
    if (this.#tensionPerFrame !== 0) {
      this.#from = this.value;
      this.#tensionPhase = 1;
      // The rest of a tension curve is itself one, with the tension left over. Using that
      // keeps a retargeted segment on its curve instead of restarting the whole bend.
      this.#tensionStep = Math.exp(-this.#tensionPerFrame);
      this.#tensionScale = (target - this.value) / (1 - Math.exp(-this.#tensionPerFrame * frames));
    } else {
      this.#linearStep = (target - this.value) / frames;
    }
  }
}
