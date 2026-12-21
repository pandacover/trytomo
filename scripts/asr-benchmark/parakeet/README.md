# Should a second local recognizer check the final request?

**Keep contextual Moonshine Tiny with beam width 2 as the leading local experiment.** Adding Parakeet fixed the original drawing request, but the benefit did not carry over to complete transcripts on new wording. It also left less than 20 MB of headroom in the 500 MB speech process budget. No production change.

[Protocol, model sources and hashes](protocol.md) · [Selection rule](routing.py) · [Scorer](check.py) · [Earlier beam results](../beam/README.md)

## What changed

Tiny still checks the incoming speech every 400 ms. At the endpoint, both models transcribe the same segment. The rule prefers Parakeet when it identifies a launch followed by “and” or “then.” It can recover the app from two agreeing Tiny updates. Otherwise it uses Tiny. The extra model cannot speed up the first visible action or prevent a premature launch.

On “Open Excalidraw and draw a cat for me,” Tiny heard “cap” in both voices. Parakeet heard “cat” but wrote “Excali Draw” and “Exclaw draw.” Phonetic matching recovered the app. The combined transcript was correct in both native paced trials.

## Accuracy

Each cell gives normalized exact transcripts and word error rate. Lower word error is better. Tiny includes launch vocabulary and beam 2. Parakeet is the int8 TDT 110M transducer with greedy decoding and no hints. Both use the same app-name matcher. The first three sets informed the rule. Only the last set used fresh wording after the rule was fixed. All sets use the same two synthetic voices.

| Synthetic clips | Tiny | Parakeet | Combined | Fixed / lost vs Tiny |
| --- | ---: | ---: | ---: | ---: |
| 80 commands and challenges | 51 · 10.47% | 46 · 9.97% | 57 · 9.30% | 6 / 0 |
| 48 earlier contrasts | 26 · 12.63% | 19 · 12.89% | 31 · 9.54% | 6 / 1 |
| 142 individual commands | 96 · 10.60% | 80 · 13.84% | 96 · 10.60% | 0 / 0 |
| 32 new contrasts | 23 · 6.15% | 19 · 6.92% | 22 · 5.00% | 2 / 3 |

- On the [new contrasts](fresh.json), the combination repaired “sketch a red cat” and “sketch a red cap” in one voice each. It changed “cap” to “cab,” “car” to “card” and “then” to “and” elsewhere. The last error may preserve the intended action. Total word edits fell from 16 to 13 out of 260, while the intended contrast word appeared in 25 vs 26 of 32. This small sample leaves the difference uncertain.
- On those 32 clips both Tiny and the combination parsed 29 of 30 catalog destinations, including 11 of 12 Excalidraw requests. Both abstained on two Excalibur examples. On the original 80, both recovered 33 of 40 direct app names including 12 of 16 Excalidraw requests. On the earlier contrasts, direct Excalidraw recall rose from 14 to 16 of 20.
- On individual commands both still recovered Excalidraw only 5 of 16 times and missed both standalone “pause” controls. Neither introduced a spurious Excalidraw mention or false control across the four sets. These are transcript checks. No actions were executed.

## Windows CPU replay

One sequential pass per configuration on the Ryzen 7 7435HS, Windows x64 Python 3.13.13. Both kept Tiny in memory and ran its partial updates. Each pass covered ten seconds of silence and the same 24 synthetic clips paced over 92 seconds including padding.

| Final decoder | Silence CPU | Speech CPU | Peak working set | Endpoint to final p50 / p95 | Speech end to final p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Parakeet](paced.jsonl) | 0.215% | 2.108% | 471.6 MB | 185 / 253 ms | 814 / 875 ms |
| [Both concurrently](routed.jsonl) | 0.244% | 2.471% | 481.1 MB | 212 / 257 ms | 829 / 901 ms |

CPU is the process share of the whole machine. Latency includes matching. The 300 ms processing target starts when the speech detector declares the endpoint. Waiting for that detector accounts for most of the delay after speech. The earlier Tiny-only timing used a different sample size. This test cannot establish eight-hour resource use, real speech accuracy, or performance during desktop work. There are no metered recognition calls.

The next useful test is whether Tiny recognizes the intended **app, action and object** together across unfamiliar speakers, corrections and cancellations. Score wrong early launches separately. A perfect transcript of an action that starts too late still misses the interaction goal.
