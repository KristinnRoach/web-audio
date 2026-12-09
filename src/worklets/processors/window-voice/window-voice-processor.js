import { WindowVoice } from './window-voice.js';

// Prototype host: VOICE_COUNT WindowVoices, one per note, summed.
// Shared settings, sent to every voice:
// { type: 'setSource', channels: Float32Array[] }
// { type: 'setLoopStart', start } | { type: 'setLoopLength', length } in source samples
// { type: 'setLoop', on } loop on or off (see WindowVoice.loop)
// { type: 'setLoopMoveRange', range } in source samples
// { type: 'setWindowLength', length } longest window, in output samples
// { type: 'setWindowRule', rule } 'loop' | 'edge' | 'note' | 'fixed' (see WindowVoice.windowRule)
// { type: 'setFadeRatio', ratio } fade as a share of the window, 0–0.5
// Per note, with note settings { note, speed, pitch, notePeriod, moveRate }:
// { type: 'noteOn', ...settings } starts a voice (a free one, else the oldest is cut)
// { type: 'setNote', ...settings } updates the voices playing `note`
// { type: 'noteOff', note } fades out the voices playing `note`
// speed and pitch: time position speed and window read rate; notePeriod: output samples per
// period of the note; moveRate: loop start movement, source samples per output sample.
const VOICE_COUNT = 6;
const MIX_GAIN = 0.4; // headroom for several notes at once

class WindowVoiceProcessor extends AudioWorkletProcessor {
  #slots = Array.from({ length: VOICE_COUNT }, () => ({
    voice: new WindowVoice(sampleRate),
    note: -1,
    order: 0, // when its note started; the lowest is the oldest
  }));
  #noteCount = 0;
  #left = new Float32Array(128);
  #right = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      switch (data.type) {
        case 'noteOn':
          return this.#noteOn(data);
        case 'setNote':
          for (const slot of this.#playing(data.note)) setNote(slot.voice, data);
          return;
        case 'noteOff':
          for (const slot of this.#playing(data.note)) slot.voice.stop();
          return;
        default:
          for (const { voice } of this.#slots) setShared(voice, data);
      }
    };
  }

  #noteOn(data) {
    for (const slot of this.#playing(data.note)) slot.voice.stop();
    const slot =
      this.#slots.find(({ voice }) => !voice.playing && !voice.sounding) ??
      this.#slots.reduce((a, b) => (b.order < a.order ? b : a));
    slot.note = data.note;
    slot.order = ++this.#noteCount;
    setNote(slot.voice, data);
    slot.voice.play();
  }

  #playing(note) {
    return this.#slots.filter((slot) => slot.note === note && slot.voice.playing);
  }

  process(_inputs, outputs) {
    const [out] = outputs;
    const left = out[0];
    const right = out[1] ?? out[0];
    if (this.#left.length !== left.length) {
      this.#left = new Float32Array(left.length);
      this.#right = new Float32Array(left.length);
    }
    left.fill(0);
    right.fill(0);
    for (const { voice } of this.#slots) {
      if (!voice.playing && !voice.sounding) continue;
      voice.process(this.#left, this.#right);
      for (let i = 0; i < left.length; i++) {
        left[i] += MIX_GAIN * this.#left[i];
        if (right !== left) right[i] += MIX_GAIN * this.#right[i];
      }
    }
    return true;
  }
}

function setNote(voice, { speed, pitch, notePeriod, moveRate, windowScale = 1 }) {
  voice.speed = speed;
  voice.pitch = pitch;
  voice.notePeriod = notePeriod;
  voice.loopMoveRate = moveRate;
  voice.windowScale = windowScale;
}

function setShared(voice, data) {
  switch (data.type) {
    case 'setSource':
      return voice.setSource(data.channels);
    case 'setLoopStart':
      return voice.setLoopStart(data.start);
    case 'setLoopLength':
      return voice.setLoopLength(data.length);
    case 'setLoop':
      voice.loop = data.on;
      return;
    case 'setLoopMoveRange':
      voice.loopMoveRange = data.range;
      return;
    case 'setWindowLength':
      return voice.setWindowLength(data.length);
    case 'setWindowRule':
      voice.windowRule = data.rule;
      return;
    case 'setFadeRatio':
      voice.fadeRatio = data.ratio;
      return;
  }
}

registerProcessor('window-voice-processor', WindowVoiceProcessor);
