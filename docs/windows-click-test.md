# Windows regression tests with simulated input

On Windows, run the following from the repository root with Bun and Windows PowerShell 5.1 available.

```powershell
bun test test/computer/windowsClick.test.ts test/computer/windowsStroke.test.ts test/computer/windowsHistory.test.ts
```

All three tests skip on other hosts. From WSL, use `bun.exe` to exercise the Windows code when the Windows Bun installation is on the path. The fixtures replace native input with recorders. They cannot measure live UI Automation provider latency, confirm how an app exposes its controls or verify the result of an edit.

The shared dispatcher accepts ordinary observed targets and direct screenshot coordinates. The native fixtures also cover verified delivery when the adapter supplies a hit token. The semantic editor and toolbar prerequisites described in the [v0.1.63 investigation](resolve-pauses.md#historical-v0163-regression-cases) belong to that release.

## Clicks and toolbar controls

`windowsClick.test.ts` compiles the production C# `PointAt`, click resolver and `Click` methods in a disposable directory. A synthetic UI Automation tree supplies the hit, ancestors, children, bounds and runtime IDs. Moving the simulated pointer can change the tree before the host checks it again. The recorder counts every simulated button press and release.

The same point falls inside a 36×36 label and outside its 13×13 radio button. The independent highlight search returns a smaller button behind the label. The click must activate the radio once and avoid that search, even when the search would exceed its budget. A plain drawing canvas must also receive one press. Ambiguity, disabled controls, interactive wrappers, incomplete traversal, provider faults, cancellation, user movement or a changed target during hover must leave the simulated button untouched. A partial delivery must release the button without a second press.

A stable double-click delivers two pairs. If the first pair changes the target, foreground window, pointer position or physical input state, the recorder must see exactly one pair and the host must report uncertain delivery. A sheet appearing before the first press blocks the entire gesture.

The host marks verified passive hits as `pointOnly`. The fixture covers documents, panes, text, separators, a gap in a group and a status bar without a runtime ID. The last two receive a Shift-modified right double-click without a tree scan. The hit token must fail at an adjacent pixel, after a change to the parent’s identity or bounds, or when a child covers the point. A change after Shift goes down or between presses must stop further input and release Shift. Labelled radio buttons still require native IDs.

The fixture also pipes the C# resolver output into the shared TypeScript dispatcher. It checks a labelled Blade radio, a custom Timeline with and without a selected tool, and Zoom sliders inside passive, actionable and ambiguous rows. Changing the selected tool during hover must prevent input.

One synthetic document contains a Background swatch, a canvas, a Rectangle radio inside its label and an Undo toolbar button. All four share a full-size wrapper that handles clicks for the editor. Each point must resolve to the intended control and receive one press and release without a tree scan. A link, button, focusable wrapper or mismatched bounds must block input. Replacing the wrapper during hover must also stop the click. See the [panel control tests](resolve-pauses.md#toolbar-verification) for toolbar buttons that need a tree inspection.

## Undo and Redo with keyboard focus

`windowsHistory.test.ts` compiles the production focus lookup and key guard. A stable edit field receives one simulated Ctrl+Z. The lookup omits the field name and value. The guard rechecks both the focused control and its editing scope, which identifies the enclosing document and window. A different document reusing the same field ID, a missing scope, a disabled or password field, a broken ancestor chain or a dialog must prevent delivery. A focused Undo button uses a separate check against the control at its screen point.

Run `bun test test/computer/historyFocus.test.ts test/computer/dispatch.test.ts` on any host. These dispatcher tests cover history shortcuts when the adapter can identify a focused document, regular keyboard input when it cannot, and changes to focus or scope before delivery.

## Inline color palettes

The Windows host recognizes an unnamed, handleless UI Automation window containing up to 16 buttons. The swatches can sit directly beside the collapsed picker or inside one unnamed, noninteractive group beside it. The picker may come first or last. The host uses this structure to recheck a reported swatch during native delivery.

The fixture covers the original one-swatch row, multiple swatches, a reversed row with a Fill color picker, and a Foreground row without an invokable wrapper. It replays these under an unfamiliar process name. An Account panel in a window titled Editor must fail. Overlapping targets, unexpected actions, missing or expanded pickers, and changes to the row or wrapper on hover must prevent input.

On the first lookup at a new point, Windows can report a full-size backing image while the provider resolves the topmost control. The host checks that point again once within the original time limit. If the hit changes, both layers must belong to the same verified workspace. The new hit must be a verified inline palette control, a selection or toggle button, or a verified canvas. An unrelated image, a different document or a change after hover stops the action. The host never retries a press.

### Original Excalidraw regression

With Rectangle selected in Excalidraw on Windows Chromium, the light blue Background button is named `#a5d8ff`. Both inline color rows report `IsModal=true` even while their pickers are closed. On Helium, the swatches share a passive group inside the row. The collapsed Background button sits beside that group. The editor accepts keyboard focus and its full-size event delegation wrapper does not. The first point lookup can also return the underlying canvas while Chromium resolves the swatch.

The grouped fixture uses the retained element ID returned by `ui_elements`. The native hit must identify the palette even when a full tree scan would mark the window modal. Replacing the group on hover must stop delivery.

For a live check, start a blank drawing, select Rectangle and ask Tomo to click the light blue square under Background. Verify that Background becomes `#a5d8ff`, Stroke stays unchanged and Rectangle remains selected. Repeat with the color picker expanded and confirm the inline swatch is blocked.

## Freehand strokes on a web canvas

Windows may report a web canvas as an unnamed image that supports Invoke. A click handler alone does not establish a drawing surface. For one stroke, the adapter checks the image's accessible fallback text, its enclosing document and the bounds of the entire path. It rechecks the same canvas after moving the pointer. A closed outline can finish where it started. Grouped strokes and the fallback for an indirect canvas hit also require a selected drawing tool in that document.

The click fixture covers a selected Draw toggle, a canvas with a click handler and a full-size event delegation wrapper. A changed tool, different document, popup, link, extra control or changed canvas must prevent the press. Every sampled point must stay inside the canvas, even when both endpoints fit. The stroke fixture checks that the host passes the full path to the verifier, leaves an existing user drag alone and recovers a failed release.

## Negative controls

These two changes were tested separately against the original resolver in disposable copies of `src/main/computer/platform/hostSource.ts` with `bun test test/computer/windowsClick.test.ts`. Both produced the expected failures.

- Replacing `reply["control"] = LabelledHit(top, x, y, budgetMs);` with `reply["control"] = null;` failed with `outer label over smaller button missing native identity`.
- Removing `Str(hit, "hitId") != hitId ||` from the hover check in `Click` failed with `replacement during hover unexpected press count 1`.
