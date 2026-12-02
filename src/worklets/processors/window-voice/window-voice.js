// Prototype voice modelled on Spotykach's Linear mode (Vox + Window, MIT).
// A time position moves through the loop at `speed`. Each window starts where the time
// position is, reads the source at `pitch` and lasts a fixed number of output samples.
// The next window starts one fade before the current one ends, so every new start is
// crossfaded. Windows latch the loop when they start: loop edits are heard at the next start.
// Reads wrap inside the window's loop, so loops shorter than a window still repeat.
// The loop start can move at `loopMoveRate`, wrapping within `loopMoveRange` from where
// it was set (or the whole source).
// Host-independent: no `port`, `currentTime` or `sampleRate` globals.

const WINDOW_SECONDS = 0.06; // Spotykach kDefaultWindowSize: 2880 @ 48k
const FADE_SECONDS = 0.02; // Spotykach kWindowSlope: 960 @ 48k
const WINDOW_COUNT = 2;

const wrap = (x, length) => ((x % length) + length) % length;

class Window {
  active = false;
  iterator = 0; // output samples since start
  offset = 0; // source samples read since start, relative to `start`
  start = 0; // time position at start, relative to the window's `loopStart`
  loopStart = 0;
  loopLength = 1;
}

export class WindowVoice {
  speed = 1;
  pitch = 1;
  loopStart = 0; // source samples, fractional while moving
  loopLength = 1;
  loopMoveRate = 0; // source samples per output sample
  loopMoveRange = Infinity; // source samples the loop start travels before wrapping
  position = 0; // time position in the source, kept inside the loop
  playing = false;
  #channels = [];
  #sourceLength = 0;
  #requestedLength = 1; // kept so the loop regains its length after a clamp
  #moveAnchor = 0; // loop start as last set; movement wraps back to it
  #windows = Array.from({ length: WINDOW_COUNT }, () => new Window());

  /** @param {number} sampleRate Output sample rate in Hz. */
  constructor(sampleRate) {
    this.windowSize = Math.round(WINDOW_SECONDS * sampleRate);
    this.fadeLength = Math.round(FADE_SECONDS * sampleRate);
  }

  /** @param {Float32Array[]} channels Source channels (1 or 2). */
  setSource(channels) {
    this.#channels = channels;
    this.#sourceLength = channels[0]?.length ?? 0;
    this.playing = false;
    for (const w of this.#windows) w.active = false;
    this.#fitLoop();
  }

  /** In source samples. Clamped so the loop fits in the source. */
  setLoopStart(start) {
    this.loopStart = start;
    this.#fitLoop();
    this.#moveAnchor = this.loopStart;
  }

  /** In source samples; may be fractional. */
  setLoopLength(length) {
    this.#requestedLength = Math.max(1, length);
    this.#fitLoop();
  }

  #fitLoop() {
    if (this.#sourceLength < 2) return;
    this.loopLength = Math.min(this.#requestedLength, this.#sourceLength - 1);
    this.loopStart = Math.min(Math.max(0, this.loopStart), this.#startRange());
    this.#moveAnchor = Math.min(this.#moveAnchor, this.#startRange());
  }

  // Loop starts from 0 up to this keep the loop inside the source.
  #startRange() {
    return this.#sourceLength - 1 - this.loopLength;
  }

  play() {
    if (!this.#channels.length) return;
    for (const w of this.#windows) w.active = false;
    this.position = this.loopStart;
    this.playing = true;
    this.#startWindow();
  }

  /** No new windows; active ones fade out. */
  stop() {
    this.playing = false;
    const fadeOutStart = this.windowSize - this.fadeLength;
    for (const w of this.#windows) {
      if (w.active) w.iterator = Math.max(w.iterator, fadeOutStart);
    }
  }

  /** Renders `left.length` frames. */
  process(left, right) {
    const fadeOutStart = this.windowSize - this.fadeLength;
    for (let i = 0; i < left.length; i++) {
      let l = 0;
      let r = 0;
      let startNext = false;
      for (const w of this.#windows) {
        if (!w.active) continue;
        const gain = this.#gain(w.iterator);
        const index = w.loopStart + wrap(w.start + w.offset, w.loopLength);
        l += gain * this.#read(0, index, w);
        r += gain * this.#read(1, index, w);
        w.offset += this.pitch;
        w.iterator++;
        if (w.iterator === fadeOutStart && this.playing) startNext = true;
        if (w.iterator >= this.windowSize) w.active = false;
      }
      left[i] = l;
      right[i] = r;
      if (this.loopMoveRate !== 0) {
        const anchor = this.#moveAnchor;
        const span = Math.min(anchor + this.loopMoveRange, this.#startRange()) - anchor;
        this.loopStart =
          span > 0 ? anchor + wrap(this.loopStart - anchor + this.loopMoveRate, span) : anchor;
      }
      this.position =
        this.loopStart + wrap(this.position + this.speed - this.loopStart, this.loopLength);
      if (startNext) this.#startWindow();
    }
  }

  #startWindow() {
    const w = this.#windows.find((candidate) => !candidate.active);
    if (!w) return;
    w.active = true;
    w.iterator = 0;
    w.offset = 0;
    w.loopStart = Math.floor(this.loopStart);
    w.loopLength = this.loopLength;
    w.start = this.position - w.loopStart;
  }

  // sin² fades: an outgoing and incoming window sum to 1 over the overlap.
  #gain(iterator) {
    const edge = Math.min(iterator, this.windowSize - iterator);
    if (edge >= this.fadeLength) return 1;
    const s = Math.sin((Math.PI / 2) * (edge / this.fadeLength));
    return s * s;
  }

  // Linear interpolation; the next sample wraps to the window's loop start.
  #read(channel, index, w) {
    const data = this.#channels[channel] ?? this.#channels[0];
    const i0 = Math.floor(index);
    const frac = index - i0;
    const next = i0 + 1 >= w.loopStart + w.loopLength ? w.loopStart : i0 + 1;
    return data[i0] + frac * (data[next] - data[i0]);
  }
}
