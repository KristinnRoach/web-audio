import { describe, expect, it } from 'vite-plus/test';
import { getKeytrackedValue } from '../keytrack.js';

describe('keytrack', () => {
  it('tracks filter cutoff exponentially above and below the root', () => {
    const options = { rootMidiNote: 60, depth: 1, mapping: 'exponential' as const };
    expect(getKeytrackedValue(1000, 60, options)).toBe(1000);
    expect(getKeytrackedValue(1000, 72, options)).toBe(2000);
    expect(getKeytrackedValue(1000, 48, options)).toBe(500);
  });

  it('supports partial, inverted and disabled exponential tracking', () => {
    expect(getKeytrackedValue(1000, 72, { depth: 0.5 })).toBeCloseTo(1000 * Math.SQRT2);
    expect(getKeytrackedValue(1000, 72, { depth: -1 })).toBe(500);
    expect(getKeytrackedValue(1000, 72, { depth: 0 })).toBe(1000);
  });

  it('supports custom roots and fractional MIDI notes', () => {
    expect(getKeytrackedValue(440, 69, { rootMidiNote: 69 })).toBe(440);
    expect(getKeytrackedValue(440, 69.5, { rootMidiNote: 69 })).toBeCloseTo(440 * 2 ** (0.5 / 12));
  });

  it('defaults to full exponential tracking relative to MIDI note 60', () => {
    expect(getKeytrackedValue(1000, 72)).toBe(2000);
  });

  it('tracks pan linearly in target units per semitone', () => {
    const options = { rootMidiNote: 60, depth: 0.025, mapping: 'linear' as const };
    expect(getKeytrackedValue(0, 60, options)).toBe(0);
    expect(getKeytrackedValue(0, 72, options)).toBeCloseTo(0.3);
    expect(getKeytrackedValue(0, 48, options)).toBeCloseTo(-0.3);
    expect(getKeytrackedValue(0.2, 72, options)).toBeCloseTo(0.5);
    expect(getKeytrackedValue(0.2, 72, { ...options, depth: -0.025 })).toBeCloseTo(-0.1);
    expect(getKeytrackedValue(0.2, 72, { ...options, depth: 0 })).toBe(0.2);
  });

  it('leaves target clamping and rounding to the caller', () => {
    expect(getKeytrackedValue(0, 72, { mapping: 'linear', depth: 1 })).toBe(12);
    expect(getKeytrackedValue(1, 48)).toBe(0.5);
  });
});
