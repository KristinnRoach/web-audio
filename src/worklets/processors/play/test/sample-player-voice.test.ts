import { describe, expect, it, vi } from 'vite-plus/test';
import { SamplePlayerVoice } from '../engine/sample-player-voice.js';
import { makeParameters } from './range-test-helpers';

const SR = 48_000;
const QUANTUM = 128;

// Deliberately without setupProcessorGlobals: any AudioWorklet global read throws here.
it('renders from injected time, randomness and message sink', () => {
  const postMessage = vi.fn();
  const random = vi.fn(() => 0.75);
  const voice = new SamplePlayerVoice({ sampleRate: SR, random, postMessage });
  const parameters = makeParameters({ loopEnd: 1024 / SR, loopDurationDriftAmount: 0.01 });

  voice.reportIdle(parameters, 0); // no source yet
  expect(postMessage).not.toHaveBeenCalled();

  voice.setBuffer([Float32Array.from({ length: SR }, (_, i) => Math.sin(i / 10))]);
  voice.reportIdle(parameters, 0);
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'loop:range', idle: true }),
  );

  voice.loopEnabled = true;
  const startFrame = QUANTUM * 2 + 10;
  voice.start(7, startFrame / SR);
  expect(voice.canRender).toBe(true);

  const output = new Float32Array(QUANTUM);
  for (let block = 0; block < 2; block++) {
    voice.render([output], parameters, block * QUANTUM, (block * QUANTUM) / SR);
  }
  expect(output.every((value) => value === 0)).toBe(true);
  expect(random).not.toHaveBeenCalled();

  voice.render([output], parameters, 2 * QUANTUM, (2 * QUANTUM) / SR);
  expect(output.some((value) => value !== 0)).toBe(true);
  expect(random).toHaveBeenCalled();
});

it.each([null, [new Float32Array(256)]])(
  'releases all reader samples on buffer change',
  (replacement) => {
    const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage() {} });
    const samples = new Float32Array(256);
    voice.setBuffer([samples]);
    voice.start(1, 0);
    voice.render([new Float32Array(16)], makeParameters(), 0, 0);
    expect(voice.mixInputs[0].source.samples).toBe(samples);
    // Include inactive mix inputs that will not necessarily be reused by the next sample.
    for (const input of voice.mixInputs) input.source.samples = samples;
    voice.setBuffer(replacement);
    expect(voice.mixInputs.every((input) => input.source.samples === null)).toBe(true);
  },
);

it('keeps a moved pitch loop eligible for legato with timestretch off', () => {
  const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage() {} });
  voice.setBuffer([new Float32Array(SR)]);
  voice.loopEnabled = true;
  voice.enableEdgeFades = false;
  voice.start(1, 0);
  voice.render([new Float32Array(QUANTUM)], makeParameters({ loopEnd: 0.004 }), 0, 0);
  expect(voice.isInPitchLoop).toBe(true);

  const moved = makeParameters({ loopStart: 0.25, loopEnd: 0.254 });
  voice.render([new Float32Array(1)], moved, QUANTUM, QUANTUM / SR);
  expect(voice.isInPitchLoop).toBe(true);
});

describe('host stop', () => {
  const STOP_FRAME = 200;
  const FADE = 64;

  function playing() {
    const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage() {} });
    voice.setBuffer([new Float32Array(SR).fill(0.5)]);
    voice.start(1, 0);
    return voice;
  }

  function renderBlocks(voice: SamplePlayerVoice, blocks: number) {
    const output = new Float32Array(blocks * QUANTUM);
    for (let block = 0; block < blocks; block++) {
      if (!voice.canRender) break;
      const frame = block * QUANTUM;
      voice.render([output.subarray(frame, frame + QUANTUM)], makeParameters(), frame, frame / SR);
    }
    return output;
  }

  it('fades from the scheduled frame, then ends', () => {
    const voice = playing();
    voice.stop(STOP_FRAME / SR);
    const output = renderBlocks(voice, 3);
    const full = output[16];

    expect(output[STOP_FRAME - 1]).toBe(full);
    expect(output[STOP_FRAME]).toBeCloseTo(full * (1 - 1 / FADE), 6);
    expect(output[STOP_FRAME + FADE - 2]).toBeCloseTo(full / FADE, 6);
    expect(output.subarray(STOP_FRAME + FADE - 1).every((value) => value === 0)).toBe(true);
    expect(voice.isPlaying).toBe(false);
  });

  it('lets a following start supersede the stop', () => {
    const voice = playing();
    const full = renderBlocks(voice, 1)[16];
    voice.stop();
    voice.start(2, 0);
    const output = renderBlocks(voice, 2);
    expect(output[0]).toBe(0);
    expect(output.subarray(16).every((value) => value === full)).toBe(true);
  });

  it('ends a note silently when stopped before its scheduled start', () => {
    const voice = playing();
    voice.start(2, (2 * QUANTUM) / SR);
    voice.stop(QUANTUM / SR);
    expect(voice.isPlaying).toBe(false);
  });

  it('keeps fade progress when stopped again during the opening ramp', () => {
    const postMessage = vi.fn();
    const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage });
    voice.setBuffer([new Float32Array(SR).fill(0.5)]);
    voice.start(3, 0);
    const output = new Float32Array(96);
    voice.render([output.subarray(0, 8)], makeParameters(), 0, 0);
    voice.stop();
    voice.render([output.subarray(8, 20)], makeParameters(), 8, 8 / SR);
    voice.stop();
    voice.render([output.subarray(20)], makeParameters(), 20, 20 / SR);

    for (let frame = 0; frame < 8 + FADE; frame++) {
      const startGain = Math.min(frame / 16, 1);
      const stopGain = frame < 8 ? 1 : 1 - (frame - 8 + 1) / FADE;
      expect(output[frame]).toBeCloseTo(0.5 * startGain * stopGain, 6);
    }
    expect(output.subarray(8 + FADE - 1).every((value) => value === 0)).toBe(true);
    expect(voice.canRender).toBe(false);
    expect(postMessage.mock.calls.filter(([message]) => message.type === 'voice:ended')).toEqual([
      [{ type: 'voice:ended', triggerId: 3 }],
    ]);
  });
});

it.each([0.5, 1, 2])('fades a scheduled stereo start across blocks at playback rate %s', (rate) => {
  const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage() {} });
  voice.setBuffer([new Float32Array(SR).fill(0.5), new Float32Array(SR).fill(-0.25)]);
  voice.playbackDirection = 'reverse';
  const start = QUANTUM - 8;
  voice.start(1, start / SR);
  const output = [new Float32Array(2 * QUANTUM), new Float32Array(2 * QUANTUM)];
  for (let block = 0; block < 2; block++) {
    const frame = block * QUANTUM;
    voice.render(
      output.map((channel) => channel.subarray(frame, frame + QUANTUM)),
      makeParameters({ playbackRate: rate }),
      frame,
      frame / SR,
    );
  }
  for (const channel of output) {
    const full = channel[start + 16];
    expect(full).not.toBe(0);
    expect(channel.subarray(0, start).every((value) => value === 0)).toBe(true);
    for (let frame = 0; frame <= 16; frame++) {
      expect(channel[start + frame]).toBeCloseTo((full * frame) / 16, 6);
    }
    expect(channel.subarray(start + 16).every((value) => value === full)).toBe(true);
  }
});

it('reports spawned grains while position tracking is on, then one empty report', () => {
  const postMessage = vi.fn();
  const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.reportPlayheadPosition = true;
  voice.setGrainMix(0.5);
  voice.setGrainSize(0.1);
  voice.setGrainDensity(20);
  voice.start(1, 0);
  const parameters = makeParameters();
  const output = new Float32Array(QUANTUM);
  let frame = 0;
  const renderSeconds = (seconds: number) => {
    for (const end = frame + seconds * SR; frame < end; frame += QUANTUM) {
      voice.render([output], parameters, frame, frame / SR);
    }
  };
  const grainReports = () =>
    postMessage.mock.calls.map(([message]) => message).filter((m) => m.type === 'voice:grains');

  renderSeconds(0.2);
  const reports = grainReports();
  expect(reports.length).toBeGreaterThan(0);
  const { grains } = reports.at(-1);
  expect(grains.length).toBeGreaterThan(0);
  expect(grains.length).toBeLessThanOrEqual(2);
  for (const grain of grains) {
    expect(grain.position).toBeGreaterThanOrEqual(0);
    expect(grain.position).toBeLessThan(1);
    expect(grain.gain).toBeGreaterThanOrEqual(0);
    expect(grain.gain).toBeLessThanOrEqual(1);
    expect(grain.start).toBeGreaterThanOrEqual(0);
    expect(grain.start).toBeLessThanOrEqual(grain.position); // forward playback
    expect(Math.abs(grain.pan)).toBeLessThanOrEqual(1);
    expect(Number.isFinite(grain.detuneCents)).toBe(true);
  }

  voice.setGrainMix(0); // spawned grains finish, none replace them
  renderSeconds(0.3);
  expect(grainReports().at(-1).grains).toEqual([]);
  const count = grainReports().length;
  renderSeconds(0.1);
  expect(grainReports()).toHaveLength(count);
});

it('posts an unthrottled empty voice:grains report before voice:ended on stop and natural exhaustion', () => {
  const runCase = (triggerEnd: (voice: SamplePlayerVoice) => void) => {
    const postMessage = vi.fn();
    const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage });
    voice.setBuffer([new Float32Array(Math.round(SR * 0.25)).fill(0.5)]);
    voice.reportPlayheadPosition = true;
    voice.setGrainMix(0.5);
    voice.setGrainSize(0.1);
    voice.setGrainDensity(20);
    voice.start(7, 0);
    const parameters = makeParameters({ loopStart: 0, loopEnd: 0.25 });
    const output = new Float32Array(QUANTUM);

    let frame = 0;
    const renderUntil = (predicate: () => boolean, maxSeconds = 1) => {
      for (const end = frame + maxSeconds * SR; frame < end && !predicate(); frame += QUANTUM) {
        voice.render([output], parameters, frame, frame / SR);
      }
    };
    const posted = () => postMessage.mock.calls.map(([message]) => message);

    // Wait for the first non-empty grain report, then end immediately (within the 60 Hz throttle).
    renderUntil(() => posted().some((m) => m.type === 'voice:grains' && m.grains.length > 0));
    triggerEnd(voice);
    renderUntil(() => !voice.isPlaying);

    const events = posted().filter((m) => m.type === 'voice:grains' || m.type === 'voice:ended');
    expect(events.slice(-2)).toEqual([
      { type: 'voice:grains', grains: [], triggerId: 7 },
      { type: 'voice:ended', triggerId: 7 },
    ]);
  };

  runCase((voice) => voice.stop(0));
  runCase(() => {}); // one-shot reaches trimEnd and waits for spawned grains to finish
});

it('ignores invalid setter values instead of resetting to defaults', () => {
  const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.75, postMessage() {} });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.setGrainMix(1);
  voice.setGrainSize(0.2);
  voice.setGrainDensity(50);
  voice.setGrainStartRandom(0.5);
  voice.setGrainShape(0.5);
  voice.setGrainPitch(12);
  voice.setGrainDetune(20);
  voice.setGrainSpread(0.8);
  voice.setPlayheadRateMultiplier(2);

  // Invalid inputs must leave the previous settings intact.
  for (const bad of [NaN, Infinity, -Infinity]) {
    voice.setGrainMix(bad);
    voice.setGrainSize(bad);
    voice.setGrainDensity(bad);
    voice.setGrainStartRandom(bad);
    voice.setGrainShape(bad);
    voice.setGrainPitch(bad);
    voice.setGrainDetune(bad);
    voice.setGrainSpread(bad);
    voice.setKeytrackLoopAmount(bad);
    voice.setPlayheadRateMultiplier(bad);
  }
  voice.setGrainSize(0);
  voice.setGrainSize(-0.1);
  voice.setGrainDensity(0);
  voice.setGrainDensity(-5);

  voice.start(1, 0);
  const left = new Float32Array(1200);
  const right = new Float32Array(1200);
  voice.render([left, right], makeParameters(), 0, 0);

  // 50 grains/s with random 0.75 -> gap is 1.25 * (48000 / 50) = 1200 frames, so 2nd grain spawns.
  expect(voice.grains.spawnedCount).toBe(1);
  const grain = voice.grains.grain(0);
  expect(grain.length).toBe(Math.round(0.2 * SR));
  expect(grain.fadeLength).toBeCloseTo(grain.length * 0.25, 6);
  expect(grain.start).toBeCloseTo(0.125 * SR, 4); // random 0.75 -> +0.25 * 0.5 * 1s
  expect(grain.pan).toBeCloseTo(0.4, 6); // random 0.75 -> +0.5 * spread 0.8
  expect(1200 * Math.log2(grain.rateMultiplier)).toBeCloseTo(1210, 6); // +12 st + 0.5 * 20 cents
  expect(voice.playheadPosition).toBeCloseTo(2400, 4); // 1200 frames at 2x playhead rate
  expect(left.every(Number.isFinite)).toBe(true);
  expect(right.every(Number.isFinite)).toBe(true);
  // One more frame completes the 1200-frame gap and spawns the second grain.
  voice.render([new Float32Array(1), new Float32Array(1)], makeParameters(), 1200, 1200 / SR);
  expect(voice.grains.spawnedCount).toBe(2);
});
