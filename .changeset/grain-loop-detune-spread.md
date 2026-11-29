---
'@kidlib/web-audio': minor
---

Add experimental spawned grain controls, which may be renamed or removed after listening tests: `setGrainLoop()` / `grainLoop` (off by default; on, a spawned grain that starts while the voice loops wraps or turns inside that loop window, with a short fade at each edge that reads past it, as the playhead's loop fades do), `setGrainDetune()` / `grainDetune` (0–50 cents, default 12) and `setGrainSpread()` / `grainSpread` (0–1 pan, default 0.7), replacing the fixed ±12 cents and ±0.7 pan. With grain loop on, `voice:grains` `start` is still the spawn position, so a start-to-position span can cross the loop window.
