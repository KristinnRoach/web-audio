import { describe, expect, it } from 'vite-plus/test';
import { SvfFilter } from '../svf-filter.js';

const SR = 48_000;

function sineRms(
  filter: SvfFilter,
  mode: 'lowpass' | 'highpass',
  freqHz: number,
  channel = 0,
): number {
  const warmup = 2048;
  const measure = 4096;
  let sumSq = 0;
  for (let i = 0; i < warmup + measure; i++) {
    const input = Math.sin((2 * Math.PI * freqHz * i) / SR);
    const out =
      mode === 'lowpass'
        ? filter.processLowpass(input, channel)
        : filter.processHighpass(input, channel);
    if (i >= warmup) sumSq += out * out;
  }
  return Math.sqrt(sumSq / measure);
}

describe('SvfFilter', () => {
  it('passes low frequencies and attenuates high frequencies in lowpass mode', () => {
    const filter = new SvfFilter(SR, 2, { cutoffHz: 1000, q: Math.SQRT1_2 });
    const passband = sineRms(filter, 'lowpass', 100);
    filter.reset();
    const atCutoff = sineRms(filter, 'lowpass', 1000);
    filter.reset();
    const stopband = sineRms(filter, 'lowpass', 8000);

    // Input sine RMS is 1 / sqrt(2) ≈ 0.7071; Butterworth cutoff is -3 dB (0.5).
    expect(passband).toBeCloseTo(Math.SQRT1_2, 2);
    expect(atCutoff).toBeCloseTo(0.5, 2);
    expect(stopband).toBeLessThan(0.02);
  });

  it('blocks DC/low frequencies and passes high frequencies in highpass mode', () => {
    const filter = new SvfFilter(SR, 2, { cutoffHz: 1000, q: Math.SQRT1_2 });
    let dcOut = 0;
    for (let i = 0; i < 4096; i++) dcOut = filter.processHighpass(1, 0);
    expect(Math.abs(dcOut)).toBeLessThan(1e-6);

    filter.reset();
    const stopband = sineRms(filter, 'highpass', 100);
    filter.reset();
    const atCutoff = sineRms(filter, 'highpass', 1000);
    filter.reset();
    const passband = sineRms(filter, 'highpass', 8000);

    expect(stopband).toBeLessThan(0.01);
    expect(atCutoff).toBeCloseTo(0.5, 2);
    expect(passband).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it('keeps stereo channel state independent and clears state on reset', () => {
    const filter = new SvfFilter(SR, 2, { cutoffHz: 500 });
    for (let i = 0; i < 64; i++) filter.processLowpass(1, 0);

    // Right channel has not seen the impulse/step from left channel.
    expect(filter.processLowpass(0, 1)).toBe(0);
    expect(filter.processLowpass(0, 0)).toBeGreaterThan(0.1);

    filter.reset();
    expect(filter.processLowpass(0, 0)).toBe(0);
  });

  it('stays finite and bounded under rapid audio-rate cutoff modulation', () => {
    const filter = new SvfFilter(SR, 1, { cutoffHz: 500, q: 2 });
    let peak = 0;
    for (let i = 0; i < 4096; i++) {
      // Sweep 40 Hz to 20 kHz rapidly at audio rate.
      const cutoff = 40 + (i % 16) * 1200;
      filter.setCutoff(cutoff);
      const out = filter.processLowpass(Math.sin((2 * Math.PI * 440 * i) / SR), 0);
      expect(Number.isFinite(out)).toBe(true);
      peak = Math.max(peak, Math.abs(out));
    }
    expect(peak).toBeLessThan(5);
  });

  it('clamps out-of-range and non-finite cutoffs safely', () => {
    const filter = new SvfFilter(SR, 1);
    filter.setCutoff(-100);
    expect(filter.cutoffHz).toBe(20);
    filter.setCutoff(999_999);
    expect(filter.cutoffHz).toBe(SR / 2 - 1000);
    filter.setCutoff(Number.NaN);
    expect(filter.cutoffHz).toBe(SR / 2 - 1000);
  });
});
