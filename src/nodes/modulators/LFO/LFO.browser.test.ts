import { describe, it, expect } from 'vite-plus/test';
import { LFO } from './LFO';

const SAMPLE_RATE = 48000;
const LFO_HZ = 100;

/** Renders the LFO's own output by using it to modulate a unity DC signal. */
async function renderLFO(configure: (lfo: LFO) => void, durationSeconds = 1) {
  const ctx = new OfflineAudioContext(1, SAMPLE_RATE * durationSeconds, SAMPLE_RATE);

  const lfo = new LFO(ctx as unknown as AudioContext);
  lfo.setWaveform('sine');
  lfo.setFrequency(LFO_HZ);
  lfo.setDepth(1);

  const dc = new ConstantSourceNode(ctx, { offset: 1 });
  const gain = new GainNode(ctx, { gain: 0 });
  dc.connect(gain).connect(ctx.destination);
  lfo.connect(gain.gain);
  dc.start();

  configure(lfo);

  return (await ctx.startRendering()).getChannelData(0);
}

it('glides in semitones and retunes from the pitch reached mid-glide', async () => {
  const data = await renderLFO((lfo) => {
    lfo.setMusicalNote(93, { glideFromMidiNote: 81, glideTime: 0.1 });
    lfo.setMusicalNote(81, { timestamp: 0.1, glideTime: 0.1 });
    lfo.setFrequency(440, 0.3);
  });

  // Count rising zero crossings over 40 ms around each measurement.
  function expectFrequencyAt(time: number, hz: number) {
    const window = data.subarray((time - 0.02) * SAMPLE_RATE, (time + 0.02) * SAMPLE_RATE);
    const cycles = window.filter((value, i) => value > 0 && window[i - 1] <= 0).length;
    expect(Math.abs(cycles - 0.04 * hz)).toBeLessThan(1);
  }

  // 880 to 1760 Hz, then back to 880 Hz after one time constant.
  const octaves = 1 - Math.exp(-1);
  expectFrequencyAt(0.05, 880 * 2 ** (1 - Math.exp(-0.5)));
  expectFrequencyAt(0.2, 880 * 2 ** (octaves * Math.exp(-1)));
  expectFrequencyAt(0.4, 440);
});

describe('LFO.retrigger', () => {
  // 0.5025s is 50.25 cycles at 100Hz, so a free-running sine sits at its peak
  // there. After a retrigger it must be back at phase 0 instead.
  const AT = 0.5025;
  const atSample = Math.round(AT * SAMPLE_RATE);
  const quarterCycle = Math.round(SAMPLE_RATE / LFO_HZ / 4);

  it('free-running oscillator is mid-cycle at a non-integer cycle boundary', async () => {
    const data = await renderLFO(() => {});
    expect(data[atSample]).toBeCloseTo(1, 1);
  });

  it('restarts at phase 0 at the given timestamp', async () => {
    const data = await renderLFO((lfo) => lfo.retrigger(AT));
    expect(Math.abs(data[atSample])).toBeLessThan(0.02);
    // Rising into the new cycle, at unity: proves the old oscillator stopped
    // rather than summing with the new one.
    expect(data[atSample + quarterCycle]).toBeCloseTo(1, 1);
  });

  it('keeps waveform and frequency across the swap', async () => {
    const data = await renderLFO((lfo) => lfo.retrigger(AT));
    const oneCycle = Math.round(SAMPLE_RATE / LFO_HZ);
    expect(Math.abs(data[atSample + oneCycle])).toBeLessThan(0.02);
  });
});

describe('LFO noise rate scaling', () => {
  it('stores and restores the logical noise rate before rendering', async () => {
    const data = await renderLFO((lfo) => {
      lfo.setWaveform('colored-noise', { harmonics: 8, seed: 1 });
      lfo.setFrequency(LFO_HZ);
      lfo.storeCurrentValues();
      expect(lfo.getStoredValues()?.rate).toBe(LFO_HZ);

      lfo.setFrequency(440);
      lfo.setFrequency(lfo.getStoredValues()!.rate);
      lfo.setWaveform('sine');
    });

    expect(data[Math.round(SAMPLE_RATE / LFO_HZ / 4)]).toBeCloseTo(1, 1);
    expect(Math.abs(data[Math.round(SAMPLE_RATE / LFO_HZ)])).toBeLessThan(0.02);
  });

  it('repeats every harmonics / rate seconds instead of every 1 / rate', async () => {
    const harmonics = 8;
    const data = await renderLFO((lfo) => {
      lfo.setWaveform('colored-noise', { harmonics, seed: 1 });
      lfo.setFrequency(LFO_HZ);
    });

    const maxDiff = (lag: number) => {
      let max = 0;
      for (let i = 0; i < SAMPLE_RATE / 10; i++)
        max = Math.max(max, Math.abs(data[i] - data[i + lag]));
      return max;
    };

    expect(maxDiff(Math.round((SAMPLE_RATE * harmonics) / LFO_HZ))).toBeLessThan(0.01);
    expect(maxDiff(Math.round(SAMPLE_RATE / LFO_HZ))).toBeGreaterThan(0.1);
  });
});
