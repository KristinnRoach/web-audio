// InstrumentMasterBus.ts

import { type AudioDestination, ILibAudioNode, LibAudioNode } from '@/nodes/LibAudioNode';
import { registerNode, NodeID, unregisterNode } from '@/nodes/node-store';
import { GainStages } from '@/nodes/LibNode';

import { Message, MessageBus, MessageHandler, createMessageBus } from '@/events';

import { clamp, mapToRange, transposeMidiNote } from '@/utils';
import { clampHz, maxSafeHz } from '@/nodes/params/audioparam-utils';

import { DEFAULT } from '@/constants';
import {
  DEFAULT_COMPRESSOR_SETTINGS,
  DEFAULT_LIMITER_SETTINGS,
  DISTORTION_MACRO_TRIM_DB,
  VOICE_SUM_GAIN,
} from './defaults';

import { DattorroReverb } from '@/nodes/effects/DattorroReverb';
import { HarmonicFeedback } from '../effects/HarmonicFeedback';

import { createDelay, createDistortion } from '@/worklets/worklet-factory';
import { DelayWorklet, DistortionWorklet } from '@/worklets/worklet-types';
import { WorkletNode } from '@/worklets/WorkletNode';

export type BusNodeName =
  // Main mix nodes
  | 'input'
  | 'output'
  | 'dryMix'
  | 'wetMix'
  | 'hpf'
  | 'lpf'
  // Effect nodes
  | 'distortion'
  | 'feedback'
  | 'reverb'
  | 'compressor'
  | 'limiter'
  | 'delay';

export type BusSendName = `${BusNodeName}_send`;

type BusNodeTypeMap = {
  input: ILibAudioNode<GainNode>;
  lpf: ILibAudioNode<BiquadFilterNode>;
  hpf: ILibAudioNode<BiquadFilterNode>;
  dryMix: ILibAudioNode<GainNode>;
  wetMix: ILibAudioNode<GainNode>;
  output: ILibAudioNode<GainNode>;
  compressor: ILibAudioNode<DynamicsCompressorNode>;
  limiter: ILibAudioNode<DynamicsCompressorNode>;
  feedback: HarmonicFeedback;
  distortion: ILibAudioNode<DistortionWorklet>;
  reverb: DattorroReverb;
  delay?: ILibAudioNode<DelayWorklet>;
};

export class InstrumentBus implements ILibAudioNode {
  readonly nodeId: NodeID;
  readonly nodeType = 'InstrumentBus';
  #messages: MessageBus<Message>;
  #context: BaseAudioContext;
  #initialized = false;
  #initPromise: Promise<void> | null = null;

  /** Last cutoff from `setLpfCutoff`, which is the envelope's base. Set in init(). */
  #lpfCutoffHz = 0;
  /** Semitones added to every followed MIDI note. */
  #transposeSemitones = 0;

  #nodes: Partial<BusNodeTypeMap> = {};
  #internalRouting = new Map<string, string[]>();

  #sendNodes = new Map<BusNodeName, ILibAudioNode<GainNode>>();

  #outgoingConnections = new Set<NodeID>();
  #incomingConnections = new Set<NodeID>();

  constructor(context: BaseAudioContext) {
    this.nodeId = registerNode(this.nodeType, this);
    this.#context = context;
    this.#messages = createMessageBus(this.nodeId);
  }

  createGainNode(
    context: BaseAudioContext,
    options: { initialGain?: number } = {},
  ): ILibAudioNode<GainNode> {
    const { initialGain = 1 } = options;

    return new LibAudioNode<GainNode>(
      new GainNode(this.#context, { gain: initialGain }),
      context,
      'gain',
    );
  }

  async init(): Promise<void> {
    if (this.#initialized) return;
    if (this.#initPromise) return this.#initPromise;

    this.#initPromise = (async () => {
      try {
        // Create nodes
        const input = this.createGainNode(this.#context, { initialGain: VOICE_SUM_GAIN });
        const dryMix = this.createGainNode(this.#context, { initialGain: 1 });
        const wetMix = this.createGainNode(this.#context, { initialGain: 1 });
        const output = this.createGainNode(this.#context, { initialGain: 1 });

        this.#lpfCutoffHz = maxSafeHz(this.#context.sampleRate);

        const lpf = new LibAudioNode<BiquadFilterNode>(
          new BiquadFilterNode(this.#context, {
            type: 'lowpass',
            Q: DEFAULT.LPF_Q,
            frequency: this.#lpfCutoffHz,
          }),
          this.#context,
          'lpf',
        );

        const hpf = new LibAudioNode<BiquadFilterNode>(
          new BiquadFilterNode(this.#context, {
            type: 'highpass',
            Q: DEFAULT.HPF_Q,
            frequency: 20,
          }),
          this.#context,
          'hpf',
        );

        const compressor = new LibAudioNode<DynamicsCompressorNode>(
          new DynamicsCompressorNode(this.#context, DEFAULT_COMPRESSOR_SETTINGS),
          this.#context,
          'compressor',
        );

        const limiter = new LibAudioNode<DynamicsCompressorNode>(
          new DynamicsCompressorNode(this.#context, DEFAULT_LIMITER_SETTINGS),
          this.#context,
          'limiter',
        );

        const distortion = new LibAudioNode<DistortionWorklet>(
          createDistortion(this.#context),
          this.#context,
          'distortion',
          { createIOGains: true }, // output gain carries the macro's level trim
        );

        const delay = new LibAudioNode<DelayWorklet>(
          createDelay(this.#context),
          this.#context,
          'Delay',
          { createIOGains: false },
        );

        // Nodes that already implement ILibAudioNode
        const reverb = new DattorroReverb(this.#context);
        const feedback = new HarmonicFeedback(this.#context);

        // Add to Map
        this.#addNodes({
          input,
          lpf,
          hpf,
          dryMix,
          wetMix,
          output,
          compressor,
          limiter,
          feedback,
          distortion,
          reverb,
          delay,
        });

        // Create sends
        this.#createSendNode('reverb');
        this.#createSendNode('delay');

        this.#setupDefaultRouting();
        // this.debugRouting(); // Uncomment for debugging

        this.#initialized = true;
      } catch {}
    })();
    return this.#initPromise;
  }

  // === ROUTING ===

  #connectChain = (chain: Array<BusNodeName | BusSendName>): this => {
    for (let i = 0; i < chain.length - 1; i++) {
      this.#connectFromTo(chain[i], chain[i + 1]);
    }
    return this;
  };

  #setupDefaultRouting(): void {
    // Dry chain
    this.#connectChain(['input', 'feedback', 'dryMix']);

    // Delay chain
    this.#connectChain(['feedback', 'delay_send', 'delay', 'wetMix']);

    this.#connectChain(['delay', 'reverb_send']);

    // Reverb chain
    this.#connectChain(['feedback', 'reverb_send', 'reverb', 'wetMix']);

    // Combine chains
    this.#connectChain(['wetMix', 'distortion']);
    this.#connectFromTo('dryMix', 'distortion');

    // Shared output chain. The compressor is left unrouted: its automatic makeup
    // gain (~+6 dB, not adjustable) pushed every chord into the limiter.
    this.#connectChain(['distortion', 'hpf', 'lpf', 'limiter', 'output']);
  }

  #connectFromTo(from: BusNodeName | BusSendName, to: BusNodeName | BusSendName): this {
    const fromNode = from.endsWith('_send')
      ? this.getNode(from as BusSendName)
      : this.getNode(from as BusNodeName);

    const toNode = to.endsWith('_send')
      ? this.getNode(to as BusSendName)
      : this.getNode(to as BusNodeName);

    if (!fromNode || !toNode) {
      console.warn(`Cannot connect ${from} -> ${to}: node not found`);
      return this;
    }

    fromNode.connect(toNode);

    // Track connection
    const connections = this.#internalRouting.get(from) || [];
    if (!connections.includes(to)) {
      connections.push(to);
      this.#internalRouting.set(from, connections);
    }

    return this;
  }

  #disconnectFromTo(from: string, to?: string): this {
    const fromNode = this.#nodes[from as keyof BusNodeTypeMap];
    if (!fromNode) return this;

    if (to) {
      const toNode = this.#nodes[to as keyof BusNodeTypeMap];
      if (toNode) {
        fromNode.disconnect(toNode);

        // Update tracking
        const connections = this.#internalRouting.get(from) || [];
        const index = connections.indexOf(to);
        if (index > -1) {
          connections.splice(index, 1);
          this.#internalRouting.set(from, connections);
        }
      }
    } else {
      // Disconnect all
      fromNode.disconnect();
      this.#internalRouting.set(from, []);
    }

    return this;
  }

  // === NODE MGMT ===

  #createSendNode = (
    nodeName: BusNodeName,
    options: { initGain?: number } = {},
  ): ILibAudioNode<GainNode> => {
    const { initGain = 0.0 } = options;
    const node = new LibAudioNode<GainNode>(
      new GainNode(this.#context, { gain: initGain }),
      this.#context,
      'gain',
    );
    this.#sendNodes.set(nodeName, node);
    return node;
  };

  getNode<K extends BusNodeName>(name: K): BusNodeTypeMap[K];
  getNode(name: BusSendName): ILibAudioNode<GainNode> | undefined;
  getNode(name: BusNodeName | BusSendName): any {
    if (name.endsWith('_send')) {
      const node = name.replace('_send', '') as BusNodeName;
      return this.#sendNodes.get(node);
    }
    return this.#nodes[name as keyof BusNodeTypeMap];
  }

  getSendNode = (name: BusNodeName) => this.#sendNodes.get(name);

  #addNode<K extends keyof BusNodeTypeMap>(name: K, node: BusNodeTypeMap[K]): void {
    this.#nodes[name] = node;
    this.#internalRouting.set(name as string, []);
  }

  #addNodes(nodes: Partial<BusNodeTypeMap>): this {
    (Object.keys(nodes) as Array<keyof BusNodeTypeMap>).forEach((name) => {
      const node = nodes[name];
      if (node !== undefined) {
        this.#addNode(name, node);
      }
    });
    return this;
  }

  removeNode(name: string): this {
    const node = this.#nodes[name as keyof BusNodeTypeMap];
    if (node) {
      // Disconnect everything
      this.#disconnectFromTo(name);

      // Remove from other connections
      for (const [fromName, connections] of this.#internalRouting) {
        const index = connections.indexOf(name);
        if (index > -1) {
          connections.splice(index, 1);
          this.#internalRouting.set(fromName, connections);
        }
      }

      // Clean up
      delete this.#nodes[name as keyof BusNodeTypeMap];
      this.#internalRouting.delete(name);
    }

    return this;
  }

  // === NOTES ===

  /** Retunes feedback to the last MIDI note followed; `lastMidiNote` is null before the first. */
  setTransposeSemitones(semitones: number, lastMidiNote: number | null): this {
    if (this.#transposeSemitones === semitones) return this;
    this.#transposeSemitones = semitones;
    if (lastMidiNote !== null) {
      this.followNote(lastMidiNote, { timestamp: this.now, glideTime: 0.01, retuned: true });
    }
    return this;
  }

  /**
   * Moves feedback to a played MIDI note; adds the transpose.
   * A new note restarts feedback decay. With `retuned`, only its pitch moves.
   */
  followNote(
    midiNote: number,
    options: { timestamp: number; glideTime: number; retuned?: boolean },
  ): this {
    const { timestamp, glideTime, retuned = false } = options;
    const transposedMidiNote = transposeMidiNote(midiNote, this.#transposeSemitones);
    const feedback = this.getFeedback();
    if (retuned) {
      feedback?.setPitch(transposedMidiNote, 0, timestamp, glideTime);
      return this;
    }

    feedback?.trigger(transposedMidiNote, {
      secondsFromNow: Math.max(0, timestamp - this.now),
      glideTime,
      triggerDecay: true,
    });
    return this;
  }

  // === PARAMS ===

  setSendAmount(effect: BusNodeName, amount: number): this {
    const sendNode = this.#sendNodes.get(effect);

    if (!sendNode) {
      console.warn(`Send effect ${effect} not found`);
      return this;
    }

    const safeAmount = Math.max(0, Math.min(1, amount));
    sendNode.setParam('gain', safeAmount);

    return this;
  }

  setHpfCutoff(hz: number): this {
    const safeHz = clampHz(hz, this.context.sampleRate);
    this.getNode('hpf')?.audioNode.frequency.setTargetAtTime(
      safeHz,
      this.now,
      DEFAULT.CUTOFF_SMOOTHING_SEC,
    );
    return this;
  }

  setLpfCutoff(hz: number): this {
    const safeHz = clampHz(hz, this.context.sampleRate);
    this.#lpfCutoffHz = safeHz;

    // Always write, even with an envelope set: the knob has to do something between
    // notes. The next noteOn pins and redraws from #lpfCutoffHz, so the envelope
    // wins from there; turning the knob mid-note is the only place the two overlap.
    this.getNode('lpf')?.audioNode.frequency.setTargetAtTime(
      safeHz,
      this.now,
      DEFAULT.CUTOFF_SMOOTHING_SEC,
    );
    return this;
  }

  setCompressorParams(params: {
    threshold?: number;
    knee?: number;
    ratio?: number;
    attack?: number;
    release?: number;
  }): this {
    const node = this.getNode('compressor')?.audioNode;

    if (params.threshold !== undefined) {
      node.threshold.setValueAtTime(params.threshold, this.now);
    }
    if (params.knee !== undefined) {
      node.knee.setValueAtTime(params.knee, this.now);
    }
    if (params.ratio !== undefined) {
      node.ratio.setValueAtTime(params.ratio, this.now);
    }
    if (params.attack !== undefined) {
      node.attack.setValueAtTime(params.attack, this.now);
    }
    if (params.release !== undefined) {
      node.release.setValueAtTime(params.release, this.now);
    }

    return this;
  }

  setDryWetMix(mix: { dry: number; wet: number }): this {
    if (mix.dry !== undefined) {
      const safeDry = Math.max(0, Math.min(1, mix.dry));
      this.getNode('dryMix')?.setParam('gain', safeDry);
    }

    if (mix.wet !== undefined) {
      const safeWet = Math.max(0, Math.min(1, mix.wet));
      this.getNode('wetMix')?.setParam('gain', safeWet);
    }

    return this;
  }

  setDelayTime(seconds: number): this {
    const safeTime = clamp(seconds, 0, 5.0);
    this.getNode('delay')?.setParam('delayTime', safeTime);

    return this;
  }

  setDelayFeedback(amount: number): this {
    const safeAmount = mapToRange(amount, 0, 1, 0, 0.99);
    this.getNode('delay')?.setParam('feedbackAmount', safeAmount);
    return this;
  }

  /**
   * Set the character modes for the delay processor, in the order in which to process (e.g. ['filtered', 'bitCrushed'])
   */
  setDelayCharacter(modes: Array<'clean' | 'bitCrushed' | 'filtered'>): this {
    const delayNode = this.getNode('delay');
    delayNode?.audioNode.sendProcessorMessage({ type: 'setCharacter', modes });
    return this;
  }

  setReverbSize(amount: number): this {
    const reverb = this.getNode('reverb');
    if (reverb && 'setAmountMacro' in reverb && typeof reverb.setAmountMacro === 'function') {
      reverb.setAmountMacro(amount);
    }
    return this;
  }

  setReverbDecay(decay: number) {
    this.getNode('reverb')?.setParam('decay', decay);
    return this;
  }

  setDistortionMacro(amount: number) {
    const safeAmount = clamp(amount, 0, 1);
    this.setDrive(safeAmount);

    const tamedForClip = mapToRange(safeAmount, 0, 1, 0, 0.95);
    this.setClippingMacro(tamedForClip);

    // Drive and clipping flatten the waveform, so loudness climbs even though the
    // peak is capped. Trim it back so the knob changes tone, not volume.
    const trim = Math.pow(10, (DISTORTION_MACRO_TRIM_DB * safeAmount) / 20);
    (this.getNode('distortion')?.output as GainNode | undefined)?.gain.setTargetAtTime(
      trim,
      this.now,
      0.01,
    );
  }

  setDrive(amount: number) {
    this.getNode('distortion')?.setParam('distortionDrive', amount);
    return this;
  }

  setClippingMacro(amount: number) {
    const safeAmount = clamp(amount, 0, 1);
    const distortion = this.getNode('distortion');
    distortion?.setParam('clippingAmount', safeAmount);

    // Lower thresholds clip harder but also boost noise and quiet sound more.
    const clipThreshold = mapToRange(safeAmount, 0, 1, 0.5, 0.06);

    distortion?.setParam('clippingThreshold', clipThreshold);
    return this;
  }

  setClippingMode(mode: 'soft-clipping' | 'hard-clipping') {
    const distortion = this.getNode('distortion');
    if (distortion instanceof WorkletNode) {
      distortion.sendProcessorMessage({
        type: 'setLimitingMode',
        mode: mode,
      });
    }
  }

  setFeedbackAmount(amount: number) {
    const feedback = this.getNode('feedback');
    if (feedback && 'setAmountMacro' in feedback && typeof feedback.setAmountMacro === 'function') {
      feedback.setAmountMacro(amount);
    }
    return this;
  }

  setFeedbackPitchScale(value: number) {
    const feedback = this.getNode('feedback');
    if (
      feedback &&
      'setDelayMultiplier' in feedback &&
      typeof feedback.setDelayMultiplier === 'function'
    ) {
      feedback.setDelayMultiplier(value);
    }
    return this;
  }

  setFeedbackDecay(amount: number) {
    this.getNode('feedback')?.setDecay(amount);
    return this;
  }

  setFeedbackLowpassCutoff(amount: number) {
    this.getNode('feedback')?.setLowpassCutoff(amount);
    return this;
  }

  connect(destination: AudioDestination): void {
    this.getNode('output').connect(destination);

    if ('nodeId' in destination && typeof destination.nodeId === 'string') {
      this.#outgoingConnections.add(destination.nodeId);
      (destination as any).addIncoming?.(this.nodeId);
    }
  }

  disconnect(destination?: AudioDestination): void {
    this.getNode('output').disconnect(destination);

    if (destination && 'nodeId' in destination && typeof destination.nodeId === 'string') {
      this.#outgoingConnections.delete(destination.nodeId);
      (destination as any).removeIncoming?.(this.nodeId);
    } else if (!destination) {
      this.#outgoingConnections.clear();
    }
  }

  addIncoming(sourceNodeId: NodeID): void {
    this.#incomingConnections.add(sourceNodeId);
  }

  removeIncoming(sourceNodeId: NodeID): void {
    this.#incomingConnections.delete(sourceNodeId);
  }

  setParam(name: string, value: number): void {
    switch (name) {
      case 'outputLevel':
        this.outputLevel = value;
        break;
      case 'reverbAmount':
        this.setReverbSize(value);
        break;
      case 'feedbackAmount':
        this.setFeedbackAmount(value);
        break;
      case 'feedbackDecay':
        this.setFeedbackDecay(value);
        break;
      case 'drive':
        this.setDrive(value);
        break;
      case 'hpfCutoff':
        this.setHpfCutoff(value);
        break;
      case 'lpfCutoff':
        this.setLpfCutoff(value);
        break;
      default:
        console.warn(`Parameter '${name}' not recognized on InstrumentMasterBus`);
        break;
    }
  }

  getAudioParam(name: string): AudioParam | null {
    switch (name) {
      case 'outputLevel':
        return this.getNode('output').getAudioParam('gain');
      case 'hpfCutoff':
        return this.getNode('hpf')?.getAudioParam('frequency') || null;
      case 'lpfCutoff':
        return this.getNode('lpf')?.getAudioParam('frequency') || null;
      default:
        return null;
    }
  }

  // Convenience node getters
  getInput() {
    return this.getNode('input');
  }
  getOutput() {
    return this.getNode('output');
  }
  getLpf() {
    return this.getNode('lpf');
  }
  getHpf() {
    return this.getNode('hpf');
  }
  getDryMix() {
    return this.getNode('dryMix');
  }
  getWetMix() {
    return this.getNode('wetMix');
  }
  getCompressor() {
    return this.getNode('compressor');
  }
  getLimiter() {
    return this.getNode('limiter');
  }
  getDistortion() {
    return this.getNode('distortion');
  }
  getReverb() {
    return this.getNode('reverb');
  }
  getFeedback() {
    return this.getNode('feedback');
  }

  dispose(): void {
    // Disconnect all nodes
    for (const name of Object.keys(this.#nodes)) {
      this.#disconnectFromTo(name);
    }

    // Children register themselves in the node store; dispose them so they're released
    for (const node of Object.values(this.#nodes)) node?.dispose();
    for (const node of this.#sendNodes.values()) node.dispose();

    // Clear all maps
    this.#nodes = {};
    this.#internalRouting.clear();
    this.#sendNodes.clear();

    unregisterNode(this.nodeId);
  }

  // Accessors - now perfectly typed without casts!
  get audioNode(): GainNode {
    return this.getNode('output').audioNode;
  }

  get context(): BaseAudioContext {
    return this.#context;
  }

  get connections() {
    return {
      outgoing: Array.from(this.#outgoingConnections),
      incoming: Array.from(this.#incomingConnections),
    };
  }

  get input(): GainNode {
    return this.getNode('input')?.audioNode;
  }

  get output(): GainNode {
    return this.getNode('output')?.audioNode;
  }

  get now(): number {
    return this.#context.currentTime;
  }

  set outputLevel(level: number) {
    const safeValue = Math.max(0, Math.min(1, level));
    this.getNode('output').setParam('gain', safeValue);
  }

  get outputLevel(): number {
    const param = this.getNode('output').getAudioParam('gain');
    return param?.value || 0;
  }

  // Compatibility getters
  get initialized(): boolean {
    return this.#initialized;
  }

  get dryWetMix(): { dry: number; wet: number } {
    return {
      dry: this.getNode('dryMix')?.getAudioParam('gain')?.value || 0,
      wet: this.getNode('wetMix')?.getAudioParam('gain')?.value || 0,
    };
  }

  getSendAmount(effect: BusNodeName): number {
    const sendNode = this.#sendNodes.get(effect);
    return sendNode?.getAudioParam('gain')?.value ?? 0;
  }

  // Debug methods
  getRoutingMap(): Record<string, string[]> {
    const routing: Record<string, string[]> = {};
    for (const [from, connections] of this.#internalRouting) {
      routing[from] = [...connections];
    }
    return routing;
  }

  debugRouting(): void {
    console.debug('=== Bus Routing Map ===');
    for (const [from, connections] of this.#internalRouting) {
      if (connections.length > 0) {
        console.debug(`${from} -> ${connections.join(', ')}`);
      }
    }
    console.debug('======================');
  }

  debugSends(): void {
    console.debug('=== Sends ===');
    for (const [effect] of this.#sendNodes) {
      const sendAmount = this.getSendAmount(effect);
      console.debug(`${effect}: Send=${sendAmount.toFixed(2)}}`);
    }
    console.debug('=================================');
  }

  listNodes(): string[] {
    return Object.keys(this.#nodes);
  }

  /**
   * Named tap points for level monitoring, keyed by bus node name.
   * Pass to `monitorLevels` from `@kidlib/web-audio/debug`.
   */
  getGainStages(): GainStages {
    return Object.fromEntries(
      Object.entries(this.#nodes)
        .filter(([, node]) => node !== undefined)
        .map(([name, node]) => [name, node!.output]),
    );
  }

  // Message handling
  onMessage(type: string, handler: MessageHandler<Message>): () => void {
    return this.#messages.onMessage(type, handler);
  }
}
