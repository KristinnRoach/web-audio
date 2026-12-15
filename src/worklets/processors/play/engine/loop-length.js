// Loop length quantization and drift in source samples.

// `periods` is ascending, or undefined when no loop quantize periods are set.
export function isInQuantizationRange(length, periods) {
  return !!periods?.length && length >= 1 && length <= periods.at(-1);
}

// Select the nearest period target; glide is applied separately.
export function quantizeLoopLength(length, periods) {
  if (!isInQuantizationRange(length, periods)) return length;
  let best = periods[0];
  let distance = Math.abs(best - length);
  for (let i = 1; i < periods.length; i++) {
    const candidateDistance = Math.abs(periods[i] - length);
    if (candidateDistance < distance) {
      best = periods[i];
      distance = candidateDistance;
    }
  }
  return best;
}

// Loop iterations between drift rolls. Audio-rate loops re-roll less often.
export function driftRollInterval(duration, pitchCutoff) {
  return Math.max(1, Math.floor(pitchCutoff / duration));
}

// Moves the loop end so the loop is `driftOctaves` longer or shorter (exponential: +1 doubles it).
export function driftLoopEnd(loopStart, loopEnd, duration, driftOctaves, playbackEnd) {
  const drift = Math.round(duration * (2 ** driftOctaves - 1));
  // Ceiling is the keytracked end when it already reaches past the audio,
  // otherwise drift would pull the silence-padded tail back in.
  const maxEnd = Math.max(playbackEnd, loopEnd);
  return Math.max(loopStart + 1, Math.min(maxEnd, loopEnd + drift));
}
