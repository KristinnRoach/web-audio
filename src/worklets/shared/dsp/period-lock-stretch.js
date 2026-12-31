// Where no pitch is clear, jumps fall back to short splices of this length.
const UNCLEAR_PITCH_PERIOD_MS = 10;

/**
 * Jumps by whole pitch periods to keep the read position near the playhead
 * while preserving the pitch set by the read rate.
 * Periods come from detectPitchPeriods. The caller supplies both positions in source samples.
 */
export class PeriodLockStretcher {
  #enabled = false;
  #periods = null;
  #hopSamples = 1;
  #unclearPitchPeriod;
  #fadeOutPosition = null;
  #fadeIndex = 0;
  #fadeLength = 0;
  #fadeDirection = 1;

  /** @param {number} contextSampleRate Audio-context sample rate in Hz. */
  constructor(contextSampleRate) {
    this.#unclearPitchPeriod = Math.round(contextSampleRate * (UNCLEAR_PITCH_PERIOD_MS / 1000));
  }

  /**
   * @param {Float32Array | null} periods Pitch period in samples per hop, 0 where unclear.
   * @param {number} hopSamples Source samples between readings.
   */
  setPeriods(periods, hopSamples) {
    this.#periods = periods;
    this.#hopSamples = hopSamples;
  }

  get fadeOutPosition() {
    return this.#fadeOutPosition;
  }

  /** Smooth equal-gain fade: heads a whole period apart are strongly correlated. */
  get crossfadeMix() {
    const t = this.#fadeIndex / (this.#fadeLength - 1);
    return t * t * (3 - 2 * t);
  }

  get enabled() {
    return this.#enabled;
  }

  setEnabled(enabled) {
    this.#enabled = enabled;
    this.reset();
  }

  /** Drops the fade head, after the read position has moved. */
  reset() {
    this.#fadeOutPosition = null;
  }

  get canStretch() {
    return this.#enabled && Boolean(this.#periods?.length);
  }

  /**
   * Decides before the current output frame is rendered whether to jump after it.
   * @param {number} readPosition Current read position in the source.
   * @param {number} playheadPosition Position to follow in the source.
   * @param {number} playheadRate Source samples the playhead moves per output frame.
   * @returns {number | null} Position to pass to `advance`, or null for no jump.
   */
  prepareJump(
    active,
    readPosition,
    playheadPosition,
    direction,
    readRate,
    playheadRate,
    startSamples,
    endSamples,
  ) {
    if (this.#fadeOutPosition !== null) {
      if (
        !active ||
        readRate === 0 ||
        direction !== this.#fadeDirection ||
        this.#fadeOutPosition < startSamples ||
        this.#fadeOutPosition >= endSamples ||
        readPosition < startSamples ||
        readPosition >= endSamples
      ) {
        this.#fadeOutPosition = null;
      } else {
        // Finish this overlap before starting another jump.
        return null;
      }
    }
    if (!active) return null;

    const period = this.#periodAt(playheadPosition);
    const drift = readPosition - playheadPosition;
    if (Math.abs(drift) <= period) return null;

    // Subtract whole periods from the next read position to preserve phase.
    const jumpTarget = readPosition + direction * readRate - Math.round(drift / period) * period;
    if (jumpTarget < startSamples || jumpTarget >= endSamples) return null;

    if (readRate !== 0 && readPosition >= startSamples && readPosition < endSamples) {
      const available =
        direction > 0
          ? endSamples - Math.max(readPosition, jumpTarget)
          : Math.min(readPosition, jumpTarget) - startSamples;
      // Jumps recur every period / |readRate - playheadRate| output frames; at most half of that may fade.
      const jumpInterval = period / Math.abs(readRate - playheadRate);
      this.#fadeLength = Math.min(
        Math.floor(Math.min(period, jumpInterval) / 2),
        Math.floor(available / readRate),
      );
      if (this.#fadeLength >= 2) {
        this.#fadeOutPosition = readPosition;
        this.#fadeIndex = 0;
        this.#fadeDirection = direction;
      }
    }

    return jumpTarget;
  }

  advance(readPosition, direction, readRate, jumpTarget) {
    const delta = direction * readRate;
    if (this.#fadeOutPosition !== null) {
      this.#fadeOutPosition += delta;
      if (++this.#fadeIndex >= this.#fadeLength) this.#fadeOutPosition = null;
    }
    return jumpTarget ?? readPosition + delta;
  }

  #periodAt(position) {
    const lastHop = this.#periods.length - 1;
    const hop = Math.max(0, Math.min(lastHop, Math.round(position / this.#hopSamples)));
    return this.#periods[hop] || this.#unclearPitchPeriod;
  }
}
