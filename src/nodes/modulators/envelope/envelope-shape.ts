export type EnvelopeCurve = 'step' | 'linear' | 'exponential';

export type EnvelopePoint = {
  readonly time: number;
  readonly value: number;
  /** Curve from this point to the next one. Defaults to linear. */
  readonly curve?: EnvelopeCurve;
  /**
   * Bend of an exponential segment, -100 to 100, default 4. 0 is linear, positive eases into
   * the next point, negative starts slow. Only the SamplePlayer's amp envelope uses it.
   */
  readonly tension?: number;
};

export type EnvelopeMode =
  /** Play through once. */
  | { readonly type: 'once' }
  /** Hold the envelope's sustain point until release. */
  | { readonly type: 'sustain' }
  /** Repeat the whole envelope until release. */
  | { readonly type: 'loop' };

/**
 * Play through once, hold at sustain, or loop until release.
 * Loop and sustain are exclusive modes.
 */
export type EnvelopeShape = {
  /**
   * Times are offsets from `points[0].time`, so point 0 lands on the trigger time
   * whatever that value is. A delay before the attack is a second point at the same
   * value, not a non-zero first time.
   *
   * Assumed sorted by time. Nothing re-sorts them on the audio path.
   */
  readonly points: readonly EnvelopePoint[];
  /** How the envelope advances until it is released. */
  readonly mode: EnvelopeMode;
  /** Point held while the envelope is in sustain mode. */
  readonly sustainPoint: number;
  /**
   * Index of the point whose time is the start of the release tail's time scale.
   * `release()` holds the run's current value at the requested release time, does not set
   * the parameter to `points[releasePoint].value`, then schedules each later point after the
   * same time difference it has from `points[releasePoint].time`. The release point's curve
   * controls the transition to the first later point.
   *
   * Independent of a sustain point, though presets normally align them. This does not
   * mark the end of a loop: a loop repeats the whole envelope.
   */
  readonly releasePoint: number;
};

/** Far past any audible bend, and small enough that `Math.exp` can't overflow. */
const MAX_TENSION = 100;

/** Rejects an envelope that cannot be scheduled predictably. */
export function assertValidEnvelopeShape(envelope: EnvelopeShape): void {
  const points = envelope?.points;
  const validMarker = (index: number) =>
    Number.isInteger(index) && Array.isArray(points) && index >= 0 && index < points.length;
  const mode = envelope?.mode;
  const validMode = mode?.type === 'once' || mode?.type === 'loop' || mode?.type === 'sustain';

  if (
    !Array.isArray(points) ||
    points.length < 2 ||
    !validMode ||
    points.some(
      (point, index) =>
        !Number.isFinite(point.time) ||
        !Number.isFinite(point.value) ||
        (point.curve !== undefined &&
          point.curve !== 'step' &&
          point.curve !== 'linear' &&
          point.curve !== 'exponential') ||
        (point.tension !== undefined && !(Math.abs(point.tension) <= MAX_TENSION)) ||
        (index > 0 && point.time <= points[index - 1].time),
    ) ||
    !validMarker(envelope.sustainPoint) ||
    !validMarker(envelope.releasePoint)
  ) {
    throw new TypeError('Invalid envelope');
  }
}

/**
 * The envelope's own value at a point in envelope time, following each segment's curve.
 *
 * Reading `param.value` only ever answers for now, so it cannot say where a release
 * scheduled in the future should start from. The shape can.
 */
export function interpolateAtTime(points: readonly EnvelopePoint[], time: number): number {
  const last = points.length - 1;
  if (last < 0) return 0;
  if (time <= points[0].time) return points[0].value;
  if (time >= points[last].time) return points[last].value;

  let i = 0;
  while (i < last && points[i + 1].time <= time) i++;

  const left = points[i];
  const right = points[i + 1];
  const span = right.time - left.time;
  if (span <= 0) return right.value;

  if (left.curve === 'step') return left.value;

  const t = (time - left.time) / span;
  if (left.curve === 'exponential' && left.value > 0 && right.value > 0) {
    return left.value * Math.pow(right.value / left.value, t);
  }
  return left.value + (right.value - left.value) * t;
}

/** Tension of an 'exponential' point without one. Matches the sample-player worklet. */
export const DEFAULT_ENVELOPE_TENSION = 4;

/**
 * Points along the shape as the SamplePlayer's amp envelope plays it, for drawing: each
 * 'exponential' segment is a tension curve, `steps` points per bent segment. The other
 * SamplePlayer envelopes play 'exponential' segments as linear.
 */
export function sampleEnvelopeShape(
  points: readonly EnvelopePoint[],
  steps = 24,
): { time: number; value: number }[] {
  const out: { time: number; value: number }[] = [];
  points.forEach((left, index) => {
    out.push({ time: left.time, value: left.value });
    const right = points[index + 1];
    if (!right) return;
    if (left.curve === 'step') {
      out.push({ time: right.time, value: left.value });
      return;
    }
    const tension = left.curve === 'exponential' ? (left.tension ?? DEFAULT_ENVELOPE_TENSION) : 0;
    if (Math.abs(tension) < 1e-3) return;
    const norm = 1 - Math.exp(-tension);
    for (let step = 1; step < steps; step++) {
      const t = step / steps;
      out.push({
        time: left.time + (right.time - left.time) * t,
        value: left.value + ((right.value - left.value) * (1 - Math.exp(-tension * t))) / norm,
      });
    }
  });
  return out;
}

const clonePoints = (points: readonly EnvelopePoint[]) => points.map((point) => ({ ...point }));
const lastIndex = (points: readonly EnvelopePoint[]) => points.length - 1;

/** Duration in seconds, optionally bounded by point indices and scaled for playback. */
export function getDuration(
  points: readonly EnvelopePoint[],
  {
    fromIndex = 0,
    toIndex = lastIndex(points),
    timeScale = 1,
  }: { fromIndex?: number; toIndex?: number; timeScale?: number } = {},
): number {
  if (!Number.isFinite(timeScale) || timeScale <= 0) {
    throw new RangeError('Envelope time scale must be greater than zero');
  }
  if (fromIndex < 0 || toIndex > lastIndex(points) || fromIndex >= toIndex) return 0;
  return (points[toIndex].time - points[fromIndex].time) / timeScale;
}

/** @returns `false` if every point has the same value (within 0.001).*/
export function hasVariation(points: readonly EnvelopePoint[]): boolean {
  const first = points[0]?.value ?? 0;
  return points.some((point) => Math.abs(point.value - first) > 0.001);
}

export function addPoint(
  envelope: EnvelopeShape,
  time: number,
  value: number,
  curve: EnvelopePoint['curve'] = 'exponential',
): EnvelopeShape {
  const { points } = envelope;
  if (!Number.isFinite(time)) return envelope;
  if (points.some((point) => point.time === time)) return envelope;
  if (
    points.length >= 2 &&
    (time < points[0].time || time > points[lastIndex(envelope.points)].time)
  ) {
    return envelope;
  }

  const at = points.findIndex((point) => point.time > time);
  const insertAt = at === -1 ? points.length : at;
  const next = clonePoints(points);
  next.splice(insertAt, 0, { time, value, curve });

  return {
    ...envelope,
    points: next,
    sustainPoint:
      insertAt <= envelope.sustainPoint ? envelope.sustainPoint + 1 : envelope.sustainPoint,
    releasePoint:
      insertAt <= envelope.releasePoint ? envelope.releasePoint + 1 : envelope.releasePoint,
  };
}

/** Points only: moving a point cannot shift the sustain or release markers. */
export function updatePoint(
  points: readonly EnvelopePoint[],
  index: number,
  time?: number,
  value?: number,
): readonly EnvelopePoint[] {
  if (index < 0 || index >= points.length) return points;

  const current = points[index];
  const nextTime = time ?? current.time;
  if (!Number.isFinite(nextTime)) return points;
  const before = points[index - 1];
  const after = points[index + 1];
  if ((before && nextTime <= before.time) || (after && nextTime >= after.time)) return points;

  const next = clonePoints(points);
  next[index] = { ...current, time: nextTime, value: value ?? current.value };
  return next;
}

export function deletePoint(envelope: EnvelopeShape, index: number): EnvelopeShape {
  const { points } = envelope;
  if (points.length <= 2 || index <= 0 || index >= lastIndex(envelope.points)) return envelope;

  const next = clonePoints(points);
  next.splice(index, 1);
  const end = next.length - 1;
  const moveMarker = (marker: number) =>
    marker === index ? Math.min(index, Math.max(0, end - 1)) : marker > index ? marker - 1 : marker;

  return {
    ...envelope,
    points: next,
    sustainPoint: moveMarker(envelope.sustainPoint),
    releasePoint: moveMarker(envelope.releasePoint),
  };
}

/** Points only: scaling every time proportionally leaves the marker indices valid. */
export function setDuration(
  points: readonly EnvelopePoint[],
  seconds: number,
): readonly EnvelopePoint[] {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new RangeError('Envelope duration must be greater than zero');
  }

  if (points.length < 2) return points;

  const start = points[0].time;
  const current = getDuration(points);
  return points.map((point, index) => ({
    ...point,
    time:
      index === lastIndex(points)
        ? start + seconds
        : current > 0
          ? start + (point.time - start) * (seconds / current)
          : point.time,
  }));
}

export function setSustainPoint(envelope: EnvelopeShape, index: number): EnvelopeShape {
  if (index < 0 || index >= envelope.points.length) return envelope;
  return { ...envelope, sustainPoint: index };
}

export function setReleasePoint(envelope: EnvelopeShape, index: number): EnvelopeShape {
  if (index < 0 || index >= envelope.points.length) return envelope;
  return { ...envelope, releasePoint: index };
}
