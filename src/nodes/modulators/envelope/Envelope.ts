import {
  rangeOpening,
  scheduleEnvelope,
  schedulePoint,
  scheduleRange,
  scheduleRelease,
  valueOf,
  type AutomatableParam,
  type ScheduleOptions,
} from './envelope-scheduling';
import {
  assertValidEnvelopeShape,
  getDuration,
  type EnvelopeShape,
  type EnvelopeCurve,
} from './envelope-shape';
import { TrackedParam } from './tracked-param';

/** The clock surface used to place envelope automation on a timeline. */
export type EnvelopeClock = { readonly currentTime: number };

/**
 * `fromPoint` opens the first pass mid-shape at that point index instead of point 0,
 * for a loop switched on while the envelope is parked on its sustain point: the shape
 * carries on from where it is into its first full cycle rather than snapping back.
 * Looping runs only; every other shape is scheduled in one pass from point 0.
 */
export type EnvelopeTriggerOptions = ScheduleOptions & {
  fromPoint?: number;
  /**
   * Resume the reported loop phase with a 10 ms handover lead; ignored outside loop mode.
   * A handover whose value would step ramps over 5 ms to the new phase instead.
   */
  catchUp?: boolean;
  /** Overrides ramp curves for this run, preserving step segments. */
  curve?: EnvelopeCurve;
  /** Plays this shape for this run only; the stored `shape` is left as it is. */
  shape?: EnvelopeShape;
};

const LOOKAHEAD_SECONDS = 1;
const REFILL_INTERVAL_MS = 50;
// Leave the render thread time to receive a catch-up handover before it plays it.
const CATCH_UP_LEAD_SECONDS = 0.01;
// Ramp length for a catch-up handover whose incoming value would otherwise step.
// ponytail: tuned by ear, not derived; half the loop caps it on very short loops.
const BRIDGE_SECONDS = 0.005;
// Mismatch, as a fraction of depth, below which the handover is set directly.
const BRIDGE_TOLERANCE = 1e-3;
const activeLoops = new Set<() => void>();
let refillTimer: ReturnType<typeof setInterval> | undefined;

function assertFiniteTime(time: number) {
  if (!Number.isFinite(time)) throw new RangeError('Envelope time must be finite');
}

function addLoop(fill: () => void) {
  activeLoops.add(fill);
  fill();
  refillTimer ??= setInterval(() => activeLoops.forEach((refill) => refill()), REFILL_INTERVAL_MS);

  return () => {
    activeLoops.delete(fill);
    if (activeLoops.size === 0 && refillTimer) {
      clearInterval(refillTimer);
      refillTimer = undefined;
    }
  };
}

/** Validates and deep-copies a shape, so nobody else's edits reach it. */
function snapshot(shape: EnvelopeShape): EnvelopeShape {
  assertValidEnvelopeShape(shape);
  return {
    ...shape,
    mode: { ...shape.mode },
    points: shape.points.map((point) => ({ ...point })),
  };
}

/**
 * Timestamp-anchored envelope player bound to one param.
 *
 * The envelope owns the param's automation from `trigger` until `stop`: a trigger cancels
 * everything scheduled from its start time on, and automation written by anyone else in
 * that window can be overwritten. To keep a param adjustable while an envelope moves it,
 * bind the envelope to a separate input the param sums or scales by, such as a filter's
 * `detune`, and leave the param itself to its other writer. Otherwise `stop` it first.
 */
export class Envelope {
  #shape: EnvelopeShape;
  /** The latest run's own copy; `setSustainValue` edits it in place. */
  #envShape: EnvelopeShape | undefined;
  #removeLoop: (() => void) | undefined;
  #state: 'idle' | 'triggered' | 'released' = 'idle';
  #base = 0;
  #depth = 1;
  #timeScale = 1;
  #triggerTime = 0;
  #startTime = 0;
  /** Every write goes through this, so holds read back what was actually scheduled. */
  readonly param: TrackedParam;

  constructor(
    readonly clock: EnvelopeClock,
    param: AutomatableParam,
    shape: EnvelopeShape,
  ) {
    this.param = new TrackedParam(param, clock);
    this.#shape = snapshot(shape);
  }

  /**
   * The shape a trigger plays unless it passes its own. Setting it takes effect on the
   * next trigger; a run already on the timeline keeps the copy it started with.
   */
  get shape(): EnvelopeShape {
    return this.#shape;
  }

  set shape(shape: EnvelopeShape) {
    this.#shape = snapshot(shape);
  }

  #stopLoop() {
    this.#removeLoop?.();
    this.#removeLoop = undefined;
  }

  /**
   * How far into the shape the run has got at `time`, in seconds of envelope time. See
   * `position` for why the unit is seconds and not wall seconds.
   *
   * A loop is back at its start every cycle, and a sustained envelope stops advancing
   * once it reaches the sustain point. A one-shot keeps running through its release
   * marker to the end.
   */
  #positionAt(time: number) {
    if (!this.#envShape) return 0;
    const { points, mode, sustainPoint } = this.#envShape;
    if (points.length === 0) return 0;

    let elapsed = Math.max(0, (time - this.#triggerTime) * this.#timeScale);

    if (mode.type === 'loop') {
      // A zero-extent cycle has nowhere to advance to, and `trigger` already declines to
      // loop it. Both read the same duration helper, so they cannot disagree.
      const cycle = getDuration(points);
      elapsed = cycle > 0 ? elapsed % cycle : 0;
    } else if (mode.type === 'sustain') {
      elapsed = Math.min(elapsed, points[sustainPoint].time - points[0].time);
    }

    return elapsed;
  }

  /** Starts no earlier than now; `catchUp` keeps a delayed loop's original phase. */
  trigger(time = this.clock.currentTime, options: EnvelopeTriggerOptions = {}) {
    // Validated before anything changes, so a rejected trigger leaves the live run alone.
    let runEnvelope = snapshot(options.shape ?? this.#shape);
    const timeScale = options.timeScale ?? 1;
    const { curve } = options;
    if (curve) {
      runEnvelope = {
        ...runEnvelope,
        points: runEnvelope.points.map((point) => ({
          ...point,
          curve: point.curve === 'step' ? 'step' : curve,
        })),
      };
    }
    const depth = options.depth ?? 1;
    if (!Number.isFinite(depth)) throw new TypeError('Modulation depth must be finite');
    const base = options.base ?? 0;
    if (!Number.isFinite(base)) throw new TypeError('Envelope base must be finite');
    const fullDuration = getDuration(runEnvelope.points, { timeScale });
    assertFiniteTime(time);
    if (runEnvelope.mode.type === 'loop' && !Number.isInteger(options.fromPoint ?? 0)) {
      throw new RangeError('Envelope pickup point must be an integer');
    }
    const requestedTime = time;
    time = Math.max(
      this.clock.currentTime +
        (options.catchUp && runEnvelope.mode.type === 'loop' ? CATCH_UP_LEAD_SECONDS : 0),
      time,
    );
    const wasRunning = this.#state !== 'idle';
    this.#envShape = runEnvelope;
    this.#stopLoop();
    this.#state = 'triggered';
    this.#base = base;
    this.#depth = depth;
    this.#timeScale = timeScale;
    this.#triggerTime = time;
    this.#startTime = time;

    // Local aliases for the run's fixed inputs: read once here, and the refill closure
    // below reads the same values rather than whatever a later trigger has set.
    const { param } = this;

    // Keep the old ramp moving up to the handover before replacing future events.
    const held = wasRunning ? param.holdAt(time) : undefined;
    if (!wasRunning) param.cancelScheduledValues(time);

    const { points } = runEnvelope;
    // A loop repeats the whole envelope. Every other mode schedules one pass;
    // sustain mode stops that pass at the sustain point.
    const loopDuration = runEnvelope.mode.type === 'loop' ? fullDuration : 0;

    if (loopDuration <= 0) {
      scheduleEnvelope(param, runEnvelope, time, { base, depth, timeScale });
      return;
    }

    // Opening mid-shape moves the anchor back to where point 0 would have been, so
    // every cycle boundary below still lands on the same grid and `position` keeps
    // reading the right phase. The anchor is in the past; nothing is scheduled there.
    const from = Math.min(Math.max(options.fromPoint ?? 0, 0), points.length - 1);
    const catchUp = options.catchUp && time > requestedTime;
    this.#triggerTime =
      (catchUp ? requestedTime : time) - getDuration(points, { toIndex: from, timeScale });
    const phaseAt = (at: number) =>
      catchUp
        ? points[0].time + ((at - this.#triggerTime) % loopDuration) * timeScale
        : points[from].time;
    let start = time;
    let fromTime = phaseAt(time);

    // A live loop edit can move the reported phase or change the cycle length, so the
    // incoming value at the handover may not match the held one. Bridge that gap with
    // a short ramp to where the new phase will be at the bridge's end, not its start.
    if (catchUp && held !== undefined) {
      const { value } = rangeOpening(points, 0, points.length - 1, fromTime, base, depth);
      if (Math.abs(value - held) > BRIDGE_TOLERANCE * (Math.abs(depth) || 1)) {
        start = time + Math.min(BRIDGE_SECONDS, loopDuration / 2);
        fromTime = phaseAt(start);
      }
    }
    const elapsed = start - this.#triggerTime;

    // Cycle n opens at time + n * duration, the first pass included, so there is no
    // pre-loop stage and point 0 lands on the trigger time every pass. Absolute
    // times, not an accumulated sum, so cycles cannot drift apart.
    //
    // Cycle 0 is scheduled here rather than left to the refill below, so a trigger
    // further ahead than the lookahead still has its opening pass queued the moment
    // it is triggered, whatever the refill timer does in between.
    let cycleEnd = scheduleRange(
      param,
      runEnvelope,
      catchUp ? 0 : from,
      points.length - 1,
      start,
      base,
      depth,
      timeScale,
      fromTime,
      start > time,
    );

    // Continue on the original grid, skipping any cycles elapsed before this report.
    const anchor = this.#triggerTime;
    let cycle = catchUp ? Math.floor(elapsed / loopDuration) + 1 : 1;
    this.#removeLoop = addLoop(() => {
      const now = this.clock.currentTime;
      const horizon = now + LOOKAHEAD_SECONDS;

      while (anchor + (cycle + 1) * loopDuration <= now) cycle++;
      while (anchor + cycle * loopDuration < horizon) {
        // A cycle opens on the same instant the previous one closes, but the two
        // expressions for it can differ by an ULP. When the closing ramp rounds later
        // than the opening setValueAtTime it overwrites the reset and that pass loses
        // its attack, so never open a cycle before the previous one has ended.
        const start = Math.max(anchor + cycle * loopDuration, cycleEnd);
        cycleEnd = scheduleRange(
          param,
          runEnvelope,
          0,
          points.length - 1,
          start,
          base,
          depth,
          timeScale,
        );
        cycle++;
      }
    });
  }

  /** Plays the release stage from `time`, clamped to now like `trigger`. */
  release(time = this.clock.currentTime) {
    if (this.#state !== 'triggered' || !this.#envShape) return;
    assertFiniteTime(time);
    time = Math.max(this.clock.currentTime, time);
    this.#state = 'released';
    this.#stopLoop();

    // Hand off from the value the param will actually have at `time`, then play the tail.
    const holdValue = this.param.holdAt(time);
    scheduleRelease(this.param, this.#envShape, time, holdValue, {
      base: this.#base,
      depth: this.#depth,
      timeScale: this.#timeScale,
    });
  }

  /** Full duration of the latest run at its time scale; before any run, `shape` at 1. */
  duration() {
    const { points } = this.#envShape ?? this.#shape;
    return getDuration(points, { timeScale: this.#timeScale });
  }

  /** Release-stage duration, read the same way as `duration`. */
  releaseDuration() {
    const { points, releasePoint } = this.#envShape ?? this.#shape;
    return getDuration(points, { fromIndex: releasePoint, timeScale: this.#timeScale });
  }

  /**
   * How far into the shape the live run has got at `time`, or `null` when no run is live.
   *
   * **Seconds**, on the same scale `points[i].time` is written in, measured as an offset
   * from `points[0].time`. So `0` is point 0 and `points[2].time` is point 2.
   *
   * Seconds is required, not a convention this module is free to pick: point times reach
   * the parameter as `startTime + (points[i].time - points[from].time) / timeScale`, and
   * that lands in `linearRampToValueAtTime`, which reads `AudioContext` seconds. With
   * `timeScale` dimensionless, point times are seconds and so is this.
   *
   * It is *not* `clock.currentTime - startTime`. Wall seconds are scaled first:
   *
   * ```
   * position = (time - anchorTime) * timeScale
   * ```
   *
   * A `timeScale` of 2 plays the envelope twice as fast, so half a second of wall clock
   * reaches position 1. Reverse it with `anchorTime + position / timeScale` to get back
   * to a context timestamp.
   *
   * The shape then bounds the result, because neither of these runs past its own end:
   * a loop wraps the position into `[0, cycle)`, and a sustained run clamps it at the
   * sustain point's offset and stays there for as long as the note is held.
   *
   * `anchorTime` is where point 0 *would have* been, not necessarily where the run was
   * triggered. A run opened mid-shape with `fromPoint` anchors itself in the past, so its
   * position reads off the same grid as a run that opened at point 0.
   *
   * Null once released or stopped. The release tail runs on its own clock from the
   * note-off instant, so there is no single offset into the shape left to report.
   *
   * Throws `RangeError` on a non-finite `time`, matching how the duration helpers reject
   * one. Null already means "no live run", and overloading it with "you passed garbage"
   * would leave a caller branching on null with no way to tell the two apart.
   */
  position(time = this.clock.currentTime) {
    // Argument first, so a bad timestamp is a bug whether or not a run is live.
    if (!Number.isFinite(time)) {
      throw new RangeError('Envelope position time must be a finite number');
    }
    return this.#state === 'triggered' ? this.#positionAt(time) : null;
  }

  /** Index of the last point reached by a live, non-looping run. */
  currentPoint(time = this.clock.currentTime) {
    if (
      this.#state !== 'triggered' ||
      !this.#envShape ||
      this.#envShape.mode.type === 'loop' ||
      this.#envShape.points.length === 0
    ) {
      return null;
    }

    const position = this.#positionAt(time);
    const { points, mode, sustainPoint } = this.#envShape;
    const last = mode.type === 'sustain' ? sustainPoint : points.length - 1;
    let index = 0;
    while (index < last && points[index + 1].time - points[0].time <= position) index++;
    return index;
  }

  /** Absolute time of the next cycle boundary for a live loop. */
  nextCycleTime(time = this.clock.currentTime) {
    if (this.#state !== 'triggered' || !this.#envShape || this.#envShape.mode.type !== 'loop')
      return null;
    const cycle = this.duration();
    if (cycle <= 0) return null;

    // A pickup backdates the phase anchor, but no automation starts before startTime.
    if (time < this.#startTime) return this.#startTime;
    const elapsed = time - this.#triggerTime;
    return this.#triggerTime + (Math.floor(elapsed / cycle) + 1) * cycle;
  }

  /**
   * Moves the held sustain level of the live run toward `value`, around `time`.
   *
   * Best-effort and provisional. Only a sustained run that is live is guaranteed to
   * respond; when the change lands, how it ramps and whether an edit before the sustain
   * point is honoured may all change. The stored `shape` is never touched.
   */
  setSustainValue(value: number, time = this.clock.currentTime, rampTime = 0.02) {
    // Current behaviour, not contract:
    //
    // The one envelope input that is still editable once the run is on the timeline: a
    // sustained run schedules points 0..sustain and stops, so the hold is not an event
    // but the absence of events, and nothing after it has to be rescheduled.
    //
    // The point is mutated in place so `scheduleRelease` and later edits read the new
    // sustain level. The player owns that clone, so nobody else sees the write.
    //
    // A run that has not reached its sustain point yet is left alone. Up to that instant
    // the points between here and sustain are still queued, and cancelling to write the new
    // value takes the attack peak with them - the parameter heads straight for the sustain
    // value from wherever it had got to. Rescheduling the remainder from the current
    // position was tried and still stepped audibly. So an earlier call is ignored, not
    // queued: the edit reaches the note only through the caller's stored shape, on the
    // next trigger.
    //
    // The hold is what makes a fast drag safe: a second ramp ending before the first one
    // would otherwise re-target the old value on the way past. It reads the scheduled
    // timeline, so an edit or release mid-ramp starts from where the ramp has got to.
    if (!this.#envShape) return;
    const { points, mode, sustainPoint } = this.#envShape;
    if (this.#state !== 'triggered' || mode.type !== 'sustain') return;
    assertFiniteTime(time);
    if (!Number.isFinite(value)) throw new RangeError('Envelope sustain value must be finite');
    if (!Number.isFinite(rampTime) || rampTime < 0) {
      throw new RangeError('Envelope sustain ramp time must be finite and nonnegative');
    }
    time = Math.max(this.clock.currentTime, time);
    if (points[sustainPoint].value === value) return;

    const sustainTime =
      this.#triggerTime +
      getDuration(points, { toIndex: sustainPoint, timeScale: this.#timeScale });

    if (time < sustainTime) return;

    (points[sustainPoint] as { value: number }).value = value;

    this.param.holdAt(time);
    schedulePoint(
      this.param,
      valueOf(points, sustainPoint, 0, sustainPoint, this.#base, this.#depth),
      time + rampTime,
      'linear',
    );
  }

  /** Ends the run at `time`, clamped to now, and holds the param there. The player stays reusable. */
  stop(time = this.clock.currentTime) {
    if (this.#state === 'idle') return;
    assertFiniteTime(time);
    this.#state = 'idle';
    this.#stopLoop();
    this.param.holdAt(Math.max(this.clock.currentTime, time));
  }
}
