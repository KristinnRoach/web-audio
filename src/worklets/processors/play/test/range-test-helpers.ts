import { afterAll, beforeAll, vi } from 'vite-plus/test';

export const TEST_SAMPLE_RATE = 48_000;

type WorkletPort = {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
};

class MockAudioWorkletProcessor {
  readonly port: WorkletPort = {
    onmessage: null,
    postMessage: vi.fn(),
  };
}

export type TestProcessor = {
  voice: {
    readonly pitchCutoff: number;
    playheadPosition: number;
    minRangeSamples: number;
    readonly grains: {
      readonly mainGrain: { position: number; active: boolean };
      readonly outgoingCount: number;
      readonly spawnedCount: number;
      readonly size: number;
      grain(i: number): {
        kind: number;
        position: number;
        pan: number;
        rateMultiplier: number;
      };
    };
    readonly loopRegion: { start: number };
  };
  port: WorkletPort;
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Parameters): boolean;
};

type Parameters = Record<string, Float32Array>;

/** Loop points default to the full 0..9999 s range, as the descriptors do. */
export function makeParameters(overrides: Record<string, number> = {}): Parameters {
  const values: Record<string, number> = {
    masterGain: 1,
    pan: 0,
    playbackRate: 1,
    detune: 0,
    loopStart: 0,
    loopEnd: 9999,
    trimStart: 0,
    trimEnd: 9999,
    loopDurationDriftAmount: 0,
    ...overrides,
  };

  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, new Float32Array([value])]),
  );
}

export async function startProcessor(
  zeroCrossingSeconds: number[] = [],
  quantizePeriodsSeconds?: number[],
) {
  const { SamplePlayerProcessor } = await import('../sample-player-processor.js');
  const processor = new SamplePlayerProcessor() as unknown as TestProcessor;

  if (quantizePeriodsSeconds !== undefined) {
    processor.port.onmessage?.({
      data: { type: 'voice:setLoopQuantizePeriods', value: quantizePeriodsSeconds },
    } as MessageEvent);
  }

  processor.port.onmessage?.({
    data: {
      type: 'voice:setBuffer',
      buffer: [new Float32Array(TEST_SAMPLE_RATE)],
      durationSeconds: 1,
    },
  } as MessageEvent);
  processor.port.onmessage?.({
    data: { type: 'voice:setZeroCrossings', zeroCrossings: zeroCrossingSeconds },
  } as MessageEvent);
  processor.port.onmessage?.({
    data: { type: 'voice:setLoopEnabled', value: true },
  } as MessageEvent);
  processor.port.onmessage?.({ data: { type: 'voice:start' } } as MessageEvent);

  return processor;
}

export function render(processor: TestProcessor, parameters: Parameters, frames: number) {
  for (let frame = 0; frame < frames; frame++) {
    processor.process([], [[new Float32Array(1)]], parameters);
  }
}

export function setupProcessorGlobals() {
  beforeAll(() => {
    vi.stubGlobal('AudioWorkletProcessor', MockAudioWorkletProcessor);
    vi.stubGlobal('sampleRate', TEST_SAMPLE_RATE);
    vi.stubGlobal('currentTime', 0);
    vi.stubGlobal('currentFrame', 0);
    vi.stubGlobal('registerProcessor', vi.fn());
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });
}
