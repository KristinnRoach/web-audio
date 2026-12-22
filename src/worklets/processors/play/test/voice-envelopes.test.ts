import { expect, it, vi } from 'vite-plus/test';
import { adsr } from '../../../shared/dsp/test/adsr';
import { SamplePlayerVoice } from '../engine/sample-player-voice.js';
import { VoiceEnvelopes } from '../engine/voice-envelopes.js';
import { makeParameters } from './range-test-helpers';
import { rateMultiplierToMidiNote } from '../../../../utils/music-theory/utils/core-utils';
import type { EnvelopeShape } from '../../../../nodes/modulators/envelope';

const SR = 1000;

it('drives the voice output and ends the note when the release tail does', () => {
  const posts: object[] = [];
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: (m: object) => void posts.push(m),
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.setEnvelope('gain', { shape: adsr('sustain') });
  voice.start(1, 0);

  const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });
  const output = new Float32Array(128);
  voice.render([output], parameters, 0, 0);
  expect(output[64]).toBeGreaterThan(0);

  voice.release(0);
  for (let block = 1; block < 4; block++)
    voice.render([output.fill(0)], parameters, block * 128, 0);
  expect(posts.some((m) => 'type' in m && m.type === 'voice:ended')).toBe(true);
});

it.each([0, 0.03, 0.064])(
  'cancels a pending note released at %s before or at its start',
  (releaseTime) => {
    const post = vi.fn();
    const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage: post });
    voice.setBuffer([new Float32Array(SR).fill(0.5)]);
    voice.loopEnabled = true;
    voice.setEnvelope('gain', { shape: adsr('sustain') });
    voice.start(7, 0.064);

    voice.release(releaseTime);
    const output = new Float32Array(128);
    const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });
    // The processor renders only while canRender is true.
    for (let block = 0; block < 2; block++) {
      if (voice.canRender) voice.render([output], parameters, block * 128, (block * 128) / SR);
    }

    expect(output.every((sample) => sample === 0)).toBe(true);
    expect(voice.isPlaying).toBe(false);
    expect(voice.pendingStartFrame).toBe(0);
    expect(post.mock.calls.filter(([message]) => message.type === 'voice:ended')).toEqual([
      [{ type: 'voice:ended', triggerId: 7 }],
    ]);
  },
);

it('plays a pending note and its tail when release is scheduled after its start', () => {
  const post = vi.fn();
  const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage: post });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.loopEnabled = true;
  voice.setEnvelope('gain', { shape: adsr('sustain') });
  voice.start(7, 0.064);
  voice.release(0.09);

  expect(voice.isPlaying).toBe(true);
  const output = new Float32Array(128);
  voice.render([output], makeParameters({ trimEnd: 1, loopEnd: 1 }), 0, 0);

  expect(output.slice(0, 64).every((sample) => sample === 0)).toBe(true);
  expect(output[85]).toBeGreaterThan(0);
  expect(output[95]).toBeGreaterThan(0);
  for (let block = 1; block < 4 && voice.canRender; block++)
    voice.render([output.fill(0)], makeParameters({ trimEnd: 1, loopEnd: 1 }), block * 128, 0);
  expect(voice.isPlaying).toBe(false);
  expect(post.mock.calls.filter(([message]) => message.type === 'voice:ended')).toEqual([
    [{ type: 'voice:ended', triggerId: 7 }],
  ]);
});

it.each(['sustain', 'loop'] as const)(
  'preserves an already-due release when the first render starts late in %s mode',
  (mode) => {
    const post = vi.fn();
    const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage: post });
    voice.setBuffer([new Float32Array(SR).fill(0.5)]);
    voice.loopEnabled = true;
    voice.setEnvelope('gain', { shape: adsr(mode), loopSync: true });
    voice.start(7, 0.01);
    voice.release(0.02);

    for (let frame = 128; frame < 1024 && voice.canRender; frame += 128)
      voice.render(
        [new Float32Array(128)],
        makeParameters({ trimEnd: 1, loopEnd: 0.05 }),
        frame,
        frame / SR,
      );

    expect(voice.isPlaying).toBe(false);
    expect(post.mock.calls.filter(([message]) => message.type === 'voice:ended')).toEqual([
      [{ type: 'voice:ended', triggerId: 7 }],
    ]);
  },
);

it('starts gain from the beginning when first enabled during a note, preserving later toggles', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.loopEnabled = true;
  const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });
  const render = (frame: number, length = 128) => {
    const output = new Float32Array(length);
    voice.render([output], parameters, frame, frame / SR);
    return output;
  };
  voice.start(1, 0);
  render(0);

  const config = { shape: adsr('sustain') };
  const trigger = vi.spyOn(voice.envelopes.gain.envelope, 'trigger');
  voice.setEnvelope('gain', config);
  const attack = render(128, 5);
  expect(attack[0]).toBe(0);
  expect(attack[4]).toBeGreaterThan(0);
  expect(trigger).toHaveBeenCalledTimes(1);

  // An enabled edit and subsequent off/on keep the current segment's progress.
  voice.setEnvelope('gain', config);
  voice.setEnvelope('gain', null);
  render(133);
  voice.setEnvelope('gain', config);
  const resumed = render(261);
  expect(resumed[0]).toBeGreaterThan(attack[4]);
  expect(trigger).toHaveBeenCalledTimes(1);
});

it('starts any envelope first enabled during a note', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  const parameters = makeParameters({ trimEnd: 1 });
  voice.start(1, 0);
  voice.render([new Float32Array(128)], parameters, 0, 0);

  const trigger = vi.spyOn(voice.envelopes.detune.envelope, 'trigger');
  voice.setEnvelope('detune', { shape: adsr('sustain') });
  voice.render([new Float32Array(128)], parameters, 128, 128 / SR);
  expect(trigger).toHaveBeenCalledTimes(1);
});

it('keeps a scheduled stop when gain is first enabled after note-off', () => {
  const post = vi.fn();
  const voice = new SamplePlayerVoice({ sampleRate: SR, random: () => 0.5, postMessage: post });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.loopEnabled = true;
  voice.start(1, 0);
  const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });
  voice.render([new Float32Array(128)], parameters, 0, 0);
  voice.release(0.2);
  voice.setEnvelope('gain', { shape: adsr('sustain') });
  expect(voice.pendingStopFrame).toBe(200);

  for (let frame = 128; frame < 1024 && voice.canRender; frame += 128)
    voice.render([new Float32Array(128)], parameters, frame, frame / SR);
  expect(voice.isPlaying).toBe(false);
  expect(post.mock.calls.filter(([message]) => message.type === 'voice:ended')).toEqual([
    [{ type: 'voice:ended', triggerId: 1 }],
  ]);
});

it('a release without a gain envelope stops the note', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.start(1, 0);
  voice.release(0.5);
  expect(voice.pendingStopFrame).toBe(0.5 * SR);
});

it.each(['once', 'loop'] as const)(
  'uses edited timing at the next segment in %s mode, leaving the running segment alone',
  (mode) => {
    const envelopes = new VoiceEnvelopes(SR);
    const shape = adsr(mode);
    envelopes.set('gain', { shape, timeScale: 1 });
    envelopes.trigger();
    const advance = (frame: number) => envelopes.advance(frame, 1, false, false, null, SR);
    for (let frame = 0; frame < 5; frame++) advance(frame);

    envelopes.set('gain', { shape, timeScale: 2 });
    for (let frame = 5; frame < 10; frame++) advance(frame);
    const envelope = envelopes.gain.envelope;
    expect(envelope.value).toBe(1); // original 10 ms attack finishes on time
    expect(envelope.remaining).toBe(5); // next 10 ms segment now takes 5 ms
    for (let frame = 10; frame < 20; frame++) advance(frame);
    expect(envelope.done).toBe(mode === 'once');
    if (mode === 'loop') {
      expect(envelope.index).toBe(0);
      expect(envelope.remaining).toBe(5); // subsequent loop uses the edited timing too
    }
  },
);

it('updates timing with playback sync and gives loop sync precedence', () => {
  const envelopes = new VoiceEnvelopes(SR);
  const shape = adsr('loop');
  envelopes.set('gain', { shape, playbackRateSync: true });
  envelopes.trigger(2);
  envelopes.advance(0, 3, true, false, { length: 250 }, SR);
  expect(envelopes.gain.envelope.timeScale).toBe(2);

  envelopes.set('gain', { shape, timeScale: 2, playbackRateSync: true });
  envelopes.advance(1, 3, true, false, { length: 250 }, SR);
  expect(envelopes.gain.envelope.timeScale).toBe(4);

  envelopes.set('gain', { shape, timeScale: 2, playbackRateSync: true, loopSync: true });
  envelopes.advance(2, 3, true, false, { length: 250 }, SR);
  expect(envelopes.gain.envelope.timeScale).toBe(24);
});

it.each(['plain', 'detune param', 'detune envelope', 'period stretch'] as const)(
  'fits loop sync to the playhead with %s',
  (source) => {
    const voice = new SamplePlayerVoice({
      sampleRate: SR,
      random: () => 0.5,
      postMessage: () => {},
    });
    voice.setBuffer([new Float32Array(SR).fill(0.5)]); // 1 s buffer
    voice.loopEnabled = true;
    if (source === 'detune envelope') {
      const shape = adsr('loop');
      voice.setEnvelope('detune', {
        shape: { ...shape, points: shape.points.map((point) => ({ ...point, value: 1 })) },
        depth: 1200,
        loopSync: true,
      });
    }
    if (source === 'period stretch') {
      voice.setPitchPeriods(Float32Array.of(10), SR);
      voice.setTimestretchMode('period');
    }
    voice.setEnvelope('gain', { shape: adsr('loop'), loopSync: true });
    const trigger = vi.spyOn(voice.envelopes.gain.envelope, 'trigger');
    voice.start(1, 0, { tuningMidiNote: source === 'period stretch' ? 72 : 60 });

    const loopLengthSeconds = 0.25;
    const playheadRate = source === 'detune param' || source === 'detune envelope' ? 2 : 1;
    const parameters = makeParameters({
      trimEnd: 1,
      loopEnd: loopLengthSeconds,
      detune: source === 'detune param' ? 1200 : 0,
    });
    for (let block = 0; block < 8; block++) {
      voice.render([new Float32Array(128)], parameters, block * 128, (block * 128) / SR);
    }
    const periodFrames = (SR * loopLengthSeconds) / playheadRate;
    expect(trigger).toHaveBeenCalledTimes(Math.ceil((8 * 128) / periodFrames));
    expect(voice.envelopes.gain.envelope.timeScale).toBeCloseTo(playheadRate / loopLengthSeconds);
    if (source === 'detune envelope')
      expect(voice.envelopes.detune.envelope.timeScale).toBeCloseTo(
        voice.envelopes.gain.envelope.timeScale,
      );
  },
);

it('smooths a vertical segment instead of jumping in one frame', () => {
  const rate = 48_000;
  const voice = new SamplePlayerVoice({
    sampleRate: rate,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(rate).fill(0.5)]);
  voice.setEnvelope('gain', {
    shape: {
      points: [
        { time: 0, value: 1 },
        { time: 0.002, value: 1 },
        { time: 0.002 + 1e-6, value: 0.2 }, // the UI's "two points at the same time"
        { time: 0.01, value: 0.2 },
      ],
      mode: { type: 'once' },
      sustainPoint: 0,
      releasePoint: 0,
    },
  });
  voice.start(1, 0);

  const output = new Float32Array(256);
  voice.render([output], makeParameters({ trimEnd: 1 }), 0, 0);
  // After the start fade, unsmoothed the jump is 0.5 * 0.8 = 0.4 in one sample.
  let maxJump = 0;
  for (let i = 32; i < output.length; i++) {
    maxJump = Math.max(maxJump, Math.abs(output[i] - output[i - 1]));
  }
  expect(maxJump).toBeLessThan(0.02);
});

it('a detune envelope bends the read rate used for loop keytracking and playback', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR)]);
  voice.setEnvelope('detune', {
    shape: {
      points: [
        { time: 0, value: 1 },
        { time: 1, value: 1 },
      ],
      mode: { type: 'once' },
      sustainPoint: 0,
      releasePoint: 0,
    },
    depth: 1200, // cents: one octave up
  });
  voice.start(1, 0);

  voice.render([new Float32Array(128)], makeParameters({ trimEnd: 1 }), 0, 0);
  expect(voice.playheadPosition).toBeCloseTo(256, 0);
});

it('a pan envelope adds to the pan param, clamped to hard right', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.setPanDriftEnabled(false);
  const hardRight: EnvelopeShape = {
    points: [
      { time: 0, value: 1 },
      { time: 1, value: 1 },
    ],
    mode: { type: 'once' },
    sustainPoint: 0,
    releasePoint: 0,
  };
  voice.setEnvelope('pan', { shape: hardRight });
  voice.start(1, 0);

  const left = new Float32Array(128);
  const right = new Float32Array(128);
  voice.render([left, right], makeParameters({ pan: 0.5, trimEnd: 1 }), 0, 0);
  expect(right[64]).toBeGreaterThan(0);
  expect(left[64]).toBe(0);
});

it('a filter envelope modulates the voice lowpass filter cutoff in cents', () => {
  const audioSr = 48_000;
  const voice = new SamplePlayerVoice({
    sampleRate: audioSr,
    random: () => 0.5,
    postMessage: () => {},
  });
  // High-frequency tone (4 kHz) heavily attenuated by a 200 Hz LPF unless the envelope opens it.
  const tone = Float32Array.from(
    { length: audioSr },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * 4000 * i) / audioSr),
  );
  voice.setBuffer([tone]);
  voice.setEffectChain(['hpf', 'lpf']);
  voice.setHpfCutoff(20, 0);
  voice.setLpfCutoff(200, 0);
  const parameters = makeParameters({ trimEnd: 1 });

  const renderRms = (blocks: number) => {
    let sumSq = 0;
    let count = 0;
    for (let block = 0; block < blocks; block++) {
      const audio = new Float32Array(128);
      voice.render([audio], parameters, block * 128, (block * 128) / audioSr);
      if (block >= 1) {
        for (let i = 0; i < audio.length; i++) sumSq += audio[i] * audio[i];
        count += audio.length;
      }
    }
    return Math.sqrt(sumSq / count);
  };

  voice.start(1, 0);
  const closedRms = renderRms(4);
  expect(closedRms).toBeLessThan(0.02);

  // +6 octaves (7200 cents) opens 200 Hz to 12.8 kHz, letting the 4 kHz tone through.
  voice.setEnvelope('filter', {
    shape: {
      points: [
        { time: 0, value: 1 },
        { time: 1, value: 1 },
      ],
      mode: { type: 'once' },
      sustainPoint: 0,
      releasePoint: 0,
    },
    depth: 7200,
  });
  voice.start(2, 0);
  const openRms = renderRms(4);
  expect(openRms).toBeGreaterThan(0.25);
});

it('applies voice HPF and smooths mid-note cutoff changes', () => {
  const audioSr = 48_000;
  const voice = new SamplePlayerVoice({
    sampleRate: audioSr,
    random: () => 0.5,
    postMessage: () => {},
  });
  // DC signal: bypassed voice passes 0.5, HPF blocks DC down toward 0.
  voice.setBuffer([new Float32Array(audioSr).fill(0.5)]);
  const parameters = makeParameters({ trimEnd: 1 });

  voice.start(1, 0);
  const dry = new Float32Array(128);
  voice.render([dry], parameters, 0, 0);
  expect(dry[127]).toBeCloseTo(0.5, 5);

  voice.setEffectChain(['hpf']);
  voice.setHpfCutoff(1000, 0);
  voice.start(2, 0);
  const wet = new Float32Array(128);
  for (let b = 0; b < 8; b++) voice.render([wet], parameters, b * 128, (b * 128) / audioSr);
  expect(Math.abs(wet[127])).toBeLessThan(0.01);

  // Mid-note cutoff move with smoothing eases toward target rather than jumping in 1 frame.
  voice.setEffectChain(['lpf']);
  const tone = Float32Array.from(
    { length: audioSr },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * 2000 * i) / audioSr),
  );
  voice.setBuffer([tone]);
  voice.setLpfCutoff(100, 0);
  voice.start(3, 0);
  const block1 = new Float32Array(128);
  voice.render([block1], parameters, 0, 0);
  voice.setLpfCutoff(12000, 0.05);
  const early = new Float32Array(128);
  voice.render([early], parameters, 128, 128 / audioSr);
  const late = new Float32Array(128);
  for (let b = 2; b < 40; b++) voice.render([late], parameters, b * 128, (b * 128) / audioSr);

  const rms = (buf: Float32Array) => Math.sqrt(buf.reduce((s, x) => s + x * x, 0) / buf.length);
  expect(rms(early)).toBeGreaterThan(rms(block1));
  expect(rms(late)).toBeGreaterThan(rms(early) * 2);
});

it('fades residual filter energy smoothly to zero on stop and one-shot end', () => {
  const audioSr = 48_000;
  const maxStepAfterStop = (setupAndRender: (voice: SamplePlayerVoice) => Float32Array) => {
    const voice = new SamplePlayerVoice({
      sampleRate: audioSr,
      random: () => 0.5,
      postMessage: () => {},
    });
    voice.setEffectChain(['hpf', 'lpf']);
    voice.setHpfCutoff(40, 0);
    voice.setLpfCutoff(100, 0);
    const out = setupAndRender(voice);
    let maxStep = 0;
    for (let i = 1; i < out.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
    }
    return { maxStep, endSample: out[out.length - 1], isPlaying: voice.isPlaying };
  };

  // Case 1: voice.stop() mid-note on a 100 Hz tone with LPF at 100 Hz.
  const stopResult = maxStepAfterStop((voice) => {
    const tone = Float32Array.from(
      { length: audioSr },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 100 * i) / audioSr),
    );
    voice.setBuffer([tone]);
    const params = makeParameters({ trimEnd: 1 });
    voice.start(1, 0);
    const out = new Float32Array(128 * 10);
    for (let b = 0; b < 10; b++) {
      if (b === 5) voice.stop((b * 128) / audioSr);
      const block = new Float32Array(128);
      if (voice.canRender) voice.render([block], params, b * 128, (b * 128) / audioSr);
      out.set(block, b * 128);
    }
    return out;
  });
  expect(stopResult.isPlaying).toBe(false);
  expect(stopResult.endSample).toBe(0);
  expect(stopResult.maxStep).toBeLessThan(0.02);

  // Case 2: natural one-shot end on a short low-frequency sample, even with a later stop scheduled.
  const oneShotResult = maxStepAfterStop((voice) => {
    const tone = Float32Array.from(
      { length: 256 },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 100 * i) / audioSr),
    );
    voice.setBuffer([tone]);
    const params = makeParameters({ trimEnd: 256 / audioSr });
    voice.start(1, 0);
    voice.stop(1);
    const out = new Float32Array(128 * 6);
    for (let b = 0; b < 6; b++) {
      const block = new Float32Array(128);
      if (voice.canRender) voice.render([block], params, b * 128, (b * 128) / audioSr);
      out.set(block, b * 128);
    }
    return out;
  });
  expect(oneShotResult.isPlaying).toBe(false);
  expect(oneShotResult.endSample).toBe(0);
  expect(oneShotResult.maxStep).toBeLessThan(0.02);
});

it('takes rate and velocity from voice:start, so the first note is synced and scaled', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.setEnvelope('gain', { shape: adsr('sustain'), playbackRateSync: true });
  // The playbackRate param is a multiplier now; a stale 1 must not leak into the note.
  const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });

  voice.start(1, 0, { tuningMidiNote: 72, velocity: 127 });
  voice.render([new Float32Array(128)], parameters, 0, 0);
  expect(voice.envelopes.gain.envelope.timeScale).toBe(2);
  expect(voice.tuningMultiplier).toBe(2);

  voice.start(2, 0, { tuningMidiNote: 48, velocity: 0 });
  const output = new Float32Array(128);
  voice.render([output], parameters, 128, 0);
  expect(voice.envelopes.gain.envelope.timeScale).toBe(0.5);
  expect(output.every((v) => v === 0)).toBe(true); // velocity 0 from this note, not the last
});

it('renders queued retunes in timestamp order, keeping same-frame arrival order and glide', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.start(1, 0);
  // MIDI notes for multipliers 3, 2, 4 and 8 over the root at 60.
  voice.setTuningMidiNote(0.02, rateMultiplierToMidiNote(3, 60));
  voice.setTuningMidiNote(0.01, 72);
  voice.setTuningMidiNote(0.02, 84);
  voice.setTuningMidiNote(0.021, 96, 0.01);
  const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });

  voice.render([new Float32Array(10)], parameters, 0, 0);
  expect(voice.playheadPosition).toBeCloseTo(10);
  voice.render([new Float32Array(10)], parameters, 10, 0.01);
  expect(voice.playheadPosition).toBeCloseTo(30);
  voice.render([new Float32Array(1)], parameters, 20, 0.02);
  expect(voice.playheadPosition).toBeCloseTo(34);
  voice.render([new Float32Array(1)], parameters, 21, 0.021);
  // The glide moves in semitones, as setTargetAtTime on detune.
  expect(voice.tuningMidiNote).toBeCloseTo(84 + 12 * (1 - Math.exp(-0.1)));
});

it('uses a due retune target for subsequent playback-synced envelope segments', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.setEnvelope('gain', { shape: adsr('sustain'), playbackRateSync: true });
  voice.start(1, 0);
  voice.setTuningMidiNote(0.005, 72, 0.05);
  const parameters = makeParameters({ trimEnd: 1 });
  voice.render([new Float32Array(5)], parameters, 0, 0);
  expect(voice.envelopes.gain.envelope.timeScale).toBe(1);
  voice.render([new Float32Array(5)], parameters, 5, 0.005);
  expect(voice.envelopes.gain.envelope.remaining).toBe(5);
  expect(voice.envelopes.gain.envelope.value).toBe(1);
  expect(voice.envelopes.gain.envelope.timeScale).toBe(2);
  expect(voice.tuningMultiplier).toBeLessThan(2); // timing follows the target, not the glide
});

it('discards the previous note’s queued retunes when a new note starts', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  voice.start(1, 0);
  voice.setTuningMidiNote(0.01, 84);
  voice.start(2, 0, { tuningMidiNote: 72 });
  voice.render([new Float32Array(128)], makeParameters({ trimEnd: 1 }), 0, 0);
  expect(voice.tuningMultiplier).toBe(2);
  expect(voice.playheadPosition).toBeCloseTo(256);
});

it('glides the tuning MIDI note in semitones and retunes on setTuningMidiNote', () => {
  const voice = new SamplePlayerVoice({
    sampleRate: SR,
    random: () => 0.5,
    postMessage: () => {},
  });
  voice.setBuffer([new Float32Array(SR).fill(0.5)]);
  const parameters = makeParameters({ trimEnd: 1, loopEnd: 1 });

  voice.start(1, 0, { tuningMidiNote: 72, glideFromTuningMidiNote: 60, glideSeconds: 0.05 });
  voice.render([new Float32Array(128)], parameters, 0, 0);
  // 128 ms at a 50 ms time constant: 1 - e^-2.56 of the octave.
  expect(voice.tuningMidiNote).toBeCloseTo(60 + 12 * (1 - Math.exp(-128 / 50)));

  voice.setTuningMidiNote(0, 84);
  voice.render([new Float32Array(128)], parameters, 128, 0);
  expect(voice.tuningMultiplier).toBe(4);
});

it('smooths live depth and base edits without lagging a fresh note opening frame', () => {
  const rate = 48_000;
  const envelopes = new VoiceEnvelopes(rate);
  const flat: EnvelopeShape = {
    points: [
      { time: 0, value: 0.5 },
      { time: 1, value: 0.5 },
    ],
    mode: { type: 'sustain' },
    sustainPoint: 1,
    releasePoint: 1,
  };
  const advance = (frame: number) => {
    envelopes.advance(frame, 1, false, false, null, rate, false);
    return envelopes.detune.value;
  };

  // Fresh note lands immediately on base + depth * points[0].value.
  envelopes.set('detune', { shape: flat, base: 100, depth: 200 });
  envelopes.trigger();
  expect(advance(0)).toBe(200);

  // Live depth edit eases smoothly toward the new target instead of jumping.
  envelopes.set('detune', { shape: flat, base: 100, depth: 1200 });
  const depthValues = Array.from({ length: 480 }, (_, i) => advance(i + 1));
  expect(depthValues[0]).toBeGreaterThan(200);
  expect(depthValues[0]).toBeLessThan(220);
  expect(depthValues.at(-1)).toBeCloseTo(700, 1);

  // Live base edit eases smoothly as well.
  envelopes.set('detune', { shape: flat, base: -300, depth: 1200 });
  const baseValues = Array.from({ length: 480 }, (_, i) => advance(i + 481));
  expect(baseValues[0]).toBeLessThan(700);
  expect(baseValues[0]).toBeGreaterThan(685);
  expect(baseValues.at(-1)).toBeCloseTo(300, 1);

  // Re-triggering a new note still starts on its opening value without lag from the old value.
  envelopes.set('detune', { shape: flat, base: 500, depth: 800 });
  envelopes.trigger();
  expect(advance(961)).toBe(900);
});

it('resumes a held envelope with updated timing when mode switches via set', () => {
  const envelopes = new VoiceEnvelopes(SR);
  envelopes.set('gain', { shape: adsr('sustain'), timeScale: 1 });
  envelopes.trigger();
  for (let frame = 0; frame < 40; frame++)
    envelopes.advance(frame, 1, false, false, null, SR, false);
  expect(envelopes.gainDone).toBe(false);

  // Switching to once and doubling timeScale together applies the new timing to the resumed tail.
  envelopes.set('gain', { shape: adsr('once'), timeScale: 2 });
  envelopes.advance(40, 1, false, false, null, SR, false);
  expect(envelopes.gain.envelope.remaining).toBe(4); // 5 ms tail after 1 frame advanced
  for (let frame = 41; frame < 46; frame++)
    envelopes.advance(frame, 1, false, false, null, SR, false);
  expect(envelopes.gainDone).toBe(true);
});

it('smooths across a loop-sync wrap instead of jumping to point 0', () => {
  const rate = 48_000;
  const envelopes = new VoiceEnvelopes(rate);
  const ramp: EnvelopeShape = {
    points: [
      { time: 0, value: 0 },
      { time: 1, value: 1 },
    ],
    mode: { type: 'loop' },
    sustainPoint: 0,
    releasePoint: 0,
  };
  envelopes.set('gain', { shape: ramp, loopSync: true });
  envelopes.trigger();
  const loopRegion = { length: rate / 2 };
  for (let frame = 0; frame < 12_000; frame++)
    envelopes.advance(frame, 1, true, false, loopRegion, rate, true);
  const beforeWrap = envelopes.gain.value;
  expect(beforeWrap).toBeGreaterThan(0.4);

  envelopes.advance(12_000, 1, true, true, loopRegion, rate, true);
  expect(envelopes.gain.value).toBeLessThan(beforeWrap);
  expect(envelopes.gain.value).toBeGreaterThan(beforeWrap - 0.05);
});
