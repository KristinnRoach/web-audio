// Core utility functions that don't depend on other modules

/** The MIDI note that plays a source at its own pitch unless a root note is given. */
export const DEFAULT_ROOT_MIDI_NOTE = 60;

/** Frequency ratio of an interval in semitones (fractional for fine tuning). */
export function semitonesToMultiplier(semitones: number): number {
  return 2 ** (semitones / 12);
}

/** Frequency ratio of an interval in cents. */
export function centsToMultiplier(cents: number): number {
  return 2 ** (cents / 1200);
}

/** A MIDI note shifted by a (fractional) number of semitones. */
export function transposeMidiNote(midiNote: number, semitones: number): number {
  return midiNote + semitones;
}

/** Rate multiplier that plays a source recorded at `rootMidiNote` at `midiNote`. */
export function midiNoteToRateMultiplier(midiNote: number, rootMidiNote: number): number {
  return semitonesToMultiplier(midiNote - rootMidiNote);
}

/** The MIDI note a rate multiplier plays a source recorded at `rootMidiNote` at. */
export function rateMultiplierToMidiNote(multiplier: number, rootMidiNote: number): number {
  return rootMidiNote + 12 * Math.log2(multiplier);
}

/**
 * Converts a MIDI note number to frequency in Hz
 */
export function midiNoteToFrequency(midiNote: number, a4Frequency = 440): number {
  return a4Frequency * semitonesToMultiplier(midiNote - 69);
}

/**
 * Converts a frequency in Hz to a MIDI note number
 */
export function frequencyToMidiNote(
  frequency: number,
  quantize: 'semitones' | 'scale' | 'none' = 'semitones',
  referenceFreq = 440,
  scale?: number[], // [0, 2, 4, 5, 7, 9, 11] for major scale
): number {
  const midiNote = 12 * Math.log2(frequency / referenceFreq) + 69;

  if (quantize === 'scale' && scale) {
    const octave = Math.floor(midiNote / 12);
    const semitone = ((midiNote % 12) + 12) % 12; // Handle negative

    // Find closest scale degree
    const closest = scale.reduce((prev, curr) =>
      Math.abs(curr - semitone) < Math.abs(prev - semitone) ? curr : prev,
    );

    return octave * 12 + closest;
  }

  return quantize === 'semitones' ? Math.round(midiNote) : midiNote;
}

/**
 * Generates frequencies for all notes in the specified range
 */
export function generateNoteFrequencies(
  startOctave = 0,
  endOctave = 9,
  a4Frequency = 440,
  precision = 4,
): number[] {
  const frequencies: number[] = [];
  // Index i is MIDI note i + 12 (index 0 is C0).
  for (let i = startOctave * 12; i <= endOctave * 12 + (endOctave === 8 ? 0 : 11); i++) {
    const frequency = midiNoteToFrequency(i + 12, a4Frequency);
    frequencies.push(Number(frequency.toFixed(precision)));
  }

  return frequencies;
}

/**
 * Convert frequency ratio to playback rate
 * @param targetFreq - Target frequency in Hz
 * @param sourceFreq - Source/reference frequency in Hz (default: 440Hz = A4)
 * @returns Playback rate multiplier
 */
export function frequencyToPlaybackRate(targetFreq: number, sourceFreq: number): number {
  if (sourceFreq <= 0 || targetFreq <= 0) return 1;
  return targetFreq / sourceFreq;
}

/**
 * Convert playback rate back to frequency
 * @param playbackRate - Playback rate multiplier
 * @param sourceFreq - Source/reference frequency in Hz (default: 440Hz = A4)
 * @returns Target frequency in Hz
 */
export function playbackRateToFrequency(playbackRate: number, sourceFreq: number = 440): number {
  return playbackRate * sourceFreq;
}

/**
 * Validates if a number is a valid MIDI value (0-127)
 */
export function isMidiValue(value?: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 127;
}

/**
 * Scales a filter cutoff to follow playback rate.
 * `amount` is octaves of cutoff per octave of pitch: 0 = no tracking, 1 = full tracking.
 */
export function getKeytrackedFilterHz(
  baseHz: number,
  playbackRate: number,
  amount: number,
): number {
  return baseHz * playbackRate ** amount;
}

/**
 * Normalizes a MIDI value (0-127) to a range of 0-1
 */
export function normalizeMidi(midiValue: number): number {
  return midiValue / 127;
}

/**
 * Converts a normalized value (0-1) to a MIDI value (0-127)
 */
export function denormalizeMidi(normalizedValue: number): number {
  return Math.round(normalizedValue * 127);
}
