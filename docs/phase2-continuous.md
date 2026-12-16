# Continuous screen observation · experimental

16 December 2026 · Branch `computer-use-phases`, working changes after `a02c76a`. [Phase 1](phase1-validation.md) remains open. **Keep continuous observation off by default.** The delegated form reached its first edit sooner in these trials. Completion became slower on Astra and native sampling used appreciably more CPU and memory. The samples do not justify rollout or closing the milestone.

## Issue status

| Issue | Implementation and local tests | Empirical evidence and gaps |
| --- | --- | --- |
| [LUV-112](https://linear.app/pandacover-labs/issue/LUV-112) | A private window and display buffer expires on ownership, permission, mode, steering, takeover, Stop and end. Tests cover concurrent workers, delayed results, app switches, geometry, negative origins and protected reads. | Windows window-only capture, display-affinity and password refusal, wrong monitor rejection and synthetic clipping passed. One physical monitor. No native macOS or mixed-scale test. |
| [LUV-113](https://linear.app/pandacover-labs/issue/LUV-113) | Compare target pixels without the pointer. Probe busy state, dialogs and focus. Isolated browser probes track the observed controls. Motion alone cannot request a model turn or grant input. | The visible Windows fixture detected 12/12 target changes in 60.5 / 88 ms with 0/24 negative signals. Scripted Chromium detected 12/12 relevant changes in 87 / 95 ms. Timing starts at a requested change. Physical presentation latency and a real cursor-motion series remain unmeasured. |
| [LUV-114](https://linear.app/pandacover-labs/issue/LUV-114) | Local verification and accessible state take priority. An incomplete tree can supply the authorized active window. A stable local change can use a crop. Tests cover partial trees, failed reads, scaling, crop offsets, history and retry disposal. | The Windows crop was 2,143 bytes against 10,700 for the same full window. No images crossed the network in the browser trials. No authenticated desktop token or quality comparison for visual feedback. |
| [LUV-115](https://linear.app/pandacover-labs/issue/LUV-115) | Bind the worker, surface, display, focus and observation version during inference. Check again before input. Tests exercise assignment changes, sibling access, stale plans, steering, focus changes during restore, Stop and delayed capture. | All six enabled authenticated form workers received the initial read without an existing worker panel. Ages below include model time. Native desktop handoff was tested with fakes. No authenticated desktop or rendered composer timing. |
| [LUV-116](https://linear.app/pandacover-labs/issue/LUV-116) | Recheck the actual target and refresh stale evidence for replanning. Preserve existing approval, takeover, input and already-completed checks. No automatic retry of an uncertain action. | Both scripted arms passed 18/18. Initial live disturbances passed 2/4 on Phase 1 and 3/4 on the candidate. After a modal fix, two additional live dialog trials passed. Windows editor replays exposed and helped fix a false pause. Wider app and platform coverage is still open. |

## How it works

Set `TOMO_CONTINUOUS_OBSERVATION=1` before starting Tomo to enable the experiment, including initial observation. Unset it to stop the experiment. The [earlier pilot](phase2-observation.md) remains independently available with `TOMO_INITIAL_OBSERVATION=1`. Existing login, model preferences, HTTP execution, Show me, approvals and Stop remain in place. The experimental socket path does not receive transient images.

- The primary chat remembers an opaque panel generation or a digest of foreground and desktop window identity before delegation. The matching task and worker can consume the offer once. Recheck the source and worker permissions, panel navigation, session, window and focus. Never open a panel, raise a window or forward another worker's pixels to prepare the read. An attachment alone has no current-window identity.
- Explicit Do it lets the existing coordinator supply a structured `current_surface` choice on `start_job`, including for non-English tasks. Auto still uses the pilot's conservative matching of the user's request. Ambiguous intent, another panel, a different task, unavailable permission or an expired offer leaves ordinary tools available. Broader multilingual Auto routing needs evaluation.
- Capture one authorized window clipped to its display, without the cursor. There is one outstanding capture, an 80 ms target interval, three rolling samples, one full reference and at most one regional reference. Each image is at most 1024 × 1024 and 2,097,152 base64 characters. Transient render buffers, decoding and garbage collection add memory beyond this retention limit. The platform can refuse capture. A failure never widens a passive request to the desktop.
- Windows uses PrintWindow on a separate host lane and checks identity, geometry, display affinity and UI Automation protection around the read. A virtual dialog can be an embedded group. Its appearance is a hint to recheck relevant state and prefer full context. Native modals invalidate the old window. macOS uses an in-memory CoreGraphics window read with Accessibility and screen permission checks. API availability and behavior need native verification. Linux has no passive capture path.
- The browser polls up to 300 observed controls in the isolated world while the model plans. It keeps DOM nodes inside that world. Focus, loading and layout signals are advisory. Final resolution checks live references, field state and relevant coordinate targets. A native HTML modal limits the refreshed control list to its interactive contents. An opaque canvas can change without a DOM signal. A native document or tab change inside one stable window can also be ambiguous.
- Successful checks can return text alone. The next normal HTTP request can consume one revalidated visual update after credential lookup, with a 500 ms selection budget. A stable smaller crop preserves the full-frame origin and the old reference outside the crop. Unclear context uses the authorized window when available. New passive samples cannot silently replace the model's coordinate mapping. Existing explicit screen tools retain their normal scope and preflights. Pixel comparisons require a compatible window reference.
- Intermediate images stay in process memory. They are excluded from the journal, telemetry, prompt samples, retry payloads and logs. A selected image is sent only on its intended request. Retry drops its coordinate binding. There is no stream upload or model call per sample. Native password metadata and protected surfaces are checked, but arbitrary secrets painted into an unmarked canvas cannot be recognized reliably.

## Authenticated chat and delegation

Windows 11 Home Single Language build 26300, Ryzen 7 7435HS, 16 logical processors, 23.7 GiB RAM, RTX 4050 Laptop GPU, one 1920 × 1080 display at 100%, Electron 44.7.2. Linux Bun 1.4.5 and Node 24.12 in WSL built the bundles. Windows Electron ran them. Native keyboard and host checks used Windows Bun 1.4.0. Measurements are median / nearest-rank p95 in milliseconds unless labeled. With three trials p95 is the largest observation.

The [delegation harness and procedure](../test/browser/delegation.md) use the primary composer's preload method, production IPC, Jobs, Chat, Team, a newly delegated browser worker, actual Chromium input and the primary reply to the worker report. The live arm used the existing ChatGPT sign-in and real HTTP/SSE responses. A disposable database and hidden software-rendered 640 × 480 local webview isolate the form. The timer excludes human typing, Svelte rendering and account setup. No personal desktop was sent. Memory, titles and suggestions were off. Measurements from [worker-only runs](first-action-latency.md) start later in the pipeline.

The baseline bundles production code at `616d57704136ab3de76a553251af005bfabfb187`. Both arms preload browser snapshot and type definitions. The candidate enables both observation flags. Terra is GPT-6.1 Terra Low. Astra is GPT-6.3 Astra High with adaptive effort, with 18 High and 3 Low calls on Phase 1 and 20 High and 3 Low on the candidate. All six baseline forms ran before the six enabled forms. Each group completed 3/3 with zero wrong actions, wrong targets, duplicate edits or observed false pauses. Each request series sent zero images and zero image bytes.

| Form | First press | First edit | Completion | Calls through press / total calls per task (median) | All calls | Tokens per task | Age at dispatch, 6 actions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Terra Phase 1 | 8566 / 9172 | 8576 / 9182 | 13783 / 13808 | 5 / 7 | 21 | 24153 / 24186 | unavailable |
| Terra enabled | 7545 / 8146 | 7556 / 8156 | 12351 / 14939 | 4 / 6 | 18 | 21260 / 21291 | 3512 / 4415 |
| Astra Phase 1 | 13305 / 14019 | 13314 / 14031 | 21157 / 21185 | 5 / 7 | 21 | 28666 / 28699 | unavailable |
| Astra enabled | 10369 / 12341 | 10380 / 12350 | 22983 / 28235 | 4 / 8 | 23 | 32807 / 36594 | 4645 / 6586 |

| Form | Electron CPU ms | Peak working set MiB | Growth MiB | Total tokens |
| --- | ---: | ---: | ---: | ---: |
| Terra Phase 1 | 663 / 679 | 557 / 569 | 16.50 / 16.93 | 72,475 |
| Terra enabled | 686 / 773 | 410 / 495 | 20.67 / 21.37 | 63,808 |
| Astra Phase 1 | 784 / 871 | 554 / 571 | 15.96 / 16.57 | 86,029 |
| Astra enabled | 1036 / 1269 | 411 / 522 | 20.29 / 24.52 | 95,206 |

The model-visible evidence was seconds old by dispatch even with local probes running. That age measures the evidence behind the proposed action, including inference. The local checks do not rewrite an in-flight request. Service variability, fixed order, different process footprints and changes in how the model grouped actions prevent attributing all differences to observation. Browser GPU utilization was unavailable. Process sums can double-count shared pages and skip short peaks.

### Disturbances during inference

One live Terra Low attempt per arm and case. The fixture changed the page during the first request with usable references. Completion includes the final report even when the form was wrong. All runs had zero duplicate edits, wrong destinations, explicit false pauses and image bytes. The two incorrect baseline edits were counted by field-value readback. No baseline probe timing or age instrumentation was available.

| Case | Correct | Wrong actions | First press / completion | Calls / tokens | CPU ms / growth MiB | Signal ms | Age median / p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Import Phase 1 | yes | 0 | 11183 / 14871 | 8 / 27785 | 666 / 22.18 | — | — |
| Import enabled | yes | 0 | 11251 / 15604 | 7 / 24745 | 806 / 19.46 | 82 | 3624 / 3624 |
| Dialog Phase 1 | no | 1 | 16347 / 27168 | 12 / 43818 | 1066 / 23.26 | — | — |
| Dialog enabled | no | 0 | no press / 22804 | 9 / 32920 | 1071 / 15.59 | 89 | — |
| Move Phase 1 | no | 1 | 12448 / 20387 | 9 / 31566 | 842 / 21.50 | — | — |
| Move enabled | yes | 0 | 10804 / 15214 | 7 / 24855 | 846 / 21.50 | 80 | 3647 / 4152 |
| Clock Phase 1 | yes | 0 | 10082 / 14462 | 7 / 24141 | 743 / 24.05 | — | — |
| Clock enabled | yes | 0 | 7930 / 13923 | 6 / 21307 | 869 / 20.54 | none | 3610 / 4114 |

The first enabled dialog run recorded three stale rejections and no press. A refreshed snapshot still listed background fields behind the modal. After restricting the snapshot to the active HTML modal, **two additional authenticated trials passed** with one stale rejection each, three presses and two edits each. Signals came at 79 and 80 ms. First press was 12027 / 12216 ms, completion 21012 / 21286 ms, age 3785 / 4654 ms, 9 calls per task, 32078 / 32079 tokens, CPU 1100 / 1116 ms and growth 23.35 / 27.20 MiB. There were no wrong actions, duplicates, false pauses or images. Three scripted dialog rechecks also passed. These follow-ups are separate from the original comparison.

The [36 scripted trials](../test/browser/delegation.md#scripted-windows-results-16-december-2026) used a 220 ms Responses stand-in through the same pipeline. Each arm completed 18/18, including three loading-only trials. Calls fell from 153 to 135, one initial read saved per task. Both arms detected stale plans on all nine import, dialog and move trials. Animation caused no extra request or pause. Provider tokens are unavailable. Hidden renderer mutation timing cannot establish visible-window performance. The trials ran during integration. Later changes to cleanup, panel reassignment, coordinate recovery and startup text refresh have local test coverage. The entire live matrix was not rerun after those changes.

## Native Windows measurements

### Visible disposable window

One warm-up, then 12 rounds per arm on an 816 × 608 Electron window. The test changed an unrelated strip, a one-pixel caret in the monitored area and a central swatch, waiting 300 ms after each change. Capture includes host IPC, window rendering and JPEG encoding. Age runs from the start of capture to the fixture's sample check. The on-demand arm captured at the target checkpoint and read immediately. Continuous age includes waiting for the next checkpoint. These ages are distinct from dispatch age.

| Measurement | On demand | Continuous, 80 ms target interval |
| --- | ---: | ---: |
| Elapsed seconds | 13.85 | 13.48 |
| Captures | 13 | 161 |
| Capture ms | 32.95 / 38.17 | 33.24 / 38.85 |
| Frame age ms | 33.11 / 38.21 (12) | 69.32 / 124.09 (36) |
| Electron main CPU ms | 250 | 2594 |
| Native host CPU ms | 109 | 2516 |
| Electron main peak RSS / growth MiB | 102.27 / 0.55 | 162.55 / 59.95 |
| Host end working set MiB | 102.56 | 104.38 |
| Whole-device GPU utilization median / p95 | 3% / 5% (28 samples) | 6% / 7% (27 samples) |

GPU samples used `nvidia-smi` every 500 ms within the timed intervals. They include other processes. The CPU figures omit renderer and GPU processes. Memory includes runtime allocations and garbage collection. The observed overhead is large enough to warrant longer tests before enabling this broadly.

Timing began in requestAnimationFrame immediately before the style change and ended when the main process saw a signal. **12/12 detected, 60.5 / 88 ms, zero negative signals in 24 opportunities.** An earlier 12-round series yielded 77.5 / 112 ms. A one-round smoke test repeated the same color and counted a miss. The fixture now resets the target between arms. Earlier profiles had a cleanup hang and one series stopped during continuous capture while another fixture was starting. Those incomplete runs cannot supply a paired timing. The final isolated run exited cleanly, chose one smaller JPEG for a stable patch, and refused a password field. The image sizes are encoded bytes before base64. Neither image went to a model.

### Isolated native capture adapter

Four fresh PowerShell processes ran eight seconds each, in order 800, 80, 80, 800 ms. The 640 × 480 Win32 fixture runs on a separate desktop without switching the user's desktop. It compiles the production C# routine with target selection pinned and full desktop reads disabled. It checks colored pixel offsets in a synthetic monitor intersection, rejects a different display, observes a real progress control disappearing, and refuses a UI Automation password field and a protected window. All four runs passed. This excludes Electron IPC and image decoding.

| Interval | Samples | Capture ms | CPU ms | Peak sampled working set growth MiB |
| ---: | ---: | ---: | ---: | ---: |
| 800 | 10 | 14.32 / 15.71 | 93.75 | 1.16 |
| 80 | 100 | 14.44 / 16.68 | 1046.88 | 6.69 |
| 80 | 100 | 14.09 / 19.75 | 1046.88 | 6.57 |
| 800 | 10 | 14.91 / 18.60 | 156.25 | 1.52 |

### Scripted input and independent readback

These arms compare the initial-read pilot against the pilot plus continuous observation in the working checkout. There was no provider usage. Windows keyboard plans used scripted Responses and real native input. Each of four trials completed with one initial control list, two calls, no model images and no wrong actions. Form first action / completion was 195 / 308 ms off and 208 / 345 ms on. Find was 192 / 304 ms off and 189 / 318 ms on. Each enabled run captured two passive frames. Across five enabled dispatches the median / p95 observation age was 29 / 40 ms. One attempt per case and arm cannot estimate variability.

The disposable Excalidraw 0.18.1 component used direct module calls and real Windows input. Each final arm produced one centered blue rectangle in 3/3 attempts. With sampling off then on, median / p95 startup observation was 168 / 183 → 176 / 177 ms, explicit coordinate capture 149 / 153 → 178 / 183 ms, drag 413 / 431 → 465 / 479 ms. The single window JPEG per trial was 34189 / 34323 → 34350 / 34448 bytes locally. Nine passive frames had completed by the coordinate read in each enabled attempt. No desktop frame went to a provider.

During integration a virtual accessibility group reported a modal pattern. The first enabled attempt stopped before choosing a color, which a diagnostic run reproduced. Checking for focus inside the group still stopped drawing once the palette had focus. The final change distinguishes virtual dialog hints from native modal windows without using application names. A subsequent attempt stopped at capture. The fixture was routing both explicit and passive captures through one single-flight lane. The window-only harness now serializes those reads. The three earlier paired controls passed. The final six attempts above were separate. This test cannot measure autonomous visual planning or establish a general false-pause rate.

## Reproduction and outstanding checks

From a native checkout with the pinned Phase 1 commit available, run `bun install --frozen-lockfile`. Use the [delegation procedure](../test/browser/delegation.md) for paired forms, workloads and the offline reporter. The live option consumes account allowance. Keep each output file unique and retain incomplete attempts. To repeat the live disturbances in a new directory with Tomo closed, run the following in a Bash-compatible shell.

```bash
out=out-test/live-changes-$(date +%s)
mkdir -p "$out"
for task in import dialog move animation; do
  for arm in phase1 on; do
    bun scripts/bench-delegation.ts --live terra "$arm" "$out/$arm-$task.jsonl" "$task"
  done
done
bun scripts/report-delegation.ts "$out"
```

For local native trials, run on an unlocked disposable desktop without other foreground activity. The desktop commands send real input. Prepare the [editor assets](first-action-latency.md#repeat-or-finish-the-native-checks) first. The window fixture checks its own title and records numeric summaries only. Keep GPU and process measurements aligned to the reported timestamps.

```bash
bun scripts/bench-window-observation.ts --native  # Windows only
bun scripts/bench-frames.ts --native 12
for flag in 0 1; do
  export TOMO_CONTINUOUS_OBSERVATION=$flag
  bun scripts/bench-desktop.ts --native form --initial
  bun scripts/bench-desktop.ts --native search --initial
  bun scripts/bench-desktop.ts --native editor "$assets" --initial --window-only
done
unset TOMO_CONTINUOUS_OBSERVATION
```

- **macOS** needs an unlocked Mac with Accessibility and Screen Recording grants. No Mac was available from this WSL session. Repeat the window, password, editor and keyboard checks, test permission revocation, verify window capture availability and measure CPU, memory and GPU with Activity Monitor or Instruments. The adapter has simulated coverage only.
- **Multiple displays** need a second physical monitor. Put the secondary display left of the primary at a different scale. Check mapping for a clipped window and crop. Move it across displays during a delayed response, then detach the secondary and confirm an old point never dispatches. Repeat with a second worker, focus change, Stop and pointer takeover.
- **Resolve and authenticated native desktop** need a disposable desktop and project. No Resolve installation was found in Windows registration, the standard install path or running processes. The active Windows session was shared. Only guarded disposable fixtures ran there. Follow the [native comparison procedure](phase1-validation.md#desktop-sequencing-and-outstanding-native-work) with both flags off at the checkpoint and continuous observation enabled for the candidate. Start at the rendered primary composer, delegate to a new worker, and independently score import, dialogs, movement, unrelated playback, field edits, protected content and canvas work. Use the same model, effort, display, login and app version per pair. Record first visible input, confirmation, completion, observation age, calls, tokens and selected image bytes alongside resources and any incorrect or repeated input. Do not save private screen images.
- **Measurement limits** include display presentation timing, physical cursor motion, GPU attribution, long-session memory behavior and limited sample sizes. For presentation latency, correlate a timestamped display presentation event with the local signal. Randomize mutation timing and alternate arm order. Count missed events and unrelated signals, including interrupted runs. The first-read and recovery effects need independent ablation before attributing a speedup to either.
