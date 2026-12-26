import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

class FakeNode {
  gain = {};
  connect = vi.fn();
  disconnect = vi.fn();
}

beforeEach(() => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class {});
  vi.stubGlobal('GainNode', FakeNode);
});
afterEach(() => vi.unstubAllGlobals());

const context = { currentTime: 0, sampleRate: 48000 } as unknown as AudioContext;

it('rejects duplicate nodes', async () => {
  const { VoiceEffects } = await import('./VoiceEffects');
  expect(() => new VoiceEffects(context, {} as AudioWorkletNode, 0, ['lpf', 'lpf'])).toThrow(
    'Voice signal chain cannot contain duplicate nodes',
  );
});

it('unregisters itself when wiring fails', async () => {
  const { VoiceEffects } = await import('./VoiceEffects');
  const { getNodesByType } = await import('../../node-store');
  const before = getNodesByType('sample-voice').length;
  const worklet = {
    connect() {
      throw new Error('no such output');
    },
  };
  expect(() => new VoiceEffects(context, worklet as never, 0, ['lpf'])).toThrow('no such output');
  expect(getNodesByType('sample-voice')).toHaveLength(before);
});

it('wires its processor output as a passthrough to out', async () => {
  const { VoiceEffects } = await import('./VoiceEffects');
  const worklet = { connect: vi.fn() };
  const voice = new VoiceEffects(context, worklet as never, 1, ['am', 'feedback', 'lpf']);
  const stages = voice.getGainStages();
  expect(Object.keys(stages)).toEqual(['worklet', 'out']);
  expect(worklet.connect.mock.calls).toEqual([[stages.worklet, 1]]);
  expect((stages.worklet as unknown as FakeNode).connect.mock.calls).toEqual([[stages.out]]);
});
