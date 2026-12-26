// Band-limited analytic oscillator using PolyBLEP for sawtooth, square, and pulse waves.
// Zero per-frame allocations, no AudioWorklet globals, port-ready plain numeric state.

const TWO_PI = 2 * Math.PI;
const MIN_DUTY_CYCLE = 0.01;
const MAX_DUTY_CYCLE = 0.99;

/** @typedef {'sine' | 'triangle' | 'sawtooth' | 'square' | 'pulse'} OscillatorWaveform */

const WAVEFORM_SINE = 0;
const WAVEFORM_TRIANGLE = 1;
const WAVEFORM_SAWTOOTH = 2;
const WAVEFORM_SQUARE = 3;
const WAVEFORM_PULSE = 4;

const WAVEFORM_CODES = {
  sine: WAVEFORM_SINE,
  triangle: WAVEFORM_TRIANGLE,
  sawtooth: WAVEFORM_SAWTOOTH,
  square: WAVEFORM_SQUARE,
  pulse: WAVEFORM_PULSE,
};

/**
 * @param {unknown} waveform
 * @returns {waveform is OscillatorWaveform}
 */
export function isSupportedOscillatorWaveform(waveform) {
  return typeof waveform === 'string' && Object.hasOwn(WAVEFORM_CODES, waveform);
}

// Polynomial band-limited step residual for a unit discontinuity of size 2 at phase 0.
function polyBlep(phase, dt) {
  if (dt <= 0) return 0;
  if (phase < dt) {
    const x = phase / dt;
    return x + x - x * x - 1;
  }
  if (phase > 1 - dt) {
    const x = (phase - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

export class Oscillator {
  #invSampleRate;
  #phase = 0;
  #waveformCode = WAVEFORM_SINE;
  #dutyCycle = 0.5;

  constructor(sampleRate, options = {}) {
    this.#invSampleRate = 1 / sampleRate;
    if (options.waveform !== undefined) {
      this.setWaveform(options.waveform, options.dutyCycle);
    } else if (options.dutyCycle !== undefined) {
      this.setDutyCycle(options.dutyCycle);
    }
  }

  get phase() {
    return this.#phase;
  }

  setWaveform(waveform, dutyCycle) {
    const code = WAVEFORM_CODES[waveform];
    if (code !== undefined) this.#waveformCode = code;
    if (dutyCycle !== undefined) this.setDutyCycle(dutyCycle);
  }

  setDutyCycle(dutyCycle) {
    if (!Number.isFinite(dutyCycle)) return;
    this.#dutyCycle = Math.max(MIN_DUTY_CYCLE, Math.min(MAX_DUTY_CYCLE, dutyCycle));
  }

  reset(phase = 0) {
    if (!Number.isFinite(phase)) {
      this.#phase = 0;
      return;
    }
    const wrapped = phase % 1;
    this.#phase = wrapped < 0 ? wrapped + 1 : wrapped;
  }

  /** Evaluates the current phase in [-1, 1] and advances phase by one frame at `frequencyHz`. */
  nextSample(frequencyHz) {
    const dt =
      Number.isFinite(frequencyHz) && frequencyHz > 0
        ? Math.min(frequencyHz * this.#invSampleRate, 0.499)
        : 0;
    const t = this.#phase;
    let out;

    switch (this.#waveformCode) {
      case WAVEFORM_SINE:
        out = Math.sin(TWO_PI * t);
        break;

      case WAVEFORM_TRIANGLE:
        if (t < 0.25) out = 4 * t;
        else if (t < 0.75) out = 2 - 4 * t;
        else out = 4 * t - 4;
        break;

      case WAVEFORM_SAWTOOTH:
        out = 2 * t - 1 - polyBlep(t, dt);
        break;

      case WAVEFORM_SQUARE: {
        const half = t >= 0.5 ? t - 0.5 : t + 0.5;
        out = (t < 0.5 ? 1 : -1) + polyBlep(t, dt) - polyBlep(half, dt);
        break;
      }

      case WAVEFORM_PULSE: {
        const d = this.#dutyCycle;
        const shifted = t >= d ? t - d : t - d + 1;
        out = (t < d ? 1 : -1) + polyBlep(t, dt) - polyBlep(shifted, dt);
        break;
      }

      default:
        out = 0;
        break;
    }

    let nextPhase = t + dt;
    if (nextPhase >= 1) nextPhase -= 1;
    this.#phase = nextPhase;

    // PolyBLEP can slightly overshoot [-1, 1] at very high frequencies; keep bounded for modulation.
    return out > 1 ? 1 : out < -1 ? -1 : out;
  }
}
