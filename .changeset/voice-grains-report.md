---
'@kidlib/web-audio': minor
---

With position tracking on, SamplePlayer emits `voice:grains` (`voiceId`, `midiNote`, `grains`: each spawned grain's `position` and spawn `start` as fractions of the sample, window `gain`, `pan` offset and `detuneCents`) at ~60 Hz while a voice has spawned grains, then one empty report.
