# Grid reaction test

Open [index.html](index.html) in a browser. This standalone file works offline. On macOS, from the repository root, run `open -a Dia scripts/desktop-bench/grid/index.html`. Leave the page on **Ready** so Tomo can start the clock itself.

> Use Spotlight to switch to Dia. Start the grid test and click each blue cell as fast as possible until time’s up. Report hits, misses and average reaction time.

This local benchmark follows the 16 × 16 grid, 60-second round and visible metrics in the [Skydive evaluation video](https://openai.com/index/meet-skydive/). The video shows three runs side by side. This page runs one at a time. The board is up to 560 CSS pixels wide. Keep the browser size and zoom consistent between trials.

## Scoring choices

The demo does not specify the exact timing code or target distribution. This implementation uses the following rules.

- The first target starts the clock. Each hit moves the target to a uniformly random different cell on the next animation frame. A wrong cell counts as a miss and leaves the target and its clock unchanged. Clicks outside the grid are ignored.
- Reaction time runs from the animation frame that sets the target to the browser’s click timestamp. This approximates display time. Only hits contribute to the mean, including time spent correcting misses. A target left unfinished at 60 seconds contributes no sample.
- Clicks per minute counts successful clicks divided by elapsed minutes. At the end it equals hits. A delayed timer callback cannot extend the scoring window. Switching away does not pause the clock.

**Download JSON** saves the summary and each grid click. Times are milliseconds from the first target. Cell indices run from 0 at the top left to 255 at the bottom right, in row order. Download before starting another round or closing the page.
