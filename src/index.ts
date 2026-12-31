// =*=*= Factories =*=*= \\
export { createSamplePlayer } from './nodes/instruments/Sample/createSamplePlayer';
export { createAudioRecorder } from './nodes/recorder';

// =*=*= Classes =*=*= \\
export { SamplePlayer } from './nodes/instruments/Sample/SamplePlayer';

// =*=*=  Types =*=*= \\
export type {
  AudioRecorderState,
  Recorder,
  RecorderArmOptions,
  RecorderDisplayOptions,
  RecorderEvents,
  RecorderInput,
  RecorderMonitorOptions,
  RecorderNoiseMeasurement,
  RecorderNoiseOptions,
  RecorderStartOptions,
} from './nodes/recorder';
export type { AudioInput, GainStages } from './nodes';
export type {
  SamplePlayerOptions,
  SampleVoiceChainNode,
  InterpolationMode,
  LegatoSettings,
  TimestretchMode,
} from './nodes/instruments/Sample/SamplePlayer';
export type { EnvelopeShape, EnvelopeMode, EnvelopePoint } from './nodes/modulators/envelope';
export { sampleEnvelopeShape } from './nodes/modulators/envelope';
export type { EnvelopeConfig } from './nodes/instruments/Sample/envelope-config';
export type { SampleEnvelopeId } from './nodes/instruments/Sample/sample-envelope-policy';

// =*=*= Utilities =*=*= \\
export { getGlobalAudioContext, createGlobalAudioContext, setGlobalAudioContext } from './context';
export {
  canSetOutputDevice,
  getAudioInputDevices,
  getAudioOutputDevices,
  setAudioOutputDevice,
  getCurrentOutputDeviceId,
} from './context';

// =*=*= Parameter descriptors =*=*= \\
export { samplerParams, samplerParamPosition } from './nodes/instruments/Sample/sampler-params';
export type {
  SamplerParamKey,
  SamplerParamDescriptor,
  SamplerParamValues,
  SamplerParams,
} from './nodes/instruments/Sample/sampler-params';
export type {
  BooleanParamDescriptor,
  ChoiceParamDescriptor,
  NumberParamDescriptor,
} from './nodes/params/param-state';

// =*=*= Keyboard mapping =*=*= \\
export { keymaps, DEFAULT_KEYMAP_KEY } from './io/mapping/keymap';
export type { KeymapKey } from './io/mapping/keymap';
export type { KeyMap } from './io/types';

// =*=*= Constants =*=*= \\
export { OSCILLATOR_WAVEFORMS } from './worklets/shared/dsp/oscillator.js';
export type { OscillatorWaveform } from './worklets/shared/dsp/oscillator.js';
