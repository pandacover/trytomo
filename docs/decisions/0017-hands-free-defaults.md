# ADR 0017 · Hands-free defaults

Accepted and implemented · 2026-12-22 · [Architecture](../architecture.md) · [Launch settings](../../README.md#hands-free-steering)

> [ADR 0018](0018-resuming-compatible-batches.md) retains immediate revocation and allows a verified remainder to resume after a compatibility check during signed-in concurrent steering.

## Decision

New hands-free tasks in the pill use [minimal steering](0009-minimal-desktop-steering.md). The model receives confirmed instructions, recent observations and execution evidence. Users can choose a versioned plan with `TOMO_DESKTOP_MODE=planned`. Hosts still select a steering mode explicitly. Ordinary tasks, including new push-to-talk and typed tasks, keep on-demand observation.

Both steered modes use [concurrent replacement and local screen sampling](0016-concurrent-steering.md) and reconnect a WebSocket lost between decisions. A fresh connection starts with full context. [Native steering](0015-native-steering.md) remains available when replacement is disabled. Planned mode enables combined plan and action, combined final revision and reply, and interruptible stroke batching. The model can still use separate decisions. The executor checks authority and dispatches serially.

The listening menu discloses screen sampling before the user starts listening. Sampling runs only during authorized decisions. A changed screen can cause a fresh screenshot to be sent to the model. Ending the microphone leaves submitted work active. Pause or Stop ends sampling. Click revalidation remains optional.

Selecting [Moonshine](0011-local-speech.md) enables [local app indexing](0013-direct-launch.md) unless the user passes `--no-index-apps`. With input authorized, a unique exact command can launch an app locally on submission, including typed commands. Early launch still requires `--early-launch`. Launching with observation alone only supplies vocabulary. Voice consent, the default speech backend and billing choices are unchanged.

This record supersedes the default choices in [0008](0008-hands-free-steering.md), [0009](0009-minimal-desktop-steering.md), [0013](0013-direct-launch.md), [0015](0015-native-steering.md) and [0016](0016-concurrent-steering.md). The [runner](../../src/main/computer/run.ts) resolves explicit task options before environment settings and retains the choices through Resume. See the [README](../../README.md#replace-outdated-decisions-and-follow-screen-changes) for opt-outs.

## Evidence and limits

Minimal mode had the fastest median verified returns in both [simulated workflows](0008-hands-free-steering.md#evolving-tasks-comparison--2026-12-19). It also had the longest individual stall. Combined decisions and batching reduced requests on a small synthetic drawing. Idle reconnect preserved context in loopback tests. Its effect on live latency remains uncertain.

The [signed-in comparison](0016-concurrent-steering.md#live-sign-in-comparison) supported replacing obsolete decisions and tracking visual changes. It measured those features together on synthetic screens. It did not evaluate every new default together. Ordinary consecutive calls showed no consistent speedup, and discarded requests can count toward subscription usage.

[Hands-free tests](../../test/hands-free.test.ts) cover defaults, interruption, opt-outs and combined visual and voice corrections. [IPC tests](../../test/pill-ipc.test.ts) check the consent menu. [Moonshine tests](../../test/pill-moonshine.test.ts) check indexing and early launch settings. These tests use simulated devices and speech. Real desktop timing, visual churn and native launch reliability remain open.
