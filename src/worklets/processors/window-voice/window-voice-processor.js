import { WindowVoice } from './window-voice.js';

// Prototype host for WindowVoice. Messages:
// { type: 'setSource', channels: Float32Array[] }
// { type: 'setLoopStart', start } | { type: 'setLoopLength', length } in source samples
// { type: 'setLoopMoveRate', rate } in source samples per output sample
// { type: 'setLoopMoveRange', range } in source samples
// { type: 'setWindowLength', length } longest window, in output samples
// { type: 'setWindowRule', rule } 'loop' | 'note' | 'fixed' (see WindowVoice.windowRule)
// { type: 'setFadeRatio', ratio } fade as a share of the window, 0–0.5
// { type: 'setNoteGap', gap } output samples per period of the played note
// { type: 'setRate', speed, pitch } time position speed and window read rate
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
        case 'setWindowLength':
          return this.voice.setWindowLength(data.length);
        case 'setWindowRule':
          this.voice.windowRule = data.rule;
          return;
        case 'setFadeRatio':
          this.voice.fadeRatio = data.ratio;
          return;
        case 'setNoteGap':
          this.voice.noteGap = data.gap;
          return;
        case 'setRate':
          this.voice.speed = data.speed;
          this.voice.pitch = data.pitch;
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
