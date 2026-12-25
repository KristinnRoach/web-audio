import { LibAudioNode, Destination, NodeType } from '@/nodes';
import { registerNode, NodeID, unregisterNode } from '@/nodes/node-store';

export type SampleVoiceChainNode = 'feedback' | 'am' | 'hpf' | 'lpf';

export const DEFAULT_VOICE_SIGNAL_CHAIN: readonly SampleVoiceChainNode[] = [
  'am',
  'hpf',
  'feedback',
  'lpf',
];

/**
 * Passthrough wrapper for one voice's processor output (`worklet[voiceIndex] -> out`).
 * All per-voice effects (AM, HPF, feedback, LPF) now run inside `SamplePlayerProcessor`;
 * this wrapper remains until Step 7 mixes voices inside the processor.
 */
export class VoiceEffects {
  readonly nodeId: NodeID;
  readonly nodeType: NodeType = 'sample-voice';
  /** LibNode: the chain is built in the constructor. */
  readonly initialized = true;

  #outputNode: GainNode;
  /** This voice's audio as it leaves the processor. */
  #source: GainNode;

  /** Wires voice `voiceIndex` of the player's processor to this voice's output node. */
  constructor(
    context: BaseAudioContext,
    worklet: AudioWorkletNode,
    voiceIndex: number,
    signalChain: readonly SampleVoiceChainNode[] = DEFAULT_VOICE_SIGNAL_CHAIN,
  ) {
    if (new Set(signalChain).size !== signalChain.length) {
      throw new TypeError('Voice signal chain cannot contain duplicate nodes');
    }

    this.nodeId = registerNode(this.nodeType, this);
    this.#outputNode = new GainNode(context, { gain: 1 });
    this.#source = new GainNode(context, { gain: 1 });

    try {
      this.#source.connect(this.#outputNode);
      worklet.connect(this.#source, voiceIndex);
    } catch (error) {
      this.dispose(); // or the registration outlives a voice nobody holds
      throw error;
    }
  }

  /**
   * Named tap points along this voice's remaining main-thread path, in signal order.
   * Pass to `monitorLevels` from `@kidlib/web-audio/debug`.
   */
  getGainStages(): Record<string, AudioNode> {
    return {
      worklet: this.#source,
      out: this.#outputNode,
    };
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

  dispose(): void {
    this.disconnect();
    unregisterNode(this.nodeId);
  }
}
