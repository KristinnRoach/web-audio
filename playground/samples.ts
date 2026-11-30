export type LoadedSample = {
  name: string;
  sampleRate: number;
  channels: Float32Array[];
  durationSeconds: number;
};

export type BuiltinSampleSpec = {
  id: string;
  label: string;
  create: (sampleRate: number) => LoadedSample;
};

function makeStereoBuffer(
  name: string,
  sampleRate: number,
  durationSeconds: number,
  fill: (left: Float32Array, right: Float32Array, sampleRate: number) => void,
): LoadedSample {
  const length = Math.round(sampleRate * durationSeconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  fill(left, right, sampleRate);
  return { name, sampleRate, channels: [left, right], durationSeconds };
}

export const BUILTIN_SAMPLES: BuiltinSampleSpec[] = [
  {
    id: 'harmonic-pad',
    label: 'Harmonic pad (C4, 2.0s)',
    create: (sampleRate) =>
      makeStereoBuffer('Harmonic pad (C4)', sampleRate, 2.0, (left, right, sr) => {
        const f0 = 261.6256;
        for (let i = 0; i < left.length; i++) {
          const t = i / sr;
          const env = Math.min(1, t / 0.01) * Math.min(1, (2.0 - t) / 0.02);
          const lfo = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.75 * t);
          const s1 = Math.sin(2 * Math.PI * f0 * t);
          const s2 = 0.45 * Math.sin(2 * Math.PI * f0 * 2 * t + 0.3 * lfo);
          const s3 = 0.25 * lfo * Math.sin(2 * Math.PI * f0 * 3 * t);
          const s4 = 0.14 * (1 - lfo) * Math.sin(2 * Math.PI * f0 * 5 * t);
          const detune = 0.2 * Math.sin(2 * Math.PI * (f0 * 1.004) * t);
          left[i] = 0.35 * env * (s1 + s2 + s3 + s4 + detune);
          right[i] = 0.35 * env * (s1 + s2 + s3 + s4 - detune);
        }
      }),
  },
  {
    id: 'pluck',
    label: 'Pluck + decay (C4, 1.8s)',
    create: (sampleRate) =>
      makeStereoBuffer('Pluck + decay (C4)', sampleRate, 1.8, (left, right, sr) => {
        const f0 = 261.6256;
        for (let i = 0; i < left.length; i++) {
          const t = i / sr;
          const attack = Math.min(1, t / 0.002);
          const amp = attack * Math.exp(-t * 2.2);
          let sumL = 0;
          let sumR = 0;
          for (let h = 1; h <= 8; h++) {
            const hDecay = Math.exp(-t * (1.2 + h * 1.6));
            const phase = 2 * Math.PI * f0 * h * t;
            const weight = hDecay / h;
            sumL += weight * Math.sin(phase);
            sumR += weight * Math.sin(phase + h * 0.12);
          }
          left[i] = 0.5 * amp * sumL;
          right[i] = 0.5 * amp * sumR;
        }
      }),
  },
  {
    id: 'perc-loop',
    label: 'Percussive loop (120 BPM, 2.0s)',
    create: (sampleRate) =>
      makeStereoBuffer('Percussive loop (120 BPM)', sampleRate, 2.0, (left, right, sr) => {
        const beatSec = 0.5;
        let seed = 1337;
        const noise = () => {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          return (seed / 0xffffffff) * 2 - 1;
        };

        for (let i = 0; i < left.length; i++) {
          const t = i / sr;
          const beatIndex = Math.floor(t / beatSec);
          const bt = t - beatIndex * beatSec;
          const subT = t % (beatSec / 2);

          // Kick on beats 0 and 2
          let kick = 0;
          if (beatIndex === 0 || beatIndex === 2) {
            const pitch = 52 + 120 * Math.exp(-bt * 36);
            kick = Math.sin(2 * Math.PI * pitch * bt) * Math.exp(-bt * 12) * 0.7;
          }

          // Snare on beats 1 and 3
          let snare = 0;
          if (beatIndex === 1 || beatIndex === 3) {
            const body = Math.sin(2 * Math.PI * 190 * bt) * Math.exp(-bt * 24);
            const snap = noise() * Math.exp(-bt * 18);
            snare = (0.4 * body + 0.5 * snap) * 0.65;
          }

          // Eighth-note hi-hat
          const hat = noise() * Math.exp(-subT * 55) * 0.18;

          left[i] = Math.tanh(kick + snare * 1.05 + hat * 0.8);
          right[i] = Math.tanh(kick + snare * 0.95 + hat * 1.2);
        }
      }),
  },
  {
    id: 'chirp',
    label: 'Sine sweep (110 -> 1760 Hz, 2.0s)',
    create: (sampleRate) =>
      makeStereoBuffer('Sine sweep (110 -> 1760 Hz)', sampleRate, 2.0, (left, right, sr) => {
        const fStart = 110;
        const fEnd = 1760;
        const dur = 2.0;
        const k = Math.log(fEnd / fStart) / dur;
        for (let i = 0; i < left.length; i++) {
          const t = i / sr;
          const env = Math.min(1, t / 0.005) * Math.min(1, (dur - t) / 0.01);
          const phase = (2 * Math.PI * fStart * (Math.exp(k * t) - 1)) / k;
          const v = 0.45 * env * Math.sin(phase);
          left[i] = v;
          right[i] = v;
        }
      }),
  },
];

export async function decodeSampleFile(ctx: AudioContext, file: File): Promise<LoadedSample> {
  const bytes = await file.arrayBuffer();
  const decoded = await ctx.decodeAudioData(bytes);
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    channels.push(new Float32Array(decoded.getChannelData(ch)));
  }
  return {
    name: file.name,
    sampleRate: decoded.sampleRate,
    channels,
    durationSeconds: decoded.duration,
  };
}
