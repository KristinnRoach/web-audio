// Plays a note as a sequence of passes. The first runs from the note start toward the
// trim end. Once the transport reaches the loop, each pass plays the active region.
// A pass ends at its edge in the direction of travel. There the transport lands on the
// next pass (wrap or turn), plays on to the trim end (loop turned off), or stops (the
// note's last edge). The voice hands the playhead off to a fading grain at every edge
// that moves or stops it; see GrainPool.
//
// Position is initialRegion.start + phase, in source samples. On loop entry and
// at each wrap or turn, copy the target region into both regions. A shorter loop
// can pull the active edge in immediately. Moves and extensions wait for the
// next pass. Before loop entry, edits apply live.

import { PlaybackRegion } from './playback-region.js';

/** No edge this sample. */
export const EDGE_NONE = 0;
/** A loop pass starts; the transport has landed on it. */
export const EDGE_LOOP = 1;
/** Loop turned off while travelling against the approach: turn back toward the trim end. */
export const EDGE_TURN_BACK = 2;
/** The note's last edge: the playhead stops. */
export const EDGE_END = 3;

export function isApproaching(position, approachDirection, targetRegion) {
  return approachDirection > 0 ? position < targetRegion.start : position >= targetRegion.end;
}

export class PassScheduler {
  /** Bounds at the start of this pass. Phase is relative to their start. */
  initialRegion = new PlaybackRegion();
  /** Bounds for this pass after any edits that pull its end in. */
  activeRegion = new PlaybackRegion();
  /** The transport's offset from `initialRegion.start`, in source samples. */
  phase = 0;
  isLoopPass = false;
  /**
   * True while travelling against the approach direction (reverse loops, or the
   * return half of a ping-pong). Direction = approach, negated when turned.
   */
  turned = false;
  /** After an edge: whether the transport turned there. */
  turnedAtEdge = false;
  /** After EDGE_LOOP: whether the new pass starts somewhere else (a loop move). */
  moved = false;
  /** After an edge: the ended pass's length when it started, before any shrink. Sizes the fade. */
  endedLength = 0;

  /** The transport position in source samples. */
  get position() {
    return this.initialRegion.start + this.phase;
  }

  /** Moves the transport to `position` without changing the pass. */
  moveTo(position) {
    this.phase = position - this.initialRegion.start;
  }

  /** Advances the transport by `step` source samples, signed by direction of travel. */
  advance(step) {
    this.phase += step;
  }

  /** The note's first pass: the trim range, with the transport at `position`. */
  startNote(trimStart, trimEnd, position) {
    this.isLoopPass = false;
    this.turned = false;
    this.initialRegion.reset();
    this.initialRegion.start = trimStart;
    this.initialRegion.length = trimEnd - trimStart;
    this.initialRegion.baseLength = this.initialRegion.length;
    this.activeRegion.copy(this.initialRegion);
    this.moveTo(position);
  }

  direction(approachDirection) {
    return this.turned ? -approachDirection : approachDirection;
  }

  /**
   * Pulls the current pass's end in, never out. A first pass ends at the trim edge.
   * A loop pass keeps where it started and takes on a shorter `shrinkLength`, so a
   * shorter loop is heard now while a move waits for the next pass.
   */
  pullEndIn(direction, loopEnabled, trimRange, shrinkLength) {
    const activeRegion = this.activeRegion;
    const end = activeRegion.end;
    if (this.isLoopPass) {
      if (!loopEnabled || shrinkLength >= activeRegion.length) return;
      if (direction < 0) activeRegion.start = end - shrinkLength;
      activeRegion.length = shrinkLength;
    } else if (direction > 0) {
      if (trimRange.endSamples < end)
        activeRegion.length = Math.max(0, trimRange.endSamples - activeRegion.start);
    } else if (trimRange.startSamples > activeRegion.start) {
      activeRegion.start = Math.min(trimRange.startSamples, end);
      activeRegion.length = end - activeRegion.start;
    }
  }

  /**
   * Starts the first loop pass when the playhead reaches the target region.
   * The transport keeps its position relative to the source.
   */
  enterLoop(playheadPosition, approachDirection, targetRegion) {
    if (this.isLoopPass || isApproaching(playheadPosition, approachDirection, targetRegion)) {
      return false;
    }
    const position = this.position;
    this.#latch(targetRegion);
    this.moveTo(position);
    return true;
  }

  /**
   * Checks the current pass's edge once per sample, at the transport position.
   * `step` is the transport's speed.
   * @returns {number} One of the EDGE_* values.
   */
  passEdge(approachDirection, step, loopEnabled, loopPingPong, targetRegion, trimRange) {
    const activeRegion = this.activeRegion;
    const position = this.position;
    const direction = this.direction(approachDirection);
    const overshoot = direction > 0 ? position - activeRegion.end : activeRegion.start - position;
    const reached = direction > 0 ? overshoot >= 0 : overshoot > 0;
    this.turnedAtEdge = false;
    this.moved = false;
    if (!reached) return EDGE_NONE;
    this.endedLength = this.initialRegion.length;
    // More than a step past the edge means an edit pulled it in behind the transport:
    // carry no more than a step, so the transport leaves from the edge.
    const carried = Math.min(overshoot, step);

    if (!this.isLoopPass) return EDGE_END;

    if (loopEnabled) {
      // A stationary reverse transport has not left through the start edge.
      if (direction < 0 && carried <= 0) return EDGE_NONE;
      const turns = loopPingPong || this.turned !== targetRegion.direction < 0;
      // The same overshoot past the same edge of the target region, as a phase in
      // it. An overshoot of a whole loop or more lands on the edge.
      const length = targetRegion.length;
      const into = carried < length ? carried : 0;
      // Forward leaves through the end: a wrap lands near the start, a turn near the end.
      const landsNearStart = direction > 0 !== turns;
      // A resize pinned to the right edge shifts start while keeping end fixed; not a loop move.
      const initialRegion = this.initialRegion;
      this.moved =
        targetRegion.start !== initialRegion.start &&
        Math.abs(targetRegion.end - initialRegion.end) > 1e-9;
      this.turnedAtEdge = turns;
      if (turns) this.turned = !this.turned;
      this.#latch(targetRegion);
      this.phase = landsNearStart ? into : length - into;
      return EDGE_LOOP;
    }

    // Loop turned off: the next pass plays on to the trim end, or ends now if
    // the transport is already past it.
    const turnsBack = this.turned;
    let landing = position;
    if (turnsBack) {
      // Mirror the overshoot about the edge it left through.
      const into = carried < activeRegion.length ? carried : 0;
      landing = direction > 0 ? activeRegion.end - into : activeRegion.start + into;
      this.turnedAtEdge = true;
    }
    const pastTrim =
      direction > 0 ? position >= trimRange.endSamples : position < trimRange.startSamples;
    this.startNote(trimRange.startSamples, trimRange.endSamples, landing);
    if (turnsBack) return EDGE_TURN_BACK;
    return pastTrim ? EDGE_END : EDGE_NONE;
  }

  reset() {
    this.isLoopPass = false;
    this.turned = false;
    this.turnedAtEdge = false;
    this.moved = false;
    this.initialRegion.reset();
    this.activeRegion.reset();
    this.phase = 0;
  }

  #latch(targetRegion) {
    this.isLoopPass = true;
    this.initialRegion.copy(targetRegion);
    this.activeRegion.copy(targetRegion);
  }
}
