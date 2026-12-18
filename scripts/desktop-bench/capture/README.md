# Archived capture timing measurements

These results come from the retired X11 benchmark on Debian 13 with Xvfb 21.1.16 and python3-xlib 0.33. They describe the original experiment only. Windows uses a different capture mechanism.

## Results

[Raw results](results.json) contain 10 pairs per scenario, 60 trials and 90 full-frame reads. Times are median milliseconds after dispatching a click, including the read. Stale counts refer to first reads. All trials yielded a usable frame within two reads.

| Transition | Strategy | First read | Stale | First usable |
|---|---|---:|---:|---:|
| Ready at 25 ms | Fixed | 152.7 | 0/10 | 152.7 |
| | XDamage | 60.7 | 0/10 | 60.7 |
| Ready at 240 ms | Fixed | 153.1 | 10/10 | 306.9 |
| | XDamage | 275.9 | 0/10 | 275.9 |
| Loading at 20 ms, ready at 240 ms | Fixed | 152.8 | 10/10 | 306.2 |
| | XDamage | 55.3 | 10/10 | 275.6 |

XDamage reduced the wait for fast redraws and avoided an idle frame on the slow single redraw. Both strategies caught the loading frame in every two-stage trial. A period of visual stability can happen before the task finishes.

## Method and limits

A synthetic full-screen X11 window receives an XTest click and paints solid colors from an independent thread. A second X11 client reads the entire 640×360 root image using GetImage. Each pair uses identical transitions with the starting strategy alternating between pairs.

* Fixed waits 150 ms before each read.
* XDamage waits for a generic redraw followed by 32 ms without further redraws, capped at 500 ms per attempt. The harness fails if a scheduled redraw produces no notification. No app readiness signal is used.
* A fixture-specific verifier compares every pixel to the expected final color. On a stale read it repeats the same strategy, up to four total attempts. The first usable metric includes this retry policy. Real applications would need their own verification logic.

All times use a monotonic clock from just before flushing the XTest request. Each row records paint acknowledgements, event reception times for XDamage, read starts and ends, and observed state. The two X clients can receive events and paint acknowledgements in either order. No images are saved. Only the final run is included. An initial test hit the timeout because Python Xlib clones event classes. Matching the registered event code fixed detection, and all 40 XDamage captures in the recorded run have notifications.

This measures local X11 rendering and raw capture on a quiet virtual display. It excludes desktop background activity, a compositor, image encoding, network transfer and model time. The programmed transitions and color verifier limit generalization to other applications.
