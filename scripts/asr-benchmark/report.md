# Local English commands on Windows · 21 December 2026

**Keep the optimized Tiny worker for now.** Neither larger Moonshine model improved on Tiny for Excalidraw or complete commands. Prompted Whisper recognized the name most often, but it missed the CPU and latency targets. None solved the repeated failures reliably. No Tomo settings or defaults changed.

If pursuing better recognition, the next useful comparison is on a separate, consented set of the speaker's own commands with confusable names. Keep transcript review and physical pause available. The two synthetic voices disagreed frequently and several of these fixtures informed the current vocabulary.

## Recognition

Each row uses the same 142 clips. Lower WER is better. The US and GB columns count whole-word Excalidraw hits, including hits inside otherwise incorrect commands.

| English recognizer | Vocabulary | Exact /142 | WER | Names /92 | Extra terms¹ | Excalidraw /16 | US /8 | GB /8 | Missed controls /4 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Tiny int8 | Built in | 94 | 11.85% | 66 | 0 | 5 | 4 | 1 | 2 |
| Base int8 | Built in | 88 | 12.47% | 63 | 1 | 3 | 3 | 0 | 2 |
| Small Streaming v2 | Keyterms | 82 | 13.59% | 66 | 0 | 3 | 3 | 0 | 2 |
| Whisper Base.en Q5_1 | Prompt | 101 | 9.10% | 78 | 2 | 9 | 6 | 3 | 2 |
| Whisper, 5.12 s follow-up | Prompt | 81 | 291.27% | 70 | 0 | 6 | 5 | 1 | 2 |
| Tiny int8 | None | 75 | 16.08% | 47 | 0 | 0 | 0 | 0 | 2 |
| Base int8 | None | 78 | 14.84% | 52 | 0 | 0 | 0 | 0 | 2 |
| Small Streaming v2 | None | 74 | 15.84% | 54 | 0 | 0 | 0 | 0 | 2 |
| Whisper Base.en Q5_1 | None | 82 | 14.21% | 51 | 0 | 2 | 2 | 0 | 2 |

¹ Clips with an unexpected vocabulary term. With vocabulary, Base added Figma in place of FigJam. Whisper introduced TypeScript for “Type the script” and Notion in an Obsidian command. Small Streaming turned five Excalidraw references into Excalibur. Those are misses of the intended term.

- Tiny reproduced the previous 5/16 name result and its 89/128 exact matches on the original set. With the vocabulary, Base, Small Streaming and full-window Whisper scored 83, 79 and 93 on those 128.
- Compared with Tiny, full-window Whisper fixed 20 commands and broke 13 that Tiny got right. Seven of its nine name hits were fully correct Excalidraw commands. Both models got the name in “Open Excalidraw” for the US voice alone. Whisper rendered the GB version as “Open it, Scalidraw”.
- With vocabulary, all four main arms retained “Excel” in both Excel clips. They retained the word “Excalibur” in 2, 1, 1 and 0 of the two sword clips respectively. Exact whole-command scores on the 50 clips without a built-in term were 39, 37, 34 and 39.
- Across all nine configurations, no other clip triggered an Excalidraw match (0/126) or a false pause (0/138). All recognized both stops and missed both pauses. Tiny returned “Pools” and an empty transcript. Prompted Whisper returned “Pros” and a comma. This sample is too small to establish reliability.

## Windows resources with shared vocabulary

Working targets were below 3% average CPU during replay, 500 MB peak working set and 300 ms added transcription latency. CPU is the recognizer process's share of total logical capacity. Median / p95 values are in milliseconds.

| Recognizer | Silent CPU | Speech CPU | Peak MB | Load / startup ms | Added ms | Speech end to final ms | Finals ≥300 ms added |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Tiny | 0.205% | 0.307% | 222.0 | 912 / 1,404 | 78 / 129 | 711 / 767 | 0/19 |
| Base | 0.215% | 0.506% | 357.5 | 1,865 / 2,501 | 116 / 187 | 750 / 807 | 0/20 |
| Small Streaming | 0.010% | 2.183% | 346.4 | 704 / 1,266 | 552 / 951 | 1,189 / 1,521 | 18/20 |
| Whisper | 0.225% | 4.726% | 269.5 | 246 / 1,184 | 3,391 / 10,188 | 3,981 / 10,868 | 20/20 |
| Whisper, 5.12 s follow-up | 0.029% | 2.838% | 237.1 | 210 / 850 | 461 / 1,540 | 1,104 / 2,150 | 20/20 |

The detector and frame cadence alone cost 630 ms median and 680 ms p95 across the 20 scheduled turns. Tiny emitted no text for one pause, leaving 19 measurable finals. Among the 19 matched finals, median paired changes in added latency relative to Tiny were +42 ms for Base, +508 ms for Small Streaming and +3,256 ms for Whisper. Even Tiny would miss a 300 ms target measured from the acoustic end of speech.

For the four main configurations, the same 52.5 seconds of scheduled commands consumed 2.58, 4.25, 18.97 and 114.92 process CPU seconds respectively. The harness finished draining each clip before starting the next. Wall times stretched to 52.54, 52.53, 54.30 and 151.97 seconds. Slow processing therefore lowers the reported average CPU percentage relative to a fixed command arrival rate.

Whisper's 33.94-second worst final used only 6.52 seconds of process CPU for that turn. The reason for the stall is unknown. Removing that one turn changes mean added latency from 5.58 to 4.08 seconds and average speech CPU from 4.73% to 5.82%. The fastest paced Whisper final still took 2.64 seconds after endpointing. Treat the precise tail estimate with caution.

**Whisper timing check.** After the short-window test, a fresh full-window process repeated the same 20 turns with vocabulary. All 20 transcripts were byte-for-byte identical. The stall did not recur. Added latency was 2,163 ms median, 2,411 ms p95 and 2,449 ms maximum. Speech CPU was 6.244% over 83.80 seconds, peak working set 269.4 MB. Even this faster run missed the targets on CPU and every final. The repeat is excluded from accuracy counts.

### Short-command follow-up

The standard Whisper encoder covers 30 seconds even for short commands. We also ran all 142 clips with the same prompt and decoder, changing only `audio_ctx` to 256 steps (5.12 seconds). All inputs fit. Median added latency fell to 461 ms, yet every turn still exceeded 300 ms. Thirteen transcripts exceeded 20 words on references of at most eight words. One six-word board request produced 148 words. Repeated phrases count as insertions, so WER can exceed 100%. Only four of the six name hits were fully correct requests. This setting is unsuitable for issuing commands.

## Method

Native Windows 11 x64 build 26300, AMD Ryzen 7 7435HS, 16 logical processors. Each configuration ran in a fresh isolated Windows Python 3.13.13 process launched from WSL, one at a time. CPU only. NumPy 2.2.6, ONNX Runtime 1.23.2, tokenizers 0.22.2. The model order was Tiny, Base, Small Streaming, Whisper, each first with vocabulary and then without. The recognizers ran offline. Only artifacts and setup metadata were fetched.

- **Tiny and Base** used the [unmodified worker](../moonshine/worker.py), English int8 exports, greedy decoding, two intra-op threads, one inter-op thread and spinning off. The vocabulary pass used the shipping +1.5 onset and +3.5 continuation scores. The unhinted pass cleared the in-memory bias patterns.
- **Small Streaming v2** used the [Moonshine Voice 0.1.6 binding](https://pypi.org/project/moonshine-voice/0.1.6/) and English `quantized_26_11_02` model. The [adapter](stream/adapter.py) selected one inference thread because the SDK offers single-thread or automatic sizing. It forwarded 32 ms blocks after external speech confirmation, caught up pre-roll, updated the encoder every 512 ms and decoded at the final endpoint. Internal speech threshold zero, no partial text, native keyterms at default strength. See the [SDK streaming implementation](https://github.com/moonshine-ai/moonshine/blob/v0.1.6/core/transcriber.cpp).
- **Whisper Base English** used [whisper.cpp b5907](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907) 1.9.6, Q5_1, x64 Haswell AVX2 CPU backend, two threads, greedy best-of-one at temperature zero without fallback. Full default 30-second encoder context, no timestamps or previous-turn context. The [adapter](whisper/adapter.py) passed the vocabulary as one comma-separated initial prompt.

The same 24 built-in terms, in the same order, were used for every vocabulary run. They include Excalidraw. There was no per-command selection, screen context, label-based correction or tuning. These mechanisms have different strengths. No-hint passes measure recognition without that assistance.

### Accuracy

Piper synthesized 71 distinct [commands](prompts.txt) in US LJSpeech and GB Northern English Male voices, 296.47 seconds of original audio. The original 128 clips were development examples for Tomo's vocabulary settings. We reused those files and added seven prompts per voice. Existing board, clipboard, Excalibur, stop and pause examples were counted once. All arms used the same [142 hashed WAVs](audio.sha256), 16 kHz mono PCM16. A fresh detector state per clip, one second of zeros and final frame padding gave one segment per command. The scorer compares truncated SHA-256 digests of actual float32 segments across all runs.

- Exact match requires identical lowercase words after ignoring punctuation, preserving internal apostrophes and expanding “don't” to “do not”. Word error rate (WER) divides total word insertions, deletions and substitutions by 802 reference words. Empty text costs all words.
- Name recall requires the whole contiguous normalized vocabulary term. “Excalid raw” misses. The 92 occurrences include 16 Excalidraw examples. Chrome and Excel are outside the list and still count for whole-command accuracy. Extra terms count clips with any of the 24 names absent from the reference. False Excalidraw matches use the other 126 clips.
- Missed and false controls use the [pill's standalone stop/pause rule](../../src/main/pill/controller.ts) on the original final text. Either word triggers a pause. The test does not send any action.

### Timing

The shared-vocabulary runs started with 10 seconds of silent PCM and then 20 paced turns, both voices for zero-based prompt IDs 65, 35, 23, 70, 24, 32, 47, 64, 44 and 69. These cover short and long requests, app names, confusables and both controls. The other 122 turns and unhinted runs used the same frames without sleeps for accuracy only.

- **Load** spans recognizer construction and Silero initialization after Python imports. **Startup** includes process launch, imports and load through model readiness. Each is a single fresh-process observation with uncontrolled filesystem cache. Neither is included in speech latency.
- **CPU** is the sum of process CPU seconds divided by elapsed replay seconds and 16, as a percentage of the PC. The 52.5 seconds of scheduled speech replay include tails and frame rounding. Slow turns can extend actual time. **RAM** is the Windows peak process working set in decimal MB, including Python, model, detector and harness, across the whole vocabulary run. These measures exclude other applications and cannot establish desktop responsiveness under load.
- Tomo's hands-free session reads JSON and base64 PCM in 100 ms frames. Silero requires at least 100 ms speech and 500 ms silence in 32 ms windows. **Endpoint delay** runs from the last 10 ms block above −40 dBFS RMS to scheduled delivery of the frame completing that detector rule. **Added latency** runs from that scheduled delivery to recognition return, including any backlog. **Total** is their per-turn sum. Timings exclude the host, pipes, final output serialization and downstream action. Only nonempty finals count for latency. Median and nearest-rank p95 are reported separately, so components need not add at each percentile.
- We evaluate the 300 ms target on p95 added latency and also compare paired differences to Tiny. With only 19–20 finals, p95 is the worst or second-worst observation. One ordered accuracy pass per configuration, synthetic English voices, clean audio, reset detector state and no controlled desktop workload limit generalization. Push-to-talk, microphones, accents beyond the two fixtures and real interruption behavior remain unmeasured.

[Reproduce the benchmark](README.md) · [Inspect transcripts, memory and timing samples](results.json)
