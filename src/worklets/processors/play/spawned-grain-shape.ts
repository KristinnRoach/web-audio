// Spawned grain shape shared by the worklet engine and main-thread code, so a
// frontend can draw grains on a waveform without copying engine numbers.
// Plain data (no AudioWorkletProcessor reference), like sample-player-paramdescriptors.

/**
 * Max range, in seconds, of the random shift of a spawned grain's start from the playhead,
 * at grain start random 1. Shifts are uniform within ± startRandom * this, capped at half
 * the region the playhead is in (the loop window while looping, otherwise the trim range).
 */
export const SPAWNED_GRAIN_MAX_START_RANDOM_RANGE_SECONDS = 0.5;
