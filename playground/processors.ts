import { SAMPLE_PLAYER_WORKLET_AUDIOPARAMS } from '../src/worklets/processors/play/sample-player-paramdescriptors.ts';
import type { LoadedSample } from './samples';

export type ControlGroup = string;

export type RangeControlSpec = {
  kind: 'range';
  id: string;
  label: string;
  group: ControlGroup;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit?: string;
  /** Scale slider max to loaded sample duration (seconds). */
  boundsFromDuration?: boolean;
  /** Reset value to sample duration when a new sample loads. */
  defaultToDuration?: boolean;
  apply: (node: AudioWorkletNode, ctx: AudioContext, value: number) => void;
};

export type ToggleControlSpec = {
  kind: 'toggle';
  id: string;
  label: string;
  group: ControlGroup;
  defaultValue: boolean;
  apply: (node: AudioWorkletNode, ctx: AudioContext, value: boolean) => void;
};

export type SelectControlSpec = {
  kind: 'select';
  id: string;
  label: string;
  group: ControlGroup;
  options: readonly { value: string; label: string }[];
  defaultValue: string;
  apply: (node: AudioWorkletNode, ctx: AudioContext, value: string) => void;
};

export type ControlSpec = RangeControlSpec | ToggleControlSpec | SelectControlSpec;

export type ProcessorStatusSnapshot = {
  playhead?: string;
  loop?: string;
  logLine?: string;
};

export type PlaygroundProcessorSpec = {
  id: string;
  label: string;
  /** Repo-relative path under `src/worklets/`. */
  entry: string;
  processorName: string;
  voiceCount: number;
  createNode: (ctx: AudioContext, destination: AudioNode) => AudioWorkletNode;
  onReady?: (node: AudioWorkletNode, ctx: AudioContext) => void;
  loadSample: (node: AudioWorkletNode, ctx: AudioContext, sample: LoadedSample) => void;
  noteOn: (
    node: AudioWorkletNode,
    ctx: AudioContext,
    midiNote: number,
    velocity: number,
    triggerId: number,
  ) => void;
  noteOff: (node: AudioWorkletNode, ctx: AudioContext, midiNote: number) => void;
  allNotesOff: (node: AudioWorkletNode, ctx: AudioContext) => void;
  controls: readonly ControlSpec[];
  parseReport?: (data: Record<string, unknown>) => ProcessorStatusSnapshot | null;
};

function setParam(node: AudioWorkletNode, ctx: AudioContext, name: string, value: number): void {
  const param = node.parameters.get(name);
  if (!param) return;
  param.setValueAtTime(value, ctx.currentTime);
}

const samplePlayerProcessorSpec: PlaygroundProcessorSpec = {
  id: 'sample-player',
  label: 'SamplePlayerProcessor (current)',
  entry: 'src/worklets/processors/play/sample-player-processor.js',
  processorName: 'sample-player-processor',
  voiceCount: 8,

  createNode(ctx, destination) {
    const voiceCount = this.voiceCount;
    const outputChannelCount = Array.from({ length: voiceCount * 2 }, (_, i) =>
      i % 2 === 0 ? 2 : 1,
    );
    const node = new AudioWorkletNode(ctx, this.processorName, {
      numberOfInputs: 0,
      numberOfOutputs: voiceCount * 2,
      outputChannelCount,
      processorOptions: { voiceCount },
    });
    for (let i = 0; i < voiceCount; i++) {
      node.connect(destination, i * 2);
    }
    return node;
  },

  onReady(node) {
    node.port.postMessage({ type: 'voice:reportPlayheadPosition', value: true });
  },

  loadSample(node, ctx, sample) {
    node.port.postMessage({ type: 'pool:allNotesOff', timestamp: ctx.currentTime });
    // Copy channels so hot-reloading the worklet can re-send the cached sample.
    const buffer = sample.channels.map((ch) => new Float32Array(ch));
    node.port.postMessage({
      type: 'voice:setBuffer',
      buffer,
      durationSeconds: sample.durationSeconds,
    });
  },

  noteOn(node, ctx, midiNote, velocity, triggerId) {
    node.port.postMessage({
      type: 'pool:noteOn',
      triggerId,
      timestamp: ctx.currentTime,
      midiNote,
      velocity,
      glideTime: 0,
    });
  },

  noteOff(node, ctx, midiNote) {
    node.port.postMessage({
      type: 'pool:noteOff',
      midiNote,
      timestamp: ctx.currentTime,
    });
  },

  allNotesOff(node, ctx) {
    node.port.postMessage({
      type: 'pool:allNotesOff',
      timestamp: ctx.currentTime,
    });
  },

  controls: [
    // Playback
    {
      kind: 'range',
      id: 'masterGain',
      label: 'Master gain',
      group: 'Playback',
      min: SAMPLE_PLAYER_WORKLET_AUDIOPARAMS.masterGain.minValue,
      max: SAMPLE_PLAYER_WORKLET_AUDIOPARAMS.masterGain.maxValue,
      step: 0.01,
      defaultValue: 0.8,
      apply: (node, ctx, v) => setParam(node, ctx, 'masterGain', v),
    },
    {
      kind: 'range',
      id: 'pan',
      label: 'Pan',
      group: 'Playback',
      min: -1,
      max: 1,
      step: 0.01,
      defaultValue: 0,
      apply: (node, ctx, v) => setParam(node, ctx, 'pan', v),
    },
    {
      kind: 'range',
      id: 'playbackRate',
      label: 'Playback rate',
      group: 'Playback',
      min: 0.1,
      max: 8,
      step: 0.01,
      defaultValue: 1,
      unit: 'x',
      apply: (node, ctx, v) => setParam(node, ctx, 'playbackRate', v),
    },
    {
      kind: 'range',
      id: 'detune',
      label: 'Detune',
      group: 'Playback',
      min: -2400,
      max: 2400,
      step: 1,
      defaultValue: 0,
      unit: 'ct',
      apply: (node, ctx, v) => setParam(node, ctx, 'detune', v),
    },
    {
      kind: 'range',
      id: 'trimStart',
      label: 'Trim start',
      group: 'Playback',
      min: 0,
      max: 2,
      step: 0.001,
      defaultValue: 0,
      unit: 's',
      boundsFromDuration: true,
      apply: (node, ctx, v) => setParam(node, ctx, 'trimStart', v),
    },
    {
      kind: 'range',
      id: 'trimEnd',
      label: 'Trim end',
      group: 'Playback',
      min: 0,
      max: 2,
      step: 0.001,
      defaultValue: 2,
      unit: 's',
      boundsFromDuration: true,
      defaultToDuration: true,
      apply: (node, ctx, v) => setParam(node, ctx, 'trimEnd', v),
    },
    {
      kind: 'toggle',
      id: 'pitchEnabled',
      label: 'Pitch tracking',
      group: 'Playback',
      defaultValue: true,
      apply: (node, _ctx, v) => node.port.postMessage({ type: 'pool:setPitchEnabled', value: v }),
    },
    {
      kind: 'select',
      id: 'playbackDirection',
      label: 'Playback direction',
      group: 'Playback',
      options: [
        { value: 'forward', label: 'Forward' },
        { value: 'reverse', label: 'Reverse' },
      ],
      defaultValue: 'forward',
      apply: (node, _ctx, v) =>
        node.port.postMessage({ type: 'voice:setPlaybackDirection', playbackDirection: v }),
    },
    {
      kind: 'select',
      id: 'interpolation',
      label: 'Interpolation',
      group: 'Playback',
      options: [
        { value: 'linear', label: 'Linear' },
        { value: 'hermite', label: 'Hermite' },
        { value: 'sinc', label: 'Sinc' },
      ],
      defaultValue: 'linear',
      apply: (node, _ctx, v) => node.port.postMessage({ type: 'voice:setInterpolation', value: v }),
    },

    // Loop
    {
      kind: 'toggle',
      id: 'loopEnabled',
      label: 'Loop enabled',
      group: 'Loop',
      defaultValue: true,
      apply: (node, _ctx, v) => node.port.postMessage({ type: 'voice:setLoopEnabled', value: v }),
    },
    {
      kind: 'toggle',
      id: 'loopPingPong',
      label: 'Ping-pong',
      group: 'Loop',
      defaultValue: false,
      apply: (node, _ctx, v) => node.port.postMessage({ type: 'voice:setLoopPingPong', value: v }),
    },
    {
      kind: 'toggle',
      id: 'startFromLoop',
      label: 'Start from loop',
      group: 'Loop',
      defaultValue: false,
      apply: (node, _ctx, v) => node.port.postMessage({ type: 'voice:setStartFromLoop', value: v }),
    },
    {
      kind: 'toggle',
      id: 'panDriftEnabled',
      label: 'Pan drift',
      group: 'Loop',
      defaultValue: false,
      apply: (node, _ctx, v) =>
        node.port.postMessage({ type: 'voice:setPanDriftEnabled', value: v }),
    },
    {
      kind: 'range',
      id: 'loopStart',
      label: 'Loop start',
      group: 'Loop',
      min: 0,
      max: 2,
      step: 0.0005,
      defaultValue: 0.1,
      unit: 's',
      boundsFromDuration: true,
      apply: (node, ctx, v) => setParam(node, ctx, 'loopStart', v),
    },
    {
      kind: 'range',
      id: 'loopEnd',
      label: 'Loop end',
      group: 'Loop',
      min: 0,
      max: 2,
      step: 0.0005,
      defaultValue: 0.6,
      unit: 's',
      boundsFromDuration: true,
      apply: (node, ctx, v) => setParam(node, ctx, 'loopEnd', v),
    },
    {
      kind: 'range',
      id: 'keytrackLoopAmount',
      label: 'Keytrack loop',
      group: 'Loop',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0,
      apply: (node, _ctx, v) =>
        node.port.postMessage({ type: 'voice:setKeytrackLoopAmount', value: v }),
    },
    {
      kind: 'range',
      id: 'loopDurationDriftAmount',
      label: 'Loop drift',
      group: 'Loop',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0,
      apply: (node, ctx, v) => setParam(node, ctx, 'loopDurationDriftAmount', v),
    },
    {
      kind: 'range',
      id: 'loopLengthGlide',
      label: 'Length glide',
      group: 'Loop',
      min: 0,
      max: 1,
      step: 0.005,
      defaultValue: 0,
      unit: 's',
      apply: (node, _ctx, v) =>
        node.port.postMessage({ type: 'voice:setLoopLengthGlide', value: v }),
    },
    {
      kind: 'range',
      id: 'loopPositionGlide',
      label: 'Position glide',
      group: 'Loop',
      min: 0,
      max: 1,
      step: 0.005,
      defaultValue: 0,
      unit: 's',
      apply: (node, _ctx, v) =>
        node.port.postMessage({ type: 'voice:setLoopPositionGlide', value: v }),
    },
  ],

  parseReport(data) {
    const type = typeof data.type === 'string' ? data.type : '';
    switch (type) {
      case 'voice:position': {
        const pos = typeof data.position === 'number' ? data.position : 0;
        const voice = typeof data.voice === 'number' ? data.voice : 0;
        return { playhead: `v${voice} ${(pos * 100).toFixed(1)}%` };
      }
      case 'loop:range': {
        if (data.idle) return null;
        const start = typeof data.loopStart === 'number' ? data.loopStart : 0;
        const end = typeof data.loopEnd === 'number' ? data.loopEnd : 0;
        const mode = typeof data.loopMode === 'string' ? data.loopMode : '';
        const kind = data.isInPitchLoop ? 'pitch' : 'time';
        return {
          loop: `${start.toFixed(4)}s .. ${end.toFixed(4)}s (${kind}, ${mode})`,
        };
      }
      case 'initialized':
      case 'voice:loaded':
      case 'voice:started':
      case 'voice:ended':
      case 'voice:retuned':
      case 'voice:releasing': {
        const voicePart = typeof data.voice === 'number' ? ` v${data.voice}` : '';
        const notePart = typeof data.midiNote === 'number' ? ` note=${data.midiNote}` : '';
        return { logLine: `${type}${voicePart}${notePart}` };
      }
      default:
        return null;
    }
  },
};

/**
 * Add new/experimental processors here (e.g. a clean-room rewrite) to switch
 * between them directly in the playground dropdown without touching SamplePlayer.
 */
export const PROCESSORS: readonly PlaygroundProcessorSpec[] = [samplePlayerProcessorSpec];
