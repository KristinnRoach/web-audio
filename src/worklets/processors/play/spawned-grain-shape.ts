// Spawned grain shape shared by the worklet engine and main-thread code, so a
// frontend can draw grains on a waveform without copying engine numbers.
// Plain data (no AudioWorkletProcessor reference), like sample-player-paramdescriptors.

/** Fraction of a spawned grain's length spent fading in, and again fading out (Hann taper). */
export const SPAWNED_GRAIN_FADE_FRACTION = 0.25;

/**
 * Max start offset from the playhead, in seconds, at grain offset depth 1. Offsets are
 * uniformly random within ± depth * this, capped at half the region the playhead is in
 * (the loop window while looping, otherwise the trim range).
 */
export const SPAWNED_GRAIN_MAX_OFFSET_SECONDS = 0.5;
