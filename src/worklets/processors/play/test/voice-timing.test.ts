/// <reference types="node" />

import { performance } from 'node:perf_hooks';
import { expect, it, vi } from 'vite-plus/test';
import { setupProcessorGlobals, TEST_SAMPLE_RATE } from './range-test-helpers';
import { createRenderScenario, QUANTUM, renderScenarios } from './render-scenarios';

setupProcessorGlobals();

const interpolation = process.env.SAMPLE_PLAYER_INTERPOLATION ?? 'hermite';
// Set to time all four audio-thread envelopes, loop-synced so they also restart on wraps.
const envelopes = !!process.env.SAMPLE_PLAYER_ENVELOPES;
// Set to time per-voice HPF + LPF filters active on every voice.
const filters = !!process.env.SAMPLE_PLAYER_FILTERS;
// Set to time per-voice harmonic feedback active on every voice.
const feedback = !!process.env.SAMPLE_PLAYER_FEEDBACK;
// Set to time per-voice AM active on every voice.
const am = !!process.env.SAMPLE_PLAYER_AM;
const loopShape = {
  points: [
    { time: 0, value: 0 },
    { time: 0.25, value: 1, tension: 4 },
    { time: 1, value: 0 },
  ],
  mode: { type: 'loop' },
  sustainPoint: 0,
  releasePoint: 1,
};

it.skipIf(!process.env.SAMPLE_PLAYER_TIMING).each(renderScenarios)(
  'times 16 voices: %s',
  async (scenario) => {
    const voices = await Promise.all(
      Array.from({ length: 16 }, (_, i) => createRenderScenario(scenario, i)),
    );
    const chain = [
      ...(am ? ['am'] : []),
      ...(filters ? ['hpf'] : []),
      ...(feedback ? ['feedback'] : []),
      ...(filters ? ['lpf'] : []),
    ];
    for (const { processor } of voices) {
      processor.port.onmessage?.({
        data: { type: 'voice:setInterpolation', value: interpolation },
      } as MessageEvent);
      if (chain.length > 0) {
        processor.port.onmessage?.({
          data: { type: 'voice:setEffectChain', value: chain },
        } as MessageEvent);
      }
      if (filters) {
        processor.port.onmessage?.({
          data: { type: 'voice:setHpfCutoff', value: 40, smoothingTime: 0 },
        } as MessageEvent);
        processor.port.onmessage?.({
          data: { type: 'voice:setLpfCutoff', value: 4000, smoothingTime: 0 },
        } as MessageEvent);
      }
      if (feedback) {
        processor.port.onmessage?.({
          data: { type: 'voice:setFeedbackAmount', value: 0.6 },
        } as MessageEvent);
        processor.port.onmessage?.({
          data: { type: 'voice:setFeedbackDecay', value: 0.5 },
        } as MessageEvent);
        processor.port.onmessage?.({
          data: { type: 'voice:setFeedbackLowpassCutoff', value: 6000, smoothingTime: 0 },
        } as MessageEvent);
        processor.port.onmessage?.({
          data: { type: 'voice:setFeedbackPitchScale', value: 1, smoothingTime: 0 },
        } as MessageEvent);
      }
      if (am) {
        processor.port.onmessage?.({
          data: { type: 'voice:setAmWaveform', value: 'pulse' },
        } as MessageEvent);
        processor.port.onmessage?.({
          data: { type: 'voice:setAmOctaveOffset', value: 1, smoothingTime: 0 },
        } as MessageEvent);
        processor.port.onmessage?.({
          data: { type: 'voice:setAmDepth', value: 0.7, smoothingTime: 0 },
        } as MessageEvent);
      }
      if (!envelopes) continue;
      for (const target of ['gain', 'detune', 'pan', 'filter']) {
        processor.port.onmessage?.({
          data: { type: 'voice:setEnvelope', target, value: { shape: loopShape, loopSync: true } },
        } as MessageEvent);
      }
    }
    // Do not time mock call recording or retain messages from thousands of cycles.
    for (const { processor } of voices) Object.assign(processor.port, { postMessage() {} });
    const times: number[] = [];
    const budgetMs = (QUANTUM / TEST_SAMPLE_RATE) * 1000;
    for (let block = 0; block < 600; block++) {
      // Restart before the non-looping stretch source ends, outside the timed region.
      if (block % 100 === 0) {
        for (const { processor } of voices)
          processor.port.onmessage?.({ data: { type: 'voice:start' } } as MessageEvent);
      }
      vi.stubGlobal('currentFrame', block * QUANTUM);
      vi.stubGlobal('currentTime', (block * QUANTUM) / TEST_SAMPLE_RATE);
      const start = performance.now();
      for (const voice of voices) voice.render(block % 100);
      const elapsed = performance.now() - start;
      if (block >= 100) times.push(elapsed);
    }
    times.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        scenario,
        interpolation,
        envelopes,
        filters,
        feedback,
        am,
        voices: 16,
        sampleRate: TEST_SAMPLE_RATE,
        quantum: QUANTUM,
        budgetMs,
        p50Ms: times[250],
        p95Ms: times[475],
        maxMs: times.at(-1),
        overBudget: times.filter((ms) => ms > budgetMs).length,
        blocks: times.length,
      }),
    );
    expect(voices.every(({ output }) => output[0][0].some((sample) => sample !== 0))).toBe(true);
  },
);
