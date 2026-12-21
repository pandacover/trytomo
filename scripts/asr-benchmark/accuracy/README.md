# App recognition and unwanted starts · 21 December 2026

**Keep real launches behind the committed turn.** The combined approach improved recognition on the original examples, but every approach tied on complete transcripts for the 32 new recordings. The combined rule still showed an unwanted app on 11 of 40 challenge clips. It withdrew all 11 in simulation. A real app can keep running or change state after it loses focus.

[Protocol and reproduction](protocol.md) · [Paced traces](results.json) · [Single-command data](regression.json) · [Simulation](policy.py) · [Scoring](evaluate.py)

## Matched headless results

Real Moonshine Tiny int8 inference on Windows, two synthetic Piper voices, no desktop or microphone. The control is the [earlier 400 ms linked experiment](../incremental/README.md), which accepts an app followed by “and” or “then.” The table assumes **300 ms of simulated preparation** before an app can appear. Speculation starts preparation on a tentative match and requires agreement on the next update plus a link, or a confirming final, before showing it. A later interruption can cancel a pending launch or withdraw a visible one. The other approaches begin preparation when they commit to the action.

| Approach | Exact /80 | Word error | Direct app name in final /40 | Excalidraw in final /16 | Correct early app /40 | Early Excalidraw /16 | Unwanted starts /40 | Still unwanted after recovery /40 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Linked control | 41 | 15.28% | 27 | 7 | 22 | 5 | 11 | 11 |
| Contextual vocabulary | 46 | 13.29% | 30 | 10 | 26 | 8 | 13 | 13 |
| Phonetic matching | 44 | 14.29% | 29 | 9 | 25 | 8 | 12 | 12 |
| Speculation and recovery | 41 | 15.28% | 27 | 7 | 20 | 4 | 8 | 0 |
| All three | 47 | 13.12% | 31 | 11 | 25 | 9 | 11 | 0 |

Exact means normalized whole-request matches. Word error counts insertions, deletions and substitutions over 602 reference words. Direct requests comprise 40 uninterrupted commands including 16 Excalidraw commands. Early means the right app became visible before speech ended, remained selected and was the only visible app. The separate 40 challenge clips include 12 corrections, 12 cancellations or interruptions and 16 other controls. Every visible start inconsistent with the eventual target counts, even when the user requested that app initially. This deliberately high frequency of corrections does not estimate the everyday rate.

- The combined rule had 29 clean direct hits including final fallbacks. In 25 it showed the app before speech ended, with a median 671 ms to spare. Only 20 of those 25 also had the entire final transcript right. Median time from app-name end to visibility was 540 ms over the 29 clean hits. The control had 27 clean hits and a 770 ms median over its own successes.
- No direct request showed a different app. None of the 16 other controls triggered a visible launch, including Excel confusables, Excalibur, dictation, negation and a qualified request. No duplicate visible launches or extra final Excalidraw mentions occurred. Hidden preparation was less reliable. On three direct requests the combined rule began preparing the wrong app. Background preparation should stay local and free of external effects.
- The strongest **exploratory pair** for reducing mistakes while preserving early responses was phonetics plus speculation with the original decoder. It achieved 24 early hits and eight unwanted starts, with 44 exact transcripts. It withdrew all eight, taking as long as 2.32 seconds after a correction cue. Context plus speculation achieved 22 early hits and ten unwanted starts. Context plus phonetics without recovery achieved 26 early hits and 13 unwanted starts. These pairwise checks reuse the same predictions and need independent confirmation.
- With the combined rule restricted to **preparation until final confirmation**, unwanted visible starts fell to zero on this sample and clean direct hits remained at 29. No app appeared during speech. This policy still missed requests and the background work could have side effects if implemented as actual launches.

## Did it generalize?

| Synthetic set | Control exact | Context exact | Phonetic exact | Speculation exact | Combined exact | Control → combined Excalidraw |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Prior 48 | 23 | 28 | 26 | 23 | 29 | 3 → 7 of 8 |
| New 32 | 18 | 18 | 18 | 18 | 18 | 4 → 4 of 8 |
| Separate 142 single commands, finals only | 94 | 95 | 94 | 94 | 95 | 5 → 6 of 16 |

The [new scripts](phrases.json) used the same voices but different wording. Each approach got 11 of the 16 direct app names in final text. Combined showed the right app early on 10 of 16 versus nine for the control, with three versus four unwanted starts on the other 16 clips. The original 48 informed this experiment. The short new set, same two voices and a single timing pass limit the result.

On the [142 original commands](../report.md), context fixed the US “Open Excalidraw in Chrome.” It was the only normalized final change. Word error fell from 11.85% to 11.60%. All four recognition variants retained both isolated stops, missed both isolated pauses and introduced no unexpected built-in terms. This separate unpaced check tested transcription only.

## What the speaker would notice

On “Open Excalidraw and draw a cat for me,” the combined rule first prepared Excel on the US voice. It discarded that guess, then would have shown Excalidraw at 1,701 ms, 599 ms before speech ended. For the GB voice it only recovered Excalidraw on the final, with simulated visibility at 3,095 ms, about a second after speech ended. Both finals still said “cap.”

The combined rule showed the original destination on four correction clips and seven interruption clips. It withdrew those 11 a median 203 ms after the end of the spoken cue, with an 810 ms maximum. Their median time visible was 1,150 ms. One start even occurred after the cue ended when Tiny heard “stop” as “stock” until the final. The rule detected a matching interruption or revision on 23 of 24 clips. The missed “pause” sounded like “Pools” in the transcript. No app had been shown in that case. For nine of 12 corrections only the right destination remained at the end, including five with no earlier wrong launch. The control finished cleanly on three.

Withdrawal here means an in-memory record of a requested cancellation or focus restore. It assumes instant success. A visible misfire may still interrupt the user. Timing begins at the estimated end of the cue, which can follow the first matching partial. The [protocol](protocol.md) details the alignment uncertainty.

## Speed and resource use

| Decoder with both parsers | CPU during replay | Silent CPU | Peak MB | Load / startup ms | Added final median / p95 ms | Speech end to final median / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Static | 1.156% | 0.205% | 227.0 | 742 / 1,514 | 97 / 127 | 733 / 784 |
| Context | 1.595% | 0.000% | 226.7 | 743 / 1,590 | 140 / 191 | 767 / 834 |

Both passes met the working targets of under 3% average whole-machine CPU, 500 MB peak working set and 300 ms p95 processing after the endpoint. Neither promises a correct visible action within 300 ms of the app name. Each used 416 additional prefix decodes over about 303 seconds plus a separate 10 seconds of silence. CPU granularity can produce a zero. These are shared process costs including both parsing paths, on a Ryzen 7 7435HS with 16 logical processors. System load and clock speeds were uncontrolled. Matcher p95 cost was at most 1.1 ms. A separate [Windows microbenchmark](overhead.py) measured roughly 5–14 CPU microseconds per update to replay the policy logic. Actual app and desktop costs are unknown.

| Simulated preparation | Control early /40 | Context | Phonetic | Speculation | Combined |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 ms | 23 | 28 | 26 | 20 | 25 |
| 150 ms | 22 | 27 | 25 | 20 | 25 |
| 300 ms | 22 | 26 | 25 | 20 | 25 |
| 600 ms | 21 | 24 | 22 | 20 | 25 |

Unwanted start counts did not change across these delays. In the combined rule, preparation already had a head start and no additional display cost was modeled. A real foreground transition and rendering would use more time. No Tomo behavior or settings changed.
