# Windows click regression test

On Windows, run the following from the repository root with Bun and Windows PowerShell 5.1 available.

```powershell
bun test test/computer/windowsClick.test.ts
```

Other hosts report a skipped test. From WSL, use `bun.exe` to exercise the Windows code when the Windows Bun installation is on the path.

The test compiles the production C# `PointAt`, click resolver and `Click` methods in a disposable directory. A synthetic UI Automation tree supplies the hit, ancestors, children, bounds and runtime IDs. No native input imports are compiled. Moving the simulated pointer can change the tree before the host checks it again. The recorder counts every simulated button press and release. This tests the host's decisions without opening a window, moving the real cursor or interacting with an app. It does not measure a live UI Automation provider's latency or behavior.

The same point falls inside a 36×36 label and outside its 13×13 radio button. The independent highlight search returns a smaller button behind the label. The click must activate the radio once and avoid that search, even when the search would exceed its budget. A plain drawing canvas must also receive one press. Ambiguity, disabled controls, interactive wrappers, incomplete traversal, provider faults, cancellation, user movement or a changed target during hover must leave the simulated button untouched. A partial delivery must release the button without a second press.

A stable double-click delivers two pairs. If the first pair changes the target, foreground window, pointer position or physical input state, the recorder must see exactly one pair and the host must report uncertain delivery. A sheet appearing before the first press blocks the entire gesture.

The fixture also pipes the C# resolver output into the shared TypeScript dispatcher. It checks a labelled Blade radio, a custom Timeline with and without a selected tool, and Zoom sliders inside passive, actionable and ambiguous rows. Changing the selected tool during hover must prevent input.

## Negative controls

These two changes were tested separately in disposable copies of `src/main/computer/platform/hostSource.ts` with the command above. Both produced the expected failures.

- Replacing `reply["control"] = LabelledHit(top, x, y, budgetMs);` with `reply["control"] = null;` failed with `outer label over smaller button missing native identity`.
- Removing `Str(hit, "hitId") != hitId ||` from the hover check in `Click` failed with `replacement during hover unexpected press count 1`.
