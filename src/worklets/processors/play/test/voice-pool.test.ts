import { describe, expect, it, vi } from 'vite-plus/test';
import { VoicePool } from '../engine/voice-pool.js';
import { makeParameters, setupProcessorGlobals, TEST_SAMPLE_RATE } from './range-test-helpers';

function setup(voiceCount = 2) {
  const pool = new VoicePool();
  const slots = Array.from({ length: voiceCount }, () => {
    const voice = {
      loopEnabled: false,
      isInPitchLoop: false,
      start: vi.fn(),
      stop: vi.fn(),
      release: vi.fn(),
      setTuningMidiNote: vi.fn(),
    };
    const post = vi.fn();
    const slot = pool.addVoice(voice, { postMessage: post });
    return { slot, voice, post };
  });
  const noteOn = (midiNote: number, timestamp: number, glideTime = 0) =>
    pool.schedule({ type: 'pool:noteOn', triggerId: midiNote, midiNote, timestamp, glideTime });
  return { pool, slots, noteOn };
}

describe('VoicePool', () => {
  it('queues a scheduled flood with bounded timestamp comparisons and stable ties', () => {
    const { pool, slots } = setup(1);
    let timestampReads = 0;
    const events = Array.from({ length: 800 }, (_, index) => ({
      type: 'pool:noteOn',
      triggerId: index,
      midiNote: 60,
      glideTime: 0,
      // Interleaved on/off times, including ties, as in a scheduled note flood.
      get timestamp() {
        timestampReads++;
        return Math.floor(index / 2) * 0.005 + (index % 2 ? 0.15 : 0);
      },
    }));
    for (const event of events) pool.schedule(event);

    // Re-sorting the full queue per event reads timestamps over 600,000 times.
    // Binary insertion needs at most two reads per level for each event.
    expect(timestampReads).toBeLessThanOrEqual(
      2 * events.length * Math.ceil(Math.log2(events.length)),
    );
    const expected = [...events].sort((a, b) => a.timestamp - b.timestamp);
    pool.advance(10);
    expect(slots[0].voice.start.mock.calls.map(([triggerId]) => triggerId)).toEqual(
      expected.map((event) => event.triggerId),
    );
  });

  it('decides a scheduled note from the voices as they are when it sounds', () => {
    const { pool, slots, noteOn } = setup(1);
    const [{ slot, voice }] = slots;
    noteOn(60, 0);
    noteOn(64, 1);
    pool.advance(0.5);
    expect(slot.midiNote).toBe(60);
    expect(voice.start).toHaveBeenCalledOnce();

    // The first note ends before the second is due, so nothing is stolen.
    slot.markAvailable();
    pool.advance(1.5);
    expect(slot.midiNote).toBe(64);
    expect(voice.stop).not.toHaveBeenCalled();
  });

  it('applies events in time order and reports each to the voice it touched', () => {
    const { pool, slots, noteOn } = setup();
    noteOn(64, 2);
    noteOn(60, 1);
    pool.schedule({ type: 'pool:noteOff', midiNote: 60, timestamp: 3 });
    pool.advance(10);

    expect(slots[0].post.mock.calls.map(([message]) => message.type)).toEqual([
      'voice:started',
      'voice:releasing',
    ]);
    expect(slots[0].post.mock.calls[0][0]).toMatchObject({ midiNote: 60, timestamp: 1 });
    expect(slots[1].slot.midiNote).toBe(64);
    expect(slots[0].voice.release).toHaveBeenCalledWith(3);
  });

  it('drops notes that have not sounded on all-notes-off', () => {
    const { pool, slots, noteOn } = setup();
    noteOn(60, 0);
    noteOn(64, 5);
    pool.advance(1);
    pool.schedule({ type: 'pool:allNotesOff', timestamp: 1 });
    pool.advance(10);

    expect(slots[0].slot.state).toBe('RELEASING');
    expect(slots[1].voice.start).not.toHaveBeenCalled();
  });

  it('works out tuning MIDI notes from the pitch settings and glides from the last note applied', () => {
    const { pool, slots, noteOn } = setup(1);
    const [{ slot, voice }] = slots;
    pool.setTransposeSemitones(12, 0);
    noteOn(60, 0, 0.1);
    pool.advance(1);
    // The first note glides from middle C, as the player's first note always has.
    expect(voice.start).toHaveBeenLastCalledWith(60, 0, {
      velocity: undefined,
      tuningMidiNote: 72,
      transposedMidiNote: 72,
      glideFromTuningMidiNote: 72,
      glideFromTransposedMidiNote: 72,
      glideSeconds: 0.1,
    });
    slot.markAvailable();

    pool.setPitchKeytrack(0, 1);
    noteOn(72, 1, 0.1);
    pool.advance(2);
    // Keytrack 0 holds tuning at the transposed root while transposedMidiNote still tracks the key.
    expect(voice.start.mock.lastCall?.[2]).toEqual({
      velocity: undefined,
      tuningMidiNote: 72,
      transposedMidiNote: 84,
      glideFromTuningMidiNote: 72,
      glideFromTransposedMidiNote: 72,
      glideSeconds: 0.1,
    });
    // The node still hears where the note glides from, for its effects.
    expect(slots[0].post).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'voice:started', glideFromMidiNote: 60 }),
    );
  });

  it('retunes a legato voice, and a fallback becomes the next glide origin', () => {
    const { pool, slots, noteOn } = setup();
    pool.allocator.legato = { mode: 'always', interval: [-5, 5] };
    noteOn(60, 0);
    noteOn(64, 1, 0.2);
    pool.schedule({ type: 'pool:noteOff', midiNote: 64, timestamp: 2 });
    noteOn(72, 3, 0.2);
    pool.advance(10);

    expect(slots[0].voice.setTuningMidiNote.mock.calls).toEqual([
      [1, 64, 0.2, 64],
      [2, 60, 0.2, 60],
    ]);
    expect(slots[0].post).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'voice:retuned', midiNote: 60 }),
    );
    // Out of the legato interval: a new voice, gliding from the fallback note.
    expect(slots[1].voice.start.mock.lastCall?.[2]).toMatchObject({ glideFromTuningMidiNote: 60 });
  });

  it('adds the keytracked played MIDI note to the transposed root', () => {
    const { pool } = setup();
    pool.setTransposeSemitones(2, 0);
    const tuningMidiNote = (depth: number) => {
      pool.setPitchKeytrack(depth, 0);
      const options = { midiNote: 72, velocity: 1, glideTime: 0, glideFromMidiNote: null };
      return pool.startOptions(options).tuningMidiNote;
    };
    expect(tuningMidiNote(1)).toBe(74);
    expect(tuningMidiNote(0.5)).toBe(68);
    expect(tuningMidiNote(0)).toBe(62);
    expect(tuningMidiNote(-1)).toBe(50);
  });

  it('retunes held notes when the pitch settings change', () => {
    const { pool, slots, noteOn } = setup();
    noteOn(72, 0);
    pool.advance(1);
    const [held, idle] = slots.map(({ voice }) => voice.setTuningMidiNote);

    pool.setTransposeSemitones(12, 1);
    pool.setTransposeSemitones(12, 1);
    pool.setPitchKeytrack(0, 2);
    pool.setPitchKeytrack(0, 2);
    pool.setTransposeSemitones(-12, 3);
    pool.setPitchKeytrack(1, 4);

    expect(held.mock.calls).toEqual([
      [1, 84, 0.001, 84],
      [2, 72, 0.001, undefined],
      [3, 48, 0.001, 60],
      [4, 60, 0.001, undefined],
    ]);
    expect(idle).not.toHaveBeenCalled();
  });
});

describe('sample-player processor voices', () => {
  setupProcessorGlobals();

  it('acknowledges handled messages without starting scheduled notes early', async () => {
    const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
    const processor = new (SamplePlayerProcessor as any)();
    const send = (data: object) => processor.port.onmessage({ data });
    send({ type: 'voice:setBuffer', buffer: [new Float32Array(TEST_SAMPLE_RATE).fill(0.5)] });
    send({ type: 'pool:noteOn', triggerId: 1, midiNote: 60, timestamp: 0.5 });
    send({ type: 'flush', id: 42 });
    expect(processor.port.postMessage).toHaveBeenLastCalledWith({ type: 'flushed', id: 42 });
    expect(processor.voiceSlot.state).toBe('AVAILABLE');
    processor.pool.advance(0.5);
    expect(processor.voiceSlot.state).toBe('AVAILABLE');
    processor.pool.advance(0.51);
    expect(processor.voiceSlot.state).toBe('PLAYING');
  });

  it('starts a tagged voice:start at the tuning MIDI note the pool works out', async () => {
    const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
    const processor = new (SamplePlayerProcessor as any)();
    const start = vi.spyOn(processor.voice, 'start');
    processor.port.onmessage({ data: { type: 'pool:setTransposeSemitones', value: 12 } });
    processor.port.onmessage({
      data: { type: 'voice:start', voice: 0, triggerId: 1, timestamp: 0, midiNote: 60 },
    });
    expect(start.mock.lastCall?.[2]).toMatchObject({ tuningMidiNote: 72 });
  });

  it('reports completion when a buffer swap clears playback with a scheduled stop', async () => {
    const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
    const processor = new (SamplePlayerProcessor as any)();
    const send = (data: object) => processor.port.onmessage({ data });
    const load = () =>
      send({ type: 'voice:setBuffer', buffer: [new Float32Array(TEST_SAMPLE_RATE)] });
    const ended = () =>
      processor.port.postMessage.mock.calls
        .map(([message]: any) => message)
        .filter((message: any) => message.type === 'voice:ended');

    load();
    send({ type: 'voice:start', triggerId: 42, timestamp: 0 });
    send({ type: 'voice:stop', timestamp: 1 });
    expect(processor.voiceSlot.state).toBe('AVAILABLE');
    expect(processor.voice.isPlaying).toBe(true);
    expect(ended()).toEqual([]);

    load();
    expect(ended()).toEqual([{ type: 'voice:ended', triggerId: 42, voice: 0 }]);
    expect(processor.voice.isPlaying).toBe(false);

    // Loading again while idle must not duplicate the completion.
    load();
    expect(ended()).toHaveLength(1);
  });

  it('renders every voice from one buffer and sums them into one output', async () => {
    const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
    const processor = new (SamplePlayerProcessor as any)({ processorOptions: { voiceCount: 2 } });
    const send = (data: object) => processor.port.onmessage({ data });
    const buffer = new Float32Array(TEST_SAMPLE_RATE).fill(1.5);
    // No `voice` index: one copy reaches both voices.
    send({ type: 'voice:setBuffer', buffer: [buffer] });
    const noteOn = (midiNote: number, velocity: number) =>
      send({ type: 'pool:noteOn', triggerId: midiNote, midiNote, velocity, timestamp: 0 });
    const reports = (type: string) =>
      processor.port.postMessage.mock.calls
        .map(([message]: any) => message)
        .filter((message: any) => message.type === type);

    noteOn(60, 127);
    // The last frame of a block, past the start fade.
    const renderLevels = () => {
      const output = [new Float32Array(128), new Float32Array(128)];
      processor.process([], [output], makeParameters());
      return output.map((channel) => channel[127]);
    };
    // 1.5 is limited to 1.
    expect(renderLevels()).toEqual([expect.closeTo(1), expect.closeTo(1)]);
    expect(reports('voice:loaded')).toHaveLength(1);
    expect(reports('voice:loaded')[0]).not.toHaveProperty('voice');
    expect(reports('voice:started')).toEqual([expect.objectContaining({ voice: 0, midiNote: 60 })]);

    noteOn(64, 63.5);
    // Each voice is limited to 1 on its own; the sum is not.
    expect(renderLevels()).toEqual([expect.closeTo(1.75), expect.closeTo(1.75)]);
    expect(reports('voice:started')[1]).toMatchObject({ voice: 1, midiNote: 64 });

    // A message with an index reaches only that voice.
    send({ type: 'voice:stop', voice: 1, timestamp: 0 });
    expect(processor.voiceSlots.map((slot: any) => slot.state)).toEqual(['PLAYING', 'AVAILABLE']);
  });

  it('uses the latest rendered pitch-loop state while range reports are throttled', async ({
    onTestFinished,
  }) => {
    const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
    const processor = new (SamplePlayerProcessor as any)();
    const send = (data: object) => processor.port.onmessage({ data });
    const noteOn = (midiNote: number, timestamp: number) =>
      send({ type: 'pool:noteOn', triggerId: midiNote, midiNote, timestamp });
    const reports = (type: string) =>
      processor.port.postMessage.mock.calls
        .map(([message]: any) => message)
        .filter((message: any) => message.type === type);

    let frame = 0;
    const renderBlock = (loopEnd: number) => {
      const output = new Float32Array(128);
      vi.stubGlobal('currentFrame', frame);
      vi.stubGlobal('currentTime', frame / TEST_SAMPLE_RATE);
      processor.process([], [[output]], makeParameters({ loopStart: 0.004, loopEnd }));
      frame += output.length;
    };
    onTestFinished(() => {
      vi.stubGlobal('currentFrame', 0);
      vi.stubGlobal('currentTime', 0);
    });

    send({ type: 'voice:setBuffer', buffer: [new Float32Array(TEST_SAMPLE_RATE)] });
    send({ type: 'voice:setLoopEnabled', value: true });
    send({ type: 'pool:setLegato', value: { mode: 'pitchLoop' } });
    noteOn(60, 0);
    renderBlock(0.006); // approaching the pitch loop
    renderBlock(0.006); // entered the pitch loop
    expect(reports('loop:range')).toEqual([expect.objectContaining({ isInPitchLoop: false })]);

    noteOn(64, frame / TEST_SAMPLE_RATE);
    renderBlock(0.006);
    expect(reports('voice:retuned')).toEqual([expect.objectContaining({ midiNote: 64 })]);

    // Let the display catch up, then switch to a time loop before it can post again.
    frame = TEST_SAMPLE_RATE / 20;
    renderBlock(0.006);
    renderBlock(0.2);
    expect(reports('loop:range').at(-1)).toMatchObject({ isInPitchLoop: true });

    noteOn(67, frame / TEST_SAMPLE_RATE);
    renderBlock(0.2);
    expect(reports('voice:started').map(({ midiNote }: { midiNote: number }) => midiNote)).toEqual([
      60, 67,
    ]);
  });
});
