# Modulation model

How audio-thread sources change a voice's params. Covers keytracking and randomness; envelopes, LFOs and routing come later.

## The rule

Each modulatable param (a **target**) has a mapping. Each source contributes `depth · sourceValue` as an offset in the target's domain. Offsets add, then the target converts back and clamps and rounds once:

```text
result = fromDomain(toDomain(value) + Σ depth · sourceValue)
```

- **Linear** (MIDI note, gain, pan, position): offsets add in target units.
- **Exponential** (frequency, rate, length, duration): offsets are in octaves; `+1` doubles the value.

`depth` has no universal unit: its meaning depends on the source and the target's mapping.

## Keytracking

The source is the played MIDI note relative to a root note, fractional during glide. Raw MIDI note numbers are never added as offsets.

- **Exponential:** offset `depth · (midiNote - rootMidiNote) / 12`. Depth 1 doubles the value per octave.
- **Linear:** offset `depth · (midiNote - rootMidiNote)`. Depth is target units per semitone.

Depth 1 is full tracking on both mappings, 0 leaves the value fixed and -1 inverts. Example: a 1000 Hz cutoff at root 60 and exponential depth 1 becomes 2000 Hz at MIDI note 72.

Glide moves the MIDI note itself, so targets that keytrack the same MIDI note glide together. Loop keytrack is the exception for now: it derives its MIDI note from the read rate, which includes `playbackRate`, detune and the pitch envelope.

## Randomness

The source is a bipolar random value in `[-1, 1]`, rolled on an event and held until the next roll. The event is what distinguishes uses: once per note, at each loop wrap or turn, or once per spawned grain. Smoothing a held value so a new roll doesn't click (for example pan) belongs to the target.

## Target rules

Rules that belong to a target stay with it. A pitch loop's length is its pitch, so it ignores loop keytrack.
