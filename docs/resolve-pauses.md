# Investigating a pause in DaVinci Resolve

## Native evidence

| System | Resolve version | Result |
| --- | --- | --- |
| Windows host available through WSL | Unavailable | No Resolve installation found in the default directory or registered installations. No native edit was attempted. |
| macOS | Unavailable | No Mac available for this investigation. |

Neither system has a confirmed failure location. A matching synthetic failure cannot establish the cause of a pause in Resolve.

## Capturing an authorized reproduction

1. Use a disposable local project with a generated solid color clip, a single video track and no accounts, imported media or private filenames. Record the exact Resolve build, OS version, display scale, UI language and Tomo commit. Use only existing screen and control permissions. If access is unavailable, record that limitation and stop.
2. On the Edit page select the clip with Selection active. Ask Tomo to open Inspector and change Zoom from 1.00 to 1.10. Record the intended edit, active panel, selected tool, last completed step, first paused step and whether a click occurred. If the reported edit differs, reproduce that edit separately. Record a successful run as such.
3. With a debugger attached to the development build, inspect the `pointAt` result in `dispatch.ts`. Retain the native point `{x,y}`, the `PointHit` including its ancestor chain and the existing `uiTree` result for that same window. Use the normal authorized `ui_elements` tool to obtain a tree before the attempt if needed. If the window or layout changed, discard the pair. Record the fixed reason from the dispatch decision or tool result. Do not call click, invoke or any input primitive from the debugger.
4. Filter the data locally with `bun scripts/resolve-fixture.ts`. It reads one JSON object from standard input with keys `point`, `hit`, `tree` and `reason`. The first three use the platform shapes above. Use a private pipe or a temporary file outside the checkout with owner-only permissions. Avoid pasting raw data into a shell command, log, issue or chat. Destroy any raw temporary file after filtering.
5. Review the result before sharing. It uses a 1000 × 1000 window-relative coordinate space, per-observation aliases, allowlisted vocabulary and up to 40 relevant controls. Missing names or IDs remain unknown. The output omits titles, field values, original IDs, paths and images. Preserve the reason, truncation and modal flags. Record a hover replacement separately as a boolean determined locally from the native comparison. Aliases cannot establish continuity across captures.
6. Recreate any confirmed case in the replay test using the filtered target, point and relevant controls. Use synthetic placeholders for any approval details. Record the expected result from an independent observation and keep the OS and build with the fixture. Repeat with a dialog over the same point and a simulated file overwrite. Never authorize an actual overwrite to test the guard.

## Current regression checks

Run `bun test test/computer/resolveReplay.test.ts test/computer/dispatch.test.ts`. The synthetic fixtures cover ordinary controls, unfamiliar roles, missing accessibility data, and a replacement under the pointer. They check that Tomo can use the observed target and that actual target drift prevents input. The general-purpose human approval queue is exercised in `test/chat.test.ts` and the [desktop decision replay](desktop-decisions.md).

## Historical v0.1.63 regression cases

The following observations and fixtures describe the pre-restoration dispatcher at `a673a45`. Use that revision to reproduce the historical policy decisions.

Run `bun test test/computer/resolveReplay.test.ts`. The test feeds synthetic Windows, macOS and Linux controls through the shared dispatcher. A fake adapter checks the target identity and any required control state after hover before counting a press. The replay never launches Resolve, moves the pointer or overwrites a file. The examples model possible accessibility data. They cannot establish which roles or states a particular Resolve build exposes.

| Synthetic case | Expected decision | Simulated presses |
| --- | --- | --- |
| Inspector, Inspecteur, Timeline, Zoom in a row | `routine` | 1 each |
| Inactive Media Pool button with its own state | `routine` | 1 |
| Only a neighboring button reports state | `ambiguous` | 0 |
| Media Pool state changes on hover | `target_changed` | 0 |
| Identified passive surface without a panel name or selected tool | `routine` | 1 |
| Same unnamed surface with unknown actions | `ambiguous` | 0 |
| Unidentified overlay | `ambiguous` | 0 |
| Modal over the same point | `unsafe_ancestor` | 0 |
| Replacement after hover | `target_changed` | 0 |
| Overwrite declined | `approval_denied` | 0 |
| Replacement content changes during approval | `target_changed` | 0 |
| Fresh approval for the exact destination and content | `approval_required` with approved outcome | 1 |
| Repeated request for the same overwrite | `repeat_blocked` | 0 |

## Toolbar verification

Run `bun test test/computer/panelControls.test.ts test/computer/routine.test.ts test/computer/flexiblePoints.test.ts`. A verified tab or toggle button with compatible actions needs no tree scan. The same applies to an unfamiliar button that exposes only select, toggle or expand actions.

An unfamiliar button with a generic press or invoke action needs one inspection regardless of its placement. The dispatcher must find exactly one enabled control with the same native ID, role, name and bounds. By default that control must report `checked`, `selected` or `expanded`. A value of `false` identifies an inactive control. A missing value supplies no evidence. The Media Pool replay uses `checked` on Windows, `selected` on macOS and `expanded` on Linux.

A matched local command such as Preview sequence or Shuffle photos can work without toggle state. A field other than Search, Filter or Find, or an enabled consequential action such as Send, rules out this exception in the same panel. A verified native select or expand action can disambiguate Sort order. For macOS pop-up buttons and menu buttons, Sort order requires `AXShowMenu` as the sole action. Place order still requires approval.

A split button has a primary action and a menu. The menu’s expanded or collapsed state cannot establish what the primary action does. The Windows fixture checks a Go split button in a Compose toolbar when UI Automation supplies no form role. Even if the inspection sees only the toolbar, the dispatcher sends zero presses. Expand-only controls can still open directly.

The adapter scans the window for modals, truncation and duplicate identities before limiting the inspection to the target’s native panel. An enclosing form takes precedence over a nested toolbar. Without a verified boundary the dispatcher uses the entire window. The adapter repeats the same check before input, so an unrelated timecode can change while playback starts. Exact approvals always retain the full form check.

The tests cover clicks, invocation by retained element ID and Space on a focused button. They check that the dispatcher passes the inspected controls to the adapter for verification before input. A stale or duplicate match, an unknown action or a sensitive form prevents routine activation.

## Platform fixtures

On all three platforms, a direct hit on an enabled, nonmodal surface with an explicitly empty action list can support a routine click without a tree scan. The adapter can mark a verified passive point `pointOnly` even when the surface lacks a name or native control ID. This also supports modified, right and repeated clicks. The adapter rechecks the hit token against the window, coordinates and geometry before each press. A failed lookup or missing action list cannot establish a passive point.

On Windows, also run `bun test test/computer/windowsClick.test.ts`. The [Windows fixture](windows-click-test.md) passes the production resolver’s hits and simulated tree to the dispatcher. A slider needs range support and explicit evidence that its DataItem or ListItem wrapper is passive. Selectable, invokable and unknown rows stop before input.

Run `bun test test/computer/macos.test.ts test/computer/desktopDecision.test.ts` to check direct Inspector hits in a simulated window with 650 controls. Changing status text leaves the target valid. A sibling sheet appearing during hover prevents the press. Both cases avoid a window-wide scan.

Run `bun test test/computer/linuxAccess.test.ts test/computer/atspi.test.ts` for the simulated Linux bridge and accessibility tree. These tests check retained control IDs and block history shortcuts when the document changes under the same focused control. The AT-SPI tree test needs Python 3 and runs without a display.
