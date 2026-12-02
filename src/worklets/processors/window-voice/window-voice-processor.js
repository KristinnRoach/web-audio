import { WindowVoice } from './window-voice.js';

// Prototype host for WindowVoice. Messages:
// { type: 'setSource', channels: Float32Array[] }
// { type: 'setLoopStart', start } | { type: 'setLoopLength', length } in source samples
// { type: 'setLoopMoveRate', rate } in source samples per output sample
// { type: 'setLoopMoveRange', range } in source samples
// { type: 'play' } | { type: 'stop' }
class WindowVoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voice = new WindowVoice(sampleRate);
    this.port.onmessage = ({ data }) => {
      switch (data.type) {
        case 'setSource':
          return this.voice.setSource(data.channels);
        case 'setLoopStart':
          return this.voice.setLoopStart(data.start);
        case 'setLoopLength':
          return this.voice.setLoopLength(data.length);
        case 'setLoopMoveRate':
          this.voice.loopMoveRate = data.rate;
          return;
        case 'setLoopMoveRange':
          this.voice.loopMoveRange = data.range;
          return;
        case 'play':
          return this.voice.play();
        case 'stop':
          return this.voice.stop();
      }
    };
  }

  process(_inputs, outputs) {
    const [out] = outputs;
    this.voice.process(out[0], out[1] ?? out[0]);
    return true;
  }
}

registerProcessor('window-voice-processor', WindowVoiceProcessor);
