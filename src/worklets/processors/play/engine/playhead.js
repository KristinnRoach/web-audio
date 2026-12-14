// The playhead tracks position and direction within the active region. At a
// boundary it wraps, turns, continues to the trim end or stops. The voice
// handles the corresponding grain fades.
//
// Loop edits apply live until loop entry. On entry and at every wrap or turn,
// copy the target region into the initial and active regions. Shortening the
// loop can pull the active boundary in immediately. Moves and extensions wait
// until the next wrap or turn.

import { PlaybackRegion } from './playback-region.js';

/** No edge this sample. */
export const EDGE_NONE = 0;
/** The playhead wrapped or turned at a loop boundary. */
export const EDGE_LOOP = 1;
/** Loop turned off while travelling against the approach: turn back toward the trim end. */
export const EDGE_TURN_BACK = 2;
/** The note's last edge: the playhead stops. */
export const EDGE_END = 3;

export function isApproaching(position, approachDirection, targetRegion) {
  return approachDirection > 0 ? position < targetRegion.start : position >= targetRegion.end;
}

export class Playhead {
  /** Bounds at note start, loop entry or the most recent wrap or turn. */
  initialRegion = new PlaybackRegion();
  /** Bounds after any edits that pull the end in. */
  activeRegion = new PlaybackRegion();
  /** The playhead's offset from `initialRegion.start`, in source samples. */
  phase = 0;
  /** Stays true until the loop boundary even if looping is switched off. */
  inLoop = false;
  /**
   * True while travelling against the approach direction (reverse loops, or the
   * return half of a ping-pong). Direction = approach, negated when turned.
   */
  turned = false;
  /** After an edge: whether the playhead turned there. */
  turnedAtEdge = false;
  /** After EDGE_LOOP: whether the loop moved. */
  moved = false;
  /** After an edge: original length of the previous region, used to size the fade. */
  previousRegionLength = 0;

  /** The playhead position in source samples. */
  get position() {
    return this.initialRegion.start + this.phase;
  }

  /** Moves the playhead to `position` within the same region. */
  moveTo(position) {
    this.phase = position - this.initialRegion.start;
  }

  /** Advances the playhead by `step` source samples, signed by direction of travel. */
  advance(step) {
    this.phase += step;
  }

  /** Use the trim range and place the playhead at `position`. */
  startNote(trimStart, trimEnd, position) {
    this.inLoop = false;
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
   * Trim can shorten the active region outside a loop. Inside a loop, only
   * a shorter loop can pull the boundary in before the next wrap or turn.
   */
  pullEndIn(direction, loopEnabled, trimRange, shrinkLength) {
    const activeRegion = this.activeRegion;
    const end = activeRegion.end;
    if (this.inLoop) {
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
   * Enter the loop once the main grain reaches the target region.
   * The playhead keeps its position relative to the source.
   */
  enterLoop(readPosition, approachDirection, targetRegion) {
    if (this.inLoop || isApproaching(readPosition, approachDirection, targetRegion)) {
      return false;
    }
    const position = this.position;
    this.#latch(targetRegion);
    this.moveTo(position);
    return true;
  }

  /**
   * Checks the active region boundary at the playhead position once per frame.
   * `step` is the playhead's speed.
   * @returns {number} One of the EDGE_* values.
   */
  handleBoundary(approachDirection, step, loopEnabled, loopPingPong, targetRegion, trimRange) {
    const activeRegion = this.activeRegion;
    const position = this.position;
    const direction = this.direction(approachDirection);
    const overshoot = direction > 0 ? position - activeRegion.end : activeRegion.start - position;
    const reached = direction > 0 ? overshoot >= 0 : overshoot > 0;
    this.turnedAtEdge = false;
    this.moved = false;
    if (!reached) return EDGE_NONE;
    this.previousRegionLength = this.initialRegion.length;
    // More than a step past the edge means an edit pulled it in behind the playhead:
    // carry no more than a step, so the playhead leaves from the edge.
    const carried = Math.min(overshoot, step);

    if (!this.inLoop) return EDGE_END;

    if (loopEnabled) {
      // A stationary reverse playhead has not left through the start edge.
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

    // Loop turned off: continue to the trim end, or stop now if
    // the playhead is already past it.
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
    this.inLoop = false;
    this.turned = false;
    this.turnedAtEdge = false;
    this.moved = false;
    this.initialRegion.reset();
    this.activeRegion.reset();
    this.phase = 0;
  }

  #latch(targetRegion) {
    this.inLoop = true;
    this.initialRegion.copy(targetRegion);
    this.activeRegion.copy(targetRegion);
  }
}
