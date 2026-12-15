/**
 * Random offset in [-depth, depth): `random` returns values in [0, 1).
 * The caller decides when to roll it (note, loop edge, grain) and holds the result.
 * Targets map the offset into their own domain, as with `keytrackSemitones`.
 */
export function randomOffset(random, depth) {
  return depth * (2 * random() - 1);
}
