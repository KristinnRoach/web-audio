import type { EnvelopeShape } from '../../../../nodes/modulators/envelope';

export const adsr = (mode: EnvelopeShape['mode']['type']): EnvelopeShape => ({
  points: [
    { time: 0, value: 0 },
    { time: 0.01, value: 1, curve: 'exponential' },
    { time: 0.02, value: 0.5 },
    { time: 0.03, value: 0 },
  ],
  mode: { type: mode },
  sustainPoint: 2,
  releasePoint: 2,
});
