// Pitch-loop length and position glides. Preallocated state, no allocation while
// rendering; lives outside loop target resolution so idle reporting stays pure.

import { onePoleSmoothingCoefficient, onePoleSmooth } from '@/worklets/shared/dsp/smoothing.js';

// ~0.17 cents in log-length space: inaudible error, ~3x shorter tail than 1e-12.
const LOG_LENGTH_SNAP_DISTANCE = 1e-4;
const POSITION_SNAP_DISTANCE = 1e-6;

export class PitchLoopGlide {
  #sampleRate;
  #lengthCoefficient;
  #positionCoefficient;
  #logLength = null;
  #start = null;
  lengthGliding = false;
  positionGliding = false;

  constructor(sampleRate, lengthSeconds = 0, positionSeconds = 0) {
    this.#sampleRate = sampleRate;
    this.#lengthCoefficient = onePoleSmoothingCoefficient(lengthSeconds, sampleRate);
    this.#positionCoefficient = onePoleSmoothingCoefficient(positionSeconds, sampleRate);
  }

  get isGliding() {
    return this.lengthGliding || this.positionGliding;
  }

  /** Whether length changes glide; when false they jump. */
  get glidesLength() {
    return this.#lengthCoefficient !== 1;
  }

  get start() {
    return this.#start;
  }

  setLengthGlide(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    this.#lengthCoefficient = onePoleSmoothingCoefficient(seconds, this.#sampleRate);
  }

  setPositionGlide(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    this.#positionCoefficient = onePoleSmoothingCoefficient(seconds, this.#sampleRate);
  }

  reset() {
    this.#logLength = null;
    this.#start = null;
    this.lengthGliding = false;
    this.positionGliding = false;
  }

  // Start the next pitch loop glide from the time loop's position and length.
  seedTimeLoop(start, length) {
    this.lengthGliding = false;
    this.#logLength = length > 0 ? Math.log(length) : null;
    this.positionGliding = false;
    this.#start = start;
  }

  // One-pole glide in the log domain (even pitch glide) for any pitch loop,
  // quantized or unquantized. Clamps state to trim so narrow trim cannot hide
  // an imaginary glide.
  glideLength(targetLength, trimLength, loopEnabled) {
    const fittedTarget = Math.min(targetLength, trimLength);
    this.lengthGliding = false;
    if (!loopEnabled || fittedTarget <= 0) {
      this.#logLength = fittedTarget > 0 ? Math.log(fittedTarget) : null;
      return fittedTarget;
    }

    if (this.#logLength !== null && trimLength > 0) {
      const maxLog = Math.log(trimLength);
      if (this.#logLength > maxLog) this.#logLength = maxLog;
    }

    const logTarget = Math.log(fittedTarget);
    if (this.#logLength === null || this.#lengthCoefficient === 1) {
      this.#logLength = logTarget;
      return fittedTarget;
    }

    this.#logLength = onePoleSmooth(
      this.#logLength,
      logTarget,
      this.#lengthCoefficient,
      LOG_LENGTH_SNAP_DISTANCE,
    );
    this.lengthGliding = this.#logLength !== logTarget;
    return this.lengthGliding ? Math.min(Math.exp(this.#logLength), trimLength) : fittedTarget;
  }

  // Move the pitch loop region gradually; apply progress at each wrap or turn.
  glidePosition(targetStart, trimStart, maxStart, loopEnabled, lengthUnchanged) {
    if (this.#start !== null) {
      // Trim pushes the glide along with it.
      this.#start = Math.min(Math.max(this.#start, trimStart), maxStart);
    }
    this.positionGliding = false;
    if (
      !loopEnabled ||
      !lengthUnchanged ||
      this.#start === null ||
      this.#positionCoefficient === 1
    ) {
      this.#start = targetStart;
      return targetStart;
    }

    this.#start = onePoleSmooth(
      this.#start,
      targetStart,
      this.#positionCoefficient,
      POSITION_SNAP_DISTANCE,
    );
    this.positionGliding = this.#start !== targetStart;
    return this.#start;
  }
}
