import { DEFAULT_ROOT_MIDI_NOTE } from '@/utils/music-theory/utils/core-utils.ts';
import { keytrackSemitones } from '@/worklets/shared/dsp/keytrack.js';
import { VoiceAllocator } from './voice-allocator.js';

// Time constant for retunes after a setting change, so they don't click.
const RETUNE_GLIDE_SECONDS = 0.001;

/**
 * One voice slot as the allocator sees it. Every lifecycle command goes
 * through here, from the pool or straight from the voice's node, so `state`
 * is true on the audio thread at the moment a note event is decided.
 */
class VoiceSlot {
  state = 'AVAILABLE';
  midiNote = null;
  triggerTimestamp = -1;

  /** `postMessage` reaches this voice's node. */
  constructor(voice, postMessage) {
    this.voice = voice;
    this.postMessage = postMessage;
  }

  get isInPitchLoop() {
    return this.state === 'PLAYING' && this.voice.loopEnabled && this.voice.isInPitchLoop;
  }

  start(triggerId, timestamp, midiNote, options = {}) {
    this.state = 'PLAYING';
    this.midiNote = midiNote ?? null;
    this.triggerTimestamp = timestamp ?? 0;
    this.voice.start(triggerId, timestamp, options);
  }

  release(timestamp) {
    if (this.state === 'PLAYING') this.state = 'RELEASING';
    this.voice.release(timestamp);
  }

  stop(timestamp) {
    this.markAvailable();
    this.voice.stop(timestamp);
  }

  markAvailable() {
    this.state = 'AVAILABLE';
    this.midiNote = null;
  }
}

/**
 * A player's voice slots on the audio thread. Note events wait in a queue until
 * they are due, so the allocator decides from the slots as they are when the
 * note sounds, not when it was scheduled. Each slot reports what happened to
 * its node (`voice:started`, `voice:retuned`, `voice:releasing`).
 *
 * It also holds the pitch settings and works out every note's tuning MIDI note.
 */
export class VoicePool {
  allocator = new VoiceAllocator();
  /** Semitones added to every played MIDI note. */
  #transposeSemitones = 0;
  /** How far the played MIDI note moves the pitch: 1 tracks fully, 0 plays every note at the transposed root. */
  #pitchKeytrack = 1;
  #queue = [];
  // The played MIDI note a new note glides from, updated as events are applied.
  #glideOriginMidiNote = DEFAULT_ROOT_MIDI_NOTE;

  addVoice(voice, { postMessage }) {
    const slot = new VoiceSlot(voice, postMessage);
    this.allocator.voiceSlots.push(slot);
    return slot;
  }

  /** `pool:noteOn`, `pool:noteOff` or `pool:allNotesOff`, each with a `timestamp` in seconds. */
  schedule(event) {
    if (event.type === 'pool:allNotesOff') {
      // Takes notes that have not sounded yet with it.
      this.#queue.length = 0;
      for (const slot of this.allocator.voiceSlots) {
        if (slot.state === 'PLAYING') this.#release(slot, event.timestamp);
      }
      return;
    }
    // Insert after equal timestamps, preserving post order without re-sorting the
    // entire queue for every message in a scheduled burst on the audio thread.
    let low = 0;
    let high = this.#queue.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#queue[middle].timestamp <= event.timestamp) low = middle + 1;
      else high = middle;
    }
    this.#queue.push(event);
    for (let index = this.#queue.length - 1; index > low; index--) {
      this.#queue[index] = this.#queue[index - 1];
    }
    this.#queue[low] = event;
  }

  /** The MIDI note a voice plays the source at: the transposed root plus the keytracked played MIDI note. */
  #tuningMidiNote(midiNote) {
    return (
      DEFAULT_ROOT_MIDI_NOTE +
      this.#transposeSemitones +
      keytrackSemitones(midiNote, this.#pitchKeytrack)
    );
  }

  /** The played MIDI note plus transpose, used by pitch-following voice effects (feedback, AM). */
  #transposedMidiNote(midiNote) {
    return midiNote + this.#transposeSemitones;
  }

  /** `voice.start` options for a played MIDI note. `glideFromMidiNote` is a played MIDI note, or null. */
  startOptions({ midiNote, velocity, glideTime, glideFromMidiNote }) {
    const playedMidiNote = midiNote ?? DEFAULT_ROOT_MIDI_NOTE;
    const glides = glideTime > 0 && glideFromMidiNote != null;
    return {
      velocity,
      // A start without a MIDI note (voice tests) plays the sample at its own pitch.
      tuningMidiNote: this.#tuningMidiNote(playedMidiNote),
      transposedMidiNote: this.#transposedMidiNote(playedMidiNote),
      ...(glides && {
        glideFromTuningMidiNote: this.#tuningMidiNote(glideFromMidiNote),
        glideFromTransposedMidiNote: this.#transposedMidiNote(glideFromMidiNote),
        glideSeconds: glideTime,
      }),
    };
  }

  /** Retunes every slot that has a note, at `time`. */
  setTransposeSemitones(semitones, time) {
    if (this.#transposeSemitones === semitones) return;
    this.#transposeSemitones = semitones;
    this.#retuneAll(time, true);
  }

  /** Retunes every slot that has a note, at `time`. */
  setPitchKeytrack(depth, time) {
    if (this.#pitchKeytrack === depth) return;
    this.#pitchKeytrack = depth;
    this.#retuneAll(time, false);
  }

  #retuneAll(timestamp, updateTransposed) {
    for (const slot of this.allocator.voiceSlots) {
      if (slot.midiNote !== null) {
        slot.voice.setTuningMidiNote(
          timestamp,
          this.#tuningMidiNote(slot.midiNote),
          RETUNE_GLIDE_SECONDS,
        );
        if (updateTransposed) {
          slot.voice.setTransposedMidiNote?.(
            timestamp,
            this.#transposedMidiNote(slot.midiNote),
            RETUNE_GLIDE_SECONDS,
          );
        }
      }
    }
  }

  /** Applies every event due before `blockEndTime`. Call at the top of each render block. */
  advance(blockEndTime) {
    while (this.#queue.length && this.#queue[0].timestamp < blockEndTime)
      this.#apply(this.#queue.shift());
  }

  #apply(event) {
    const { timestamp, midiNote } = event;

    if (event.type === 'pool:noteOff') {
      for (const action of this.allocator.noteOff(midiNote)) {
        if (action.type === 'release') this.#release(action.voice, timestamp);
        else
          this.#retune(
            action.voice,
            { midiNote: action.midiNote, timestamp },
            action.glideTime,
            true,
          );
      }
      return;
    }

    const glideFromMidiNote = this.#glideOriginMidiNote;
    this.#glideOriginMidiNote = midiNote;
    const decision = this.allocator.noteOn(midiNote, event.glideTime);
    if (!decision) return;
    const { glideTime } = decision;

    for (const { type, voice: slot } of decision.actions) {
      // ponytail: the start that follows replaces the stolen note from the top of this
      // block, up to one block (~3 ms) before `timestamp`. Exact once the voice can
      // hold a pending note while the old one plays out.
      if (type === 'steal') slot.stop(timestamp);
      else if (type === 'release') this.#release(slot, timestamp);
      else {
        if (type === 'retune') this.#retune(slot, event, glideTime, false);
        else this.#start(slot, event, glideTime, glideFromMidiNote);
        decision.commit();
      }
    }
  }

  #start(slot, event, glideTime, glideFromMidiNote) {
    const { triggerId, timestamp, midiNote, velocity } = event;
    if (glideTime <= 0) glideFromMidiNote = null;
    // Posted before the voice starts, so the node knows the note before its first report.
    slot.postMessage({
      type: 'voice:started',
      triggerId,
      midiNote,
      velocity,
      timestamp,
      glideTime,
      glideFromMidiNote,
    });
    const options = this.startOptions({ midiNote, velocity, glideTime, glideFromMidiNote });
    slot.start(triggerId, timestamp, midiNote, options);
  }

  /** `fallback`: a note-off returned the slot to an earlier held note. */
  #retune(slot, { midiNote, timestamp }, glideTime, fallback) {
    slot.midiNote = midiNote;
    if (fallback) this.#glideOriginMidiNote = midiNote;
    slot.voice.setTuningMidiNote(timestamp, this.#tuningMidiNote(midiNote), glideTime);
    slot.voice.setTransposedMidiNote?.(timestamp, this.#transposedMidiNote(midiNote), glideTime);
    slot.postMessage({
      type: 'voice:retuned',
      midiNote,
      timestamp,
      glideTime,
    });
  }

  #release(slot, timestamp) {
    slot.postMessage({ type: 'voice:releasing' });
    slot.release(timestamp);
  }
}
