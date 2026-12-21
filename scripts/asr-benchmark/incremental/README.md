# Can Tomo choose the first app while the user is speaking?

**Use early recognition for a tentative preview. Keep automatic launches behind the current commit rule.** Reusing the current Tiny worker every 400 ms with a local parser made the correct first decision during speech on 14 of 24 uninterrupted requests. It also selected an app the speaker ultimately did not want on 7 of 24 deliberately difficult requests. The final-only control made one such mistake. No applications were opened.

[Protocol and reproduction](protocol.md) · [Raw events](results.json) · [Scorer](analyze.py) · [Prior streaming comparison](../streaming.md)

## “Open Excalidraw and draw a cat for me”

On the US synthetic voice, the name ended around 1,161 ms and the sentence ended around 2,300 ms. With 400 ms checks, the first transcript was “Open Excalibur.” The parser ignored it. At 1,375 ms it saw “Open Excalidraw and.” That gave a **214 ms decision delay and 925 ms left for a visible effect**. A second matching update came at 1,695 ms. The final-only control chose Excalidraw at 2,999 ms.

The 400 ms pass heard “cat” at 2,230 ms and revised it to “cap” in the final. The GB synthetic voice never produced the correct app name on this request. Both final transcripts got the object wrong. An early correct app decision cannot establish that Tomo would draw the right thing.

Across the eight uninterrupted Excalidraw clips, the 400 ms pass produced the exact name before speech ended in all four US clips and none of the GB clips. One of those four started “Long to Excalidraw,” which lacked a recognized launch verb. The other three yielded early decisions. Only three finals contained the name. This is a substantial recognition problem even with the built-in term.

## First action

The 24 uninterrupted requests cover 12 scripts in two voices. Each asks for a specific app followed by another instruction. The three rules share the same prefix decodes at each cadence. **Eager** accepts a known app after a launch verb. **Linked** waits for “and” or “then” after it. **Stable** also requires the same app in the preceding update. All rules fall back to the final and suppress duplicate opens.

A clean hit requires exactly one launch decision for the right target at or after its estimated name boundary. Early means a clean hit before speech ends. Fast means early and less than 300 ms after the name. The +150 and +300 columns allow that many additional milliseconds between decision and first visible effect. Those are scenarios, with actual launch and rendering cost unknown. Exact counts early hits where the entire final transcript also matched. Delay and lead are medians **only among early hits**, measured from name end to decision and from decision to speech end respectively.

| Check and rule | Clean /24 | Early /24 | Fast /24 | +150 | +300 | Exact | Early Excalidraw /8 | Delay ms | Lead ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Final only | 15 | 0 | 0 | 0 | 0 | 0 | 0 | – | – |
| 400 eager | 13 | 11 | 8 | 11 | 11 | 7 | 3 | 214 | 967 |
| 400 linked | 16 | 14 | 3 | 13 | 13 | 10 | 3 | 462 | 858 |
| 400 stable | 15 | 12 | 0 | 12 | 12 | 10 | 2 | 566 | 666 |
| 800 eager | 13 | 11 | 5 | 11 | 11 | 7 | 3 | 436 | 888 |
| 800 linked | 16 | 14 | 0 | 13 | 11 | 10 | 3 | 813 | 647 |
| 800 stable | 16 | 9 | 0 | 7 | 5 | 7 | 1 | 869 | 360 |

On the 15 direct requests where both the control and the 400 ms linked rule chose correctly, checking early saved a median **1,548 ms** per request. Including the fallbacks, the median delay after the name fell from 2,065 ms for the 15 control hits to 517 ms for the 16 linked hits. The latter numbers describe different sets of successes. Only 3 of 24 linked decisions fell within 300 ms of the name. The 300 ms target for final inference is a different measurement.

On the US cat example, checking every 800 ms delayed the linked decision until 1,669 ms, 508 ms after the name. The second match came at 2,496 ms, already 196 ms past speech end. Checking more often can also interrupt a streak of matching updates when an intervening transcript loses the name.

## Failure cases

The challenge set contains eight corrections, eight cancellations or interruptions, and eight other controls. These last eight cover negation, dictation, a qualified destination (“in Chrome,” so no bare launch) and “Excalibur.” A correction is clean only if the corrected destination is the sole app selected. An unwanted start is any clip with a launch inconsistent with the eventual request, including an initially reasonable launch the user later retracts. The challenge set deliberately overrepresents those situations. Its rate cannot predict how often this happens in daily use.

The first two columns after the rule refer to the 24 uninterrupted requests. A miss means no decision for the requested app. A premature guess selected the correct app before the estimated name boundary and earns no credit. Small differences near that boundary are sensitive to alignment error.

| Check and rule | Missed /24 | Premature /24 | Clean corrections /8 | Wrong on corrections /8 | Started despite retraction /8 | Other false starts /8 | Unwanted /24 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Final only | 9 | 0 | 3 | 1 | 0 | 0 | 1 |
| 400 eager | 7 | 4 | 1 | 5 | 6 | 0 | 11 |
| 400 linked | 8 | 0 | 2 | 3 | 4 | 0 | 7 |
| 400 stable | 9 | 0 | 2 | 3 | 3 | 0 | 6 |
| 800 eager | 7 | 4 | 1 | 5 | 6 | 0 | 11 |
| 800 linked | 8 | 0 | 2 | 3 | 4 | 0 | 7 |
| 800 stable | 8 | 0 | 3 | 1 | 3 | 0 | 4 |

The GB “Open Figma and draw a cat, no, open Canva instead” triggered the 400 ms stable rule at 1,680 ms. The corrected name ended at 2,659 ms. The final selected Canva, too. Requiring agreement can filter transient speech errors, but the speaker can still change their mind. For “Launch Slack … pause,” both voices triggered the stable rule before the final “pause” appeared. The final-only error was a US correction where Tiny heard “wait” as “weight” and the parser retained Chrome instead of Slack.

## Windows CPU and final transcription

One paced pass per cadence using the same 48 synthetic clips and unmodified Tiny int8 recognizer. CPU is the worker's share of the whole 16-thread machine. RAM is peak working set. Load and startup are process-cold measurements. Added latency starts at the frame that triggers the final decode. End-to-final also includes endpointing, which took 635 ms median and 680 ms p95. Times are in milliseconds.

| Interval | Extra decodes | Silent CPU | Replay CPU | Peak MB | Load / startup | Added median / p95 | End-to-final median / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Final only | 0 | 0.0% | 0.327% | 224.4 | 1071 / 2704 | 99 / 143 | 736 / 795 |
| 400 ms | 248 | 0.029% | 1.104% | 224.8 | 1054 / 1864 | 100 / 128 | 736 / 789 |
| 800 ms | 138 | 0.02% | 0.691% | 225.6 | 1042 / 1817 | 98 / 128 | 734 / 788 |

All three met the worker resource targets. Each replay lasted about 183 seconds plus a separate 10 seconds of silence. The 400 ms cadence added 248 prefix decodes at 73 ms median and 113 ms p95. The 800 ms cadence added 138 at 67 ms median and 108 ms p95. Neither cadence changed any final transcript or split a turn. All 48 finals per pass arrived within 300 ms of the endpoint. No rule issued duplicate launches, and no silence trial produced a decision.

Every pass matched 23 of 48 complete requests after lowercasing, removing punctuation except internal apostrophes, normalizing “don't” to “do not” and splitting into words. Word error rate was 14.32% (53 substitutions, insertions and deletions in total over 370 reference words). The same 16 of 24 direct requests contained the exact target name in final text. The control accepted 15 because “Launched Slack” lacked an allowed verb.

## Recommendation and limits

The 400 ms linked rule is the strongest candidate for **tentative feedback**. Relative to 800 ms it bought about 351 ms in median delay among early hits for 0.41 percentage points of CPU. Even after allowing 300 ms for display, 13 of 24 direct requests had time for feedback. Requiring a second match every 800 ms reduced unwanted starts to four and left only five direct requests with that much time. A preview could show the proposed app while continuing to listen, clear on correction and leave focus untouched. Acting on the proposal still needs the normal authorization and commit checks.

This is a small, constructed stress test on two synthetic voices and one PC, with a limited parser designed for these kinds of commands. The benchmark compares mock decisions on real local transcripts. It cannot establish microphone accuracy, natural correction frequency, performance under load, launch time, or whether a user perceives the result as fast. There was no desktop access, model planning, playback, capture or product configuration change. The 300 ms final-processing budget does not guarantee a correct action within 300 ms of naming an app.
