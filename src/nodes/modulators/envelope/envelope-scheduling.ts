import { getDuration, type EnvelopePoint, type EnvelopeShape } from './envelope-shape';

/** AudioParam automation has no tension curve, so main-thread envelopes name a ramp instead. */
export type EnvelopeCurve = 'step' | 'linear' | 'exponential';
export type CurvePoint = Omit<EnvelopePoint, 'tension'> & { readonly curve?: EnvelopeCurve };
export type CurveShape = Omit<EnvelopeShape, 'points'> & { readonly points: readonly CurvePoint[] };

/** The automation surface an envelope needs; native `AudioParam` is one implementation. */
export type AutomatableParam = {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  cancelScheduledValues(cancelTime: number): unknown;
  cancelAndHoldAtTime?(cancelTime: number): unknown;
};

/**
 * How the envelope reaches the parameter: `param = base + depth * value`.
 *
 * `base` is where the parameter rests when the envelope reads zero, `depth` the distance
 * it moves per unit of shape. Point values are the shape; these two place that shape on whatever range
 * the parameter has, so one envelope drives a gain, a cutoff or a playback rate. A
 * negative `depth` inverts the shape, which is how a filter envelope sweeps downwards.
 *
 * The defaults pass point values through untouched.
 *
 * `timeScale` divides every point time, so values above 1 play the envelope faster.
 * Following a sample's playback rate is this same knob at the call site, not a second
 * mechanism: pass `rate * scale` and the envelope stretches with the sample.
 */
export type ScheduleOptions = {
  base?: number;
  depth?: number;
  timeScale?: number;
};

export function schedulePoint(
  param: AutomatableParam,
  value: number,
  time: number,
  curve: EnvelopeCurve,
) {
  if (curve === 'step') param.setValueAtTime(value, time);
  else if (curve === 'exponential') param.exponentialRampToValueAtTime(value, time);
  else param.linearRampToValueAtTime(value, time);
}

/**
 * The curve a segment can actually ramp with. Web Audio holds an exponential ramp between
 * values of opposite sign at its start value and then jumps, so a segment crossing zero,
 * which a bipolar shape or a negative `depth` can produce, ramps linearly instead.
 */
export function rampCurve(curve: EnvelopeCurve, from: number, to: number): EnvelopeCurve {
  return curve === 'exponential' && haveOppositeSigns(from, to) ? 'linear' : curve;
}

function haveOppositeSigns(a: number, b: number) {
  return a * b < 0;
}

/**
 * An exponential ramp cannot touch zero: a zero target throws, and a zero start silently
 * holds for the whole segment and then jumps, which is a click with no error attached.
 * Both ends of an exponential segment are floored to keep it off zero.
 */
const MIN_EXPONENTIAL_VALUE = 1e-4;

/**
 * The parameter value for a point, held off zero when an exponential segment touches it.
 *
 * The floor is a fraction of `depth`, the span the envelope moves through, so it stays
 * inaudible whatever the parameter is: -80 dB on a unit gain, under a hertz on a cutoff
 * sweep. A parameter resting on a non-zero `base` never reaches zero in the first place
 * and comes through untouched. Only the magnitude is floored, so an inverted envelope
 * keeps its sign rather than jumping across zero, which would degenerate the ramp anyway.
 *
 * `first` and `last` bound the range being scheduled, since only the curves inside it run.
 */
function floorOffZero(value: number, depth: number) {
  // `|| 1` covers a depth of zero, where there is no span to take a fraction of.
  const floor = MIN_EXPONENTIAL_VALUE * (Math.abs(depth) || 1);
  const negative = value < 0 || (value === 0 && depth < 0);

  return (negative ? -1 : 1) * Math.max(Math.abs(value), floor);
}

export function valueOf(
  points: readonly CurvePoint[],
  index: number,
  first: number,
  last: number,
  base: number,
  depth: number,
) {
  const value = base + depth * points[index].value;
  const exponential =
    (index > first && points[index - 1].curve === 'exponential') ||
    (index < last && points[index].curve === 'exponential');

  return exponential ? floorOffZero(value, depth) : value;
}

/** The point a range scheduled from `fromTime` opens on, and the param value there. */
export function rangeOpening(
  points: readonly CurvePoint[],
  from: number,
  to: number,
  fromTime: number,
  base: number,
  depth: number,
) {
  const first = from;
  while (from < to && points[from + 1].time <= fromTime) from++;
  let value = valueOf(points, from, first, to, base, depth);
  if (from < to && fromTime > points[from].time) {
    const next = valueOf(points, from + 1, first, to, base, depth);
    const curve = rampCurve(points[from].curve ?? 'linear', value, next);
    const progress = (fromTime - points[from].time) / (points[from + 1].time - points[from].time);
    if (curve === 'linear') value += (next - value) * progress;
    else if (curve === 'exponential') value *= (next / value) ** progress;
  }
  return { index: from, value };
}

/**
 * Schedules from a point or mid-segment `fromTime`; returns the last scheduled time.
 * `rampIn` reaches the opening value with a linear ramp from the previous event
 * instead of setting it at `startTime`.
 */
export function scheduleRange(
  param: AutomatableParam,
  envelope: CurveShape,
  from: number,
  to: number,
  startTime: number,
  base: number,
  depth: number,
  timeScale: number,
  fromTime = envelope.points[from].time,
  rampIn = false,
) {
  const points = envelope.points;
  const first = from;
  const opening = rangeOpening(points, from, to, fromTime, base, depth);
  from = opening.index;
  if (rampIn) param.linearRampToValueAtTime(opening.value, startTime);
  else param.setValueAtTime(opening.value, startTime);
  let last = startTime;

  for (let index = from + 1; index <= to; index++) {
    last = startTime + (points[index].time - fromTime) / timeScale;
    const value = valueOf(points, index, first, to, base, depth);
    schedulePoint(
      param,
      value,
      last,
      // A partial segment keeps its original curve, including signed linear fallbacks.
      rampCurve(
        points[index - 1].curve ?? 'linear',
        valueOf(points, index - 1, first, to, base, depth),
        value,
      ),
    );
  }

  return last;
}

/** Schedules through sustain in sustain mode, or through the end otherwise. */
export function scheduleEnvelope(
  param: AutomatableParam,
  envelope: CurveShape,
  startTime: number,
  options: ScheduleOptions = {},
) {
  const { base = 0, depth = 1, timeScale = 1 } = options;
  const { points } = envelope;
  if (points.length === 0) return;

  const end = envelope.mode.type === 'sustain' ? envelope.sustainPoint : points.length - 1;
  scheduleRange(param, envelope, 0, end, startTime, base, depth, timeScale);
}

/**
 * Schedules the points after `releasePoint` from `releaseTime`, at their time differences
 * from `points[releasePoint].time`. The param must already hold `holdValue` at
 * `releaseTime`; holding is the caller's job (`TrackedParam.holdAt`), since only the
 * caller knows what was scheduled before.
 */
export function scheduleRelease(
  param: AutomatableParam,
  envelope: CurveShape,
  releaseTime: number,
  holdValue: number,
  options: ScheduleOptions = {},
) {
  const { base = 0, depth = 1, timeScale = 1 } = options;
  const from = envelope.releasePoint;
  const { points } = envelope;

  // An exponential first segment cannot leave zero, so the handoff is floored the same
  // way the point values are.
  const startValue =
    points[from].curve === 'exponential' ? floorOffZero(holdValue, depth) : holdValue;
  if (startValue !== holdValue) param.setValueAtTime(startValue, releaseTime);

  const last = points.length - 1;
  let previous = startValue;
  for (let index = from + 1; index <= last; index++) {
    const value = valueOf(points, index, from, last, base, depth);
    schedulePoint(
      param,
      value,
      releaseTime + getDuration(points, { fromIndex: from, toIndex: index, timeScale }),
      rampCurve(points[index - 1].curve ?? 'linear', previous, value),
    );
    previous = value;
  }
}
