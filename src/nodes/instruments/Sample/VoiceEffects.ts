import { LibAudioNode, Destination, NodeType } from '@/nodes';
import { registerNode, NodeID, unregisterNode } from '@/nodes/node-store';

import { assert, DEFAULT_ROOT_MIDI_NOTE, mapToRange, transposeMidiNote } from '@/utils';
import { HarmonicFeedback } from '@/nodes/effects/HarmonicFeedback';
import { LFO } from '@/nodes/modulators/LFO/LFO';
import { CustomLibWaveform, WaveformOptions } from '@/utils/audiodata/generate/generateWaveform';
import { samplerParams } from './sampler-params';

export type SampleVoiceChainNode = 'feedback' | 'am' | 'hpf' | 'lpf';
type MainThreadVoiceChainNode = 'feedback' | 'am';

export const DEFAULT_VOICE_SIGNAL_CHAIN: readonly SampleVoiceChainNode[] = [
  'am',
  'hpf',
  'feedback',
  'lpf',
];

/**
 * One voice's main-thread effect chain, fed by that voice's processor output.
 * `SamplePlayer` owns the voice; feedback and the AM LFO follow the notes it hands over.
 */
export class VoiceEffects {
  readonly nodeId: NodeID;
  readonly nodeType: NodeType = 'sample-voice';
  /** LibNode: the chain is built in the constructor. */
  readonly initialized = true;

  #outputNode: GainNode;
  /** This voice's audio as it leaves the processor. */
  #source: GainNode;

  #am_lfo: LFO | null = null;
  #am_lfo_semitone_offset: number = samplerParams.amModOctaveOffset.defaultValue * 12;
  #am_gain: GainNode | null = null;
  #feedback: HarmonicFeedback | null = null;

  /** Semitones added to the played MIDI note for the effects that track pitch; the processor applies its own. */
  #transposeSemitones = 0;

  #internalSignalChain: readonly MainThreadVoiceChainNode[];

  /** Wires voice `voiceIndex` of the player's processor through the remaining main-thread chain. */
  constructor(
    private context: BaseAudioContext,
    worklet: AudioWorkletNode,
    voiceIndex: number,
    signalChain: readonly SampleVoiceChainNode[] = DEFAULT_VOICE_SIGNAL_CHAIN,
  ) {
    if (new Set(signalChain).size !== signalChain.length) {
      throw new TypeError('Voice signal chain cannot contain duplicate nodes');
    }

    this.nodeId = registerNode(this.nodeType, this);
    // HPF and LPF run inside SamplePlayerProcessor; only remaining main-thread stages live here.
    this.#internalSignalChain = signalChain.filter(
      (node): node is MainThreadVoiceChainNode => node === 'am' || node === 'feedback',
    );

    this.#outputNode = new GainNode(context, { gain: 1 });
    this.#source = new GainNode(context, { gain: 1 });

    try {
      this.#initInternalSignalChainNodes();
      this.#connectAudioChain(worklet, voiceIndex);
    } catch (error) {
      this.dispose(); // or the registration outlives a voice nobody holds
      throw error;
    }
  }

  /**
   * Each chain entry as the pair of nodes the signal enters and leaves by.
   * Nodes with an internal path (HarmonicFeedback) expose different faces;
   * connecting one's input straight to its output would bypass that path.
   */
  #chainStages(): { name: string; in: AudioNode; out: AudioNode }[] {
    const map: Record<MainThreadVoiceChainNode, AudioNode | HarmonicFeedback | null> = {
      feedback: this.#feedback,
      am: this.#am_gain,
    };
    return this.#internalSignalChain.map((name) => {
      const node = map[name];
      assert(node, `VoiceEffects: "${name}" not initialized!`);
      return node instanceof HarmonicFeedback
        ? { name, in: node.input, out: node.output }
        : { name, in: node, out: node };
    });
  }

  #connectAudioChain(worklet: AudioWorkletNode, voiceIndex: number) {
    const stages = [
      { name: 'worklet', in: this.#source as AudioNode, out: this.#source as AudioNode },
      ...this.#chainStages(),
      { name: 'out', in: this.#outputNode as AudioNode, out: this.#outputNode as AudioNode },
    ];
    for (let i = 0; i < stages.length - 1; i++) stages[i].out.connect(stages[i + 1].in);
    worklet.connect(this.#source, voiceIndex);
  }

  /**
   * Named tap points along this voice's internal chain, in signal order.
   * Pass to `monitorLevels` from `@kidlib/web-audio/debug`.
   */
  getGainStages(): Record<string, AudioNode> {
    return {
      worklet: this.#source,
      ...Object.fromEntries(this.#chainStages().map(({ name, out }) => [name, out])),
      out: this.#outputNode,
    };
  }

  #chainIncludes(node: MainThreadVoiceChainNode) {
    return this.#internalSignalChain.includes(node);
  }

  #initInternalSignalChainNodes() {
    if (this.#chainIncludes('feedback')) {
      this.#feedback = new HarmonicFeedback(this.context);
    }

    if (this.#chainIncludes('am')) {
      this.#am_gain = new GainNode(this.context, { gain: 1 });
      this.#am_lfo = new LFO(this.context);
      this.#am_lfo.setWaveform('pulse');
      this.#am_lfo.setDepth(0);
      this.#am_lfo.setMusicalNote(this.#amMidiNote(DEFAULT_ROOT_MIDI_NOTE));
      this.#am_lfo.connect(this.#am_gain.gain);
    }
  }

  /** Retunes the held note's feedback and AM LFO; `heldMidiNote` is null while the voice is free. */
  setTransposeSemitones(semitones: number, heldMidiNote: number | null) {
    if (this.#transposeSemitones === semitones) return;
    this.#transposeSemitones = semitones;
    if (heldMidiNote !== null) {
      this.followNote(heldMidiNote, {
        timestamp: this.context.currentTime,
        glideTime: 0.01,
        retuned: true,
      });
    }
  }

  /**
   * Moves feedback and the AM LFO to a played MIDI note; they add the transpose.
   * A new note restarts feedback decay and the LFO may glide from `glideFromMidiNote`.
   * With `retuned`, the sounding note only changes pitch.
   */
  followNote(
    midiNote: number,
    options: {
      timestamp: number;
      glideTime: number;
      retuned?: boolean;
      glideFromMidiNote?: number | null;
    },
  ) {
    const { timestamp, glideTime, retuned = false, glideFromMidiNote = null } = options;
    const transposedMidiNote = transposeMidiNote(midiNote, this.#transposeSemitones);
    const amMidiNote = this.#amMidiNote(midiNote);
    if (retuned) {
      this.#feedback?.setPitch(transposedMidiNote, 0, timestamp, glideTime);
      this.#am_lfo?.setMusicalNote(amMidiNote, { timestamp, glideTime });
      return;
    }

    this.#feedback?.trigger(transposedMidiNote, {
      secondsFromNow: Math.max(0, timestamp - this.context.currentTime),
      glideTime,
      triggerDecay: true,
    });

    this.#am_lfo?.setMusicalNote(amMidiNote, {
      divisor: 1,
      glideTime,
      glideFromMidiNote:
        glideFromMidiNote === null ? undefined : this.#amMidiNote(glideFromMidiNote),
      timestamp,
    });
  }

  /** The AM LFO's MIDI note for a played MIDI note: transposed, plus its octave offset. */
  #amMidiNote(midiNote: number) {
    return transposeMidiNote(midiNote, this.#transposeSemitones + this.#am_lfo_semitone_offset);
  }

  // === LFOs ===

  setModulationDepth(modType: 'AM' | 'FM', depth: number) {
    if (modType === 'AM' && !this.#chainIncludes('am')) return this;

    const safeDepth = mapToRange(depth, 0, 1, 0, 0.95, {
      warn: true,
      name: 'voiceEffects.setModulationDepth',
    });

    if (modType === 'AM') {
      // Dips below unity instead of boosting above it: gain stays in [1 - depth, 1].
      this.#am_gain?.gain.setValueAtTime(1 - safeDepth / 2, this.context.currentTime);
      this.#am_lfo?.setDepth(safeDepth / 2);
    } else if (modType === 'FM') {
      console.warn('VoiceEffects: FM modulation not implemented yet');
    }
    return this;
  }

  setModulationWaveform(
    modType: 'AM' | 'FM' = 'AM',
    waveform: CustomLibWaveform | OscillatorType | PeriodicWave = 'triangle',
    customWaveOptions: WaveformOptions = {},
  ) {
    if (modType === 'AM' && !this.#chainIncludes('am')) return this;

    if (modType === 'AM') {
      this.#am_lfo?.setWaveform(waveform, customWaveOptions);
    } else if (modType === 'FM') {
      console.info('VoiceEffects: FM modulation not implemented yet');
    }
    return this;
  }

  /** CONNECTIONS */

  connect(destination: Destination, output?: number, input?: number): Destination {
    if (destination instanceof LibAudioNode) {
      this.#outputNode.connect(destination.input, output);
    } else if (destination instanceof AudioParam) {
      this.#outputNode.connect(destination, output);
    } else if (destination instanceof AudioNode) {
      this.#outputNode.connect(destination, output, input);
    } else {
      console.warn('VoiceEffects: Unsupported destination', destination);
    }
    return destination;
  }

  disconnect(destination?: Destination): this {
    if (!destination) {
      this.#outputNode.disconnect();
    } else if (destination instanceof AudioNode) {
      this.#outputNode.disconnect(destination);
    } else if (destination instanceof AudioParam) {
      this.#outputNode.disconnect(destination);
    }
    return this;
  }

  get feedback() {
    return this.#feedback;
  }

  /** `heldMidiNote` is null while the voice is free; a held note's LFO moves at once. */
  setAMModOctaveOffset(offset: number, heldMidiNote: number | null) {
    assert(
      offset >= samplerParams.amModOctaveOffset.min &&
        offset <= samplerParams.amModOctaveOffset.max,
      `AM modulation octave offset must be between ${samplerParams.amModOctaveOffset.min} and ${samplerParams.amModOctaveOffset.max}`,
    );
    const semitoneOffset = offset * 12; // convert octaves to semitones
    this.#am_lfo_semitone_offset = semitoneOffset;
    if (this.#am_lfo && heldMidiNote !== null) {
      this.#am_lfo.setMusicalNote(this.#amMidiNote(heldMidiNote));
    }
  }

  dispose(): void {
    this.disconnect();
    this.#am_lfo?.dispose();
    this.#am_lfo = null;
    this.#feedback?.dispose();
    unregisterNode(this.nodeId);
  }
}
