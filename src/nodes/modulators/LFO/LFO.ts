import {
  CustomLibWaveform,
  createWave,
  WaveformOptions,
  isCustomLibWaveform,
} from '@/utils/audiodata/generate/generateWaveform';
import { maxSafeHz } from '@/nodes/params/audioparam-utils';
import {
  midiNoteToFrequency,
  rateMultiplierToMidiNote,
} from '@/utils/music-theory/utils/core-utils';

const NOISE_WAVEFORMS: ReadonlySet<string> = new Set([
  'white-noise',
  'pink-noise',
  'brown-noise',
  'colored-noise',
]);
/** Matches the noise generators' default harmonic count. */
const DEFAULT_NOISE_HARMONICS = 64;

export class LFO {
  #context: BaseAudioContext;
  #oscillator: OscillatorNode;
  #gain: GainNode;
  #targets: Set<AudioParam> = new Set();

  #storedValues: { rate: number; depth?: number } | null = null;

  // Mirrors what was last applied to the oscillator, so a replacement
  // oscillator can be built with the same settings.
  #waveform: OscillatorType | PeriodicWave = 'sine';
  #frequency = 1;
  // Keep the oscillator's base fixed across retunes so an interrupted glide
  // continues from the current detune, even when scheduled in advance.
  #baseHz = 1;
  /**
   * Noise waves pack `harmonics` partials into one period, so the oscillator
   * runs at frequency / harmonics: the requested rate sets the fastest jitter
   * and the pattern only repeats every harmonics / rate seconds.
   */
  #rateDivisor = 1;

  constructor(context: BaseAudioContext) {
    this.#context = context;
    this.#gain = context.createGain();
    this.#gain.gain.value = 0; // No mod

    this.#oscillator = this.#createOscillator();
  }

  #createOscillator(startTime = this.now) {
    const osc = this.#context.createOscillator();

    if (this.#waveform instanceof PeriodicWave) {
      osc.setPeriodicWave(this.#waveform);
    } else {
      osc.type = this.#waveform;
    }

    this.#baseHz = this.#frequency / this.#rateDivisor;
    osc.frequency.value = this.#baseHz;
    osc.connect(this.#gain);
    osc.start(startTime);

    return osc;
  }

  /**
   * Key sync: replace the oscillator so its phase is 0 at `timestamp`.
   * The old one stops at the same time, so there is no gap or overlap.
   *
   * Call this from a note-on to make the modulation land identically on
   * every note. Costs one OscillatorNode allocation per call.
   *
   * The replacement starts at the frequency last requested via
   * setFrequency/setMusicalNote. Pending frequency automation on the old
   * oscillator is dropped, whether a ramp or an event scheduled for a
   * future timestamp, so skip the retrigger while gliding and set the
   * frequency after retriggering rather than before.
   */
  retrigger(timestamp = this.now) {
    const at = Math.max(timestamp, this.now);
    const previous = this.#oscillator;

    this.#oscillator = this.#createOscillator(at);

    previous.stop(at);
    previous.onended = () => previous.disconnect();

    return this;
  }

  setFrequency(hz: number, timestamp = this.now) {
    this.#frequency = hz;
    this.#baseHz = hz / this.#rateDivisor;
    this.#oscillator.frequency.setValueAtTime(this.#baseHz, timestamp);
    this.#oscillator.detune.setValueAtTime(0, timestamp);
  }

  /** Signed depth in the connected parameter's units; negative values invert the waveform. */
  setDepth(depth: number, timestamp = this.now) {
    if (!Number.isFinite(depth)) throw new TypeError('Modulation depth must be finite');
    this.#gain.gain.setValueAtTime(depth, timestamp);
  }

  setWaveform(
    waveform: OscillatorType | PeriodicWave | CustomLibWaveform,
    customWaveOptions?: WaveformOptions,
  ) {
    if (waveform instanceof PeriodicWave) {
      this.setPeriodicWave(waveform);
    } else if (typeof waveform === 'string' && isCustomLibWaveform(waveform)) {
      // It's a custom library waveform string
      this.#waveform = createWave(this.#context, waveform, customWaveOptions);
      this.#oscillator.setPeriodicWave(this.#waveform);
      this.#setRateDivisor(
        NOISE_WAVEFORMS.has(waveform)
          ? (customWaveOptions?.harmonics ?? DEFAULT_NOISE_HARMONICS)
          : 1,
      );
    } else {
      // It's a built-in OscillatorType
      this.#waveform = waveform as OscillatorType;
      this.#oscillator.type = waveform as OscillatorType;
      this.#setRateDivisor(1);
    }
  }

  setPeriodicWave(wave: PeriodicWave) {
    this.#waveform = wave;
    this.#oscillator.setPeriodicWave(wave);
    this.#setRateDivisor(1);
  }

  #setRateDivisor(divisor: number) {
    if (divisor === this.#rateDivisor) return;
    this.#rateDivisor = divisor;
    this.setFrequency(this.#frequency);
  }

  // Connect to target AudioParam
  connect(audioParam: AudioParam) {
    this.#gain.connect(audioParam);
    this.#targets.add(audioParam);
  }

  // Disconnect from target
  disconnect(audioParam?: AudioParam) {
    if (audioParam) {
      this.#gain.disconnect(audioParam);
      this.#targets.delete(audioParam);
    } else {
      this.#gain.disconnect();
      this.#targets.clear();
    }
  }

  // Musical pitch helpers
  setMusicalNote(
    midiNote: number,
    options: {
      divisor?: number;
      glideTime?: number;
      timestamp?: number;
      glideFromMidiNote?: number;
    } = {},
  ) {
    const { divisor = 1, glideTime = 0, timestamp = this.now, glideFromMidiNote } = options;
    const ceiling = maxSafeHz(this.#context.sampleRate);
    const toHz = (midiNote: number) => Math.min(midiNoteToFrequency(midiNote) / divisor, ceiling);
    const targetHz = toHz(midiNote);
    // Undo the noise slowdown so the pattern repeats at the note frequency.
    const scaledHz = targetHz * this.#rateDivisor;

    if (glideTime > 0 && glideFromMidiNote !== undefined) {
      this.setFrequency(toHz(glideFromMidiNote) * this.#rateDivisor, timestamp);
    }
    if (glideTime <= 0 || this.#baseHz <= 0 || targetHz <= 0) {
      this.setFrequency(scaledHz, timestamp);
      return this;
    }

    // Match the voice's one-pole glide in semitones.
    this.#frequency = scaledHz;
    const cents = 100 * rateMultiplierToMidiNote(targetHz / this.#baseHz, 0);
    this.#oscillator.detune.setTargetAtTime(cents, timestamp, glideTime);
    return this;
  }

  storeCurrentValues = () => {
    this.#storedValues = {
      rate: this.#frequency,
      depth: this.#gain.gain.value,
    };
  };

  getStoredValues = () => this.#storedValues;

  getPitchWobbleWaveform() {
    // Number of harmonics for complexity
    const harmonics = 8;
    const real = new Float32Array(harmonics);
    const imag = new Float32Array(harmonics);

    // First value is always 0 (DC offset)
    real[0] = 0;
    imag[0] = 0;

    // Fill harmonics with random values for a unique wobble shape
    for (let i = 1; i < harmonics; i++) {
      real[i] = Math.random() * 0.5; // Random amplitude
      imag[i] = Math.random() * 0.5; // Random phase offset
    }

    const wave = this.#context.createPeriodicWave(real, imag, {
      disableNormalization: true,
    });

    return wave;
  }

  get now() {
    return this.#context.currentTime;
  }

  dispose() {
    this.#oscillator.stop();
    this.#targets.clear();
    this.#storedValues = null;
    this.disconnect();
  }
}
