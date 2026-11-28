// Grains are reads of the source. The current grain is the playhead; every other grain
// is one record in one ordered list (oldest first), of one of two kinds:
//
// - An outgoing grain is how the playhead hands off at an edge (wrap, turn, trim end): it
//   reads on from where the playhead was, in the direction it was going, and fades out,
//   while the playhead relocates, or stops at the note's last edge. Outgoing grains nest:
//   a newer one fades from what was audible when it started, older ones included, so
//   overlapping edges stay continuous (unity gain). Fade length and progress are in source
//   samples, so a fade covers the same stretch of audio at any playback rate.
// - A spawned grain is a finite windowed read (Hann fade-in, sustain, Hann fade-out) with
//   its own rate ratio and stereo pan, summed on top of the playhead. Its window runs in
//   output frames.

export const MAX_OUTGOING_GRAINS = 4; // reasonable: 2-16
export const MAX_SPAWNED_GRAINS = 8;

/** Grain kind: hands off at an edge; nested crossfade over source samples. */
export const OUTGOING_GRAIN = 0;
/** Grain kind: layered on top; Hann window over output frames. */
export const SPAWNED_GRAIN = 1;

// Symmetric Hann-tapered window: raised-cosine fade-in and fade-out, flat top in between.
function windowGain(age, length, fadeLength) {
  if (fadeLength <= 0) return 1;
  if (age < fadeLength) return 0.5 - 0.5 * Math.cos((Math.PI * age) / fadeLength);
  const remaining = length - age;
  if (remaining < fadeLength) return 0.5 - 0.5 * Math.cos((Math.PI * remaining) / fadeLength);
  return 1;
}

export class GrainPool {
  /**
   * The playhead. `active` is false once the note's last edge has faded it out;
   * it still moves, unheard, so the rest of the voice can keep its timing.
   */
  current = { position: 0, active: true };
  // Oldest first. Preallocated and reused: this runs on the audio thread.
  #grains = Array.from({ length: MAX_OUTGOING_GRAINS + MAX_SPAWNED_GRAINS }, () => ({
    kind: OUTGOING_GRAIN,
    position: 0,
    /** Where the grain started reading. */
    start: 0,
    direction: 1,
    rateRatio: 1,
    pan: 0,
    /** Source range the grain can be heard in; it fades to silence at either edge. */
    audibleStart: -Infinity,
    audibleEnd: Infinity,
    /** Length and progress: source samples for outgoing grains, output frames for spawned. */
    length: 0,
    progress: 0,
    /** Spawned grains: Hann fade-in and fade-out length. */
    fadeLength: 0,
    /** Outgoing grains: the weight of what plays inside it (0 when it starts, rising to 1). */
    mix: 0,
    /** Spawned grains: the window gain. */
    gain: 0,
  }));
  #size = 0;
  #outgoingCount = 0;
  #spawnedCount = 0;

  /** Number of grains, both kinds. */
  get size() {
    return this.#size;
  }

  /** Number of outgoing grains still fading. */
  get outgoingCount() {
    return this.#outgoingCount;
  }

  /** Number of spawned grains still sounding. */
  get spawnedCount() {
    return this.#spawnedCount;
  }

  /** Nothing left to hear: the playhead has stopped and every grain has finished. */
  get isSilent() {
    return !this.current.active && this.#size === 0;
  }

  /** Grain `i`, oldest first. */
  grain(i) {
    return this.#grains[i];
  }

  /**
   * Starts an outgoing grain where the playhead is now. The caller then relocates
   * the playhead, or stops it with `endCurrent()`.
   * @param {1 | -1} direction The playhead's direction before the edge (differs
   *   from its next direction only for a turn).
   * @param {number} length Fade length in source samples.
   * @param {number} audibleEnd Where that position's loop runs into silence, or Infinity.
   *   Trim can move during the fade; the grain keeps reading what was audible.
   */
  fadeOut(direction, length, audibleEnd = Infinity) {
    if (length < 1) return;
    // ponytail: drops the oldest grain at the cap, a small step if it was still fading
    if (this.#outgoingCount === MAX_OUTGOING_GRAINS) this.#remove(this.#oldest(OUTGOING_GRAIN));
    const grain = this.#add(OUTGOING_GRAIN, this.current.position, direction, length);
    grain.audibleEnd = audibleEnd;
    grain.mix = 0;
  }

  /**
   * Starts a spawned grain (Hann fade-in, sustain, Hann fade-out).
   * @param {number} position Starting source position in samples.
   * @param {1 | -1} direction Direction of travel.
   * @param {number} rateRatio Speed multiplier relative to the voice's rate.
   * @param {number} pan Pan offset in [-1, 1], added to the voice's pan.
   * @param {number} length Total duration in output frames.
   * @param {number} fadeLength Fade-in / fade-out length in output frames.
   * @param {number} [audibleStart=-Infinity] Below this the grain is silent.
   * @param {number} [audibleEnd=Infinity] From this on the grain is silent.
   */
  spawn(
    position,
    direction,
    rateRatio,
    pan,
    length,
    fadeLength,
    audibleStart = -Infinity,
    audibleEnd = Infinity,
  ) {
    if (length < 1 || this.#spawnedCount >= MAX_SPAWNED_GRAINS) return false;
    const grain = this.#add(SPAWNED_GRAIN, position, direction, length);
    grain.rateRatio = rateRatio;
    grain.pan = pan;
    grain.audibleStart = audibleStart;
    grain.audibleEnd = audibleEnd;
    grain.fadeLength = Math.min(Math.max(0, fadeLength), length / 2);
    grain.gain = grain.fadeLength > 0 ? 0 : 1;
    return true;
  }

  /** Stops the playhead at the note's last edge; remaining grains finish fading. */
  endCurrent() {
    this.current.active = false;
  }

  /** Advances every grain by one output frame at the voice's `speed`. */
  advance(speed) {
    for (let i = this.#size - 1; i >= 0; i--) {
      const grain = this.#grains[i];
      if (grain.kind === OUTGOING_GRAIN) {
        grain.position += grain.direction * speed;
        grain.progress += speed;
        if (grain.progress >= grain.length) this.#remove(i);
        else grain.mix = grain.progress / grain.length;
      } else {
        grain.position += grain.direction * speed * grain.rateRatio;
        grain.progress += 1;
        if (grain.progress >= grain.length) this.#remove(i);
        else grain.gain = windowGain(grain.progress, grain.length, grain.fadeLength);
      }
    }
  }

  reset() {
    this.#size = 0;
    this.#outgoingCount = 0;
    this.#spawnedCount = 0;
    this.current.active = true;
  }

  #add(kind, position, direction, length) {
    const grain = this.#grains[this.#size++];
    if (kind === OUTGOING_GRAIN) this.#outgoingCount++;
    else this.#spawnedCount++;
    grain.kind = kind;
    grain.position = position;
    grain.start = position;
    grain.direction = direction;
    grain.rateRatio = 1;
    grain.pan = 0;
    grain.audibleStart = -Infinity;
    grain.audibleEnd = Infinity;
    grain.length = length;
    grain.progress = 0;
    return grain;
  }

  #oldest(kind) {
    for (let i = 0; i < this.#size; i++) if (this.#grains[i].kind === kind) return i;
    return -1;
  }

  // Keeps order; the removed object moves past the live grains for reuse.
  #remove(i) {
    const grain = this.#grains[i];
    if (grain.kind === OUTGOING_GRAIN) this.#outgoingCount--;
    else this.#spawnedCount--;
    for (let j = i; j < this.#size - 1; j++) this.#grains[j] = this.#grains[j + 1];
    this.#grains[this.#size - 1] = grain;
    this.#size--;
  }
}
