# ADR 0010 · Constrain desktop tool arguments during generation

Accepted · Implemented 2026-12-20 · [Architecture](../architecture.md)

This amends the minimal computer call and masked history in [ADR 0009](0009-minimal-desktop-steering.md) and the model-facing arguments in [ADR 0008](0008-hands-free-steering.md). The execution and steering rules stand.

## Context

In one Windows minimal task, Terra Medium spent 21.2 seconds generating nine rejected computer proposals out of 19. Eight failed a custom check at the root. The local schema required exactly one of `actions` and `strokes`. Publishing its property list lost that refinement, and the runtime sent `strict: false`. Both an empty object and both arrays together passed the published schema offline. Masking prevents attributing the eight failures to particular argument values.

## Decision

Request [strict function calling](https://developers.openai.com/api/docs/guides/function-calling/#strict-mode) for Tomo's desktop, clarification and plan tools on HTTP and WebSocket. Keep the assistant free to reply in text. The opt-in belongs to the in-process tool server. External MCP tools, ToolSearch and other servers retain their own behavior. Never retry a rejected schema in non-strict mode.

- Derive [Responses parameters and decoding](../../src/main/agent/runtime/strict.ts) together from the Zod input schema. Follow the [supported schema subset](https://developers.openai.com/api/docs/guides/structured-outputs/#supported-schemas). Close every object, require every declared key, share repeated objects by reference and use nested `anyOf` for alternatives. An unused optional or defaulted field takes `null`. A final unchecked action can send `expect: null` without generating every predicate.
- [Minimal computer calls](../../src/main/computer/inputs.ts) require a single `batch` whose only member is a nonempty `actions` or `strokes` array. The two closed alternatives cannot overlap. Reject bare arrays, missing wrappers and mixed proposals locally too. Keep the provider call and result paired, replacing historical arguments with the explicit string marker `[arguments withheld]`. The model gets receipts and permitted observations without seeing an empty object presented as a successful edit.
- Ordinary and planned calls keep the top-level `actions` array. An enabled nested `computer` uses the same schema. Decode only declared optional nulls on the matching branch before masking, ordering, permissions and validation. Preserve false, zero, empty strings, required nulls, unknown keys and array positions for local checks. Disabled extensions remain unavailable. A plan-only update can set enabled extensions to null.
- Keep [ordered plan and action calls](0008-hands-free-steering.md#combined-decisions-experiment--2026-12-19) available. The host checks the revision before a nested batch, so a rejected action can leave a valid plan in force. Combined actions and final replies are mutually exclusive locally. Minimal mode still permits only one tool call per decision.

## Consequences and checks

The provider constrains structure. The host still checks values, current instructions, permissions, plan freshness, verification and interruption before continuing input. Correct structure cannot establish that a target is safe or a result is correct. Explicit nulls increase the size of detailed checks. No model, scheduling, permission or planning default changed.

WSL [HTTP tests](../../test/desktop-strict.test.ts) validate the serialized schemas independently with Ajv and exercise decoding against simulated desktops. [Loopback WebSocket tests](../../test/context-reuse.test.ts) check nested and standalone actions, masking and recovery. The [current council controls and pinned replay](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/council/README.md) passed offline, including the historical checksum and report comparison.

Windows Bun also passed 35 offline checks against the WSL source across the strict tool, minimal computer, minimal runtime and council product tests.

### Windows endpoint smoke test

Four Windows Bun runs used Tomo's ChatGPT WebSocket connection with a synthetic 320 × 220 grayscale canvas. Each task requested two independent horizontal lines. All used medium reasoning.

| Mode | Model | Requests | Function calls |
| --- | --- | ---: | ---: |
| CLI | Terra | 5 | 4 |
| Minimal | Terra | 2 | 1 via `batch.strokes` |
| Minimal | Luna | 2 | 1 via `batch.strokes` |
| Planned with nested action, final reply and stroke batching enabled | Terra | 3 | 3 including a nested computer action |

Every completion echoed `strict: true` for every advertised tool, including the field tools. All nine returned calls passed Ajv against the schemas sent. Each run delivered two simulated drags, matched the target pixels exactly and returned DONE with no validation or tool errors. No physical desktop or microphone participated. This checks endpoint compatibility on one drawing task. It does not establish a latency improvement, a rejection rate on other tasks or native delivery reliability.

### Luna Medium comparison

The [live pilot](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/strict/README.md#live-luna-medium-pilot) stopped after the first baseline drawing on `a3be159`. All four computer proposals passed validation. The task returned DONE with an exact image after seven drags, including one prohibited retrace. The trajectory check caught a failure that final pixels alone could not reveal. No strict trial ran, leaving the comparative effect unmeasured.
