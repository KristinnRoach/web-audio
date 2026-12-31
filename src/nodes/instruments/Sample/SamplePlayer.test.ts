import { initTestPlayer, getTestLFOs } from './test/initTestPlayer';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { SamplePlayer } from './SamplePlayer';
import type { OscillatorWaveform } from '../../../worklets/shared/dsp/oscillator.js';
import type { AudioDestination, ILibAudioNode } from '../../LibAudioNode';
import type { EnvelopeConfig } from './envelope-config';
import { createDefaultSampleEnvelopeConfig } from './sample-envelope-policy';
import { NOTE_PERIODS } from '../../../utils/music-theory/constants';
import { VOICE_SUM_GAIN } from '../../master/defaults';

const envConfig: EnvelopeConfig = {
  enabled: false,
  timeScale: 2,
  shape: {
    points: [
      { time: 0, value: 0, tension: 4 },
      { time: 1, value: 1 },
    ],
    mode: { type: 'once' },
    sustainPoint: 1,
    releasePoint: 1,
  },
};

it('sends loop quantize periods on quantization updates but not on transpose', async () => {
  vi.resetModules();
  vi.doUnmock('@/nodes/params');
  vi.stubGlobal('window', {});
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class {});
  vi.stubGlobal(
    'GainNode',
    class {
      connect() {}
      disconnect() {}
    },
  );
  const { SamplePlayer } = await import('./SamplePlayer');
  const context = Object.assign(new EventTarget(), {
    currentTime: 0,
    createConstantSource: () => ({
      offset: { setValueAtTime() {} },
      start() {},
      stop() {},
      connect() {},
      disconnect() {},
    }),
  });
  const player = new SamplePlayer({ context: context as unknown as AudioContext });
  expect(() => player.setLoopEnabled(false)).not.toThrow();
  expect(player.getLoopPitchPeriods()).toEqual(
    [60, 48, 36, 24, 12].map((i) => expect.closeTo(NOTE_PERIODS[i], 6)),
  );
  player.setLoopPitchQuantization({ scale: [2], lowestOctave: 0, highestOctave: 5 });

  const { report, ofType } = await initTestPlayer(player);
  const periodsPosted = () => ofType('voice:setLoopQuantizePeriods');

  const initialPeriods = [62, 50, 38, 26, 14, 2].map((i) => expect.closeTo(NOTE_PERIODS[i], 6));
  expect(player.getLoopPitchPeriods()).toEqual(initialPeriods);
  // Once for the whole processor, not once per voice.
  expect(periodsPosted()).toEqual([
    { type: 'voice:setLoopQuantizePeriods', value: initialPeriods },
  ]);

  try {
    player.setLoopPitchQuantization({
      scale: [0],
      lowestOctave: 0,
      highestOctave: 5,
    });
    // Root in octaves 0–5, in seconds, sorted shortest first (C5 ... C0).
    expect(periodsPosted().at(-1)).toEqual({
      type: 'voice:setLoopQuantizePeriods',
      value: [60, 48, 36, 24, 12, 0].map((i) => expect.closeTo(NOTE_PERIODS[i], 6)),
    });

    const periods = player.getLoopPitchPeriods();
    expect(periods).toEqual(periodsPosted().at(-1).value);
    periods.fill(0);
    expect(player.getLoopPitchPeriods()[0]).toBeGreaterThan(0);

    // The transpose carries quantized loops; rebuilding the periods too would shift them twice.
    player.transpose(2);
    expect(periodsPosted()).toHaveLength(2);
    expect(ofType('pool:setTransposeSemitones').at(-1)).toEqual({
      type: 'pool:setTransposeSemitones',
      value: 2,
    });
    expect(player.transposedBySemitones).toBe(2);

    // Fine tune sums with transpose instead of replacing it.
    player.fineTune(-50);
    expect(ofType('pool:setTransposeSemitones').at(-1)).toEqual({
      type: 'pool:setTransposeSemitones',
      value: 1.5,
    });
    player.transpose(-1);
    expect(ofType('pool:setTransposeSemitones').at(-1)).toEqual({
      type: 'pool:setTransposeSemitones',
      value: -1.5,
    });

    // Synced LFOs follow voices reported by the processor;
    // play() without a sounding voice (e.g. no sample loaded or future-scheduled) does not move them.
    player.syncLFOsToNoteFreq('gain-lfo', true);
    player.syncLFOsToNoteFreq('pitch-lfo', true);
    player.play(60);
    player.transpose(2);
    for (const lfo of getTestLFOs().slice(-2)) {
      expect(lfo.setMusicalNote).not.toHaveBeenCalled();
    }

    report({ type: 'voice:started', voice: 0, triggerId: 1, midiNote: 60, timestamp: 0.5 });
    for (const lfo of getTestLFOs().slice(-2)) {
      expect(lfo.setMusicalNote).toHaveBeenLastCalledWith(61.5, { divisor: 4, timestamp: 0.5 });
    }
    player.transpose(2);
    // A legato fallback on release retunes synced LFOs to the earlier held note.
    player.release(60, 1);
    report({
      type: 'voice:retuned',
      voice: 0,
      midiNote: 57,
      glideTime: 0.1,
      timestamp: 1,
    });
    for (const lfo of getTestLFOs().slice(-2)) {
      expect(lfo.setMusicalNote).toHaveBeenLastCalledWith(58.5, { divisor: 4, timestamp: 1 });
    }

    player.setLoopPitchQuantization({
      scale: [2],
      lowestOctave: 0,
      highestOctave: 5,
    });
    expect(periodsPosted().at(-1)).toEqual({
      type: 'voice:setLoopQuantizePeriods',
      value: [62, 50, 38, 26, 14, 2].map((i) => expect.closeTo(NOTE_PERIODS[i], 6)), // D5 ... D0
    });

    const valid = {
      scale: [0],
      lowestOctave: 0,
      highestOctave: 5,
    } as const;
    expect(() => player.setLoopPitchQuantization({ ...valid, scale: [NaN] })).toThrow(RangeError);
    expect(() => player.setLoopPitchQuantization({ ...valid, scale: [Infinity] })).toThrow(
      RangeError,
    );
    expect(() =>
      player.setLoopPitchQuantization({ ...valid, highestOctave: 10, scale: [0] }),
    ).toThrow(RangeError);
    expect(() => player.setLoopPitchQuantization({ ...valid, scale: [] })).toThrow(RangeError);
    expect(() =>
      player.setLoopPitchQuantization({ ...valid, lowestOctave: 0.5, scale: [0] }),
    ).toThrow(RangeError);
    expect(() =>
      player.setLoopPitchQuantization({ ...valid, lowestOctave: 6, scale: [0] }),
    ).toThrow(RangeError);
  } finally {
    player.dispose();
    expect(() => player.setLoopEnabled(false)).not.toThrow();
    vi.unstubAllGlobals();
  }
});

it('replays settings made before init to the processor and voices', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class {});
  vi.stubGlobal(
    'GainNode',
    class {
      connect() {}
      disconnect() {}
    },
  );
  const { SamplePlayer } = await import('./SamplePlayer');
  const context = Object.assign(new EventTarget(), { currentTime: 0 });
  const player = new SamplePlayer({ context: context as unknown as AudioContext, polyphony: 2 });

  try {
    player.transpose(2).fineTune(-50).setLoopEnabled(true).setKeytrackLoopAmount(0.25);
    player.setTimestretchMode('period').setStartFromLoop(true);
    const { ofType } = await initTestPlayer(player);

    expect(ofType('voice:setLoopEnabled')).toEqual([{ type: 'voice:setLoopEnabled', value: true }]);
    expect(ofType('voice:setStartFromLoop')).toEqual([
      { type: 'voice:setStartFromLoop', value: true },
    ]);
    expect(ofType('voice:setKeytrackLoopAmount')).toEqual([
      { type: 'voice:setKeytrackLoopAmount', value: 0.25 },
    ]);
    expect(ofType('voice:setTimestretchMode')).toEqual([
      { type: 'voice:setTimestretchMode', value: 'period' },
    ]);
    expect(ofType('pool:setTransposeSemitones')).toEqual([
      { type: 'pool:setTransposeSemitones', value: 1.5 },
    ]);
  } finally {
    player.dispose();
    vi.unstubAllGlobals();
  }
});

it('keeps LFO routing and parameter mappings behind player controls', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class {});
  vi.stubGlobal(
    'GainNode',
    class {
      connect() {}
      disconnect() {}
    },
  );
  const { SamplePlayer } = await import('./SamplePlayer');
  const context = Object.assign(new EventTarget(), { currentTime: 0 });
  const player = new SamplePlayer({ context: context as unknown as AudioContext });

  try {
    const { worklet } = await initTestPlayer(player);
    const [gainLFO, pitchLFO] = getTestLFOs().slice(-2);
    // Every voice reads the processor's one detune param.
    expect(pitchLFO.connect).toHaveBeenCalledExactlyOnceWith(worklet.parameters.get('detune'));

    player.applyParams({ gainLFORate: 50.1, gainLFODepth: 0.75, pitchLFORate: 25.1 });
    expect(gainLFO.setFrequency).toHaveBeenLastCalledWith(50.1);
    // Half the depth, scaled to the bus input's headroom gain.
    expect(gainLFO.setDepth).toHaveBeenLastCalledWith((VOICE_SUM_GAIN * 0.75) / 2);
    const inputGain = player.input.gain.setValueAtTime as ReturnType<typeof vi.fn>;
    expect(inputGain).toHaveBeenLastCalledWith(VOICE_SUM_GAIN * (1 - 0.75 / 2), player.now);
    player.applyParams({ gainLFODepth: 0 });
    expect(inputGain).toHaveBeenLastCalledWith(VOICE_SUM_GAIN, player.now);
    expect(pitchLFO.setFrequency).toHaveBeenLastCalledWith(25.1);

    player.applyParams({ pitchLFODepth: 200 });
    expect(pitchLFO.setDepth).toHaveBeenLastCalledWith(200);
    player.applyParams({ pitchLFODepth: 0 });
    expect(pitchLFO.setDepth).toHaveBeenLastCalledWith(0);

    // A rate set while synced waits until sync is off.
    player.syncLFOsToNoteFreq('gain-lfo', true);
    gainLFO.setFrequency.mockClear();
    player.setGainLFOFrequency(7);
    expect(gainLFO.setFrequency).not.toHaveBeenCalled();
    player.syncLFOsToNoteFreq('gain-lfo', false);
    expect(gainLFO.setFrequency).toHaveBeenLastCalledWith(7);
  } finally {
    player.dispose();
    vi.unstubAllGlobals();
  }
});

it('routes library nodes to players, input wrappers, and native nodes', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class {});
  vi.stubGlobal(
    'GainNode',
    class {
      connect = vi.fn();
      disconnect = vi.fn();
    },
  );
  const { SamplePlayer } = await import('./SamplePlayer');
  const { LibAudioNode } = await import('../../LibAudioNode');
  const context = Object.assign(new EventTarget(), { currentTime: 0 }) as AudioContext;
  const connect = vi.fn();
  const disconnect = vi.fn();
  const source: ILibAudioNode = new LibAudioNode(
    { connect, disconnect, context } as unknown as AudioNode,
    context,
    'GainNode',
  );
  const player = new SamplePlayer({ context });

  try {
    await initTestPlayer(player);
    const input = {} as AudioNode;
    const playerConnect = vi.spyOn(player.output, 'connect');
    const playerDisconnect = vi.spyOn(player.output, 'disconnect');
    const destinations: AudioDestination[] = [player, { input }, input];
    for (const destination of destinations) {
      const target = 'input' in destination ? destination.input : destination;
      source.connect(destination);
      expect(connect).toHaveBeenLastCalledWith(target);
      expect(source.connections.outgoing).toEqual(destination === player ? [player.nodeId] : []);
      source.disconnect(destination);
      expect(disconnect).toHaveBeenLastCalledWith(target);
      expect(source.connections.outgoing).toEqual([]);
    }
    for (const destination of [source, { input }, input]) {
      const target = 'input' in destination ? destination.input : destination;
      player.connect(destination);
      expect(playerConnect).toHaveBeenLastCalledWith(target);
      player.disconnect(destination);
      expect(playerDisconnect).toHaveBeenLastCalledWith(target);
    }
  } finally {
    source.dispose();
    player.dispose();
    vi.unstubAllGlobals();
  }
});

describe('SamplePlayer params', () => {
  let player: SamplePlayer | undefined;

  afterEach(() => {
    player?.dispose();
    player = undefined;
    vi.unstubAllGlobals();
  });

  async function setup(beforeInit?: (player: SamplePlayer) => void) {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        gain = { value: 1, setTargetAtTime() {} };
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const { samplerParams } = await import('./sampler-params');
    const context = Object.assign(new EventTarget(), {
      currentTime: 0,
      sampleRate: 48000,
    }) as AudioContext;
    player = new SamplePlayer({ context });
    beforeInit?.(player);
    const bus = {
      setDryWetMix: vi.fn(),
      setHpfCutoff: vi.fn(),
      setLpfCutoff: vi.fn(),
      setSendAmount: vi.fn(),
      setDelayTime: vi.fn(),
    };
    const test = await initTestPlayer(player, {
      bus,
      onPost: (message) => {
        if (message.type === 'voice:setBuffer') test.report({ type: 'voice:loaded' });
      },
    });
    const changed = vi.fn();
    player.onMessage('params:changed', ({ values }: any) => changed(values));
    const load = (duration: number) => {
      const data = new Float32Array(duration * 48000).fill(0.5);
      return player!.loadAudio(
        {
          length: data.length,
          duration,
          numberOfChannels: 1,
          sampleRate: 48000,
          getChannelData: () => data,
          copyFromChannel: (destination: Float32Array) => destination.set(data),
        } as unknown as AudioBuffer,
        { skipPreProcessing: true },
      );
    };
    return { player, samplerParams, bus, changed, load, ...test };
  }

  it('starts on the descriptor defaults and applies them during init', async () => {
    const { player, samplerParams, bus } = await setup();
    const defaults = Object.fromEntries(
      Object.entries(samplerParams).map(([key, d]) => [key, d.defaultValue]),
    );
    expect(player.getParams()).toEqual(defaults);
    // The middle of the dry/wet range leaves both at full level.
    expect(bus.setDryWetMix).toHaveBeenCalledExactlyOnceWith({ dry: 1, wet: 1 });
    expect(bus.setHpfCutoff).toHaveBeenCalledExactlyOnceWith(20);
    // Fully open for this sample rate, above the param's 20 kHz.
    expect(bus.setLpfCutoff).toHaveBeenCalledExactlyOnceWith(23000);
    const [gainLFO, pitchLFO] = getTestLFOs().slice(-2);
    expect(gainLFO.setFrequency).toHaveBeenLastCalledWith(3.1);
    expect(pitchLFO.setFrequency).toHaveBeenLastCalledWith(1.6);
  });

  it('replays params set before init, including bus and LFO ones', async () => {
    const { player, bus, ofType } = await setup((player) => {
      player.setDelayTime(0.4);
      player.sendToFx('reverb', 0.3);
      player.setPitchLFODepth(50);
      player.setGrainLoop(true);
      player.setVolume(0.2);
      player.setHpfCutoff(150, 'pre');
      player.setLpfCutoff(900, 'post');
    });
    expect(player.getParams()).toMatchObject({ voiceHighpassFilter: 150, busLowpassFilter: 900 });
    expect(ofType('voice:setHpfCutoff')).toEqual([{ type: 'voice:setHpfCutoff', value: 150 }]);
    expect(bus.setLpfCutoff).toHaveBeenCalledExactlyOnceWith(900);
    expect(bus.setDelayTime).toHaveBeenCalledExactlyOnceWith(0.4);
    expect(bus.setSendAmount).toHaveBeenCalledWith('reverb', 0.3);
    expect(getTestLFOs().at(-1)!.setDepth).toHaveBeenLastCalledWith(50);
    expect(ofType('voice:setGrainLoop')).toEqual([{ type: 'voice:setGrainLoop', value: true }]);
    expect(player.output.gain.value).toBe(0.2);
  });

  it('clamps numbers and ignores unknown keys and unusable values', async () => {
    const { player, changed } = await setup();
    const before = player.getParams();
    player.applyParams({
      volume: 3,
      transpose: -99,
      pitchLFORate: 0,
      glide: NaN,
      grainMix: '1',
      grainLoop: 0.5,
      toString: 1,
      unknown: 1,
    } as never);
    const values = { volume: 1, transpose: -24, pitchLFORate: 0.1 };
    expect(player.getParams()).toEqual({ ...before, ...values });
    expect(changed).toHaveBeenCalledExactlyOnceWith(values);
  });

  it('keeps continuous values between the suggested steps', async () => {
    const { player } = await setup();
    player.applyParams({ feedbackPitch: 0.3, grainPitch: 5.5 });
    expect(player.getParams()).toMatchObject({ feedbackPitch: 0.3, grainPitch: 5.5 });
  });

  it('reads 0 and 1 from older saved data as booleans', async () => {
    const { player, ofType } = await setup();
    player.applyParams({ loopUntilRelease: 1, grainLoop: 1 } as never);
    expect(player.getParams()).toMatchObject({ loopUntilRelease: true, grainLoop: true });
    expect(ofType('voice:setGrainLoop').at(-1).value).toBe(true);
    player.applyParams({ grainLoop: 0 } as never);
    expect(player.getGrainLoop()).toBe(false);
  });

  it('reports only changed values, once per update, from setters too', async () => {
    const { player, changed } = await setup();
    player.applyParams({ volume: 0.5, glide: 0 });
    expect(changed.mock.calls).toEqual([[{ volume: 0.5 }]]);
    player.setVolume(0.5);
    player.applyParams(player.getParams());
    expect(changed).toHaveBeenCalledOnce();
    player.setGrainMix(0.4);
    expect(changed).toHaveBeenLastCalledWith({ grainMix: 0.4 });

    // Writing the values back from a handler doesn't loop.
    player.onMessage('params:changed', ({ values }: any) => player.applyParams(values));
    player.setGrainMix(0.6);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('returns a detached copy from getParams', async () => {
    const { player } = await setup();
    player.getParams().volume = 0;
    expect(player.getParams().volume).toBe(0.75);
  });

  it('fades one side of dry/wet out on each half of the range', async () => {
    const { player, bus } = await setup();
    for (const [dryWet, dry, wet] of [
      [0, 1, 0],
      [0.25, 1, 0.5],
      [0.5, 1, 1],
      [0.75, 0.5, 1],
      [1, 0, 1],
    ]) {
      player.applyParams({ dryWet });
      expect(bus.setDryWetMix).toHaveBeenLastCalledWith({ dry, wet });
    }
  });

  it('applies coupled params once with both values, whatever the key order', async () => {
    const { player, ofType, posted, load, worklet } = await setup();
    await load(2);
    posted.length = 0;
    player.applyParams({ fineTune: 50, transpose: 3 });
    expect(ofType('pool:setTransposeSemitones').map(({ value }) => value)).toEqual([3.5]);

    const start = vi.spyOn(worklet.parameters.get('loopStart')!, 'setValueAtTime');
    const end = vi.spyOn(worklet.parameters.get('loopEnd')!, 'setValueAtTime');
    player.applyParams({ loopEnd: 0.75, loopStart: 0.5 });
    expect(start.mock.calls).toEqual([[1, 0.001]]);
    expect(end.mock.calls).toEqual([[1.5, 0.001]]);
  });

  it('stores trim and loop as fractions and resets them for a new sample', async () => {
    const { player, changed, load, worklet } = await setup();
    player.setLoopStart(0.5); // nothing to take a fraction of yet
    expect(changed).not.toHaveBeenCalled();

    await load(2);
    expect(changed).not.toHaveBeenCalled();
    expect(worklet.parameters.get('trimEnd')!.value).toBe(2);
    player.setLoopStart(0.5);
    player.setLoopDuration(1);
    player.setTrimEnd(9);
    expect(player.getParams()).toMatchObject({ loopStart: 0.25, loopEnd: 0.75, trimEnd: 1 });
    expect(player.loopEnd).toBe(1.5);
    player.setLoopDuration(-0.25);
    expect(player.loopEnd).toBe(0.25);

    changed.mockClear();
    await load(1);
    expect(changed).toHaveBeenCalledExactlyOnceWith({ loopStart: 0, loopEnd: 1 });
    // Unchanged fractions still reach the processor, which holds seconds.
    expect(worklet.parameters.get('trimEnd')!.value).toBe(1);
  });

  it('starts a new player on the engine defaults for modes and toggles', async () => {
    const { player, ofType } = await setup();
    expect(player.getParams()).toMatchObject({
      loopPingPong: false,
      startFromLoop: false,
      panDrift: true,
      gainLFOSync: false,
      pitchLFOSync: false,
      timestretchMode: 'off',
      feedbackMode: 'monophonic',
      playbackDirection: 'forward',
      amWaveform: 'square',
      legatoMode: 'off',
      legatoGlide: 'always',
      legatoIntervalMin: -127,
      legatoIntervalMax: 127,
    });
    expect(ofType('pool:setLegato')).toEqual([
      { type: 'pool:setLegato', value: { mode: 'off', interval: [-127, 127], glide: 'always' } },
    ]);
  });

  it('writes setters for modes and toggles to the params, and init applies them', async () => {
    const values = {
      loopPingPong: true,
      startFromLoop: true,
      panDrift: false,
      gainLFOSync: true,
      pitchLFOSync: true,
      timestretchMode: 'period',
      feedbackMode: 'polyphonic',
      playbackDirection: 'reverse',
      amWaveform: 'triangle',
      legatoMode: 'pitchLoop',
      legatoGlide: 'legato',
      legatoIntervalMin: -2,
      legatoIntervalMax: 5,
    } as const;
    const { player, ofType } = await setup((player) => {
      player.setLoopPingPong(true).setStartFromLoop(true).setPlaybackDirection('reverse');
      player.setPanDriftEnabled(false).setTimestretchMode('period');
      player.syncLFOsToNoteFreq('gain-lfo', true);
      player.syncLFOsToNoteFreq('pitch-lfo', true);
      player.setFeedbackMode('polyphonic');
      player.setFeedbackAmount(0.5);
      player.setModulationWaveform('AM', 'triangle');
      player.setLegato({ mode: 'pitchLoop', interval: [-2, 5], glide: 'legato' });
    });
    expect(player.getParams()).toMatchObject(values);
    expect(player.startFromLoop).toBe(true);
    for (const [type, message] of [
      ['voice:setLoopPingPong', { value: true }],
      ['voice:setStartFromLoop', { value: true }],
      ['voice:setPanDriftEnabled', { value: false }],
      ['voice:setTimestretchMode', { value: 'period' }],
      ['voice:setPlaybackDirection', { playbackDirection: 'reverse' }],
      ['voice:setFeedbackAmount', { value: 0.5 }],
      ['voice:setAmWaveform', { value: 'triangle', dutyCycle: 0.25 }],
      ['pool:setLegato', { value: { mode: 'pitchLoop', interval: [-2, 5], glide: 'legato' } }],
    ] as const) {
      expect(ofType(type)).toEqual([{ type, ...message }]);
    }
    for (const lfo of getTestLFOs().slice(-2)) expect(lfo.setFrequency).not.toHaveBeenCalled();
  });

  it('ignores unknown choices', async () => {
    const { player, changed } = await setup();
    const before = player.getParams();
    player.applyParams({
      timestretchMode: 'splice',
      feedbackMode: 'toString',
      playbackDirection: 0,
      amWaveform: null,
      legatoMode: ['always'],
    } as never);
    player.setFeedbackMode('stereo' as never);
    expect(player.getParams()).toEqual(before);
    expect(changed).not.toHaveBeenCalled();

    player.applyParams({ feedbackMode: 'double-trouble' });
    expect(changed).toHaveBeenCalledExactlyOnceWith({ feedbackMode: 'double-trouble' });
  });

  it('sends the voices a zero feedback amount only when it turns their feedback off', async () => {
    const { player, ofType } = await setup();
    const amounts = () => ofType('voice:setFeedbackAmount').map(({ value }) => value);
    player.setFeedbackAmount(0.4);
    player.applyParams(player.getParams());
    player.setFeedbackMode('monophonic');
    expect(amounts()).toEqual([]);

    player.applyParams({ feedbackMode: 'polyphonic', feedback: 0.6 });
    expect(amounts()).toEqual([0.6]);
    player.setFeedbackMode('monophonic');
    player.setFeedbackAmount(0.3);
    player.applyParams(player.getParams());
    expect(amounts()).toEqual([0.6, 0]);
  });

  it('accepts the legato interval ends in either order', async () => {
    const { player, ofType } = await setup();
    const intervals = () => ofType('pool:setLegato').map(({ value }) => value.interval);
    player.applyParams({ legatoIntervalMin: 7, legatoIntervalMax: -5 });
    player.applyParams({ legatoIntervalMax: -5, legatoIntervalMin: 7 });
    expect(intervals().slice(1)).toEqual([
      [-5, 7],
      [-5, 7],
    ]);
    // Stored as set, so moving one end past the other loses nothing.
    expect(player.getParams()).toMatchObject({ legatoIntervalMin: 7, legatoIntervalMax: -5 });
    player.applyParams({ legatoIntervalMax: 12 });
    expect(intervals().at(-1)).toEqual([7, 12]);

    player.setLegato({ mode: 'always', interval: [1, Infinity] });
    expect(intervals().at(-1)).toEqual([1, 127]);
    // Omitted settings return to their defaults.
    player.setLegato({ mode: 'always' });
    expect(intervals().at(-1)).toEqual([-127, 127]);
  });

  it('keeps the pulse duty cycle until a new one is given', async () => {
    const { player, ofType } = await setup();
    player.setModulationWaveform('AM', 'pulse', { dutyCycle: 0.1 });
    player.applyParams({ amWaveform: 'sine' });
    player.setModulationWaveform('AM', 'pulse');
    player.applyParams({ amDutyCycle: 0.4 });
    expect(ofType('voice:setAmWaveform').slice(1)).toEqual([
      { type: 'voice:setAmWaveform', value: 'pulse', dutyCycle: 0.1 },
      { type: 'voice:setAmWaveform', value: 'sine', dutyCycle: 0.1 },
      { type: 'voice:setAmWaveform', value: 'pulse', dutyCycle: 0.1 },
      { type: 'voice:setAmWaveform', value: 'pulse', dutyCycle: 0.4 },
    ]);
  });
});

describe('SamplePlayer envelope config', () => {
  it('scales duration through the normal update path without storing a second duration', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const changed = vi.fn();
    const player = new SamplePlayer({ context: new EventTarget() as AudioContext });
    const { posted, ofType } = await initTestPlayer(player);
    const envelopesPosted = () => ofType('voice:setEnvelope');
    player.onMessage('envelope:changed', changed);
    const shape = {
      ...envConfig.shape,
      mode: { type: 'sustain' } as const,
      points: [
        { time: 5, value: 0 } as const,
        { time: 6, value: 1, tension: 4 } as const,
        { time: 9, value: 0 } as const,
      ],
    };

    try {
      expect(() => player.updateEnvelope('amp', { durationRatio: 1 })).toThrow(RangeError);
      // A supplied shape is scaled in the same update, before timeScale is applied.
      player.updateEnvelope('amp', { ...envConfig, shape, duration: 2 });
      const config = player.getEnvelope('amp');
      expect(config.shape).toEqual({
        ...shape,
        points: shape.points.map((point, i) => ({ ...point, time: [5, 5.5, 7][i] })),
      });
      expect(shape.points.map((point) => point.time)).toEqual([5, 6, 9]);
      expect(player.getEnvelopeDuration('amp')).toBe(2);
      expect(config.timeScale).toBe(2);
      expect(config).not.toHaveProperty('duration');
      expect(envelopesPosted()).toEqual([
        { type: 'voice:setEnvelope', target: 'gain', value: null },
      ]);
      expect(changed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ config }));

      // A duration-only update scales the stored shape and preserves its other settings.
      player.updateEnvelope('amp', { duration: 8 });
      const resized = player.getEnvelope('amp');
      expect(player.getEnvelopeDuration('amp')).toBe(8);
      expect(resized).toMatchObject({ enabled: false, timeScale: 2 });

      posted.length = 0;
      changed.mockClear();
      for (const duration of [0, -1, NaN, Infinity]) {
        expect(() => player.updateEnvelope('amp', { duration })).toThrow(RangeError);
      }
      expect(player.getEnvelope('amp')).toEqual(resized);
      expect(envelopesPosted()).toEqual([]);
      expect(changed).not.toHaveBeenCalled();

      const sampleDuration = 10007 / 48000;
      const durationGetter = vi
        .spyOn(player, 'sampleDuration', 'get')
        .mockReturnValue(sampleDuration);
      try {
        player.updateEnvelope('amp', {
          shape: {
            ...envConfig.shape,
            points: [
              { time: 0, value: 0 },
              { time: 0.3, value: 1 },
            ],
          },
          durationRatio: 1,
        });
        expect(player.getEnvelopeDuration('amp')).toBe(sampleDuration);
        expect(player.getEnvelope('amp')).not.toHaveProperty('durationRatio');
        player.updateEnvelope('amp', { durationRatio: 2 });
        expect(player.getEnvelopeDuration('amp')).toBe(sampleDuration * 2);
        player.updateEnvelope('amp', { durationRatio: 0.5 });
        expect(player.getEnvelopeDuration('amp')).toBe(sampleDuration / 2);

        const before = player.getEnvelope('amp');
        changed.mockClear();
        posted.length = 0;
        for (const durationRatio of [0, -1, NaN, Infinity, -Infinity]) {
          expect(() => player.updateEnvelope('amp', { durationRatio })).toThrow(RangeError);
        }
        expect(() => player.updateEnvelope('amp', { duration: 1, durationRatio: 1 })).toThrow(
          TypeError,
        );
        expect(player.getEnvelope('amp')).toEqual(before);
        expect(changed).not.toHaveBeenCalled();
        expect(envelopesPosted()).toEqual([]);
      } finally {
        durationGetter.mockRestore();
      }
    } finally {
      player.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('resets an envelope to defaults at the current sample duration', async () => {
    const { SamplePlayer } = await import('./SamplePlayer');
    const updateEnvelope = vi.fn();
    const player = Object.assign(Object.create(SamplePlayer.prototype), {
      updateEnvelope,
    }) as SamplePlayer;
    Object.defineProperty(player, 'sampleDuration', { value: 4 });

    player.resetEnvelope('pitch');

    expect(updateEnvelope).toHaveBeenCalledWith(
      'pitch',
      createDefaultSampleEnvelopeConfig('pitch', 4),
    );
  });

  it('posts a detached snapshot once for every voice and emits once', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    const { SamplePlayer } = await import('./SamplePlayer');
    const changed = vi.fn();
    const input: EnvelopeConfig = {
      ...envConfig,
      enabled: true,
      shape: {
        ...envConfig.shape,
        points: envConfig.shape.points.map((point) => ({ ...point })),
      },
    };
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const player = new SamplePlayer({
      context: new EventTarget() as AudioContext,
      polyphony: 2,
    });
    const { ofType } = await initTestPlayer(player);
    player.onMessage('envelope:changed', changed);

    try {
      player.updateEnvelope('amp', input);
      changed.mockClear();
      player.updateEnvelope('amp', { depth: 0.5 });
      (input.shape.points[0] as { value: number }).value = 99;

      // One untagged message per update reaches both voices.
      const envelopes = ofType('voice:setEnvelope');
      expect(envelopes).toHaveLength(2);
      envelopes.forEach((message) => expect(message).not.toHaveProperty('voice'));
      expect(player.getEnvelope('amp').shape.points[0].value).toBe(0);
      expect(player.getEnvelope('amp').depth).toBe(0.5);
      expect(envelopes[1].value).toMatchObject({ depth: 0.5 });
      expect(changed).toHaveBeenCalledOnce();
      expect(changed).toHaveBeenCalledWith({
        type: 'envelope:changed',
        senderId: player.nodeId,
        id: 'amp',
        config: expect.objectContaining({ enabled: true, depth: 0.5 }),
      });
      player.updateEnvelope('amp', { depth: -0.25 });
      expect(player.getEnvelope('amp')).toMatchObject({ depth: -0.25 });
      player.updateEnvelope('amp', { depth: 0.75 });
      expect(player.getEnvelope('amp')).toMatchObject({ depth: 0.75 });
      expect(player.getEnvelope('amp')).not.toHaveProperty('amount');
      expect(player.getEnvelope('amp').depth).toBe(0.75);
    } finally {
      player.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('rejects invalid snapshots before mutating voices', async () => {
    const { SamplePlayer } = await import('./SamplePlayer');
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const player = new SamplePlayer({ context: new EventTarget() as AudioContext });
    const { posted } = await initTestPlayer(player);
    posted.length = 0;

    expect(() => player.updateEnvelope('amp', { ...envConfig, timeScale: 0 })).toThrowError(
      'Invalid envelope settings',
    );
    expect(() =>
      player.updateEnvelope('amp', {
        ...envConfig,
        playbackRateSync: 'yes' as unknown as boolean,
      }),
    ).toThrowError('Invalid envelope settings');
    expect(() =>
      player.updateEnvelope('amp', {
        ...envConfig,
        shape: { ...envConfig.shape, releasePoint: 99 },
      }),
    ).toThrowError('Invalid envelope settings');
    expect(posted).toEqual([]);
    player.dispose();
    vi.unstubAllGlobals();
  });
});

describe('SamplePlayer context watch', () => {
  it('waits for each flush acknowledgement and rejects pending flushes on disposal', async () => {
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const player = new SamplePlayer({ context: new EventTarget() as AudioContext });
    try {
      await expect(player.flushMessages()).rejects.toThrow('SamplePlayer is not initialized');
      const { report, ofType } = await initTestPlayer(player);
      const firstDone = vi.fn();
      const secondDone = vi.fn();
      const first = player.flushMessages().then(firstDone);
      const second = player.flushMessages().then(secondDone);
      const [a, b] = ofType('flush');

      report({ type: 'flushed', id: b.id });
      await second;
      expect(secondDone).toHaveBeenCalledOnce();
      expect(firstDone).not.toHaveBeenCalled();
      report({ type: 'flushed', id: a.id });
      await first;
      expect(firstDone).toHaveBeenCalledOnce();

      const pending = expect(player.flushMessages()).rejects.toThrow('SamplePlayer is disposed');
      player.dispose();
      await pending;
      await expect(player.flushMessages()).rejects.toThrow('SamplePlayer is disposed');
    } finally {
      player.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('distinguishes disposal from initialization and ignores late note calls', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const { getNodeById } = await import('../../node-store');
    const player = new SamplePlayer({
      context: new EventTarget() as AudioContext,
      polyphony: 2,
    });
    expect(player.initialized).toBe(false);
    expect(player.disposed).toBe(false);
    const { worklet, ofType } = await initTestPlayer(player);
    const close = vi.spyOn(worklet.port, 'close');
    expect(player.initialized).toBe(true);
    expect(player.disposed).toBe(false);

    player.dispose();
    player.dispose();
    expect(close).toHaveBeenCalledOnce();
    expect(getNodeById(player.nodeId)).toBeNull();
    expect(player.initialized).toBe(false);
    expect(player.disposed).toBe(true);
    expect(player.play(60)).toBeNull();
    expect(player.release(60)).toBe(player);
    expect(player.releaseAll()).toBe(player);
    expect(ofType('pool:allNotesOff')).toHaveLength(1);
    await expect(player.init()).rejects.toThrow('SamplePlayer is disposed');
    await expect(player.cropSample()).rejects.toThrow('SamplePlayer is disposed');
    await expect(player.commitPitch()).rejects.toThrow('SamplePlayer is disposed');
    vi.unstubAllGlobals();
  });

  it('warns and emits context:closed when its context closes, until disposed', async () => {
    vi.resetModules();
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal('GainNode', class {});
    vi.doMock('@/nodes/params', async (importOriginal) => ({
      ...(await importOriginal<object>()),
      MacroParam: class {
        dispose() {}
      },
    }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { SamplePlayer } = await import('./SamplePlayer');

    const context = Object.assign(new EventTarget(), { state: 'running' });
    const player = new SamplePlayer({ context: context as unknown as AudioContext });
    const closed = vi.fn();
    player.onMessage('context:closed', closed);

    context.dispatchEvent(new Event('statechange'));
    expect(warn).not.toHaveBeenCalled();

    context.state = 'closed';
    context.dispatchEvent(new Event('statechange'));
    expect(warn).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();

    player.dispose();
    context.dispatchEvent(new Event('statechange'));
    expect(warn).toHaveBeenCalledOnce();

    warn.mockRestore();
    vi.doUnmock('@/nodes/params');
    vi.unstubAllGlobals();
  });

  it('disposes itself when init fails', async () => {
    vi.resetModules();
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    vi.doMock('@/nodes/params', async (importOriginal) => ({
      ...(await importOriginal<object>()),
      MacroParam: class {
        dispose() {}
      },
    }));
    vi.doMock('@/nodes/master/createInstrumentBus', () => ({
      createInstrumentBus: () => Promise.reject(new Error('boom')),
    }));
    const { SamplePlayer } = await import('./SamplePlayer');
    const { getNodeById } = await import('../../node-store');

    const context = Object.assign(new EventTarget(), { state: 'running' });
    const removeListener = vi.spyOn(context, 'removeEventListener');
    const player = new SamplePlayer({ context: context as unknown as AudioContext });
    expect(getNodeById(player.nodeId)).toBe(player);

    await expect(player.init()).rejects.toThrow('Failed to initialize SamplePlayer: boom');
    expect(getNodeById(player.nodeId)).toBeNull();
    expect(removeListener).toHaveBeenCalledWith('statechange', expect.any(Function));

    vi.doUnmock('@/nodes/params');
    vi.doUnmock('@/nodes/master/createInstrumentBus');
    vi.unstubAllGlobals();
  });
});

it.each([null, 'linear', 'sinc'] as const)(
  'preserves interpolation selected before initialization: %s',
  async (mode) => {
    vi.resetModules();
    vi.doUnmock('@/nodes/params');
    vi.doUnmock('@/nodes/master/createInstrumentBus');
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const context = Object.assign(new EventTarget(), { currentTime: 0 });
    const player = new SamplePlayer({ context: context as unknown as AudioContext });
    try {
      expect(() => player.setInterpolation('sync' as never)).toThrow(RangeError);
      if (mode !== null) {
        player.setInterpolation('hermite');
        expect(player.setInterpolation(mode)).toBe(player);
      }
      const { ofType } = await initTestPlayer(player);
      const modes = () => ofType('voice:setInterpolation').map((message) => message.value);
      expect(modes()).toEqual(mode === null ? [] : [mode]);
      player.setInterpolation('linear');
      expect(modes().at(-1)).toBe('linear');
    } finally {
      player.dispose();
      vi.unstubAllGlobals();
    }
  },
);

it('mirrors voice reports and passes on only those about the note each voice plays', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class {});
  vi.stubGlobal(
    'GainNode',
    class {
      connect() {}
      disconnect() {}
    },
  );
  const { SamplePlayer } = await import('./SamplePlayer');
  const context = Object.assign(new EventTarget(), { currentTime: 0 });
  const player = new SamplePlayer({ context: context as unknown as AudioContext, polyphony: 2 });
  const { report } = await initTestPlayer(player);
  const upstream: any[] = [];
  for (const type of [
    'voice:started',
    'voice:retuned',
    'voice:releasing',
    'voice:stopped',
    'loop:range',
  ]) {
    player.onMessage(type, (message: object) => upstream.push(message));
  }
  const started = {
    type: 'voice:started',
    velocity: 100,
    timestamp: 0,
    glideTime: 0,
    glideFromMidiNote: null,
  };
  const range = { type: 'loop:range', loopStart: 0, loopEnd: 1 };

  try {
    report({ ...started, voice: 0, triggerId: 1, midiNote: 60, glideFromMidiNote: null });
    report({ ...range, voice: 0, triggerId: 0 }); // an earlier note's
    report({ ...range, voice: 0, triggerId: 1, idle: true }); // the next note's
    report({ ...range, voice: 0, triggerId: 1 });
    report({ ...range, voice: 1, triggerId: 1 }); // a free voice
    report({ type: 'voice:retuned', voice: 0, midiNote: 64, timestamp: 0, glideTime: 0 });
    // Stolen for a new note: the old one stops without a report of its own.
    report({ ...started, voice: 0, triggerId: 2, midiNote: 67, glideFromMidiNote: null });
    report({ type: 'voice:ended', voice: 0, triggerId: 1 });
    report({ type: 'voice:releasing', voice: 0 });
    report({ type: 'voice:ended', voice: 0, triggerId: 2 });
    report({ type: 'voice:releasing', voice: 0 });
    report({ ...started, voice: 1, triggerId: 3, midiNote: 72, glideFromMidiNote: null });
    player.dispose(); // stops what still sounds

    const voiceId = upstream[0].voiceId;
    expect(voiceId).toBe(`${player.nodeId}-voice-0`);
    expect(upstream.slice(0, 3)).toEqual([
      { ...started, senderId: voiceId, voiceId, midiNote: 60 },
      { type: 'loop:range', senderId: voiceId, voiceId, midiNote: 60, loopStart: 0, loopEnd: 1 },
      {
        type: 'voice:retuned',
        senderId: voiceId,
        voiceId,
        midiNote: 64,
        timestamp: 0,
        glideTime: 0,
      },
    ]);
    expect(upstream.map(({ type, midiNote }) => [type, midiNote])).toEqual([
      ['voice:started', 60],
      ['loop:range', 60],
      ['voice:retuned', 64],
      ['voice:stopped', 64],
      ['voice:started', 67],
      ['voice:releasing', 67],
      ['voice:stopped', 67],
      ['voice:started', 72],
      ['voice:stopped', 72],
    ]);
    expect(upstream.at(-1).voiceId).not.toBe(voiceId);
  } finally {
    player.dispose();
    vi.unstubAllGlobals();
  }
});

describe('SamplePlayer with the real audio-thread voice pool', () => {
  let player: SamplePlayer | undefined;

  afterEach(() => {
    player?.dispose();
    player = undefined;
    vi.unstubAllGlobals();
  });

  /** The port reaches a real VoicePool at once, so a test reads its decision on the next line. */
  async function setup(beforeInit?: (player: SamplePlayer) => void) {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const { VoicePool } = await import('../../../worklets/processors/play/engine/voice-pool.js');
    const context = Object.assign(new EventTarget(), {
      currentTime: 0,
      sampleRate: 48000,
    }) as AudioContext;
    const pool = new VoicePool();
    const slots = [0, 1, 2].map((index) => {
      const voice = {
        loopEnabled: true,
        isInPitchLoop: false,
        start() {},
        stop() {},
        release() {},
        setTuningMidiNote() {},
      };
      return pool.addVoice(voice, {
        postMessage: (message: object) => test.report({ ...message, voice: index }),
      });
    });
    player = new SamplePlayer({ context, polyphony: slots.length });
    beforeInit?.(player);
    const test = await initTestPlayer(player, {
      onPost: (message) => {
        if (message.type === 'pool:setLegato') pool.allocator.legato = message.value;
        else if (message.type === 'pool:setTransposeSemitones')
          pool.setTransposeSemitones(message.value, 0);
        else if (message.type === 'pool:setPitchKeytrack') pool.setPitchKeytrack(message.value, 0);
        else if (message.type.startsWith('pool:')) {
          pool.schedule(message);
          pool.advance(Infinity);
        } else if (message.type === 'voice:setBuffer') {
          test.report({ type: 'voice:loaded' });
        }
      },
    });
    const data = new Float32Array([0.5]);
    await player.loadAudio(
      {
        length: 1,
        duration: 1,
        numberOfChannels: 1,
        sampleRate: 48000,
        getChannelData: () => data,
        copyFromChannel: (destination: Float32Array) => destination.set(data),
      } as unknown as AudioBuffer,
      { skipPreProcessing: true },
    );
    const playing = () => slots.filter((slot) => slot.state === 'PLAYING').length;
    return { player, slots, playing, ...test };
  }

  it('releases only deferred keys and drains multiple pitches and counts once', async () => {
    const { player, slots, playing, ofType } = await setup();
    const allNotesOffBefore = ofType('pool:allNotesOff').length;
    player.play(60);
    player.play(64);
    player.play(67);
    player.setSustainPedal(true);
    expect(player.holdEnabled).toBe(false);
    player.release(64, 10);
    player.release(64);
    player.release(67);
    expect(playing()).toBe(3);
    expect(ofType('pool:noteOff')).toEqual([]);

    player.setSustainPedal(false);
    expect(slots.find((slot) => slot.midiNote === 60)?.state).toBe('PLAYING');
    expect(playing()).toBe(1);
    expect(ofType('pool:allNotesOff')).toHaveLength(allNotesOffBefore);
    expect(ofType('pool:noteOff').map(({ midiNote }) => midiNote)).toEqual([64, 64, 67]);
    player.setSustainPedal(false);
    expect(ofType('pool:noteOff')).toHaveLength(3);
    player.release(60);
    expect(playing()).toBe(0);
  });

  it('returns a legato voice to a still-held key on pedal-up', async () => {
    const { player, slots } = await setup();
    player.setLegato({ mode: 'always' });
    player.play(60);
    player.play(64);
    player.setSustainPedal(true);
    player.release(64);
    expect(slots[0].midiNote).toBe(64);
    player.setSustainPedal(false);
    expect(slots[0].state).toBe('PLAYING');
    expect(slots[0].midiNote).toBe(60);
  });

  it.each(['hold', 'lock'] as const)('keeps explicit %s independent of the pedal', async (mode) => {
    const { player, playing, ofType } = await setup();
    const allNotesOffBefore = ofType('pool:allNotesOff').length;
    const setHold = (enabled: boolean) =>
      mode === 'hold' ? player.setHoldEnabled(enabled) : player.setHoldLocked(enabled);
    player.play(60);
    player.setSustainPedal(true);
    player.release(60);
    setHold(true);
    player.setSustainPedal(false);
    expect(playing()).toBe(1);
    expect(ofType('pool:noteOff')).toEqual([]);
    expect(ofType('pool:allNotesOff')).toHaveLength(allNotesOffBefore);
    setHold(false);
    expect(playing()).toBe(0);
    expect(ofType('pool:allNotesOff')).toHaveLength(allNotesOffBefore + 1);

    // Disabling explicit hold while the pedal stays down keeps release-all semantics.
    setHold(true);
    player.setSustainPedal(true);
    player.play(64);
    player.release(64);
    setHold(false);
    expect(playing()).toBe(0);
    player.play(67);
    player.release(67);
    expect(playing()).toBe(1);
    player.setSustainPedal(false);
    expect(playing()).toBe(0);
    expect(ofType('pool:noteOff').map(({ midiNote }) => midiNote)).toEqual([67]);
  });

  it('preserves ordinary pedal looping and a loop enabled before pedal-down', async () => {
    const { player, ofType } = await setup();
    const loop = () => ofType('voice:setLoopEnabled').map((message) => message.value);
    player.setSustainPedal(true);
    expect(loop().at(-1)).toBe(true);
    player.setSustainPedal(false);
    expect(loop().at(-1)).toBe(false);
    player.setLoopEnabled(true);
    const count = loop().length;
    player.setSustainPedal(true);
    player.setSustainPedal(false);
    expect(loop()).toHaveLength(count);
  });

  it('applies a transpose set before init to the processor and voice start options', async () => {
    const { player, slots, ofType } = await setup((player) => player.transpose(12));
    expect(ofType('pool:setTransposeSemitones')[0].value).toBe(12);
    expect(ofType('voice:setAmOctaveOffset')[0]).toEqual({
      type: 'voice:setAmOctaveOffset',
      value: 1,
    });
    const start = vi.spyOn(slots[0].voice, 'start');
    player.play(60);
    // VoicePool forwards transposedMidiNote = 72 to voice effects (feedback, AM).
    expect(start).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      expect.objectContaining({ tuningMidiNote: 72, transposedMidiNote: 72 }),
    );
  });

  it('schedules both loop edges at one event time even if the audio clock advances', async () => {
    const { player, worklet } = await setup();
    const start = vi.spyOn(worklet.parameters.get('loopStart')!, 'setValueAtTime');
    const end = vi.spyOn(worklet.parameters.get('loopEnd')!, 'setValueAtTime');
    vi.spyOn(player, 'now', 'get')
      .mockReturnValueOnce(2)
      .mockReturnValue(2 + 128 / 48000);

    player.setLoopRange(0.1, 0.2);

    expect(start.mock.calls).toEqual([[0.1, 2.001]]);
    expect(end.mock.calls).toEqual([[0.2, 2.001]]);
  });

  it('schedules both trim edges at one event time even if the audio clock advances', async () => {
    const { player, worklet } = await setup();
    const start = vi.spyOn(worklet.parameters.get('trimStart')!, 'setValueAtTime');
    const end = vi.spyOn(worklet.parameters.get('trimEnd')!, 'setValueAtTime');
    vi.spyOn(player, 'now', 'get')
      .mockReturnValueOnce(2)
      .mockReturnValue(2 + 128 / 48000);

    player.setTrimRange(0.1, 0.5);

    expect(start.mock.calls).toEqual([[0.1, 2.001]]);
    expect(end.mock.calls).toEqual([[0.5, 2.001]]);
    expect(player.trimStart).toBe(0.1);
    expect(player.trimEnd).toBe(0.5);
  });

  it('sets and reads individual trim edges via setTrimStart/setTrimEnd and trimStart/trimEnd', async () => {
    const { player, worklet } = await setup();
    const start = vi.spyOn(worklet.parameters.get('trimStart')!, 'setValueAtTime');
    const end = vi.spyOn(worklet.parameters.get('trimEnd')!, 'setValueAtTime');

    player.setTrimStart(0.1);
    expect(start).toHaveBeenCalledWith(0.1, expect.any(Number));
    expect(player.trimStart).toBe(0.1);

    player.setTrimEnd(0.5);
    expect(end).toHaveBeenCalledWith(0.5, expect.any(Number));
    expect(player.trimEnd).toBe(0.5);
  });

  it('rejects a non-finite trim edge without touching either param', async () => {
    const { player, worklet } = await setup();
    const start = worklet.parameters.get('trimStart')!;
    const end = worklet.parameters.get('trimEnd')!;
    const calls = [
      vi.spyOn(start, 'cancelScheduledValues'),
      vi.spyOn(start, 'setValueAtTime'),
      vi.spyOn(end, 'cancelScheduledValues'),
      vi.spyOn(end, 'setValueAtTime'),
    ];

    expect(() => player.setTrimRange(0.1, NaN)).toThrow(RangeError);
    for (const spy of calls) expect(spy).not.toHaveBeenCalled();
  });

  it('posts note-off untagged at the scheduled time', async () => {
    const { player, ofType } = await setup();
    player.transpose(2);
    player.play(60);
    player.release(60, 0.5);
    expect(ofType('pool:noteOff')).toEqual([
      { type: 'pool:noteOff', midiNote: 60, timestamp: 0.5 },
    ]);
  });

  it('posts samplerParams grain and loop glide defaults during init', async () => {
    const { samplerParams } = await import('./sampler-params');
    const { ofType } = await setup();

    expect(ofType('voice:setLoopLengthGlide')).toEqual([
      { type: 'voice:setLoopLengthGlide', value: samplerParams.loopLengthGlide.defaultValue },
    ]);
    expect(ofType('voice:setLoopPositionGlide')).toEqual([
      { type: 'voice:setLoopPositionGlide', value: samplerParams.loopPositionGlide.defaultValue },
    ]);
    expect(ofType('voice:setLoopUntilRelease')).toEqual([
      {
        type: 'voice:setLoopUntilRelease',
        value: samplerParams.loopUntilRelease.defaultValue,
      },
    ]);
    expect(ofType('voice:setGrainMix')).toEqual([
      { type: 'voice:setGrainMix', value: samplerParams.grainMix.defaultValue },
    ]);
    expect(ofType('voice:setGrainSize')).toEqual([
      { type: 'voice:setGrainSize', value: samplerParams.grainSize.defaultValue },
    ]);
    expect(ofType('voice:setGrainStartRandom')).toEqual([
      { type: 'voice:setGrainStartRandom', value: samplerParams.grainStartRandom.defaultValue },
    ]);
    expect(ofType('voice:setGrainDensity')).toEqual([
      { type: 'voice:setGrainDensity', value: samplerParams.grainDensity.defaultValue },
    ]);
    expect(ofType('voice:setGrainShape')).toEqual([
      { type: 'voice:setGrainShape', value: samplerParams.grainShape.defaultValue },
    ]);
    expect(ofType('voice:setGrainLoop')).toEqual([
      { type: 'voice:setGrainLoop', value: samplerParams.grainLoop.defaultValue },
    ]);
    expect(ofType('voice:setGrainPitch')).toEqual([
      { type: 'voice:setGrainPitch', value: samplerParams.grainPitch.defaultValue },
    ]);
    expect(ofType('voice:setGrainDetune')).toEqual([
      { type: 'voice:setGrainDetune', value: samplerParams.grainDetune.defaultValue },
    ]);
    expect(ofType('voice:setGrainSpread')).toEqual([
      { type: 'voice:setGrainSpread', value: samplerParams.grainSpread.defaultValue },
    ]);
    expect(ofType('voice:setEffectChain')).toEqual([
      { type: 'voice:setEffectChain', value: ['am', 'hpf', 'feedback', 'lpf'] },
    ]);
    expect(ofType('voice:setHpfCutoff')).toEqual([
      {
        type: 'voice:setHpfCutoff',
        value: samplerParams.voiceHighpassFilter.defaultValue,
      },
    ]);
    expect(ofType('voice:setLpfCutoff')).toEqual([
      {
        type: 'voice:setLpfCutoff',
        value: samplerParams.voiceLowpassFilter.defaultValue,
      },
    ]);
    expect(ofType('voice:setFeedbackDecay')).toEqual([
      { type: 'voice:setFeedbackDecay', value: samplerParams.feedbackDecay.defaultValue },
    ]);
    expect(ofType('voice:setFeedbackLowpassCutoff')).toEqual([
      {
        type: 'voice:setFeedbackLowpassCutoff',
        value: samplerParams.feedbackLpf.defaultValue,
      },
    ]);
    expect(ofType('voice:setFeedbackPitchScale')).toEqual([
      {
        type: 'voice:setFeedbackPitchScale',
        value: samplerParams.feedbackPitch.defaultValue,
      },
    ]);
    expect(ofType('voice:setFeedbackAmount')).toEqual([]); // voices start at zero
  });

  it('routes feedback controls and mode switches between bus and processor', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const bus = {
      setFeedbackAmount: vi.fn(),
      setFeedbackDecay: vi.fn(),
      setFeedbackLowpassCutoff: vi.fn(),
      setFeedbackPitchScale: vi.fn(),
    };
    const { SamplePlayer } = await import('./SamplePlayer');
    const context = Object.assign(new EventTarget(), {
      currentTime: 0,
      sampleRate: 48000,
      destination: {},
    }) as unknown as AudioContext;

    player = new SamplePlayer({ context, polyphony: 2 });
    const { ofType } = await initTestPlayer(player, { bus });

    // Default monophonic mode sends amount only to the bus.
    player.setFeedbackAmount(0.6);
    expect(bus.setFeedbackAmount).toHaveBeenLastCalledWith(0.6);
    expect(ofType('voice:setFeedbackAmount')).toEqual([]); // voices start at zero

    // Switching to polyphonic transfers the stored amount to the processor and zeroes the bus.
    player.setFeedbackMode('polyphonic');
    expect(bus.setFeedbackAmount).toHaveBeenLastCalledWith(0);
    expect(ofType('voice:setFeedbackAmount').at(-1)).toEqual({
      type: 'voice:setFeedbackAmount',
      value: 0.6,
    });

    // Double-trouble sends to both.
    player.setFeedbackMode('double-trouble');
    expect(bus.setFeedbackAmount).toHaveBeenLastCalledWith(0.6);
    expect(ofType('voice:setFeedbackAmount').at(-1)).toEqual({
      type: 'voice:setFeedbackAmount',
      value: 0.6,
    });

    // Switching back to monophonic preserves amount on the bus and zeroes voices.
    player.setFeedbackMode('monophonic');
    expect(bus.setFeedbackAmount).toHaveBeenLastCalledWith(0.6);
    expect(ofType('voice:setFeedbackAmount').at(-1)).toEqual({
      type: 'voice:setFeedbackAmount',
      value: 0,
    });

    // Shared feedback parameters forward to both bus and processor.
    player.setFeedbackDecay(0.4);
    player.setFeedbackLowpassCutoff(4000);
    player.setFeedbackPitchScale(2);
    expect(bus.setFeedbackDecay).toHaveBeenCalledWith(0.4);
    expect(bus.setFeedbackLowpassCutoff).toHaveBeenCalledWith(4000);
    expect(bus.setFeedbackPitchScale).toHaveBeenCalledWith(2);
    expect(ofType('voice:setFeedbackDecay').at(-1)).toEqual({
      type: 'voice:setFeedbackDecay',
      value: 0.4,
    });
    expect(ofType('voice:setFeedbackLowpassCutoff').at(-1)).toEqual({
      type: 'voice:setFeedbackLowpassCutoff',
      value: 4000,
    });
    expect(ofType('voice:setFeedbackPitchScale').at(-1)).toEqual({
      type: 'voice:setFeedbackPitchScale',
      value: 2,
    });
  });

  it('replays pre-init feedback settings to both the bus and processor during init', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const bus = {
      setFeedbackAmount: vi.fn(),
      setFeedbackDecay: vi.fn(),
      setFeedbackLowpassCutoff: vi.fn(),
      setFeedbackPitchScale: vi.fn(),
    };
    const { SamplePlayer } = await import('./SamplePlayer');
    const context = Object.assign(new EventTarget(), {
      currentTime: 0,
      sampleRate: 48000,
      destination: {},
    }) as unknown as AudioContext;

    player = new SamplePlayer({ context, polyphony: 2 });
    player.setFeedbackAmount(0.7);
    player.setFeedbackDecay(0.45);
    player.setFeedbackLowpassCutoff(3200);
    player.setFeedbackPitchScale(2);

    const { ofType } = await initTestPlayer(player, { bus });

    // Default monophonic mode sends the stored amount only to the bus.
    expect(bus.setFeedbackAmount).toHaveBeenCalledWith(0.7);
    expect(bus.setFeedbackDecay).toHaveBeenCalledWith(0.45);
    expect(bus.setFeedbackLowpassCutoff).toHaveBeenCalledWith(3200);
    expect(bus.setFeedbackPitchScale).toHaveBeenCalledWith(2);
    expect(ofType('voice:setFeedbackAmount')).toEqual([]); // voices start at zero
    expect(ofType('voice:setFeedbackDecay')).toEqual([
      { type: 'voice:setFeedbackDecay', value: 0.45 },
    ]);
    expect(ofType('voice:setFeedbackLowpassCutoff')).toEqual([
      { type: 'voice:setFeedbackLowpassCutoff', value: 3200 },
    ]);
    expect(ofType('voice:setFeedbackPitchScale')).toEqual([
      { type: 'voice:setFeedbackPitchScale', value: 2 },
    ]);
  });

  it('routes pre-FX filter cutoffs to the processor and derives filter envelope availability from voiceSignalChain', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const bus = { setLpfCutoff: vi.fn(), setHpfCutoff: vi.fn() };
    const { SamplePlayer } = await import('./SamplePlayer');
    const context = Object.assign(new EventTarget(), {
      currentTime: 0,
      sampleRate: 48000,
      destination: {},
    }) as unknown as AudioContext;

    player = new SamplePlayer({
      context,
      polyphony: 2,
      voiceSignalChain: ['am', 'hpf', 'feedback'],
    });
    expect(player.envelopeIds).toEqual([]);
    const { ofType } = await initTestPlayer(player, { bus });
    bus.setHpfCutoff.mockClear();
    bus.setLpfCutoff.mockClear();
    expect(player.envelopeIds).toEqual(['amp', 'pitch', 'pan', 'loopEnd']);
    expect(ofType('voice:setEffectChain')).toEqual([
      { type: 'voice:setEffectChain', value: ['am', 'hpf', 'feedback'] },
    ]);

    player.setLpfCutoff(1200, 'pre');
    expect(ofType('voice:setLpfCutoff').at(-1)).toEqual({
      type: 'voice:setLpfCutoff',
      value: 1200,
    });
    expect(bus.setLpfCutoff).not.toHaveBeenCalled();

    player.setLpfCutoff(800, 'all');
    expect(ofType('voice:setLpfCutoff').at(-1)).toEqual({ type: 'voice:setLpfCutoff', value: 800 });
    expect(bus.setLpfCutoff).toHaveBeenCalledWith(800);

    player.setHpfCutoff(250, 'pre');
    expect(ofType('voice:setHpfCutoff').at(-1)).toEqual({ type: 'voice:setHpfCutoff', value: 250 });
    expect(bus.setHpfCutoff).not.toHaveBeenCalled();

    player.setHpfCutoff(300, 'post');
    expect(ofType('voice:setHpfCutoff')).toHaveLength(2); // init + pre only
    expect(bus.setHpfCutoff).toHaveBeenCalledWith(300);

    player.setHpfCutoff(120, 'all');
    expect(ofType('voice:setHpfCutoff').at(-1)).toEqual({ type: 'voice:setHpfCutoff', value: 120 });
    expect(bus.setHpfCutoff).toHaveBeenLastCalledWith(120);

    // Both default to the voice filters, and the getters read those.
    bus.setHpfCutoff.mockClear();
    bus.setLpfCutoff.mockClear();
    player.setHpfCutoff(90);
    player.setLpfCutoff(5000);
    expect([player.getHpfCutoff(), player.getLpfCutoff()]).toEqual([90, 5000]);
    expect(bus.setHpfCutoff).not.toHaveBeenCalled();
    expect(bus.setLpfCutoff).not.toHaveBeenCalled();

    expect(() => new SamplePlayer({ context, voiceSignalChain: ['lpf', 'lpf'] })).toThrow(
      new TypeError('Voice signal chain cannot contain duplicate nodes'),
    );
    expect(() => new SamplePlayer({ context, polyphony: 0 })).toThrow(RangeError);
  });

  it('taps the voice mix as one gain stage, unless voices are excluded', async () => {
    const { SamplePlayer } = await import('./SamplePlayer');
    const context = Object.assign(new EventTarget(), { currentTime: 0 }) as unknown as AudioContext;
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    player = new SamplePlayer({ context, polyphony: 2 });
    const { worklet } = await initTestPlayer(player, { bus: { getGainStages: () => ({}) } });
    expect(player.getGainStages()).toEqual({ 'voice.out': worklet, masterOut: player.output });
    expect(player.getGainStages({ includeVoices: false })).toEqual({ masterOut: player.output });
  });

  it('toggles loopUntilRelease via setter and samplerParams', async () => {
    const { player, ofType, posted } = await setup();
    expect(player.loopUntilRelease).toBe(false);

    posted.length = 0;
    player.setLoopUntilRelease(true);
    expect(player.loopUntilRelease).toBe(true);
    expect(ofType('voice:setLoopUntilRelease')).toEqual([
      { type: 'voice:setLoopUntilRelease', value: true },
    ]);

    posted.length = 0;
    player.applyParams({ loopUntilRelease: false });
    expect(player.loopUntilRelease).toBe(false);
    expect(ofType('voice:setLoopUntilRelease')).toEqual([
      { type: 'voice:setLoopUntilRelease', value: false },
    ]);
  });

  it('replays pre-init AM settings and routes AM controls to the processor', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('AudioWorkletNode', class {});
    vi.stubGlobal(
      'GainNode',
      class {
        connect() {}
        disconnect() {}
      },
    );
    const { SamplePlayer } = await import('./SamplePlayer');
    const context = Object.assign(new EventTarget(), {
      currentTime: 0,
      sampleRate: 48000,
      destination: {},
    }) as unknown as AudioContext;

    player = new SamplePlayer({ context, polyphony: 2 });
    player.setModulationDepth('AM', 0.6);
    player.setAMModOctaveOffset(-2);
    player.setModulationWaveform('AM', 'pulse', { dutyCycle: 0.25 });

    const { ofType } = await initTestPlayer(player);
    expect(ofType('voice:setAmDepth')).toEqual([{ type: 'voice:setAmDepth', value: 0.6 }]);
    expect(ofType('voice:setAmOctaveOffset')).toEqual([
      { type: 'voice:setAmOctaveOffset', value: -2 },
    ]);
    expect(ofType('voice:setAmWaveform')).toEqual([
      { type: 'voice:setAmWaveform', value: 'pulse', dutyCycle: 0.25 },
    ]);

    player.setModulationDepth('AM', 0.3);
    player.setAMModOctaveOffset(3);
    player.setModulationWaveform('AM', 'sawtooth');
    expect(ofType('voice:setAmDepth').at(-1)).toEqual({ type: 'voice:setAmDepth', value: 0.3 });
    expect(ofType('voice:setAmOctaveOffset').at(-1)).toEqual({
      type: 'voice:setAmOctaveOffset',
      value: 3,
    });
    expect(ofType('voice:setAmWaveform').at(-1)).toEqual({
      type: 'voice:setAmWaveform',
      value: 'sawtooth',
      dutyCycle: 0.25,
    });

    // Defaults to square.
    player.setModulationWaveform();
    expect(ofType('voice:setAmWaveform').at(-1)).toEqual({
      type: 'voice:setAmWaveform',
      value: 'square',
      dutyCycle: 0.25,
    });

    // Unsupported waveforms warn and fall back to square.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      player.setModulationWaveform('AM', 'supersaw' as unknown as OscillatorWaveform);
      expect(warn).toHaveBeenCalledOnce();
      expect(ofType('voice:setAmWaveform').at(-1)).toEqual({
        type: 'voice:setAmWaveform',
        value: 'square',
        dutyCycle: 0.25,
      });
    } finally {
      warn.mockRestore();
    }

    // Out-of-range octave offsets throw as before.
    const amPlayer = player;
    expect(() => amPlayer.setAMModOctaveOffset(4)).toThrow('AM modulation octave offset');
    expect(() => amPlayer.setAMModOctaveOffset(-5)).toThrow('AM modulation octave offset');
  });
});
