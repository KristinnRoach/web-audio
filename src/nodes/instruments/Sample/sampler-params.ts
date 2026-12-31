// Descriptors for the params SamplePlayer owns: range, default and optional
// presentation (taper, step, formatting). SamplePlayer holds the values and
// applies them; see createParamState.
import { maxSafeHz, MIN_HZ } from '@/nodes/params/audioparam-utils';
import {
  DEFAULT_DUTY_CYCLE,
  MAX_DUTY_CYCLE,
  MIN_DUTY_CYCLE,
  OSCILLATOR_WAVEFORMS,
} from '@/worklets/shared/dsp/oscillator.js';
import type {
  BooleanParamDescriptor,
  ChoiceParamDescriptor,
  NumberParamDescriptor,
  ParamDescriptor,
  ParamValues,
} from '@/nodes/params/param-state';

export type SamplerParamDescriptor = ParamDescriptor;

const number = (descriptor: Omit<NumberParamDescriptor, 'kind'>): NumberParamDescriptor => ({
  kind: 'number',
  ...descriptor,
});
const toggle = (label: string, defaultValue = false): BooleanParamDescriptor => ({
  kind: 'boolean',
  label,
  defaultValue,
  format: (on) => (on ? 'On' : 'Off'),
});
const choice = <T extends string>(
  label: string,
  options: readonly T[],
  defaultValue: NoInfer<T>,
): ChoiceParamDescriptor<T> => ({ kind: 'choice', label, options, defaultValue });

/** Control position in [0, 1] for a value: inverse of the `curve` taper. */
export const samplerParamPosition = (d: NumberParamDescriptor, v: number) =>
  ((v - d.min) / (d.max - d.min)) ** (1 / (d.curve ?? 1));

const percent = (v: number) => `${(v * 100).toFixed(0)}%`;
/** Readout of the knob position, not the value: a curved knob reads 50% at its middle. */
const positionPercent =
  (key: string) =>
  (v: number): string =>
    percent(
      samplerParamPosition(samplerParams[key as SamplerParamKey] as NumberParamDescriptor, v),
    );
const hz = (v: number) => (v >= 1 ? `${v.toFixed(1)}Hz` : `${v.toFixed(2)}Hz`);
const semitones = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v)} st`;
const kHz = (v: number) => `${(v / 1000).toFixed(1)}kHz`;
const hzOrKhz = (v: number) => (v >= 1000 ? kHz(v) : hz(v));

/** Normalized position -> seconds readout */
const seconds = (v: number, duration: number) => `${(v * duration).toFixed(2)}s`;
const milliseconds = (v: number, duration: number) => {
  const ms = v * duration * 1000;
  return `${ms.toFixed(Math.abs(ms) < 10 ? 1 : 0)}ms`;
};
const secondsOrMilliseconds = (v: number, duration: number) =>
  Math.abs(v * duration) < 1 ? milliseconds(v, duration) : seconds(v, duration);

export const samplerParams = {
  volume: number({
    label: 'Volume',
    min: 0,
    max: 1,
    defaultValue: 0.75,
    format: positionPercent('volume'),
  }),
  dryWet: number({
    label: 'Dry/Wet',
    min: 0,
    max: 1,
    defaultValue: 0.5,
    format: positionPercent('dryWet'),
  }),
  glide: number({
    label: 'Glide',
    min: 0,
    max: 8,
    defaultValue: 0,
    step: 0.001,
    curve: 4,
    format: (v) => v.toFixed(3),
  }),

  // Legato: when a note retunes a playing voice instead of starting a new one.
  legatoMode: choice('Legato', ['off', 'always', 'pitchLoop'], 'off'),
  legatoGlide: choice('Legato Glide', ['always', 'legato'], 'always'),
  // Signed semitones from the voice's current note; the full range allows any interval.
  // The two ends may be in either order.
  legatoIntervalMin: number({
    label: 'Legato Interval Min',
    min: -127,
    max: 127,
    defaultValue: -127,
    step: 1,
    format: semitones,
  }),
  legatoIntervalMax: number({
    label: 'Legato Interval Max',
    min: -127,
    max: 127,
    defaultValue: 127,
    step: 1,
    format: semitones,
  }),

  // Filters. `lowpassFilter` is on each voice and `highpassFilter` on the bus;
  // the other two are named for where they are.
  lowpassFilter: number({
    label: 'LPF',
    min: MIN_HZ,
    max: maxSafeHz(),
    defaultValue: maxSafeHz(),
    curve: 5,
    format: hzOrKhz,
  }),
  highpassFilter: number({
    label: 'HPF',
    min: MIN_HZ,
    max: maxSafeHz(),
    defaultValue: MIN_HZ,
    curve: 5,
    format: hzOrKhz,
  }),

  voiceHighpassFilter: number({
    label: 'Voice HPF',
    min: MIN_HZ,
    max: maxSafeHz(),
    defaultValue: 40,
    curve: 5,
    format: hzOrKhz,
  }),
  busLowpassFilter: number({
    label: 'Bus LPF',
    min: MIN_HZ,
    max: maxSafeHz(),
    defaultValue: maxSafeHz(),
    curve: 5,
    format: hzOrKhz,
  }),

  // Feedback
  feedbackMode: choice(
    'Feedback Mode',
    ['monophonic', 'polyphonic', 'double-trouble'],
    'monophonic',
  ),
  feedback: number({
    label: 'Feedback',
    min: 0,
    max: 1,
    defaultValue: 0,
    step: 0.001,
    curve: 2.5,
    format: positionPercent('feedback'),
  }),
  feedbackPitch: number({
    label: 'FB-Pitch',
    min: 0.25,
    max: 4,
    defaultValue: 0.5,
    allowedValues: [0.25, 0.5, 1, 2, 3, 4],
    curve: 2,
  }),
  feedbackDecay: number({
    label: 'FB-Decay',
    min: 0,
    max: 1,
    defaultValue: 0.15,
    curve: 1.5,
    format: positionPercent('feedbackDecay'),
  }),
  feedbackLpf: number({
    label: 'FB-LPF',
    min: 100,
    max: 16000,
    defaultValue: 6000,
    curve: 5,
    format: hzOrKhz,
  }),

  // Dirt
  distortion: number({
    label: 'Distortion',
    min: 0,
    max: 1,
    defaultValue: 0,
    curve: 1.5,
    format: positionPercent('distortion'),
  }),
  amMod: number({
    label: 'AM',
    min: 0,
    max: 1,
    defaultValue: 0,
    format: positionPercent('amMod'),
  }),
  amWaveform: choice('AM Waveform', OSCILLATOR_WAVEFORMS, 'square'),
  // Only heard with the `pulse` waveform.
  amDutyCycle: number({
    label: 'AM Pulse Width',
    min: MIN_DUTY_CYCLE,
    max: MAX_DUTY_CYCLE,
    defaultValue: DEFAULT_DUTY_CYCLE,
    step: 0.01,
    format: percent,
  }),
  amModOctaveOffset: number({
    label: 'AM Octave',
    min: -4,
    max: 3,
    defaultValue: 1,
    step: 1,
  }),

  // Sends / space
  reverbSend: number({
    label: 'Reverb Send',
    min: 0,
    max: 1,
    defaultValue: 0,
    format: positionPercent('reverbSend'),
  }),
  reverbSize: number({
    label: 'Reverb Size',
    min: 0,
    max: 1,
    defaultValue: 0.5,
    format: positionPercent('reverbSize'),
  }),
  delaySend: number({
    label: 'Delay Send',
    min: 0,
    max: 1,
    defaultValue: 0,
    curve: 2,
    format: positionPercent('delaySend'),
  }),
  delayTime: number({
    label: 'Delay Time',
    min: 0.001,
    max: 2,
    defaultValue: 0.1,
    curve: 2,
    format: (v) => `${v.toFixed(3)}s`,
  }),
  delayFeedback: number({
    label: 'Delay Feedback',
    min: 0,
    max: 1,
    defaultValue: 0.2,
    curve: 1,
    format: positionPercent('delayFeedback'),
  }),

  // LFOs: rate in Hz, pitch depth in cents. A synced LFO takes its rate from the played note.
  gainLFOSync: toggle('Amp LFO Sync'),
  pitchLFOSync: toggle('Pitch LFO Sync'),
  gainLFORate: number({
    label: 'Amp LFO Rate',
    min: 0.1,
    max: 100.1,
    defaultValue: 3.1,
    curve: 5,
    format: hzOrKhz,
  }),
  gainLFODepth: number({
    label: 'Amp LFO Depth',
    min: 0,
    max: 1,
    defaultValue: 0,
    curve: 1.5,
    format: positionPercent('gainLFODepth'),
  }),
  pitchLFORate: number({
    label: 'Pitch LFO Rate',
    min: 0.1,
    max: 100.1,
    defaultValue: 1.6,
    curve: 5,
    format: hzOrKhz,
  }),
  pitchLFODepth: number({
    label: 'Pitch LFO Depth',
    min: 0,
    max: 200,
    defaultValue: 0,
    curve: 2,
    format: (v) => `${v.toFixed(0)} cents`,
  }),

  // Trim / loop. Fractions of the loaded sample's duration, so the range never depends
  // on the sample. Loading a sample resets them.
  trimStart: number({
    label: 'Start',
    min: 0,
    max: 1,
    defaultValue: 0,
    step: 0.001,
    format: secondsOrMilliseconds,
  }),
  trimEnd: number({
    label: 'End',
    min: 0,
    max: 1,
    defaultValue: 1,
    step: 0.001,
    format: secondsOrMilliseconds,
  }),
  loopStart: number({
    label: 'Loop Start',
    min: 0,
    max: 1,
    defaultValue: 0,
    step: 0.00001,
    curve: 1,
    format: secondsOrMilliseconds,
  }),
  loopEnd: number({
    label: 'Loop End',
    min: 0,
    max: 1,
    defaultValue: 1,
    step: 0.00001,
    curve: 1,
    format: secondsOrMilliseconds,
  }),
  loopLengthGlide: number({
    label: 'Loop Length Glide',
    min: 0,
    max: 1,
    defaultValue: 0.125,
    step: 0.001,
    curve: 2,
    format: (v) => secondsOrMilliseconds(v, 1),
  }),
  loopPositionGlide: number({
    label: 'Loop Position Glide',
    min: 0,
    max: 1,
    defaultValue: 0,
    step: 0.001,
    curve: 2,
    format: (v) => secondsOrMilliseconds(v, 1),
  }),
  loopDurationDrift: number({
    label: 'Loop Drift',
    min: 0,
    max: 1,
    defaultValue: 0.1,
    step: 0.0001,
    curve: 2,
    format: positionPercent('loopDurationDrift'),
  }),
  loopUntilRelease: toggle('Loop Until Release'),
  loopPingPong: toggle('Ping-Pong Loop'),
  startFromLoop: toggle('Start From Loop'),
  panDrift: toggle('Pan Drift', true),
  playbackDirection: choice('Playback Direction', ['forward', 'reverse'], 'forward'),
  timestretchMode: choice('Timestretch', ['off', 'period'], 'off'),
  pitchKeytrack: number({
    label: 'Pitch KeyTrack',
    min: -1,
    max: 1,
    defaultValue: 1,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  }),
  keytrackLoop: number({
    label: 'KeyTrack',
    min: 0,
    max: 1,
    defaultValue: 0,
    step: 0.01,
    curve: 1,
    format: positionPercent('keytrackLoop'),
  }),
  speed: number({
    label: 'Speed',
    min: 0,
    max: 2,
    defaultValue: 1,
    step: 0.01,
    format: (v) => `${v.toFixed(2)}x`,
  }),
  transpose: number({
    label: 'Transpose',
    min: -24,
    max: 24,
    defaultValue: 0,
    step: 1,
  }),
  fineTune: number({
    label: 'Fine Tune',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    format: (v) => `${v.toFixed(0)} cents`,
  }),
  grainMix: number({
    label: 'Grain Mix',
    min: 0,
    max: 1,
    defaultValue: 0,
    format: (v) => `${Math.round(v * 100)}%`,
  }),
  grainSize: number({
    label: 'Grain Size',
    min: 0.01,
    max: 0.5,
    defaultValue: 0.1,
    curve: 2,
    format: (v) => `${Math.round(v * 1000)}ms`,
  }),
  grainStartRandom: number({
    label: 'Grain Start Random',
    min: 0,
    max: 1,
    defaultValue: 0.1,
    curve: 2,
    format: (v) => `${Math.round(v * 100)}%`,
  }),
  grainDensity: number({
    label: 'Grain Density',
    min: 1,
    max: 100,
    defaultValue: 20,
    curve: 2,
    format: (v) => `${v.toFixed(v < 10 ? 1 : 0)}/s`,
  }),
  grainShape: number({
    label: 'Grain Shape',
    min: 0.01,
    max: 1,
    defaultValue: 0.5,
    format: (v) => `${Math.round(v * 100)}%`,
  }),
  grainLoop: toggle('Grain Loop'),
  grainPitch: number({
    label: 'Grain Pitch',
    min: -24,
    max: 24,
    defaultValue: 0,
    step: 1,
    allowedValues: [-24, -19, -12, -7, 0, 7, 12, 19, 24],
    format: semitones,
  }),
  grainDetune: number({
    label: 'Grain Detune',
    min: 0,
    max: 50,
    defaultValue: 12,
    format: (v) => `±${v.toFixed(0)} cents`,
  }),
  grainSpread: number({
    label: 'Grain Spread',
    min: 0,
    max: 1,
    defaultValue: 0.7,
    format: percent,
  }),
};

export type SamplerParamKey = keyof typeof samplerParams;
export type SamplerParamValues = ParamValues<typeof samplerParams>;
export type SamplerParams = Partial<SamplerParamValues>;
