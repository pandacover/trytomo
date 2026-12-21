# Final-only beam search and contextual rescoring · 21 December 2026

[Protocol and commands](protocol.md) · [Traces and N-best lists](results.json) · [Scorer](analyze.py) · [Earlier combined experiment](../accuracy/README.md)

**Take beam 2 forward for final transcription. Keep greedy 400 ms checks for tentative preparation and keep visible actions behind the committed turn.** Beam 2 improved exact transcripts on all three sets within the measured resource budgets. The extra contextual score helped on the familiar requests but raised word error on new pairs. Keep it experimental. Width 4 had the best held-out accuracy and exceeded the latency budget. No method solved the requested drawing example or reached 90% exact.

## “Open Excalidraw and draw a cat for me”

**Every decoder chose “cap” for both voices.** On the US clip, the exact sentence was second at both beam widths and in selective search. The last two partials said “cat for” and “cap for me.” They gave equal support to the two nouns. Both candidates had the same app bonus, so “cap” kept its 0.604 log probability lead. On the GB clip all four width-4 candidates said “cap.” No reranking of that list could recover “cat.”

With beam 2 and 300 ms of simulated preparation, the US voice first prompted a tentative Excel preparation. The simulation discarded it and would have shown Excalidraw 1,667 ms into the clip, **633 ms before speech ended**. The GB prefix never identified Excalidraw. It would have appeared at 3,155 ms, **1,065 ms after speech ended**. Waiting for the final before revealing would have delayed the US result to 3,053 ms. No application actually opened.

## Paired finals on 80 clips

One local English int8 Moonshine Tiny model, the prior launch vocabulary bias and identical greedy prefix checks every 400 ms. A beam keeps several competing token histories alive during the final decode. **Top** uses the highest sequence probability. **Ranked** adds a separate score for a complete app name in a launch request and agreement with recent partials. Greedy has only one choice. Raw is before phonetic correction. All remaining accuracy columns include the same correction as the earlier combined approach. Fixes and losses compare whole transcripts with corrected greedy.

| Final choice | Raw exact /80 | Raw WER | Exact /80 | WER | Fixed / lost | Prior /48 | Follow-up /32 | Direct app /40 | Excalidraw /16 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Greedy, either | 46 | 13.29% | 47 | 13.12% | – | 29 | 18 | 31 | 11 |
| Beam 2 top | 51 | 10.47% | 51 | 10.47% | 5 / 1 | 29 | 22 | 33 | 12 |
| Beam 2 ranked | 52 | 10.30% | 52 | 10.30% | 5 / 0 | 30 | 22 | 33 | 12 |
| Beam 4 top | 50 | 10.80% | 50 | 10.80% | 5 / 2 | 29 | 21 | 33 | 12 |
| Beam 4 ranked | 53 | 10.30% | 53 | 10.30% | 6 / 0 | 31 | 22 | 34 | 12 |
| Selective 2 top | 50 | 10.80% | 50 | 10.80% | 4 / 1 | 29 | 21 | 33 | 12 |
| Selective 2 ranked | 51 | 10.63% | 51 | 10.63% | 4 / 0 | 30 | 21 | 33 | 12 |

Word error rate (WER) counts edits over 602 words. A changed error can affect WER without fixing the sentence. Beam 2 ranked removed 17 word errors relative to greedy. Four of its five whole-request fixes came from the 32 follow-up clips, which had already been studied before this trial. No arm added a spurious Excalidraw mention here.

**What the candidate lists contained.** Even a perfect chooser among the surviving transcripts would fall short of 72/80 (90%). The table counts clips with at least one correct candidate. Unique counts normalize case and punctuation within each clip. Some paths differ only in punctuation or tokenization.

| Search | Distinct normalized / total paths | Exact available raw / corrected | Direct app available /40 | Excalidraw available /16 | Rank changed | Extra exact vs top |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Beam 2 | 119 / 160 | 55 / 55 | 34 | 13 | 2 | 1 |
| Beam 4 | 192 / 320 | 60 / 60 | 36 | 13 | 6 | 3 |
| Selective 2 | 112 / 134 | 54 / 54 | 34 | 13 | 2 | 1 |

Beam 2 rescoring recovered “no, open Canva” from “now open Canva.” The prefix agreement feature alone got the same 52 exact, while the app feature alone got 51. At width 4 each feature alone got 51. Together they recovered “Launch Canva” from “Launch camper” but also preferred “sought” to “solve” when “sort” was available. Four width-4 paths reached the worker's token limit without an end token. The lists are the survivors of bounded search, not an exhaustive search of what the model could say.

## Held-out wording and confusable alternatives

The [48 new clips](pairs.json) cross two synthetic voices with 12 minimal pairs. Each pair changes one word while keeping both alternatives plausible. This unpaced check tests new wording with familiar voices. No prompts or pair labels informed ranking. “Both” requires the correct contrasting word on both sides for one voice. WER uses 388 reference words. All columns after raw exact include phonetic matching.

| Final choice | Raw exact | Exact /48 | WER | Fixed / lost vs greedy | App /44 | Excalidraw /20 | Cat /8 | Cap /8 | Other noun /16 | App contrast /16 | Both /24 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Greedy | 23 | 24 | 15.98% | – | 29 | 13 | 6 | 7 | 12 | 9 | 12 |
| Beam 2 top | 26 | 26 | 12.63% | 2 / 0 | 32 | 14 | 7 | 7 | 12 | 10 | 13 |
| Beam 2 ranked | 25 | 26 | 13.14% | 2 / 0 | 32 | 14 | 6 | 7 | 12 | 10 | 12 |
| Beam 4 top | 29 | 29 | 9.79% | 5 / 0 | 34 | 15 | 7 | 7 | 13 | 11 | 15 |
| Beam 4 ranked | 28 | 29 | 10.57% | 5 / 0 | 33 | 15 | 6 | 7 | 13 | 10 | 14 |
| Selective 2 top | 26 | 26 | 12.63% | 2 / 0 | 32 | 14 | 7 | 7 | 12 | 10 | 13 |
| Selective 2 ranked | 25 | 26 | 13.14% | 2 / 0 | 32 | 14 | 6 | 7 | 12 | 10 | 12 |

Every beam list contained the intended noun on all 16 cat/cap clips. The top path missed one of each. Rescoring lost another cat on “Start Excalidraw then sketch a small cat” when an earlier error favored “sketches more cats.” It made up the exact count by changing “homepage” to “home page” on a Canvas request. This is a scoring gain with little practical benefit. All methods misparsed one GB FigJam request as Figma. None selected a catalog destination for the four Canvas or Excalibur requests.

A perfect selector could recover 30/48 corrected transcripts with either width-2 search and 35/48 with width 4. As a diagnostic, the app feature alone got 30/48 at width 4 and the prefix feature alone got 28/48. This small check cannot establish the best scoring rule. It shows why the ranking gains on familiar commands need independent confirmation.

## What happens while speaking

The matched runs reproduced all 416 earlier contextual prefix texts and frames. The width-1 implementation reproduced all 80 greedy finals. Every method produced 25 clean early hits including nine of 16 Excalidraw requests. Only 20 of the 25 had a fully correct final. Hidden preparation picked the wrong app on three direct requests. No wrong app became visible on a direct request or on the 16 negative controls. These numbers assume instantaneous withdrawal and 300 ms of preparation in memory.

| Ranked choice | Clean direct incl. fallback /40 | Corrected destination retained /12 | Unwanted visible /40 | Withdrawn | Withdrawal median / max ms | Unwanted if waiting for final |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Greedy | 29 | 9 | 11 | 11 | 152 / 741 | 0 |
| Beam 2 | 32 | 10 | 11 | 11 | 152 / 806 | 0 |
| Beam 4 | 33 | 11 | 12 | 11 | 152 / 955 | 1 |
| Selective 2 | 32 | 10 | 11 | 11 | 169 / 761 | 0 |

Beam 2 showed the right app a median 679 ms before speech ended on early hits. Its 11 unwanted starts included four later revisions and seven interruptions. They remained visible a median 1,136 ms before simulated withdrawal. Waiting for final confirmation retained the 32 clean direct hits but eliminated all early visibility. The challenge mix deliberately overrepresents corrections and interruptions.

All methods detected 23 of 24 revision or interruption cues with no false cues on the direct requests. All missed the GB “pause” after “draw a star.” At width 4 the final “Open Excalidraw and draw star pools” passed the launch parser and survived even the wait-for-final rule. Beam 2 heard “Open Excalidraw In Draw Style Pools.” Its qualifier prevented a launch by accident. Real cancellation and recovery remain untested.

## Native Windows costs

Each fresh process ran a separate ten seconds of silence and about 303 seconds of paced synthetic replay. CPU is the process share of 16 logical processors. Peak is decimal MB of working set. Times are ms. The measured path includes ranking, parsing and correction. Top and ranked share the same inference and timing trace. Ranking itself took under 0.33 ms per final in these runs.

| Decoder | CPU | Silent CPU | Peak MB | Load / startup | Prefix p95 | Added median / p95 | Speech end to final median / p95 | ≥300 ms added /80 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Greedy | 1.148% | 0.078% | 226.0 | 755 / 1,659 | 106 | 94.4 / 124.5 | 731 / 783 | 0 |
| Beam 2 | 1.225% | 0.107% | 231.5 | 711 / 1,678 | 104 | 145.5 / 193.9 | 780 / 849 | 0 |
| Beam 4 | 1.482% | 0.039% | 245.6 | 722 / 1,656 | 108 | 258.1 / 345.3 | 896 / 996 | 14 |
| Selective 2 | 1.311% | 0.000% | 232.9 | 740 / 1,746 | 121 | 131.0 / 192.8 | 767 / 845 | 0 |

All four stayed below 3% average CPU and 500 MB peak. Width 4 missed the 300 ms p95 processing budget. Endpoint detection alone took 635 ms median and 690 ms p95 after estimated speech end. Selective search widened at a top-two logit gap of at most 1.0 on 54/80 clips. It used 1,366 final decoder calls versus 1,849 for beam 2, yet offered little p95 improvement. Its unchanged prefix path also ran slower. These are single sequential passes under uncontrolled system load. The earlier greedy run measured 191 ms p95 versus 125 ms here. Fine timing differences and displayed zeros in silent CPU are unreliable.

## Separate single-command regression

All 142 final segments and greedy transcripts matched the earlier contextual regression. No partials were available. The app feature changed no winner, and phonetic matching changed none of the aggregate exact or WER results. The name column counts built-in term occurrences matched per clip, as in the [original comparison](../report.md).

| Final choice, either ranking | Exact /142 | Fixed / lost | WER | Built-in terms /92 | Excalidraw /16 | Exact available | Excalidraw available |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Greedy | 95 | – | 11.60% | 67 | 6 | 95 | 6 |
| Beam 2 | 96 | 2 / 1 | 10.60% | 67 | 5 | 103 | 6 |
| Beam 4 | 98 | 4 / 1 | 10.22% | 68 | 6 | 115 | 10 |
| Selective 2 | 96 | 2 / 1 | 10.60% | 67 | 5 | 101 | 6 |

Beam 2 lost the US “Go to Excalidraw.” The runner-up was correct, but “Excalibraw” ranked first and “go to” was outside the launch context. Every method retained both standalone stops and missed both standalone pauses. No spurious standalone control occurred on the other 138 clips and no extra built-in term appeared. This check used unpaced inference and contributes no timing evidence.

## Recommendation and limits

Use the first beam-2 hypothesis with the existing benchmark hints and correction as the next comparison baseline. Preserve alternative transcripts for offline evaluation of ambiguous words. The example shows two separate problems. The US voice needs better selection among available nouns. The GB voice needs a candidate the current search never produced. Wider final search cannot make a tentative app appear earlier. A visible misfire can still disrupt the user even when the simulation withdraws it.

This is one PC, two Piper voices, a narrow launch parser and one timing pass per decoder. No desktop, private audio, microphone, playback, real app preparation, live language model, network recognition or product change was involved. The data cannot establish perceived responsiveness, real speech accuracy, application startup time, safe automatic recovery or behavior during sustained foreground work. The architecture and product defaults remain unchanged.
