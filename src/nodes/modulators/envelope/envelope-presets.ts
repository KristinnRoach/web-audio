import type { EnvelopeShape } from './envelope-shape';

function durationOf(duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError('Envelope duration must be greater than zero');
  }
  return duration;
}

/** Bend of the presets' segments: a fast start that eases in, like an analog envelope. */
const PRESET_TENSION = 4;

export const envelopePresets = {
  amplitude(durationSeconds = 1): EnvelopeShape {
    const duration = durationOf(durationSeconds);
    return {
      mode: { type: 'sustain' },
      sustainPoint: 3,
      points: [
        { time: 0, value: 0, tension: PRESET_TENSION },
        {
          time: Math.min(0.005, 0.1 * duration),
          value: 1,
          tension: PRESET_TENSION,
        },
        { time: 0.25 * duration, value: 0.75, tension: PRESET_TENSION },
        { time: 0.9 * duration, value: 0.5, tension: PRESET_TENSION },
        { time: duration, value: 0, tension: PRESET_TENSION },
      ],
      releasePoint: 3,
    };
  },

  filter(durationSeconds = 1): EnvelopeShape {
    const duration = durationOf(durationSeconds);
    return {
      mode: { type: 'once' },
      sustainPoint: 2,
      points: [
        { time: 0, value: 0, tension: PRESET_TENSION },
        { time: 0.02 * duration, value: 1, tension: PRESET_TENSION },
        { time: 0.3 * duration, value: 0.2, tension: PRESET_TENSION },
        { time: duration, value: 0, tension: PRESET_TENSION },
      ],
      releasePoint: 2,
    };
  },
};
