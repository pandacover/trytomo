# Known issues

Reviewed 2026-12-24 against `2ec6d5f`. For new incidents check the build, OS, launch options, interaction mode and attempt first. Push-to-talk deliberately yields control. Hands-free can accept guidance while acting. Follow [the timeline](README.md#read-a-hands-free-timeline) from submission through decision, dispatch, delivery, verification and visible effect. A reply or mouse release alone cannot establish success.

## Latest Windows evidence

The 24 Dec Windows [pill replay](README.md#replay-a-pill-session) review covered one real Moonshine Tiny session, about 3 min 23 s. The final view showed a blue car with both wheels enlarged. A superseded color change never landed after the new correction. Spoken stop worked. The following aggregates come from private run reviews. The linked records explain the mechanisms. Raw sessions stay local.

### Batched strokes fail on the first dispatch · open

- **Evidence** · All three batches (3, 2 and 2 strokes) passed validation and preflight. Each failed on its first attempted stroke **before the update wait or intermediate verification**. The paired saved images were identical. All seven single strokes completed.
- **Earlier evidence** · Six Windows sessions on 19, 20 and 22 Dec recorded 20 accepted batches. In 19, all intermediate checks were confirmed, one release was recorded per stroke and the tool returned `ok`. Guidance interrupted the other batch. These logs lack build identifiers and images to verify each mark. They cannot establish when the behavior changed.
- **Unknown** · The native error was masked. The [Windows helper](src/main/computer/windows.cs) checks the first stroke's focus baseline against the frame window specifically for batches. A missing identity, changed window or failure during path delivery could explain the result. No stage has been confirmed.
- **Next check** · Compare the same first drag alone and in a batch on a disposable canvas. Distinguish baseline acquisition, target comparison, path checks and native send with non-sensitive reason codes. Check actual marks and release. Preserve takeover and compare valid drags with deliberate window changes before altering verification. See [executor order](src/main/computer/tools.ts).

### Speech splits and recognition errors · open

- **Evidence** · One continuous drawing request became three submitted finals, causing two extra replacements. Some submitted app names and corrections appear to have been misrecognized. [Earlier model trials](EXPERIMENTS.md#speech-recognition-and-app-launch) measured mostly isolated clips. A better word score alone cannot resolve turn boundaries.
- **Next check** · Replay continuous synthetic speech through the [worker](scripts/moonshine/worker.py) and [controller](src/main/pill/controller.ts). Vary within-sentence pauses alongside real corrections and standalone controls. Compare detector endpoints, committed turns, cancellations, missed stops and time to correct visible input. The [estimated onset](docs/decisions/0020-local-session-replay.md) can drift with noise and buffering. Saved submissions cannot reconstruct the original audio.

### Cosmetic changes trigger replanning · open

- **Evidence** · Three toolbar tooltips changed roughly 0.2% of the view each and triggered replacements after a combined 2.89 s of inference. On 23 Dec, six of seven visual invalidations followed input closely. That earlier run lacked images to classify them. [Sampling](docs/decisions/0016-concurrent-steering.md) also prevented two stale selections in simulation.
- **Next check** · Pair harmless tooltips, carets and delayed painting with equally small target changes, focus shifts and dialogs. Score needless replacements, missed changes and correct visible latency. Replay differences between saved images omit intervening passive samples. A size threshold alone could suppress meaningful changes.

### Performance and context

- **Replacement versus progress · open** · 13 in-flight spoken corrections took a median 73 ms from submission to replacement send. The first saved view showing the final outline color came 2.91 s after submission. The first enlarged wheel appeared after 7.78 s and both after 13.60 s. Of 63 requests, 42 completed (2.48 s median), 21 were cancelled and cancelled usage remains unknown. No [Luna race](docs/decisions/0018-resuming-compatible-batches.md) ran. It requires a verified interrupted batch with work left. Compare like-for-like sequences from submission through send, first output, dispatch and verified effect. Separate ordinary calls, replacements and resumed actions.
- **Full sends · open** · No request used incremental context. The 63 recorded `reuseReason` values were 21 superseded, 16 history changes, 10 argument changes, 8 initial requests, 7 observation changes and 1 message change. A 19 Dec Windows run also sent 10/10 full requests despite 67,604 cached input tokens. Socket reuse, exact prefix continuation and provider caching are distinct. Compare ordinary same-socket calls with replacements. Classify prefix breaks from masking, changed instructions, image eviction and socket changes using [context tests](test/context-reuse.test.ts). Measure bytes, latency and reported usage separately. Preserve masking.
- **Comparing runs** · Two 22 Dec Windows attempts each made 15 strokes in four batches. Whole attempts took 39.82 and 24.34 s, yet the four drawing requests including execution took 18.79 and 18.74 s. Extra actions and discarded decisions differed. The older diagnostics could not verify visual quality.

## Other open investigations

| Evidence | Next discriminating check |
| --- | --- |
| **Fields and wrong windows · 18–23 Dec.** Windows writes returned uncertain on consecutive days. [Simulated field recovery](docs/decisions/0006-independent-field-execution.md) exposed a late overwrite inside the setter, hidden document reuse and a focus race during keyboard fallback. None identifies the live cause. | Vary same-title windows, provider omissions, focus swaps and edits during delivery on both platforms. Independently inspect both destinations before retrying uncertain input. |
| **Stale coordinates · 18 Dec.** A [Windows transition](docs/decisions/0002-desktop-verification.md) produced a partial frame. A stable foreground window around dispatch cannot establish that the earlier pixels were current. | Compare model refresh and [optional click checks](docs/decisions/0014-click-revalidation.md) on moving targets and stable controls beside animation. Count missed moves and false blocks. |
| **False takeover · 18 Dec.** Two [macOS switcher attempts](docs/handoffs/2026-12-18-desktop.md) stopped 281 and 283 ms after click dispatch began. The user reported no intervention. | Distinguish an unmarked input event from a disabled monitor with reason codes. Isolate switcher selection from modifier release while retaining immediate local pause. |
| **Abandonment and lost references · 18 Dec.** Several Resolve attempts ended with the reference still present. A separate attempt [evicted the source](docs/decisions/0004-visual-working-memory.md). One phrase succeeded. | Inspect request contents before attributing a return or repeated observations to lost context. Test a second phrase after the source leaves recent images, checking timing, layout, earlier work and persistence after reopening. |
| **Shutdown and system stalls · 20 Dec.** A slow Windows storage operation appeared to start after a helper timeout. [Lower Moonshine CPU](docs/decisions/0011-local-speech.md) addressed worker load. Neither establishes the cause of lingering lag. | If repeated, align shutdown stages added in `33ce211` with helper exit, outstanding work and OS stalls. Compare with voice disabled. |

## Resolved or superseded symptoms

- **18–19 Dec** · [Windows pill startup and release](docs/decisions/0007-floating-pill.md) had distinct IPC and detached helper failures (`16d0f10`, `98ae0ba`). Hidden Accounts and late microphone readiness cues changed in `1e2879d`. Check the running checkout when an old symptom returns.
- **19–20 Dec** · Missing paths and invalid batch shapes wasted inference before dispatch. [Strict schemas](docs/decisions/0010-strict-desktop-tools.md) closed the empty/mixed shape gap. Host validation remains necessary. The 24 Dec failures passed these gates.
- **22 Dec** · Strict decoding broke continuation for ordinary unchanged clicks. `d80a375` restored that case. `0416d1b` fixed a [cancelled socket awaiting capture](docs/decisions/0015-native-steering.md). Neither guarantees incremental sends for revised work.
- **23–24 Dec** · Older runs lacked submitted speech and images. [Content capture](docs/decisions/0019-pill-diagnostics.md) and [replay](docs/decisions/0020-local-session-replay.md) now preserve decision evidence unless disabled. Files remain sensitive, local and unencrypted until deleted. Earlier gaps cannot be recovered retroactively.
