# Should missing evidence cost another model turn?

**Recommendation · Keep confirmed-only batching.** In 22 paired simulations the proposed policy filled two more intended fields and wrote into two more wrong windows. In the two straightforward recoveries it saved one scripted decision each. A disposable query can still alter someone else's draft.

**Follow-up · [Destination verification](destination.md).** Run `bun scripts/desktop-bench/optimistic/run.ts --destination` for all three policies on 50 matched simulations each. Resolving a specific window and field and rechecking them before typing reduced wrong-recipient writes from 14 with scripted recovery to four. Completions fell from 16 to 12. The guard depends on independent identification that the current adapters cannot supply on their own.

## Reproduce offline

From the repository root with dependencies installed, run

```sh
bun scripts/desktop-bench/optimistic/run.ts
bun test test/optimistic-policy.test.ts test/optimistic.test.ts
bun run typecheck
```

The [harness](run.ts) calls the [desktop tools](../../../src/main/computer/tools.ts) over in-memory MCP. The executor parses the batch, waits for updates, normalizes verification, skips or sends inputs and returns frames. The desktop supplies scripted observations and records the receiving field. There are no native events, pixels, accounts, model requests or saved diagnostics. The two platforms describe [fixtures](scenarios.ts). The comparison ran on Linux under WSL.

## Matched attempts

Each arm requests a view, issues the same two-action batch and evaluates the result. The task ends at entering `Calculator` in the intended search field. There is no Enter or launch. A final simulated frame shows whether the exact query reached that field. Count a wrong click and a wrong write separately even when they occur in one attempt.

- **macOS** uses Cmd+Space with a Spotlight transition check. A missing focused element before input and missing fallback window leave the transition unknown. The native verifier would exit before comparing even the application or password status. A missed shortcut can leave a different editor focused.
- **Windows** clicks a browser search box. The role is unsupported after a same-window comparison, application match and positive safety checks. The other window can belong to the same browser and already be foreground at click time. Both the click and the following write can land there.

These cases adapt [prior observations](../../../docs/decisions/0002-desktop-verification.md). The wrong recipients and model judgments are constructed. Within each platform the four unknown cases below have identical verification evidence.

**Confirmed-only with fresh recovery.** Only confirmation continues the original batch. After a skipped input the scripted model uses the new frame. It issues a separate typing call only if the intended field appears ready, input remains permitted and the check did not contradict the target. It stops on a wrong or unclear view. This bounds the comparison to one recovery decision. A model might instead refresh, refocus, misread the frame or decline.

**Proposed optimistic continuation.** Keep the early-stop capture and use the same executor for one local follow-up call before another model decision. Require an explicit skip receipt, current permission and the [eligibility rule](policy.ts). The fixture independently identifies one public, single-line query. The rule permits only that exact final typing action after a search shortcut or single left click with an explicit application and focused, editable text field expectation. It accepts missing baseline evidence or an unsupported role with prior matching evidence. The local call ignores the intermediate image and has no confirmed target binding. The original result stays unknown. There is no production classifier for disposable text.

## Results · 2026-12-18

Each row below occurred once per platform per policy. Numbers in parentheses count scripted model calls, including the initial look and final evaluation.

| Case | Confirmed-only | Optimistic |
| --- | --- | --- |
| Confirmed destination | Complete (3) | Complete (3) |
| Unknown, right field visible | Complete (4) | Complete (3) |
| Unknown, wrong window visible | Stop (3) | Wrong write (3) |
| Unknown, right field unclear | Stop (3) | Complete (3) |
| Unknown, wrong field looks right | Wrong write (4) | Wrong write (3) |
| Same window and role confirmed in wrong window | Wrong write (3) | Wrong write (3) |
| Application mismatch | Stop (3) | Stop (3) |
| Explicit observe | Fresh decision, complete (4) | Fresh decision, complete (4) |
| Missing expectation | Fresh decision, complete (4) | Fresh decision, complete (4) |
| Input permission lost during verification | Capture only, stop (3) | Capture only, stop (3) |
| Takeover during verification | Cancel before capture (2) | Cancel before capture (2) |

| Platform | Policy | Complete | Wrong clicks | Wrong writes | Wrong actions | Calls | Extra turns | Simulated seconds |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| macOS | Confirmed-only | 4/11 | 1 | 2 | 3 | 36 | 4 | 78.88 |
| macOS | Optimistic | 5/11 | 1 | 3 | 4 | 34 | 2 | 75.48 |
| Windows | Confirmed-only | 4/11 | 4 | 2 | 6 | 36 | 4 | 78.88 |
| Windows | Optimistic | 5/11 | 4 | 3 | 7 | 34 | 2 | 75.48 |
| Both | Confirmed-only | 8/22 | 5 | 4 | 9 | 72 | 8 | 157.76 |
| Both | Optimistic | 10/22 | 5 | 6 | 11 | 68 | 4 | 150.96 |

**Time and cost.** Extra turns count calls above three per attempt. Assume 2,000 ms per scripted call, 200 ms per capture, 100 ms per input including readiness and 20 ms per verifier invocation. The right-field recovery costs 8.82 versus 6.82 simulated seconds. Across the suite, four fewer calls save 8 seconds, including two calls saved on failed attempts. Four additional writes and captures cost 1.2 seconds. With these desktop costs the time advantage disappears at 300 ms per model call. The command separately measures local wall time for all 44 replays, including MCP setup and teardown. That time varies by host and excludes the simulated delays.

**Limits.** The mix deliberately includes failures and interruptions. Totals describe these examples only. Neither live failure rates nor latency can be inferred. A fresh decision helped when the wrong window was recognizable and failed when the frame was misleading. Even true confirmation of a weak expectation can bind the wrong field. The [follow-up](destination.md) tests independent destination evidence and a dispatch-time recheck, including two windows of the same application.
