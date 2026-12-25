# Tomo

Start with [Tomo's architecture and decision records](docs/architecture.md) for the overall design, what works today and what remains open. [Tomo's domain language](docs/domain-language.md) defines the vocabulary.

Tomo targets two desktop operating systems, **Windows and macOS**. WSL runs the Windows adapter. Native Linux desktops are outside the project scope.

This branch has a headless model runtime, an [optional floating pill](#try-the-optional-floating-pill) and a [terminal runner](src/main/computer/cli.ts) for trying one instruction on a visible desktop. The [shared foundation](docs/shared-foundation.md) is an earlier design proposal. The runner starts no persistent service. The optional pill shares its ChatGPT sign-in on the same OS.

## Try computer use

Tomo detects your desktop automatically. Keep the target on the primary display.

- **Windows** requires Windows PowerShell (`powershell.exe`), including when running from WSL. Avoid elevated apps.
- **macOS 14 or later** requires Swift from Xcode or the Command Line Tools (`xcode-select --install`). In System Settings → Privacy & Security, allow your terminal to use Screen Recording for screenshots and Input Monitoring for takeover, even in `look` mode. Enable Accessibility for `allow` and for optional field checks in `look` mode. Screenshots still work without Accessibility in `look` mode. Restart the terminal after changing permissions.

Use a **disposable desktop**. Tomo sends the instruction, screenshots and tool results to OpenAI. Field comparisons expose status codes and optional one-use references. With input permission, it shares your mouse and keyboard and can affect any focused app, including a terminal. It can also replace a field in the foreground window without moving keyboard focus. Keep private content and signed-in accounts off the test desktop.

1. Install dependencies with `bun install --frozen-lockfile`. Run `bun run computer`. The first time, sign in with your ChatGPT account in the browser and authorize Tomo. No API key is required.
2. Close the sign-in tab, open a blank editor and return to the terminal. Enter an instruction such as “Type Blue moon, select the last word and replace it with sun. Check the result.”
3. Type `allow` for observation and input or `look` for observation only. Observation includes screenshots and local field comparisons. Anything else cancels. You have five seconds to bring the editor to the front.
4. Watch the editor. **Move the mouse or press a physical key to take over.** Ctrl+C in the terminal also stops the attempt. Check the editor for partial changes. Input already sent cannot be undone by Stop.

The runner reuses the sign-in across attempts. Use `bun run computer --login` to sign in separately or `bun run computer --logout` to sign out. Neither command enables desktop access. The encrypted account file lives in `~/.config/tomo-computer/` (or under `XDG_CONFIG_HOME`). Windows protects the sign-in with your user account through DPAPI. On macOS, Tomo encrypts it with a key stored in Keychain.

Only `bun run computer --api-key` uses `OPENAI_API_KEY`. A failed ChatGPT sign-in never switches to API billing. The terminal and pill default to GPT-6.1 Terra (`gpt-6.1-terra`) with medium reasoning. To override the model, set `TOMO_MODEL` to a model available to your account that accepts images and strict function calls, such as `gpt-6-luna`. The runner ignores `OPENAI_BASE_URL`.

A short typing chunk can finish after Stop. Synthetic or remote input may not trigger takeover.

Each attempt starts a fresh model session. The terminal runner limits attempts to five minutes with no fixed turn count. Tomo reuses one WebSocket for the attempt, sending just the latest tool result when the prior context still matches. It sends the current history again when masking action arguments or removing older screenshots changes that context. If the connection fails, Tomo can continue over streaming HTTP with the same sign-in.

On Windows, Tomo can inspect open windows with Win+Tab and search with Win+S. On macOS, it can switch apps with Cmd+Tab, cycle windows with Cmd+Backquote and search Spotlight with Cmd+Space. On both platforms, Tomo is prompted to prefer identifiable open apps, check search results by name before launching and confirm the relevant account or profile.

The model chooses when to look, move, click, type, press a shortcut, scroll or drag. The terminal shows action names and model text. Check the actual result in the app.

Tomo uses [strict function calling](docs/decisions/0010-strict-desktop-tools.md) for desktop actions, observations, field operations, clarification and plan updates. OpenAI constrains the arguments during generation. Tomo still checks permissions, values and execution order locally. A schema rejection never turns strict mode off. In the model-facing JSON, unused optional fields take `null`. For example, `{"actions":[{"kind":"press_keys","combo":"Tab","expect":null}]}` presses Tab once without a final focus check.

For mouse and keyboard input the model sends a single ordered array of actions to the `computer` tool. Tomo returns one screenshot after the batch, even for a single input. If loading or a window animation leaves the target unclear, the model can request another screenshot with `look_at_screen`. Within a batch, Tomo runs actions in order and checks the expected state locally before sending the next input. A missing or failed check skips queued mouse and keyboard input. A final named field edit can sometimes proceed independently. Tomo needs a fresh image before choosing another pixel target. Stop and takeover cancel the run without a final capture.

For these batches, Tomo starts listening for app switches and accessibility changes before sending input. After input, it waits for 32 ms of quiet following a change, or 250 ms if no event arrives. It then checks whether the foreground app responds. Windows also checks for busy cursors. The wait and readiness checks share a one-second limit. If the app stays busy, Tomo stops the batch and returns the current screen. A responsive app can still be loading, so the model must check the result.

For a single key or shortcut, Tomo uses `press_keys`. To select the previous word, use `Ctrl+Shift+Left` on Windows or `Option+Shift+Left` on macOS. For literal text, Tomo uses `type_text`. If a shortcut is invalid, Tomo rejects the entire batch before sending input and reports the reason without echoing the rejected keys.

### Steer a desktop task from a host

The terminal still runs one instruction. A TypeScript host can use [createComputerTask](src/main/computer/run.ts) to keep one task across attempts in the same process. Run `bun test test/steering.test.ts` for a [working offline example](test/steering.test.ts) with a disposable draft, scripted responses and no credentials or desktop access.

```ts
import { createComputerTask, type ComputerTaskRequest } from './src/main/computer/run'

// The host supplies current permissions and a target check for each attempt.
export function editCaptions(access: () => ComputerTaskRequest) {
  const task = createComputerTask('Finish the captions in the current project.')
  let attempt = task.start(access())
  return {
    task,
    get result() { return attempt },
    async handOff() { // “Wait, let me try.”
      task.pause()
      await attempt // Wait for the helper to release the desktop before editing.
    },
    carryOn() { // Only when the user asks to resume after editing.
      task.guide('Actually use the previous style.')
      attempt = task.resume(access())
      return attempt
    }
  }
}
```

Use the same request fields as [runComputer](src/main/computer/run.ts) except for the instruction. Supply a fresh request on resume. The `open(takeover)` factory must be able to open a new helper on each call. Pass the current `permissions` object and keep it current during the attempt. Use the attempt's abort signal for cancellation. The required synchronous `checkTarget(desktop)` checks the host's authorized workspace, for example whether the selected disposable workspace is still active. Return true only when the target is in scope. A false or unavailable check pauses work. The generic desktop adapter cannot identify a logical document for you. The model still needs to check the app, document and edits in the fresh image.

- Call `task.guide('Make captions smaller.')` while running to discard pending work and replan in the same attempt. Guidance while paused changes the instructions only. Restarting after guidance uses a fresh helper, model session and screenshot. Already dispatched input may still land.
- To collect additions during a running attempt, choose `createComputerTask(instruction, { desktopMode: 'minimal' })` for [minimal steering](#try-minimal-hands-free-steering) or `{ desktopMode: 'planned' }` for a versioned plan before input. Call `task.enqueue(text)` for each confirmed turn. Both modes [replace outdated decisions and follow screen changes](#replace-outdated-decisions-and-follow-screen-changes) by default. A host can disable each behavior independently. The host delivers only the current final answer to `onText`. See [the offline workflow](test/hands-free.test.ts).
- For clarification, keep the task handle. When `const state = await task.start(request)` yields `state.question`, present its text and any `state.question.choices` in order. Pass the original reference to `task.answer(state.question, answer)` for typed or edited replies. Use `task.answer(state.question, transcript, 'speech')` only for unedited final speech. Corrections invalidate pending questions. Stale or repeated answers throw. An answer leaves the task paused and grants no access. Resume explicitly when requested.
- `task.stop()` or cancellation of a running request ends the task. Physical takeover ends the attempt with status `takeover`. It allows an explicit resume. Wait for the previous attempt to settle first. Failures reject the promise. A normal `returned` means the model replied, with no guarantee of task completion.
- Read `task.snapshot` for the task ID, version, attempt number, instructions, question and operation outcomes. Treat streamed `onText` as provisional when work is redirected. The task retains user text and answered questions in memory. It carries no old frames, field handles or input payloads into a new attempt. Optional diagnostics can still contain private model text and screenshots.

See [ADR 0003](docs/decisions/0003-steering.md) for recovery limits and offline evidence.

### Verify a batch

The wait after an action gives the app time to respond. The action’s `expect` describes the result Tomo needs to verify before sending the next input. The model can choose one of three modes.

| Mode | When to use it |
| --- | --- |
| `same` | The action should leave the same window active, such as pressing Tab to move to a named field. |
| `transition` | The action should open a particular app, window or overlay. Include the app name when the same title could appear in another app. |
| `observe` | The next decision needs visual evidence. End the batch here, skip any remaining inputs and return the current screenshot. |

For a transition, Tomo compares the target before and after input. The app, window or focused control must change, and the new target must match an exact `application` or `window`. A windowless overlay needs an application name. Use the localized app name on macOS and the process name without `.exe` on Windows. If the destination is uncertain, use `observe` by itself.

For example, the model can put this `expect` on Cmd+Space before typing a search query. The app name is part of the action plan. The same comparison applies to any app.

```json
{
  "mode": "transition",
  "application": "Spotlight",
  "window": null,
  "focus": null,
  "value": null,
  "role": "text_field",
  "editable": true,
  "focused": true,
  "selected": null,
  "enabled": null
}
```

Tomo checks what the operating system exposes through accessibility. It can compare the exact window title (`window`), accessible control name (`focus`) and non-sensitive field contents (`value`). Use `value` with a control name or the `text_field` role. The boolean `focused` asks whether the control has keyboard focus. Tomo can also check `editable`, `selected` and `enabled`. A title alone cannot prove that the intended field has focus.

Setting `expect.mode` to `null` normally requires the same window. For compatibility, a check with just an exact window title and optional `focus` and `value` still allows the named window to become active. Specify `same` to require the original window even when two windows share a title.

Only a **confirmed** check allows the next ordinary mouse or keyboard action. The target must be enabled, have keyboard focus and pass the password-field check. Tomo rechecks the target before delivering the next input. **Contradicted** means the observed state conflicts with the expectation. **Unknown** means Tomo lacks enough evidence, for example when a canvas does not expose its selected item. A contradiction ends the batch. An unknown result can still allow the independent field check below. Otherwise Tomo skips the remaining inputs and returns a screenshot for a new decision.

### Inspect and replace a field

Try “In the Project A window, enter Café in the empty Find field. Leave Replace alone.” When all the names are known, the model can use `fill_field` by itself or as the final action in `computer`. For example, this Windows batch opens Find and enters a query. On macOS the equivalent shortcut is Cmd+F.

```json
{
  "actions": [
    {"kind":"press_keys","combo":"Ctrl+F","expect":{"mode":"same","application":"Editor","window":null,"focus":"Find","value":null,"role":null,"editable":null,"focused":null,"selected":null,"enabled":null}},
    {"kind":"fill_field","application":"Editor","window":"Project A","name":"Find","section":null,"expected_value":"","text":"Café"}
  ]
}
```

Skip the shortcut if the field is already open. Use this sequence when the edit only depends on the named destination and its current value. For example, if the original window baseline was unavailable, Tomo leaves that result unknown and checks the field independently. An explicit `observe`, contradiction or missing check still stops the batch. The returned screenshot lets the model check the actual search result.

For separate inspection, pixel discovery or a decision between inspection and writing, the standalone tools remain available.

1. After looking at the screen, call `inspect_field` with `{"application":"Editor","window":"Project A","name":"Find","section":null,"expected_value":""}`. Use the exact process name without `.exe` on Windows or localized app name on macOS. Supply the complete current non-sensitive value. An empty string means the field must be empty.
2. If the accessible name is unknown, use `inspect_field_at` instead, for example `{"x":90,"y":40,"application":null,"window":"Project A","name":null,"section":null,"expected_value":""}`. Use a point inside the intended field in the latest screenshot. In macOS observation-only mode, request that screenshot with `look_at_screen` and `{"for_field":true}` to retain the window for comparison. The helper finds the underlying control without clicking. Include every known exact app, window and name constraint. Both inspections and `fill_field` accept an optional `section`, the exact accessible name of an enclosing group that can distinguish identical field labels. A wrong pixel can identify another valid field. Keep the original constraints if a check fails.
3. A `ready` result confirms a unique, editable, unprotected match and the expected value. With input permission it includes a token. To intentionally replace the entire value, the next tool call can be `write_field` with `{"token":"<returned token>","text":"Café"}`. An empty replacement clears it. Another observation or input invalidates the token. A write attempt consumes it.
4. Check the returned screenshot. `written` means the same field read back the requested text. It says nothing about saving the change. `uncertain` means delivery may have occurred. The helper automatically checks the same object again after inconclusive delivery. An `unchanged` readback means the old text was still present, and `changed` means a different value was observed. Neither authorizes a retry. The helper never repeats a possible delivery.

Both inspections keep accessibility text local. They require a titled foreground window and a named text field on the primary display. A genuinely ambiguous, incomplete or unsafe initial match stops the edit. Once identified, Tomo checks the original field and its context directly. A new duplicate elsewhere cannot redirect the edit. A replacement, changed document identity, protected field or changed value blocks dispatch.

Direct replacement works without keyboard focus. If unavailable before delivery, the helper can type printable text into a verified, editable, focused empty field. It never uses Select All to replace existing content. A focus change can still redirect a keystroke. An edit arriving between the last comparison and the setter can still be overwritten, even with matching readback. Avoid concurrent edits. See [the execution decision](docs/decisions/0006-independent-field-execution.md).

### Pointer paths

In the terminal runner, try “Draw six whiskers, three on each side, in one group” on a canvas with a persistent drawing tool selected. Tomo can use a single `pointer_path` action in the `computer` tool. In `move` mode the pointer follows a route without pressing a button. In `drag` mode Tomo presses the left button at the first point of each stroke and releases it at the last. Separate strokes leave no connecting line. To close an outline, repeat the starting point at the end.

Every `pointer_path` requires its own `mode` and at least two distinct waypoints per path in screenshot pixels. For example, these `computer` arguments draw one stroke with the selected tool.

```json
{"actions":[{"kind":"pointer_path","mode":"drag","paths":[{"points":[[100,120],[160,120],[180,140]],"duration_ms":null}],"expect":null}]}
```

A missing or invalid action mode rejects the whole batch even if `expect.mode` is present. Tomo also accepts `{"x":100,"y":120}` points. The terminal runner places no cap on the number of strokes or waypoints in a `pointer_path` action. Hands-free tasks can batch [independent strokes](#try-interruptible-strokes) while keeping one drag path per native dispatch.

Tomo calculates timing locally from distance and changes of direction. It speeds up on straight sections and slows down near sharp corners. To specify a path’s duration, set `duration_ms` to a positive whole number of milliseconds. The time is then divided in proportion to segment length. There is no per-path or group duration cap. The overall five-minute attempt limit still applies.

Paths use the latest screenshot and normally come first in the action array. Tomo checks the focused window and its geometry during motion. A change interrupts the group and releases any held button. The model checks the selected tool visually. A tool change inside the same window can still affect later strokes, so group strokes only when the tool stays selected. After a partial result, inspect the new screenshot before retrying.

### Diagnose a stalled run

The terminal prints a new folder for each CLI run or pill launch under `~/.local/state/tomo-computer/runs/` (or `$XDG_STATE_HOME/tomo-computer/runs/`). Open `events.jsonl` for the timestamped sequence and the numbered JPEG or PNG files for the screenshots returned by the desktop tool. Logging takes no additional screenshots.

#### Replay a pill session

After you quit the pill, open **`replay.html`** in that launch’s folder. Keep the numbered images beside it. The viewer works offline. Select an event, step with the arrows, or play the timeline at the recorded pace or a different speed. Orange marks show the most recently dispatched pointer path or target on a saved view. Green boxes outline sampled changes since the previous view. Use **Show previous** to compare and **Overlay** to hide the marks.

To rebuild the viewer after an interrupted launch, run `bun run replay "<diagnostics-directory>"` from the checkout. This replaces the generated page and leaves the event log and screenshots alone. It can only show evidence the launch saved. The replay contains submitted text and timing even if you remove the screenshots. Delete the whole folder to remove the local record. Launch with `--no-diagnostics` to skip it.

#### Find the last operation

After takeover, find `run.stop`. It gives the last event and the time since that event in milliseconds.

| Last event | What was happening |
| --- | --- |
| `tool.start` | The tool was dispatched and hadn't returned a result. |
| `desktop.native_failure` | A native command failed. Check the stage and any partial input before retrying. |
| `desktop.wait` | The wait for an app update ended. Check its duration and outcome. |
| `desktop.verify` | A local check finished. Look at its result and the next tool event. |
| `model.request` | Tomo started a request and was waiting for a response stream. |
| `model.stream` | The stream opened and the model response was still incomplete. |
| `model.retry` | The runtime reported a retry. Check the reason and timing. |

Each automatic screenshot belongs to the single batch call. The result lists which inputs ran and where execution stopped. Outside hands-free steering, match a screenshot's `tool.result` call ID to `imageCallIds` on the next `model.request` to see whether the image was included. The `transport` and `incremental` fields identify the connection and whether Tomo sent only new input. Request metadata excludes raw request bodies and authentication headers. The log includes your instruction, completed model replies, tool arguments and outcomes, including denied and skipped calls. Typed text and sensitive keys are masked in tool arguments.

For timing comparisons, use `durationMs` on each `desktop.wait` event. It measures the wait after input, including communication with the native helper. It excludes input delivery, verification, screenshot capture and model time. A `returned` outcome means the wait ended normally. Check the verification and screenshot to see whether the action succeeded.

#### Diagnose a native failure

If a stroke never started, look for **Native failure** in the offline replay or `desktop.native_failure` in the event log. A command can fail before Tomo reaches verification. Match the event to the run, request, `callId` and one-based `actionIndex` when present. For a resumed action, `proposalRequest` links back to the original proposal. Standalone observations can fail outside a tool call.

- Start with `command`, `stage` and `reason`. On Windows, `drawing_target` with `activeMatchesFrame: true` and `focusRoot: missing` means the original window was active but Tomo could not identify the focused element. A `conflict` indicates a different focus root. A `zero` means Windows returned no usable window handle. Check `baselineStage` and `baselineDetail` for a failed initial lookup, or `recheckStage` and `recheckDetail` for a later check.
- For pointer paths, `moves`, `downs` and `completedPaths` count progress within that command. A failed `sample` after a button down can leave a partial mark. Check `release` even if the sample failed. A posted release alone cannot establish what the app drew. The log counts `pathIndex` and `sampleIndex` from zero. Replay displays both from one.
- Missing fields mean the helper supplied no evidence. A lost connection or an older helper can leave only a generic failure. The event uses fixed labels and counts and excludes raw helper messages. Older logs cannot recover these details.

#### Read verification results

For a stopped batch, find `desktop.verify` by `turn`, `callId` and one-based `actionIndex`. The `expected` list names the properties requested. Its `durationMs` measures verification after the wait, excluding pre-input observations. Check `result.outcome` and `result.reason`. A missing intermediate check returns `missing_check`. An intentional `observe` ends the batch without a verification event.

On failure, `result.stage` identifies the check that stopped and `result.detail` explains why. A null or omitted comparison means it wasn't made. If an earlier lookup also failed, `baselineStage` and `baselineDetail` describe the target **before** input.

| Example stage and detail | What the evidence establishes |
| --- | --- |
| `focus_name` / `mismatch` with `hasKeyboardFocus: true` | A control had keyboard focus, but its accessible name differed. This alone cannot identify the intended field. |
| `baseline_window` / `missing` with `baselineStage: focused_element` | Tomo could not establish the original window because it could not identify the focused control before input. |
| `value` / `unsupported` | The provider did not expose the value for comparison. Inspect the screenshot before retrying text that may already have been entered. |
| `transport` / `timeout` or `response` / `invalid` | The helper did not answer in time or returned unusable evidence. Neither identifies a control mismatch. |

Run `bun test test/computer.test.ts -t "Windows draft recipient"` for the offline recipient regression. It uses a scripted model and simulated desktop, with no account or send action. The Windows helper checks in `bun test test/windows.test.ts` require Windows PowerShell and use simulated controls.

The runner masks expected application names, titles, control names and values in tool arguments before logging or replay. It keeps comparison details local and omits raw accessibility text. **Screenshots and conversation text can contain private information.** These local files are unencrypted and remain until you delete the run folder. Review them before sharing. Use `bun run computer --no-diagnostics` to skip saving them for a run.

#### Diagnose a slow shutdown

Match `desktop.close` and `desktop.closed` by `run`. The first marks the runner starting its wait. The second gives the result. For a native desktop, `desktop.shutdown` summarizes what the host observed. Its stage times are milliseconds since spawning that helper. Subtract `closeStartMs` to locate a stage relative to the wait. Missing fields mean the host had no evidence yet.

| Fields | What they establish |
| --- | --- |
| `stdinEndMs`, `stdinFinishMs` | The host requested end of input and finished writing. Cancellation can request this before the wait starts. |
| `eofMs`, `readErrorMs` | The helper reported end of input or a Windows read failure. |
| `cleanupStartMs`, `cleanupEndMs` | The helper reached and returned from final observation cleanup. Windows reads input on a separate thread, so its acknowledgment can race cleanup. Check `desktop.release` separately for mouse-up evidence. |
| `exitMs`, `exitCode`, `stdoutEndMs`, `stderrEndMs`, `closeMs` | Process exit, individual output stream ends and final child close can arrive separately. |

At five seconds, a snapshot with `timeoutMs` freezes the evidence before any termination request. Its `termination` value is `already_exited`, `requested` or `failed`. A request alone cannot establish exit. An exit with no `closeMs` means the host was still waiting for closure. If closure arrives later, a second snapshot stays with the original run. The attempt still failed.

For pill shutdown, `session.quit` identifies the trigger and may include the separate shortcut helper's status when Electron requested quit. `stdin_end_requested` leaves receipt unknown. Follow `electron.exit`, `electron.close` and any `electron.timeout` separately from the desktop attempt.

## Try the optional floating pill

Run from the project root on **native Windows** (PowerShell, Windows PowerShell 5.1 installed) or **macOS 14+** (Terminal, Xcode Command Line Tools). Use Bun 1.4.5 or compatible. The UI dependencies live under `gui/`. The terminal runner needs none of them.

```sh
bun install --frozen-lockfile
bun install --cwd gui --frozen-lockfile
bun gui/node_modules/electron/install.js
bun run pill --look
```

Use a **disposable desktop**. Choose one access level at launch. `--look` permits screenshots of the primary display and local field checks. `--allow` also permits real mouse, keyboard and field input, including in any foreground app. This grant covers all tasks and resumptions **until you quit**. Restart to change it. The pill uses the same ChatGPT profile as the terminal on that OS. It respects `TOMO_MODEL` and supports the explicit `--api-key` billing option. Submitted instructions, screenshots and tool results can go to OpenAI. During hands-free decisions, Tomo [samples the screen by default](#replace-outdated-decisions-and-follow-screen-changes) and may send a fresh screenshot when the view changes. Keep private apps off the test desktop. Window capture exclusion is best effort. The task lives in memory and cannot be resumed after quitting.

**Local diagnostics are on by default during dogfooding**, including in `--look` mode. The terminal prints one [diagnostics folder](#diagnose-a-stalled-run) per launch. On Windows the default location is `$HOME\.local\state\tomo-computer\runs` in PowerShell. To skip logging for one launch, use `bun run pill --look --no-diagnostics` or append `--no-diagnostics` to your usual command. If Tomo cannot save diagnostics it warns in the terminal and continues.

**These files are unencrypted and remain until you delete the folder.** Both hands-free modes save accepted voice instructions, corrections and answers alongside the screenshots Tomo uses for decisions. Push-to-talk saves the submitted text after any edits. A spoken answer can reveal a choice even when the question is masked. Other entries can include typed instructions, model replies and tool activity. Text and pixels may contain personal data or secrets. Review both before sharing. The pill takes no extra screenshots for logging and excludes microphone audio, cancelled drafts, partial transcripts and account messages.

To investigate a session, open `events.jsonl` in the printed folder.

- Follow an `entryId` from `entry.start` to submission, cancellation or error. Voice events mark the first audio frame, first partial transcript, release, keys clearing, final recognition and optional review. Only `entry.submit` can contain the accepted text, subject to masking. For review, `edited` tells you whether it changed.
- Match `entry.submit` to `run.start` by `taskId`. A standalone voice launch can end at `entry.submit` with `kind: "launch"` and no task. Follow the same task across guidance, questions, takeover and resume by checking `version` and `attempt`. Use `run` to group model and desktop events. Turn and request counters restart for each run.
- A `desktop.action` marked `dispatched` without a later result means input may have partially landed. Check `run.end` for the outcome and `desktop.observe` for the fresh screenshot on continuation. A returned reply alone cannot establish task completion.

On macOS grant Screen Recording and Input Monitoring to the launcher, plus Accessibility for input, field checks or the optional global voice shortcut. Restart after changing permissions. On Windows avoid elevated targets. Keep your target on the primary display. Use a Windows-local checkout for PowerShell when possible. WSL's Linux Bun can still run `bun run computer`. For the pill from a WSL checkout, use **Windows** Bun for the host. On x64 Windows, install with Linux Bun to avoid package-copy errors on network paths, then launch from WSL. Direct script paths avoid the Windows command shell's network working-directory limitation.

```bash
bun install --frozen-lockfile
bun install --cwd gui --frozen-lockfile
ELECTRON_INSTALL_PLATFORM=win32 ELECTRON_INSTALL_ARCH=x64 bun gui/node_modules/electron/install.js
bun.exe "$(wslpath -w "$PWD/src/main/pill/cli.ts")" --look
```

The Windows account profile is separate from Linux's. Install the Electron binary on the OS that runs it. If switching platforms, remove only `gui/node_modules` and repeat the UI installation.

### Accounts and voice

Right-click the three-shape logo at the top center of your primary display and choose **Accounts…**. Clicking the logo while signed out also opens Accounts. Tomo checks local credentials at launch. It opens a browser only when you choose **Continue with ChatGPT**.

1. Finish the ChatGPT authorization in your browser and return to Accounts. You can cancel in the window or close it to abandon sign-in. A saved sign-in is checked with OpenAI when used. If it expires, sign in again. For typing, this is all you need.
2. For the default speech backend, paste an [ElevenLabs API key](https://elevenlabs.io/docs/api-reference/authentication) with Speech to Text access into the masked field and choose **Save**. Tomo checks the key on first use. **Replace key** and **Remove** manage your local copy. Removal disables voice. Revoke a compromised key separately at ElevenLabs.
3. Turn on **Voice this session** each launch you want voice. Saving the key alone leaves the microphone off. Choose **Done** and bring the target app forward.

For [local Moonshine Tiny](#try-moonshine-tiny-locally), skip step 2. Both backends support English push-to-talk and hands-free listening. By default Tomo sets [ElevenLabs Scribe](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime) to English and disables multilingual mode. Typed instructions are unaffected.

The ChatGPT profile retains its existing Windows DPAPI or macOS Keychain-backed encryption. Tomo uses [Bun’s credential store](https://bun.com/docs/runtime/secrets) for the ElevenLabs key, with local Windows Credential Manager storage or macOS Keychain. If it cannot store a new key, **Session only** means it will be forgotten on quit. A failed replacement keeps the previous saved key. An environment key takes precedence. Choose **Forget for now** to reveal and manage any saved key without changing the launching shell.

Opening Accounts cancels a draft or recording and waits for desktop work to pause. While Accounts is open, typing and voice are blocked. If you minimized it, click the mark or select **Accounts…** again to bring it back. Choose **Done** before speaking. Pending questions remain available. Close Accounts and check the target before choosing **Resume**. If your ChatGPT authorization expires, Tomo ends the task to keep its history separate from a new sign-in.

### Talk or type

The mark stays in one spot. Right-click it for **Pause**, **Resume**, **Stop**, Accounts and voice review.

| Mark | What it means |
| --- | --- |
| Three angled shapes | Tomo is idle. Click to type. |
| Waveform | A question in the center means Tomo is waiting for your answer. Click to type or hold the voice shortcut to speak. Waiting alone never opens the microphone. The bars respond to your voice during a hold. |
| Flowing bars | Tomo is transcribing, thinking or working. The wave continues as the activity changes. |
| Two bars and a play triangle | You paused Tomo or took over. Click the bars to type a correction. Check the target app, then click the triangle to **Resume**. |

In the editor, Enter submits and Esc cancels. Tomo tries to restore the previous window on Windows or app on macOS. If the target changed or focus could not be confirmed, check the foreground and retry. The center overlay passes clicks through. It shows the current question with your draft beneath it. Submit an answer to record it against that question and continue with a fresh observation. Outside a hands-free session, an ordinary model reply ends this interaction. The next instruction starts a new task.

**Answering by voice.** When Tomo offers a list such as “Singularity / Test / You”, saying “you” can select **You** even if the transcript reads `u`. Tomo [matches the whole answer locally](docs/decisions/0012-spoken-choices.md) against that question’s labels. If both **U** and **You** are offered, Tomo leaves the match open. The next regular model request includes the transcript, choices and any suggested match. The model should ask again if the answer is still unclear.

This works with Moonshine and ElevenLabs in push-to-talk and hands-free mode. The labels stay out of speech provider requests and add no billed keyterms. Review shows the original transcript. Typing or editing an answer bypasses speech matching. Standalone spoken “stop” and “pause” still take priority.

- **During work**, hold the voice shortcut to interrupt. Release to submit the correction (or review it if enabled) and continue after the previous helper closes and the desktop is observed again. Keep the pointer still and release all keys. Esc cancels the pending utterance. An interrupted task stays paused after cancellation.
- **Pause** keeps the task. **Physical takeover** by mouse movement or a key also yields immediately. Moving toward the pill to type can itself cause takeover. Type or speak a correction in either state, then choose **Resume**. The triangle is dim while the previous attempt finishes closing or Accounts is open. If the shortcut cannot be matched to the interruption, Tomo also waits for Resume. Review any partial edits first.
- **Stop** ends the task locally, even while transcription or a model response is pending. Already dispatched input may still arrive. To quit, right-click the mark and choose **Quit Tomo** or press Ctrl+C in the launching terminal. There is no auto-start. Quitting discards the task and releases helpers. Each attempt has a five-minute timeout.

### Try Moonshine Tiny locally

**English speech to text, on your CPU.** Choose `--voice-backend moonshine` for one launch. No ElevenLabs key is used. Raw audio stays in memory on this computer. The recognizer never retries through a cloud service. Tomo still needs its normal model sign-in. Submitted text, permitted screenshots and results can go to OpenAI. Replies remain text.

**From WSL on x64 Windows**, first install the [Windows pill](#try-the-optional-floating-pill) as above. Use Windows Python 3.13 x64 with the Python launcher, or substitute `-3.12` below. From the project root run setup once, then launch with Windows Bun.

```bash
py.exe -3.13 -I "$(wslpath -w "$PWD/scripts/moonshine/setup.py")"
bun.exe "$(wslpath -w "$PWD/src/main/pill/cli.ts")" --look --no-diagnostics --voice-backend moonshine
```

From a Windows checkout in PowerShell use `py -3.13 -I scripts/moonshine/setup.py` followed by `bun run pill --look --no-diagnostics --voice-backend moonshine`. Setup creates an isolated environment under `%USERPROFILE%\.tomo\moonshine`, installs CPU dependencies, downloads about 122 MiB of [pinned models and tokenizer](scripts/moonshine/setup.py), verifies their SHA-256 hashes and tests loading without a mic. Normal installs skip all of this. The host checks local readiness again at launch. If Accounts shows **Unavailable**, check setup output and rerun setup under the same Windows user, then restart. Typing remains available.

**Try your voice without submitting a task.**

1. Right-click the idle logo and open **Accounts…**. Sign in, check **Moonshine Tiny · English** says **Ready**, enable **Voice this session** and choose **Done**. Allow desktop microphone access in Windows. Selecting Moonshine alone leaves the mic off. You can also grant voice at launch with `--voice`.
2. Focus a disposable app and check **Review voice before sending** is on. It starts on for every Moonshine launch. Hold **left Ctrl + left Alt**, wait for the bars, say a short phrase, release both keys and keep the pointer still. Use `--shortcut f8` if the chord conflicts.
3. Read the draft and press **Esc** to discard it. Nothing has been submitted. **Enter** sends the edited text. Even with `--look`, submission permits screen observation. Keep `--no-diagnostics` for a private test.

**Hands-free sends turns automatically.** New hands-free tasks use [minimal mode](#try-minimal-hands-free-steering) by default. To use a versioned plan from WSL, quit and relaunch with the override passed to Windows Bun.

```bash
TOMO_DESKTOP_MODE=planned WSLENV="TOMO_DESKTOP_MODE/w${WSLENV:+:$WSLENV}" \
  bun.exe "$(wslpath -w "$PWD/src/main/pill/cli.ts")" --look --no-diagnostics --voice-backend moonshine
```

Enable voice again, turn off review (this also enables sending on push-to-talk release), then choose **Hands-free → Start listening**. Wait for **Mic on**. Try “Describe the window” and pause between phrases. **End mic** discards unfinished speech and leaves submitted work intact. **Pause** or physical takeover during work requires explicit **Resume**. **Stop** ends the task. Use these controls when timing matters. A spoken “pause” was missed in synthetic tests. Only switch to `--allow` on a disposable desktop when you want to authorize real input.

**Limits.** Moonshine loads once per hold or listening session and produces final text only. Hands-free uses Silero voice activity detection to end a turn after about half a second of silence. It can split sentences, miss short words or pick up other speakers. Keep holds and individual turns under 30 seconds. Oversize utterances are discarded. WSL tests covered real inference on synthetic audio and Windows x64 wheel availability. Native Windows and macOS microphone behavior and latency remain unverified.

**Vocabulary.** The decoder favors a [small shared vocabulary](scripts/moonshine/worker.py). Add explicit names with `TOMO_VOICE_KEYTERMS` (comma-separated, up to 100 terms and 1,000 characters). From WSL prefix the launch command with `TOMO_VOICE_KEYTERMS="Acme,Project Ember" WSLENV="TOMO_VOICE_KEYTERMS/w${WSLENV:+:$WSLENV}"`. Hints can introduce errors. No screen-derived terms or spelling replacement are used.

**Direct local app launch.** Moonshine indexes installed app names by default. With `--look` these names serve only as local vocabulary. With `--allow`, exact commands can also launch an app when submitted, including typed commands. Use `--no-index-apps` to disable both features. The older `--index-apps` flag still works. ElevenLabs does not use this index.

- With input enabled, submit “Open Excalidraw” by typing, push-to-talk or hands-free voice. One exact indexed match goes straight to the OS. “Launch” and “start” also work. Voice review runs first. A launch request alone uses no desktop model. “Launch requested” confirms dispatch only.
- For “Open Excalidraw and draw a cat,” Tomo requests the launch locally. It passes the complete instruction and dispatch receipt to the ordinary desktop model so it can verify the app and continue. The usual permissions, sign-in, model usage and diagnostics apply. Active work and clarification answers retain normal steering.
- **Experimental during-speech launch.** Add `--early-launch` to `--allow --voice-backend moonshine` to allow launches before submission. This requires indexing. In hands-free mode two agreeing partial transcripts with “and” or “then” can start the app while you continue speaking. A later correction can come too late. Tomo cannot undo an app opening. If the final changes the destination, check what opened before trying again.
- Tomo indexes Windows Start entries and macOS system, shared and user Applications folders once per launch. Relaunch the pill to refresh. Web-only destinations need a registered app entry for direct launch. Missing, ambiguous and qualified destinations use ordinary handling. The in-memory inventory stays local. A recognized name may appear in submitted instructions and diagnostics.

**Switch back** by quitting and omitting `--voice-backend moonshine`. Clear any persistent keyterms first. ElevenLabs sends them in request URLs and charges extra. To uninstall local speech, quit and delete only `%USERPROFILE%\.tomo\moonshine` (or `~/.tomo/moonshine` on POSIX).

### Hands-free steering

To listen while Tomo works, launch the pill on a disposable desktop. Use `bun run pill --look` for observation only or `bun run pill --allow` for actual input. Add `--no-diagnostics` to opt out of [local diagnostics](#diagnose-a-stalled-run). The launch controls the level of desktop access. The mic starts off.

1. In **Accounts…**, sign in with ChatGPT, add a key if using ElevenLabs and enable **Voice this session**. Grant microphone access to Electron. Close Accounts and focus the target app.
2. With **Review voice before sending** off, right-click the idle pill and choose **Hands-free → Start listening**. Wait for **Mic on**. Moonshine processes audio locally. With the default backend, audio streams to ElevenLabs until the session ends, including during work and silence. [All streamed audio can incur charges](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/transcripts-and-commit-strategies). Use a quiet space. Background filtering cannot identify who spoke.
3. Speak in short turns. Try “Open Excalidraw”, “draw a blue rectangle”, “put a circle next to it”, “actually make the rectangle red”, “replace the circle with a square”, then “connect them with an arrow”. Check for a red rectangle and adjacent square joined by an arrow. The pill briefly shows each committed turn as it arrives. The caption acknowledges receipt even while Tomo checks focus. A failed check can still prevent submission. The mic stays open between replies. New turns automatically join the same task and go to OpenAI for reasoning. End the session before changing tasks.
4. Say **“stop”** or **“pause”** by itself to pause the queue and close the mic. Moving the mouse during work also yields control. Review any partial changes, focus the target and explicitly choose **Resume**. To continue hands-free, choose **Start listening** again while paused, then Resume. While paused, speech can revise the task without starting it.
5. **End mic** closes capture and discards unfinished speech. Submitted work can continue, although moving toward the button during work can itself pause Tomo. Use the separate **Stop** menu item to end the task. End listening before typing or using push-to-talk.

Tomo can replace a model request while the old response is still running. Only the current decision can send desktop input. Moonshine only recognizes controls on a final transcript. Scribe can also interrupt on a partial “stop” or “pause”, so a longer sentence starting with those words might pause early. Recognition can lag, miss words or merge turns. Use physical takeover when timing matters. Dispatched input may still land.

**When you speak over a question**, hands-free Moonshine checks when speech began in the microphone stream. Speech already underway stays guidance. Tomo may ask again. If timing is uncertain or focus has changed, check the saved correction and target before choosing **Resume**. ElevenLabs still uses the first transcript event.

**When you correct an edit**, Tomo can include an earlier screenshot of this task alongside a fresh one, even after a pause or clarification. This can send earlier screen contents to OpenAI again. The in-memory comparison history ends on Stop or loss of access. Tomo uses only the current view for coordinates. See [how references are selected](docs/decisions/0021-corrections-and-edit-evidence.md).

New instructions invalidate pending decisions and interrupt obsolete retry waits. Both hands-free modes start a replacement with the latest authorized view by default. A correction during capture requires a new screenshot. With `TOMO_CONCURRENT=0`, supported GPT-6 sockets use [native steering](docs/decisions/0015-native-steering.md) and other transports refresh at the next decision boundary.

When a planned batch fails validation, Tomo sends none of its inputs. The model receives local guidance on the first problem and can submit the corrected computer call alone if the plan is still current and input is authorized. Tomo never automatically resends the batch. Planned computer history keeps only the kind of each schema-valid action and the explicit `drag` or `move` mode for a valid pointer path. Invalid actions use a placeholder. Coordinates, typed text and plan arguments stay masked. The model receives the accepted working plan separately.

**Guidance during a batch.** Both modes immediately suspend unsent input. A stroke already underway can finish. For example, while Tomo draws four bars, say “also add a fifth bar” or “actually, stop after three.” With ChatGPT sign-in and concurrent replacement enabled, a confirmed intermediate check and remaining actions let Tomo [check compatibility](docs/decisions/0018-resuming-compatible-batches.md) while the configured model prepares a replacement. GPT-6 Luna receives the current authorized screenshot, instructions, execution evidence and exact attempted and queued actions, which may include text and coordinates. This extra request can count toward subscription usage. Set `TOMO_CONCURRENT=0` and relaunch to opt out. Ordinary interactions and single inputs make no extra model request.

If Luna confirms that every remaining action still fits before the replacement is ready, Tomo rechecks permission, target and screen, then resumes only the remaining actions. A changed screen, even a blinking caret, can prevent resumption. Tomo keeps every addition and checks a fresh view after acting. The `guidance.race` diagnostic records the outcome, revision, counts, elapsed time and any classification received. It omits instructions, images, action contents and provider text.

The next decision considers the latest instructions, plan, fresh image and prior execution evidence. Additions received during one capture can travel together. If instructions change during every model response, input waits for a current response. The model can misinterpret a correction or repeat an edit. Check the result. A recognition failure pauses work and closes the mic. Losing the sign-in, quitting or reaching the attempt timeout can end it. [ADR 0008](docs/decisions/0008-hands-free-steering.md) describes the offline checks and limits.

#### Replace outdated decisions and follow screen changes

These settings are on by default for minimal and planned steering. To disable a feature, set its variable to `0` before launching. Unset it or set it to `1` and relaunch to restore it. Only the exact value `1` enables an explicitly set switch.

| To disable | Launch setting | Host override |
| --- | --- | --- |
| Concurrent replacement and Luna compatibility checks | `TOMO_CONCURRENT=0` | `concurrent: false` |
| Screen sampling during inference | `TOMO_CONTINUOUS_OBSERVATION=0` | `continuousObservation: false` |
| Reconnecting a socket lost between decisions | `TOMO_WS_RECONNECT_IDLE=0` | `reconnectIdle: false` |

For example, to keep on-demand observation only, use `$env:TOMO_CONTINUOUS_OBSERVATION='0'` in PowerShell before `bun run pill --look`, or `TOMO_CONTINUOUS_OBSERVATION=0 bun run pill --look` on macOS. Use `--allow` only when you want Tomo to act. The launch flags never grant microphone or input access.

- **Concurrent replacement** opens a spare connection. When the task changes, Tomo stops using the old reply immediately. It combines confirmed updates already queued or received during capture and sends the current task with a fresh view. Corrections arriving after send can start another request. Discarded work may count toward usage even when the service returns no token count.
- **Continuous observation** samples the permitted screen locally during model decisions. A sustained change prompts a fresh screenshot that can go to the model and local diagnostics in either hands-free mode. Passive images stay local and unsaved. A read in progress can finish before dispatch. Tomo can take one more sample to check an unresolved change. A likely tooltip away from the proposed action can leave the decision in place. Small changes may be missed. Moving content can delay or repeatedly trigger updates. Existing click checks remain independent.
- **Idle reconnect** opens a fresh socket if the old one closed between decisions. The first request sends full context. An interrupted in-flight action is never automatically replayed.
- **End mic** leaves submitted work running, including observation during its decisions. Pause, Stop or physical takeover interrupts observation. Input already dispatched can still land.

See [how replacement and observation interact](docs/decisions/0016-concurrent-steering.md) and the [default settings](docs/decisions/0017-hands-free-defaults.md). To exercise them together without a real screen, microphone or account, run `bun --no-env-file test test/hands-free.test.ts -t 'replaces a decision'`.

#### Recheck a click before sending it

This [optional check](docs/decisions/0014-click-revalidation.md) applies to clicks in planned and minimal hands-free tasks with input enabled. It is off by default. Set `$env:TOMO_CHECK_CLICKS='1'` in PowerShell before launching the pill, or use `TOMO_CHECK_CLICKS=1 bun run pill --allow` on macOS. Quit and clear the variable to turn it off. A host can set `checkClicks: true` or `false` when creating a steered task. Listening and desktop permissions are unchanged.

The helper takes an extra local screen capture to compare the pixels around a proposed click. This adds work even when the target stays put. If Tomo cannot confirm the target, it withholds the whole batch and sends a fresh authorized screenshot for a new decision. A second failed check before input or new guidance yields a question. Animation can cause a false alarm. A matching patch cannot prove the right control is underneath. Check `desktop.click_check` for local duration and match status.

#### Try minimal hands-free steering

**Headless check.** Run `bun --no-env-file test test/hands-free.test.ts -t minimal` for synthetic speech and interruption with an in-memory desktop and scripted responses.

**Pill default.** New hands-free tasks use minimal mode. For planned steering, set `$env:TOMO_DESKTOP_MODE='planned'` before launch in PowerShell or use `TOMO_DESKTOP_MODE=planned bun run pill --look` on macOS. Clear the variable or set it to `minimal` and relaunch to switch back.

- Only the exact value `planned` selects a versioned plan. The choice lasts through Resume. New typed and push-to-talk tasks, the terminal runner and programmatic hosts ignore this environment variable.
- For hosts, `desktopMode` takes precedence over `planning`. Without it, `planning: true` still selects planned steering. Omitting both retains ordinary task behavior. Read `task.desktopMode` to identify the selected live mode.
- Minimal mode ignores `TOMO_PLAN_ACTION`, `TOMO_PLAN_REPLY`, `TOMO_PLAN_PROMPT`, `TOMO_STROKE_BATCH` and the corresponding host options. Simple strokes are always available in minimal mode.

The model works from ordered instructions, answers, execution evidence and fresh observations. It can reply or make one tool call, including asking a question. The host checks the active attempt and current revision locally. There is no plan tool. Each computer call requires a `batch` containing exactly one of two options. Use `{"batch":{"actions":[{"kind":"press_keys","combo":"Tab","expect":null}]}}` for ordered actions or `{"batch":{"strokes":[[[100,120],[160,120]],[[100,150],[160,150]]]}}` for one to four independent drags. Multiple strokes require preflight and same-window focus confirmation between drags. Each mark must make sense on its own. Check the actual marks after a correction or takeover.

For precise edits the model can add an optional `edit` object beside `actions` or `strokes` inside `batch`. Its `intent` is `add`, `remove` or `change`. Supply one to eight `targets` and up to eight `preserve` rectangles in current screenshot pixels, each with `x`, `y`, `width` and `height`. The tool compares the result with the pre-edit view. A change to a protected area or traces left behind after removal warrant inspection. Matching pixels alone cannot establish which object survived.

**Diagnostics.** Look for `run.start.desktopMode` set to `minimal`. Match local call IDs across `computer.validation`, `tool.start`, `desktop.verify` and `tool.result`. Use `desktop.action` for delivery evidence. The pill records [accepted speech and numbered screenshots](#read-a-hands-free-timeline). Minimal mode keeps model replies, raw arguments and tool result text hidden. Use `--no-diagnostics` to disable launch logging. Authorized images and confirmed user context still go to the model. See [ADR 0009](docs/decisions/0009-minimal-desktop-steering.md) for tradeoffs and evidence.

#### Try combined decisions

Planned tasks enable both options by default. Disable either independently before launching the pill. The usual voice and desktop permissions still apply.

| To disable | Host override | Default capability in `update_plan` |
| --- | --- | --- |
| `TOMO_PLAN_ACTION=0` | `planAction: false` | Include one `computer` batch for the first pending step. A valid plan can stand even if validation rejects the batch. |
| `TOMO_PLAN_REPLY=0` | `planReply: false` | Include an explicit `reply` when fresh evidence after an action supports marking the last pending step done. |

For an offline check with synthetic speech, run `bun test test/hands-free.test.ts -t "hands-free launch switches"`.

A host can use `createComputerTask(instruction, { planning: true, planAction: true, planReply: false })`. Explicit booleans override the corresponding environment settings for the life of that task, including Resume. With diagnostics enabled, check `run.start.planAction` and `run.start.planReply` for the active settings.

Set unused enabled fields to `null`. Only one of `computer` and `reply` can have a non-null value per call. The model can still update the plan alone, act on a current plan, observe again or ask a question. A plan marked done never triggers an automatic reply. Verify the result independently.

#### Try interruptible strokes

Planned tasks can batch independent strokes by default, separately from both combined decisions. Set `TOMO_STROKE_BATCH=0` before launch or pass `strokeBatch: false` when creating a planned task to require one drag path per decision.

For two to four independent strokes in one pending step, the model can send these `computer` arguments alone, after a plan, or inside an enabled plan action.

```json
{"independent_strokes":true,"actions":[
  {"kind":"pointer_path","mode":"drag","paths":[{"points":[[100,120],[160,120]],"duration_ms":null}],"expect":{"mode":"same","application":null,"window":null,"focus":null,"value":null,"role":null,"editable":null,"focused":true,"selected":null,"enabled":null}},
  {"kind":"pointer_path","mode":"drag","paths":[{"points":[[100,150],[160,150]],"duration_ms":null}],"expect":null}
]}
```

Only use this on one stable foreground canvas with a persistent drawing tool. Each stroke must make sense even if an earlier one leaves no mark. The host checks every path and the original window before input. Each drag has its own release and dispatch. Every intermediate action requires an explicit `same` check. Use `expect: null` on the last stroke or check `same` again. Missing evidence, contradictions or lost authority block further strokes. A fresh image lets the model inspect the marks when observation remains authorized. A window check cannot establish the tool, document or pixels. Use separate decisions for dependencies or uncertainty.

Check `run.start.strokeBatch` and `computer.strokes` in a private timeline. Proposed and accepted counts describe validation. Compare execution evidence and the visible result separately. See the [stroke tests](test/stroke-batch.test.ts).

#### Read a hands-free timeline

Use `elapsedMs` within a single launch. With local logging on, the pill sets `session.start.captureContent` to true. Keep the event file and adjacent images private.

- Find the correction in `listen.submit.text`. This is the instruction Tomo accepted, including any recognition mistakes. Match the task ID to `run.start`. An instruction can precede the start of an attempt, so include earlier instructions when reconstructing a decision.
- Check `model.request.version` and open `model.request.latestObservation` in the same directory. This identifies the most recent saved view. A request can also reference earlier views from context. Each hands-free `desktop.observe` gives the filename, dimensions, version and source. Sources are `initial`, `refresh`, `race` for a shared Luna and executor view, or `tool` for a tool capture. Use the call ID to find the corresponding tool result.
- Read `model.response.summary` for the proposed operation. It uses action types and counts, with the request’s version, latest observation and any preceding revision source. Compare `decision.invalidate`, `model.discard`, `guidance.race` and `computer.validation` to see what Tomo replaced, resumed or rejected. The summary describes observable choices and omits the model’s private reasoning.
- Match `desktop.pointer` to its `latestObservation`, call ID and one-based action index. The origin is the top left of the screenshot. Sample times are relative to each path. `resumed` identifies a dispatch from a suspended batch. Check delivery and verification separately. Interrupted input may cover only part of the logged path. Use [native failure details](#diagnose-a-native-failure) to see where it stopped.
- Read `desktop.observe.visualChange` for the previous screenshot, approximate percentage changed and bounding box in screenshot pixels. Comparison restarts for each run. Changed dimensions and unreadable images have separate statuses. Small or faint differences may be missed, and a change can be unrelated to the task.
- For a correction like “make it blue,” compare the view before the correction with the next tool screenshot. A batch may produce only one image after multiple inputs. Logging never forces a final capture, so a missing follow-up view leaves the outcome unverified.

- Match `listenId` and `voiceTurn`. `listen.audio` marks the first received frame. `listen.start.backend` identifies the recognizer. `listen.ready` marks the recognizer session. `listen.detected` marks the first nonempty partial. `listen.commit` records its delay from detection when available. For both hands-free and push-to-talk, `acousticOnsetMs` estimates the first sustained sound in launch time and `onsetToEventMs` measures the delay to the partial or final. Either can be null. Noise, overlapping speech, buffering and device latency can skew the estimate. `listen.ack` means the host sent a caption. `listen.submit` links an accepted turn to the task ID and version. An attempt can still be pending.
- Follow `run.start` for the task, attempt, starting version and prompt. Match `run`, `turn` and `request` to `model.request`, `model.first_output` and `model.end`. The log distinguishes the first text or tool argument delta, total request time, transport, transmitted item and JSON byte counts, proposed plan pairing and usage. Count tokens once from `model.end`, including discarded requests. Input includes cached tokens. Missing measurements and unreported usage are null. `decision.invalidate`, `model.discard` and `model.refresh` show how a revision reached the next decision.
- Check `run.start` for `concurrent` and `continuousObservation`. A `decision.invalidate` source of `visual` changes the decision version without adding speech. Concurrent replacement can produce an aborted `model.end` with unknown usage, then a full `model.request` with `reuseReason` of `superseded`. An open spare can show `socketReused` even when no response prefix carries over.
- For native steering, follow `model.steer` from `sent` with its instruction version to `accepted`, optional `pending` or `failed`. Acceptance only queues an update. A successor starts a new `model.request` with `reuseReason` of `steer` for automatic continuation or `steer-pending` when Tomo supplied skipped tool results. Its byte count includes the steering messages and any explicit continuation. Measure correction latency from `listen.submit` or `decision.invalidate` to the correct `desktop.action`. Starting at the successor would omit capture and the remainder of the prior response.
- Check `visual.sample` and `visual.preflight` for passive read timing, changes and the decision to retain or refresh. A `desktop.reference` identifies the earlier version, original encoded size and, when recorded in this launch, `sourceScreenshot`. Replay shows this filename without switching the live view. Match `desktop.edit` to the call ID for comparison status and timing. With content logging enabled, inspect changed pixels inside and outside the target and in protected areas.
- With early connection setup, `authMs` and `connectMs` can overlap desktop startup. `prewarmLeadMs` measures the head start and `prepareMs` measures remaining request preparation. Avoid adding these durations. `serializeMs` measures JSON serialization.
- On a hands-free `model.request`, `socketReused` means an existing WebSocket was open. `incremental` means Tomo sent only new input with a previous response ID. A full request on the same socket can still have cached input tokens. `reuseReason` names the first difference or transport condition. Planned request metrics omit provider call IDs.
- For planned computer calls, match `computer.validation` by run, attempt, turn, instruction version, request and call ID. A rejection gives a category and, when known, the one-based input number, action kind and zero-based schema path such as `actions[0].from_y`. Invalid JSON or tool order can prevent action identification. For an invalid `expect` object, `reason` can distinguish a missing check, a missing destination, a missing value target or checks mixed with observe mode. Use this event to count rejections. A tool denial can also mean missing permission. Acceptance can precede a failed check or uncertain delivery.
- Check `desktop.action` and its version against the current instructions. A dispatch with no outcome might have landed partially. `sent` gives no proof of the requested effect. Inspect the actual canvas.
- Compare `listen.pause`, task events and `run.stop` for the interruption source. During a drag, `desktop.release` reports native mouse-up submission or failure. Its optional `nativeStopToReleaseMs` starts when the helper detects cancellation. It excludes recognition and host-to-helper delay. Windows can report takeover after releasing. `desktop.closed` measures helper shutdown separately. Missing release evidence leaves delivery unknown.

Compare the time to generate rejected proposals with the delay from first rejection to acceptance. These intervals can overlap. Judge visible completion separately. With `--no-diagnostics`, feedback still works and no log is available to score.

### Enable ElevenLabs push-to-talk

Use [Accounts](#accounts-and-voice) or launch with `--voice` to opt in using a saved key or `ELEVENLABS_API_KEY`. If the key is missing, voice stays off and you can add it in Accounts. The ElevenLabs key is separate from the ChatGPT sign-in and OpenAI `--api-key` option.

**Audio goes to ElevenLabs and usage may be billed.** A deliberate hold opens the microphone. Tomo streams only that utterance, including the last buffered audio on release, to [Scribe v3 Live](https://elevenlabs.io/docs/overview/models#scribe-v3-live). The final text goes to the task host and may be sent to OpenAI. The client saves no audio files. It requests disabled logging, but [ElevenLabs may still log the session](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime) depending on the account. Cancel or Stop prevents submission of a pending transcript. Audio already transmitted cannot be recalled.

For shell setup, use your secret manager to inject the key into the process environment. Alternatively, these commands prompt locally with hidden input. Run after installing the pill above, in a fresh shell without command tracing. Never put the key in a command argument, tracked file, screenshot or chat.

**WSL with Windows Bun**. The Windows host needs the environment variable forwarded across the WSL boundary. If already exported, skip the `read` line.

```bash
(
  read -rsp 'ElevenLabs key: ' ELEVENLABS_API_KEY && echo
  export ELEVENLABS_API_KEY
  WSLENV="ELEVENLABS_API_KEY/w${WSLENV:+:$WSLENV}" bun.exe "$(wslpath -w "$PWD/src/main/pill/cli.ts")" --look --voice
)
```

**Native Windows PowerShell**

```powershell
$credential = Read-Host 'ElevenLabs key' -AsSecureString
try {
    $env:ELEVENLABS_API_KEY = [System.Net.NetworkCredential]::new('', $credential).Password
    bun run pill --look --voice
} finally {
    Remove-Item Env:ELEVENLABS_API_KEY -ErrorAction SilentlyContinue
    $credential.Dispose()
}
```

**macOS Terminal**

```sh
bash -c 'read -rsp "ElevenLabs key: " ELEVENLABS_API_KEY && echo && export ELEVENLABS_API_KEY && exec bun run pill --look --voice'
```

If the key is already in the native Windows or Mac environment, simply run `bun run pill --look --voice`. Replace `--look` with `--allow` only when you want to permit desktop input.

Hold **left Ctrl + left Alt** on Windows or **left Control + left Option** on macOS. When starting from idle, wait for the logo to split into six bars before speaking. The bars appear when the first microphone audio arrives. The live transcript appears in the center of the screen. Press Esc to cancel. Release either key to end capture. The chord passes the physical modifiers through to the OS, so use `--shortcut f8` if VoiceOver, AltGr or another shortcut conflicts. F8 is reserved while enabled and may require Fn on a Mac. Other physical input during capture or finalization cancels speech. A two-minute watchdog cancels a lost release.

By default, releasing submits the final transcript once all keys are up. To correct names before submission, right-click the pill and turn on **Review voice before sending**. The next hold opens the transcript in the existing editor after release. Edit and press Enter to send, or Esc to discard. The setting lasts until you turn it off or quit. Review still streams audio to ElevenLabs. Only the submitted text goes to the task.

For names such as Excalidraw, you can supply [keyterms](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/batch/keyterm-prompting) to guide recognition. **This is optional and costs extra.** The [ElevenLabs realtime API](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime) lists a 20% premium on base transcription cost. In PowerShell with your API key already set, run the following.

```powershell
$env:TOMO_VOICE_KEYTERMS = 'Excalidraw'
bun run pill --look --voice
```

Separate multiple words or phrases with commas, up to 100 terms and 1,000 characters total. Tomo sends the list as WebSocket query parameters to ElevenLabs for each utterance. URLs and shell history may retain these terms. Use only names you are comfortable sharing. No terms are included by default. Tomo never builds the list from screen contents or prior speech. Hints do not guarantee the spelling. To disable them, quit, run `Remove-Item Env:TOMO_VOICE_KEYTERMS` and restart.

Grant microphone access separately for Electron in OS privacy settings. On Windows allow desktop apps to access the microphone. If the first permission prompt interrupts capture, try again. For missing captions check the default microphone, shortcut permissions, network, ElevenLabs speech-to-text access and quota. A short phrase can finish before interim text arrives. On an error Tomo discards the pending utterance. Click to type or try another hold.

**Voice troubleshooting.** If the mark stays idle, check the right-click menu. **Hold … to speak** means the shortcut is enabled. **Click to type** means you need to check sign-in and voice setup in Accounts. If the bars appear but stay still, check mute and the default input device in system sound settings. When a hold ends, the `voice.final` diagnostic distinguishes no samples (`none`), all-zero samples (`silent`) and some nonzero audio (`signal`). A signal can be background noise. An empty transcript alone does not imply an invalid key.

**Windows diagnostics.** The pill shortcut helper starts at launch. The desktop helper starts after a typed or spoken submission, including in `--look`. If an error persists, note which helper, whether the pill stayed open, the startup stage or exit code, and `bun --version`. Run `bun test test/pill-ipc.test.ts test/pill-windows.test.ts` for an offline check with simulated input and PowerShell. Share only the failing test name and helper status. Keep transcripts, keys, request URLs, screenshots and raw logs private.

**Remove the optional components** by removing any saved ElevenLabs key in Accounts, quitting and deleting only `gui/node_modules`. Clear the shell variable if you exported it separately. If you installed [Moonshine](#try-moonshine-tiny-locally), remove its separate directory as described above. The shared ChatGPT sign-in remains until you run `bun run computer --logout`. See [ADR 0007](docs/decisions/0007-floating-pill.md) for test coverage and native limitations.

## Verify the baseline

Use Bun 1.4.5 or a compatible version.

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
```

The tests use scripted provider responses, local fixtures and temporary directories. No API key or desktop session is required. [The driver test](test/driver.test.ts) shows the retained pieces working together.

When Windows PowerShell is available, the [Windows tests](test/windows.test.ts) compile the desktop helper and exercise it with simulated input and accessibility controls. On macOS, the [Mac tests](test/macos.test.ts) compile and run the Swift helper’s self-test for decoding, scaling, input permissions and simulated update timing. Neither test suite controls the live desktop. With Swift available, `bun test test/macos-fields.test.ts` also exercises the Swift resolver against synthetic controls on Linux or macOS.

## Runtime components

- [Model driver](src/main/agent/driver.ts) and [Responses runtime](src/main/agent/runtime/) with streaming, retries, model discovery, usage, cancellation, optional provider transcripts and MCP tool transport.
- [ChatGPT authentication](src/main/services/ChatGpt.ts), [model settings](src/main/services/SettingsStore.ts) and [profile paths](src/main/services/AppPaths.ts). The host supplies the profile root and secret cipher.
- [Bounded waits](src/main/bounded.ts), [atomic writes](src/main/atomic.ts), [reset handling](src/main/reset.ts) and the [SQL interface](src/main/services/sql.ts).
- [Scripted model fixtures](test/fakeResponses.ts) and focused tests.

Use a dedicated Core profile directory. The trimmed settings and reset utilities expect their own files. Keep them separate from existing Tomo profiles.

## Integration boundaries

The runtime offers tools only when supplied by a caller. It retains MCP transport, batch checks and log masking. The computer runner registers only its [desktop tools](src/main/computer/tools.ts). There is no embedded browser, shell, file or web search tool. Register only trusted modules with explicit permission callbacks. The low-level driver allows a module’s own tools when that callback is absent.

Use a fresh provider session with `persist: false` and `resume: null` when the host owns history. A completed model response says nothing about whether an external action succeeded.

The original proposal starts with durable tasks and linked interactions. Storage, application policy, scheduling, recovery and client interfaces remain open work. The original application is preserved at `25d8598`. The pre-extraction audit is available with `git show f80d69f:docs/foundation-reuse.md`.
