---
'@kidlib/web-audio': minor
---

SamplePlayer now fades out at the trim end of a one-shot and sends `voice:ended` after the fade. Pulling the trim boundary inward or shortening a loop can end the active region sooner. Extending the trim leaves the current boundary in place. Turning looping off lets playback reach the loop boundary before continuing to the trim end.
