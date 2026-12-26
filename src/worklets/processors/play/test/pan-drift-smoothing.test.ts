import { expect, it } from 'vite-plus/test';
import {
  makeParameters,
  setupProcessorGlobals,
  startProcessor,
  TEST_SAMPLE_RATE as SR,
} from './range-test-helpers';

setupProcessorGlobals();

it('glides audio-rate pan drift without jumps in channel balance', async () => {
  const processor = await startProcessor();
  processor.port.onmessage?.({
    data: {
      type: 'voice:setBuffer',
      buffer: [new Float32Array(SR).fill(0.5)],
      durationSeconds: 1,
    },
  } as MessageEvent);
  processor.port.onmessage?.({ data: { type: 'voice:start' } } as MessageEvent);

  const parameters = makeParameters({ loopEnd: 0.005, loopDurationDriftAmount: 1 });
  const left = new Float32Array(1);
  const right = new Float32Array(1);
  let previousBalance = 0;
  let maxBalance = 0;
  let maxJump = 0;
  for (let frame = 0; frame < SR; frame++) {
    processor.process([], [[left.fill(0), right.fill(0)]], parameters);
    const balance = left[0] - right[0];
    maxBalance = Math.max(maxBalance, Math.abs(balance));
    maxJump = Math.max(maxJump, Math.abs(balance - previousBalance));
    previousBalance = balance;
  }

  expect(maxBalance).toBeGreaterThan(0.1);
  expect(maxJump).toBeLessThan(0.005);
});
