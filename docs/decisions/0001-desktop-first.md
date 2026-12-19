# ADR 0001 · Start with visible, on-demand desktop use

Accepted · Recorded 2026-12-18 · [Architecture](../architecture.md)

[ADR 0008](0008-hands-free-steering.md) adds a separately authorized listening session and incremental planning during desktop work.

## Context

The [foundation proposal](../shared-foundation.md) starts with persistence and recovery. Those matter for commitments that outlive a session. The immediate question is how effectively Tomo can operate ordinary software while a person watches, corrects it or takes over. A durable task database alone cannot answer that.

## Decision

Start with a text instruction, a headless host and a visible desktop. Use request-response models and on-demand observations in V1. A user can authorize observation alone or grant input as well. Keep Stop and physical takeover local so a pending model response cannot delay them.

Support Windows and macOS as primary platforms. WSL uses the Windows adapter. Share the tool contract and behavior, with native implementations for each OS. Give the model platform navigation guidance and general mouse and keyboard actions, including multi-stroke pointer paths. Use the user's browser like any other desktop app.

## Consequences and checks

The [terminal runner](../../src/main/computer/run.ts) can change models or reuse a sign-in without tying the user's identity or future tasks to a model session. Authentication does not grant desktop access. [Setup and defaults](../../README.md#try-computer-use) can change independently.

The terminal client starts fresh. [ADR 0003](0003-steering.md) adds continuity to a programmatic host within one process. Test real workflows and takeover on both platforms before adding constraints. A drawing demo exercises pointer control. An editor or draft email tests navigation and focus. A cross-app edit also tests memory and recovery.

Continuous screen or audio streaming would change the permission and retention model. Revisit it separately if on-demand observation proves insufficient.
