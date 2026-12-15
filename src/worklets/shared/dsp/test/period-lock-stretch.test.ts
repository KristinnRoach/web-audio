import { describe, expect, it } from 'vite-plus/test';
import { PeriodLockStretcher } from '../period-lock-stretch.js';

const PERIOD = 96;
const END = 10_000;

function stretcher(period = PERIOD) {
  const stretch = new PeriodLockStretcher(1000);
  stretch.setPeriods(Float32Array.of(period), 1000);
  stretch.setEnabled(true);
  return stretch;
}

const prepare = (
  stretch: PeriodLockStretcher,
  position: number,
  rate: number,
  end = END,
  playheadPosition = 0,
  playheadRate = 1,
) => stretch.prepareJump(true, position, playheadPosition, 1, rate, playheadRate, 0, end);

describe('PeriodLockStretcher', () => {
  it('waits for a full period of drift, then jumps whole periods and carries the phase', () => {
    const stretch = stretcher();
    expect(prepare(stretch, PERIOD, 1.5)).toBeNull();
    expect(prepare(stretch, PERIOD + 1, 1.5)).toBe(PERIOD + 1 + 1.5 - PERIOD);
  });

  it('jumps forward when the rate is below one', () => {
    expect(prepare(stretcher(), 500 - PERIOD - 1, 0.5, END, 500)).toBe(500 - 1 + 0.5);
  });

  it('skips a jump that would land outside the range', () => {
    expect(prepare(stretcher(), PERIOD + 1, 1.5, 1)).toBeNull();
  });

  it('uses short splices where no pitch is clear', () => {
    const stretch = stretcher(0);
    expect(prepare(stretch, 10, 2)).toBeNull();
    expect(prepare(stretch, 11, 2)).toBe(3);
  });

  it('needs pitch periods to stretch', () => {
    const stretch = new PeriodLockStretcher(1000);
    stretch.setEnabled(true);
    expect(stretch.canStretch).toBe(false);
    stretch.setPeriods(Float32Array.of(PERIOD), 1000);
    expect(stretch.canStretch).toBe(true);
  });

  it('drops an active fade when the read rate reaches zero', () => {
    const stretch = stretcher();
    prepare(stretch, PERIOD + 1, 2);
    expect(stretch.fadeOutPosition).not.toBeNull();
    prepare(stretch, PERIOD + 1, 0);
    expect(stretch.fadeOutPosition).toBeNull();
  });

  // Jumps recur every 96 / |rate - playheadRate| output frames (96 / 7 at rate 8).
  // The fade lasts half that interval.
  it.each([
    [1.5, 1, 48],
    [8, 1, 6],
    [3, 0, 16],
  ])('caps the fade at rate %s, playhead rate %s, to %s frames', (rate, playheadRate, expected) => {
    const stretch = stretcher();
    prepare(stretch, PERIOD + 1, rate, END, 0, playheadRate);
    let frames = 0;
    while (stretch.fadeOutPosition !== null) {
      stretch.advance(0, 1, rate, null);
      frames++;
    }
    expect(frames).toBe(expected);
  });
});
