import { describe, expect, it } from 'vite-plus/test';
import { keytrackSemitones } from '../keytrack.js';

describe('keytrackSemitones', () => {
  it('scales the distance from the root by depth', () => {
    expect(keytrackSemitones(72, 1)).toBe(12);
    expect(keytrackSemitones(48, 1)).toBe(-12);
    expect(keytrackSemitones(72, 0.5)).toBe(6);
    expect(keytrackSemitones(72, -1)).toBe(-12);
    expect(keytrackSemitones(72, 0)).toBe(0);
  });

  it('supports custom roots and fractional MIDI notes', () => {
    expect(keytrackSemitones(69, 1, 69)).toBe(0);
    expect(keytrackSemitones(69.5, 1, 69)).toBe(0.5);
  });
});
