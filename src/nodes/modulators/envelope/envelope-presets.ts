import type { EnvelopeShape } from './envelope-shape';

function durationOf(duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError('Envelope duration must be greater than zero');
  }
  return duration;
}

/** Bend of the amp preset's segments: a fast start that eases in, like an analog envelope. */
const AMP_TENSION = 4;

export const envelopePresets = {
  amplitude(durationSeconds = 1): EnvelopeShape {
    const duration = durationOf(durationSeconds);
    return {
      mode: { type: 'sustain' },
      sustainPoint: 3,
      points: [
        { time: 0, value: 0, tension: AMP_TENSION },
        {
          time: Math.min(0.005, 0.1 * duration),
          value: 1,
          tension: AMP_TENSION,
        },
        { time: 0.25 * duration, value: 0.75, tension: AMP_TENSION },
        { time: 0.9 * duration, value: 0.5, tension: AMP_TENSION },
        { time: duration, value: 0, tension: AMP_TENSION },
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
        { time: 0, value: 0 },
        { time: 0.02 * duration, value: 1 },
        { time: 0.3 * duration, value: 0.2 },
        { time: duration, value: 0 },
      ],
      releasePoint: 2,
    };
  },
};
