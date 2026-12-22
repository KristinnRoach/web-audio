import { describe, expect, it } from 'vite-plus/test';
import { FeedbackDelay } from '../../delay/FeedbackDelay.js';
import { SamplePlayerVoice } from '../engine/sample-player-voice.js';
import { VoiceFeedback } from '../engine/voice-feedback.js';
import { makeParameters } from './range-test-helpers';

const SR = 48_000;

describe('FeedbackDelay', () => {
  it('echoes an impulse at the configured delay and clears state in place', () => {
    const delay = new FeedbackDelay(SR);
    delay.initializeBuffers(2);
    const delaySec = 100 / SR;

    // Impulse on channel 0 only.
    let echo = 0;
    let rightPeak = 0;
    for (let i = 0; i < 200; i++) {
      const outL = delay.processSample(i === 0 ? 0.8 : 0, 0, 0.8, delaySec, 12000, 100);
      const outR = delay.processSample(0, 1, 0.8, delaySec, 12000, 100);
      if (i >= 95 && i <= 115) echo = Math.max(echo, Math.abs(outL));
      rightPeak = Math.max(rightPeak, Math.abs(outR));
    }
    expect(echo).toBeGreaterThan(0.2);
    expect(rightPeak).toBe(0);

    // Clearing zeroes buffered echoes without reallocating.
    const bufRef = delay.buffers[0].buffer;
    delay.clear();
    expect(delay.buffers[0].buffer).toBe(bufRef);
    let postClearPeak = 0;
    for (let i = 0; i < 150; i++) {
      postClearPeak = Math.max(
        postClearPeak,
        Math.abs(delay.processSample(0, 0, 0.8, delaySec, 12000, 100)),
      );
    }
    expect(postClearPeak).toBe(0);
  });

  it('reuses its process() result object and clamps max delay safely', () => {
    const delay = new FeedbackDelay(SR);
    delay.initializeBuffers(1);
    const first = delay.process(0.5, 0, 0.5, 2.5);
    const second = delay.process(0.25, 0, 0.5, 2.5);
    expect(second).toBe(first);
    expect(first.delaySamples).toBe(delay.buffers[0].buffer.length);
    expect(Number.isFinite(first.outputSample)).toBe(true);
  });
});

describe('VoiceFeedback', () => {
  it('bypasses completely at amount 0 and stays inactive until enabled', () => {
    const fb = new VoiceFeedback(SR);
    expect(fb.isActive).toBe(false);
    fb.trigger(60, undefined, 0, false);
    fb.advanceFrame();
    expect(fb.processChannel(0.42, 0)).toBe(0.42);
  });

  it('tracks transposed MIDI note and pitch scale into delay time', () => {
    const fb = new VoiceFeedback(SR);
    fb.setAmount(0.5);
    fb.setPitchScale(1, 0);
    // A4 = 440 Hz -> ~2.273 ms
    fb.trigger(69, undefined, 0, false);
    fb.advanceFrame();
    expect(fb.currentDelayTime).toBeCloseTo(1 / 440, 6);

    // Pitch scale 0.5 halves delay time (one octave up).
    fb.setPitchScale(0.5, 0);
    fb.advanceFrame();
    expect(fb.currentDelayTime).toBeCloseTo(0.5 / 440, 6);

    // Retune updates pitch without clearing delay or restarting decay.
    fb.retune(57, 0); // A3 = 220 Hz
    fb.advanceFrame();
    expect(fb.currentDelayTime).toBeCloseTo(0.5 / 220, 6);
  });

  it('decays feedback over time and stays at zero once decay finishes', () => {
    const fb = new VoiceFeedback(SR);
    fb.setAmount(0.5);
    fb.setDecay(0); // shortest decay (0.15)
    fb.setPitchScale(4, 0); // long delay -> smaller delayCompensation -> faster decay
    fb.trigger(24, undefined, 0, false); // C1 (~32.7 Hz, 4x = ~122 ms)

    fb.advanceFrame();
    const initial = fb.effectiveFeedbackAmount;
    expect(initial).toBeGreaterThan(0.8);

    // Run ~4 seconds: decay should drop below floor and stay at 0 (not bounce back).
    for (let i = 0; i < SR * 4; i++) {
      fb.advanceFrame();
      fb.processChannel(i === 0 ? 0.8 : 0, 0);
    }
    expect(fb.effectiveFeedbackAmount).toBe(0);
    fb.advanceFrame();
    expect(fb.effectiveFeedbackAmount).toBe(0);
  });

  it('echoes dry excitation while active and clears buffers when amount drops to 0', () => {
    const fb = new VoiceFeedback(SR);
    fb.setAmount(0.4);
    fb.setDecay(0);
    fb.setPitchScale(1, 0);
    fb.trigger(69, undefined, 0, false); // 440 Hz (~109 samples)

    // Excite with a short burst, then advance through one delay period (~109 samples) to observe the echo.
    for (let i = 0; i < 64; i++) {
      fb.advanceFrame();
      fb.processChannel(0.8 * Math.sin((2 * Math.PI * 440 * i) / SR), 0);
    }

    let echoPeak = 0;
    for (let i = 0; i < 120; i++) {
      fb.advanceFrame();
      echoPeak = Math.max(echoPeak, Math.abs(fb.processChannel(0, 0)));
    }
    expect(echoPeak).toBeGreaterThan(0.1);

    // Turning amount to 0 clears buffers and outputs silence immediately.
    fb.setAmount(0);
    fb.advanceFrame();
    expect(fb.processChannel(0, 0)).toBe(0);
  });
});

describe('SamplePlayerVoice feedback integration', () => {
  it('echoes feedback while playing and fades out cleanly at source end', () => {
    const voice = new SamplePlayerVoice({
      sampleRate: SR,
      random: () => 0.5,
      postMessage: () => {},
    });
    // 64-frame 440 Hz burst inside a 768-frame buffer (at root pitch, 6 blocks) so echoes
    // ring before source end and fade cleanly via the post-effect stop fade once grains finish.
    const sample = new Float32Array(768);
    for (let i = 0; i < 64; i++) sample[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / SR);
    voice.setBuffer([sample]);
    voice.setEffectChain(['hpf', 'feedback', 'lpf']);
    voice.setHpfCutoff(40, 0);
    voice.setLpfCutoff(12000, 0);
    voice.setFeedbackAmount(0.6);
    voice.setFeedbackDecay(0.3);
    voice.setFeedbackLowpassCutoff(8000, 0);
    voice.setFeedbackPitchScale(1, 0);

    const params = makeParameters({ trimEnd: sample.length / SR });
    voice.start(1, 0, { tuningMidiNote: 60, transposedMidiNote: 69 });

    // Render 9 blocks (1152 frames): echoes ring in blocks 2..5, then the trim edge fade and
    // 64-frame post-effect stop fade finish cleanly.
    const blocks: Float32Array[] = [];
    for (let b = 0; b < 9; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
      blocks.push(out);
    }

    const echoPeak = Math.max(...blocks[3].map(Math.abs));
    expect(echoPeak).toBeGreaterThan(0.05);

    // Voice stops cleanly via the post-effect stop fade once source grains finish.
    expect(voice.isPlaying).toBe(false);
    const tail = new Float32Array(256);
    tail.set(blocks[7], 0);
    tail.set(blocks[8], 128);
    expect(tail[tail.length - 1]).toBe(0);
    let maxJump = 0;
    for (let i = 1; i < tail.length; i++) {
      maxJump = Math.max(maxJump, Math.abs(tail[i] - tail[i - 1]));
    }
    expect(maxJump).toBeLessThan(0.1);
  });

  it('runs feedback before LPF in the default hpf -> feedback -> lpf chain', () => {
    const renderEchoRms = (lpfHz: number) => {
      const voice = new SamplePlayerVoice({
        sampleRate: SR,
        random: () => 0.5,
        postMessage: () => {},
      });
      // Impulse excites broadband harmonics in a high-pitched comb delay (C6 = 1046.5 Hz, ~46 samples).
      // Played at +24 st (readRate = 4), 3072 source samples span 768 output frames (6 blocks).
      const impulse = new Float32Array(3072);
      impulse[16] = 0.9;
      voice.setBuffer([impulse]);
      voice.setEffectChain(['hpf', 'feedback', 'lpf']);
      voice.setHpfCutoff(20, 0);
      voice.setLpfCutoff(lpfHz, 0);
      voice.setFeedbackAmount(0.7);
      voice.setFeedbackDecay(0.5);
      voice.setFeedbackLowpassCutoff(14000, 0);
      voice.setFeedbackPitchScale(1, 0);

      const params = makeParameters({ trimEnd: impulse.length / SR });
      voice.start(1, 0, { tuningMidiNote: 84, transposedMidiNote: 84 });
      let sumSq = 0;
      let count = 0;
      for (let b = 0; b < 6; b++) {
        const out = new Float32Array(128);
        if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
        if (b >= 2) {
          for (let i = 0; i < out.length; i++) sumSq += out[i] * out[i];
          count += out.length;
        }
      }
      return Math.sqrt(sumSq / count);
    };

    const bright = renderEchoRms(16000);
    const dark = renderEchoRms(200);
    expect(bright).toBeGreaterThan(0.01);
    expect(dark).toBeLessThan(bright * 0.25);
  });

  it('defers buffer allocation when feedback is absent from the chain and activates once added', () => {
    const voice = new SamplePlayerVoice({
      sampleRate: SR,
      random: () => 0.5,
      postMessage: () => {},
    });
    const sample = new Float32Array(1024);
    for (let i = 0; i < 64; i++) sample[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / SR);
    voice.setBuffer([sample]);
    voice.setEffectChain(['lpf']);
    voice.setFeedbackAmount(0.6);
    voice.setFeedbackDecay(0.3);
    voice.setFeedbackPitchScale(1, 0);

    const params = makeParameters({ trimEnd: sample.length / SR });
    voice.start(1, 0, { tuningMidiNote: 60, transposedMidiNote: 69 });
    let withoutFeedbackPeak = 0;
    for (let b = 0; b < 12; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
      if (b === 3) withoutFeedbackPeak = Math.max(...out.map(Math.abs));
    }
    expect(withoutFeedbackPeak).toBeLessThan(1e-4);
    expect(voice.isPlaying).toBe(false);

    // Adding 'feedback' to the chain allocates buffers for the already-configured amount.
    voice.setEffectChain(['feedback', 'lpf']);
    voice.start(2, 0, { tuningMidiNote: 60, transposedMidiNote: 69 });
    let withFeedbackPeak = 0;
    for (let b = 0; b < 12; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
      if (b === 3) withFeedbackPeak = Math.max(...out.map(Math.abs));
    }
    expect(withFeedbackPeak).toBeGreaterThan(0.05);
    expect(voice.isPlaying).toBe(false);
  });
});
