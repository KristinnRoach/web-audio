import { expect, it } from 'vite-plus/test';
import { initProcessors } from '@/worklets/init-processors';
import { createInstrumentBus } from './createInstrumentBus';

const renderQuietTone = async (distortion: number) => {
  const context = new OfflineAudioContext(1, 24000, 48000);
  await initProcessors(context);
  const bus = await createInstrumentBus(context);
  bus.setDistortionMacro(distortion);
  const tone = new OscillatorNode(context, { frequency: 1000 });
  const level = new GainNode(context, { gain: 0.01 });
  tone.connect(level).connect(bus.input);
  bus.connect(context.destination);
  tone.start();

  const rendered = await context.startRendering();
  bus.dispose();

  // Skip the start, where the distortion params are still gliding.
  const settled = rendered.getChannelData(0).subarray(12000);
  return Math.sqrt(settled.reduce((sum, s) => sum + s * s, 0) / settled.length);
};

// Sample noise and reverb tails are this quiet. Full distortion used to raise them ~14 dB.
it('keeps quiet sound from rising more than 10 dB at full distortion', async () => {
  const clean = await renderQuietTone(0);
  const distorted = await renderQuietTone(1);

  const riseDb = 20 * Math.log10(distorted / clean);
  expect(riseDb).toBeGreaterThan(3);
  expect(riseDb).toBeLessThan(10);
});
