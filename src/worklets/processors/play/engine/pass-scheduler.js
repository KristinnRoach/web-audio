// Plays a note as a sequence of passes. The first runs from the note start toward the
// trim end. Once the transport reaches the loop, each pass plays the latched loop window.
// A pass ends at its edge in the direction of travel. There the transport lands on the
// next pass (wrap or turn), plays on to the trim end (loop turned off), or stops (the
// note's last edge). The voice hands the playhead off to a fading grain at every edge
// that moves or stops it; see GrainPool.
//
// The transport is a phase within the latched window: `position` = `latched.start` +
// `phase`, in source samples. The latched window is copied at each edge and never
// changes mid-pass. The pass is the part of it still to play: shrink only, so an edit
// can pull its end in, never push it out. Edits that would push it out, and loop moves,
// are heard from the next pass. The approach is the exception: the loop latches when
// the transport reaches it, so loop edits before then apply live.

import { LoopWindow } from './loop-window.js';

/** No edge this sample. */
export const EDGE_NONE = 0;
/** A loop pass starts; the transport has landed on it. */
export const EDGE_LOOP = 1;
/** Loop turned off while travelling against the approach: turn back toward the trim end. */
export const EDGE_TURN_BACK = 2;
/** The note's last edge: the playhead stops. */
export const EDGE_END = 3;

export function isApproaching(position, approachDirection, window) {
  return approachDirection > 0 ? position < window.start : position >= window.end;
}

export class PassScheduler {
  /**
   * The window the current pass started from; phase is measured from its start. While
   * `isLoopPass`, the latched loop window. Never changes mid-pass.
   */
  latched = new LoopWindow();
  /** The part of `latched` the current pass still plays, in source samples. Shrink only. */
  pass = new LoopWindow();
  /** The transport's offset from `latched.start`, in source samples. */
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
    return this.latched.start + this.phase;
  }

  /** Moves the transport to `position` without changing the pass. */
  moveTo(position) {
    this.phase = position - this.latched.start;
  }

  /** Advances the transport by `step` source samples, signed by direction of travel. */
  advance(step) {
    this.phase += step;
  }

  /** The note's first pass: the trim range, with the transport at `position`. */
  startNote(trimStart, trimEnd, position) {
    this.isLoopPass = false;
    this.turned = false;
    this.latched.reset();
    this.latched.start = trimStart;
    this.latched.length = trimEnd - trimStart;
    this.latched.baseLength = this.latched.length;
    this.pass.copy(this.latched);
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
    const pass = this.pass;
    const end = pass.end;
    if (this.isLoopPass) {
      if (!loopEnabled || shrinkLength >= pass.length) return;
      if (direction < 0) pass.start = end - shrinkLength;
      pass.length = shrinkLength;
    } else if (direction > 0) {
      if (trimRange.endSamples < end) pass.length = Math.max(0, trimRange.endSamples - pass.start);
    } else if (trimRange.startSamples > pass.start) {
      pass.start = Math.min(trimRange.startSamples, end);
      pass.length = end - pass.start;
    }
  }

  /**
   * Latches the loop once `playheadPosition` is no longer approaching the resolved
   * window. The transport keeps its position, now as a phase in the latched window.
   */
  enterLoop(playheadPosition, approachDirection, resolved) {
    if (this.isLoopPass || isApproaching(playheadPosition, approachDirection, resolved)) {
      return false;
    }
    const position = this.position;
    this.#latch(resolved);
    this.moveTo(position);
    return true;
  }

  /**
   * Checks the current pass's edge once per sample, at the transport position.
   * `step` is the transport's speed.
   * @returns {number} One of the EDGE_* values.
   */
  passEdge(approachDirection, step, loopEnabled, loopPingPong, resolved, trimRange) {
    const pass = this.pass;
    const position = this.position;
    const direction = this.direction(approachDirection);
    const overshoot = direction > 0 ? position - pass.end : pass.start - position;
    const reached = direction > 0 ? overshoot >= 0 : overshoot > 0;
    this.turnedAtEdge = false;
    this.moved = false;
    if (!reached) return EDGE_NONE;
    this.endedLength = this.latched.length;
    // More than a step past the edge means an edit pulled it in behind the transport:
    // carry no more than a step, so the transport leaves from the edge.
    const carried = Math.min(overshoot, step);

    if (!this.isLoopPass) return EDGE_END;

    if (loopEnabled) {
      // A stationary reverse transport has not left through the start edge.
      if (direction < 0 && carried <= 0) return EDGE_NONE;
      const turns = loopPingPong || this.turned !== resolved.direction < 0;
      // The same overshoot past the same edge of the resolved window, as a phase in
      // it. An overshoot of a whole loop or more lands on the edge.
      const length = resolved.length;
      const into = carried < length ? carried : 0;
      // Forward leaves through the end: a wrap lands near the start, a turn near the end.
      const landsNearStart = direction > 0 !== turns;
      // A resize pinned to the right edge shifts start while keeping end fixed; not a loop move.
      const latched = this.latched;
      this.moved = resolved.start !== latched.start && Math.abs(resolved.end - latched.end) > 1e-9;
      this.turnedAtEdge = turns;
      if (turns) this.turned = !this.turned;
      this.#latch(resolved);
      this.phase = landsNearStart ? into : length - into;
      return EDGE_LOOP;
    }

    // Loop turned off: the next pass plays on to the trim end, or ends now if
    // the transport is already past it.
    const turnsBack = this.turned;
    let landing = position;
    if (turnsBack) {
      // Mirror the overshoot about the edge it left through.
      const into = carried < pass.length ? carried : 0;
      landing = direction > 0 ? pass.end - into : pass.start + into;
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
    this.latched.reset();
    this.pass.reset();
    this.phase = 0;
  }

  #latch(window) {
    this.isLoopPass = true;
    this.latched.copy(window);
    this.pass.copy(window);
  }
}
