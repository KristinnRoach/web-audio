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
    expect(first.delaySamples).toBe(delay.buffers[0].buffer.length - 1);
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
    expect(fb.updateTailSilence()).toBe(true);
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

  it('keeps ringing after dry ends until the tail settles below threshold', () => {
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

    let tailPeak = 0;
    let silentDuringTail = false;
    for (let i = 0; i < 120; i++) {
      fb.advanceFrame();
      tailPeak = Math.max(tailPeak, Math.abs(fb.processChannel(0, 0)));
      silentDuringTail = fb.updateTailSilence();
    }
    expect(tailPeak).toBeGreaterThan(0.1);
    expect(silentDuringTail).toBe(false);

    // Turning amount to 0 clears buffers and reports silent immediately.
    fb.setAmount(0);
    fb.advanceFrame();
    expect(fb.processChannel(0, 0)).toBe(0);
    expect(fb.updateTailSilence()).toBe(true);
  });
});

describe('SamplePlayerVoice feedback integration', () => {
  it('rings a short one-shot tail past source end and fades cleanly on stop', () => {
    const voice = new SamplePlayerVoice({
      sampleRate: SR,
      random: () => 0.5,
      postMessage: () => {},
    });
    // Short 64-frame burst (1.3 ms) at 440 Hz.
    const burst = Float32Array.from(
      { length: 64 },
      (_, i) => 0.7 * Math.sin((2 * Math.PI * 440 * i) / SR),
    );
    voice.setBuffer([burst]);
    voice.setEffectChain(['hpf', 'feedback', 'lpf']);
    voice.setHpfCutoff(40, 0);
    voice.setLpfCutoff(12000, 0);
    voice.setFeedbackAmount(0.6);
    voice.setFeedbackDecay(0.3);
    voice.setFeedbackLowpassCutoff(8000, 0);
    voice.setFeedbackPitchScale(1, 0);

    const params = makeParameters({ trimEnd: 64 / SR });
    voice.start(1, 0, { tuningMidiNote: 69, transposedMidiNote: 69 });

    // Render 6 blocks (768 frames, well past the 64-frame source).
    const blocks: Float32Array[] = [];
    for (let b = 0; b < 6; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
      blocks.push(out);
    }

    // Voice stays alive past source end and produces echoed energy in blocks 2..5.
    expect(voice.isPlaying).toBe(true);
    const tailPeak = Math.max(...blocks[3].map(Math.abs));
    expect(tailPeak).toBeGreaterThan(0.05);

    // Explicit stop fades the ringing feedback tail to zero without a hard click.
    voice.stop((6 * 128) / SR);
    const stopOut = new Float32Array(128 * 2);
    for (let b = 6; b < 8; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
      stopOut.set(out, (b - 6) * 128);
    }
    expect(voice.isPlaying).toBe(false);
    expect(stopOut[stopOut.length - 1]).toBe(0);
    let maxStep = 0;
    for (let i = 1; i < stopOut.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(stopOut[i] - stopOut[i - 1]));
    }
    expect(maxStep).toBeLessThan(0.1);
  });

  it('runs feedback before LPF in the default hpf -> feedback -> lpf chain', () => {
    const renderTailRms = (lpfHz: number) => {
      const voice = new SamplePlayerVoice({
        sampleRate: SR,
        random: () => 0.5,
        postMessage: () => {},
      });
      // Impulse excites broadband harmonics in a high-pitched comb delay (C6 = 1046.5 Hz).
      const impulse = new Float32Array(64);
      impulse[16] = 0.9;
      voice.setBuffer([impulse]);
      voice.setEffectChain(['hpf', 'feedback', 'lpf']);
      voice.setHpfCutoff(20, 0);
      voice.setLpfCutoff(lpfHz, 0);
      voice.setFeedbackAmount(0.7);
      voice.setFeedbackDecay(0.5);
      voice.setFeedbackLowpassCutoff(14000, 0);
      voice.setFeedbackPitchScale(1, 0);

      const params = makeParameters({ trimEnd: 64 / SR });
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

    const bright = renderTailRms(16000);
    const dark = renderTailRms(200);
    expect(bright).toBeGreaterThan(0.01);
    expect(dark).toBeLessThan(bright * 0.25);
  });

  it('defers buffer allocation when feedback is absent from the chain and activates once added', () => {
    const voice = new SamplePlayerVoice({
      sampleRate: SR,
      random: () => 0.5,
      postMessage: () => {},
    });
    const burst = Float32Array.from(
      { length: 64 },
      (_, i) => 0.7 * Math.sin((2 * Math.PI * 440 * i) / SR),
    );
    voice.setBuffer([burst]);
    voice.setEffectChain(['hpf', 'lpf']);
    voice.setFeedbackAmount(0.6);
    voice.setFeedbackDecay(0.3);
    voice.setFeedbackPitchScale(1, 0);

    const params = makeParameters({ trimEnd: 64 / SR });
    voice.start(1, 0, { tuningMidiNote: 69, transposedMidiNote: 69 });
    for (let b = 0; b < 4; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
    }
    // Without 'feedback' in the chain, the short one-shot finishes instead of ringing.
    expect(voice.isPlaying).toBe(false);

    // Adding 'feedback' to the chain allocates buffers for the already-configured amount.
    voice.setEffectChain(['hpf', 'feedback', 'lpf']);
    voice.start(2, 0, { tuningMidiNote: 69, transposedMidiNote: 69 });
    let tailPeak = 0;
    for (let b = 0; b < 6; b++) {
      const out = new Float32Array(128);
      if (voice.canRender) voice.render([out], params, b * 128, (b * 128) / SR);
      if (b === 3) tailPeak = Math.max(...out.map(Math.abs));
    }
    expect(voice.isPlaying).toBe(true);
    expect(tailPeak).toBeGreaterThan(0.05);
  });
});
