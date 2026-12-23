# ADR 0013 · Launch indexed apps locally

Implemented for opt-in evaluation · 2026-12-21 · [Architecture](../architecture.md)

> [ADR 0019](0019-pill-diagnostics.md) supersedes the pill logging rules below for submitted speech and decision screenshots.

> [ADR 0017](0017-hands-free-defaults.md) supersedes the launch defaults recorded here.

## Context

Opening one known application through the desktop agent can consume separate model decisions for a keyboard shortcut, typing, observation and selection. The [local recognizer](0011-local-speech.md) already has app vocabulary. The host can dispatch an explicit launch directly. Doing this during speech trades responsiveness against unwanted starts when a speaker changes their mind.

## Decision

Extend [hands-free steering](0008-hands-free-steering.md) with one narrow exception to the committed-turn rule. On the pill with input permission and Moonshine, `--index-apps` enables direct invocation on submission. The separate `--early-launch` option includes indexing and allows a launch before the end of a hands-free turn. Neither option grants microphone access or input permission. Observation-only mode never dispatches a local launch.

- Keep a process-local snapshot of Windows Start names and AppIDs or macOS bundle names and absolute paths. The decoder receives display names only. The host requires one exact case-insensitive match and an original snapshot object. No shell commands, arguments, arbitrary paths or URLs can come from the transcript.
- Admit an initial “open,” “launch” or “start” with an optional “please.” Recognize an optional continuation after “and” or “then.” Avoid direct dispatch on ambiguity, qualifications or recognized correction, conditional and cancellation cues. Ordinary tasks retain the existing model and permission checks. Questions, corrections to active work, paused tasks and takeovers keep existing steering semantics.
- Require the normal foreground and input checks. Review takes precedence. In early mode, check the buffered beginning every 400 ms from 800 ms through 3.2 seconds. Two consecutive linked hypotheses must agree, with some further speech on the second. Silence, lagging audio and changed guesses break agreement. A final invalidates pending early checks. Only the launch can run early.
- Dispatch a fixed OS activation request for the stored identity. Standalone matches require no model call, screen capture or desktop agent. A dispatch receipt is evidence of an attempt. It does not establish that the intended window is visible. For continuing work, retain the original instruction and a receipt, recheck focus and require verification before further input. A failed or uncertain launch never triggers an automatic retry.
- An early request can already have reached the OS when a correction arrives. On disagreement with the final, stop listening and request review. Do not close an app or send a second launch to compensate. Stop, pause and takeover invalidate outstanding checks and abort pending requests. Record phase, identifiers, outcome and elapsed dispatch time in diagnostics without app names, paths, IDs or speech.

## Evidence and limits

[Headless replay](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/direct/README.md) uses synthetic speech, simulated application identities and a fake OS launch port. Controller tests include stale checks, dispatch races, cancellations and private diagnostics. The first visible effect and correct focus on native desktops remain unmeasured. Early launch remains experimental. The index cannot resolve a website that lacks an installed app entry.
