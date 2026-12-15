import { copyChannelData } from '@/utils/audiodata/copyChannelData';
// Preprocessor.ts
import { normalizeAudioBuffer } from '@/utils/audiodata/process/normalizeAudioBuffer';
import { compressAudioBuffer } from '@/utils/audiodata/process/compressAudioBuffer';
import { shouldCompress } from '@/utils/audiodata/process/shouldCompress';
import { detectThresholdCrossing } from '@/utils/audiodata/process/detectSilence';
import { trimAudioBuffer, type FadeMs } from '@/utils/audiodata/process/trimBuffer';
import { detectSinglePitchAC } from '@/utils/audiodata/pitchDetection';
import {
  DEFAULT_ROOT_MIDI_NOTE,
  findClosestNote,
  frequencyToMidiNote,
  semitonesToMultiplier,
} from '@/utils';
import { findZeroCrossings } from '@/utils';

export type PreProcessOptions = {
  skipPreProcessing?: boolean;
  normalize?: { enabled: boolean; maxAmplitudePeak?: number }; // amplitude range [-1, 1]
  compress?: {
    enabled: boolean;
    threshold?: number;
    ratio?: number;
    makeupGain?: number;
  }; // dynamic range compression
  trimSilence?: { enabled: boolean; threshold?: number };
  fadeMs: FadeMs;
  tune?: {
    detectPitch?: boolean;
    autotune: boolean;
    targetMidiNote?: number;
    /** Minimum periodicity [0-1] required to autotune - see detectSinglePitchAC.
     * Gates noise out, not wrong notes: a chord scores high at its common period.
     * Transposition wraps to the nearest target note in any octave, so octave
     * errors are harmless and a loose gate costs little on inharmonic sources. */
    minPeriodicity?: number;
  };
  hpf?: { auto?: boolean } | { cutoff?: number }; // auto starts filtering at detected fundamental if within range 30-350 (below)
  getZeroCrossings?: boolean;
};

export const DEFAULT_PRE_PROCESS_OPTIONS: PreProcessOptions = {
  normalize: { enabled: true, maxAmplitudePeak: 0.98 }, // amplitude range [-1, 1]
  compress: { enabled: false }, // TODO: Remove or replace with proper compression (e.g. offline audiocontext native node)
  trimSilence: { enabled: true, threshold: 0.005 },
  fadeMs: { in: 'default', out: 'default' },
  tune: { detectPitch: true, autotune: true, targetMidiNote: 60, minPeriodicity: 0.35 },
  hpf: { auto: true },
  getZeroCrossings: true,
} as const;

export type PreProcessResults = {
  audiobuffer: AudioBuffer;
  detectedPitch?: {
    fundamentalHz: number;
    transpositionSemitones?: number;
    /** Pitch-vs-noise measure, not a correctness score - see detectSinglePitchAC */
    periodicity: number;
  };
  zeroCrossings?: number[];
};

export async function preProcessAudioBuffer(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  options: Partial<PreProcessOptions> = {},
): Promise<PreProcessResults> {
  const {
    fadeMs = DEFAULT_PRE_PROCESS_OPTIONS.fadeMs,
    hpf = DEFAULT_PRE_PROCESS_OPTIONS.hpf,
    getZeroCrossings = DEFAULT_PRE_PROCESS_OPTIONS.getZeroCrossings,
  } = options;

  if (options.skipPreProcessing) {
    const finalResults: PreProcessResults = { audiobuffer: buffer };
    if (getZeroCrossings) {
      // ? Consider running zero detection on all channels and returning array of arrays
      const zeroes = findZeroCrossings(copyChannelData(buffer, 0), {
        unit: 'seconds',
        sampleRate: buffer.sampleRate,
      });
      finalResults.zeroCrossings = zeroes;
    }
    return finalResults;
  }

  const normalize = {
    ...DEFAULT_PRE_PROCESS_OPTIONS.normalize,
    ...options.normalize,
  };
  const compress = {
    ...DEFAULT_PRE_PROCESS_OPTIONS.compress,
    ...options.compress,
  };
  const trimSilence = {
    ...DEFAULT_PRE_PROCESS_OPTIONS.trimSilence,
    ...options.trimSilence,
  };
  const tune = {
    ...DEFAULT_PRE_PROCESS_OPTIONS.tune,
    ...options.tune,
  };
  const minPeriodicity =
    tune.minPeriodicity ?? DEFAULT_PRE_PROCESS_OPTIONS.tune?.minPeriodicity ?? 0.35;
  const HPF_FALLBACK_HZ = 80;

  let processed = buffer;
  let results: Partial<PreProcessResults> = {};

  if (trimSilence?.enabled) {
    const { start, end } = detectThresholdCrossing(processed, trimSilence.threshold ?? 0.01);
    processed = trimAudioBuffer(ctx, processed, start, end, fadeMs);
  }

  // Only used for better pitch detection results (not in audio results path).
  // Compressed to lift a quiet sustain toward a loud attack, so the pitch that
  // rings longest weighs on the autocorrelation rather than just the loudest hit.
  // Built after trimming, and rebuilt after the HPF below, so detection sees the
  // same cleanup the pipeline computes instead of the raw input.
  const prePitchDetectionPeak = 0.9;
  let prePitchDetection = compressAudioBuffer(ctx, processed, 0.5, 2, 1.0);
  prePitchDetection = normalizeAudioBuffer(ctx, prePitchDetection, prePitchDetectionPeak);

  // Apply HPF first (before normalization) to avoid filter-induced clipping
  if (hpf) {
    if ('cutoff' in hpf) {
      processed = await applyHighPassFilter(processed, hpf.cutoff ?? 80);
    } else if ('auto' in hpf && hpf.auto) {
      // For auto HPF, we need pitch detection first
      const tempPitch = await detectPitch(prePitchDetection);
      const usable =
        tempPitch.periodicity >= minPeriodicity &&
        tempPitch.frequency > 30 &&
        tempPitch.frequency < 350;
      processed = await applyHighPassFilter(
        processed,
        usable ? tempPitch.frequency : HPF_FALLBACK_HZ,
      );
    }
    // DC and rumble bias the autocorrelation toward long lags, so re-derive the
    // detection copy now that they are filtered out
    prePitchDetection = compressAudioBuffer(ctx, processed, 0.5, 2, 1.0);
    prePitchDetection = normalizeAudioBuffer(ctx, prePitchDetection, prePitchDetectionPeak);
  }

  if (normalize?.enabled) {
    processed = normalizeAudioBuffer(ctx, processed, normalize.maxAmplitudePeak);
  }

  if (compress?.enabled) {
    // Explicit settings used if provided; otherwise the analysis decides
    // (suggestedSettings is undefined when the audio doesn't need compression)
    const hasManualSettings =
      compress.threshold !== undefined ||
      compress.ratio !== undefined ||
      compress.makeupGain !== undefined;

    const settings = hasManualSettings
      ? {
          threshold: compress.threshold ?? 0.5,
          ratio: compress.ratio ?? 2,
          makeupGain: compress.makeupGain ?? 1.0,
        }
      : shouldCompress(processed).suggestedSettings;

    if (settings) {
      processed = compressAudioBuffer(
        ctx,
        processed,
        settings.threshold,
        settings.ratio,
        settings.makeupGain,
      );
    }
  }

  if (tune?.detectPitch || tune?.autotune || (hpf && 'auto' in hpf && hpf.auto)) {
    const detectedPitch = await detectPitch(prePitchDetection);
    const targetMidiNote = tune?.targetMidiNote || DEFAULT_ROOT_MIDI_NOTE;
    const transposeSemitones = detectedPitchToTransposition(detectedPitch.midiNote, targetMidiNote);

    results.detectedPitch = {
      fundamentalHz: detectedPitch.frequency,
      transpositionSemitones: transposeSemitones,
      periodicity: detectedPitch.periodicity,
    };
  }

  if (tune?.autotune) {
    if (
      !results.detectedPitch ||
      !Number.isFinite(results.detectedPitch.transpositionSemitones ?? NaN) ||
      results.detectedPitch.periodicity < minPeriodicity
    ) {
      console.info(
        `Skipped autotune: input is not periodic enough (${results.detectedPitch?.periodicity.toFixed(3) ?? 'n/a'} < ${minPeriodicity})`,
      );
    } else if (Math.abs(results.detectedPitch.transpositionSemitones!) < 0.1) {
      console.info('Skipped autotune - detected pitch is already C');
    } else {
      processed = resampleForPitch(ctx, processed, results.detectedPitch.transpositionSemitones!);
    }
  }

  if (normalize?.enabled) {
    processed = normalizeAudioBuffer(ctx, processed, normalize.maxAmplitudePeak);
  }

  if (getZeroCrossings) {
    const zeroes = findZeroCrossings(copyChannelData(processed, 0), {
      unit: 'seconds',
      sampleRate: processed.sampleRate,
    });
    results.zeroCrossings = zeroes;
  }

  const finalResults: PreProcessResults = {
    ...results,
    audiobuffer: processed,
  };

  return finalResults;
}

// Kaiser-windowed sinc: 16 zero crossings per side, beta 8.6 (~-95 dB aliases and
// images), cutoff at 94% of the lower Nyquist so the passband stays flat to ~20 kHz
// at 48 kHz. Linear interpolation (and Chromium's own buffer resampling) passes a
// +12 alias at full level and loses ~3 dB at 15 kHz on a 30-cent shift.
// ponytail: ~125 ms per 10 s mono channel on the main thread; move to a worker
// or drop to 8 zero crossings (same rejection, -2 dB at 20 kHz) if loads stall.
const SINC_ZEROS = 16;
const KAISER_BETA = 8.6;
const SINC_ROLLOFF = 0.94;
const SINC_PHASES = 512;

function besselI0(x: number) {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/**
 * Resamples an audio buffer to change its pitch by the specified semitone offset.
 * Band-limited: shifting up filters out what would alias above Nyquist.
 * @param ctx AudioContext to create the new buffer
 * @param buffer The source audio buffer
 * @param semitones The number of semitones to transpose
 * @returns A new audio buffer with adjusted pitch
 */
export function resampleForPitch(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  semitones: number,
): AudioBuffer {
  const rate = semitonesToMultiplier(semitones);
  const oldLength = buffer.length;
  const newLength = Math.round(oldLength / rate);
  const newBuffer = ctx.createBuffer(buffer.numberOfChannels, newLength, buffer.sampleRate);

  // Cutoff relative to the input Nyquist; widening the kernel by 1/cutoff keeps
  // the same number of zero crossings when it narrows.
  const cutoff = Math.min(1, 1 / rate) * SINC_ROLLOFF;
  const halfWidth = Math.ceil(SINC_ZEROS / cutoff);

  // Kernel over |distance| in input samples, SINC_PHASES steps per sample.
  const table = new Float32Array(halfWidth * SINC_PHASES + 2);
  const i0Beta = besselI0(KAISER_BETA);
  for (let j = 0; j < table.length; j++) {
    const distance = j / SINC_PHASES;
    const u = distance / halfWidth;
    const window = u >= 1 ? 0 : besselI0(KAISER_BETA * Math.sqrt(1 - u * u)) / i0Beta;
    const phase = Math.PI * cutoff * distance;
    table[j] = cutoff * (distance === 0 ? 1 : Math.sin(phase) / phase) * window;
  }

  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const oldData = copyChannelData(buffer, channel);
    const newData = newBuffer.getChannelData(channel);

    for (let i = 0; i < newLength; i++) {
      const position = i * rate;
      const center = Math.floor(position);
      const first = Math.max(0, center - halfWidth + 1);
      const last = Math.min(oldLength - 1, center + halfWidth);
      let sum = 0;
      for (let k = first; k <= last; k++) {
        const t = Math.abs(position - k) * SINC_PHASES;
        const ti = Math.floor(t);
        const tf = t - ti;
        sum += oldData[k] * (table[ti] * (1 - tf) + table[ti + 1] * tf);
      }
      newData[i] = sum;
    }
  }

  return newBuffer;
}

async function detectPitch(buffer: AudioBuffer) {
  const { frequency, periodicity } = await detectSinglePitchAC(buffer);
  const targetNoteInfo = findClosestNote(frequency);
  const midiNote = frequencyToMidiNote(frequency, 'none');

  console.table({
    frequency,
    periodicity,
    targetNoteInfo,
    playbackRateMultiplier: targetNoteInfo.frequency / frequency,
    midiNote,
  });

  return { frequency, periodicity, midiNote };
}

function detectedPitchToTransposition(detectedMidiFloat: number, targetMidiNote: number) {
  let transposeSemitones = targetMidiNote - detectedMidiFloat;
  // Wrap to nearest octave (-6 to +6 semitones)
  while (transposeSemitones > 6) transposeSemitones -= 12;
  while (transposeSemitones < -6) transposeSemitones += 12;

  return transposeSemitones;
}

async function applyHighPassFilter(
  buffer: AudioBuffer,
  cutoff: number,
  q = 0.5, // Gentle slope, minimal resonance
): Promise<AudioBuffer> {
  const offlineCtx = new OfflineAudioContext(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate,
  );

  const source = offlineCtx.createBufferSource();
  const filter = offlineCtx.createBiquadFilter();

  filter.type = 'highpass';
  filter.frequency.value = cutoff;
  filter.Q.value = q;

  source.buffer = buffer;
  source.connect(filter);
  filter.connect(offlineCtx.destination);

  source.start(0);

  const processedBuffer = await offlineCtx.startRendering();

  return processedBuffer;
}
