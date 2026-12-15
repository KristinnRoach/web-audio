// A voice's envelopes, one fixed slot per voice target, advanced on the processor
// clock. Configs follow the sampler's EnvelopeConfig, `{ shape, depth = 1,
// timeScale = 1, playbackRateSync, loopSync }`, plus `base = 0`, in the target's
// units: gain, cents for 'detune' and 'filter', -1..1 for 'pan', seconds for 'loopEnd'.
// A slot without a config is inactive and the voice falls back to the matching AudioParam.

import { BreakpointEnvelope } from '@/worklets/shared/dsp/breakpoint-envelope.js';
import { onePoleSmoothingCoefficient, onePoleSmooth } from '@/worklets/shared/dsp/smoothing.js';

export const ENVELOPE_TARGETS = ['gain', 'detune', 'pan', 'filter', 'loopEnd'];

// One-pole on every envelope output: rounds off vertical segments, step curves and
// loop-sync cuts. Also softens the fastest attack by about this much.
const SMOOTHING_SECONDS = 0.001;

class EnvelopeSlot {
  constructor(sampleRate) {
    this.envelope = new BreakpointEnvelope(sampleRate);
    this.config = null;
    this.triggerPending = false;
    this.smoothed = 0;
    // base + depth * smoothed envelope, in the target's units. Read by the voice.
    this.value = 0;
  }

  get active() {
    return this.config !== null;
  }
}

export class VoiceEnvelopes {
  #envelopeSlots;
  #smoothingCoefficient;

  constructor(sampleRate) {
    this.#smoothingCoefficient = onePoleSmoothingCoefficient(SMOOTHING_SECONDS, sampleRate);
    this.gain = new EnvelopeSlot(sampleRate);
    this.detune = new EnvelopeSlot(sampleRate);
    this.pan = new EnvelopeSlot(sampleRate);
    // Not applied by the voice: rendered to a control output for the voice's filter.
    this.filter = new EnvelopeSlot(sampleRate);
    this.loopEnd = new EnvelopeSlot(sampleRate);
    this.#envelopeSlots = [this.gain, this.detune, this.pan, this.filter, this.loopEnd];
    this.pendingReleaseFrame = null;
    this.tuningMultiplier = 1;
  }

  /**
   * A new shape's values apply now: the running segment re-aims and a held sustain is
   * smoothed to it. Its times take effect at the next point; a running note keeps its trigger.
   */
  set(target, config) {
    if (!ENVELOPE_TARGETS.includes(target))
      throw new RangeError(`Unknown envelope target ${target}`);
    const slot = this[target];
    slot.config = config ?? null;
    slot.envelope.shape = config?.shape ?? null;
    slot.envelope.retarget();
  }

  /** Starts every active envelope on the next advance(); `tuningMultiplier` drives playbackRateSync. */
  trigger(tuningMultiplier = 1) {
    this.tuningMultiplier = tuningMultiplier;
    this.pendingReleaseFrame = null;
    // Inactive slots keep the trigger pending, so one enabled later in the note starts fresh.
    for (const slot of this.#envelopeSlots) slot.triggerPending = true;
  }

  release(frame) {
    this.pendingReleaseFrame = frame;
  }

  get releasing() {
    return this.pendingReleaseFrame !== null || this.gain.envelope.released;
  }

  /** The gain envelope has played out, so the note can end. */
  get gainDone() {
    return this.gain.active && this.gain.envelope.done;
  }

  /**
   * Advances every active envelope by one output frame. `loopRegion` is the last loop region
   * (null before the note's first), `loopWrapped` true on the frame after a wrap.
   * `playheadRate` is the playhead's source samples per output frame (1 under period stretch).
   * `inLoop` is the voice's previous-frame state: loop on and the playhead in or past the
   * loop. Only the loopEnd envelope waits for it.
   */
  advance(frame, playheadRate, loopEnabled, loopWrapped, loopRegion, bufferLength, inLoop) {
    const released = this.pendingReleaseFrame !== null && frame >= this.pendingReleaseFrame;
    if (released) this.pendingReleaseFrame = null;

    for (const slot of this.#envelopeSlots) {
      if (!slot.active) continue;
      const { envelope, config } = slot;
      // Loop sync fits the full buffer to one sample loop, restarting at each wrap.
      const loopSync =
        config.loopSync &&
        loopEnabled &&
        config.shape.mode.type === 'loop' &&
        !released &&
        (slot.triggerPending || !envelope.released);
      const restart = slot.triggerPending || (loopWrapped && loopSync);

      // The loopEnd envelope starts when the playhead enters the loop; a note-off ends the wait.
      // `inLoop` is from the previous sample, so a loop turned off since then still waits.
      const awaitingLoopEntry =
        slot === this.loopEnd && slot.triggerPending && (!loopEnabled || !inLoop) && !released;
      // Loop sync needs the loop region's length, known one sample after the note starts.
      const awaitingLoopLength = restart && loopSync && !loopRegion;

      if (awaitingLoopEntry || awaitingLoopLength) {
        // Hold the opening value meanwhile.
        slot.smoothed = config.shape.points[0].value;
      } else {
        // Each new segment uses current timing. Loop sync follows the playhead;
        // playbackRateSync follows the note's tuning multiplier.
        // shortcut: fast rate changes within a segment are corrected at the next wrap;
        // fractional envelope progress would be needed for continuous tracking.
        envelope.timeScale =
          (config.timeScale ?? 1) *
          (loopSync && loopRegion.length > 0
            ? (bufferLength * playheadRate) / loopRegion.length
            : config.playbackRateSync
              ? Math.abs(this.tuningMultiplier)
              : 1);
        if (restart) {
          // A new note starts on the shape; only loop-sync smooths on from the old value.
          if (slot.triggerPending) slot.smoothed = config.shape.points[0].value;
          slot.triggerPending = false;
          envelope.trigger();
        }
        // A trigger clears release state, so an already-due note-off must follow it.
        if (released) envelope.release();
        slot.smoothed = onePoleSmooth(slot.smoothed, envelope.next(), this.#smoothingCoefficient);
      }
      slot.value = (config.base ?? 0) + (config.depth ?? 1) * slot.smoothed;
    }
  }
}
