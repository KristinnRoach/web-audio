---
'@kidlib/web-audio': patch
---

A shorter pitch loop length that glides (`loopLengthGlide` above 0) is now heard from the next loop cycle, like a longer one, instead of shrinking the current cycle while it glides. Trim, the `loopEnd` envelope and length steps (`loopLengthGlide` 0) still shorten the current cycle at once.
