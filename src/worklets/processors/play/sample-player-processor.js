import { SAMPLE_PLAYER_WORKLET_AUDIOPARAM_DESCRIPTORS } from './sample-player-paramdescriptors.ts';
import { SamplePlayerVoice } from './engine/sample-player-voice.js';
import { VoicePool } from './engine/voice-pool.js';

// Once per AudioWorkletGlobalScope: a later player must not stall one that is already sounding.
let warmedUp = false;

/**
 * Plays a short silent note on a throwaway voice, so the browser compiles the render path
 * now. Compiling it in the first note's block can overrun the audio thread.
 */
function warmUpRender() {
  if (warmedUp) return;
  warmedUp = true;
  const voice = new SamplePlayerVoice({ sampleRate, random: () => 0.5, postMessage() {} });
  voice.setBuffer([new Float32Array(128)]);
  voice.setEffectChain(['am', 'hpf', 'feedback', 'lpf']);
  voice.setEnvelope('gain', {
    shape: {
      points: [
        { time: 0, value: 0 },
        { time: 0.001, value: 1 },
        { time: 0.002, value: 0 },
      ],
      mode: { type: 'sustain' },
      sustainPoint: 1,
      releasePoint: 1,
    },
  });
  voice.loopEnabled = true;
  const parameters = Object.fromEntries(
    SAMPLE_PLAYER_WORKLET_AUDIOPARAM_DESCRIPTORS.map(({ name, defaultValue }) => [
      name,
      new Float32Array([defaultValue]),
    ]),
  );
  const output = [new Float32Array(128), new Float32Array(128)];
  voice.start(0, 0);
  // Attack, a loop wrap, then release.
  for (let block = 0; block < 3; block++) {
    if (block === 2) voice.release(0);
    voice.render(output, parameters, block * 128, (block * 128) / sampleRate);
  }
}

/**
 * One processor per player. It owns every voice: `processorOptions.voiceCount`
 * `VoiceSlot`s (each wrapping a `SamplePlayerVoice`) sharing one `VoicePool`
 * and one set of AudioParams. Voice `i` renders to `outputs[i]` (stereo).
 *
 * Voice messages with a `voice` index go to that voice; untagged ones go to all.
 * Pool commands and flush are node-wide. Voice reports carry their index;
 * initialized, flushed and voice:loaded are node-wide.
 * Messages and ordering: docs/SAMPLE_PLAYER_PROCESSOR.md.
 */
export class SamplePlayerProcessor extends AudioWorkletProcessor {
  // ===== PARAMETER DESCRIPTORS =====
  static get parameterDescriptors() {
    return SAMPLE_PLAYER_WORKLET_AUDIOPARAM_DESCRIPTORS;
  }

  // ===== CONSTRUCTOR =====

  constructor(options) {
    super();

    this.pool = new VoicePool();
    // One voice slot per voice: tracks allocator state and owns its SamplePlayerVoice and postMessage.
    this.voiceSlots = Array.from(
      { length: options?.processorOptions?.voiceCount ?? 1 },
      (_, index) => {
        const postMessage = (message) => this.port.postMessage({ ...message, voice: index });
        const voice = new SamplePlayerVoice({
          sampleRate,
          random: () => Math.random(),
          postMessage: (message) => {
            if (message.type === 'voice:ended') voiceSlot.markAvailable();
            postMessage(message);
          },
        });
        const voiceSlot = this.pool.addVoice(voice, { postMessage });
        return voiceSlot;
      },
    );
    // The first voice: the voice tests drive a one-voice processor through it.
    this.voiceSlot = this.voiceSlots[0];
    this.voice = this.voiceSlot.voice;

    this.port.onmessage = this.#handleMessage.bind(this);

    warmUpRender();

    // Signal to node that processor is initialized
    this.port.postMessage({ type: 'initialized' });
  }

  // ===== MESSAGE HANDLING =====

  #handleMessage(event) {
    const { type, value } = event.data;

    switch (type) {
      case 'flush':
        // FIFO: preceding messages have been handled, including queued notes.
        this.port.postMessage({ type: 'flushed', id: event.data.id });
        return;

      case 'pool:noteOn':
      case 'pool:noteOff':
      case 'pool:allNotesOff':
        this.pool.schedule(event.data);
        return;

      case 'pool:setLegato':
        this.pool.allocator.legato = value;
        return;

      case 'pool:setTransposeSemitones':
        this.pool.setTransposeSemitones(value, currentTime);
        return;

      case 'pool:setPitchKeytrack':
        this.pool.setPitchKeytrack(value, currentTime);
        return;
    }

    const index = event.data.voice;
    for (const target of index === undefined ? this.voiceSlots : [this.voiceSlots[index]]) {
      this.#handleVoiceMessage(target, event.data);
    }
    // Once per buffer, after every voice it addressed has it.
    if (type === 'voice:setBuffer') {
      const { durationSeconds } = event.data;
      this.port.postMessage({ type: 'voice:loaded', durationSeconds, time: currentTime });
    }
  }

  #handleVoiceMessage(voiceSlot, data) {
    const { voice } = voiceSlot;
    const {
      type,
      value,
      buffer,
      timestamp,
      zeroCrossings,
      periods,
      hopSamples,
      playbackDirection,
      triggerId,
      target,
    } = data;

    switch (type) {
      case 'voice:setLoopQuantizePeriods':
        voice.setLoopQuantizePeriods(value);
        break;

      case 'voice:setBuffer':
        voice.setBuffer(buffer);
        break;

      case 'voice:setZeroCrossings':
        voice.setZeroCrossings(zeroCrossings);
        break;

      case 'voice:setPitchPeriods':
        voice.setPitchPeriods(periods, hopSamples);
        break;

      // Voice tests start and stop a voice directly; SamplePlayer goes through the pool.
      case 'voice:start':
        voiceSlot.start(triggerId, timestamp, data.midiNote, this.pool.startOptions(data));
        break;

      case 'voice:stop':
        voiceSlot.stop(timestamp);
        break;

      case 'voice:setEnvelope':
        voice.setEnvelope(target, value);
        break;

      case 'voice:setLoopEnabled':
        voice.loopEnabled = value;
        break;

      case 'voice:setLoopPingPong':
        voice.loopPingPong = value;
        break;

      case 'voice:setPanDriftEnabled':
        voice.setPanDriftEnabled(value);
        break;

      case 'voice:setPlaybackDirection': {
        voice.playbackDirection = playbackDirection;
        break;
      }

      // Starts on the resolved loop.
      case 'voice:setStartFromLoop':
        voice.startFromLoop = value;
        break;

      // Exits the loop on note-off and plays through to the trim end.
      case 'voice:setLoopUntilRelease':
        voice.loopUntilRelease = Boolean(value);
        break;

      case 'voice:reportPlayheadPosition':
        voice.reportPlayheadPosition = value;
        break;

      case 'voice:setLoopLengthGlide':
        voice.setLoopLengthGlide(value);
        break;

      case 'voice:setLoopPositionGlide':
        voice.setLoopPositionGlide(value);
        break;

      case 'voice:setKeytrackLoopAmount':
        voice.setKeytrackLoopAmount(value);
        break;

      case 'voice:setPlayheadRateMultiplier':
        voice.setPlayheadRateMultiplier(value);
        break;

      case 'voice:setTimestretchMode':
        voice.setTimestretchMode(value);
        break;

      case 'voice:setInterpolation':
        voice.interpolation = value;
        break;

      case 'voice:setGrainMix':
        voice.setGrainMix(value);
        break;

      case 'voice:setGrainSize':
        voice.setGrainSize(value);
        break;

      case 'voice:setGrainStartRandom':
        voice.setGrainStartRandom(value);
        break;

      case 'voice:setGrainDensity':
        voice.setGrainDensity(value);
        break;

      case 'voice:setGrainShape':
        voice.setGrainShape(value);
        break;

      case 'voice:setGrainLoop':
        voice.setGrainLoop(value);
        break;

      case 'voice:setGrainPitch':
        voice.setGrainPitch(value);
        break;

      case 'voice:setGrainDetune':
        voice.setGrainDetune(value);
        break;

      case 'voice:setGrainSpread':
        voice.setGrainSpread(value);
        break;

      case 'voice:setEffectChain':
        voice.setEffectChain(value);
        break;

      case 'voice:setHpfCutoff':
        voice.setHpfCutoff(value, data.smoothingTime);
        break;

      case 'voice:setLpfCutoff':
        voice.setLpfCutoff(value, data.smoothingTime);
        break;

      case 'voice:setFeedbackAmount':
        voice.setFeedbackAmount(value);
        break;

      case 'voice:setFeedbackDecay':
        voice.setFeedbackDecay(value);
        break;

      case 'voice:setFeedbackLowpassCutoff':
        voice.setFeedbackLowpassCutoff(value, data.smoothingTime);
        break;

      case 'voice:setFeedbackPitchScale':
        voice.setFeedbackPitchScale(value, data.smoothingTime);
        break;

      case 'voice:setAmDepth':
        voice.setAmDepth(value);
        break;

      case 'voice:setAmOctaveOffset':
        voice.setAmOctaveOffset(value);
        break;

      case 'voice:setAmWaveform':
        voice.setAmWaveform(value, data.dutyCycle);
        break;
    }
  }

  // ===== MAIN PROCESS METHOD =====

  process(inputs, outputs, parameters) {
    this.pool.advance(currentTime + (outputs[0]?.[0]?.length ?? 128) / sampleRate);

    this.voiceSlots.forEach(({ voice }, index) => {
      const output = outputs[index];
      if (!output) return;
      if (!voice.canRender) return voice.reportIdle(parameters, currentTime);
      voice.render(output, parameters, currentFrame, currentTime);
    });
    return true;
  }
}

registerProcessor('sample-player-processor', SamplePlayerProcessor);
