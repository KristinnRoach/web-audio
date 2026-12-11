// One resolved window in source samples. Direction is the requested loop order;
// the voice keeps its current travel direction until the next loop edge.
// Instances per voice: the window the params resolve to now, the latched window the
// current pass started from, and the part of it the pass still plays.
export class LoopWindow {
  start = 0;
  length = 0;
  direction = 1;
  isPitchLoop = false;
  // A pitch loop's glided length before loopEnd modulation; a time loop's length.
  baseLength = 0;
  // Where a window runs into silence past the audio, or Infinity.
  tailEnd = Infinity;

  get end() {
    return this.start + this.length;
  }

  copy(other) {
    this.start = other.start;
    this.length = other.length;
    this.direction = other.direction;
    this.isPitchLoop = other.isPitchLoop;
    this.baseLength = other.baseLength;
    this.tailEnd = other.tailEnd;
  }

  reset() {
    this.start = 0;
    this.length = 0;
    this.direction = 1;
    this.isPitchLoop = false;
    this.baseLength = 0;
    this.tailEnd = Infinity;
  }
}
