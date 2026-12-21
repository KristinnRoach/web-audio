import { describe, expect, it } from 'vite-plus/test';
import { PitchLoopGlide } from '../engine/pitch-loop-glide.js';
import {
  makeParameters,
  setupProcessorGlobals,
  startProcessor,
  TEST_SAMPLE_RATE,
} from './range-test-helpers';

setupProcessorGlobals();

describe('PitchLoopGlide', () => {
  it('glides pitch loop length in log space and settles within 1.5 s at 0.125 s', () => {
    const glide = new PitchLoopGlide(TEST_SAMPLE_RATE, 0.125, 0);
    expect(glide.glideLength(200, 48000, true)).toBe(200);
    expect(glide.lengthGliding).toBe(false);

    // 1-octave jump down in frequency (200 -> 400 samples)
    let length = 200;
    let frames = 0;
    do {
      length = glide.glideLength(400, 48000, true);
      frames++;
    } while (glide.lengthGliding && frames < TEST_SAMPLE_RATE * 2);

    expect(glide.lengthGliding).toBe(false);
    expect(length).toBe(400);
    // ~1.11 s at 1e-4 log snap (was ~3.4 s at 1e-12).
    expect(frames).toBeLessThan(TEST_SAMPLE_RATE * 1.5);
  });

  it('clamps glide state to trimLength so narrow trim cannot hide an imaginary glide', () => {
    const glide = new PitchLoopGlide(TEST_SAMPLE_RATE, 0.125, 0);
    glide.glideLength(800, 48000, true);
    // Trim shrinks to 200 samples while target is 400: clamped immediately to 200.
    expect(glide.glideLength(400, 200, true)).toBe(200);
    expect(glide.lengthGliding).toBe(false);
    // Widening trim back to 48000 glides upward from 200 -> 400 instead of jumping.
    const widened = glide.glideLength(400, 48000, true);
    expect(widened).toBeGreaterThan(200);
    expect(widened).toBeLessThan(210);
    expect(glide.lengthGliding).toBe(true);
  });

  it('skips gliding when looping is off', () => {
    const glide = new PitchLoopGlide(TEST_SAMPLE_RATE, 0.125, 0.05);
    glide.glideLength(200, 48000, false);
    expect(glide.glideLength(400, 48000, false)).toBe(400);
    expect(glide.lengthGliding).toBe(false);
    glide.glidePosition(100, 0, 47600, false, true);
    expect(glide.glidePosition(500, 0, 47600, false, true)).toBe(500);
    expect(glide.positionGliding).toBe(false);
  });

  it('starts neutral (immediate) and ignores invalid glide times', () => {
    const glide = new PitchLoopGlide(TEST_SAMPLE_RATE);
    expect(glide.glidesLength).toBe(false);
    glide.glideLength(200, 48000, true);
    expect(glide.glideLength(400, 48000, true)).toBe(400);

    glide.setLengthGlide(0.05);
    glide.setPositionGlide(0.05);
    for (const bad of [NaN, Infinity, -Infinity, -0.1]) {
      glide.setLengthGlide(bad);
      glide.setPositionGlide(bad);
    }
    expect(glide.glidesLength).toBe(true);
    glide.glideLength(200, 48000, true);
    const nextLength = glide.glideLength(400, 48000, true);
    expect(nextLength).toBeGreaterThan(200);
    expect(nextLength).toBeLessThan(400);

    glide.glidePosition(100, 0, 47600, true, true);
    const nextStart = glide.glidePosition(500, 0, 47600, true, true);
    expect(nextStart).toBeGreaterThan(100);
    expect(nextStart).toBeLessThan(500);
  });
});

describe('continuous pitch-loop glide across quantization and boundary', () => {
  const send = (processor: Awaited<ReturnType<typeof startProcessor>>, data: object) =>
    processor.port.onmessage?.({ data } as MessageEvent);

  const windowOf = (processor: Awaited<ReturnType<typeof startProcessor>>) =>
    (processor.voice as typeof processor.voice & { loopRegion: { start: number; length: number } })
      .loopRegion;

  it('glides unquantized pitch loop length changes when loopLengthGlide > 0', async () => {
    const processor = await startProcessor(); // no loopQuantizePeriods
    send(processor, { type: 'voice:setLoopLengthGlide', value: 0.05 });
    processor.process(
      [],
      [[new Float32Array(1)]],
      makeParameters({ loopStart: 0, loopEnd: 0.004 }),
    );
    // Past the 0.004 s wrap so the playhead picks up the glide toward 0.008 s.
    processor.process(
      [],
      [[new Float32Array(256)]],
      makeParameters({ loopStart: 0, loopEnd: 0.008 }),
    );
    const seconds = windowOf(processor).length / TEST_SAMPLE_RATE;
    expect(seconds).toBeGreaterThan(0.004);
    expect(seconds).toBeLessThan(0.008);
  });

  it('glides unquantized pitch loop position changes when loopPositionGlide > 0', async () => {
    const processor = await startProcessor(); // no loopQuantizePeriods
    send(processor, { type: 'voice:setLoopLengthGlide', value: 0 });
    send(processor, { type: 'voice:setLoopPositionGlide', value: 0.05 });
    processor.process(
      [],
      [[new Float32Array(1)]],
      makeParameters({ loopStart: 0, loopEnd: 0.004 }),
    );
    processor.process(
      [],
      [[new Float32Array(256)]],
      makeParameters({ loopStart: 0.1, loopEnd: 0.104 }),
    );
    const startSeconds = windowOf(processor).start / TEST_SAMPLE_RATE;
    expect(startSeconds).toBeGreaterThan(0);
    expect(startSeconds).toBeLessThan(0.1);
  });

  it('glides smoothly when crossing from a time loop into a pitch loop', async () => {
    const processor = await startProcessor();
    send(processor, { type: 'voice:setLoopLengthGlide', value: 0.05 });
    // Start in a 50 ms time loop (above default ~31 ms pitchCutoff).
    processor.process(
      [],
      [[new Float32Array(128)]],
      makeParameters({ loopStart: 0, loopEnd: 0.05 }),
    );
    expect(windowOf(processor).length / TEST_SAMPLE_RATE).toBeCloseTo(0.05, 4);

    // Cross into a 10 ms pitch loop: glides down from 50 ms instead of snapping to 10 ms.
    // The 50 ms loop finishes first. The wrap picks up the glide in progress.
    processor.process(
      [],
      [[new Float32Array(128)]],
      makeParameters({ loopStart: 0, loopEnd: 0.01 }),
    );
    expect(windowOf(processor).length / TEST_SAMPLE_RATE).toBeCloseTo(0.05, 4);
    processor.process(
      [],
      [[new Float32Array(0.05 * TEST_SAMPLE_RATE)]],
      makeParameters({ loopStart: 0, loopEnd: 0.01 }),
    );
    const midSeconds = windowOf(processor).length / TEST_SAMPLE_RATE;
    expect(midSeconds).toBeGreaterThan(0.015);
    expect(midSeconds).toBeLessThan(0.05);

    // After enough time, converges to 10 ms.
    processor.process(
      [],
      [[new Float32Array(TEST_SAMPLE_RATE)]],
      makeParameters({ loopStart: 0, loopEnd: 0.01 }),
    );
    expect(windowOf(processor).length / TEST_SAMPLE_RATE).toBeCloseTo(0.01, 4);
  });

  describe('shrink only while the length glides', () => {
    const LOOP = 0.02; // 960 samples, a pitch loop
    async function glidingDown(extra: object = {}) {
      const processor = await startProcessor();
      send(processor, { type: 'voice:setLoopLengthGlide', value: 0.05 });
      processor.process([], [[new Float32Array(1)]], makeParameters({ loopEnd: LOOP }));
      // Before the wrap, a shorter loop starts a downward glide.
      processor.process(
        [],
        [[new Float32Array(400)]],
        makeParameters({ loopEnd: 0.005, ...extra }),
      );
      return processor;
    }

    it('applies a downward glide at the next wrap', async () => {
      const processor = await glidingDown();
      expect(windowOf(processor).length / TEST_SAMPLE_RATE).toBeCloseTo(LOOP, 6);
      processor.process([], [[new Float32Array(600)]], makeParameters({ loopEnd: 0.005 }));
      const seconds = windowOf(processor).length / TEST_SAMPLE_RATE;
      expect(seconds).toBeGreaterThan(0.005);
      expect(seconds).toBeLessThan(LOOP);
    });

    it('applies a shorter trim immediately during glide', async () => {
      const processor = await glidingDown({ trimEnd: 0.01 });
      const { start, length } = windowOf(processor);
      expect(start + length).toBeLessThanOrEqual(0.01 * TEST_SAMPLE_RATE);
    });

    it('applies a negative loopEnd envelope immediately during glide', async () => {
      const processor = await startProcessor();
      send(processor, { type: 'voice:setLoopLengthGlide', value: 0.5 });
      send(processor, {
        type: 'voice:setEnvelope',
        target: 'loopEnd',
        value: {
          base: 0,
          depth: -0.01,
          shape: {
            mode: { type: 'once' },
            sustainPoint: 1,
            releasePoint: 1,
            points: [
              { time: 0, value: 0 },
              { time: 0.005, value: 1 },
              { time: 0.1, value: 1 },
            ],
          },
        },
      });
      send(processor, { type: 'voice:start' });
      processor.process([], [[new Float32Array(1)]], makeParameters({ loopEnd: LOOP }));
      // A slow downward glide is under way while the envelope pulls the end in.
      processor.process([], [[new Float32Array(400)]], makeParameters({ loopEnd: 0.015 }));
      expect(windowOf(processor).length / TEST_SAMPLE_RATE).toBeCloseTo(LOOP - 0.01, 3);
    });
  });

  it('responds mid-block to an a-rate drop from a long time loop into a pitch loop', async () => {
    const processor = await startProcessor();
    send(processor, { type: 'voice:setLoopLengthGlide', value: 0 });
    processor.process([], [[new Float32Array(1)]], makeParameters({ loopStart: 0, loopEnd: 0.5 }));
    const params = makeParameters({ loopStart: 0, loopEnd: 0.5 });
    // First half stays a 0.5 s time loop (> 2 * pitchCutoff); second half drops to a 4 ms pitch loop.
    params.loopEnd = Float32Array.from({ length: 128 }, (_, i) => (i < 64 ? 0.5 : 0.004));
    processor.process([], [[new Float32Array(128)]], params);
    expect(windowOf(processor).length / TEST_SAMPLE_RATE).toBeCloseTo(0.004, 4);
  });

  it('does not treat a length glide pinned at trimEnd as a loop move crossfade storm', async () => {
    const processor = await startProcessor([], [0.004, 0.008]);
    Object.assign(processor.voice, { enableEdgeFades: true });
    send(processor, { type: 'voice:setStartFromLoop', value: true });
    send(processor, { type: 'voice:setLoopLengthGlide', value: 0.05 });
    send(processor, { type: 'voice:start' });

    // Start pinned at trimEnd = 0.5 s with length 4 ms.
    processor.process(
      [],
      [[new Float32Array(64)]],
      makeParameters({ trimEnd: 0.5, loopStart: 0.496, loopEnd: 0.5 }),
    );
    // Widen loopEnd past trimEnd so trim clamps start leftward as length glides 4 ms -> 8 ms.
    // Wrap fades should stay short (not 20 ms move fades that saturate MAX_OUTGOING_GRAINS).
    let maxOutgoing = 0;
    for (let i = 0; i < 1200; i++) {
      processor.process(
        [],
        [[new Float32Array(1)]],
        makeParameters({ trimEnd: 0.5, loopStart: 0.496, loopEnd: 0.504 }),
      );
      maxOutgoing = Math.max(maxOutgoing, processor.voice.grains.outgoingCount);
    }
    // A normal wrap fade is <= regionLength / 4, so at most 1 outgoing grain is active at once.
    expect(maxOutgoing).toBeLessThanOrEqual(1);
  });

  it('applies loopEnd envelope without loopLengthGlide lag or breaking position glide', async () => {
    const processor = await startProcessor([], [0.004, 0.008]);
    send(processor, { type: 'voice:setLoopLengthGlide', value: 0.5 }); // slow base glide
    send(processor, { type: 'voice:setLoopPositionGlide', value: 0.05 });
    send(processor, {
      type: 'voice:setEnvelope',
      target: 'loopEnd',
      value: {
        base: 0,
        depth: 0.004,
        shape: {
          mode: { type: 'once' },
          sustainPoint: 1,
          releasePoint: 1,
          points: [
            { time: 0, value: 0 },
            { time: 0.005, value: 1 },
            { time: 0.1, value: 1 },
          ],
        },
      },
    });
    send(processor, { type: 'voice:start' });

    // Enter the 4 ms loop, then let the 5 ms envelope reach peak while moving position.
    processor.process(
      [],
      [[new Float32Array(1)]],
      makeParameters({ loopStart: 0, loopEnd: 0.004 }),
    );
    processor.process(
      [],
      [[new Float32Array(600)]], // ~12.5 ms: well past 5 ms envelope attack, tiny fraction of 500 ms glide
      makeParameters({ loopStart: 0.1, loopEnd: 0.104 }),
    );
    const { start, length } = windowOf(processor);
    // Envelope added +4 ms on top of the 4 ms base without waiting on the 500 ms length glide.
    expect(length / TEST_SAMPLE_RATE).toBeCloseTo(0.008, 3);
    // Position glide kept gliding instead of snapping to 0.1 s while the envelope moved.
    expect(start / TEST_SAMPLE_RATE).toBeGreaterThan(0);
    expect(start / TEST_SAMPLE_RATE).toBeLessThan(0.1);
  });
});
