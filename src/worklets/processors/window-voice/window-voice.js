// Prototype voice modelled on Spotykach's Linear mode (Vox + Window, MIT).
// A time position moves through the loop at `speed`. Each window starts where the time
// position is, reads the source at `pitch` and lasts a fixed number of output samples.
// The next window starts one fade before the current one ends, so every new start is
// crossfaded. Only the time position wraps at the loop edge; a window reads straight on, so
// loop wraps and loop edits are heard at the next window start, as in Spotykach.
// Reads wrap around the whole source, like Spotykach's Buffer::read_linear.
// With `loop` off, the time position plays on from the loop start to the source edge, then
// the voice stops and its windows fade out.
// The loop start can move at `loopMoveRate`, wrapping within `loopMoveRange` from where
// it was set (or the whole source).
// Windows latch their length when they start. The fade is a third of the window, Spotykach's
// default ratio (60 ms window, 20 ms slope); Spotykach itself keeps the slope fixed at 20 ms.
// Host-independent: no `port`, `currentTime` or `sampleRate` globals.

const WINDOW_SECONDS = 0.06; // Spotykach kDefaultWindowSize: 2880 @ 48k
export const WINDOW_COUNT = 2;

const wrap = (x, length) => ((x % length) + length) % length;

class Window {
  active = false;
  iterator = 0; // output samples since start; fractional, so starts fall between samples
  offset = 0; // source samples read since start, relative to `start`
  start = 0; // time position at start
  size = 3; // output samples, fractional
  fade = 1; // output samples, fractional
}

export class WindowVoice {
  speed = 1;
  pitch = 1;
  loopStart = 0; // source samples, fractional while moving
  loopLength = 1;
  loop = true; // false: play on from the loop start to the source edge, then stop
  loopMoveRate = 0; // source samples per output sample
  loopMoveRange = Infinity; // source samples the loop start travels before wrapping
  position = 0; // time position in the source, kept inside the loop
  playing = false;
  // Fade length as a share of the window (0–0.5). The gap between starts is window - fade.
  fadeRatio = 1 / 3; // Spotykach kWindowSlope / kDefaultWindowSize
  // How long each window is:
  // 'loop' (default): min(windowLength, gap of loop length / speed), so loops shorter than the
  //   window gap start windows one loop length apart and every window reads the same offset.
  // 'note': gap of noteGap, so windows start once per period of the played note.
  // 'edge': splits each loop pass into the fewest equal gaps no longer than windowLength's
  //   gap, and snaps window starts to that grid, so a window starts on every loop edge.
  // 'fixed': windowLength, as in Spotykach.
  windowRule = 'loop';
  windowScale = 1; // divides windowLength (e.g. |speed| to keep windows locked to speed)
  noteGap = 1; // output samples per period of the played note
  #channels = [];
  #sourceLength = 0;
  #requestedLength = 1; // kept so the loop regains its length after a clamp
  #moveAnchor = 0; // loop start as last set; movement wraps back to it
  #windows = Array.from({ length: WINDOW_COUNT }, () => new Window());

  /** @param {number} sampleRate Output sample rate in Hz. */
  constructor(sampleRate) {
    this.setWindowLength(WINDOW_SECONDS * sampleRate);
  }

  /** Longest window, in output samples. Heard from the next window start. */
  setWindowLength(length) {
    this.windowLength = length;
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

  /** True while any window sounds, including fade-outs after `stop`. */
  get sounding() {
    return this.#windows.some((w) => w.active);
  }

  /** No new windows; active ones fade out. */
  stop() {
    this.playing = false;
    for (const w of this.#windows) {
      if (w.active) w.iterator = Math.max(w.iterator, w.size - w.fade);
    }
  }

  /** Renders `left.length` frames. */
  process(left, right) {
    for (let i = 0; i < left.length; i++) {
      let l = 0;
      let r = 0;
      let lateness = -1; // output samples since the next window was due, or -1
      for (const w of this.#windows) {
        if (!w.active) continue;
        const gain = this.#gain(w);
        const index = wrap(w.start + w.offset, this.#sourceLength);
        l += gain * this.#read(0, index);
        r += gain * this.#read(1, index);
        w.offset += this.pitch;
        const fadeOutStart = w.size - w.fade;
        const before = w.iterator++;
        if (before < fadeOutStart && w.iterator >= fadeOutStart && this.playing) {
          lateness = w.iterator - fadeOutStart;
        }
        if (w.iterator >= w.size) w.active = false;
      }
      left[i] = l;
      right[i] = r;
      if (this.loopMoveRate !== 0) {
        const anchor = this.#moveAnchor;
        const span = Math.min(anchor + this.loopMoveRange, this.#startRange()) - anchor;
        this.loopStart =
          span > 0 ? anchor + wrap(this.loopStart - anchor + this.loopMoveRate, span) : anchor;
      }
      if (this.loop) {
        this.position =
          this.loopStart + wrap(this.position + this.speed - this.loopStart, this.loopLength);
      } else {
        this.position += this.speed;
        const outside = this.position < 0 || this.position >= this.#sourceLength - 1;
        if (outside && this.playing) this.stop();
      }
      if (lateness >= 0 && this.playing) this.#startWindow(lateness);
    }
  }

  /** @param {number} lateness Output samples (0–1) since the window was due. */
  #startWindow(lateness = 0) {
    const w = this.#windows.find((candidate) => !candidate.active) ?? this.#oldestWindow();
    const baseWindow = this.windowLength / (this.windowScale || 1);
    let length = baseWindow;
    let gridStep = 0; // source samples between snapped starts; 0 = no snapping
    if (this.windowRule === 'edge' && this.loop && this.speed !== 0) {
      ({ length, gridStep } = this.#edgeGrid(baseWindow));
    } else if (this.windowRule === 'loop' && this.loop) {
      length = Math.min(length, this.#lengthForGap(this.loopLength / (Math.abs(this.speed) || 1)));
    } else if (this.windowRule === 'note') {
      length = this.#lengthForGap(this.noteGap);
    }
    w.active = true;
    // Start as if at the exact due time: back-date the time position, read ahead by the lateness.
    w.iterator = lateness;
    w.offset = lateness * this.pitch;
    const due = this.position - lateness * this.speed;
    if (this.loop) {
      let offset = wrap(due - this.loopStart, this.loopLength);
      if (gridStep) offset = wrap(Math.round(offset / gridStep) * gridStep, this.loopLength);
      w.start = this.loopStart + offset;
    } else {
      w.start = due;
    }
    w.size = Math.max(3, length);
    w.fade = Math.max(1, w.size * this.fadeRatio);
  }

  // Added for testing, not in Spotykach: its windows never change length, so one is always
  // free. Here a much shorter window can reach its fade-out while the other is still fading,
  // and without this no window would ever start again. Takes over the oldest window (cuts its
  // fade). Remove if the final model keeps window length fixed.
  #oldestWindow() {
    return this.#windows.reduce((a, b) => (b.iterator > a.iterator ? b : a));
  }

  // 'edge' rule: equal gaps that divide one loop pass, so starts land on every loop edge.
  #edgeGrid(baseWindow) {
    const pass = this.loopLength / Math.abs(this.speed); // output samples
    const steps = Math.max(1, Math.ceil(pass / ((1 - this.fadeRatio) * baseWindow)));
    return { length: this.#lengthForGap(pass / steps), gridStep: this.loopLength / steps };
  }

  // Window length whose gap between starts (window - fade) is `gap`.
  #lengthForGap(gap) {
    return gap / (1 - this.fadeRatio);
  }

  // sin² fades: an outgoing and incoming window sum to 1 over the overlap.
  #gain(w) {
    const edge = Math.min(w.iterator, w.size - w.iterator);
    if (edge >= w.fade) return 1;
    const s = Math.sin((Math.PI / 2) * (edge / w.fade));
    return s * s;
  }

  // Linear interpolation; the next sample wraps to the source start.
  #read(channel, index) {
    const data = this.#channels[channel] ?? this.#channels[0];
    const i0 = Math.floor(index);
    const frac = index - i0;
    const next = i0 + 1 === this.#sourceLength ? 0 : i0 + 1;
    return data[i0] + frac * (data[next] - data[i0]);
  }
}
