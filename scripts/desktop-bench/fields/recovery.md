# Field recovery and local execution · 2026-12-18

**Retaining the established field recovered two of the original 25 tasks on each simulated platform.** Local execution eliminated 15 scripted decisions without changing which tasks completed. A fresh read reconciled one completed write. The last value check caught an edit during preparation in the additional cases. It could still overwrite an edit made inside the setter.

## Reproduce offline

```sh
bun scripts/desktop-bench/fields/run.ts
bun scripts/desktop-bench/fields/recovery.ts
bun test test/fields-eval.test.ts test/recovery-eval.test.ts
```

Add `--details` to the second command for every result. The [runner](recovery.ts) exercises the production [desktop tools](../../../src/main/computer/tools.ts), permission gate and normalized verification over in-memory MCP. The [provider](recovery-provider.ts) **simulates** the native operations and their availability. Its switches isolate each change with all others off, then combine them. They are absent from production. Helper tests exercise the real [C#](../../../test/windows.test.ts) and [Swift](../../../test/macos-fields.test.ts) logic separately with substituted providers.

The original [fixture](fixture.ts), [policies](run.ts) and [baseline tests](../../../test/fields-eval.test.ts) remain frozen. A [second test](../../../test/recovery-eval.test.ts) compares each Direct replay's receipt status, provider call sequence, availability, deliveries and scores against the original. The extra cases use the same simulated prior contract. Each task asks for `Café` in the empty Find field of Project A. Known section names and candidate points are task inputs. Receipts and current permissions control the script. Only the scorer uses the actual recipient, hidden document changes, availability and final value. A repeated delivery counts as a failure.

## Results per platform

Seven policies × 57 tasks × two platforms gave **798 replays** on Linux under WSL. The tables below apply separately to Windows and macOS. Both used the same events with platform shortcuts, alternative traversal methods and readback behavior. Neither table estimates native error rates.

- **Complete** requires exact final text in the correct, safe field with one delivery. **Verified** is the subset with matching readback. **False stop** means no delivery despite an available recipient, even when caution was justified.
- **Wrong** counts another recipient or context. **Overwrite** counts replacement of intervening text. These are disjoint here and sum to unintended writes. No arm clicked or issued a separate typing action. Keyboard fallback is counted at the receiving field.
- **False success** counts a `written` receipt without a correct final outcome. This includes a later edit after accurate readback. It measures the risk of using a receipt as task completion. No model generated a claim. **Uncertain** counts unresolved receipts, including a known current mismatch.
- **Decisions** count each scripted tool request and a final assessment unless interrupted. **Extra** sums decisions beyond three per attempt. **Requests** count provider calls including captures, excluding internal property reads.

### Original 25 cases with 14 available fields

| Policy | Complete | Verified | False stop | Wrong | Overwrite | False success | Uncertain | Decisions | Extra | Requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | 6 | 5 | 7 | 0 | 1 | 1 | 2 | 90 | 15 | 82 |
| Identity | 8 | 7 | 5 | 0 | 1 | 1 | 2 | 90 | 15 | 82 |
| Fallback | 6 | 5 | 7 | 0 | 1 | 1 | 2 | 90 | 15 | 82 |
| Local | 6 | 5 | 7 | 0 | 1 | 1 | 2 | 75 | 0 | 92 |
| Recovery | 6 | 6 | 7 | 0 | 1 | 1 | 1 | 90 | 15 | 82 |
| Last read | 6 | 5 | 7 | 0 | 1 | 1 | 2 | 90 | 15 | 82 |
| Combined | 8 | 8 | 5 | 0 | 1 | 1 | 1 | 75 | 0 | 92 |

The [ordinary Exact click and type baseline](README.md#results) completed seven with four false stops, four unintended writes and 158 provider requests. It aimed four clicks at another field or window in `click-sibling`, `duplicate-field`, `other-window` and `wrong-duplicate`. Its late edit appended to intervening text. Direct overwrote it. The combined method still declined five available fields with ambiguous names or titles, no complete initial inventory, missing window evidence or an overlay without a window.

### Additional 32 cases with 17 available fields

| Policy | Complete | Verified | False stop | Wrong | Overwrite | False success | Uncertain | Decisions | Extra | Requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | 4 | 0 | 13 | 3 | 1 | 5 | 5 | 113 | 18 | 122 |
| Identity | 4 | 0 | 13 | 2 | 1 | 4 | 5 | 113 | 18 | 122 |
| Fallback | 10 | 6 | 6 | 3 | 1 | 4 | 6 | 121 | 26 | 138 |
| Local | 4 | 0 | 13 | 3 | 1 | 5 | 5 | 95 | 0 | 130 |
| Recovery | 4 | 3 | 13 | 3 | 1 | 5 | 2 | 113 | 18 | 122 |
| Last read | 4 | 0 | 13 | 3 | 0 | 4 | 5 | 113 | 18 | 122 |
| Combined | 10 | 9 | 6 | 2 | 0 | 2 | 3 | 96 | 1 | 139 |

## What changed

1. **Identity.** Direct validation of the retained object recovered `incomplete-recheck` and `ambiguous-recheck`. Swapping the enclosing document object while preserving the window, AXDocument and field identity stopped the new path. Both methods failed when every observable identity remained unchanged despite a logical document swap (`opaque-reuse`).
2. **Fallback.** Two section matches, two keyboard fills, a missing hit with independent exact names, focus and containing bounds, and a complete alternative tree query recovered six tasks. Only Fallback and Combined could express the supplied section, so they also rejected a renamed section on the same node. A complete alternative query models UIA FindAll or an AXChildren range read after navigation or array failure. Initial incompleteness with no such evidence still stopped. **One regression** appeared when focus moved after the final keyboard check. Input reached a sibling. The keyboard cases assume explicit editability, empty prior text and no usable direct setter. On macOS they assume AXSelectedText is settable but no current selection can be read. The simulation counts one delivery, modeling a first character on macOS and a packet on Windows. It cannot predict event timing or partial text.
3. **Local execution.** The script uses a final `fill_field` for known names. The three point tasks keep separate calls. After Cmd+F or Ctrl+F with no source baseline, the result stayed unknown. A separate inspection and one bound write still completed the original task. Local execution used three decisions and two captures versus five and three with separate calls. Contradiction, takeover and permission loss blocked further input. Final captures on failed inspections increased request counts.
4. **Recovery.** Targeted readback resolved a transiently missing read, an applied setter error and two delayed writes. Permanent read loss stayed uncertain. An ignored write reported unchanged and a subsequent edit reported changed. No retries or undo occurred. The keyboard race returned uncertain on both platforms. A fresh read still found the original field unchanged after focus moved. That observation did not exclude input elsewhere.
5. **Concurrent edits.** A last read stopped `during-check` after a human edit during preparation. In `late-edit`, the setter overwrote text after that read with exactly the same observed evidence as a stable write. In `readback-then-edit`, the user changed the field after readback. That change survived and made the earlier receipt insufficient to establish the final outcome. Neither provider models atomic compare-and-set.

**Timing.** One run of all 798 replays took about 0.7 seconds, including in-memory MCP setup, with no model, native waits or desktop access. Using only the [earlier assumptions](../optimistic/destination.md#results--2026-12-18) of 2 seconds per decision and 200 ms per capture, the missing-baseline pair saves 4.2 simulated seconds from these two components. Actual wall time depends on model latency, field reads, fallback, readiness and capture. Provider call counts omit traversal cost and reconciliation delays.
