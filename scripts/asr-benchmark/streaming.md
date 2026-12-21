# Streaming speech recognition on Windows · 21 December 2026

**Keep the current Tiny worker.** With Tomo's vocabulary, it recognized 94 commands exactly, compared with 70 for Tiny Streaming and 31 for padded Zipformer. Neither streaming model improved Excalidraw recognition. Zipformer met all three resource targets but returned final text at essentially the same time as the current worker. Tiny Streaming used less memory but had a slower tail and missed the latency target.

## Accuracy

| Engine | Vocabulary | Exact /142 | WER | Names /92 | Excalidraw /16 | Missed controls /4 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Current Tiny | Built in | 94 | 11.85% | 66 | 5 | 2 |
| Tiny Streaming | Keyterms | 70 | 18.33% | 59 | 4 | 2 |
| Zipformer, padded | Hotwords | 31 | 31.55% | 34 | 0 | 2 |
| Zipformer, direct finish | Hotwords | 22 | 35.66% | 30 | 0 | 3 |
| Current Tiny | None | 75 | 16.08% | 47 | 0 | 2 |
| Tiny Streaming | None | 65 | 21.45% | 47 | 0 | 2 |
| Zipformer, padded | None | 29 | 34.16% | 23 | 0 | 2 |
| Zipformer, direct finish | None | 22 | 37.78% | 21 | 0 | 3 |

The control reproduced every transcript from both earlier Tiny passes. With vocabulary, Tiny recognized Excalidraw four times in the US voice and once in the GB voice. Tiny Streaming recognized it four times in the US voice only. Both recognized the US “Open Excalidraw” and transcribed the GB request as “Open its gallery.” Tiny Streaming missed both “Open Excel” clips, returning “Open exile” and “Focus itself.”

Zipformer initially truncated “bottom” to “BOT” on both Figma prompts and one “stop” to “STO”. Extra zero padding recovered those words and raised whole-command matches from 22 to 31. Padded Zipformer still transcribed “Open Excalidraw” as “OPEN EXCAL DRAWER” and “OPEN ITS GALILE DRAWER”. On the 50 prompts without a built-in name, the control matched 39, Tiny Streaming 30 and padded Zipformer 20.

Across the eight passes, none of the other 126 clips produced a false Excalidraw match. No final introduced an unexpected built-in term or a false standalone control. Both “pause” examples failed every time. Only unpadded Zipformer missed a “stop”. These four examples are too few to establish control reliability.

## Resource use and responsiveness

All timings below are milliseconds with the shared vocabulary. The targets are below 3% of total CPU while replaying commands, 500 MB peak working set and 300 ms p95 added latency. The shared endpoint delay alone was 630 ms median and 680 ms p95 across all 20 turns.

| Engine | Silent CPU | Speech CPU | Peak MB | Load / startup | Added median / p95 | Speech end to final median / p95 | ≥300 ms added |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Current Tiny | 0.000% | 0.316% | 222.0 | 912 / 2,062 | 68 / 110 | 704 / 743 | 0/19 |
| Tiny Streaming | 0.176% | 2.007% | 190.8 | 270 / 686 | 195 / 534 | 827 / 1,184 | 5/20 |
| Zipformer, padded | 0.107% | 0.587% | 211.6 | 2,399 / 2,863 | 59 / 98 | 706 / 752 | 0/20 |
| Zipformer, direct finish | 0.000% | 0.494% | 211.7 | 3,258 / 3,684 | 3 / 30 | 651 / 682 | 0/20 |

On the 19 turns where both models returned text, the median paired difference from the current worker was +0.3 ms for padded Zipformer and +141 ms for Tiny Streaming. One Tiny pause attempt emitted no text. The speed of direct Zipformer finalization includes cases where it simply returned an incomplete result. The padded finish is the more useful comparison.

## What appeared while speaking

| Engine | First partial median / p95, ms | Partial before speech ended | First word correct | Partial revised | Correct just before endpoint |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tiny Streaming | 720 / 755 | 16/20 | 2/20 | 20/20 | 3/20 |
| Zipformer, padded | 928 / 1,229 | 13/20 | 10/20 | 17/20 | 2/20 |
| Zipformer, direct finish | 926 / 1,229 | 13/20 | 10/20 | 13/20 | 2/20 |

Time to first partial starts at the beginning of the simulated clip and includes speech confirmation and any initial quiet. First word compares the first tentative word to the first reference word. A revision means some partial's normalized words were not a prefix of the final transcript. This includes finishing an incomplete word. The last column compares the most recent text before the scheduled endpoint frame with the entire reference command.

Tiny Streaming's preview for the US “Open Excalidraw” went from “Hopefully.” at 752 ms to “Open Excalibur” at 1,362 ms and finally “Open Excalidraw.” at 1,798 ms. The original Tiny worker provides only finals. No preview triggered an action.

## Protocol

- Headless CPU inference in native Windows 11 x64 build 26300 processes launched from WSL on an AMD Ryzen 7 7435HS with 16 logical processors. Models ran sequentially, each with vocabulary first, then without. No host, microphone, playback, network recognition or desktop interaction.
- The [same 142 hashed clips](audio.sha256) as the [first comparison](report.md) cover 71 prompts in two Piper voices, US LJSpeech and GB Northern English Male. Sixteen clips mention Excalidraw. The 128 older clips informed the original Tiny vocabulary, so these are development results. This cannot establish accuracy on a person's own voice, noise tolerance or perceived desktop lag under load.
- Tomo's unchanged [hands-free worker](../moonshine/worker.py) supplies Silero speech detection, a fresh detector state per clip, pre-roll and the endpoint after at least half a second of silence. We append one second of zeros to each file and round up the final 100 ms frame. All decoders see the same speech segments. We check their float32 hashes before reporting. The recognizers never receive reference text or per-clip hints.
- Python 3.13.13 x64, NumPy 2.2.6, ONNX Runtime 1.23.2 for Silero and the control, tokenizers 0.22.2. **Tiny** is the current final-only Moonshine Tiny English int8 worker with two intra-op threads and spinning off. Both alternatives use a single inference thread and real incremental decoding on 32 ms blocks as frames arrive. They continue updating through trailing silence. Their partial text is recorded for analysis only.
- **Zipformer** uses [sherpa-onnx 2.0.4](zipformer/fetch.py) with its own CPU runtime and the English 2023-06-26 int8 transducer. The [adapter](zipformer/adapter.py) uses four active paths in modified beam search for both passes. Hotwords use uppercased BPE terms with score 1.5. The encoder advances in 320 ms steps with 450 ms input chunks. We first tested direct finalization. After observing truncated endings, we also ran the [upstream example's 660 ms zero padding](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/python-api-examples/online-decode-files.py#L414-L417) inside finalization. These zeros are fed immediately, with processing cost included and no extra wall-clock wait for audio. The two versions share weights and pre-endpoint code.
- **Tiny Streaming** uses [Moonshine Voice 0.1.6](stream/fetch.py), English `tiny-streaming-en/quantized_26_11_02`, single-thread mode, native keyterms at default strength and internal speech threshold zero. The [adapter](stream/adapter.py) updates transcription after 512 ms batches, with a final flush. This differs from the earlier Small Streaming test which disabled tentative decoding to save CPU.
- All vocabulary passes use the same 24 built-in terms, including Excalidraw. Each engine implements its own biasing scheme. The control clears the built-in token boosts for its no-hint pass. Zipformer omits hotwords and Tiny Streaming omits keyterms. No rule rewrites a transcript.

### Measurement

Exact commands match [normalized words](score.py) after lowercasing, ignoring punctuation and expanding “don't”. WER is total word edits divided by 802 reference words. Term hits require a whole contiguous name from the built-in list. Split spellings such as “Excalid raw” miss. A false term means any extra built-in name on a clip, including one that also has a correct name. Stop and pause use the [pill's standalone control rule](../../src/main/pill/controller.ts) on the original final string. Empty outputs count as recognition failures.

With vocabulary, a fresh process loads the recognizer and Silero, receives 10 seconds of silent PCM and then 20 commands at wall-clock cadence. Both voices run for IDs 65, 35, 23, 70, 24, 32, 47, 64, 44 and 69 in [zero-based prompt order](prompts.txt). This is 52.5 seconds including tails. The other 122 clips and all no-hint passes run without sleeps for accuracy only.

Speech CPU divides cumulative worker process CPU seconds by actual replay seconds and 16. Short silent trials are sensitive to Windows process-time accounting, so zero recorded CPU does not imply zero work. Peak working set in decimal MB includes Python, the detector, the model and the harness over the full vocabulary pass. Load includes model and detector construction after shared imports. Startup includes process creation and imports. Filesystem cache and unrelated system load were uncontrolled.

Added latency starts at scheduled delivery of the frame completing the speech detector's silence rule. It includes any processing backlog and ends when the recognizer returns. Total latency starts at the end of the last 10 ms block above −40 dBFS RMS. The timing excludes host IPC, downstream decisions and actions. Nonempty finals count for latency, whether correct or wrong. The median and nearest-rank p95 are computed separately on each distribution. With 19 or 20 samples, p95 is the worst or second-worst observation.

[Reproduction instructions](README.md#streaming-comparison) · [Per-clip transcripts and measured samples](streaming.json)
