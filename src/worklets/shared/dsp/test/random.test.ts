import { describe, expect, it } from 'vite-plus/test';
import { randomOffset } from '../random.js';

describe('randomOffset', () => {
  it('maps [0, 1) onto [-depth, depth)', () => {
    expect(randomOffset(() => 0, 2)).toBe(-2);
    expect(randomOffset(() => 0.5, 2)).toBe(0);
    expect(randomOffset(() => 0.75, 2)).toBe(1);
    expect(randomOffset(() => 0.75, 0)).toBe(0);
  });
});
