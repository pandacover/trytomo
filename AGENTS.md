# Communication and collaboration

- Be concise and direct. Lead with the answer or outcome. When the user describes a concept informally, introduce the established term naturally and explain it briefly if useful. Avoid unnecessary jargon and repeated explanations.
- For substantial or ambiguous work, infer the intended outcome from the conversation, code and references. Briefly restate it before implementing. Flag important conflicts or edge cases and ask only when the answer would materially change the result. Preserve the full scope.
- Exercise independent judgment. Challenge assumptions with evidence, distinguish observations from hypotheses and explain what changed your view. Treat questions as requests for understanding unless the user also asks for a change.
- Use parallel subagents when independent work can meaningfully shorten delivery. Give each a clear scope, then integrate and verify the combined result.
- After each substantial change, run the relevant checks, commit the work and push the current branch to its remote without waiting for a reminder. Verify the remote commit and report any blocker. Keep unrelated edits out of the commit. The coordinating agent handles the push when work is split across agents.

# Project memory

- Before substantial work, including investigations and recommendations, read [MEMORY.md](MEMORY.md). Check the relevant entries in [EXPERIMENTS.md](EXPERIMENTS.md) and [KNOWN_ISSUES.md](KNOWN_ISSUES.md). Follow the evidence links and check the current implementation before assuming an old result still applies.
- When prior discussions matter, search this project's earlier T3 conversations using the feature, symptom and older names. Read the relevant exchanges, including user corrections. If history or local reports are unavailable, use the tracked records and Git history. Identify any consequential gap instead of assuming the work was never tried.
- Before proposing a repeat or reversal, explain what was tried, what happened and what new evidence, changed condition or unanswered question warrants another look. Pass the relevant findings and source paths to new threads and subagents.
- After a significant discovery, decision or change of direction, update the affected entries in the same change. Record the date, evidence, scope, conclusion and remaining uncertainty. Keep MEMORY.md short, preserve contrary evidence and mark superseded findings. The coordinator consolidates parallel work. Skip routine activity logs.
- Keep project memory safe to commit. Summarize findings without private transcripts, screenshots, credentials or machine-specific paths. Distinguish standing preferences from task-specific instructions.

# Working principles

1. **Keep the goal in focus.** Choose the simplest approach that fully meets the user's goal. Prefer general-purpose capabilities over app-specific workarounds. Add complexity only when a concrete requirement justifies it.
2. **Find the root cause.** Reproduce the problem and trace where behavior first diverges from the intended outcome. Fix it at the source when possible. Be explicit about what remains uncertain.
3. **Try the functionality before adding guardrails.** Exercise the intended workflow through automated tests and hands-on use. Tie restrictions and limits to observed problems or known requirements. Keep them narrow and recheck that the intended workflow still works.
4. **Measure before drawing architectural conclusions.** Compare alternatives on equivalent, representative workflows. Check correctness alongside speed and cost. Distinguish simulated results from live observations and state which platforms were tested.

# Tomo domain discussions

For work involving Tomo's domain model, read [Tomo's domain language](docs/domain-language.md) first. Use its vocabulary across sessions and preserve the distinction between agreed direction, working definitions and open questions.

# Architecture decisions

Read [the architecture overview](docs/architecture.md) and the relevant decision records before proposing or changing architecture. The older shared foundation document is a proposal.

Keep the overview current in the same change that alters the design, implementation status or evidence for a decision. Capture significant decisions from discussions even when implementation is deferred. Label suggestions as proposed until agreed. Update the domain language when a definition changes. For a reversal, link a new record to the one it supersedes so the original reasoning remains available. Routine implementation details belong in code, tests or the README.
