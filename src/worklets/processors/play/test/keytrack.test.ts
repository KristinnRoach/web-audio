import { describe, expect, it } from 'vite-plus/test';
import {
  makeParameters,
  render,
  setupProcessorGlobals,
  TEST_SAMPLE_RATE,
  startProcessor,
} from './range-test-helpers';

describe('loop keytracking', () => {
  setupProcessorGlobals();

  async function loopLengthSamples({
    detune = 0,
    playbackRate = 2,
    depth = 1,
    stretched = false,
  } = {}) {
    const processor = await startProcessor();
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    send({ type: 'voice:setKeytrackLoopAmount', value: depth });
    if (stretched) {
      send({
        type: 'voice:setPitchPeriods',
        periods: new Float32Array(101).fill(100),
        hopSamples: 480,
      });
      send({ type: 'voice:setTimestretchMode', value: 'period' });
    }
    render(processor, makeParameters({ loopStart: 0.25, loopEnd: 0.5, playbackRate, detune }), 128);
    const loop = processor.port.postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === 'loop:range')
      .at(-1);
    return (loop.loopEnd - loop.loopStart) * TEST_SAMPLE_RATE;
  }

  it('follows pitch modulation and ignores playback direction', async () => {
    expect(await loopLengthSamples()).toBeCloseTo(24000, 6);
    expect(await loopLengthSamples({ detune: -1200 })).toBeCloseTo(12000, 6);
    expect(await loopLengthSamples({ playbackRate: -2 })).toBeCloseTo(24000, 6);
  });

  it.each([
    { playbackRate: 2, depth: 0, stretched: false, expected: 12000 },
    { playbackRate: 2, depth: 0.5, stretched: false, expected: 16970 },
    { playbackRate: 0.5, depth: 1, stretched: false, expected: 6000 },
    { playbackRate: 2, depth: 0.5, stretched: true, expected: 8485 },
    { playbackRate: 2, depth: 1, stretched: true, expected: 6000 },
    { playbackRate: 0.5, depth: 1, stretched: true, expected: 24000 },
    { playbackRate: 1 / 65536, depth: 1, stretched: false, expected: 1 },
  ])('resolves loop keytracking in whole samples: %j', async ({ expected, ...options }) => {
    expect(await loopLengthSamples(options)).toBeCloseTo(expected, 6);
  });
});
