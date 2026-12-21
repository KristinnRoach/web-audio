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
    { time: 0, value: 0, tension },
    { time: 0.01, value: 1, tension },
    { time: 0.02, value: -1 },
  ],
});

it('a segment bends by its tension, from zero and across it', () => {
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
  // Without a tension a segment is linear.
  expect(play()).toEqual(linear);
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

it('resumes from sustain without a jump when mode switches to once or loop', () => {
  for (const nextMode of ['once', 'loop'] as const) {
    const env = new BreakpointEnvelope(SR);
    env.shape = adsr('sustain');
    env.trigger();
    run(env, 30); // holding at index 2, value 0.5

    env.shape = adsr(nextMode);
    env.retarget();
    const out = run(env, 35);
    expect(out[0]).toBe(0.5);
    expect(out[5]).toBeCloseTo(0.25);
    expect(out[10]).toBe(0);
    if (nextMode === 'once') {
      expect(env.done).toBe(true);
    } else {
      expect(env.done).toBe(false);
      expect(out[20]).toBe(1); // next cycle's attack peak
    }
  }
});

it('resumes from sustain when sustainPoint moves forward or backward', () => {
  const fivePoints = (sustainPoint: number) => ({
    mode: { type: 'sustain' } as const,
    sustainPoint,
    releasePoint: sustainPoint,
    points: [
      { time: 0, value: 0 },
      { time: 0.01, value: 1 },
      { time: 0.02, value: 0.6 },
      { time: 0.03, value: 0.3 },
      { time: 0.04, value: 0 },
    ],
  });

  // Moving sustainPoint forward plays to the new sustainPoint and holds there.
  const forward = new BreakpointEnvelope(SR);
  forward.shape = fivePoints(1);
  forward.trigger();
  run(forward, 20); // holding at index 1, value 1
  forward.shape = fivePoints(3);
  forward.retarget();
  const afterForward = run(forward, 40);
  expect(afterForward[0]).toBe(1);
  expect(afterForward[10]).toBeCloseTo(0.6);
  expect(afterForward[20]).toBeCloseTo(0.3);
  expect(afterForward[39]).toBeCloseTo(0.3);
  expect(forward.done).toBe(false);

  // Moving sustainPoint backward plays out to the last point and holds until release.
  const backward = new BreakpointEnvelope(SR);
  backward.shape = adsr('sustain');
  backward.trigger();
  run(backward, 30); // holding at index 2, value 0.5
  backward.shape = { ...adsr('sustain'), sustainPoint: 1 };
  backward.retarget();
  const afterBackward = run(backward, 20);
  expect(afterBackward[0]).toBe(0.5);
  expect(afterBackward[10]).toBe(0);
  expect(backward.done).toBe(false);
  backward.release();
  run(backward, 11);
  expect(backward.done).toBe(true);
});

it('keeps index in bounds when points shrink while running or holding', () => {
  const shortShape = (mode: 'once' | 'sustain' | 'loop') => ({
    mode: { type: mode } as const,
    sustainPoint: 1,
    releasePoint: 1,
    points: [
      { time: 0, value: 0 },
      { time: 0.01, value: 0.2 },
    ],
  });

  // Mid-segment shrink: running segment 2 -> 3, points shrink to length 2.
  const running = new BreakpointEnvelope(SR);
  running.shape = adsr('once');
  running.trigger();
  const before = run(running, 25).at(-1)!; // halfway through segment 2 -> 3
  running.shape = shortShape('once');
  running.retarget();
  expect(running.index).toBe(0);
  const afterRun = run(running, 10);
  expect(Math.abs(afterRun[0] - before)).toBeLessThan(0.1);
  expect(afterRun[6]).toBeCloseTo(0.2);
  expect(running.done).toBe(true);

  // Holding shrink: holding at index 2, points shrink to length 2.
  const holding = new BreakpointEnvelope(SR);
  holding.shape = adsr('sustain');
  holding.trigger();
  run(holding, 30); // holding at index 2, value 0.5
  holding.shape = shortShape('sustain');
  holding.retarget();
  expect(holding.index).toBe(1);
  const held = run(holding, 100);
  expect(held[1]).toBeLessThan(0.5);
  expect(held[1]).toBeGreaterThan(0.45); // smoothed toward new sustain point value
  expect(held[99]).toBeCloseTo(0.2, 3);
  expect(holding.done).toBe(false);

  // Switching to once after shrinking to the last point ends immediately, and release stays a no-op.
  holding.shape = shortShape('once');
  holding.retarget();
  expect(holding.index).toBe(1);
  expect(holding.done).toBe(true);
  holding.release();
  expect(holding.remaining).toBe(0);
  expect(holding.done).toBe(true);

  // Shrinking points while releasing keeps index in bounds and finishes cleanly.
  const releasing = new BreakpointEnvelope(SR);
  releasing.shape = adsr('sustain');
  releasing.trigger();
  run(releasing, 30);
  releasing.release();
  run(releasing, 5); // mid-release on segment 2 -> 3
  releasing.shape = shortShape('sustain');
  releasing.retarget();
  expect(releasing.index).toBe(0);
  run(releasing, 10);
  expect(releasing.done).toBe(true);
});

it('retarget does not start an untriggered or finished envelope', () => {
  const env = new BreakpointEnvelope(SR);
  env.shape = adsr('once');
  env.retarget();
  expect(env.remaining).toBe(0);
  expect(env.done).toBe(false);

  env.trigger();
  run(env, 40);
  expect(env.done).toBe(true);
  env.shape = adsr('loop');
  env.retarget();
  expect(env.remaining).toBe(0);
  expect(env.done).toBe(true);
});
