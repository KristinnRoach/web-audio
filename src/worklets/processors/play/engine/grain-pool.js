// Grains are reads of the source. The voice moves the main grain. Every other grain
// is one record in one ordered list (oldest first), of one of two kinds:
//
// - An outgoing grain is how the main grain hands off at an edge (wrap, turn, trim end): it
//   reads on from where the main grain was, in the direction it was going, and fades out,
//   while the main grain relocates, or stops at the note's last edge. Outgoing grains nest:
//   a newer one fades from what was audible when it started, older ones included, so
//   overlapping edges stay continuous (unity gain). Fade length and progress are in source
//   samples, so a fade covers the same stretch of audio at any playback rate.
// - A spawned grain is a finite windowed read (Hann fade-in, sustain, Hann fade-out) with
//   its own rate ratio and stereo pan, summed on top of the main grain. Its window runs in
//   output frames. A looping spawned grain (grain loop on) reads as a phase in its own
//   copy of the loop region latched when it spawned, and wraps or turns inside it per
//   the loop mode, with a short fade at each edge through its own tail read.

import { edgeOvershoot, phaseAfterEdge } from '@/worklets/shared/dsp/region-edge.js';

export const MAX_OUTGOING_GRAINS = 4; // reasonable: 2-16
export const MAX_SPAWNED_GRAINS = 8;

/** Grain kind: hands off at an edge; nested crossfade over source samples. */
export const OUTGOING_GRAIN = 0;
/** Grain kind: layered on top; Hann window over output frames. */
export const SPAWNED_GRAIN = 1;

// Symmetric Hann-tapered window: raised-cosine fade-in and fade-out, flat top in between.
export function windowGain(age, length, fadeLength) {
  if (fadeLength <= 0) return 1;
  if (age < fadeLength) return 0.5 - 0.5 * Math.cos((Math.PI * age) / fadeLength);
  const remaining = length - age;
  if (remaining < fadeLength) return 0.5 - 0.5 * Math.cos((Math.PI * remaining) / fadeLength);
  return 1;
}

export class GrainPool {
  /**
   * The main grain follows the playhead. At the final boundary it becomes inactive
   * but still moves silently so the rest of the voice can keep its timing.
   */
  mainGrain = { position: 0, active: true };
  // Oldest first. Preallocated and reused: this runs on the audio thread.
  #grains = Array.from({ length: MAX_OUTGOING_GRAINS + MAX_SPAWNED_GRAINS }, () => ({
    kind: OUTGOING_GRAIN,
    position: 0,
    /** Where the grain started reading. */
    start: 0,
    direction: 1,
    rateMultiplier: 1,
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
    /** Looping spawned grains: reads as `loopStart + phase` inside its loop region. */
    loops: false,
    loopStart: 0,
    loopLength: 0,
    /** The direction it wraps in; travelling against it turns at the next edge. */
    loopDirection: 1,
    loopPingPong: false,
    phase: 0,
    /** Edge fade length in source samples; 0 for bare wraps. */
    edgeFadeLength: 0,
    /** The tail read fading out after an edge; `tailLength` 0 when there is none. */
    tailPosition: 0,
    tailDirection: 1,
    tailLength: 0,
    tailProgress: 0,
    /** The grain's own weight while its tail fades (0 at the edge, rising to 1). */
    tailMix: 1,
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

  /** Nothing left to hear: the main grain has stopped and every grain has finished. */
  get isSilent() {
    return !this.mainGrain.active && this.#size === 0;
  }

  /** Grain `i`, oldest first. */
  grain(i) {
    return this.#grains[i];
  }

  /**
   * Starts an outgoing grain where the main grain is now. The caller then relocates
   * the main grain, or stops it with `endMainGrain()`.
   * @param {1 | -1} direction The playhead's direction before the edge (differs
   *   from its next direction only for a turn).
   * @param {number} length Fade length in source samples.
   * @param {number} audibleEnd Where that position's loop runs into silence, or Infinity.
   *   Trim can move during the fade; the grain keeps reading what was audible.
   */
  fadeOut(direction, length, audibleEnd = Infinity) {
    if (length < 1) return;
    // ponytail: drops the oldest grain at the cap, a small jump if it was still fading
    if (this.#outgoingCount === MAX_OUTGOING_GRAINS) this.#remove(this.#oldest(OUTGOING_GRAIN));
    const grain = this.#add(OUTGOING_GRAIN, this.mainGrain.position, direction, length);
    grain.audibleEnd = audibleEnd;
    grain.mix = 0;
  }

  /**
   * Starts a spawned grain (Hann fade-in, sustain, Hann fade-out).
   * @param {number} position Starting source position in samples.
   * @param {1 | -1} direction Direction of travel.
   * @param {number} rateMultiplier Multiplier applied to the voice's read rate.
   * @param {number} pan Pan offset in [-1, 1], added to the voice's pan.
   * @param {number} length Total duration in output frames.
   * @param {number} fadeLength Fade-in / fade-out length in output frames.
   * @param {number} [audibleStart=-Infinity] Below this the grain is silent.
   * @param {number} [audibleEnd=Infinity] From this on the grain is silent.
   * @param {{ start: number, length: number, direction: 1 | -1, pingPong: boolean,
   *   edgeFadeLength: number } | null} [loop=null] The loop region to wrap or turn in, read
   *   once: `direction` is the one it wraps in, `edgeFadeLength` in source samples.
   */
  spawn(
    position,
    direction,
    rateMultiplier,
    pan,
    length,
    fadeLength,
    audibleStart = -Infinity,
    audibleEnd = Infinity,
    loop = null,
  ) {
    if (length < 1 || this.#spawnedCount >= MAX_SPAWNED_GRAINS) return false;
    const grain = this.#add(SPAWNED_GRAIN, position, direction, length);
    grain.rateMultiplier = rateMultiplier;
    grain.pan = pan;
    grain.audibleStart = audibleStart;
    grain.audibleEnd = audibleEnd;
    grain.fadeLength = Math.min(Math.max(0, fadeLength), length / 2);
    grain.gain = grain.fadeLength > 0 ? 0 : 1;
    grain.loops = loop !== null && loop.length > 0;
    if (grain.loops) {
      grain.loopStart = loop.start;
      grain.loopLength = loop.length;
      grain.loopDirection = loop.direction;
      grain.loopPingPong = loop.pingPong;
      grain.edgeFadeLength = loop.edgeFadeLength;
      grain.phase = position - loop.start;
    }
    return true;
  }

  /** Stops the main grain at the note's last edge; remaining grains finish fading. */
  endMainGrain() {
    this.mainGrain.active = false;
  }

  /** Outgoing fades count source samples. Spawned windows count output frames. */
  advance(readRate) {
    for (let i = this.#size - 1; i >= 0; i--) {
      const grain = this.#grains[i];
      if (grain.kind === OUTGOING_GRAIN) {
        grain.position += grain.direction * readRate;
        grain.progress += readRate;
        if (grain.progress >= grain.length) this.#remove(i);
        else grain.mix = grain.progress / grain.length;
      } else {
        const grainReadRate = readRate * grain.rateMultiplier;
        if (grain.loops) this.#advanceLooping(grain, grainReadRate);
        else grain.position += grain.direction * grainReadRate;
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
    this.mainGrain.active = true;
  }

  // Advance one frame using the playhead's edge rule.
  #advanceLooping(grain, readRate) {
    if (grain.tailLength > 0) {
      grain.tailPosition += grain.tailDirection * readRate;
      grain.tailProgress += readRate;
      if (grain.tailProgress >= grain.tailLength) {
        grain.tailLength = 0;
        grain.tailMix = 1;
      } else {
        grain.tailMix = 0.5 - 0.5 * Math.cos((Math.PI * grain.tailProgress) / grain.tailLength);
      }
    }
    const direction = grain.direction;
    const length = grain.loopLength;
    grain.phase += direction * readRate;
    const overshoot = edgeOvershoot(grain.phase, direction, 0, length);
    if (overshoot !== null) {
      // The tail reads on past the edge in the old direction while the grain relocates.
      if (grain.edgeFadeLength >= 1) {
        grain.tailPosition = grain.loopStart + grain.phase;
        grain.tailDirection = direction;
        grain.tailLength = grain.edgeFadeLength;
        grain.tailProgress = 0;
        grain.tailMix = 0;
      }
      const turns = grain.loopPingPong || direction !== grain.loopDirection;
      if (turns) grain.direction = -direction;
      grain.phase = phaseAfterEdge(overshoot, direction, turns, length);
    }
    grain.position = grain.loopStart + grain.phase;
  }

  #add(kind, position, direction, length) {
    const grain = this.#grains[this.#size++];
    if (kind === OUTGOING_GRAIN) this.#outgoingCount++;
    else this.#spawnedCount++;
    grain.kind = kind;
    grain.position = position;
    grain.start = position;
    grain.direction = direction;
    grain.rateMultiplier = 1;
    grain.pan = 0;
    grain.audibleStart = -Infinity;
    grain.audibleEnd = Infinity;
    grain.length = length;
    grain.progress = 0;
    grain.loops = false;
    grain.tailLength = 0;
    grain.tailMix = 1;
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
