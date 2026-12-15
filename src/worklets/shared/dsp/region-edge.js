// Moving through a region [start, end) and wrapping or turning at its edges.
// Shared by everything that travels through a region: the playhead and looping grains.

/**
 * How far `position` has passed the edge it travels toward, or null while inside
 * [start, end). Reverse travel leaves only once it is strictly before `start`.
 * @param {number} position Position in source samples.
 * @param {1 | -1} direction 1 forward, -1 reverse.
 * @param {number} start Inclusive region start.
 * @param {number} end Exclusive region end.
 * @returns {number | null}
 */
export function edgeOvershoot(position, direction, start, end) {
  const overshoot = direction > 0 ? position - end : start - position;
  return (direction > 0 ? overshoot >= 0 : overshoot > 0) ? overshoot : null;
}

/**
 * Phase in a region of `length` after leaving an edge by `overshoot` and then wrapping
 * (`turns` false) or turning (`turns` true). The overshoot is carried so the loop period
 * stays exact. An overshoot of a whole region or more lands on the edge instead.
 * @param {number} overshoot Distance past the edge, from `edgeOvershoot`.
 * @param {1 | -1} direction Travel direction before the edge.
 * @param {boolean} turns Whether travel reverses at the edge.
 * @param {number} length Length of the region it lands in.
 * @returns {number}
 */
export function phaseAfterEdge(overshoot, direction, turns, length) {
  const into = overshoot < length ? overshoot : 0;
  // Forward leaving through the end: a wrap lands near the start, a turn near the end.
  return direction > 0 !== turns ? into : length - into;
}
