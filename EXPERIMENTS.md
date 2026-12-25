# Tomo experiment index

Through 2026-12-25. Start with the topic, then follow the evidence before repeating a trial. [Current defaults](docs/decisions/0017-hands-free-defaults.md) supersede launch settings in older reports. See [known issues](KNOWN_ISSUES.md) for unresolved failures and the next checks.

A live model can still be operating a simulated desktop. Count correct visible progress, final state, unintended effects, latency and usage separately. Benchmark suites became local in `435377d`. Report links below pin [the last tracked snapshot](https://github.com/pandacover/trytomo/tree/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts). Local-only measurements may be absent from another checkout.

## Speech recognition and app launch

**20–21 Dec · Keep Tiny as the local option.** ElevenLabs Scribe remains the default. The [Windows comparison][asr] and [streaming follow-up][stream] used the same 142 synthetic English clips, two voices and shared vocabulary. Most clips were already familiar. Timing used 20 paced turns per arm. Working targets were under 3% total CPU, 500 MB peak and 300 ms p95 processing after endpoint detection.

| Recognizer | Exact commands / 142 | Excalidraw mentions / 16 | Speech CPU | Added p95 |
| --- | ---: | ---: | ---: | ---: |
| Moonshine Tiny int8 | 94 | 5 | 0.31% | 129 ms |
| Moonshine Base int8 | 88 | 3 | 0.51% | 187 ms |
| Moonshine Small Streaming v2 | 82 | 3 | 2.18% | 951 ms |
| Whisper Base.en with prompt | 101 | 9 | 4.73% | 10,188 ms |
| Moonshine Tiny Streaming | 70 | 4 | 2.01% | 534 ms |
| Zipformer with padding | 31 | 0 | 0.59% | 98 ms |

Whisper's repeat still took 2,411 ms p95 and 6.24% CPU. Shortening its window caused repeated words. Endpoint detection alone took 630 ms median. Tiny returned 19 timed finals, with 711 ms median from speech end. All six configurations missed both isolated pause clips. These were separate commands. Test **turn boundaries** on continuous speech and confusable names before reconsidering model size. No matched live Scribe comparison.

- **Implemented** · [Moderate vocabulary bias and padding](docs/decisions/0011-local-speech.md) reached 89/128 exact in both modes. Stronger hints and spelling cleanup introduced errors. Disabling idle thread spinning cut Windows speech CPU from 3.21% to 0.39% on four paced clips, with slower worst frames and unchanged results on 128 clips per mode. [Spoken choices](docs/decisions/0012-spoken-choices.md) match one current clarification locally. Scripted tests cover ambiguity and stale answers.
- **Experimental** · [Beam search][beam] at width two improved final exact matches from 47 to 51/80 at 194 ms added p95. Width four exceeded budget. Contextual rescoring added no exact matches on 48 held-out clips. [Parakeet plus Tiny][parakeet] reached 57/80 on familiar clips but slipped from 23 to 22/32 on new ones. Neither ships.
- **Implemented on submission** · A [synthetic app index][index] improved exact new app requests from 13 to 19/24, losing one control. [Direct launch][direct] routed 19/24 standalone requests without a model call. Real activation and correct foreground need separate checks.
- **Early launch remains opt-in** · [Incremental decoding][incremental] started the right app early on 14/24 direct clips and would have caused 7/24 unwanted starts. [Speculative preparation][accuracy] simulated withdrawing all 11 unwanted starts. The actual controller with a fake OS port started early on 25/40 compound requests but sent 12/40 unwanted launches on challenges versus 2/40 at final only. [A real dispatch cannot be recalled](docs/decisions/0013-direct-launch.md).

## Steering, planning and execution

- **18–19 Dec · Implemented** · [Pause and Resume](docs/decisions/0003-steering.md) preserved manual edits after zero, partial and full simulated delivery. In [Windows Terra Medium pilots](docs/decisions/0008-hands-free-steering.md), separate decisions took 10 and 9 requests versus 6 and 4 with combined plan/action and final reply. In a separate three-bar pilot, batching took 2 and 2 versus 7 and 4. All matched synthetic pixels. A shifted-pixel control exposed a false success claim.
- **19 Dec · Minimal steering tested, made the pill default on 22 Dec (`fc71fa5`)** · [Three approaches][council] verified all 18 evolving drawings and documents with live Terra on simulated Windows. Compared with full planning and combined decisions, simpler strokes and receipts without mandatory plans cut median verified return from 28.74 to 11.61 s for drawing and 25.86 to 20.82 s for documents. Tokens per completion fell 36%. Minimal used more document requests and had the longest stall. Revisit on longer tasks with outstanding obligations.
- **19–20 Dec · Deferral rejected** · [Letting one stale input through][defer] showed useful text earlier on additions but lost all 12 live Terra correction pairs on simulated fields. The clean repeat reached corrected text in a median 2.67 s with immediate invalidation versus 6.17 s with deferral. On 60 synthetic WSL updates, MiniLM and Qwen3 0.6B/1.7B allowed 13, 26 and 8 of 30 unwanted edits respectively at the tested operating points. [No local classifier met both criteria](docs/decisions/0009-minimal-desktop-steering.md). Detailed counts come from the Dec 20 review. The experimental models and fixtures were removed.
- **20 Dec · Strict tools implemented** · [Offline comparison][strict] verified the same three tasks in 13 requests per version. The schema excluded empty and mixed batches. Four invalid proposals still needed host checks. [Nine live calls](docs/decisions/0010-strict-desktop-tools.md) passed in four synthetic Windows runs. The paired Luna pilot stopped on the baseline after retracing ink despite matching final pixels. Comparative live rejection rates and cost remain open.
- **22 Dec · Native steering remains available** · [Signed-in WSL Terra comparison](docs/decisions/0015-native-steering.md) acknowledged 20 updates in 34.5 ms median. All 16 obsolete responses still finished. Both arms verified every synthetic selection. Native won 5/12 corrected pairs. Acknowledgement alone predicted little about the next action.
- **22 Dec · Concurrent replacement and screen sampling now default** · [Together on synthetic screens](docs/decisions/0016-concurrent-steering.md), they verified 8/8 selections versus 6/8 native. Both misses were visual-only. Median paired gain to the correct click was 507 ms across four spoken pairs. Ordinary consecutive calls showed no consistent gain. Eight aborted requests lacked usage. Isolate each option and measure real visual churn before claiming broader savings.
- **22 Dec · Eligible interrupted batches only** · No signed-in classifier finished within 300 ms in 90 warm requests. Simultaneous Luna beat an independent Terra board decision in 8/10 trials versus 1/10 when started after Terra creation (local `scripts/latency-bench/intent/README.md`). [Implemented race](docs/decisions/0018-resuming-compatible-batches.md) resumed an addition and replaced a revision on two simulated drawings. One sample each cannot establish a speedup. Luna can release a revalidated remainder, never edit it.

## Desktop accuracy and latency

- **17 Dec · Live models, simulated targets** · [48/48 correct visual decisions][latency]. Median HTTP click decision was 1,685 ms for Terra versus 2,533 ms for Sol. Sol WebSocket continuation cut three-response time 21%, combining transport and history changes. Priority requests received default service. [Ordered arrays][actions] saved all three forms in both arms with 11 versus 4 input responses and 28.50 versus 14.00 s aggregate to save. One sample per task and format.
- **17–18 Dec · Readiness** · [Retired X11 test][capture] reduced first usable fast redraw from 153 to 61 ms with change events. Both strategies captured loading frames in 10/10 two-stage cases. In [Windows simulation](docs/decisions/0002-desktop-verification.md), even 100 ms quiet ended before a 180 ms animation. [Click revalidation](docs/decisions/0014-click-revalidation.md) retargeted simulated moves. It remains optional pending native misses and false alarms.
- **18 Dec · Destination evidence** · [Unbound optimistic typing][optimism] raised completions from 8 to 10/22 but wrong writes from 4 to 6. [Stricter destination checks][destination] cut wrong writes from 14 to 4/50 and completions from 16 to 12. [Independent named fields](docs/decisions/0006-independent-field-execution.md) improved correct edits from 10 to 18/57 per simulated platform across [two case sets][fields]. Only a final bound field edit can proceed independently after an unknown transition.
- **18 Dec · Live macOS** · [Resolve and click tests](docs/handoffs/2026-12-18-desktop.md) showed one synchronized three-word phrase on Terra High after earlier abandonments and a cropped subtitle attempt. Different views, effort and prompts prevent attribution. Terra Medium hit 30/30 Aim Trainer targets and 26 in 60 s with zero grid misses. Model responses averaged 1,861 of 2,221 ms per grid interval. No matched external comparison.
- **19–22 Dec · Context reuse implemented** · [Preserving unmodified null arguments](docs/architecture.md#where-to-pick-up) raised incremental sends from 1 to 22/28 in a scripted WSL click replay (`d80a375`). Five image evictions still required full sends. [Compacting duplicates before eviction](docs/decisions/0016-concurrent-steering.md) kept seven distinct references in the earlier repeated-frame case. [Reference pinning](docs/decisions/0004-visual-working-memory.md) remains proposed. Compare with [real Windows results](KNOWN_ISSUES.md#performance-and-context) before estimating latency or usage.

### First stroke of a Windows batch

**24 Dec · Headless investigation at `bf20944`.** The [live failures](KNOWN_ISSUES.md#latest-windows-evidence) preceded the check between strokes. To isolate the earlier check, compile the [Windows helper](src/main/computer/windows.cs) with the [synthetic Windows provider](test/windows.test.ts). Replace OS input, window queries and UI Automation (UIA) with controlled responses. Replay each path alone and as the first of two independent drags after preflight. Compare input events, release and verification separately.

The temporary harness replayed the three recorded first paths at their original sample times in a simulated 1440 × 810 view. Each path saw the same eight conditions in both modes, for 48 cases. All three paths agreed within each condition. These are simulated input events. No native canvas or real accessibility provider participated.

| Condition | Single drag | First drag in a batch |
| --- | --- | --- |
| Stable window and focus | Completed | Completed and verified |
| Missing focused element, missing root window handle or another root handle (three cases) | Completed | Target check stopped input before the first mouse event |
| Same window, keyboard focus flag false | Completed | Released, then failed the keyboard focus check |
| New obstruction before movement or rejected initial move (two cases) | No release | No release |
| Obstruction after button down | Released on error | Released on error |

An independent replay sent 44 proposals through the [executor](src/main/computer/tools.ts), JSON transport and compiled helper. Eleven conditions used the same synthetic 155 ms path alone and in a batch, each with passive observation off and with a passive read pending. All 22 pairs agreed across observation settings. Missing focus information reproduced the batch failure with a stable foreground. Covering the path or changing the foreground during the extra focus lookup also reproduced it with healthy identity data.

The live logs cannot distinguish these causes. A separate simulated control that omitted only the first identity check still lost the next stroke when window evidence remained missing. Preserve a deliberate target switch as a negative control in any follow-up.

### Cross-app verification ablation

**24 Dec · Headless benchmark at `2d641cb`.** The [earlier typing comparison](docs/decisions/0002-desktop-verification.md#offline-optimistic-continuation--2026-12-18) found more wrong writes after relaxing checks. The [drawing failures](KNOWN_ISSUES.md#latest-windows-evidence) raised a different question. What does accessibility add for pointer input when window, geometry and visual evidence are available? Local reports are in `scripts/desktop-bench/verification-ablation/` and `scripts/desktop-bench/verification-browser/`. These ignored artifacts may be absent from other checkouts.

**Matched replay.** Each policy faced the same 243 scripted cases across single and paired strokes, object moves, label edits and diagram source entry. The current arm used the [minimal executor](src/main/computer/tools.ts) with simulated Windows providers. Alternative guards used the same proposals and scored actual simulated destinations and effects. Two runs agreed on all decisions and effects. These counts describe deliberately repeated failure patterns. They cannot estimate live application reliability.

| Policy | Valid tasks completed / 79 | Wrong edits / 139 disruptions | Of those, wrong text writes / 42 text disruptions |
| --- | ---: | ---: | ---: |
| Current | 57 | 83 | 22 |
| Window, bounds and path | 79 | 97 | 34 |
| Add full-frame comparison | 57 | 61 | 24 |
| Local visual checks and action-specific accessibility | 55 | 51 | 12 |

The other 14 takeover and 11 input or effect fault cases are excluded from these columns. Wrong clicks without an edit were scored separately. Holding visual regions fixed, adding accessibility reduced wrong pointer edits from 44 to 39 and valid completions from 46 to 41 of 51. For typing it reduced wrong writes from 24 to 12 and valid completions from 24 to 14 of 28. Both visual policies missed a changed document with identical pixels and changes after the last check.

**Compiled Windows control.** In 228 proposals through the [Windows helper](src/main/computer/windows.cs) with synthetic OS services, a fallback for missing pointer identity recovered three more valid pairs (2 to 5 of 10) but allowed one extra wrong mouse-down (3 to 4 of 26 paired cases). Removing identity checks for queued typing increased wrong or protected destinations from 2 to 7 of 11. Retrying after an externally restored scene excluded model time. Neither real recovery latency nor the cause of the original Windows failures was established.

**Independent Chromium checks.** Fixtures and guards differed across suites. Keep their counts separate.

- Excalidraw 0.18.1 exposed the checked drawing tool in Chromium's accessibility tree. Switching ink to red changed 782 pixels outside the toolbar and path regions while the inspected accessibility properties stayed identical. A transparent overlay intercepted drags. In a two-field editor using Mermaid 11.17.2, focus moved to Notes without a pixel change. Replacing the correct field also changed its accessible identity. In 25 paired proposals scored against actual marks and rendered graphs, an exploratory requirement for a known tool or field label caught both initially wrong targets. It assumed English labels were available.
- JS Paint 1.1.0 completed 10 of 12 valid tasks under adaptive checks versus 8 under current checks. Wrong actions fell from 14 to 6 of 20 hazards. A transparent button exposed a useful role. A transparent unlabelled element still intercepted input. In a Fabric.js 7.4.0 editor, both policies completed all six valid object moves. Wrong moves fell from five to three in 15 proposals. Identical object swaps fooled every guard. These were substitutes for Microsoft Paint and Canva. Neither product was exercised directly.

**Conclusion.** Keep the current policy pending native evidence. A window check cannot establish tool, object or field identity. A visual change detector cannot establish that the reference was correct. Measure useful signals per action and the actual result. No real user desktop or live model participated.

### Native and browser verification validation

**24 Dec · Prototypes at `895f653`.** The [ablation](#cross-app-verification-ablation) used simulated Windows providers. This follow-up used real controls and independent measurements of resulting app state. Local harnesses and results live under `scripts/desktop-bench/verification-validation/` and `scripts/desktop-bench/verification-native/`. These are ignored in Git. No shipping checks, permissions or defaults changed.

**Windows.** A private desktop exercised the task runner and compiled sections of the [Windows adapter](src/main/computer/windows.cs) against real WinForms controls and UI Automation (UIA), using local active-window and focus queries and directed messages. There was no global input or live model. The candidate required the intended canvas, tool and ink. The Windows harness supplied synthetic verification fields for independent strokes to fit the current interface. Text and scoring never used that substitution. Two runs agreed across 77 scenarios per arm.

- Cases with an incorrect mouse-down fell from 19 to 4 of 66 drawing cases. Both late ink changes and late overlays still got through. Valid pairs improved from 5 to 6 of 8. Matching a bound field stopped a same-name swap but a focus switch inside delivery still sent eight characters to the wrong recipient in both arms. Valid singles fell from 8 to 6 of 8. A conflicting focus root blocked one valid single. Checking coverage after mouse-down interrupted a correctly routed drag in both modes. Four successful pairs took median 495 → 550 ms through receipt.
- The candidate recovered batches with missing focus and a false keyboard-focus flag. Those failed at different stages under current checks. The same pre-input error could also follow an actual window change. Record active-window agreement, focus root, delivery stage and release separately. The [original failures](KNOWN_ISSUES.md#latest-windows-evidence) remain unattributed.
- Sampling a few pixels or the edited field falsely confirmed 7 of 23 candidate confirmations. A follow-up inspecting the entire known image region and sibling field reduced this to 2 of 18. Both survivors were temporary previews. In a separate Windows Tk editor, UIA exposed a childless pane. A delayed read caught a reverted arrow resize but missed its unintended width change.

**Browser execution.** The [serial executor](src/main/computer/tools.ts) ran through a browser adapter. The candidate used a separate pointer check between independent strokes, retaining field verification for text. It checked target identity, relevant tool state and pixels when available. The harness supplied expected labels, colors or regions. Cases included partial delivery, changes between gestures and user intervention. Compare each pair within its row. Hazards were chosen to challenge the checks and include input to an unintended recipient even when nothing persisted.

| Headless workflow | Valid completed, current → candidate | Hazard cases with wrong actions, current → candidate |
| --- | ---: | ---: |
| Excalidraw strokes | 6 → 5 of 8 | 11 → 3 of 13 |
| Mermaid source editor | 3 → 2 of 5 | 5 → 1 of 9 |
| Fabric.js object move | 8 → 5 of 8 | 9 → 3 of 10 |
| Fabric.js caption edit | 4 → 4 of 6 | 8 → 2 of 10 |

For the four valid Excalidraw cases completed by both arms, median executor time through receipt rose from 1,234 to 1,493 ms. This includes verification and settling and excludes the separate reference, outcome check and model time. The candidate caught an ink change between strokes. A hidden color indicator and a late change still allowed wrong ink. Replacing a valid editor blocked intended input. One caption field kept the same identity while its destination object changed. The Mermaid renderer exposed the expected node labels for a stale fork, an undirected graph and a dotted line. Checking labels and exact source falsely confirmed all three. Only the independent edge check distinguished the requested diagram. Fabric.js is an object editor substitute for Canva.

**Native painting control.** In a private Linux X server, mtPaint 3.50.11 exposed a checked Paint radio but no focused widget in the inspected accessibility subtree. Across 16 paired scenarios repeated in reverse order, checking tool and swatch prevented four unwanted gestures compared with window and path checks alone. Two late ink changes still reached the document. At 200% zoom a red line matched all 201 requested screen pixels but measured only 101 pixels in the saved image. The zoom control exposed its value. A four-case diagnostic restoring the reference scale on disposable canvases recovered the intended file coordinates. This tests the mechanism outside Tomo's supported platforms.

### Native failure diagnostics

**25 Dec · Windows.** Compared `9a2e48b` with [failure logging](src/main/computer/native-log.ts) in 17 paired cases on a private desktop. The minimal executor used scripted model replies, compiled [helper](src/main/computer/windows.cs) sections, scoped active-window and UIA focus queries, directed WinForms messages and injected faults. The local harness is under `scripts/desktop-bench/native-failures/windows/`. Tool status, verification results, input counts and final pixels matched in every pair.

Thirteen command failures produced thirteen events. Missing focus, conflicting focus and a switch after preflight were distinct even with zero moves. A sample failure followed by a failed release preserved both facts. A false keyboard-focus flag after release remained a verification result. This validates attribution under controlled conditions. It cannot identify the cause of an earlier live run or prove which application receives global input.

## Live steering and correction follow-up

**25 Dec · Investigated at `621b546`.** The [Windows review](KNOWN_ISSUES.md#latest-windows-evidence) describes one private launch without a logged build ID or raw audio. We checked it against the current code, synthetic speech, scripted decisions and headless editors. Results below distinguish observations from controlled tests. Local probes live under `scripts/asr-benchmark/dec25-turns`, `scripts/latency-bench/dec25-reuse` and `scripts/desktop-bench/dec25-{observation,artwork,overview}`. No shipping defaults changed.

**Where the time went.** From the body instruction to the first saved outline, seven speech cancellations occupied 18.55 of 26.84 seconds. From the final cleanup fragment to two replacement strokes, completed proposals occupied 31.45 of 37.45 seconds, visual cancellations 1.98 seconds. The remaining time includes input, observation and setup. These are non-overlapping request intervals on the host clock. Removing a cancellation can change subsequent decisions.

### Speech timing and clarification

At the time of the run, the [controller](src/main/pill/controller.ts) bound a pending question at the first transcript event. With default Moonshine settings this can be the final. Two answers committed 209 and 329 ms after a question. The [worker](scripts/moonshine/worker.py) normally needs 512 ms of low speech probability in the captured audio. This timing suggests speech was already underway, subject to buffering. In paced tests with the installed Windows recognizer, a phrase starting before a scripted question matched a choice even when the final arrived over a second later. In seven scripted overlaps the controller matched five and dropped two. An experimental start marker preserved all seven as guidance. When delivery was delayed, using host receipt time still misclassified the buffered phrase. A simulated audio capture timestamp kept it as guidance and preserved a genuine answer. Energy alone can mark hum as speech. Test capture timing and ambiguous choices before adoption.

On synthetic continuous speech, extending the endpoint from 500 to 800 ms reduced within-command splits from 25 to 15 of 36, but separate Stop controls fell from 23 to 10 of 36 and distinct corrections from 27 to 15 of 36. For each of two synthetic voices, four commands with 600 ms internal gaps produced eight fragments with every word correct when joined. Replaying the fragments through the pill cancelled seven simulated 2.8 s responses per voice and zero at 0.9 s. The seven live finals were at least 1.16 s apart. A short debounce could not combine them, and delaying revocation by 250 ms allowed stale input in a scripted control. Preserve immediate revocation. No recording establishes what the user said.

### Visual interruption and dispatch

With each saved refresh repeated twice, the [detector](src/main/computer/visual-change.ts) triggered on all 12 logged pairs, including seven tooltip changes and a microphone overlay. The passive samples are unavailable. On a synthetic JPEG challenge set, raising the change threshold from 16 to 43 thumbnail cells reduced incidental triggers from 61 to 24 of 96 and meaningful triggers from 60 to 22 of 96. Five real four-stroke batches changed only 2–8 cells in their saved views. At full resolution all 36 dispatched paths across all 11 batches had a sampled point within three pixels per axis of a change of at least 48 in one RGB channel. Shifting the paths 12 pixels in each cardinal direction still matched 17–27 of 36. Pixel proximity cannot prove delivery. These are offline sensitivity controls.

A scripted response could also finish before the second poll confirmed a change. Across two early timings, the earlier runner sent four stale clicks in four stable adverse cases. Waiting for an in-flight read reduced that to two. A test-only confirmation read when needed prevented all four but caused four needless replacements in four harmless cases and still missed one of two moving targets. Any dispatch change needs controls for both stale input and needless interruption.

### Minimal history and request size

A loopback [minimal runner](src/main/computer/run.ts) matched all 82 request shapes and first mismatch categories using synthetic frames and responses. Eleven requests were initial, 22 replaced aborted calls, two followed guidance during execution and 47 were ordinary follow-ups. Of those 47, 32 first differed at retained output metadata in the reconstruction, ten at arguments and five at image relocation or eviction. The exact live metadata is unknown. All 49 follow-ups to completed calls had [masked arguments](src/main/agent/runtime/minimal.ts). None could safely inherit the original server response unchanged. A [warm socket](src/main/agent/runtime/client.ts) need not have a previous response. Completed calls still reported 345,607 cached input tokens of 559,087.

Reconstructed image data accounted for 30.09 of 32.77 MB of request JSON. Reducing the grouped image window from four to two would cut about 20% of bytes at fixed decisions, but lost all three reference views in the [earlier transcript test](docs/decisions/0004-visual-working-memory.md). The 71 warm sends spent 149 ms total preparing, compared with 7.90 s for 11 initial sends including 4.40 s for the first. The logs cannot separate authentication, connection setup and serialization or establish a latency gain from fewer bytes.

### Editing overlapping marks

[Minimal mode](docs/decisions/0009-minimal-desktop-steering.md) carried task text and receipts into the new attempt with a fresh image. The earlier view showing only the original marks was absent. A runner replay confirmed that boundary. Focus checks ran between strokes. None ran on the eraser click or individual removals. Independent pixel comparisons showed restoration of the drawing region after collateral deletion, two old marks removed and residual ink at four old locations. Pixels alone cannot establish object identity under overlap.

In 16 idealized pairs of separated marks, the shorter mark was original in only eight. A pre-edit reference identified all 16 originals. Exact overlap still concealed individual objects. In a synthetic Excalidraw 0.18.1 drawing, one eraser click removed a filled loop and two nearby strokes. Transparent fill spared the loop. At 11 nearby positions, selection hit the intended short stroke eight times before overdraw and four afterward. In 72 scripted Fabric.js outcomes, checking only for a large pixel change accepted 48 of 51 wrong outcomes. Checking removal separately from later redraw and preservation reduced that to seven, but withheld six of 21 valid outcomes. Treat inconsistent evidence as a reason to inspect. In an extended control, a camera pan and an unintended move of the entire drawing produced identical pixels in three matched pairs. Compensating for the pan also accepted all three wrong moves.

### Integrated corrections

**25 Dec · [ADR 0021](docs/decisions/0021-corrections-and-edit-evidence.md), compared with `7ea137c`.** The [combined test](test/edit-continuity.test.ts) runs the real task and WebSocket client against synthetic desktop and model responses. The following additional checks used local fixtures. These are targeted observations, without a population estimate or a live desktop speed claim.

- **Speech.** With Windows Moonshine Tiny, Silero, synthetic audio and simulated display markers, three turns already underway stayed guidance, including one buffered by 800 ms. All three genuine answers matched. Stop worked. A misrecognized Pause remained guidance. All 16 checked transcripts and endpoint frames matched the baseline. [Capture tests](test/pill-capture-clock.test.ts) and [controller tests](test/pill-question-clock.test.ts) cover buffering, uncertain timing and focus loss.
- **Observation.** Offline endpoint pairs identified all ten saved tooltip changes and one microphone overlay disappearance while four broader 25 Dec changes still triggered refresh. [Dispatch tests](test/visual-dispatch.test.ts) and the local race replay covered an early response and a pending second read. Stale clicks fell from four of four to zero in the early adverse cases, but all four matched harmless recolors now caused replanning. The historical pairs cannot reconstruct the original passive samples.
- **Edits.** A local scripted replay used actual saved JPEGs and pointer paths over four attempts, 21 sends and 32 inputs. The new runner included the pre-overdraw view before the fresh view at resume and retained it through cleanup. The old runner omitted it. With a manually specified preservation region the accidental erasure removed all 40 prior contrasting pixels there. [Outcome tests](test/edit-receipts.test.ts) cover overdraw, damage and rollback. With ChatGPT sign-in, Terra Medium received only a synthetic two-rectangle board and explicit instructions to report collateral loss. It clicked once and correctly distinguished a clean removal from removal of both rectangles in the matched pair. This does not establish free-form editor recovery.
- **Startup.** Twelve alternating loopback pairs used 40 ms each for desktop opening and capture, 35 ms for auth and 80 ms for connection. Median start to send fell from 202.5 to 118 ms. With no added desktop delay the medians were 89 and 88 ms. [Startup tests](test/desktop-startup.test.ts) also cover cancellation and authorization. The cause of the earlier 4.4 s wait remains unknown.
- **Request size.** Lossless WebP saved nothing on the saved JPEGs. Optimizing JPEG entropy tables preserved decoded pixels for 82 of 82 on Windows and WSL. In the scripted edit replay, the original build sent 6,859,465 JSON bytes for 74 image occurrences. With references and comparison evidence the runner sent 8,344,898 bytes unoptimized and 7,539,282 with [replay compression](test/desktop-image-replay.test.ts), retaining 90 image occurrences including 49 recoded. This saves 9.65% relative to the same context, with larger overall requests than the original build. With a simulated 1.2 s per decision, two WSL pairs used 1.24–1.40 extra CPU seconds over roughly 27 s. Wall time changed by +171 and −35 ms. Compression trades CPU for bandwidth. It does not recover masked prefixes or imply lower token usage.

## Earlier products and branches · superseded

- **13–16 Dec** · Grouping five Tabs cut scripted requests from 7 to 3 (`63bef2d`). Mandatory target checks later blocked ordinary controls when accessibility data was incomplete. `8362912` restored model judgment while retaining protections against known drift and uncertain retries. The foundation reset (`1dc2af5`) removed the old desktop stack. [Named fields](docs/decisions/0005-desktop-fields.md) returned in `844a7d6`.
- **16 Dec · Experimental branch** · [40/40 Windows Chromium forms][phase1] passed across eight configurations. [Initial observation][initial] saved one model call in 10/10 enabled trials. [Continuous observation][continuous] accelerated first edits but slowed one model's completion. Separate native polling raised Electron main CPU time from 250 to 2,594 ms over about 14 s. [Scripted native Windows][native] passed 30 keyboard cases and five post-fix rectangle drags in a disposable window. None tested today's sampling and batching together.
- **17 Dec · Core prototype** · [180 scripted WSL runs][core] met expected outcomes. Direct routing cut model invocations from three to one but requested a stale edit 12 times versus four delegated and three with recovery. Revisit only with equivalent live workflows, interference and independently verified completion.

[asr]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/report.md
[stream]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/streaming.md
[beam]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/beam/README.md
[parakeet]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/parakeet/README.md
[index]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/app-index/README.md
[direct]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/direct/README.md
[incremental]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/incremental/README.md
[accuracy]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/accuracy/README.md
[council]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/council/README.md
[defer]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/deferred/README.md
[strict]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/strict/README.md
[latency]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/latency-bench/README.md
[actions]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/actions/README.md
[capture]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/capture/README.md
[optimism]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/optimistic/README.md
[destination]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/optimistic/destination.md
[fields]: https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/fields/recovery.md
[phase1]: https://github.com/pandacover/trytomo/blob/7fc26e0d63462583baf9160f7a5ea04629e2d6e5/docs/phase1-validation.md
[initial]: https://github.com/pandacover/trytomo/blob/7fc26e0d63462583baf9160f7a5ea04629e2d6e5/docs/phase2-observation.md
[continuous]: https://github.com/pandacover/trytomo/blob/7fc26e0d63462583baf9160f7a5ea04629e2d6e5/docs/phase2-continuous.md
[native]: https://github.com/pandacover/trytomo/blob/7fc26e0d63462583baf9160f7a5ea04629e2d6e5/docs/first-action-latency.md
[core]: https://github.com/pandacover/trytomo/blob/25d8598c074fabc936f3b2547651d888e0691385/docs/tomo-core-architecture.md
