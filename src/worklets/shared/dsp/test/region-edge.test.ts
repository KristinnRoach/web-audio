import { describe, expect, it } from 'vite-plus/test';
import { edgeOvershoot, phaseAfterEdge } from '../region-edge.js';

describe('edgeOvershoot', () => {
  it('is null inside [start, end)', () => {
    expect(edgeOvershoot(100, 1, 100, 200)).toBeNull();
    expect(edgeOvershoot(199.9, 1, 100, 200)).toBeNull();
    expect(edgeOvershoot(100, -1, 100, 200)).toBeNull();
    expect(edgeOvershoot(199.9, -1, 100, 200)).toBeNull();
  });

  it('only counts the edge it travels toward', () => {
    expect(edgeOvershoot(250, -1, 100, 200)).toBeNull();
    expect(edgeOvershoot(50, 1, 100, 200)).toBeNull();
  });

  it('measures the distance past that edge', () => {
    expect(edgeOvershoot(200, 1, 100, 200)).toBe(0);
    expect(edgeOvershoot(200.25, 1, 100, 200)).toBeCloseTo(0.25);
    expect(edgeOvershoot(99.75, -1, 100, 200)).toBeCloseTo(0.25);
  });

  it('lets reverse travel sit on either edge', () => {
    expect(edgeOvershoot(200, -1, 100, 200)).toBeNull();
    expect(edgeOvershoot(100, -1, 100, 200)).toBeNull();
  });
});

describe('phaseAfterEdge', () => {
  it('carries the overshoot into a wrap', () => {
    expect(phaseAfterEdge(0.25, 1, false, 100)).toBeCloseTo(0.25);
    expect(phaseAfterEdge(0.25, -1, false, 100)).toBeCloseTo(99.75);
  });

  it('mirrors the overshoot about the edge on a turn', () => {
    expect(phaseAfterEdge(0.25, 1, true, 100)).toBeCloseTo(99.75);
    expect(phaseAfterEdge(0.25, -1, true, 100)).toBeCloseTo(0.25);
  });

  it('lands in the new region length', () => {
    expect(phaseAfterEdge(3, 1, true, 50)).toBe(47);
  });

  it('lands on the edge after an overshoot of a whole region or more', () => {
    expect(phaseAfterEdge(100, 1, false, 100)).toBe(0);
    expect(phaseAfterEdge(100, -1, false, 100)).toBe(100);
    expect(phaseAfterEdge(150, 1, false, 100)).toBe(0);
    expect(phaseAfterEdge(150, -1, false, 100)).toBe(100);
    expect(phaseAfterEdge(150, 1, true, 100)).toBe(100);
    expect(phaseAfterEdge(150, -1, true, 100)).toBe(0);
  });
});
