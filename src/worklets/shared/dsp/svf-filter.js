// 2-pole linear TPT state-variable filter (Simper/Cytomic topology).
// Unconditionally stable under audio-rate cutoff modulation; zero per-frame allocations.

const MIN_CUTOFF_HZ = 20;
const MIN_Q = 0.1;

function maxCutoffForSampleRate(sampleRate) {
  return Math.max(MIN_CUTOFF_HZ, Math.min(sampleRate * 0.49, sampleRate / 2 - 1000));
}

export class SvfFilter {
  #sampleRate;
  #maxCutoffHz;
  #cutoffHz = 0;
  #q = 0;
  #k = 0;
  #a1 = 0;
  #a2 = 0;
  #a3 = 0;
  #ic1eq;
  #ic2eq;

  /**
   * @param {number} sampleRate
   * @param {number} [channelCount=2]
   * @param {{ cutoffHz?: number; q?: number }} [options]
   */
  constructor(sampleRate, channelCount = 2, options = {}) {
    this.#sampleRate = sampleRate;
    this.#maxCutoffHz = maxCutoffForSampleRate(sampleRate);
    this.#ic1eq = new Float64Array(channelCount);
    this.#ic2eq = new Float64Array(channelCount);
    this.setCutoff(options.cutoffHz ?? this.#maxCutoffHz, options.q ?? Math.SQRT1_2);
  }

  get cutoffHz() {
    return this.#cutoffHz;
  }

  get q() {
    return this.#q;
  }

  /**
   * Updates filter cutoff (Hz) and Q. Recomputes trigonometric coefficients only when
   * the clamped values change.
   */
  setCutoff(hz, q = this.#q) {
    const safeHz = Number.isFinite(hz)
      ? Math.max(MIN_CUTOFF_HZ, Math.min(this.#maxCutoffHz, hz))
      : this.#maxCutoffHz;
    const safeQ = Number.isFinite(q) ? Math.max(MIN_Q, q) : Math.SQRT1_2;
    if (safeHz === this.#cutoffHz && safeQ === this.#q) return;

    this.#cutoffHz = safeHz;
    this.#q = safeQ;
    const g = Math.tan((Math.PI * safeHz) / this.#sampleRate);
    const k = 1 / safeQ;
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    this.#k = k;
    this.#a1 = a1;
    this.#a2 = a2;
    this.#a3 = a3;
  }

  /** Processes one sample through the 2-pole lowpass output for `channel`. */
  processLowpass(v0, channel = 0) {
    const ic1 = this.#ic1eq[channel];
    const ic2 = this.#ic2eq[channel];
    const v3 = v0 - ic2;
    const v1 = this.#a1 * ic1 + this.#a2 * v3;
    const v2 = ic2 + this.#a2 * ic1 + this.#a3 * v3;
    this.#ic1eq[channel] = 2 * v1 - ic1;
    this.#ic2eq[channel] = 2 * v2 - ic2;
    return v2;
  }

  /** Processes one sample through the 2-pole highpass output for `channel`. */
  processHighpass(v0, channel = 0) {
    const ic1 = this.#ic1eq[channel];
    const ic2 = this.#ic2eq[channel];
    const v3 = v0 - ic2;
    const v1 = this.#a1 * ic1 + this.#a2 * v3;
    const v2 = ic2 + this.#a2 * ic1 + this.#a3 * v3;
    this.#ic1eq[channel] = 2 * v1 - ic1;
    this.#ic2eq[channel] = 2 * v2 - ic2;
    return v0 - this.#k * v1 - v2;
  }

  /** Clears internal integrator state across all channels. */
  reset() {
    this.#ic1eq.fill(0);
    this.#ic2eq.fill(0);
  }
}
