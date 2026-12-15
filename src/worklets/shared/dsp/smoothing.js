// Parameter smoothing: ease a control value toward a target so changes don't click.
// Function names start with the method, so other methods can sit alongside.

// One-pole smoothing coefficient. After one time constant in seconds, the value has
// covered about 63% of the distance to a fixed target. Nonpositive time constants jump straight to the target.
export function onePoleSmoothingCoefficient(timeConstant, sampleRate) {
  return timeConstant > 0 ? -Math.expm1(-1 / sampleRate / timeConstant) : 1;
}

// Advance one frame. Optionally snap to the target within the given distance.
export function onePoleSmooth(current, target, coefficient, snapDistance) {
  const next = current + (target - current) * coefficient;
  if (snapDistance === undefined) return next;
  return Math.abs(target - next) > snapDistance ? next : target;
}
