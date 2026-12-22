# ADR 0005 · Inspect a field before replacing its value

Accepted scope · Implemented 2026-12-18 · [Architecture](../architecture.md)

[ADR 0006](0006-independent-field-execution.md) supersedes the repeated global search, separate-decision requirement and exclusion of automatic keyboard fallback below. The standalone tools and original evidence remain relevant.

## Context

[ADR 0002](0002-desktop-verification.md) requires confirmation to continue an input batch. The [destination experiment](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/optimistic/destination.md) showed that a focused text field can be the wrong recipient. Focus can also move after its last check. The experiment assumed a known inventory of controls. It did not establish that Windows or macOS could supply that inventory.

## Decision

Restore five capabilities on demand in the [shared desktop executor](../../src/main/computer/tools.ts). Keep ordinary mouse and keyboard actions available without a field scan. The implementation uses separate inspection and write calls so the model can act on evidence from this attempt.

| Capability | How it works |
| --- | --- |
| Accessibility-tree traversal | Search the foreground window locally through [Windows UI Automation](../../src/main/computer/windows.cs) or [macOS Accessibility](../../src/main/computer/macos.swift). Return comparison codes. Keep observed names, values and native objects inside the helper. |
| Named field targeting | Match exact app, window title and accessible name independently of keyboard focus. When some strings are unknown, hit-test the visible field under a screenshot point without clicking. Derive missing identifiers locally and check all supplied ones. |
| Ambiguous-match rejection | Require one matching window and one matching text field, counting even disabled or protected duplicates. Stop on a partial search, inaccessible branch or exhausted budget. |
| Window and field identity | Bind the live recipient to a single-use token. Re-resolve and compare window, process, element, metadata, safety and expected prior text at dispatch. For a point, recheck the frame and hit too. A unique replacement still fails the identity check. |
| Direct native field writes | Replace the full value on the bound object with UIA `ValuePattern.SetValue` or AX `AXValue`. Require an exact readback from the same recipient for `written`. Report `uncertain` after possible delivery without proof. Never auto-retry or inject keystrokes as a fallback. |

Observation permission covers comparisons. A token is returned only with input permission. The [contract](../../src/main/computer/fields.ts) requires an explicit expected prior value even for an empty field. A capture, intervening desktop action, new inspection or write attempt invalidates the token. A field call ends the current plan. Stop and takeover still cancel locally. Input already dispatched can finish.

The active window must have a nonempty title. Windows enumerates visible top-level windows, then scans UIA Edit controls and compares HWND, owner and control process IDs, runtime IDs, live elements and available automation ID. macOS compares windows from running applications of the same localized name, AX objects, process, role and available document and element identifiers. It uses AX title or description for a text field, search field or text area. Secure fields are excluded. An unsupported AX subrole needs separate evidence of non-protection. AX reporting a supported subrole with no value counts as no secure subrole.

Both helpers cap a traversal at 2,048 nodes and check a five-second request budget including readback. AX also limits each process to 128 windows and a hit to 64 ancestor steps. Individual provider calls can block beyond those budgets. A transport timeout closes the helper. These limits bound work and can reject legitimate forms. The providers can omit virtualized controls or reuse identifiers, so a completed search describes the exposed tree only.

## Consequences and checks

A genuine windowless overlay is outside this contract. Failure to obtain a window or a pre-input baseline proves neither an overlay nor a successful transition. Keep an unknown result unknown and skip the remaining batch. A fresh decision can inspect a currently identifiable window independently. Existing focus-based transition checks remain available for overlays.

The [scripted workflow](../../test/field-workflow.ts) went through the model runtime, permission gate, executor and helper protocol. Both resolvers found an unfocused field from a screenshot point with only a window filter, wrote `Café`, matched it by name and rejected a second write after another window of the same app came forward. [Windows PowerShell tests](../../test/windows.test.ts) compiled the production helper and exercised its C# dispatch against substituted UIA and Win32 providers. [Swift tests](../../test/macos-fields.test.ts) ran the shipped resolver and frame logic against synthetic AX calls on Linux. The full macOS helper still needs compilation on a Mac. No live desktop or model was used.

In [250 matched simulations](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/fields/README.md), each method ran 25 cases per platform with 14 available targets. Per platform, exact click verification and typing completed seven, stopped on four available fields and made four unintended writes. Named field targeting with Direct native field writes completed six, stopped on seven available fields and made one unintended write. It used 65 tool calls and 82 provider requests versus 51 and 158. One request can perform many native reads. These counts do not measure latency.

Two limits matter even with successful readback. A plausible wrong pixel can bind the wrong field when identifiers are omitted. Also, the final comparison and setter are separate operations. In the late-edit case the setter overwrote intervening text and still read back the replacement. Never treat readback as proof of intent, absence of concurrent edits or persistence. Keep this path optional. Before changing batching policy, measure coverage, false stops, wrong recipients, concurrent edits and latency on equivalent disposable native workflows.
