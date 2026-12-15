import { DEFAULT_ROOT_MIDI_NOTE } from '@/utils/music-theory/utils/core-utils.ts';

/**
 * Keytrack offset in semitones: the MIDI note's distance from the root, scaled by depth.
 * Depth 1 tracks fully, 0 not at all, -1 inverts. Fractional MIDI notes follow glide.
 * Targets map the offset into their own domain: linear targets add it (in their units
 * per semitone), exponential targets multiply by `semitonesToMultiplier(offset)`.
 */
export function keytrackSemitones(midiNote, depth, rootMidiNote = DEFAULT_ROOT_MIDI_NOTE) {
  return depth * (midiNote - rootMidiNote);
}
