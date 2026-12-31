import { describe, expect, it } from 'vite-plus/test';
import {
  isSupportedOscillatorWaveform,
  Oscillator,
  OSCILLATOR_WAVEFORMS,
  type OscillatorWaveform,
} from '../oscillator.js';

const SR = 48_000;

describe('Oscillator', () => {
  it.each(['sine', 'triangle', 'sawtooth', 'square', 'pulse'])(
    'produces bounded [-1, 1] audio at the requested frequency for %s',
    (waveform) => {
      const osc = new Oscillator(SR, { waveform });
      const freq = 480; // exact 100 samples per period
      const samples = Float32Array.from({ length: 1000 }, () => osc.nextSample(freq));

      let min = Infinity;
      let max = -Infinity;
      let risingCrossings = 0;
      for (let i = 0; i < samples.length; i++) {
        min = Math.min(min, samples[i]);
        max = Math.max(max, samples[i]);
        if (i > 0 && samples[i - 1] <= 0 && samples[i] > 0) risingCrossings++;
      }

      expect(min).toBeGreaterThanOrEqual(-1);
      expect(max).toBeLessThanOrEqual(1);
      expect(max - min).toBeGreaterThan(1.8);
      // 10 periods in 1000 samples (allow ±1 for boundary alignment).
      expect(risingCrossings).toBeGreaterThanOrEqual(9);
      expect(risingCrossings).toBeLessThanOrEqual(11);
    },
  );

  it('respects pulse duty cycle and clamps extremes safely', () => {
    const osc = new Oscillator(SR, { waveform: 'pulse', dutyCycle: 0.25 });
    const samples = Array.from({ length: 400 }, () => osc.nextSample(480)); // 4 cycles of 100 samples
    const positiveCount = samples.filter((v) => v > 0).length;
    expect(positiveCount).toBeGreaterThan(85);
    expect(positiveCount).toBeLessThan(115);

    osc.setWaveform('pulse', 2);
    osc.reset();
    const clampedHigh = Array.from({ length: 100 }, () => osc.nextSample(480));
    expect(clampedHigh.every((v) => v >= -1 && v <= 1)).toBe(true);
    expect(clampedHigh.some((v) => v < 0)).toBe(true);

    // Omitting the duty cycle resets it to the default, narrower than a square's 50%.
    // Phases avoid the exact edges, where float error decides the sign.
    const highFrames = (waveform: string) => {
      osc.setWaveform(waveform);
      osc.reset();
      osc.nextSample(240);
      return Array.from({ length: 100 }, () => osc.nextSample(480)).filter((v) => v > 0).length;
    };
    expect(highFrames('pulse')).toBe(25);
    expect(highFrames('square')).toBe(50);
  });

  it('reduces sawtooth discontinuity aliasing via PolyBLEP compared to naive sawtooth', () => {
    const freq = 3137; // non-divisor of 48 kHz so alias bins are clearly separated
    const n = 2048;
    const osc = new Oscillator(SR, { waveform: 'sawtooth' });
    const blep = new Float32Array(n);
    const naive = new Float32Array(n);
    let phase = 0;
    const dt = freq / SR;
    for (let i = 0; i < n; i++) {
      blep[i] = osc.nextSample(freq);
      naive[i] = 2 * phase - 1;
      phase = (phase + dt) % 1;
    }

    // Measure energy at an audible folded alias (15th harmonic 47055 Hz folds to 945 Hz) vs fundamental.
    const dftMag = (buf: Float32Array, targetHz: number) => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < buf.length; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (buf.length - 1));
        const angle = (2 * Math.PI * targetHz * i) / SR;
        re += buf[i] * w * Math.cos(angle);
        im += buf[i] * w * Math.sin(angle);
      }
      return Math.hypot(re, im);
    };

    const aliasHz = SR - 15 * freq; // 945 Hz
    const blepAliasRatio = dftMag(blep, aliasHz) / dftMag(blep, freq);
    const naiveAliasRatio = dftMag(naive, aliasHz) / dftMag(naive, freq);
    expect(blepAliasRatio).toBeLessThan(naiveAliasRatio * 0.1);
  });

  it('resets phase to zero and validates waveform names', () => {
    const osc = new Oscillator(SR, { waveform: 'sine' });
    osc.nextSample(480);
    expect(osc.nextSample(480)).not.toBe(0);
    osc.reset();
    expect(osc.nextSample(480)).toBe(0);

    // A full Record, so the type and the runtime list cannot drift apart.
    const waveforms: Record<OscillatorWaveform, true> = {
      sine: true,
      triangle: true,
      sawtooth: true,
      square: true,
      pulse: true,
    };
    expect(OSCILLATOR_WAVEFORMS).toEqual(Object.keys(waveforms));
    expect(isSupportedOscillatorWaveform('pulse')).toBe(true);
    expect(isSupportedOscillatorWaveform('supersaw')).toBe(false);
    expect(isSupportedOscillatorWaveform('toString')).toBe(false);
    expect(isSupportedOscillatorWaveform(null)).toBe(false);
  });
});
