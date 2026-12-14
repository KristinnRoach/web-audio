import { expect, it } from 'vite-plus/test';
import { onePoleSmoothingCoefficient, onePoleSmooth } from '../smoothing.js';

it('steps immediately for a zero or negative time constant', () => {
  expect(onePoleSmoothingCoefficient(0, 48000)).toBe(1);
  expect(onePoleSmoothingCoefficient(-1, 48000)).toBe(1);
});

it.each([44100, 48000])('keeps the same time constant at %i Hz', (sampleRate) => {
  const timeConstant = 0.01;
  const coefficient = onePoleSmoothingCoefficient(timeConstant, sampleRate);
  let value = 0;
  for (let i = 0; i < timeConstant * sampleRate; i++) {
    value = onePoleSmooth(value, 1, coefficient);
  }
  expect(value).toBeCloseTo(1 - Math.exp(-1), 12);
});

it('snaps at the specified distance and leaves unsnapped steps alone', () => {
  expect(onePoleSmooth(2e-6, 0, 0.5)).toBe(1e-6);
  expect(onePoleSmooth(2e-6, 0, 0.5, 1e-6)).toBe(0);
});

it('moves toward and lands exactly on the target', () => {
  expect(onePoleSmooth(0, 10, 0.5, 1e-6)).toBe(5);
  expect(onePoleSmooth(10 - 1e-7, 10, 0.5, 1e-6)).toBe(10);
  expect(onePoleSmooth(0, 10, 1, 1e-6)).toBe(10);
});
