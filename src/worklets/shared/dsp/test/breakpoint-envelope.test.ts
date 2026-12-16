import { expect, it } from 'vite-plus/test';
import { BreakpointEnvelope } from '../breakpoint-envelope.js';
import { adsr } from './adsr';
import { sampleEnvelopeShape } from '../../../../nodes/modulators/envelope';

const SR = 1000;

const run = (env: BreakpointEnvelope, frames: number) =>
  Array.from({ length: frames }, () => env.next());

it('attacks, decays to sustain, holds, then releases to done', () => {
  const env = new BreakpointEnvelope(SR);
  env.shape = adsr('sustain');
  env.trigger();
  const held = run(env, 100);
  expect(held[0]).toBe(0);
  expect(held[10]).toBe(1);
  expect(held[20]).toBe(0.5);
  expect(held[99]).toBe(0.5);
  expect(env.done).toBe(false);

  env.release();
  const tail = run(env, 10);
  expect(tail[0]).toBe(0.5);
  expect(tail[5]).toBeCloseTo(0.25);
  expect(env.next()).toBe(0);
  expect(env.done).toBe(true);
});

it('a held sustain is smoothed to an edited sustain value', () => {
  const env = new BreakpointEnvelope(SR);
  env.shape = adsr('sustain');
  env.trigger();
  run(env, 30); // holding at 0.5

  const shape = adsr('sustain');
  env.shape = {
    ...shape,
    points: shape.points.map((p, i) => (i === 2 ? { ...p, value: 0.8 } : p)),
  };
  const smoothed = run(env, 100);
  expect(smoothed[1]).toBeGreaterThan(0.5);
  expect(smoothed[1]).toBeLessThan(0.6); // no jump
  expect(smoothed[99]).toBeCloseTo(0.8, 3);
});

it('a sustain edit mid-decay re-aims the decay without a jump', () => {
  const env = new BreakpointEnvelope(SR);
  env.shape = adsr('sustain');
  env.trigger();
  const before = run(env, 15).at(-1)!; // halfway down the decay to 0.5

  const shape = adsr('sustain');
  env.shape = {
    ...shape,
    points: shape.points.map((p, i) => (i === 2 ? { ...p, value: 0.2 } : p)),
  };
  env.retarget();
  const after = run(env, 10);
  expect(Math.abs(after[0] - before)).toBeLessThan(0.1);
  expect(after[6]).toBeCloseTo(0.2); // decay ends on the new value
});

it('loops the whole shape until release', () => {
  const env = new BreakpointEnvelope(SR);
  env.shape = adsr('loop');
  env.trigger();
  const out = run(env, 70);
  expect(out[10]).toBe(1);
  expect(out[40]).toBe(1); // second cycle's attack peak
  expect(env.done).toBe(false);
});

const tensionShape = (tension?: number) => ({
  mode: { type: 'once' } as const,
  sustainPoint: 0,
  releasePoint: 0,
  points: [
    { time: 0, value: 0, curve: 'exponential' as const, tension },
    { time: 0.01, value: 1, curve: 'exponential' as const, tension },
    { time: 0.02, value: -1 },
  ],
});

it('an exponential segment bends by its tension, from zero and across it', () => {
  const play = (tension?: number) => {
    const env = new BreakpointEnvelope(SR);
    env.shape = tensionShape(tension);
    env.trigger();
    return run(env, 21);
  };
  const expected = (k: number, t: number) => (1 - Math.exp(-k * t)) / (1 - Math.exp(-k));

  const linear = play(0);
  expect(linear[5]).toBeCloseTo(0.5);
  expect(linear[15]).toBeCloseTo(0);

  const eased = play(4);
  expect(eased[0]).toBe(0);
  expect(eased[5]).toBeCloseTo(expected(4, 0.5));
  expect(eased[10]).toBe(1);
  // Falling through zero keeps the same bend.
  expect(eased[15]).toBeCloseTo(1 - 2 * expected(4, 0.5));
  expect(eased[20]).toBe(-1);

  expect(play(-4)[5]).toBeCloseTo(expected(-4, 0.5));
  // Without a tension an exponential segment uses the default bend.
  expect(play()).toEqual(eased);
});

it('sampleEnvelopeShape draws the curve the envelope plays', () => {
  for (const tension of [undefined, 0, 4, -6]) {
    const shape = tensionShape(tension);
    const env = new BreakpointEnvelope(SR);
    env.shape = shape;
    env.trigger();
    const played = run(env, 21);
    // 10 frames per segment, so drawn point i lands on played frame i.
    sampleEnvelopeShape(shape.points, 10).forEach(({ time, value }) =>
      expect(played[Math.round(time * SR)]).toBeCloseTo(value),
    );
  }
});

it('retargeting to an unchanged shape stays on the same curve', () => {
  for (const tension of [4, -4]) {
    const play = (retarget: boolean) => {
      const env = new BreakpointEnvelope(SR);
      env.shape = tensionShape(tension);
      env.trigger();
      return Array.from({ length: 21 }, () => {
        if (retarget) env.retarget();
        return env.next();
      });
    };
    const expected = play(false);
    play(true).forEach((value, frame) => expect(value).toBeCloseTo(expected[frame], 10));
  }
});
