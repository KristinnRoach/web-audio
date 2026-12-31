import { copyChannelData } from '@/utils/audiodata/copyChannelData';
// SamplePlayer.ts - Refactored with Composition Pattern

import { Message, MessageHandler } from '@/events';
import { trimAudioBuffer, type FadeMs } from '@/utils/audiodata/process/trimBuffer';
import { resampleAudioBuffer } from '@/utils/audiodata/convert/resampleAudioBuffer';
import { clamp, assert } from '@/utils';

import {
  preProcessAudioBuffer,
  resampleForPitch,
  PreProcessOptions,
  PreProcessResults,
} from '@/nodes/preprocessor/Preprocessor';

import { isValidAudioBuffer, isMidiValue, midiNoteToFrequency, transposeMidiNote } from '@/utils';
import { GainStages, type AudioInput } from '@/nodes/LibNode';

import { createParamState, type ApplyParam } from '@/nodes/params/param-state';
import {
  samplerParams,
  type SamplerParams,
  type SamplerParamKey,
  type SamplerParamValues,
} from './sampler-params';

import { LFO } from '@/nodes/modulators/LFO/LFO';
import { createInstrumentBus, type InstrumentBus } from '@/nodes/master/createInstrumentBus';
import { BusNodeName } from '@/nodes/master/InstrumentBus';
import { VOICE_SUM_GAIN } from '@/nodes/master/defaults';
import { getDuration, setDuration } from '@/nodes/modulators/envelope';
import {
  assertValidEnvelopeConfig,
  cloneEnvelopeConfig,
  type EnvelopeConfig,
} from './envelope-config';
import type { AudioDestination } from '@/nodes/LibAudioNode';
import { registerNode, unregisterNode, NodeID } from '@/nodes/node-store';
import { createMessageBus, MessageBus } from '@/events';
import type { SamplePlayerWorkletAudioParamKey } from '@/worklets/processors/play/sample-player-paramdescriptors';
import {
  isSupportedOscillatorWaveform,
  type OscillatorWaveform,
} from '@/worklets/shared/dsp/oscillator.js';
import { detectPitchPeriods } from '@/utils/audiodata/pitchDetection/pitchPeriods';
import {
  SAMPLE_ENVELOPE_IDS,
  createDefaultSampleEnvelopeConfig,
  getSampleEnvelopeIds,
  getSampleEnvelopeProcessorTarget,
  resolveSampleEnvelopeForProcessor,
  type SampleEnvelopeId,
} from './sample-envelope-policy';

const DEFAULT_VOICE_HPF_HZ = 40;
const GLIDE_TEMP_SCALAR = 8; // for easy fine-tuning while prototyping the glide feature

export type TimestretchMode = SamplerParamValues['timestretchMode'];
/** Experimental: for comparing source interpolation by ear, may be removed. */
export type InterpolationMode = 'linear' | 'hermite' | 'sinc';

export type SampleVoiceChainNode = 'feedback' | 'am' | 'hpf' | 'lpf';

const DEFAULT_VOICE_SIGNAL_CHAIN: readonly SampleVoiceChainNode[] = [
  'am',
  'hpf',
  'feedback',
  'lpf',
];

/** The processor node for `voiceCount` voices, mixed to one stereo output. */
const createSampleWorklet = (context: BaseAudioContext, voiceCount: number) =>
  new AudioWorkletNode(context, 'sample-player-processor', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: { voiceCount },
  });

/** A processor voice as its reports leave it; `midiNote` is null while free and `triggerId` names its current note. */
type Voice = {
  /** Sent on voice events as `voiceId` and `senderId`. */
  id: string;
  midiNote: number | null;
  triggerId: number;
};

/**
 * When noteOn retunes a playing voice instead of triggering a new one.
 * `pitchLoop` waits until the voice is looping a pitch-length loop.
 * `interval` is the inclusive range of signed semitones from the voice's current note,
 * with its ends in either order. Any interval by default.
 */
export type LegatoSettings = {
  mode: SamplerParamValues['legatoMode'];
  interval?: readonly [min: number, max: number];
  /** `legato` glides only notes that retune a playing voice; `always` (default) also glides new notes from the last one played. */
  glide?: SamplerParamValues['legatoGlide'];
};

export type SamplePlayerOptions = {
  context: BaseAudioContext;
  polyphony?: number;
  audio?: AudioInput;
  voiceSignalChain?: readonly SampleVoiceChainNode[];
};

export class SamplePlayer {
  public readonly nodeId: NodeID;
  readonly nodeType = 'sample-player' as const;
  readonly context: BaseAudioContext;
  #messages: MessageBus<Message>;

  #initialized = false;
  #disposed = false;
  #initPromise: Promise<void> | null = null;
  #isLoaded = false;
  private readonly envelopeConfigs = new Map<SampleEnvelopeId, EnvelopeConfig>();
  #polyphony: number;
  #voiceSignalChain: readonly SampleVoiceChainNode[];
  #initialAudio: AudioInput | null = null;

  #connections = new Set<NodeID>();
  #incoming = new Set<NodeID>();

  #buffer: AudioBuffer | null = null;
  #bufferDuration: number = 0;

  #loopEnabled = false;
  #loopLocked = false;
  #holdEnabled = false;
  #holdLocked = false;
  #sustainPedalPressed = false;

  #masterOut: GainNode;

  #gainLFO: LFO | null = null;
  #pitchLFO: LFO | null = null;

  /** The value of every param in `samplerParams`, and how it reaches the engine. */
  readonly #params = createParamState(samplerParams, this.#createParamAppliers(), (values) =>
    this.#sendUpstreamMessage('params:changed', { values }),
  );
  /** The voice highpass, separate from the bus one that `highpassFilter` sets. */
  #voiceHpfCutoff = DEFAULT_VOICE_HPF_HZ;

  #loopPitchPeriods = this.#getNotePeriodsInSeconds([0], 1, 5);
  #positionTracking = false;
  /** Whether the voices were last sent a feedback amount above zero. They start at zero. */
  #voiceFeedbackOn = false;
  /** Pulse width sent with the `amWaveform` param; undefined uses the oscillator's default. */
  #amDutyCycle?: number;

  /** Last played MIDI note, so synced LFOs follow a transpose/fineTune too. */
  #lastPlayedMidiNote: number | null = null;

  #useZeroCrossings = true;
  #interpolationMode: InterpolationMode | null = null;
  #pitchPeriodsSent = false;
  #preprocessAudio = true;

  /** One processor renders every voice and mixes them to one stereo output. */
  #worklet: AudioWorkletNode | null = null;
  #voices: Voice[] = [];
  #noteId = 0;
  #flushId = 0;
  #pendingFlushes = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  #outBus!: InstrumentBus; // todo: fix use of '!'

  // ? move to input controller ?
  #sustainedNotes = new Map<number, number>();

  // Nodes on a closed context go silent without throwing
  #onContextStateChange = () => {
    if (this.context.state !== 'closed') return;
    // An offline context closes when its render finishes; that's expected
    const isOffline =
      typeof OfflineAudioContext !== 'undefined' && this.context instanceof OfflineAudioContext;
    if (!isOffline)
      console.warn(`[SamplePlayer ${this.nodeId}] AudioContext closed; player is silent.`);
    this.#sendUpstreamMessage('context:closed', {});
  };

  constructor(options: SamplePlayerOptions) {
    assert(options.context, '[SamplePlayer] Constructor requires an AudioContext in options');
    this.#voiceSignalChain = [...(options.voiceSignalChain ?? DEFAULT_VOICE_SIGNAL_CHAIN)];
    if (new Set(this.#voiceSignalChain).size !== this.#voiceSignalChain.length) {
      throw new TypeError('Voice signal chain cannot contain duplicate nodes');
    }
    this.#polyphony = options.polyphony ?? 16;
    if (!(this.#polyphony >= 1)) throw new RangeError('polyphony must be at least 1');

    this.nodeId = registerNode('sample-player', this);
    this.context = options.context;
    this.#messages = createMessageBus<Message>(this.nodeId);
    this.context.addEventListener('statechange', this.#onContextStateChange);
    this.#masterOut = new GainNode(this.context, {
      gain: samplerParams.volume.defaultValue,
    });

    // Store configuration for async init
    this.#initialAudio = options.audio ?? null;
  }

  async init(): Promise<void> {
    this.#assertNotDisposed();
    if (this.#initialized) return; // todo: remove #initialized flag if redundant (since now using initPromise)
    if (this.#initPromise) return this.#initPromise;

    this.#initPromise = (async () => {
      try {
        // Initialize child components first
        this.#outBus = await createInstrumentBus(this.context); // WIP
        if (this.#disposed) {
          this.#outBus.dispose();
          this.#outBus = null as unknown as InstrumentBus;
        }
        this.#assertNotDisposed();
        const worklet = createSampleWorklet(this.context, this.#polyphony);
        this.#worklet = worklet;
        this.#voices = Array.from({ length: this.#polyphony }, (_, index) => ({
          id: `${this.nodeId}-voice-${index}`,
          midiNote: null,
          triggerId: 0,
        }));
        worklet.port.onmessage = ({ data }) => this.#receive(data);

        if (this.#interpolationMode !== null) {
          this.#post({ type: 'voice:setInterpolation', value: this.#interpolationMode });
        }
        // Processors persist the periods across sample loads, so they are sent once here.
        // Keeps any periods configured before init.
        this.#post({ type: 'voice:setLoopQuantizePeriods', value: this.#loopPitchPeriods });
        // Replay what was set before the worklet existed. applyAll() below does the params.
        this.#post({ type: 'voice:setLoopEnabled', value: this.#loopEnabled });
        this.#post({ type: 'voice:setEffectChain', value: this.#voiceSignalChain });
        this.#post({ type: 'voice:setHpfCutoff', value: this.#voiceHpfCutoff });

        // Connect audio chain
        this.#connectAudioChain();
        this.#setupLFOs();
        this.#params.applyAll();

        // Load initial sample if provided
        if (this.#initialAudio) {
          const loaded = await this.loadAudio(this.#initialAudio, {
            skipPreProcessing: true, // Skip preprocessing for init sample (likely already processed)
          });
          if (!loaded) throw new Error('No usable initial audio');
        }

        this.#assertNotDisposed();
        this.#initialized = true;
      } catch (error) {
        // A failed init (e.g. an undecodable sample) leaves nothing usable, so
        // release everything the constructor registered too.
        this.dispose();

        const errorMessage = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to initialize SamplePlayer: ${errorMessage}`);
      }
    })();
    return this.#initPromise;
  }

  #connectAudioChain() {
    this.#worklet!.connect(this.#outBus.input);
    this.#outBus.connect(this.#masterOut);
    this.#masterOut.connect(this.context.destination);
  }

  // === MESSAGING ===

  public onMessage(
    type: 'params:changed',
    handler: MessageHandler<Message & { values: SamplerParams }>,
  ): () => void;
  public onMessage(type: string, handler: MessageHandler<Message>): () => void;
  public onMessage(type: string, handler: MessageHandler<any>): () => void {
    return this.#messages.onMessage(type, handler);
  }

  #sendUpstreamMessage(type: string, data: any): this {
    this.#messages.sendMessage(type, data);
    return this;
  }

  // === CONNECTIONS ===

  public connect(destination: AudioDestination): void {
    const target = 'input' in destination && destination.input ? destination.input : destination;

    this.#masterOut.connect(target as AudioNode);

    // Track the connection by NodeID if possible
    if ('nodeId' in destination && typeof destination.nodeId === 'string') {
      this.#connections.add(destination.nodeId);
      (destination as any).addIncoming?.(this.nodeId);
    }
  }

  public disconnect(destination?: AudioDestination): void {
    if (destination) {
      const target = 'input' in destination ? destination.input : destination;
      this.#masterOut.disconnect(target as AudioNode);
      if ('nodeId' in destination && typeof destination.nodeId === 'string') {
        this.#connections.delete(destination.nodeId);
        (destination as any).removeIncoming?.(this.nodeId);
      }
    } else {
      // Disconnect all
      this.#masterOut.disconnect();
      this.#connections.clear();
    }
  }

  private addIncoming(sourceId: NodeID): void {
    this.#incoming.add(sourceId);
  }

  private removeIncoming(sourceId: NodeID): void {
    this.#incoming.delete(sourceId);
  }

  private get connections() {
    return {
      outgoing: Array.from(this.#connections),
      incoming: Array.from(this.#incoming),
    };
  }

  // === CONVENIENCE GETTERS ===

  get input() {
    return this.#outBus.input;
  }

  get output() {
    return this.#masterOut;
  }

  get now(): number {
    return this.context.currentTime;
  }

  get initialized() {
    return this.#initialized;
  }

  /** True once teardown starts; distinct from a player that has not initialized yet. */
  get disposed(): boolean {
    return this.#disposed;
  }

  #assertNotDisposed(): void {
    if (this.#disposed) throw new Error('SamplePlayer is disposed');
  }

  /* === MESSAGES === */

  /** All player messages use the same FIFO port. */
  #post(message: object) {
    this.#worklet?.port.postMessage(message);
  }

  /**
   * Wait until the processor has handled all messages posted so far. Scheduled
   * notes are queued, not sounded. Await before resuming an offline render;
   * this does not wait for AudioParam automation or later main-thread effects.
   * Requires init(); disposal rejects pending flushes.
   */
  async flushMessages(): Promise<void> {
    this.#assertNotDisposed();
    if (!this.#initialized) throw new Error('SamplePlayer is not initialized');
    const id = ++this.#flushId;
    return new Promise<void>((resolve, reject) => {
      this.#pendingFlushes.set(id, { resolve, reject });
      this.#post({ type: 'flush', id });
    });
  }

  /**
   * Voice reports name their voice; `initialized`, `flushed` and `voice:loaded` are node-wide.
   * Voice records hold the last reported note. The audio thread owns voice state and
   * may be ahead of them; reports about an old note are dropped.
   */
  #receive(data: any) {
    const { type, voice: index, ...report } = data;
    if (type === 'initialized') return this.#onProcessorReady();
    if (type === 'flushed') {
      this.#pendingFlushes.get(report.id)?.resolve();
      this.#pendingFlushes.delete(report.id);
      return;
    }
    if (type === 'voice:loaded') {
      this.#onSampleLoaded();
      return this.#emitFrom(this.#voices[this.#voices.length - 1], 'sample:loaded', report);
    }
    const voice = this.#voices[index];
    const voiceId = voice.id;

    switch (type) {
      // The pool picked this voice on the audio thread; bus and synced LFOs follow from here.
      case 'voice:started': {
        // Stolen: the note it held ends without a report of its own.
        if (voice.midiNote !== null) this.#voiceStopped(voice);
        const { midiNote, velocity, timestamp, glideTime, glideFromMidiNote, triggerId } = report;
        Object.assign(voice, { midiNote, triggerId });
        this.#followNote(report, false);
        this.#emitFrom(voice, type, {
          voiceId,
          midiNote,
          velocity,
          timestamp,
          glideFromMidiNote,
          glideTime,
        });
        return;
      }

      case 'voice:retuned':
        if (voice.midiNote === null) return;
        voice.midiNote = report.midiNote;
        this.#followNote(report, true);
        return this.#emitFrom(voice, type, { voiceId, ...report });

      case 'voice:releasing':
        if (voice.midiNote === null) return;
        return this.#emitFrom(voice, type, { voiceId, midiNote: voice.midiNote });

      case 'voice:ended':
        if (voice.midiNote === null || report.triggerId !== voice.triggerId) return;
        return this.#voiceStopped(voice);

      case 'loop:range':
      case 'trim:range':
      case 'voice:position':
      case 'voice:grains': {
        // Idle report: the steady loop for the next note, not a playing range.
        if (report.idle) return;
        if (voice.midiNote === null || report.triggerId !== voice.triggerId) return;
        const { triggerId: _, ...range } = report;
        return this.#emitFrom(voice, type, { voiceId, midiNote: voice.midiNote, ...range });
      }
    }
  }

  #voiceStopped(voice: Voice) {
    const { midiNote } = voice;
    voice.midiNote = null;
    this.#emitFrom(voice, 'voice:stopped', { voiceId: voice.id, midiNote });
  }

  /** Voice reports go out with the voice as sender. */
  #emitFrom(voice: Voice, type: string, data: object) {
    this.#messages.sendMessage(type, { senderId: voice.id, ...data });
  }

  #onSampleLoaded() {
    this.#isLoaded = true;

    // Rescale every shape to the new buffer and push it down. Voices come up on
    // their own defaults, so this is also what first puts them on the owned state -
    // without it the player and its voices would hold different shapes.
    SAMPLE_ENVELOPE_IDS.forEach((id) => {
      const { shape } = this.getEnvelope(id);
      this.updateEnvelope(id, {
        shape: { ...shape, points: setDuration(shape.points, this.#bufferDuration) },
      });
    });
  }

  #onProcessorReady() {
    // Fresh voices start on defaults, so hand them the owned state before they play.
    SAMPLE_ENVELOPE_IDS.forEach((id) => this.#postEnvelope(id, this.getEnvelope(id)));
    this.#post({ type: 'voice:reportPlayheadPosition', value: this.#positionTracking });
    this.#sendUpstreamMessage('sample-player:initialized', {});
  }

  /** How each param reaches the audio engine. Params that act together share one function. */
  #createParamAppliers(): Record<SamplerParamKey, ApplyParam<typeof samplerParams>> {
    type Apply = ApplyParam<typeof samplerParams>;
    const post =
      (type: string, key: SamplerParamKey): Apply =>
      (v) =>
        this.#post({ type, value: v[key] });
    // Trim and loop are fractions of the sample; without one there is nothing to set.
    const trim: Apply = (v) => {
      const duration = this.#bufferDuration;
      if (duration > 0)
        this.#setParams({ trimStart: v.trimStart * duration, trimEnd: v.trimEnd * duration });
    };
    const loop: Apply = (v) => {
      const duration = this.#bufferDuration;
      if (duration > 0)
        this.#setParams({ loopStart: v.loopStart * duration, loopEnd: v.loopEnd * duration });
    };
    const transpose: Apply = () => this.#applyTranspose();
    const legato: Apply = (v) => {
      const ends = [v.legatoIntervalMin, v.legatoIntervalMax];
      this.#post({
        type: 'pool:setLegato',
        value: {
          mode: v.legatoMode,
          interval: [Math.min(...ends), Math.max(...ends)],
          glide: v.legatoGlide,
        },
      });
    };
    const feedback: Apply = ({ feedback, feedbackMode }) => {
      this.#outBus?.setFeedbackAmount(feedbackMode === 'polyphonic' ? 0 : feedback);
      const voiceAmount = feedbackMode === 'monophonic' ? 0 : feedback;
      // A zero makes every voice clear its delay buffers, so it is sent only to turn feedback off.
      if (voiceAmount === 0 && !this.#voiceFeedbackOn) return;
      this.#voiceFeedbackOn = voiceAmount > 0;
      this.#post({ type: 'voice:setFeedbackAmount', value: voiceAmount });
    };
    // A synced LFO takes its rate from the played note.
    const gainLFORate: Apply = (v) => {
      if (!v.gainLFOSync) this.#gainLFO?.setFrequency(v.gainLFORate);
    };
    const pitchLFORate: Apply = (v) => {
      if (!v.pitchLFOSync) this.#pitchLFO?.setFrequency(v.pitchLFORate);
    };

    return {
      volume: (v) =>
        // todo: standardize on a constant instead of hardcoding 0.005
        this.#masterOut.gain.setTargetAtTime(v.volume, this.context.currentTime, 0.005),
      // Both full in the middle; each side fades the other out.
      dryWet: ({ dryWet }) =>
        this.#outBus?.setDryWetMix({
          dry: Math.min(1, 2 * (1 - dryWet)),
          wet: Math.min(1, 2 * dryWet),
        }),
      glide: () => {}, // read by play()
      legatoMode: legato,
      legatoGlide: legato,
      legatoIntervalMin: legato,
      legatoIntervalMax: legato,

      lowpassFilter: post('voice:setLpfCutoff', 'lowpassFilter'),
      highpassFilter: (v) => this.#outBus?.setHpfCutoff(v.highpassFilter),

      feedback,
      feedbackMode: feedback,
      feedbackPitch: (v) => {
        this.#outBus?.setFeedbackPitchScale(v.feedbackPitch);
        this.#post({ type: 'voice:setFeedbackPitchScale', value: v.feedbackPitch });
      },
      feedbackDecay: (v) => {
        this.#outBus?.setFeedbackDecay(v.feedbackDecay);
        this.#post({ type: 'voice:setFeedbackDecay', value: v.feedbackDecay });
      },
      feedbackLpf: (v) => {
        this.#outBus?.setFeedbackLowpassCutoff(v.feedbackLpf);
        this.#post({ type: 'voice:setFeedbackLowpassCutoff', value: v.feedbackLpf });
      },

      distortion: (v) => this.#outBus?.setDistortionMacro(v.distortion),
      amMod: post('voice:setAmDepth', 'amMod'),
      amWaveform: ({ amWaveform }) =>
        this.#post({
          type: 'voice:setAmWaveform',
          value: amWaveform,
          ...(amWaveform === 'pulse' &&
            this.#amDutyCycle !== undefined && { dutyCycle: this.#amDutyCycle }),
        }),
      amModOctaveOffset: post('voice:setAmOctaveOffset', 'amModOctaveOffset'),

      reverbSend: (v) => this.#outBus?.setSendAmount('reverb', v.reverbSend),
      reverbSize: (v) => this.#outBus?.setReverbSize(v.reverbSize),
      delaySend: (v) => this.#outBus?.setSendAmount('delay', v.delaySend),
      delayTime: (v) => this.#outBus?.setDelayTime(v.delayTime),
      delayFeedback: (v) => this.#outBus?.setDelayFeedback(v.delayFeedback),

      gainLFORate,
      gainLFOSync: gainLFORate,
      gainLFODepth: ({ gainLFODepth }) => {
        // Dips below the bus input's headroom gain instead of boosting above it.
        this.#outBus?.input.gain.setValueAtTime(VOICE_SUM_GAIN * (1 - gainLFODepth / 2), this.now);
        this.#gainLFO?.setDepth((VOICE_SUM_GAIN * gainLFODepth) / 2);
      },
      pitchLFORate,
      pitchLFOSync: pitchLFORate,
      pitchLFODepth: (v) => this.#pitchLFO?.setDepth(v.pitchLFODepth),

      trimStart: trim,
      trimEnd: trim,
      loopStart: loop,
      loopEnd: loop,
      loopLengthGlide: post('voice:setLoopLengthGlide', 'loopLengthGlide'),
      loopPositionGlide: post('voice:setLoopPositionGlide', 'loopPositionGlide'),
      loopDurationDrift: (v) => this.#setParams({ loopDurationDriftAmount: v.loopDurationDrift }),
      loopUntilRelease: post('voice:setLoopUntilRelease', 'loopUntilRelease'),
      loopPingPong: post('voice:setLoopPingPong', 'loopPingPong'),
      startFromLoop: post('voice:setStartFromLoop', 'startFromLoop'),
      panDrift: post('voice:setPanDriftEnabled', 'panDrift'),
      playbackDirection: ({ playbackDirection }) =>
        this.#post({ type: 'voice:setPlaybackDirection', playbackDirection }),
      timestretchMode: (v) => {
        this.#sendPitchPeriods();
        this.#post({ type: 'voice:setTimestretchMode', value: v.timestretchMode });
      },
      pitchKeytrack: post('pool:setPitchKeytrack', 'pitchKeytrack'),
      keytrackLoop: post('voice:setKeytrackLoopAmount', 'keytrackLoop'),
      speed: post('voice:setPlayheadRateMultiplier', 'speed'),
      transpose,
      fineTune: transpose,

      grainMix: post('voice:setGrainMix', 'grainMix'),
      grainSize: post('voice:setGrainSize', 'grainSize'),
      grainStartRandom: post('voice:setGrainStartRandom', 'grainStartRandom'),
      grainDensity: post('voice:setGrainDensity', 'grainDensity'),
      grainShape: post('voice:setGrainShape', 'grainShape'),
      grainLoop: post('voice:setGrainLoop', 'grainLoop'),
      grainPitch: post('voice:setGrainPitch', 'grainPitch'),
      grainDetune: post('voice:setGrainDetune', 'grainDetune'),
      grainSpread: post('voice:setGrainSpread', 'grainSpread'),
    };
  }

  /* === LFOs === */

  setModulationDepth = (modType: 'AM' | 'FM', depth: number) => {
    if (modType === 'FM') {
      console.warn('SamplePlayer: FM modulation not implemented yet');
      return;
    }
    this.applyParams({ amMod: depth });
  };

  setAMModOctaveOffset = (offset: number) => {
    assert(
      offset >= samplerParams.amModOctaveOffset.min &&
        offset <= samplerParams.amModOctaveOffset.max,
      `AM modulation octave offset must be between ${samplerParams.amModOctaveOffset.min} and ${samplerParams.amModOctaveOffset.max}`,
    );
    this.applyParams({ amModOctaveOffset: offset });
  };

  /**
   * Sets the `amWaveform` param. `dutyCycle` applies to `pulse` only and is not a param:
   * it is kept until the next call, which resets it when omitted.
   */
  setModulationWaveform(
    modType: 'AM' | 'FM' = 'AM',
    waveform: OscillatorWaveform = samplerParams.amWaveform.defaultValue,
    customWaveOptions: { dutyCycle?: number } = {},
  ) {
    if (modType === 'FM') {
      console.info('SamplePlayer: FM modulation not implemented yet');
      return;
    }
    let amWaveform = samplerParams.amWaveform.defaultValue;
    if (isSupportedOscillatorWaveform(waveform)) {
      amWaveform = waveform;
    } else {
      console.warn(
        `SamplePlayer: AM waveform "${String(waveform)}" is not supported; falling back to "${amWaveform}".`,
      );
    }
    this.#amDutyCycle = amWaveform === 'pulse' ? customWaveOptions.dutyCycle : undefined;
    this.applyParams({ amWaveform });
  }

  /** While synced, the LFO rate follows the played note; turning sync off returns to the rate param. */
  syncLFOsToNoteFreq(lfoId: 'gain-lfo' | 'pitch-lfo', enabled: boolean) {
    if (lfoId === 'gain-lfo') this.applyParams({ gainLFOSync: Boolean(enabled) });
    if (lfoId === 'pitch-lfo') this.applyParams({ pitchLFOSync: Boolean(enabled) });
  }

  #setupLFOs() {
    const gainLFO = new LFO(this.context);
    const pitchLFO = new LFO(this.context);
    gainLFO.setWaveform('colored-noise', { harmonics: 18, slope: -0.2 });
    // LFO runs noise at rate / harmonics: rate sets the fastest jitter,
    // harmonics / rate is how long before the pattern repeats.
    pitchLFO.setWaveform('colored-noise', { harmonics: 42, slope: -0.4 });
    // Other wave options: 'colored-noise', pitchLFO.getPitchWobbleWaveform()

    gainLFO.connect(this.#outBus.input.gain);

    const detune = this.#worklet?.parameters.get('detune');
    if (detune) pitchLFO.connect(detune);

    this.#gainLFO = gainLFO;
    this.#pitchLFO = pitchLFO;
  }

  /* === LOAD / RESET === */

  #isLoading = false;
  #cancelPendingLoad: ((error: Error) => void) | null = null;

  /** Replace the sample, converting it to the context's sample rate before preprocessing. */
  async loadAudio(
    audio: AudioInput,
    preprocessOptions?: Partial<PreProcessOptions>,
  ): Promise<AudioBuffer | null> {
    return this.#loadAudio(audio, preprocessOptions);
  }

  async #loadAudio(
    audio: AudioInput,
    preprocessOptions?: Partial<PreProcessOptions>,
    validatedCrop = false,
  ): Promise<AudioBuffer | null> {
    this.#assertNotDisposed();
    if (this.#isLoading) {
      throw new Error('A sample load is already in progress');
    }
    this.#isLoading = true;
    let unsubscribe: (() => void) | undefined;
    try {
      let buffer = audio;
      if (buffer instanceof ArrayBuffer) {
        // decodeAudioData detaches its input; keep callers' encoded data reusable.
        buffer = await this.context.decodeAudioData(buffer.slice(0));
        this.#assertNotDisposed();
      }
      if (!validatedCrop && !isValidAudioBuffer(buffer)) {
        console.error('Invalid AudioBuffer provided');
        return null;
      }
      buffer = await resampleAudioBuffer(buffer, this.context.sampleRate);
      this.#assertNotDisposed();
      let newZeroCrossings: number[] = [];
      if (this.#preprocessAudio) {
        const processed: PreProcessResults = await preProcessAudioBuffer(
          this.context,
          buffer,
          preprocessOptions,
        );
        buffer = processed.audiobuffer;
        if (this.#useZeroCrossings && processed.zeroCrossings) {
          newZeroCrossings = processed.zeroCrossings;
        }
      }
      this.#assertNotDisposed();
      if (buffer.sampleRate !== this.context.sampleRate) {
        console.warn(
          `Sample rate mismatch - buffer: ${buffer.sampleRate}, context: ${this.context.sampleRate}`,
        );
        return null;
      }

      // Clear and release only if all preprocessing succeeds. This also drops
      // notes scheduled on the old buffer.
      this.releaseAll();
      this.#isLoaded = false;
      this.#buffer = buffer;
      this.#bufferDuration = buffer.duration;

      const loadedPromise = new Promise<void>((resolve, reject) => {
        this.#cancelPendingLoad = reject;
        unsubscribe = this.#messages.onMessage('sample:loaded', () => {
          resolve();
        });
      });

      // One copy for the processor, which every voice plays from. Copied so the
      // caller's buffer is left alone in Brave.
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
        copyChannelData(buffer, i),
      );
      this.#post({ type: 'voice:setBuffer', buffer: channels, durationSeconds: buffer.duration });
      if (newZeroCrossings.length) {
        this.#post({ type: 'voice:setZeroCrossings', zeroCrossings: newZeroCrossings });
      }
      // Voices drop their periods with the old buffer, even when it is the same one again.
      this.#pitchPeriodsSent = false;
      this.#sendPitchPeriods();

      // The new sample starts untrimmed. The defaults are applied even when they are
      // already set, since the processor holds seconds.
      this.applyParams({
        trimStart: samplerParams.trimStart.defaultValue,
        trimEnd: samplerParams.trimEnd.defaultValue,
        loopStart: samplerParams.loopStart.defaultValue,
        loopEnd: samplerParams.loopEnd.defaultValue,
      });

      await loadedPromise;
      this.#assertNotDisposed();
      return buffer;
    } finally {
      unsubscribe?.();
      this.#cancelPendingLoad = null;
      this.#isLoading = false;
    }
  }

  /**
   * Replace the loaded sample with the region between its trim edges,
   * reloading it without re-running preprocessing.
   *
   * Edges may be in either order. Seconds are clamped to the buffer. Returns null if there is no sample
   * loaded, the bounds aren't finite, or the region is empty.
   */
  async cropSample(
    startSeconds = this.trimStart,
    endSeconds = this.trimEnd,
    fadeMs: FadeMs = { in: 'default', out: 'default' },
  ): Promise<AudioBuffer | null> {
    this.#assertNotDisposed();
    const buffer = this.audiobuffer;
    if (!buffer) return null;
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) {
      return null;
    }

    // Inverted points (reverse playback) crop the same region
    const lo = Math.min(startSeconds, endSeconds);
    const hi = Math.max(startSeconds, endSeconds);
    // Absorbs float error, so an edge meant for a sample boundary doesn't take in its neighbour.
    const epsilon = 1e-6;
    const startSample = Math.max(0, Math.floor(lo * buffer.sampleRate + epsilon));
    const endSample = Math.min(buffer.length, Math.ceil(hi * buffer.sampleRate - epsilon));

    if (endSample <= startSample) return null;

    const cropped = trimAudioBuffer(this.context, buffer, startSample, endSample, fadeMs);
    // Valid crops may be silent; skip the non-silent input check when reloading.
    return this.#loadAudio(cropped, { skipPreProcessing: true }, true);
  }

  /* === PLAYBACK === */

  /**
   * `secondsFromNow` schedules the note on the audio clock. Its voice is picked
   * when the note sounds, from whatever is playing then.
   */
  play(
    midiNote: number,
    velocity = 100,
    glideTime = this.getGlideTime(),
    secondsFromNow = 0,
  ): number | null {
    if (this.#disposed) return null;
    const safeVelocity = isMidiValue(velocity) ? velocity : 100;
    if (!isMidiValue(midiNote)) {
      console.warn(`Invalid midiNote: ${midiNote}`);
      return null;
    }

    if (!this.#voices.length || !this.#buffer) return null;
    // Voices are keyed by the played note so release() still finds them after
    // a transpose. The audio thread picks the voice when the note is due and
    // works out its rate and glide origin; the bus and note-tracking LFOs
    // follow its report (`voice:started` or `voice:retuned`) in #followNote.
    this.#post({
      type: 'pool:noteOn',
      triggerId: ++this.#noteId,
      timestamp: this.now + secondsFromNow,
      midiNote,
      velocity: safeVelocity,
      glideTime: glideTime / GLIDE_TEMP_SCALAR,
    });
    return midiNote;
  }

  /**
   * Hold and sustain apply when called, not when a scheduled release is due.
   * `secondsFromNow` is ignored while the sustain pedal holds the note.
   */
  release(midiNote: number, secondsFromNow = 0): this {
    if (this.#disposed) return this;
    if (this.holdEnabled || this.#holdLocked) return this;

    if (this.#sustainPedalPressed) {
      this.#sustainedNotes.set(midiNote, (this.#sustainedNotes.get(midiNote) ?? 0) + 1);
      return this;
    }

    // Remove from sustained notes if it was there
    this.#sustainedNotes.delete(midiNote);

    // A legato voice falling back to an earlier held note reports `voice:retuned`.
    this.#post({ type: 'pool:noteOff', midiNote, timestamp: this.now + secondsFromNow });
    return this;
  }

  releaseAll(): this {
    this.#sustainedNotes.clear();
    // Releases every held note and drops the ones still waiting to sound.
    this.#post({ type: 'pool:allNotesOff', timestamp: this.now });
    return this;
  }

  /* === PITCH === */

  /**
   * How far the played note moves the pitch, from -1 to 1: 1 tracks the keyboard, 0 plays
   * every note at the sample's own pitch plus transpose, -1 inverts. The pitch envelope still bends it.
   */
  setPitchKeytrack(depth: number): this {
    return this.applyParams({ pitchKeytrack: depth });
  }

  getPitchKeytrack = () => this.#params.values.pitchKeytrack;

  /** Semitones added to every played MIDI note: transpose plus fine tune. */
  get #transposeSemitones() {
    const { transpose, fineTune } = this.#params.values;
    return transpose + fineTune / 100;
  }

  /** The bus and note-tracking LFOs follow each note the processor reports. */
  #followNote(report: any, retuned: boolean) {
    const { midiNote, timestamp, glideTime } = report;
    this.#lastPlayedMidiNote = midiNote;
    this.#syncLFOsToMidiNote(
      transposeMidiNote(midiNote, this.#transposeSemitones),
      Math.max(this.now, timestamp),
    );
    this.#outBus.followNote(midiNote, { timestamp, glideTime, retuned });
  }

  #syncLFOsToMidiNote(transposedMidiNote: number, timestamp = this.now) {
    const { gainLFOSync, pitchLFOSync } = this.#params.values;
    if (gainLFOSync) this.#gainLFO?.setMusicalNote(transposedMidiNote, { divisor: 4, timestamp });
    if (pitchLFOSync) {
      this.#pitchLFO?.setMusicalNote(transposedMidiNote, { divisor: 4, timestamp });
    }
  }

  #applyTranspose(): void {
    const semitones = this.#transposeSemitones;
    this.#post({ type: 'pool:setTransposeSemitones', value: semitones });
    const lastMidiNote = this.#lastPlayedMidiNote;
    if (lastMidiNote !== null) this.#syncLFOsToMidiNote(transposeMidiNote(lastMidiNote, semitones));
    this.#outBus?.setTransposeSemitones(semitones, lastMidiNote);
  }

  /** Musical transposition. Sums with fineTune() into one offset that retunes held voices too. */
  transpose(semitones: number): this {
    return this.applyParams({ transpose: semitones });
  }

  /** Tuning correction in cents. Sums with transpose(). */
  fineTune(cents: number): this {
    return this.applyParams({ fineTune: cents });
  }

  /**
   * Bakes transpose() + fineTune() into the samples and zeroes both, so notes keep
   * their pitch but play from re-pitched audio. Reloads like cropSample(): held
   * notes stop, trim/loop reset to the full buffer and `sample:loaded` fires,
   * then `pitch:committed` once the offsets are updated.
   * Returns null if there is no sample or no offset to commit.
   */
  async commitPitch(): Promise<AudioBuffer | null> {
    this.#assertNotDisposed();
    const { transpose, fineTune } = this.#params.values;
    const semitones = this.#transposeSemitones;
    if (!this.#buffer || semitones === 0) return null;
    const pitched = resampleForPitch(this.context, this.#buffer, semitones);
    const loaded = await this.#loadAudio(pitched, { skipPreProcessing: true }, true);
    this.#assertNotDisposed();
    if (!loaded) return null;
    // Subtract what was baked rather than zeroing, so a transpose() or
    // fineTune() made during the reload is kept.
    const current = this.#params.values;
    this.applyParams({
      transpose: current.transpose - transpose,
      fineTune: current.fineTune - fineTune,
    });
    this.#sendUpstreamMessage('pitch:committed', { semitones });
    return loaded;
  }

  get transposedBySemitones() {
    return this.#params.values.transpose;
  }

  get fineTuneCents() {
    return this.#params.values.fineTune;
  }

  /** Periods (sec) of `scale` degrees (semitones above C) over an octave range, ascending. */
  #getNotePeriodsInSeconds(scale: number[], lowestOctave: number, highestOctave: number): number[] {
    const periods: number[] = [];
    for (let octave = lowestOctave; octave <= highestOctave; octave++) {
      for (const interval of scale) {
        const midiNote = (octave + 1) * 12 + interval;
        periods.push(1 / midiNoteToFrequency(midiNote));
      }
    }
    return periods.sort((a, b) => a - b);
  }

  /**
   * Quantizes audio-rate loop periods to pitches of this scale. Pitches follow the
   * played midi-note like unlooped playback: with `scale: [0]`, a quantized
   * loop matches the midi-note's relative pitch in an octave within the given octave range.
   */
  setLoopPitchQuantization({
    scale = [0],
    lowestOctave = 1,
    highestOctave = 5,
  }: {
    scale?: number[];
    highestOctave?: number;
    lowestOctave?: number;
  } = {}) {
    this.#validateLoopPitchQuantization({ scale, lowestOctave, highestOctave });
    const periods = this.#getNotePeriodsInSeconds(scale, lowestOctave, highestOctave);
    this.#loopPitchPeriods = periods;

    this.#post({ type: 'voice:setLoopQuantizePeriods', value: periods });

    return this;
  }

  /**
   * Configured pitch-loop periods in seconds, shortest first, before playback-rate
   * transposition. Returns a copy. Use with setLoopDuration() to select a pitch loop;
   * longer durations continue to use the normal time-loop behavior.
   */
  getLoopPitchPeriods(): number[] {
    return [...this.#loopPitchPeriods];
  }

  #validateLoopPitchQuantization({
    scale,
    lowestOctave,
    highestOctave,
  }: Required<NonNullable<Parameters<SamplePlayer['setLoopPitchQuantization']>[0]>>) {
    if (scale.length === 0) {
      throw new RangeError('Scale must contain at least one note');
    }
    if (!scale.every(Number.isFinite)) {
      throw new RangeError(`Scale notes must be finite, got [${scale.join(', ')}]`);
    }
    if (!Number.isInteger(lowestOctave) || !Number.isInteger(highestOctave)) {
      throw new RangeError(`Octaves must be integers, got ${lowestOctave} to ${highestOctave}`);
    }
    if (lowestOctave > highestOctave) {
      throw new RangeError(`lowestOctave ${lowestOctave} is above highestOctave ${highestOctave}`);
    }
    if (highestOctave > 9) {
      throw new RangeError(`highestOctave must be at most 9, got ${highestOctave}`);
    }
  }

  /* === PARAMS === */

  /**
   * Stores the given `samplerParams` values and applies them together, so key order
   * doesn't matter. Numbers are clamped to their range; unknown keys and unusable
   * values are ignored. Emits one `params:changed` with the `values` that changed.
   * If a listener changes params itself, other listeners can get the two events out of
   * order; `getParams()` always has the current values.
   */
  applyParams(params: SamplerParams): this {
    this.#params.set(params);
    return this;
  }

  /** The current value of every param in `samplerParams`. */
  getParams(): SamplerParamValues {
    return { ...this.#params.values };
  }

  setVolume(volume: number): this {
    return this.applyParams({ volume });
  }

  /** Seconds into the loaded sample, as the fraction trim and loop params use. */
  #toSampleFraction(seconds: number): number | undefined {
    if (!Number.isFinite(seconds)) {
      throw new RangeError(`Trim and loop times must be finite, got ${seconds}`);
    }
    return this.#bufferDuration > 0 ? seconds / this.#bufferDuration : undefined;
  }

  /** Trim and loop setters take seconds and are ignored until a sample is loaded. */
  setTrimStart(seconds: number): this {
    return this.applyParams({ trimStart: this.#toSampleFraction(seconds) });
  }

  setTrimEnd(seconds: number): this {
    return this.applyParams({ trimEnd: this.#toSampleFraction(seconds) });
  }

  /** Set both trim edges at once so both land at one event time. */
  setTrimRange(startSeconds: number, endSeconds: number): this {
    return this.applyParams({
      trimStart: this.#toSampleFraction(startSeconds),
      trimEnd: this.#toSampleFraction(endSeconds),
    });
  }

  /** Schedules processor AudioParams at one event time so paired updates don't split across frames. */
  #setParams(values: Partial<Record<SamplePlayerWorkletAudioParamKey, number>>) {
    const params = this.#worklet?.parameters;
    if (!params) return;
    const now = this.now;
    for (const [name, value] of Object.entries(values)) {
      const param = params.get(name);
      if (!param) continue;
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now + 0.001);
    }
  }

  /**
   * Posts `voice:position` (fraction of the sample, can pass 1; ~60 Hz) per sounding voice,
   * and `voice:grains` (spawned grains' `position`, `start`, `gain`, `pan`, `detuneCents`) while it has any. Off by default.
   */
  enablePositionTracking(enabled: boolean): this {
    this.#positionTracking = enabled;
    this.#post({ type: 'voice:reportPlayheadPosition', value: enabled });
    return this;
  }

  /** Length glide time constant for pitch loops. 0 = stepped. */
  setLoopLengthGlide(seconds: number): this {
    return this.applyParams({ loopLengthGlide: seconds });
  }

  /**
   * Position glide time constant for pitch loops. 0 = instant.
   * Tape-like: the pitch bends while the loop moves.
   */
  setLoopPositionGlide(seconds: number): this {
    return this.applyParams({ loopPositionGlide: seconds });
  }

  setGlideTime(seconds: number): this {
    return this.applyParams({ glide: seconds });
  }

  /** Retune a playing voice instead of retriggering; `{ mode: 'off' }` restores normal triggering. */
  setLegato(settings: LegatoSettings): this {
    const { min, max } = samplerParams.legatoIntervalMin;
    const {
      mode,
      interval = [min, max],
      glide = samplerParams.legatoGlide.defaultValue,
    } = settings;
    return this.applyParams({
      legatoMode: mode,
      legatoGlide: glide,
      // Clamped here because params ignore Infinity, a natural open end.
      legatoIntervalMin: clamp(interval[0], min, max),
      legatoIntervalMax: clamp(interval[1], min, max),
    });
  }

  setLoopEnabled(enabled: boolean): this {
    // if loop is locked (ON), turning it off is disabled but turning it on should work
    if (this.#loopLocked && !enabled) return this;

    this.#post({ type: 'voice:setLoopEnabled', value: enabled });
    if (this.#loopEnabled === enabled) return this;
    this.#loopEnabled = enabled;

    this.#sendUpstreamMessage('loop:enabled', { enabled });
    return this;
  }

  setLoopLocked(locked: boolean): this {
    if (this.#loopLocked === locked) return this;

    this.#loopLocked = locked;
    this.setLoopEnabled(locked);

    this.#sendUpstreamMessage('loop:locked', { locked });
    return this;
  }

  setHoldEnabled(enabled: boolean) {
    if (this.#holdEnabled === enabled) return this;
    if (this.#holdLocked && !enabled) return this;

    this.#holdEnabled = enabled;
    if (!enabled) this.releaseAll();
    this.#sendUpstreamMessage('hold:enabled', { enabled });
    return this;
  }

  setHoldLocked(locked: boolean): this {
    if (this.#holdLocked === locked) return this;

    this.#holdLocked = locked;
    if (locked === false) this.releaseAll();

    this.#sendUpstreamMessage('hold:locked', { locked });
    return this;
  }

  #sustainPedalLoopFlag: boolean = false;

  setSustainPedal(pressed: boolean): this {
    if (this.#sustainPedalPressed === pressed) return this;

    this.#sustainPedalPressed = pressed;

    if (!this.#loopLocked) {
      if (this.#sustainPedalLoopFlag && !pressed) {
        this.#sustainPedalLoopFlag = false;
        this.setLoopEnabled(false);
      } else if (pressed && !this.#loopEnabled) {
        this.setLoopEnabled(true);
        this.#sustainPedalLoopFlag = true;
      }
    }

    if (!pressed) {
      // release() mutates the queue and respects explicit hold/hold-lock.
      const deferred = [...this.#sustainedNotes];
      this.#sustainedNotes.clear();
      for (const [note, count] of deferred) {
        for (let i = 0; i < count; i++) this.release(note);
      }
    }

    return this;
  }

  setPlaybackDirection(direction: SamplerParamValues['playbackDirection']): this {
    return this.applyParams({ playbackDirection: direction });
  }

  /**
   * Ping-pong loops turn around at both loop edges instead of jumping back, so
   * loop edge order no longer matters. Without it, loop edges set in reverse
   * order (start after end) make a reverse loop: the voice plays through the
   * loop once, then cycles it in reverse. A short pitched loop played ping-pong
   * sounds an octave lower, since one cycle covers the loop twice.
   */
  setLoopPingPong(enabled: boolean): this {
    return this.applyParams({ loopPingPong: Boolean(enabled) });
  }

  /**
   * When enabled, notes start at the loop instead of the trim start while looping:
   * at the lower loop edge, or the higher one when playing in reverse. Trim
   * still bounds playback. With looping off, notes start at trim as usual.
   */
  setStartFromLoop(enabled: boolean): this {
    return this.applyParams({ startFromLoop: Boolean(enabled) });
  }

  /**
   * When enabled, releasing a note exits the loop at its boundary and continues
   * playing through to the trim end instead of looping through the release tail.
   */
  setLoopUntilRelease(enabled: boolean): this {
    return this.applyParams({ loopUntilRelease: Boolean(enabled) });
  }

  setLoopDurationDriftAmount(amount: number): this {
    return this.applyParams({ loopDurationDrift: amount });
  }

  setPanDriftEnabled = (enabled: boolean) => this.applyParams({ panDrift: Boolean(enabled) });

  setTimestretchMode = (mode: TimestretchMode) => this.applyParams({ timestretchMode: mode });

  /** Experimental: for comparing source interpolation by ear, may be removed. */
  setInterpolation = (mode: InterpolationMode) => {
    if (mode !== 'linear' && mode !== 'hermite' && mode !== 'sinc') {
      throw new RangeError('Interpolation mode must be linear, hermite or sinc');
    }
    this.#interpolationMode = mode;
    this.#post({ type: 'voice:setInterpolation', value: mode });
    return this;
  };

  // Only 'period' needs them, and detection blocks, so nothing pays for it until then.
  #sendPitchPeriods() {
    const buffer = this.#buffer;
    const { timestretchMode } = this.#params.values;
    if (timestretchMode !== 'period' || !buffer || this.#pitchPeriodsSent) return;
    const { periods, hopSamples } = detectPitchPeriods(
      copyChannelData(buffer, 0),
      buffer.sampleRate,
    );
    this.#post({ type: 'voice:setPitchPeriods', periods, hopSamples });
    this.#pitchPeriodsSent = true;
  }

  setLoopStart = (seconds: number) =>
    this.applyParams({ loopStart: this.#toSampleFraction(seconds) });

  setLoopEnd = (seconds: number) => this.applyParams({ loopEnd: this.#toSampleFraction(seconds) });

  /** Moves the loop end. Negative puts it before the loop start. */
  setLoopDuration = (seconds: number) => this.setLoopEnd(this.loopStart + seconds);

  // Keytrack loop length to the played note (0 = fixed samples, 1 = constant loop time)
  setKeytrackLoopAmount(amount: number) {
    return this.applyParams({ keytrackLoop: amount });
  }

  getKeytrackLoopAmount = () => this.#params.values.keytrackLoop;

  /**
   * Experimental, for ear testing: scales the playhead rate (0 freezes, 1 is normal).
   * With timestretch, pitch stays; without it, pitch follows like tape.
   */
  setPlayheadRateMultiplier(multiplier: number): this {
    return this.applyParams({ speed: multiplier });
  }

  getPlayheadRateMultiplier = () => this.#params.values.speed;

  /**
   * Equal-power crossfade from normal playback (0) to spawned grains alone (1).
   * At 0, no new grains spawn.
   */
  setGrainMix(mix: number): this {
    return this.applyParams({ grainMix: mix });
  }

  getGrainMix = () => this.#params.values.grainMix;

  /** Spawned grain length in seconds. */
  setGrainSize(seconds: number): this {
    return this.applyParams({ grainSize: seconds });
  }

  getGrainSize = () => this.#params.values.grainSize;

  /**
   * Random offset from the playhead. At 0 there is no offset. At 1 the offset
   * can reach half the loop or trim length in either direction. Starts wrap inside the region.
   */
  setGrainStartRandom(amount: number): this {
    return this.applyParams({ grainStartRandom: amount });
  }

  getGrainStartRandom = () => this.#params.values.grainStartRandom;

  /** Spawned grains started per second on average (1-100), at most 8 at once. */
  setGrainDensity(perSecond: number): this {
    return this.applyParams({ grainDensity: perSecond });
  }

  getGrainDensity = () => this.#params.values.grainDensity;

  /** Spawned grain window (0.01-1): each Hann fade lasts shape / 2; 1 = full Hann. */
  setGrainShape(shape: number): this {
    return this.applyParams({ grainShape: shape });
  }

  getGrainShape = () => this.#params.values.grainShape;

  /**
   * Let grains spawned during a loop wrap or turn within that region.
   * When disabled, they read straight through the sample.
   */
  setGrainLoop(enabled: boolean): this {
    return this.applyParams({ grainLoop: Boolean(enabled) });
  }

  getGrainLoop = () => this.#params.values.grainLoop;

  /** Spawned grain pitch offset in semitones (-24 to 24). */
  setGrainPitch(semitones: number): this {
    return this.applyParams({ grainPitch: semitones });
  }

  getGrainPitch = () => this.#params.values.grainPitch;

  /** Spawned grain detune: random within ± `cents` (0-50). */
  setGrainDetune(cents: number): this {
    return this.applyParams({ grainDetune: cents });
  }

  getGrainDetune = () => this.#params.values.grainDetune;

  /** Spawned grain stereo spread: random pan within ± `spread` (0-1). */
  setGrainSpread(spread: number): this {
    return this.applyParams({ grainSpread: spread });
  }

  getGrainSpread = () => this.#params.values.grainSpread;

  /** Set both loop edges at once: one voice update. */
  setLoopRange(loopStartSeconds: number, loopEndSeconds: number) {
    return this.applyParams({
      loopStart: this.#toSampleFraction(loopStartSeconds),
      loopEnd: this.#toSampleFraction(loopEndSeconds),
    });
  }

  scrollLoopPosition(loopStart: number) {
    const loopDuration = this.loopEnd - this.loopStart;
    loopStart = clamp(
      loopStart,
      Math.max(0, -loopDuration),
      this.#bufferDuration - Math.max(0, loopDuration),
    );
    return this.setLoopRange(loopStart, loopStart + loopDuration);
  }

  /** PARAM GETTERS  */

  getLoopLengthGlide(): number {
    return this.#params.values.loopLengthGlide;
  }

  getLoopPositionGlide(): number {
    return this.#params.values.loopPositionGlide;
  }

  getGlideTime(): number {
    return this.#params.values.glide;
  }

  getHpfCutoff = () => this.#params.values.highpassFilter;
  getLpfCutoff = () => this.#params.values.lowpassFilter;

  /* === ENVELOPES === */

  /**
   * Returns a detached, serializable envelope config.
   *
   * SamplePlayer owns the editable config; voices receive snapshots to schedule from.
   */
  getEnvelope(id: SampleEnvelopeId): EnvelopeConfig {
    const stored = this.envelopeConfigs.get(id);
    if (stored) return cloneEnvelopeConfig(stored);

    const config = createDefaultSampleEnvelopeConfig(id, this.sampleDuration || 1);
    this.envelopeConfigs.set(id, config);
    return cloneEnvelopeConfig(config);
  }

  /** Shape length in seconds, before timeScale/rate sync; excludes sustain holds and loop repeats. */
  getEnvelopeDuration(id: SampleEnvelopeId): number {
    return getDuration(this.getEnvelope(id).shape.points);
  }

  /**
   * Merges `patch` into the current config and emits one `envelope:changed` message.
   * The merge is shallow: a `shape` in the patch replaces the whole shape.
   * `duration` proportionally scales the resulting shape's segments to seconds,
   * before playback timeScale/rate sync. It is not stored as a separate config field.
   * Alternatively, `durationRatio` scales to a positive multiple of the loaded sample's
   * duration (1 = full sample). Requires a loaded sample; cannot be combined with `duration`.
   * Updates follow the existing live-edit rules; sample loads still resize shapes.
   */
  updateEnvelope(
    id: SampleEnvelopeId,
    patch: Partial<EnvelopeConfig> & { duration?: number; durationRatio?: number },
  ): void {
    const { duration, durationRatio, ...configPatch } = patch;
    if (durationRatio !== undefined) {
      if (duration !== undefined) {
        throw new TypeError('Specify either duration or durationRatio');
      }
      if (!Number.isFinite(durationRatio) || durationRatio <= 0) {
        throw new RangeError('Envelope duration ratio must be finite and greater than zero');
      }
      if (this.sampleDuration <= 0) {
        throw new RangeError('Envelope duration ratio requires a loaded sample');
      }
    }
    const seconds = durationRatio === undefined ? duration : durationRatio * this.sampleDuration;
    const merged = { ...this.getEnvelope(id), ...configPatch };
    assertValidEnvelopeConfig(merged);
    if (seconds !== undefined) {
      merged.shape = { ...merged.shape, points: setDuration(merged.shape.points, seconds) };
      assertValidEnvelopeConfig(merged);
    }

    const next = cloneEnvelopeConfig(merged);
    this.envelopeConfigs.set(id, next);

    this.#postEnvelope(id, next);

    this.#sendUpstreamMessage('envelope:changed', { id, config: cloneEnvelopeConfig(next) });
  }

  /** Restores one envelope, or all when `id` is omitted, to defaults sized to the current sample. */
  resetEnvelope(id?: SampleEnvelopeId): void {
    (id ? [id] : SAMPLE_ENVELOPE_IDS).forEach((envId) =>
      this.updateEnvelope(
        envId,
        createDefaultSampleEnvelopeConfig(envId, this.sampleDuration || 1),
      ),
    );
  }

  /** The processor applies a new shape at its next point. */
  #postEnvelope(id: SampleEnvelopeId, config: EnvelopeConfig) {
    if (!this.envelopeIds.includes(id)) return;
    this.#post({
      type: 'voice:setEnvelope',
      target: getSampleEnvelopeProcessorTarget(id),
      value: config.enabled ? resolveSampleEnvelopeForProcessor(id, config) : null,
    });
  }

  /** Envelope ids on the current voices; empty until the player is initialized. The filter one needs an lpf. */
  get envelopeIds(): readonly SampleEnvelopeId[] {
    if (!this.#voices.length) return [];
    return getSampleEnvelopeIds(this.#voiceSignalChain.includes('lpf'));
  }

  /**
   * Named tap points covering the whole instrument, from the voice mix
   * (`voice.out`, unless `includeVoices` is false) through the bus to master out.
   * Pass to `monitorLevels` from `@kidlib/web-audio/debug`.
   */
  getGainStages({ includeVoices = true } = {}): GainStages {
    const busStages = Object.entries(this.#outBus.getGainStages()).map(([name, node]) => [
      `bus.${name}`,
      node,
    ]);
    return {
      ...(includeVoices && this.#worklet && { 'voice.out': this.#worklet }),
      ...Object.fromEntries(busStages),
      masterOut: this.#masterOut,
    };
  }

  /* === FX === */

  setDistortionMacro(amount: number): void {
    this.applyParams({ distortion: amount });
  }

  /** Sets part of what the `distortion` param sets. Not stored; the next `distortion` overwrites it. */
  setDrive(amount: number): void {
    this.#outBus.setDrive(amount);
  }

  /** Sets part of what the `distortion` param sets. Not stored; the next `distortion` overwrites it. */
  setClippingMacro(amount: number): void {
    this.#outBus.setClippingMacro(amount);
  }

  setDelayTime(seconds: number): void {
    this.applyParams({ delayTime: seconds });
  }

  setDelayFeedback(amount: number): void {
    this.applyParams({ delayFeedback: amount });
  }

  /** Sets both levels freely. Not stored; the next `dryWet` param overwrites them. */
  setDryWetMix = (mix: { dry: number; wet: number }) => {
    this.#outBus.setDryWetMix(mix);
  };

  sendToFx = (effect: BusNodeName, amount: number) => {
    if (effect === 'reverb') this.applyParams({ reverbSend: amount });
    else if (effect === 'delay') this.applyParams({ delaySend: amount });
    else console.warn(`Send effect ${effect} not found`);
  };

  /** 'pre' sets the voice filters (the `lowpassFilter` param), 'post' the bus filter, which isn't stored. */
  setLpfCutoff = (hz: number, preOrPostFx: 'pre' | 'post' | 'all' = 'pre') => {
    if (preOrPostFx !== 'post') this.applyParams({ lowpassFilter: hz });
    if (preOrPostFx !== 'pre') this.#outBus.setLpfCutoff(hz);
  };

  /** 'post' sets the bus filter (the `highpassFilter` param), 'pre' the voice filters, which aren't in it. */
  setHpfCutoff = (hz: number, preOrPostFx: 'pre' | 'post' = 'post') => {
    if (preOrPostFx === 'post') {
      this.applyParams({ highpassFilter: hz });
    } else {
      this.#voiceHpfCutoff = hz;
      this.#post({ type: 'voice:setHpfCutoff', value: hz });
    }
  };

  setReverbAmount = (amount: number) => {
    this.applyParams({ reverbSize: amount });
  };

  setFeedbackDecay(value: number) {
    this.applyParams({ feedbackDecay: value });
  }

  setFeedbackLowpassCutoff(freqHz: number) {
    this.applyParams({ feedbackLpf: freqHz });
  }

  // === FEEDBACK ===

  setFeedbackAmount = (amount: number) => {
    this.applyParams({ feedback: amount });
  };

  setFeedbackMode(mode: SamplerParamValues['feedbackMode']) {
    this.applyParams({ feedbackMode: mode });
  }

  setFeedbackPitchScale(value: number) {
    this.applyParams({ feedbackPitch: value });
  }

  /* === PUBLIC GETTERS === */

  get sampleDuration(): number {
    return this.#bufferDuration;
  }

  get volume(): number {
    return this.#params.values.volume;
  }

  set volume(value: number) {
    this.applyParams({ volume: value });
  }

  get loopEnabled(): boolean {
    return this.#loopEnabled;
  }

  get holdEnabled(): boolean {
    return this.#holdEnabled;
  }

  /** Set the amplitude LFO rate in Hz. */
  setGainLFOFrequency(hz: number): void {
    this.applyParams({ gainLFORate: hz });
  }

  setGainLFODepth(depth: number): void {
    this.applyParams({ gainLFODepth: depth });
  }

  /** Set the pitch LFO rate in Hz. */
  setPitchLFOFrequency(hz: number): void {
    this.applyParams({ pitchLFORate: hz });
  }

  /** Modulates voice detune; depth is in cents. */
  setPitchLFODepth(cents: number): void {
    this.applyParams({ pitchLFODepth: cents });
  }

  get trimStart(): number {
    return this.#params.values.trimStart * this.#bufferDuration;
  }

  get trimEnd(): number {
    return this.#params.values.trimEnd * this.#bufferDuration;
  }

  /** Whether notes start at the loop instead of the trim start while looping is on. */
  get startFromLoop(): boolean {
    return this.#params.values.startFromLoop;
  }

  /** Whether releasing a note exits the loop at its boundary and plays through to the trim end. */
  get loopUntilRelease(): boolean {
    return this.#params.values.loopUntilRelease;
  }

  get loopStart(): number {
    return this.#params.values.loopStart * this.#bufferDuration;
  }

  get loopEnd(): number {
    return this.#params.values.loopEnd * this.#bufferDuration;
  }

  get isLoaded() {
    return this.#isLoaded;
  }

  get audiobuffer() {
    return this.#buffer;
  }

  /* === CLEANUP === */

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancelPendingLoad?.(new Error('SamplePlayer is disposed'));
    for (const pending of this.#pendingFlushes.values()) {
      pending.reject(new Error('SamplePlayer is disposed'));
    }
    this.#pendingFlushes.clear();
    try {
      this.context.removeEventListener('statechange', this.#onContextStateChange);
      this.releaseAll();

      // Clear sustained notes
      this.#sustainedNotes.clear();

      for (const voice of this.#voices) {
        if (voice.midiNote !== null) this.#voiceStopped(voice);
      }
      this.#voices = [];
      this.#worklet?.disconnect();
      this.#worklet?.port.close();
      this.#worklet = null;

      if (this.#outBus) {
        this.#outBus.dispose();
        this.#outBus = null as unknown as InstrumentBus;
      }

      this.#gainLFO?.dispose();
      this.#pitchLFO?.dispose();

      this.disconnect();

      // Reset state variables
      this.#bufferDuration = 0;
      this.#buffer = null;
      this.#initialized = false;
      this.#isLoaded = false;
      this.#useZeroCrossings = false;
      this.#loopEnabled = false;

      unregisterNode(this.nodeId);
    } catch (error) {
      console.error(`Error disposing Sampler ${this.nodeId}:`, error);
    }
  }
}
