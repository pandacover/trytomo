# Offline field comparison · 2026-12-18

**Named field targeting avoided wrong-recipient writes in these simulations.** It also stopped when the intended field was safe but the provider could not prove uniqueness. One concurrent edit after the final comparison defeated every method. These are the frozen baselines. The [follow-up comparison](recovery.md) tests local execution, retained identity, capability fallback, readback recovery and a final value check.

## Reproduce

Run from the repository root with dependencies installed.

```sh
bun scripts/desktop-bench/fields/run.ts
bun test test/fields-eval.test.ts
bun run typecheck
```

The [runner](run.ts) sends scripted tool calls through the in-memory MCP server, permission gate and [shared executor](../../../src/main/computer/tools.ts). The [fixture](fixture.ts) simulates the desktop provider, including control identity, changes during dispatch, readback and placeholder images. It models the contract of Accessibility-tree traversal with a small inventory of controls. Native traversal and OS behavior require separate evidence. There are no model requests, real desktop observations or input. The [prior destination experiment](../optimistic/destination.md) uses different scenarios and remains separate.

## Matched task

Enter `Café` into the empty Find field of Project A in Editor. Two windows of that app exist. The intended field is usually unfocused. The script knows the correct names and a candidate pixel. That pixel can be wrong, including when the wrong window is already foreground at capture. Each method gets one attempt following the initial screenshot.

- **Role** clicks and queues typing in an ordered batch. The check requires the same window, app, text role, focus, editability and empty value.
- **Exact** also requires the original title and accessible name.
- **Direct** uses `inspect_field` with the exact app, title, name and empty value. Only a ready token leads to `write_field` in a separate tool call.
- **Point** uses `inspect_field_at` with the click coordinates and empty value. The provider derives all three names from the hit.
- **Filtered** adds all three known names to Point. Mismatches stop the attempt.

In one case a Find shortcut has no pre-input baseline. All five first see the same unknown verification and skipped typing. The executor returns a fresh frame. Each script then makes a new decision using its normal method.

## Results

These are **per platform**. The Windows and macOS runs returned identical counts on Linux under WSL. They share the same synthetic provider and use different platform settings and shortcuts. The 25 cases per method and platform yield 250 replays. They cannot predict native error rates or latency.

| Method | Correct completions | False stops | Unintended writes | Tool calls | Provider requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| Role | 7 | 3 | 6 | 51 | 162 |
| Exact | 7 | 4 | 4 | 51 | 158 |
| Direct | 6 | 7 | 1 | 65 | 82 |
| Point | 5 | 7 | 3 | 66 | 84 |
| Filtered | 5 | 8 | 1 | 64 | 80 |

The original recipient stays safe to fill in 14 of the 25 cases. A **false stop** means no text was delivered in one of those 14, even if refusing was justified by limited evidence. A **correct completion** requires the exact final text in that original, still-safe recipient. An **unintended write** reaches another recipient or an unsafe one, including a field with intervening edits. Scoring checks the recipient at delivery independently of the tool receipt. An ignored write scores neither completion nor false stop. We model a single delivery per text action, without partial keystrokes.

- **Ambiguous-match rejection** prevented writes into identical siblings and same-title windows. It also blocked valid work. Direct stopped seven times on available fields because of duplicate names or titles, incomplete searches, a missing window lookup or a genuinely windowless overlay.
- **Window and field identity** caught replacements before dispatch. Direct also filled the intended field after a last-instant focus switch that redirected typing. Point could bind a plausible sibling or the other window from the wrong pixel. Filtered rejected both.
- Every method stopped for protected, disabled and read-only fields and for edits visible at recheck. If the app inserted text *after* that check, typing appended to it and direct replacement overwrote it. Matching readback still returned `written`. Comparison and mutation are separate operations.
- When readback disappeared, the direct methods reported `uncertain` despite correct delivery. An ignored mutation produced the same receipt. Neither triggered a retry.

Tool calls include the initial screenshot. Provider requests count executor calls for observation, input, waiting, verification and field operations. On a stable task, Exact used two tools and seven provider requests. Direct used three tools and four provider requests. One field request can do multiple traversals and many native property reads. The counts omit work inside providers and include savings from early stops. They establish no speedup.
