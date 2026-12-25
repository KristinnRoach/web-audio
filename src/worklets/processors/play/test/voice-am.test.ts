import { describe, expect, it } from 'vite-plus/test';
import { SamplePlayerVoice } from '../engine/sample-player-voice.js';
import { VoiceAm } from '../engine/voice-am.js';
import { makeParameters } from './range-test-helpers';

const SR = 48_000;

describe('VoiceAm', () => {
  it('bypasses completely at depth 0 or when disabled', () => {
    const am = new VoiceAm(SR);
    expect(am.isActive).toBe(false);
    am.trigger(69, undefined, 0, false);
    am.advanceFrame();
    expect(am.processChannel(0.42)).toBe(0.42);

    am.setDepth(1, 0);
    expect(am.isActive).toBe(true);
    am.setEnabled(false);
    expect(am.isActive).toBe(false);
    am.advanceFrame();
    expect(am.processChannel(0.42)).toBe(0.42);
  });

  it('dips gain unipolarly in [0.05, 1] at full depth', () => {
    const am = new VoiceAm(SR);
    am.setWaveform('sine');
    am.setOctaveOffset(0, 0);
    am.setDepth(1, 0);
    am.trigger(69, undefined, 0, false); // A4 = 440 Hz

    let minGain = Infinity;
    let maxGain = -Infinity;
    for (let i = 0; i < 400; i++) {
      am.advanceFrame();
      const out = am.processChannel(1);
      minGain = Math.min(minGain, out);
      maxGain = Math.max(maxGain, out);
    }

    expect(minGain).toBeCloseTo(0.05, 2);
    expect(maxGain).toBeCloseTo(1, 2);
  });

  it('tracks transposed MIDI note plus octave offset, glides, and retunes without resetting phase', () => {
    const am = new VoiceAm(SR);
    am.setWaveform('sine');
    am.setDepth(0.8, 0);
    am.setOctaveOffset(1, 0); // +12 st
    am.trigger(69, undefined, 0, false); // A4 + 1 oct = 880 Hz
    am.advanceFrame();
    expect(am.currentFrequencyHz).toBeCloseTo(880, 3);

    // Octave offset -1 shifts down an octave from A4 -> 220 Hz.
    am.setOctaveOffset(-1, 0);
    am.advanceFrame();
    expect(am.currentFrequencyHz).toBeCloseTo(220, 3);

    // Trigger with glide starts from glide origin and moves smoothly toward target.
    am.setOctaveOffset(0, 0);
    am.trigger(69, 57, 0.05, true); // glide A3 (220 Hz) -> A4 (440 Hz)
    expect(am.currentFrequencyHz).toBeCloseTo(220, 3);
    for (let i = 0; i < Math.round(SR * 0.05); i++) am.advanceFrame();
    expect(am.currentFrequencyHz).toBeGreaterThan(320);
    expect(am.currentFrequencyHz).toBeLessThan(430);

    // Retune moves target without discontinuity.
    am.retune(81, 0); // A5 = 880 Hz
    am.advanceFrame();
    expect(am.currentFrequencyHz).toBeCloseTo(880, 3);

    // Clamps very high frequencies below Nyquist guard band.
    am.setOctaveOffset(3, 0);
    am.retune(127, 0);
    am.advanceFrame();
    expect(am.currentFrequencyHz).toBe(SR / 2 - 1000);
  });

  it('smooths live depth changes while playing and snaps to bypass at 0', () => {
    const am = new VoiceAm(SR);
    am.setWaveform('sine');
    am.setDepth(1, 0);
    am.trigger(69, undefined, 0, false);
    am.advanceFrame();

    // Smoothly ramp depth to 0 while playing (5 ms time constant).
    am.setDepth(0, 0.005, true);
    expect(am.isActive).toBe(true);
    for (let i = 0; i < SR * 0.2; i++) am.advanceFrame();
    expect(am.isActive).toBe(false);
    expect(am.processChannel(0.5)).toBe(0.5);
  });
});

describe('SamplePlayerVoice AM integration', () => {
  it('modulates stereo channels identically and obeys voiceSignalChain ordering with LPF', () => {
    const renderHighFreqEnergy = (chain: string[]) => {
      const voice = new SamplePlayerVoice({
        sampleRate: SR,
        random: () => 0.5,
        postMessage: () => {},
      });
      // Constant DC carrier: AM at 4000 Hz creates pure 4000 Hz modulation sidebands.
      const carrier = new Float32Array(2048).fill(0.8);
      voice.setBuffer([carrier, carrier]);
      voice.setEffectChain(chain);
      voice.setLpfCutoff(300, 0);
      voice.setAmWaveform('sine');
      voice.setAmOctaveOffset(3, 0); // MIDI 76 (E5, 659 Hz) + 3 oct = 5274 Hz
      voice.setAmDepth(1, 0);

      const params = makeParameters({ trimEnd: carrier.length / SR });
      voice.start(1, 0, { tuningMidiNote: 60, transposedMidiNote: 76 });

      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      let acEnergy = 0;
      let stereoDiff = 0;
      for (let b = 0; b < 8; b++) {
        voice.render([outL, outR], params, b * 128, (b * 128) / SR);
        if (b >= 4) {
          let mean = 0;
          for (let i = 0; i < 128; i++) {
            mean += outL[i];
            stereoDiff = Math.max(stereoDiff, Math.abs(outL[i] - outR[i]));
          }
          mean /= 128;
          for (let i = 0; i < 128; i++) acEnergy += (outL[i] - mean) ** 2;
        }
      }
      expect(stereoDiff).toBe(0);
      return acEnergy;
    };

    // AM before LPF: the 300 Hz lowpass attenuates the 5.27 kHz AM sideband.
    const amBeforeLpf = renderHighFreqEnergy(['am', 'lpf']);
    // LPF before AM: the 300 Hz lowpass passes DC, then AM injects the 5.27 kHz ripple.
    const lpfBeforeAm = renderHighFreqEnergy(['lpf', 'am']);

    expect(lpfBeforeAm).toBeGreaterThan(10);
    expect(amBeforeLpf).toBeLessThan(lpfBeforeAm * 0.01);
  });

  it('bypasses AM when omitted from the effect chain', () => {
    const voice = new SamplePlayerVoice({
      sampleRate: SR,
      random: () => 0.5,
      postMessage: () => {},
    });
    const carrier = new Float32Array(1024).fill(0.5);
    voice.setBuffer([carrier]);
    voice.setEffectChain(['lpf']);
    voice.setAmWaveform('square');
    voice.setAmDepth(1, 0);

    const params = makeParameters({ trimEnd: carrier.length / SR });
    voice.start(1, 0, { tuningMidiNote: 60, transposedMidiNote: 69 });
    const out = new Float32Array(128);
    voice.render([out], params, 0, 0);
    voice.render([out], params, 128, 128 / SR);

    // Block 1 (after start fade) should stay flat near 0.5 with no AM modulation.
    const min = Math.min(...out);
    const max = Math.max(...out);
    expect(max - min).toBeLessThan(1e-3);
  });
});
