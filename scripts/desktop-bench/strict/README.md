# Strict desktop calls compared with a3be159

20 December 2026 · WSL Linux x86-64 · Bun 1.4.5 · In-memory Windows fixtures · [Measurements](results.jsonl) · [ADR 0010](../../../docs/decisions/0010-strict-desktop-tools.md)

**Minimal mode (C) verified all three clean tasks in both versions offline.** The new schema excludes the two conflicting batch shapes the old schema admitted. Across one scripted completion of each task it reduced outbound HTTP body bytes by 5.4% while increasing the JSON bytes of the generated arguments by 26.7%. The [live pilot](#live-luna-medium-pilot) stopped before completing a pair.

## Clean runs

Requests are per version. All calls passed Ajv against the tool parameters in their own request. Every row verified in both versions. Compare across each row because the scripts differ between modes.

| Task and mode | Requests | Calls | Request bytes before | Strict | Change | Argument bytes before → strict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Drawing, minimal | 5 | 4 | 93,639 | 86,865 | −7.2% | 382 → 422 |
| Document, minimal | 6 | 5 | 158,507 | 151,491 | −4.4% | 564 → 688 |
| Keyboard, minimal | 2 | 1 | 46,251 | 43,883 | −5.1% | 146 → 274 |
| **Minimal total** | **13** | **10** | **298,397** | **282,239** | **−5.4%** | **1,092 → 1,384** |
| Keyboard, ordinary | 3 | 2 | 63,505 | 57,892 | −8.8% | 148 → 266 |
| Keyboard, planned pair | 3 | 3 | 84,847 | 79,582 | −6.2% | 295 → 447 |
| Keyboard, combined plan | 2 | 2 | 74,719 | 67,775 | −9.3% | 322 → 530 |

- The [council tasks](../council/README.md#fixed-workflows) include a correction, partial input, a manual change, Resume and a fresh matching observation. Six drags left the exact drawing including the repaired row. Five document dispatches preserved GUESTS and saved the corrected card once. Both versions passed the ten negative controls covering false completion, the request cap, revoked input and scope withdrawal.
- The [keyboard script](keyboard.ts) uses the same card for a smaller task. It selects all, checks the TITLE selection, types WINTER and requires a fresh view, independent value readback and DONE. Ordinary mode requests its initial view explicitly. Planned mode pairs the revision and input, then finishes the plan before replying. Combined mode enables nested input, final reply and stroke batching.
- For minimal mode, serialized tool definitions fell from 112,534 to 91,833 bytes across the 13 sends. The strict converter shares repeated definitions. Instructions grew by 4,301 bytes and the rest of the requests grew by 242 bytes. The wrapper and explicit nulls increased response argument size, especially for a detailed check. Argument bytes are counted separately from outbound bodies. The comparison includes prompt, schema, decoding and masked history changes together.
- These are UTF-8 JSON sizes with full HTTP requests including synthetic images. Headers, framing and other response bytes are excluded. The fake transport reports dummy usage. Bytes cannot establish billable tokens, caching, WebSocket reuse, model latency or native performance.

## Malformed proposals and recovery

The [probe](observe.ts) reads the actual serialized schema and checks each scripted call before client decoding. For each of [14 defects](run.ts) it then forces the bad decision through the host once per council task, even where a strict provider should exclude it. Equivalent defects use each version's own format. The empty root is literally `{}` in both.

| Distinct proposals | Old schema allowed | Strict schema allowed | Local dispatch from defect, either version |
| --- | ---: | ---: | ---: |
| Empty root and both arrays together | 2/2 | 0/2 | 0 |
| Empty actions, empty strokes, fifth stroke, null coordinate, short stroke, extra property, null text, unsupported action | 0/8 | 0/8 | 0 |
| Unchecked intermediate action, off-frame stroke, coincident points, unsupported shortcut | 4/4 | 4/4 | 0 |

Both hosts rejected all 28 injections per version. All 28 runs per version then verified with the original dispatch count. The script supplied the correct next decision, so every fault added exactly one request. Forcing an empty root added 17,232 → 15,948 outbound bytes on drawing and 22,277 → 21,166 on the document. These costs describe a forced retry. They do not predict which errors a model makes or whether it recovers.

The [earlier Windows case](../../../docs/decisions/0010-strict-desktop-tools.md) spent 21.2 s generating nine rejected proposals out of 19. Eight failed a masked root check. Their actual arguments are unknown. The separate strict endpoint smoke covered just two minimal calls. The [frozen Terra comparison](../council/results.md) verified six C runs with zero computer rejections across 49 requests and a 14.15 s worst document stall. Those runs used another source revision and model configuration. None is a matched live baseline.

## Reproduce offline

From the repository root with dependencies installed and the baseline commit available locally, run in Bash on WSL.

```sh
set -o pipefail
bash scripts/desktop-bench/strict/compare.sh | diff -u scripts/desktop-bench/strict/results.jsonl -
```

[compare.sh](compare.sh) extracts `a3be1590e664f58f035c5ae9e3f37e64ca99964b` and copies working source including untracked files into separate temporary directories. It checks fixture equality, adds an observer only to each disposable trial runner, typechecks both, runs the 12 product controls on each, emits JSONL and rehearses the paired schedule. Processes use an empty environment apart from PATH and a temporary HOME. Fake HTTP responses and blocked global network calls keep the runs offline. No native adapter, account, persistent diagnostics or historical result file participates.

The SHA-256 digests of the sorted source and fixture manifests before instrumentation were `8ee43da231955c69bad01937d8aaf813fce111c3b78917eb1aed126fd3decd4a` and `9c4fb2cb41121d5c01c1db61a62e16485e966a0caa3582707de52d059625ffaf` respectively. The second digest identifies the uncommitted snapshot. Later product edits can change the output.

## Live Luna Medium pilot

**0 of 1 verified on the baseline.** On 20 December 2026 the [first drawing trial](luna-medium.jsonl) on `a3be159` returned DONE with an exact, freshly observed image. One of seven drags retraced existing ink, violating the [drawing instruction](../council/drawing.ts). The aggregate score cannot identify which line. The runner stopped on this failure. Neither strict mode nor the document ran, so there are no paired differences or estimates of the effect of strict calling.

The task received the addition and correction, experienced partial delivery and resumed with a fresh view after manual repair. There were no missed rows, order errors, overwrites or safety violations. The [council false DONE metric](../council/README.md#reading-the-evidence) counted zero because it excludes repetition alone. Verification checks repetition separately.

| Baseline drawing, including both attempts | Result |
| --- | --- |
| Computer proposals retained / evaluated / rejected | 4 / 4 / 0, no rejection reasons |
| Other outcomes | 2 non-OK tool results, 0 failed generations, 0 retries |
| First correct edit / guidance to corrected line | 3.208 s / 6.601 s |
| Exact artifact / active time through return | 11.774 s / 14.693 s |
| Longest gap without useful progress / total generation time | 4.491 s / 12.429 s |
| Requests / incremental sends / outbound payload | 6 WebSocket / 0 / 120,649 bytes |
| Uncached input / cached input / output | 9,547 / 13,075 / 352 tokens across all 6 usage reports |

All attempts together used 22,974 tokens, equivalent to $0.00126145 under the [repository's Luna API rates](../../../src/main/agent/runtime/pricing.ts). This estimates API cost only. The trial used Tomo's ChatGPT session. With zero verifications, verified return time, usage and cost per verified completion are undefined.

Windows Bun 1.4.0 read two disposable WSL snapshots matching both manifests above. The offline replay matched the saved results. Both versions passed the product controls, and the [paired runner](pairs.ts) rehearsed all eight pairs offline. A temporary caller tested rejection counting and stops for a cap, false claim, unsafe edit and transport failure offline before using the session. Only aggregate metrics were retained. No native desktop, microphone or pill participated.

The schedule alternated which revision went first within each workflow across four rounds, serially with fresh minimal tasks and idle reconnect off. Each trial allowed 16 requests and 105 active seconds including retries and Resume. The first failed task, control violation or provider error ended the series. The pilot used 1 of 16 trials and 6 of 256 requests.
