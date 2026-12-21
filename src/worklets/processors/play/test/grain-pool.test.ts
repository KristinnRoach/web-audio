import { describe, expect, it, vi } from 'vite-plus/test';
import {
  GrainPool,
  MAX_SPAWNED_GRAINS,
  OUTGOING_GRAIN,
  SPAWNED_GRAIN,
} from '../engine/grain-pool.js';
import { makeParameters, setupProcessorGlobals, startProcessor } from './range-test-helpers';

setupProcessorGlobals();

const ofKind = (pool: GrainPool, kind: number) =>
  Array.from({ length: pool.size }, (_, i) => pool.grain(i)).filter((g) => g.kind === kind);
const outgoing = (pool: GrainPool, i: number) => ofKind(pool, OUTGOING_GRAIN)[i];
const spawned = (pool: GrainPool, i: number) => ofKind(pool, SPAWNED_GRAIN)[i];

describe('GrainPool', () => {
  it('fades each grain over its length in source samples at any rate', () => {
    const fade = new GrainPool();
    fade.mainGrain.position = 100;
    fade.fadeOut(-1, 8);
    expect(outgoing(fade, 0).mix).toBe(0);
    fade.advance(2);
    expect(outgoing(fade, 0).position).toBe(98);
    expect(outgoing(fade, 0).mix).toBe(0.25);
    fade.advance(6);
    expect(fade.outgoingCount).toBe(0);
  });

  it('keeps overlapping grains oldest first and drops finished ones', () => {
    const fade = new GrainPool();
    fade.mainGrain.position = 100;
    fade.fadeOut(1, 4);
    fade.advance(1);
    fade.mainGrain.position = 200;
    fade.fadeOut(1, 8, 1000);
    expect(fade.outgoingCount).toBe(2);
    expect(outgoing(fade, 1).position).toBe(200);
    fade.advance(3);
    expect(fade.outgoingCount).toBe(1);
    expect(outgoing(fade, 0)).toMatchObject({ position: 203, audibleEnd: 1000, mix: 3 / 8 });
  });

  it('ignores fades shorter than a sample', () => {
    const fade = new GrainPool();
    fade.mainGrain.position = 100;
    fade.fadeOut(1, 0.5);
    expect(fade.outgoingCount).toBe(0);
  });

  it('spawns finite windowed grains with independent rate and pan until they expire', () => {
    const pool = new GrainPool();
    expect(pool.spawn(50, 1, 1.5, -0.5, 8, 2)).toBe(true);
    expect(pool.spawnedCount).toBe(1);
    expect(spawned(pool, 0)).toMatchObject({
      position: 50,
      rateMultiplier: 1.5,
      pan: -0.5,
      gain: 0,
    });

    // Halfway through the two-frame Hann fade-in, the gain is 0.5.
    pool.advance(2);
    expect(spawned(pool, 0).position).toBeCloseTo(53, 6);
    expect(spawned(pool, 0).gain).toBeCloseTo(0.5, 6);

    // Flat top (age 2..6): gain is 1.
    pool.advance(2);
    expect(spawned(pool, 0).gain).toBeCloseTo(1, 6);

    // Advance to fade-out (age 7 of 8, remaining 1 of 2): gain is 0.5.
    for (let i = 0; i < 5; i++) pool.advance(2);
    expect(spawned(pool, 0).gain).toBeCloseTo(0.5, 6);

    // One more frame expires and removes the grain.
    pool.advance(2);
    expect(pool.spawnedCount).toBe(0);
  });

  it('caps spawned grains at MAX_SPAWNED_GRAINS and keeps the pool non-silent while active', () => {
    const pool = new GrainPool();
    for (let i = 0; i < MAX_SPAWNED_GRAINS; i++) {
      expect(pool.spawn(i * 10, 1, 1, 0, 4, 1)).toBe(true);
    }
    expect(pool.spawn(999, 1, 1, 0, 4, 1)).toBe(false);
    expect(pool.spawnedCount).toBe(MAX_SPAWNED_GRAINS);

    pool.endMainGrain();
    expect(pool.isSilent).toBe(false);
    for (let i = 0; i < 4; i++) pool.advance(1);
    expect(pool.isSilent).toBe(true);
  });
});

describe('looping spawned grains', () => {
  const loop = (overrides: object = {}) => ({
    start: 100,
    length: 16,
    direction: 1 as const,
    pingPong: false,
    edgeFadeLength: 4,
    ...overrides,
  });

  it('wraps inside its loop region and fades a tail read on past the edge', () => {
    const pool = new GrainPool();
    pool.spawn(110, 1, 1, 0, 100, 0, -Infinity, Infinity, loop());
    for (let i = 0; i < 6; i++) pool.advance(1);
    expect(spawned(pool, 0)).toMatchObject({ position: 100, phase: 0, tailPosition: 116 });
    expect(spawned(pool, 0).tailMix).toBe(0);
    pool.advance(1);
    expect(spawned(pool, 0).tailMix).toBeCloseTo(0.5 - 0.5 * Math.cos(Math.PI / 4), 6);
    pool.advance(1);
    expect(spawned(pool, 0)).toMatchObject({ position: 102, tailPosition: 118 });
    expect(spawned(pool, 0).tailMix).toBeCloseTo(0.5, 6);
    pool.advance(2);
    expect(spawned(pool, 0)).toMatchObject({ position: 104, tailLength: 0, tailMix: 1 });
  });

  it('turns at both edges in ping-pong, carrying the overshoot', () => {
    const pool = new GrainPool();
    pool.spawn(114, 1, 1.5, 0, 100, 0, -Infinity, Infinity, loop({ pingPong: true }));
    pool.advance(2); // phase 14 + 3 = 17: one past the end, turns
    expect(spawned(pool, 0)).toMatchObject({ direction: -1, phase: 15, position: 115 });
    for (let i = 0; i < 5; i++) pool.advance(2); // 15 - 15 = 0: still inside
    expect(spawned(pool, 0)).toMatchObject({ direction: -1, phase: 0 });
    pool.advance(2); // -3: turns at the start
    expect(spawned(pool, 0)).toMatchObject({ direction: 1, phase: 3 });
  });

  it('turns once in a reverse loop, then wraps', () => {
    const pool = new GrainPool();
    pool.spawn(115, 1, 1, 0, 100, 0, -Infinity, Infinity, loop({ direction: -1 }));
    pool.advance(1);
    expect(spawned(pool, 0)).toMatchObject({ direction: -1, phase: 16 });
    for (let i = 0; i < 17; i++) pool.advance(1);
    expect(spawned(pool, 0)).toMatchObject({ direction: -1, phase: 15 });
  });

  it('wraps without a tail when edge fades are off', () => {
    const pool = new GrainPool();
    pool.spawn(115, 1, 1, 0, 100, 0, -Infinity, Infinity, loop({ edgeFadeLength: 0 }));
    pool.advance(1);
    expect(spawned(pool, 0)).toMatchObject({ phase: 0, tailLength: 0 });
  });
});

describe('spawned grains (grainMix)', () => {
  it('spawns staggered grains with independent stereo pan when grainMix > 0', async () => {
    const sine = Float32Array.from({ length: 48_000 }, (_, i) =>
      Math.sin((2 * Math.PI * 220 * i) / 48_000),
    );
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [sine], durationSeconds: 1 });
    send({ type: 'voice:setLoopEnabled', value: true });
    send({ type: 'voice:setPanDriftEnabled', value: false });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    // Gaps of 5-15 ms against 100 ms grains: several overlap.
    send({ type: 'voice:setGrainSize', value: 0.1 });
    send({ type: 'voice:setGrainDensity', value: 100 });
    send({ type: 'voice:setGrainSpread', value: 0.7 });
    send({ type: 'voice:start', triggerId: 1 });

    const left = new Float32Array(6000);
    const right = new Float32Array(6000);
    processor.process(
      [],
      [[left, right]],
      makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 }),
    );

    expect(processor.voice.grains.spawnedCount).toBeGreaterThanOrEqual(2);
    // Mono source with centered voice pan becomes stereo from per-grain pan offsets.
    let maxStereoDiff = 0;
    for (let i = 0; i < left.length; i++) {
      maxStereoDiff = Math.max(maxStereoDiff, Math.abs(left[i] - right[i]));
    }
    expect(maxStereoDiff).toBeGreaterThan(0.01);
  });

  async function pitchLoopGrains(messages: object[]) {
    const sine = Float32Array.from({ length: 48_000 }, (_, i) =>
      Math.sin((2 * Math.PI * 250 * i) / 48_000),
    );
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [sine], durationSeconds: 1 });
    send({ type: 'voice:setLoopEnabled', value: true });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    for (const message of messages) send(message);
    send({ type: 'voice:start', triggerId: 1 });
    const params = makeParameters({ loopStart: 0, loopEnd: 0.004, loopDurationDriftAmount: 0 });
    const grains: { position: number; pan: number; rateMultiplier: number }[] = [];
    for (let frame = 0; frame < 3000; frame++) {
      processor.process([], [[new Float32Array(1), new Float32Array(1)]], params);
      const pool = processor.voice.grains;
      for (let i = 0; i < pool.size; i++) {
        const grain = pool.grain(i);
        if (grain.kind === SPAWNED_GRAIN) grains.push({ ...grain });
      }
    }
    expect(grains.length).toBeGreaterThan(0);
    return grains;
  }

  it('keeps spawned grains inside the loop region with grain loop on', async () => {
    const LOOP_END = 0.004 * 48_000;
    const looping = await pitchLoopGrains([{ type: 'voice:setGrainLoop', value: true }]);
    for (const { position } of looping) {
      expect(position).toBeGreaterThanOrEqual(0);
      expect(position).toBeLessThanOrEqual(LOOP_END);
    }
    // Off, grains read straight past the loop end, as before.
    const straight = await pitchLoopGrains([]);
    expect(Math.max(...straight.map((g) => g.position))).toBeGreaterThan(LOOP_END);
  });

  it('sets spawned grain pitch, detune and spread', async () => {
    const centered = await pitchLoopGrains([
      { type: 'voice:setGrainPitch', value: 0 },
      { type: 'voice:setGrainDetune', value: 0 },
      { type: 'voice:setGrainSpread', value: 0 },
    ]);
    for (const { pan, rateMultiplier } of centered) {
      expect(Math.abs(pan)).toBe(0);
      expect(rateMultiplier).toBe(1);
    }
    const octaveUp = await pitchLoopGrains([
      { type: 'voice:setGrainPitch', value: 12 },
      { type: 'voice:setGrainDetune', value: 0 },
    ]);
    for (const { rateMultiplier } of octaveUp) {
      expect(rateMultiplier).toBeCloseTo(2, 6);
    }
    // Rolls near the top of the range: pitch, detune and pan combine cleanly.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.995);
    const wide = await pitchLoopGrains([
      { type: 'voice:setGrainPitch', value: -12 },
      { type: 'voice:setGrainDetune', value: 50 },
      { type: 'voice:setGrainSpread', value: 1 },
    ]);
    random.mockRestore();
    for (const { pan, rateMultiplier } of wide) {
      expect(1200 * Math.log2(rateMultiplier)).toBeCloseTo(-1150.5, 6);
      expect(pan).toBeCloseTo(0.99, 6);
    }
  });

  it('lets existing spawned grains finish when grainMix drops back to 0', async () => {
    const source = new Float32Array(48_000).fill(0.5);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send({ type: 'voice:setLoopEnabled', value: true });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    send({ type: 'voice:start', triggerId: 1 });

    const params = makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 });
    processor.process([], [[new Float32Array(4000), new Float32Array(4000)]], params);
    expect(processor.voice.grains.spawnedCount).toBeGreaterThan(0);

    send({ type: 'voice:setGrainMix', value: 0 });
    // After one grain duration (100 ms = 4800 frames), all spawned grains have faded out.
    processor.process([], [[new Float32Array(5000), new Float32Array(5000)]], params);
    expect(processor.voice.grains.spawnedCount).toBe(0);
  });

  it('smoothly returns to normal playback when grainMix drops to 0', async () => {
    const source = new Float32Array(48_000).fill(0.6);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    send({ type: 'voice:setGrainShape', value: 0.5 });
    send({ type: 'voice:setGrainSpread', value: 0 });
    send({ type: 'voice:start', triggerId: 1 });
    const params = makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 });
    const output: number[] = [];
    const block = (frames: number) => {
      const left = new Float32Array(frames);
      processor.process([], [[left, new Float32Array(frames)]], params);
      output.push(...left);
    };
    block(2400); // mid-window: the grain is at full gain
    send({ type: 'voice:setGrainMix', value: 0 });
    block(9600);
    const jumps = output.slice(17).map((value, i) => Math.abs(value - output[i + 16]));
    expect(Math.max(...jumps)).toBeLessThan(0.002);
    expect(output.at(-1)).toBeCloseTo(0.6, 3);
  });

  it('lets a looping grain fade past a loop edge at the trim edge', async () => {
    // Constant audio past the trim end: a grain that reads on past it stays level.
    const source = new Float32Array(48_000).fill(0.5);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    send({ type: 'voice:setGrainSize', value: 0.5 });
    // One grain: the next waits at least 0.5 s, past the end of this render.
    send({ type: 'voice:setGrainDensity', value: 1 });
    send({ type: 'voice:setGrainLoop', value: true });
    send({ type: 'voice:setGrainDetune', value: 0 });
    send({ type: 'voice:setGrainSpread', value: 0 });
    send({ type: 'voice:start', triggerId: 1 });
    const left = new Float32Array(18_000);
    processor.process(
      [],
      [[left, new Float32Array(left.length)]],
      makeParameters({ loopStart: 0, loopEnd: 0.004, trimEnd: 0.004 }),
    );
    // On the grain's flat top, every wrap crossfades within constant audio.
    const flat = left.subarray(6500, 17_500);
    expect(Math.min(...flat)).toBeCloseTo(Math.max(...flat), 6);
  });

  it('waits for spawned grains to finish fading before ending a one-shot note', async () => {
    const source = new Float32Array(48_000).fill(0.5);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send({ type: 'voice:setLoopEnabled', value: false });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    processor.port.postMessage.mockClear();
    send({ type: 'voice:start', triggerId: 7 });

    const endedIds = () =>
      processor.port.postMessage.mock.calls
        .map((call) => call[0] as { type: string; triggerId?: number })
        .filter((msg) => msg.type === 'voice:ended')
        .map((msg) => msg.triggerId);

    // Short 10 ms one-shot: main grain reaches trimEnd while the 100 ms spawned grain is still active.
    const params = makeParameters({ trimStart: 0, trimEnd: 0.01 });
    processor.process([], [[new Float32Array(1000), new Float32Array(1000)]], params);
    expect(processor.voice.grains.mainGrain.active).toBe(false);
    expect(processor.voice.grains.spawnedCount).toBe(1);
    expect(endedIds()).toEqual([]);

    // Once the spawned grain finishes its 100 ms window, the voice ends cleanly.
    processor.process([], [[new Float32Array(5000), new Float32Array(5000)]], params);
    expect(endedIds()).toEqual([7]);
  });

  it('fades reverse spawned grains out at trimStart instead of reading before trim', async () => {
    // Loud audio before trimStart (0.5 s), silence inside [0.5 s, 0.52 s].
    const source = new Float32Array(48_000);
    source.fill(1, 0, 24_000);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send({ type: 'voice:setLoopEnabled', value: false });
    send({ type: 'voice:setPlaybackDirection', playbackDirection: 'reverse' });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    send({ type: 'voice:start', triggerId: 1 });

    const left = new Float32Array(6000);
    const right = new Float32Array(6000);
    processor.process(
      [],
      [[left, right]],
      makeParameters({ trimStart: 0.5, trimEnd: 0.52, loopDurationDriftAmount: 0 }),
    );

    // After the 20 ms trim (960 frames) + the main grain's short edge fade (<= 240 frames),
    // spawned grains continue backward past trimStart for ~75 ms and must remain muted.
    let tailPeak = 0;
    for (let i = 1500; i < left.length; i++) {
      tailPeak = Math.max(tailPeak, Math.abs(left[i]), Math.abs(right[i]));
    }
    expect(tailPeak).toBe(0);
  });

  it('crossfades main grain and spawned grains with grainMix (0 = main grain, 1 = spawned grains only)', async () => {
    const source = new Float32Array(48_000).fill(0.6);
    const run = async (mix: number) => {
      const processor = await startProcessor();
      const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
      send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
      send({ type: 'voice:setGrainMix', value: mix });
      send({ type: 'voice:setGrainSize', value: 0.1 });
      send({ type: 'voice:setGrainDensity', value: 1 });
      send({ type: 'voice:setGrainShape', value: 0 });
      send({ type: 'voice:setGrainSpread', value: 0 });
      send({ type: 'voice:start', triggerId: 1 });
      const left = new Float32Array(6000);
      processor.process(
        [],
        [[left, new Float32Array(left.length)]],
        makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 }),
      );
      return { left, spawnedCount: processor.voice.grains.spawnedCount };
    };

    const dry = await run(0);
    expect(dry.spawnedCount).toBe(0);
    expect(dry.left[2400]).toBeCloseTo(0.6, 4);

    // At grainMix = 1: single 4800-frame box grain sounds at 0.6, then silence once it ends
    // while the main grain is still active (next spawn is at least 0.5 s away).
    const wet = await run(1);
    expect(wet.left[2400]).toBeCloseTo(0.6, 4);
    expect(wet.left[5500]).toBeCloseTo(0, 6);
  });

  it('sets spawn rate from grainDensity independently of grainSize', async () => {
    const source = new Float32Array(48_000).fill(0.5);
    const countAt = async (density: number) => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
      try {
        const processor = await startProcessor();
        const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
        send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
        send({ type: 'voice:setGrainMix', value: 0.5 });
        send({ type: 'voice:setGrainSize', value: 0.5 });
        send({ type: 'voice:setGrainDensity', value: density });
        send({ type: 'voice:start', triggerId: 1 });
        // 0.12 s: gap is exact 1 / density when Math.random() === 0.5.
        processor.process(
          [],
          [[new Float32Array(5760), new Float32Array(5760)]],
          makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 }),
        );
        return processor.voice.grains.spawnedCount;
      } finally {
        random.mockRestore();
      }
    };

    expect(await countAt(10)).toBe(2);
    expect(await countAt(40)).toBe(5);
  });

  it('shapes spawned grain fades from box (0) to full Hann (1)', async () => {
    const source = new Float32Array(48_000).fill(0.6);
    const render = async (shape: number) => {
      const processor = await startProcessor();
      const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
      send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
      send({ type: 'voice:setGrainMix', value: 1 });
      send({ type: 'voice:setGrainSize', value: 0.1 });
      send({ type: 'voice:setGrainDensity', value: 1 });
      send({ type: 'voice:setGrainShape', value: shape });
      send({ type: 'voice:setGrainSpread', value: 0 });
      send({ type: 'voice:start', triggerId: 1 });
      const left = new Float32Array(4800);
      processor.process(
        [],
        [[left, new Float32Array(left.length)]],
        makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 }),
      );
      return left;
    };

    const box = await render(0);
    expect(box[1200]).toBeCloseTo(0.6, 4);
    expect(box[2400]).toBeCloseTo(0.6, 4);

    // Full Hann: half amplitude at 1/4 grain length (level is power-compensated).
    const hann = await render(1);
    expect(hann[1200] / hann[2400]).toBeCloseTo(0.5, 3);
  });

  it('matches the main grain level at grainMix = 1 with fades and spread', async () => {
    // Seeded noise, so grains at different starts and rates don't correlate. Low-passed
    // (~2 kHz), since interpolating between samples dulls white noise.
    let seed = 1;
    let smoothed = 0;
    const noise = Float32Array.from({ length: 96_000 }, () => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
      smoothed += 0.25 * ((seed / 2 ** 32) * 2 - 1 - smoothed);
      return smoothed;
    });
    const power = async (mix: number) => {
      const processor = await startProcessor();
      const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
      send({ type: 'voice:setBuffer', buffer: [noise], durationSeconds: 2 });
      send({ type: 'voice:setLoopEnabled', value: true });
      send({ type: 'voice:setPanDriftEnabled', value: false });
      send({ type: 'voice:setGrainMix', value: mix });
      send({ type: 'voice:setGrainSize', value: 0.1 });
      send({ type: 'voice:setGrainStartRandom', value: 0.1 });
      send({ type: 'voice:setGrainDensity', value: 20 });
      send({ type: 'voice:setGrainShape', value: 0.5 });
      send({ type: 'voice:setGrainDetune', value: 12 });
      send({ type: 'voice:setGrainSpread', value: 0.7 });
      send({ type: 'voice:start', triggerId: 1 });
      const left = new Float32Array(96_000);
      const right = new Float32Array(96_000);
      processor.process(
        [],
        [[left, right]],
        makeParameters({ loopStart: 0, loopEnd: 2, loopDurationDriftAmount: 0 }),
      );
      // Skip the first 0.25 s while grains build up.
      let sum = 0;
      for (let i = 12_000; i < left.length; i++) sum += left[i] ** 2 + right[i] ** 2;
      return sum;
    };

    const dB = 10 * Math.log10((await power(1)) / (await power(0)));
    expect(Math.abs(dB)).toBeLessThan(1.5);
  });

  it('wraps grainStartRandom starts inside the active loop region or trim range', async () => {
    const source = new Float32Array(48_000).fill(0.5);
    const spawnStart = async (loopEnabled: boolean) => {
      // 0 rolls the most negative offset (-half region), pushing the start before regionStart.
      const random = vi.spyOn(Math, 'random').mockReturnValue(0);
      try {
        const processor = await startProcessor();
        const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
        send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
        send({ type: 'voice:setLoopEnabled', value: loopEnabled });
        send({ type: 'voice:setStartFromLoop', value: loopEnabled });
        send({ type: 'voice:setGrainMix', value: 0.5 });
        send({ type: 'voice:setGrainStartRandom', value: 0.5 });
        send({ type: 'voice:start', triggerId: 1 });
        processor.process(
          [],
          [[new Float32Array(1), new Float32Array(1)]],
          makeParameters({
            trimStart: 0.1,
            trimEnd: 0.5,
            loopStart: 0.2,
            loopEnd: 0.4,
            loopDurationDriftAmount: 0,
          }),
        );
        const pool = processor.voice.grains;
        for (let i = 0; i < pool.size; i++) {
          const grain = pool.grain(i);
          if (grain.kind === SPAWNED_GRAIN) return grain.position / 48_000;
        }
        return -1;
      } finally {
        random.mockRestore();
      }
    };

    // Inside the loop [0.2, 0.4], offset is -0.25 * 0.2 = -0.05 -> wraps from 0.2 to 0.35.
    expect(await spawnStart(true)).toBeCloseTo(0.35, 3);
    // Without loop, trim range [0.1, 0.5]: offset is -0.25 * 0.4 = -0.1 -> wraps from 0.1 to 0.4.
    expect(await spawnStart(false)).toBeCloseTo(0.4, 3);
  });

  it('posts an empty voice:grains report before voice:ended when setBuffer replaces a playing voice', async () => {
    const source = new Float32Array(48_000).fill(0.5);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send({ type: 'voice:reportPlayheadPosition', value: true });
    send({ type: 'voice:setGrainMix', value: 0.5 });
    send({ type: 'voice:start', triggerId: 9 });

    const params = makeParameters({ loopStart: 0, loopEnd: 0.5, loopDurationDriftAmount: 0 });
    processor.process([], [[new Float32Array(128), new Float32Array(128)]], params);
    const posted = () =>
      processor.port.postMessage.mock.calls.map(
        (call) => call[0] as { type: string; grains?: unknown[]; triggerId?: number },
      );
    expect(posted().some((m) => m.type === 'voice:grains' && (m.grains?.length ?? 0) > 0)).toBe(
      true,
    );

    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    const events = posted().filter((m) => m.type === 'voice:grains' || m.type === 'voice:ended');
    expect(events.slice(-2)).toEqual([
      { type: 'voice:grains', grains: [], triggerId: 9, voice: 0 },
      { type: 'voice:ended', triggerId: 9, voice: 0 },
    ]);
  });
});

describe('loop jump crossfade', () => {
  it('continues the source past the loop end, then settles on the loop start', async () => {
    // Ramp 0..1 across the buffer: wrapping to the start produces a large jump.
    const ramp = Float32Array.from({ length: 48_000 }, (_, i) => i / 48_000);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [ramp], durationSeconds: 1 });
    send({ type: 'voice:start', triggerId: 1 });
    const output = new Float32Array(7000);
    processor.process([], [[output]], makeParameters({ loopEnd: 0.125 }));

    const jumps = output.slice(1).map((value, i) => Math.abs(value - output[i]));
    // No single-frame change anywhere near the 0.125 jump
    expect(Math.max(...jumps)).toBeLessThan(0.01);
    // After the fade, playback reads the loop start again
    expect(output[6000 + 300]).toBeCloseTo(300 / 48_000, 4);
  });

  it.each([
    {
      name: 'reverse wrap',
      message: { type: 'voice:setPlaybackDirection', playbackDirection: 'reverse' },
    },
    { name: 'ping-pong turn', message: { type: 'voice:setLoopPingPong', value: true } },
  ])('holds the first sample when reading before the buffer on a $name', async ({ message }) => {
    const source = new Float32Array(48_000).fill(1);
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
    send(message);
    send({ type: 'voice:start', triggerId: 1 });
    const output = new Float32Array(6000);
    processor.process(
      [],
      [[output]],
      makeParameters({ trimEnd: 2000 / 48_000, loopEnd: 2000 / 48_000 }),
    );

    // A constant source stays constant through the crossfade
    expect(Math.min(...output.subarray(16))).toBeCloseTo(1, 4);
  });

  it('uses the read rate for loop-move fades during period stretch', async () => {
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({
      type: 'voice:setBuffer',
      buffer: [new Float32Array(48_000).fill(0.5)],
      durationSeconds: 1,
    });
    send({
      type: 'voice:setPitchPeriods',
      periods: new Float32Array(101).fill(96),
      hopSamples: 480,
    });
    send({ type: 'voice:setTimestretchMode', value: 'period' });
    send({ type: 'voice:start', triggerId: 1 });

    // Enter a 6000-sample (0.125 s) time loop, then move it at playback rate 2.
    const initial = makeParameters({ playbackRate: 2, loopStart: 0, loopEnd: 0.125 });
    processor.process([], [[new Float32Array(100)]], initial);

    // Same length (0.125 s), moved start: wraps when the playhead reaches 6000.
    const moved = makeParameters({ playbackRate: 2, loopStart: 0.25, loopEnd: 0.375 });
    processor.process([], [[new Float32Array(5901)]], moved);
    expect(processor.voice.grains.outgoingCount).toBe(1);

    // 20 ms at 48 kHz = 960 output frames (1920 source samples at rate 2): still active halfway.
    processor.process([], [[new Float32Array(480)]], moved);
    expect(processor.voice.grains.outgoingCount).toBe(1);

    processor.process([], [[new Float32Array(480)]], moved);
    expect(processor.voice.grains.outgoingCount).toBe(0);
  });
});

// Covers LOOP_TURN_CROSSFADE; expected to fail with it off.
describe('loop turn crossfade', () => {
  it.each([0.5, 1, 1.5, 2])(
    'keeps the slope through a turn at buffer zero at rate %s',
    async (rate) => {
      // A nonzero offset and fractional reads exercise reflection around the first sample.
      const source = Float32Array.from(
        { length: 48_000 },
        (_, i) => 0.15 + 0.2 * Math.sin((2 * Math.PI * 220.3 * i) / 48_000),
      );
      const processor = await startProcessor();
      const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
      send({ type: 'voice:setBuffer', buffer: [source], durationSeconds: 1 });
      send({ type: 'voice:setLoopPingPong', value: true });
      send({ type: 'voice:start', triggerId: 1 });
      const output = new Float32Array(40_000);
      processor.process(
        [],
        [[output]],
        makeParameters({
          playbackRate: rate,
          loopStart: 0,
          loopEnd: 0.1,
          loopDurationDriftAmount: 0,
        }),
      );
      // First turn at the loop end, then back at buffer zero
      const turn = Math.ceil(9600 / rate) * 2;
      let curvature = 0;
      for (let i = turn - 4; i < turn + Math.ceil(256 / rate) + 4; i++) {
        curvature = Math.max(curvature, Math.abs(output[i] - 2 * output[i - 1] + output[i - 2]));
      }
      expect(curvature).toBeLessThan(0.002 * rate);
    },
  );

  it('rounds off the slope reversal of a ping-pong turn', async () => {
    const sine = Float32Array.from({ length: 48_000 }, (_, i) =>
      Math.sin((2 * Math.PI * 220.3 * i) / 48_000),
    );
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setBuffer', buffer: [sine], durationSeconds: 1 });
    send({ type: 'voice:setLoopPingPong', value: true });
    send({ type: 'voice:start', triggerId: 1 });
    const output = new Float32Array(20_000);
    processor.process(
      [],
      [[output]],
      makeParameters({ loopStart: 0.1, loopEnd: 0.2, loopDurationDriftAmount: 0 }),
    );

    // Second difference: a bare turn reverses the slope in one frame (~0.056 here)
    // Measure loop turns after the opening ramp.
    const settled = output.subarray(16);
    const curvature = settled
      .slice(2)
      .map((value, i) => Math.abs(value - 2 * settled[i + 1] + settled[i]));
    expect(Math.max(...curvature)).toBeLessThan(0.01);
  });
});
