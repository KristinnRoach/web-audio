import { expect, it, vi } from 'vite-plus/test';
import { setupProcessorGlobals, type TestProcessor } from './range-test-helpers';

setupProcessorGlobals();

it('warms up rendering once, silently, before the first processor is ready', async () => {
  const { SamplePlayerVoice } = await import('../engine/sample-player-voice.js');
  const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
  const render = vi.spyOn(SamplePlayerVoice.prototype, 'render');

  const first = new SamplePlayerProcessor({ processorOptions: { voiceCount: 2 } });
  const warmUpBlocks = render.mock.calls.length;
  expect(warmUpBlocks).toBeGreaterThan(0);
  // The warm-up voice is not one of the player's, and reports nothing.
  expect(first.voiceSlots.map(({ voice }) => voice)).not.toContain(render.mock.contexts[0]);
  const { port } = first as unknown as TestProcessor;
  expect(port.postMessage.mock.calls).toEqual([[{ type: 'initialized' }]]);
  expect(render.mock.invocationCallOrder.at(-1)).toBeLessThan(
    port.postMessage.mock.invocationCallOrder[0],
  );

  // A second player must not stall one that is already sounding.
  new SamplePlayerProcessor();
  expect(render).toHaveBeenCalledTimes(warmUpBlocks);
});
