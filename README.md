# Tomo

This branch is a headless starting point for the [shared foundation](docs/shared-foundation.md). It has no app entry point, renderer, desktop controller or running service. No model, tool, account or database connects at startup.

## Verify the baseline

Use Bun 1.4.5 or a compatible version.

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
```

The tests use scripted provider responses, local fixtures and temporary directories. No API key or desktop session is required. [The driver test](test/driver.test.ts) shows the retained pieces working together.

## What remains

- [Model driver](src/main/agent/driver.ts) and [Responses runtime](src/main/agent/runtime/) with streaming, retries, model discovery, usage, cancellation, optional provider transcripts and MCP tool transport.
- [ChatGPT authentication](src/main/services/ChatGpt.ts), [model settings](src/main/services/SettingsStore.ts) and [profile paths](src/main/services/AppPaths.ts). The host supplies the profile root and secret cipher.
- [Bounded waits](src/main/bounded.ts), [atomic writes](src/main/atomic.ts), [reset handling](src/main/reset.ts) and the [SQL interface](src/main/services/sql.ts).
- [Scripted model fixtures](test/fakeResponses.ts) and focused tests.

Use a dedicated Core profile directory. The trimmed settings and reset utilities expect their own files. Keep them separate from existing Tomo profiles.

## Integration boundaries

The runtime offers tools only when supplied by a caller. It retains MCP transport, batch checks and log masking. No desktop, browser, shell, file or web search tools are bundled. Register only trusted modules with explicit permission callbacks. The low-level driver allows a module’s own tools when that callback is absent.

Use a fresh provider session with `persist: false` and `resume: null` when the host owns history. A completed model response says nothing about whether an external action succeeded.

The next implementation starts with durable tasks and linked conversation turns. Storage, application policy, scheduling, recovery and client interfaces remain open work. The original application is preserved at `25d8598`. The pre-extraction audit is available with `git show f80d69f:docs/foundation-reuse.md`.
