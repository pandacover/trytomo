# Tomo

Start with [Tomo's architecture and decision records](docs/architecture.md) for the overall design, what works today and what remains open. [Tomo's domain language](docs/domain-language.md) defines the vocabulary.

Tomo targets two desktop operating systems, **Windows and macOS**. WSL runs the Windows adapter. Native Linux desktops are outside the project scope.

This branch has a headless model runtime and a [terminal runner](src/main/computer/cli.ts) for trying one instruction on a visible desktop. The [shared foundation](docs/shared-foundation.md) is an earlier design proposal. The runner starts no persistent service and keeps its ChatGPT sign-in separate from the desktop app.

## Try computer use

Tomo detects your desktop automatically. Keep the target on the primary display.

- **Windows** requires Windows PowerShell (`powershell.exe`), including when running from WSL. Avoid elevated apps.
- **macOS 14 or later** requires Swift from Xcode or the Command Line Tools (`xcode-select --install`). In System Settings → Privacy & Security, allow your terminal to use Screen Recording for screenshots and Input Monitoring for takeover, even in `look` mode. For `allow`, also enable Accessibility for input and local checks. Restart the terminal after changing permissions.

Use a **disposable desktop**. Tomo sends the instruction and screenshots to OpenAI. With input permission, it shares your mouse and keyboard and can affect any focused app, including a terminal. Keep private content and signed-in accounts off the test desktop.

1. Install dependencies with `bun install --frozen-lockfile`. Run `bun run computer`. The first time, sign in with your ChatGPT account in the browser and authorize Tomo. No API key is required.
2. Close the sign-in tab, open a blank editor and return to the terminal. Enter an instruction such as “Type Blue moon, select the last word and replace it with sun. Check the result.”
3. Type `allow` for screenshots and input or `look` for screenshots alone. Anything else cancels. You have five seconds to bring the editor to the front.
4. Watch the editor. **Move the mouse or press a physical key to take over.** Ctrl+C in the terminal also stops the attempt. Check the editor for partial changes. Input already sent cannot be undone by Stop.

The runner reuses the sign-in across attempts. Use `bun run computer --login` to sign in separately or `bun run computer --logout` to sign out. Neither command enables desktop access. The encrypted account file lives in `~/.config/tomo-computer/` (or under `XDG_CONFIG_HOME`). Windows protects the sign-in with your user account through DPAPI. On macOS, Tomo encrypts it with a key stored in Keychain.

Only `bun run computer --api-key` uses `OPENAI_API_KEY`. A failed ChatGPT sign-in never switches to API billing. Computer use defaults to `gpt-6.1-terra` with medium reasoning. To override the model, set `TOMO_MODEL` to a model available to your account that accepts images and tool calls. The runner ignores `OPENAI_BASE_URL`.

A short typing chunk can finish after Stop. Synthetic or remote input may not trigger takeover.

Each attempt starts a fresh model session. The terminal runner limits attempts to five minutes with no fixed turn count. Tomo reuses one WebSocket for the attempt, sending just the latest tool result when the prior context still matches. It sends the current history again when masking action arguments or removing older screenshots changes that context. If the connection fails, Tomo can continue over streaming HTTP with the same sign-in.

On Windows, Tomo can inspect open windows with Win+Tab and search with Win+S. On macOS, it can switch apps with Cmd+Tab, cycle windows with Cmd+Backquote and search Spotlight with Cmd+Space. On both platforms, Tomo is prompted to prefer identifiable open apps, check search results by name before launching and confirm the relevant account or profile.

The model chooses when to look, move, click, type, press a shortcut, scroll or drag. The terminal shows action names and model text. Check the actual result in the app.

The model sends a single ordered array of actions to the `computer` tool. Tomo returns one screenshot after the batch, even for a single input. If loading or a window animation leaves the target unclear, the model can request another screenshot with `look_at_screen`. Within a batch, Tomo runs actions in order and checks the expected state locally before sending the next input. A missing or failed check stops the remaining inputs and returns the current screen. Tomo needs a fresh image before choosing another pixel target. Stop and takeover cancel the run without a final capture.

On both platforms, Tomo starts listening for app switches and accessibility changes before sending input. After input, it waits for 32 ms of quiet following a change, or 250 ms if no event arrives. It then checks whether the foreground app responds. Windows also checks for busy cursors. The wait and readiness checks share a one-second limit. If the app stays busy, Tomo stops the batch and returns the current screen. A responsive app can still be loading, so the model must check the result.

For a single key or shortcut, Tomo uses `press_keys`. To select the previous word, use `Ctrl+Shift+Left` on Windows or `Option+Shift+Left` on macOS. For literal text, Tomo uses `type_text`. If a shortcut is invalid, Tomo rejects the entire batch before sending input and reports the reason without echoing the rejected keys.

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
  "role": "text_field",
  "editable": true,
  "focused": true
}
```

Tomo checks what the operating system exposes through accessibility. It can compare the exact window title (`window`), accessible control name (`focus`) and non-sensitive field contents (`value`). Use `value` with a control name or the `text_field` role. The boolean `focused` asks whether the control has keyboard focus. Tomo can also check `editable`, `selected` and `enabled`. A title alone cannot prove that the intended field has focus.

Omitting `mode` normally requires the same window. For compatibility, a check with just an exact window title and optional `focus` and `value` still allows the named window to become active. Specify `same` to require the original window even when two windows share a title.

Only a **confirmed** check allows the next input. The target must be enabled, have keyboard focus and pass the password-field check. Tomo rechecks the target before delivering the next input. **Contradicted** means the observed state conflicts with the expectation. **Unknown** means Tomo lacks enough evidence, for example when a canvas does not expose its selected item. Both stop the remaining inputs and return a screenshot. The model can use that screenshot to decide what to do next.

### Pointer paths

Try “Draw six whiskers, three on each side, in one group” on a canvas with a persistent drawing tool selected. Tomo can use a single `pointer_path` action in the `computer` tool. In `move` mode the pointer follows a route without pressing a button. In `drag` mode Tomo presses the left button at the first point of each stroke and releases it at the last. Separate strokes leave no connecting line. To close an outline, repeat the starting point at the end.

Give each path at least two distinct waypoints in screenshot pixels, for example `{"points":[[100,120],[160,120],[180,140]]}`. Tomo also accepts `{"x":100,"y":120}` points. Tomo places no cap on the number of strokes or waypoints in a `pointer_path` action.

Tomo calculates timing locally from distance and changes of direction. It speeds up on straight sections and slows down near sharp corners. To specify a path’s duration, set `duration_ms` to a positive whole number of milliseconds. The time is then divided in proportion to segment length. There is no per-path or group duration cap. The overall five-minute attempt limit still applies.

Paths use the latest screenshot and must come first in the action array. Tomo checks the focused window and its geometry during motion. A change interrupts the group and releases any held button. The model checks the selected tool visually. A tool change inside the same window can still affect later strokes, so group strokes only when the tool stays selected. After a partial result, inspect the new screenshot before retrying.

### Diagnose a stalled run

The terminal prints a new folder for each run under `~/.local/state/tomo-computer/runs/` (or `$XDG_STATE_HOME/tomo-computer/runs/`). Open `events.jsonl` for the timestamped sequence and the numbered JPEG or PNG files for the screenshots returned by the desktop tool. Logging takes no additional screenshots.

After takeover, find `run.stop`. It gives the last event and the time since that event in milliseconds.

| Last event | What was happening |
| --- | --- |
| `tool.start` | The tool was dispatched and hadn't returned a result. |
| `desktop.wait` | The wait for an app update ended. Check its duration and outcome. |
| `desktop.verify` | A local check finished. Look at its result and the next tool event. |
| `model.request` | Tomo started a request and was waiting for a response stream. |
| `model.stream` | The stream opened and the model response was still incomplete. |
| `model.retry` | The runtime reported a retry. Check the reason and timing. |

Each automatic screenshot belongs to the single batch call. The result lists which inputs ran and where execution stopped. Match a screenshot's `tool.result` call ID to `imageCallIds` on the next `model.request` to see whether the image was included. The `transport` and `incremental` fields identify the connection and whether Tomo sent only new input. Request metadata excludes raw request bodies and authentication headers. The log includes your instruction, completed model replies, tool arguments and outcomes, including denied and skipped calls. Typed text and sensitive keys are masked in tool arguments.

For timing comparisons, use `durationMs` on each `desktop.wait` event. It measures the wait after input, including communication with the native helper. It excludes input delivery, verification, screenshot capture and model time. A `returned` outcome means the wait ended normally. Check the verification and screenshot to see whether the action succeeded.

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

## Verify the baseline

Use Bun 1.4.5 or a compatible version.

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
```

The tests use scripted provider responses, local fixtures and temporary directories. No API key or desktop session is required. [The driver test](test/driver.test.ts) shows the retained pieces working together.

When Windows PowerShell is available, the [Windows tests](test/windows.test.ts) compile the desktop helper and exercise it with simulated input and accessibility controls. On macOS, the [Mac tests](test/macos.test.ts) compile and run the Swift helper’s self-test for decoding, scaling, input permissions and simulated update timing. Neither test suite controls the live desktop.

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
