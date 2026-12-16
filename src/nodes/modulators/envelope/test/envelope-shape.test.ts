import { describe, expect, it } from 'vite-plus/test';
import { assertValidEnvelopeShape, getDuration, setDuration } from '../envelope-shape';
import type { EnvelopeShape } from '../envelope-shape';

function envelopeOf(overrides: Partial<EnvelopeShape> = {}): EnvelopeShape {
  return {
    points: [
      { time: 0, value: 0 },
      { time: 1, value: 1 },
      { time: 2, value: 0.5 },
      { time: 3, value: 0 },
    ],
    mode: { type: 'once' },
    sustainPoint: 2,
    releasePoint: 2,
    ...overrides,
  };
}

describe('envelope edits', () => {
  it('rejects coincident point times consistently', () => {
    const invalid = envelopeOf({
      points: [
        { time: 0, value: 0 },
        { time: 1, value: 1 },
        { time: 1, value: 0 },
      ],
    });

    expect(() => assertValidEnvelopeShape(invalid)).toThrow(TypeError);
  });

  it('rejects a tension that would overflow the curve', () => {
    const withTension = (tension?: number) =>
      envelopeOf({
        points: [
          { time: 0, value: 0, tension },
          { time: 1, value: 1 },
        ],
        sustainPoint: 0,
        releasePoint: 0,
      });

    for (const tension of [undefined, 0, -100, 100])
      expect(() => assertValidEnvelopeShape(withTension(tension))).not.toThrow();
    for (const tension of [NaN, -Infinity, -1000])
      expect(() => assertValidEnvelopeShape(withTension(tension))).toThrow(TypeError);
  });

  it('never mutates the envelope it was given', () => {
    const envelope = envelopeOf();
    const before = JSON.stringify(envelope);

    setDuration(envelope.points, 6);

    expect(JSON.stringify(envelope)).toBe(before);
  });

  it('scales every point about the first one', () => {
    const next = setDuration(envelopeOf().points, 6);
    expect(next.map((point) => point.time)).toEqual([0, 2, 4, 6]);
    expect(getDuration(next)).toBe(6);
    expect(() => setDuration(next, 0)).toThrow(RangeError);
  });

  it('assigns the final endpoint directly rather than rounding through a scale factor', () => {
    const seconds = 10007 / 48000;
    const points = [
      { time: 0, value: 0 },
      { time: 0.3, value: 1 },
    ];
    const next = setDuration(points, seconds);
    expect(next.at(-1)?.time).toBe(seconds);
    expect(points.at(-1)?.time).toBe(0.3);
  });
});

describe('envelope timing', () => {
  it('divides the span by the time scale it is handed', () => {
    const { points } = envelopeOf();
    expect(getDuration(points)).toBe(3);
    expect(getDuration(points, { fromIndex: 0, toIndex: 3, timeScale: 2 })).toBe(1.5);
  });

  it("measures the release tail from the release point's time", () => {
    const { points, releasePoint } = envelopeOf();
    expect(getDuration(points, { fromIndex: releasePoint })).toBe(1);
  });

  it('returns zero for an invalid span', () => {
    const { points } = envelopeOf();
    expect(getDuration(points, { fromIndex: 2, toIndex: 1 })).toBe(0);
    expect(getDuration(points, { toIndex: 99 })).toBe(0);
    expect(getDuration(points, { fromIndex: -1, toIndex: 2 })).toBe(0);
  });

  it('rejects an invalid time scale', () => {
    const { points } = envelopeOf();
    for (const scale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => getDuration(points, { timeScale: scale })).toThrow(RangeError);
    }
  });
});
