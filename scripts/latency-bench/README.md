# Tomo visual response benchmark

On 2026-12-17, each configuration completed four sets of three visual decisions correctly. Each decision produced one click and required a new image. These timings come from [48 live responses](results.jsonl) using Tomo's ChatGPT sign-in and medium reasoning effort.

| Model and connection | Median time to click decision | Median response time | Median time for three responses including setup |
| --- | ---: | ---: | ---: |
| GPT-6.2 Sol, streaming HTTP | 2,533 ms | 2,557 ms | 8,144.5 ms |
| GPT-6.1 Terra, streaming HTTP | 1,684.5 ms | 1,712 ms | 5,322 ms |
| GPT-6.2 Sol, WebSocket continuation | 1,810.5 ms | 1,830.5 ms | 6,436.5 ms |
| GPT-6.2 Sol, HTTP requesting priority, served as default | 2,108 ms | 2,129.5 ms | 7,496.5 ms |

Terra reduced median time to a click decision by 33.5% over Sol on HTTP. WebSocket continuation reduced the median three-response time for Sol by 21.0%, including a median 354.5 ms handshake. It sent 214,744 bytes of request bodies across the four sets compared with 423,032 over HTTP. Each alternative was quicker than the baseline in all four matched sets. This comparison combines transport and context handling. Network and inference variability remain, as illustrated by the two HTTP Sol groups served as default.

## Fast mode remains unmeasured

The log's `fast` group requested `priority`. All 12 responses reported `default`. [Two additional priority probes](probe-priority.jsonl) on Sol WebSocket and Terra HTTP also returned `default`. [Literal fast probes](check-fast.jsonl) failed on both transports. No observed difference can be attributed to Fast mode here.

## Method

- Every configuration sees the same 12 synthetic 960×600 PNG boards with the same instructions, presented in sets of three. Configuration order rotates across sets so each appears once at each position. The model selects the card matching both shape and color. The harness scores the click locally and advances the board after each valid click. It never connects to a desktop.
- Timing starts when sending the prepared request. `actionMs` ends at the completed click tool call. `ms` ends at response completion. Set time sums the three response times and WebSocket setup, where applicable. It excludes login, image preparation, serialization, scoring and desktop I/O.
- HTTP sends full history via streaming Responses. WebSocket opens once per set and sends the latest tool result with `previous_response_id` for subsequent turns. Both use `store: false`. Request bytes exclude headers and framing.
- This small sample tests visual matching. It cannot establish reliability on real apps, the cause of a particular stall, or the speed of combining these changes. The [action grouping](../desktop-bench/actions/README.md) and [capture timing](../desktop-bench/capture/README.md) tests use separate fixtures.

## Reproduce

Run the offline summary from the repository root with `python3 scripts/latency-bench/summary.py`. An optional path selects another full run.

The following commands use the existing ChatGPT account allowance and require fresh output paths. The main run makes up to 48 requests. Set `BLOCKS=1` for a 12-request smoke test. The two optional probes make two requests each.

```sh
bun scripts/latency-bench/run.ts /tmp/tomo-visual.jsonl --live
python3 scripts/latency-bench/summary.py /tmp/tomo-visual.jsonl
bun scripts/latency-bench/run.ts /tmp/tomo-priority.jsonl --live --probe-priority
bun scripts/latency-bench/run.ts /tmp/tomo-fast.jsonl --live --check-fast
```
