<img src="assets/logo.png" width="64" height="64" alt="">

# Tomo

Tomo is a desktop chat app on OpenAI's models. Replies run on its own agent runtime (`src/main/agent/runtime`) over the [Responses API](https://platform.openai.com/docs/api-reference/responses), with an OpenAI API key or Sign in with ChatGPT. It transcribes voice with [ElevenLabs](https://elevenlabs.io) Scribe. It is built with Electron, Svelte 5, and Effect.

## What it does

- Lists chat models from your ChatGPT plan or OpenAI API key. Choose the model and reasoning effort beside the message box.
- Suggests a short follow-up after a reply. Press `Tab` or `→` to insert it for editing, or `Esc` to dismiss. **Settings → Model → Suggest next message** is on by default. It uses one extra request to the same model with the completed conversation. Unsent drafts stay local. Delegated workers and groups with a spending limit skip suggestions.
- Keeps a conversation and draft for each bot in SQLite. Each bot’s chat also shows its incoming tasks, scheduled messages, group contributions and live replies. Open a job or group from its label to follow up there. Typing in the bot’s chat sends a private message. Press `Ctrl+K` to find a bot and `Ctrl+N` to start a new topic with the current bot.
- Brings 2–12 bots into a [group chat](docs/group-chat.md). Address one bot, compare independent answers or let members discuss a question. Click the group name to manage roles, memory, skills and activity. Choose a computer operator for a single request from **+**.
- Lets you choose a doodle or upload a picture in **Settings → Bots**. In **Settings → Appearance**, choose a landscape, solid color or gradient. Use the pencil to pick your own colors or enter hex codes.
- Branches a chat when you edit a message or regenerate a reply.
- Keeps a reply going when you reload or close the window. If the app quits mid-reply, **Continue** resumes it.
- Remembers facts about you across chats. The **Memory** tab in Settings lists every version and restores any of them.
- Takes images, PDFs, and text files up to 25 MB each. The model reads images and PDFs itself.
- Opens HTML artifacts from the model in a sandboxed side panel.
- Has a built-in browser that Tomo can use. It blocks ad and tracker hosts listed in `src/shared/blocklist.ts`.
- Uses your computer on Windows, macOS and Linux (X11). Tomo looks at the screen, uses your apps and finds your files, or shows you each step to do yourself. See [Computer use](#computer-use).
- Transcribes voice input. Hold the mic button, or press `Ctrl+M` to start and stop.
- Works from your phone or another computer, while the app runs, with every device in sync: over [Tailscale](https://tailscale.com), a Cloudflare tunnel, the same Wi-Fi, or an address of your own. See [Other devices](#other-devices).

## Run it from source

```bash
bun install
bun run dev
```

The app uses Sign in with ChatGPT by default: open **Settings** with `Ctrl+,`, and under **Account & keys** press **Continue with ChatGPT**. Your browser opens OpenAI's sign-in page and comes back to the app. To use an OpenAI API key instead, pick **API key** there. Voice input also needs an ElevenLabs key. The app encrypts both keys with the OS keychain. The `OPENAI_API_KEY` and `ELEVENLABS_API_KEY` environment variables also work, and `OPENAI_BASE_URL` points replies at another Responses API server.

If your shell sets `ELECTRON_RUN_AS_NODE=1`, unset it first. Otherwise Electron starts as plain Node.

| Command | What it does |
| --- | --- |
| `bun run build` | Builds the production bundle into `out/`. |
| `bun run preview` | Runs the production bundle. |
| `bun run typecheck` | Runs `tsc` and `svelte-check`. |
| `bun test` | Runs the unit and integration tests. |
| `bun scripts/bench.ts` | Measures local database, device status, stream parsing and renderer store latency on synthetic data. |
| `bun scripts/bench-computer.ts --runs 5` | Runs synthetic desktop tasks and reports latency, calls, captures and accuracy. |
| `bun scripts/bench-core.ts --runs 30` | Compares delegation, direct execution and direct execution with recovery using a scripted model and simulated form. |

### Try the Tomo Core prototype

For the proposed next stage, see the [shared foundation architecture](docs/shared-foundation.md) and [code reuse audit](docs/foundation-reuse.md). The instructions below run the existing Phase 1 experiment.

In Bash, run `TOMO_CORE_PHASE1=1 bun run dev`. On Windows, use PowerShell in a native Windows checkout with its own dependencies. The Node command downloads Electron on first use.

```powershell
bun install --frozen-lockfile
node -e "require('electron')"
$env:TOMO_CORE_PHASE1 = "1"
try { bun run dev } finally { Remove-Item Env:TOMO_CORE_PHASE1 }
```

The prototype uses a fresh local profile by default. Sign in there and enable **Computer** for Tomo in **Settings → Bots** before trying desktop actions. The profile isolates app data only. Desktop actions still affect your real apps, so use a disposable document.

Click the orb to type or hold it to speak. Choose **Background** to draft a report from text you supply, **Do it** to work in the current app, or **Chat** to ask a separate question. **Point** attaches a screen target. On Linux it requires X11, a compositor and `CHAT_V2_LINUX_OVERLAY=1`. Use **Correct** to redirect the active edit or **Stop** to end only the selected session. Background and chat sessions use the model without desktop access. Orb history lasts for this run.

For a verifiable edit, name the field and value, for example “Fill City with Lyon.” If Tomo cannot verify an edit, check the document before retrying. Denying an action ends the task. If Stop cannot confirm that input was released, check for held keys or buttons and use **Retry release**. This does not resume the edit.

To test the [Phase 1 scenario](docs/tomo-core-architecture.md#phase-1-working-prototype) with a scripted model and simulated desktop, run `bun run build` and then `node test/core/orb.mjs <path-to-playwright-core>`. The [synthetic benchmark results](docs/tomo-core-architecture.md#synthetic-comparison) cover routing, recovery and streaming. Launch normally without the flag to return to the regular app.

## Models and reasoning

Tomo reads the active account’s model list at startup, when account settings change and whenever you open a model picker. New models appear when the provider lists them. If refresh fails, the picker keeps the last list for this session or shows built-in choices. ChatGPT controls which models are visible. API keys return models for multiple endpoints, so Tomo filters known non-chat models. Some models may have limited tool or reasoning support.

Open the model picker in the composer to choose a model and reasoning effort together. In the main conversation the choices update your primary bot. With other bots they apply to your direct conversation. Choose **Default** to reset the conversation’s effort. In **Settings → Bots**, choose a default for each bot. When the provider supplies effort levels, Tomo uses those. Otherwise it estimates supported levels from the model family. Cost estimates are only available for models with known pricing.

## Skills

Under **Settings → Skills → DaVinci Resolve**, choose **Review template** next to **Work in DaVinci Resolve**. General holds instructions for every task. Use the seven page buttons to customize individual workflows, choose a bot or **Every bot**, then save once. Tomo can load one or more pages of your saved copy. You can also save a separate **Render a review copy in Resolve** workflow for detailed client delivery preferences.

Try “Show me how to match these shots in DaVinci Resolve” or “In Resolve, sync the interview, cut a short version and make a subtitled preview.” For hands-on guidance or actions, enable [computer use](#computer-use). These are experimental instructions. Use a test project and check the result. [Skill notes](docs/prebuilt-skills.md) cover matching, limitations and testing.

### Demonstrate a skill

In the desktop app, choose **+ → Demonstrate a skill** and confirm **Start recording**. Wait for the floating indicator to say **Recording clicks**, then left-click through the task in another app. Choose **Stop** on the floating indicator, then **Review steps** in Tomo, or choose **Stop and review** directly in chat. **Record a skill** (**Record a task** in groups) uses bot replies and actions in the chat instead.

Tomo turns app names and control labels into editable instructions. It skips clicks it can’t identify and excludes keystrokes, field values and screenshots. Labels can still contain private information. Avoid sensitive tasks and remove private details during review. Fill in field names, typing, gestures and any missed steps. Name the skill, describe when to use it, choose who can use it and select **Save skill** or **Discard**.

The draft stays in memory on this computer until you save or discard it. Recording stops after 10 minutes, 80 steps or the skill’s text limit, whichever comes first. See [desktop requirements](src/main/computer/README.md#skill-demonstrations).

## Computer use

Open **Settings › Bots**, choose Tomo or a worker, and enable **Computer**. The **+** menu in the composer shows what the current bot can use and links to these settings. Review the bot’s rules for seeing the screen, acting, running commands and changing files. You can allow, require approval or block individual capabilities. A worker uses its own permissions. Answer requests in chat. When a bot delegates work, the result comes back as a report.

Before sending, choose **Auto**, **Show me** or **Do it** in the **+** menu. Your choice applies to the next request, including work handed to another bot. In Auto, “show me how” starts a lesson and a follow-up like “next” keeps the current mode. Use the mode switch in a running reply to change course.

- **Show me** guides you through one action at a time. Drag the instruction box if it covers something. Choose **Done**, **Can’t find it** or **Do it for me** in the chat or on the overlay. You can also type what happened. Keyboard shortcuts appear without a pointer. If you choose **Do it for me**, Tomo checks the screen and finishes the remaining steps. Its report carries your choice back to chat.
- **Do it** lets the bot operate your apps. It can run short sequences with local checks between steps. If you take over the mouse, tell the bot when to continue.
- **Approvals** show the specific action and target before Tomo sends, submits, buys, deletes, overwrites, installs software or changes system settings. This applies in both the browser and desktop. Check the app before retrying an interrupted send.
- **Progress** in chat and on the overlay shows when the worker is planning, waiting for the app, checking a result or recovering. [Local performance measurements](src/main/computer/README.md#local-worker-timings) are opt-in.
- **Stop** in a reply stops that reply. When available, the global shortcut `Ctrl+Alt+Esc` (`⌃⌥Esc` on Mac) stops all running computer replies. Use the on-screen Stop button if the shortcut is unavailable.
- **Screen sharing** can still show Tomo. On Windows and macOS Tomo requests window protection briefly for its captures. Avoid sharing sensitive content during a task. On Linux, Tomo itself may appear in captures.

Windows prevents input into elevated apps. On macOS grant Accessibility and Screen Recording permissions. Linux requires an X11 session and the [desktop utilities listed in the computer guide](src/main/computer/README.md). Tomo can use screenshots and the keyboard on Linux and read controls through AT-SPI when available. Its overlay and Point are off by default. Set `CHAT_V2_LINUX_OVERLAY=1` only with a compositor.

Tomo can pass selected files from your current message to a worker. The originals remain in your chat. If a selected file becomes unavailable, the worker sees a notice. A deleted worker cannot resume the task under another bot’s permissions.

When the primary bot hands a job to itself, the job starts with the chat’s model. Picking a reasoning level in the main composer also carries that level into new jobs the bot takes itself. Choose **Auto for jobs** to keep the chat’s effort and let computer jobs use shorter steps. Other bots start with their own defaults.

Auto caps the requested effort at Low on Sol and Luna and Medium on other models. Tomo then picks a supported level, which can be higher if the model requires it. Open a job and expand its title to see each worker’s last request and any adjustment. Change the model or effort there for that worker’s next reply or continuation on this job. **Bot default** and **Auto** restore automatic choices.

## Built-in browser

Search and direct URL reads can run two at a time in background views. They share the built-in browser’s cookies and storage. They leave the visible panel and its draft in place. One reply at a time can control the panel. Tomo can use the latest screenshot for coordinate clicks and send ordinary keyboard input directly. It checks for a moved or replaced target before sending input.

Tomo reports detected password, payment and one-time-code fields as filled or empty. It withholds screenshots and script results when it detects protected values. Scripts are limited to synchronous inspections. Field detection relies on page metadata. Avoid recording sensitive pages or sharing private information in ordinary fields.

## Other devices

You can use Tomo from your phone or another computer. The desktop app stays the one place your chats live: each device connects to it, and chats, jobs, attachments, voice input and approvals all work there. The server is `src/main/remote.ts`; the page's side is `src/renderer/src/lib/web.ts` and `syncClient.ts`.

Tomo listens on `127.0.0.1:8138` (the port is in Settings). Open **Settings › Devices** and turn on one or more ways for devices to reach it. Each lives in `src/main/providers/`, and any number can be on at once:

| Way | What it does | Good for |
| --- | --- | --- |
| **Tailscale** | Runs `tailscale serve --bg --https=8443 http://127.0.0.1:8138`, so `https://<this machine>.<tailnet>.ts.net:8443/` reaches Tomo over HTTPS from your tailnet only. Tailscale keeps serving it after restarts, and port 443 stays free for whatever else uses it. The first time, Tailscale may ask you to turn on HTTPS for the tailnet; Settings links to that page. Something else already at :8443 is only replaced when you press **Replace it**. | Your own devices, anywhere. Needs Tailscale on the phone. |
| **Cloudflare tunnel** | Runs `cloudflared tunnel --url http://127.0.0.1:8138` while Tomo is open, and shows the QR code once Tomo answers at the new `https://<words>.trycloudflare.com` address (a minute or so). The address changes each time Tomo starts. | Any phone, from anywhere, with nothing to install. It's on the open internet: anyone with the address reaches the pairing page, and only the code lets them in. |
| **Same Wi-Fi** | Also listens on this computer's private network address, `http://192.168.x.x:8138/`. | Home. Plain HTTP, so anyone on the network can see the traffic, and browsers turn voice input off there. |
| **Your own address** | You point a reverse proxy, named tunnel or VPN at `http://127.0.0.1:8138` and add its address. Tomo makes its QR code, and says whether Tomo answers there. | A fixed address you already run. |

Scan a ready way's **QR code** with the phone: Tomo opens there, paired. Without a camera, open the address and type the pairing code. One code covers every way, and the browser stays paired. **New code** signs every device out. Settings lists the devices connected now, and which way each came in.

### How devices stay in sync

- The sending device shows your prompt immediately. As soon as the computer saves it, other devices viewing that chat can display the new messages directly. A device on a different branch or missing part of the conversation gets a fresh copy.
- Each open page uses one WebSocket to the computer (`/api/sync`). It checks the connection when you send, when the page returns to the foreground and when the network returns. It also reconnects after 40 seconds of silence.
- The computer keeps an ordered log of up to 5,000 events or 16 MiB. After a drop, the page can send queued prompts while it catches up. If Tomo restarted or the missed events are unavailable or too large to replay, the page refreshes from the computer.
- Calls made offline wait up to a minute. On reconnect, the computer recognizes repeated writes by their page and call IDs. If it can no longer confirm what happened, Tomo refreshes the conversation and asks you to check it before sending again.

A browser that isn't paired only gets the pairing page, and wrong codes are limited to ten a minute. Calls over HTTP need a header other sites' pages can't send, and the WebSocket only opens from Tomo's own address. The built-in browser and Point stay on the computer. So do things that open a dialog or a file there, like Export log. Saving an image from a device downloads it instead. On a phone-sized screen the sidebar opens over the chat.

## Where your data lives

To start fresh, open **Settings → Account → Delete all data** on the desktop. Confirming stops work and restarts Tomo with a clean local profile, including a new default bot. This removes chats, groups, memories, instructions, skills, schedules, attachments, sign-ins, saved credentials, pairings, settings and built-in browser data. Files saved outside Tomo, external accounts and environment variables stay unchanged.

Tomo keeps its files in `%APPDATA%\chat-v2` on Windows, `~/Library/Application Support/chat-v2` on macOS, and `~/.config/chat-v2` on Linux. The folder keeps the app's old name, chat-v2, so data from before the rename stays where it was. Browser recordings go to `Videos/Tomo`.

- `config.json` holds the settings and the system prompt. You can edit it by hand.
- `secrets.json` holds the encrypted API keys.
- `chat.db` holds chats, branches, and memory.
- `attachments/` holds uploaded files.
- `remote.json` holds the pairing code for other devices.
- `sessions/` holds the agent sessions each chat's turns resume from, one JSONL file each.
- `chatgpt.json` holds the encrypted ChatGPT sign-in.

For tests (in an unpackaged build only), `CHAT_V2_FAKE_QUERY` names a module whose `query` stands in for the runtime's, `CHAT_V2_FAKE_COMPUTER` one whose `platform` stands in for the real computer, and `ELEVENLABS_BASE_URL` points voice input at a mock server. `CHAT_V2_HEADLESS=1` keeps the windows hidden. `node test/computer/guided.mjs <playwright-core dir> [out dir]`, after `bun run build`, replays a delegated lesson, handover and Stop in the hidden app with both. `node test/remote/smoke.mjs <playwright-core dir> [out dir]` pairs two browser pages with the hidden app and checks they stay in sync with its window, through a drop.

## Releases

Each push to `main` runs `.github/workflows/release.yml`. It builds a Windows installer and publishes it as a [GitHub release](https://github.com/pandacover/chat-v2/releases) once the tests pass. A separate job builds the macOS app for Apple silicon (no Intel build) and adds it to the same release when it finishes, so the slower Mac build never holds up Windows. Installed apps check for updates on launch and every 30 minutes.

The release workflow signs macOS builds with a self-signed certificate (`build/chat-v2-signing.cer`) and does not notarize them. The first open of a downloaded DMG needs **Open Anyway** in Privacy & Security settings. The `MAC_CERT_P12` and `MAC_CERT_PASSWORD` secrets hold the private key. Keep a backup of both. A new certificate resets every user's macOS permissions and stops installed apps from updating.

## Code layout

- `src/main` is the Electron main process. Its Effect services are in `src/main/services`.
- `src/main/agent` runs replies. `runtime/` is the agent runtime: the Responses API client, the tool loop, built-in tools, sessions on disk, and Sign in with ChatGPT. `driver.ts` makes the queries, `history.ts` picks the session a turn resumes, and `module.ts` is the contract for tool sets. The browser (`browser.ts`) is one: an in-process MCP server whose tools wait behind the runtime's ToolSearch until the model loads them. Computer use (`src/main/computer`, with its own README) is the other.
- `src/renderer` is the Svelte 5 UI.
- `src/preload` exposes `window.api` to the renderer.
- `src/shared` holds code that the main process and the renderer share.

Messages form a tree through `parent_id`. Edits, regenerations, and forks add messages and never change existing ones.

`python scripts/make-icons.py` (Pillow with WebP support) regenerates the app and website logos and icons from `assets/logo-source.png`.

## License

[MIT](LICENSE)
