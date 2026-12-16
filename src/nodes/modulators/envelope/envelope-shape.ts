export type EnvelopePoint = {
  readonly time: number;
  readonly value: number;
  /**
   * Bend of the segment from this point to the next, -100 to 100. 0 (the default) is a
   * straight line, positive eases into the next point, negative starts slow.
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
   * same time difference it has from `points[releasePoint].time`. The release point's tension
   * bends the transition to the first later point.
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
 * Points along the shape as the SamplePlayer plays it, for drawing: `steps` points per bent
 * segment. Keep the formula in step with the worklet's BreakpointEnvelope.
 */
export function sampleEnvelopeShape(
  points: readonly EnvelopePoint[],
  steps = 24,
): { time: number; value: number }[] {
  const out: { time: number; value: number }[] = [];
  points.forEach((left, index) => {
    out.push({ time: left.time, value: left.value });
    const right = points[index + 1];
    const tension = left.tension ?? 0;
    if (!right || Math.abs(tension) < 1e-3) return;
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
