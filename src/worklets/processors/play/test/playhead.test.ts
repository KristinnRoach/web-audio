import { describe, expect, it } from 'vite-plus/test';
import { PlaybackRegion } from '../engine/playback-region.js';
import { EDGE_LOOP, Playhead } from '../engine/playhead.js';

const trimRange = { startSamples: 0, endSamples: 1000 };

describe('Playhead', () => {
  // A shorter loop pulls the edge it travels toward past a frozen playhead.
  it.each([1, -1])(
    'moves a frozen playhead (direction %s) back into a shrunk loop',
    (direction) => {
      const target = new PlaybackRegion();
      target.start = 100;
      target.length = 100;
      const playhead = new Playhead();
      playhead.startNote(trimRange.startSamples, trimRange.endSamples, 150);
      playhead.enterLoop(150, direction, target);
      playhead.pullEndIn(direction, true, trimRange, 30);

      expect(playhead.handleBoundary(direction, 0, true, false, target, trimRange)).toBe(EDGE_LOOP);
      expect(playhead.position).toBe(direction > 0 ? target.start : target.end);
    },
  );
});
