// Playback bounds in source samples. Direction records the requested loop order.
// The voice computes the target region. The scheduler keeps two copies per pass:
// the initial region stays fixed and the active region can shrink.
export class PlaybackRegion {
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
