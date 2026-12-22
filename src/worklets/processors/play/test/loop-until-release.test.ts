import { describe, expect, it, vi } from 'vite-plus/test';
import { adsr } from '../../../shared/dsp/test/adsr';
import { SamplePlayerVoice } from '../engine/sample-player-voice.js';
import {
  makeParameters,
  setupProcessorGlobals,
  TEST_SAMPLE_RATE,
  type TestProcessor,
} from './range-test-helpers';

setupProcessorGlobals();

function createVoice(sampleRate = 1000, lengthSamples = sampleRate) {
  const posts: Record<string, unknown>[] = [];
  const voice = new SamplePlayerVoice({
    sampleRate,
    random: () => 0.5,
    postMessage: (message: object) => void posts.push(message as Record<string, unknown>),
  });
  // Ramp identifies each absolute source position.
  const ramp = Float32Array.from(
    { length: lengthSamples },
    (_, i) => (i + 1) / (lengthSamples * 2),
  );
  voice.setBuffer([ramp]);
  voice.enableEdgeFades = false;
  return { voice, posts, ramp };
}

function renderFrames(
  voice: SamplePlayerVoice,
  parameters: Record<string, Float32Array>,
  startFrame: number,
  frames: number,
  sampleRate = 1000,
) {
  const out = new Float32Array(frames);
  let cursor = 0;
  while (cursor < frames && voice.canRender) {
    const chunk = Math.min(128, frames - cursor);
    const block = new Float32Array(chunk);
    voice.render([block], parameters, startFrame + cursor, (startFrame + cursor) / sampleRate);
    out.set(block, cursor);
    cursor += chunk;
  }
  return out;
}

describe('loopUntilRelease', () => {
  it('exits a pitch loop at its boundary on release and plays through to trimEnd without a gain envelope', () => {
    const sampleRate = TEST_SAMPLE_RATE;
    const length = Math.round(sampleRate * 0.2); // 200 ms
    const { voice, posts } = createVoice(sampleRate, length);
    voice.loopEnabled = true;
    voice.loopUntilRelease = true;
    voice.setLoopQuantizePeriods([0.002, 0.004, 0.008]);
    voice.setLoopLengthGlide(0);

    // Pitch loop: 4 ms starting at 10 ms inside a 200 ms sample.
    const params = makeParameters({ trimStart: 0, trimEnd: 0.2, loopStart: 0.01, loopEnd: 0.014 });
    voice.start(1, 0);

    // Play for 40 ms: well into repeating the 4 ms pitch loop.
    const holdFrames = Math.round(sampleRate * 0.04);
    renderFrames(voice, params, 0, holdFrames, sampleRate);
    expect(voice.isInPitchLoop).toBe(true);
    expect(voice.playheadPosition).toBeLessThan(sampleRate * 0.015);

    // Release with no amp envelope: must not hard-stop; exits at boundary and finishes at trimEnd.
    voice.release(holdFrames / sampleRate);
    expect(voice.pendingStopFrame).toBeNull();

    // Advance 30 ms past release: playhead must have exited the pitch loop into the recording tail.
    const midFrames = Math.round(sampleRate * 0.03);
    renderFrames(voice, params, holdFrames, midFrames, sampleRate);
    expect(voice.isPlaying).toBe(true);
    expect(voice.isInPitchLoop).toBe(false);
    expect(voice.playheadPosition).toBeGreaterThan(sampleRate * 0.035);

    // Render remainder to trimEnd: voice finishes naturally and posts voice:ended once.
    renderFrames(voice, params, holdFrames + midFrames, length, sampleRate);
    expect(voice.isPlaying).toBe(false);
    expect(posts.filter((m) => m.type === 'voice:ended')).toEqual([
      { type: 'voice:ended', triggerId: 1 },
    ]);
  });

  it('exits a time loop on release while an amp envelope fades out, ending on whichever finishes first', () => {
    const { voice, posts } = createVoice(1000, 1000);
    voice.loopEnabled = true;
    voice.loopUntilRelease = true;
    // Long release tail (500 ms) so playback reaches trimEnd (1 s) or tail cleanly.
    const longRelease = {
      ...adsr('sustain'),
      points: [
        { time: 0, value: 0 },
        { time: 0.01, value: 1 },
        { time: 0.02, value: 1 },
        { time: 0.6, value: 0 },
      ],
      sustainPoint: 2,
      releasePoint: 2,
    };
    voice.setEnvelope('gain', { shape: longRelease });
    const params = makeParameters({ trimStart: 0, trimEnd: 1, loopStart: 0.1, loopEnd: 0.25 });
    voice.start(2, 0);

    // Hold for 400 ms (multiple wraps in [0.1, 0.25]).
    renderFrames(voice, params, 0, 400);
    expect(voice.playheadPosition).toBeGreaterThanOrEqual(100);
    expect(voice.playheadPosition).toBeLessThanOrEqual(251);

    // Release at 400 ms; by 600 ms playhead must be well past loopEnd (250).
    voice.release(0.4);
    renderFrames(voice, params, 400, 200);
    expect(voice.playheadPosition).toBeGreaterThan(300);

    // Finish note.
    renderFrames(voice, params, 600, 1000);
    expect(voice.isPlaying).toBe(false);
    expect(posts.filter((m) => m.type === 'voice:ended')).toEqual([
      { type: 'voice:ended', triggerId: 2 },
    ]);
  });

  it('still stops on release without a gain envelope when loopEnabled is false', () => {
    const { voice } = createVoice(1000, 1000);
    voice.loopEnabled = false;
    voice.loopUntilRelease = true;
    voice.start(1, 0);
    voice.release(0.2);
    expect(voice.pendingStopFrame).toBe(200);
  });

  it('respects scheduled future release frames and cancels releases at or before pendingStartFrame', () => {
    const { voice, posts } = createVoice(1000, 1000);
    voice.loopEnabled = true;
    voice.loopUntilRelease = true;
    const params = makeParameters({ trimStart: 0, trimEnd: 1, loopStart: 0.1, loopEnd: 0.2 });

    // Release at pendingStartFrame cancels silently.
    voice.start(1, 0.05);
    voice.release(0.05);
    expect(voice.isPlaying).toBe(false);
    expect(posts.filter((m) => m.type === 'voice:ended')).toEqual([
      { type: 'voice:ended', triggerId: 1 },
    ]);

    // Scheduled release at 0.35 s: stays inside [100, 200] until 0.35 s, then exits to trimEnd.
    voice.start(2, 0);
    voice.release(0.35);
    renderFrames(voice, params, 0, 340);
    expect(voice.playheadPosition).toBeLessThanOrEqual(200);
    renderFrames(voice, params, 340, 200);
    expect(voice.playheadPosition).toBeGreaterThan(250);
  });

  it('skips entering the loop when released before reaching loopStart', () => {
    const { voice, posts } = createVoice(1000, 1000);
    voice.loopEnabled = true;
    voice.loopUntilRelease = true;
    const params = makeParameters({ trimStart: 0, trimEnd: 1, loopStart: 0.3, loopEnd: 0.4 });
    voice.start(1, 0);

    // Release at 50 ms, well before loopStart (300 ms).
    renderFrames(voice, params, 0, 50);
    voice.release(0.05);
    renderFrames(voice, params, 50, 500);
    // Should pass straight through [300, 400] without looping.
    expect(voice.playheadPosition).toBeCloseTo(550, 0);

    renderFrames(voice, params, 550, 600);
    expect(voice.isPlaying).toBe(false);
    expect(posts.filter((m) => m.type === 'voice:ended')).toEqual([
      { type: 'voice:ended', triggerId: 1 },
    ]);
  });

  it('turns back out of a ping-pong return pass or reverse loop and plays to trimEnd', () => {
    const { voice, posts } = createVoice(1000, 1000);
    voice.loopEnabled = true;
    voice.loopPingPong = true;
    voice.loopUntilRelease = true;
    const params = makeParameters({ trimStart: 0, trimEnd: 1, loopStart: 0.1, loopEnd: 0.2 });
    voice.start(1, 0);

    // At 250 ms: approached 0..100, forward 100..200, now mid-way through reverse pass (~150).
    renderFrames(voice, params, 0, 250);
    expect(voice.playheadPosition).toBeCloseTo(150, 0);

    // Release during reverse pass: finishes to 100, turns back forward, and plays out to 1000.
    voice.release(0.25);
    renderFrames(voice, params, 250, 300);
    expect(voice.playheadPosition).toBeGreaterThan(300);

    renderFrames(voice, params, 550, 800);
    expect(voice.isPlaying).toBe(false);
    expect(posts.filter((m) => m.type === 'voice:ended')).toEqual([
      { type: 'voice:ended', triggerId: 1 },
    ]);
  });

  it('does not hang if loopUntilRelease or gain envelope changes around release', () => {
    // 1. Disabling loopUntilRelease before a scheduled release fires (no gain env) still stops cleanly.
    const { voice: v1 } = createVoice(1000, 1000);
    v1.loopEnabled = true;
    v1.loopUntilRelease = true;
    const params = makeParameters({ trimStart: 0, trimEnd: 1, loopStart: 0.1, loopEnd: 0.2 });
    v1.start(1, 0);
    v1.release(0.2);
    v1.loopUntilRelease = false;
    renderFrames(v1, params, 0, 500);
    expect(v1.isPlaying).toBe(false);

    // 2. Disabling loopUntilRelease after loop exit has latched still finishes the tail.
    const { voice: v2 } = createVoice(1000, 1000);
    v2.loopEnabled = true;
    v2.loopUntilRelease = true;
    v2.start(2, 0);
    renderFrames(v2, params, 0, 220);
    v2.release(0.22);
    renderFrames(v2, params, 220, 10);
    v2.loopUntilRelease = false;
    renderFrames(v2, params, 230, 1000);
    expect(v2.isPlaying).toBe(false);

    // 3. Clearing the gain envelope mid-sustain-loop-release keeps playing out to trimEnd.
    const { voice: v3 } = createVoice(1000, 1000);
    v3.loopEnabled = true;
    v3.loopUntilRelease = true;
    v3.setEnvelope('gain', { shape: adsr('sustain') });
    v3.start(3, 0);
    renderFrames(v3, params, 0, 220);
    v3.release(0.22);
    renderFrames(v3, params, 220, 5);
    v3.setEnvelope('gain', null);
    expect(v3.pendingStopFrame).toBeNull();
    renderFrames(v3, params, 225, 150);
    expect(v3.isPlaying).toBe(true);
    expect(v3.playheadPosition).toBeGreaterThan(250);
    renderFrames(v3, params, 375, 1000);
    expect(v3.isPlaying).toBe(false);
  });

  it('transitions cleanly from a pitch loop into period timestretch on release', () => {
    const sampleRate = TEST_SAMPLE_RATE;
    const length = Math.round(sampleRate * 0.2);
    const { voice } = createVoice(sampleRate, length);
    voice.loopEnabled = true;
    voice.loopUntilRelease = true;
    voice.setLoopQuantizePeriods([0.002, 0.004, 0.008]);
    voice.setLoopLengthGlide(0);
    voice.setPitchPeriods(Float32Array.of(200), sampleRate);
    voice.setTimestretchMode('period');

    const params = makeParameters({ trimStart: 0, trimEnd: 0.2, loopStart: 0.01, loopEnd: 0.014 });
    voice.start(1, 0, { tuningMidiNote: 72 });

    const holdFrames = Math.round(sampleRate * 0.03);
    renderFrames(voice, params, 0, holdFrames, sampleRate);
    expect(voice.isInPitchLoop).toBe(true);

    voice.release(holdFrames / sampleRate);
    const tail = renderFrames(voice, params, holdFrames, length * 2, sampleRate);
    expect(tail.every(Number.isFinite)).toBe(true);
    expect(voice.isPlaying).toBe(false);
  });

  it('keeps loop release per-voice in polyphony and resets for the next note on the same voice', async () => {
    const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
    const processor = new SamplePlayerProcessor({
      processorOptions: { voiceCount: 2 },
    }) as unknown as TestProcessor & { voiceSlots: { voice: SamplePlayerVoice }[] };
    const send = (data: object) => processor.port.onmessage?.({ data } as MessageEvent);
    const buffer = [
      Float32Array.from({ length: TEST_SAMPLE_RATE }, (_, i) => i / TEST_SAMPLE_RATE),
    ];
    send({ type: 'voice:setBuffer', buffer, durationSeconds: 1 });
    send({ type: 'voice:setLoopEnabled', value: true });
    send({ type: 'voice:setLoopUntilRelease', value: true });

    const params = makeParameters({ trimStart: 0, trimEnd: 1, loopStart: 0.05, loopEnd: 0.1 });
    const renderBlock = (block: number) => {
      vi.stubGlobal('currentFrame', block * 128);
      vi.stubGlobal('currentTime', (block * 128) / TEST_SAMPLE_RATE);
      const outputs = [
        [new Float32Array(128), new Float32Array(128)],
        [new Float32Array(128)],
        [new Float32Array(128), new Float32Array(128)],
        [new Float32Array(128)],
      ];
      processor.process([], outputs, params);
    };

    // Start two voices at t=0.
    send({
      type: 'pool:noteOn',
      triggerId: 1,
      timestamp: 0,
      midiNote: 60,
      velocity: 100,
      glideTime: 0,
    });
    send({
      type: 'pool:noteOn',
      triggerId: 2,
      timestamp: 0,
      midiNote: 64,
      velocity: 100,
      glideTime: 0,
    });
    for (let b = 0; b < 60; b++) renderBlock(b); // ~160 ms: both voices inside [0.05, 0.1]

    // Release only note 60 (voice 0); voice 1 stays held.
    send({ type: 'pool:noteOff', midiNote: 60, timestamp: (60 * 128) / TEST_SAMPLE_RATE });
    for (let b = 60; b < 140; b++) renderBlock(b); // ~213 ms later

    const v0 = processor.voiceSlots[0].voice;
    const v1 = processor.voiceSlots[1].voice;
    expect(v0.playheadPosition).toBeGreaterThan(TEST_SAMPLE_RATE * 0.2);
    expect(v1.playheadPosition).toBeLessThanOrEqual(TEST_SAMPLE_RATE * 0.1);

    // Finish voice 0's tail, then trigger a new note on voice 0: it must loop again.
    for (let b = 140; b < 450; b++) renderBlock(b);
    expect(v0.isPlaying).toBe(false);

    const restartTime = (450 * 128) / TEST_SAMPLE_RATE;
    send({
      type: 'pool:noteOn',
      triggerId: 3,
      timestamp: restartTime,
      midiNote: 60,
      velocity: 100,
      glideTime: 0,
    });
    for (let b = 450; b < 530; b++) renderBlock(b); // ~213 ms held
    expect(v0.isPlaying).toBe(true);
    expect(v0.playheadPosition).toBeLessThanOrEqual(TEST_SAMPLE_RATE * 0.1);
  });
});
