import {
  DEFAULT_ROOT_MIDI_NOTE,
  semitonesToMultiplier,
} from '@/utils/music-theory/utils/core-utils.ts';

function scaleExponential(value, semitoneOffset, depth) {
  return value * semitonesToMultiplier(semitoneOffset * depth);
}

function offsetLinear(value, semitoneOffset, depth) {
  return value + semitoneOffset * depth;
}

/**
 * Keytracks a value relative to a root MIDI note. Fractional MIDI notes support glide and detune.
 * Exponential depth: 1 doubles the value per 12 semitones; -1 halves it.
 * Linear depth: target units added per semitone. Depth 0 leaves the value unchanged.
 * Clamping and rounding belong to the target, not this helper.
 * @param {number} value
 * @param {number} midiNote
 * @param {{ rootMidiNote?: number, depth?: number, mapping?: 'exponential' | 'linear' }} [options]
 */
export function getKeytrackedValue(
  value,
  midiNote,
  { rootMidiNote = DEFAULT_ROOT_MIDI_NOTE, depth = 1, mapping = 'exponential' } = {},
) {
  const semitoneOffset = midiNote - rootMidiNote;
  switch (mapping) {
    case 'exponential':
      return scaleExponential(value, semitoneOffset, depth);
    case 'linear':
      return offsetLinear(value, semitoneOffset, depth);
    default:
      throw new RangeError(`Unknown keytracking mapping: ${String(mapping)}`);
  }
}
