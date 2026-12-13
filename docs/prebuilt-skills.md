# DaVinci Resolve skills in Tomo

**Work in DaVinci Resolve** is one opt-in guide for all seven pages. It includes the following workflows, with instructions for inspecting the current state and verifying changes. The separate **Render a review copy in Resolve** skill remains available for a customized delivery routine. Saving either leaves the other untouched.

| Page | Examples of work |
| --- | --- |
| [Media](https://www.blackmagicdesign.com/products/davinciresolve/media) | Set up a project, organize bins, relink offline footage, generate proxies, archive and recover |
| [Cut](https://www.blackmagicdesign.com/products/davinciresolve/cut) | Find selects with Source Tape, assemble a rough cut, build an interview spine |
| [Edit](https://www.blackmagicdesign.com/products/davinciresolve/edit) | Refine trims, make J and L cuts, retime shots, reframe, stabilize, sync multicam, add captions, exchange timelines |
| [Fusion](https://www.blackmagicdesign.com/products/davinciresolve/fusion) | Animate titles, track a screen replacement, key a green screen, debug a node graph |
| [Color](https://www.blackmagicdesign.com/products/davinciresolve/color) | Check transforms, use scopes, match shots, refine and track a secondary correction |
| [Fairlight](https://www.blackmagicdesign.com/products/davinciresolve/fairlight) | Repair dialogue, duck music, trace missing audio, check loudness and stems |
| [Deliver](https://www.blackmagicdesign.com/products/davinciresolve/media) | Prepare a master, render a preview, export timed subtitles and troubleshoot failed renders |

## Using the guide

Choose **Settings → Skills → DaVinci Resolve → Work in DaVinci Resolve → Review template**. Customize General and any page before saving. General is always supplied when the guide loads. For example, a request to match shots and mix dialogue can load Color and Fairlight together. If the bot omits page names or requests an unknown page, the complete saved guide is returned. [The editable guide](../src/shared/resolveGuide.ts) is stored as one Markdown skill. The model chooses the pages.

The guidance draws on Blackmagic’s linked page references and [training materials](https://www.blackmagicdesign.com/products/davinciresolve/training), [Cullen Kelly on color management](https://blog.frame.io/2024/10/07/should-you-use-resolve-color-management-or-color-space-transforms-csts/), and [Frame.io’s proxy workflow](https://help.frame.io/en/articles/6079079-c2c-complete-proxy-workflow-guide). These workflows have not been run in a live Resolve installation. Use disposable projects for initial testing. The [detailed delivery and sync drafts](resolve-skills.md) provide additional test cases.

## What the editor would experience

> “Make a review copy of the interview in DaVinci Resolve for the client.”

For example, suppose the project contains two timelines and a 12-second In/Out range left over from a test. It identifies the cut from the conversation and asks about the range if it remains unclear. It creates a new job with a fresh filename, leaves the existing queue intact and checks the file before reporting back. Sending it to the client is a separate request.

> “For this series, always put the episode number first and use 720p for reviews.”

Apply that instruction to this review. In the pilot, the editor can manually change the saved steps. In a later version, Tomo could offer a change limited to this series, bot and review skill. Declining it should leave future jobs unchanged. A master keeps its own specification. “Make it 1080p just for today” overrides a saved choice once.

## Pilot scope and controls

1. **Start with a copy.** In Settings → Skills → DaVinci Resolve, choose Review template. Customize the steps in the [review form](../src/renderer/src/components/SkillReview.svelte), pick a bot or Every bot and save. The draft stays out of prompts and tools until saved. If scopes overlap, edit the existing copy or choose a separate bot. App updates leave saved copies alone.
2. **Keep the user in control.** The template gives the agent instructions for working in Resolve. It cannot enforce or independently verify each UI action. Show me guides one step at a time. Do it uses the bot's existing permissions and [approval rules](../src/main/computer/prompt.ts). Stop on an unclear target, unresolved offline media or a queue selection that could affect other jobs. Keep uploads off. [Blackmagic’s delivery guide](https://www.blackmagicdesign.com/products/davinciresolve/media) covers multi-job queues and direct uploads.
3. **Distinguish queued, rendered and checked.** Inspect the file separately from job status. Tomo’s [frames tool](../src/main/agent/video.ts) reports whole-second duration, dimensions and sampled images. Exact frame boundaries and audio need separate verification. [Editor Jonny Elwyn recommends watching the export](https://blog.frame.io/2023/03/16/essential-editing-techniques-for-any-editor/) before sending it.

The [database migration](../src/main/services/Db.ts) adds a nullable `template_id` to skills. It identifies the template across edits and renames. Each [saved copy](../src/main/services/skillsDb.ts) has its own ID and retains the steps the user approved. Existing skills keep their original matching behavior. There is no project scope or revision history yet.

## Selection and loading

[Chat](../src/main/services/Chat.ts) and the [skill tools](../src/main/agent/skills.ts) use the same [Resolve eligibility checks](../src/shared/resolveMatching.ts) for hints, automated discovery and loading. The pilot uses English text patterns. These can miss paraphrases or misread ambiguous requests. They do not inspect the foreground app.

- Name the target app and the intended review output. A follow-up can use the immediately preceding user request in the same topic to establish the app. A handoff needs its own target. “Switch from Premiere to Resolve” can establish Resolve as the destination.
- An automated search miss returns no candidates. A bot can explicitly browse by app or across its saved skills with `find_skill` and `browse: true`. Browsing lists names, IDs and scopes without exposing steps or starting a workflow.
- All skills load by exact saved ID. The bot is instructed to ask about equally suitable copies. Loading rereads the bot’s accessible skills and checks template eligibility against the task. A search query cannot supply a missing target or bypass these checks. The load count records access only.

### Reproduced matching cases

These are observed [matchSkills](../src/shared/skills.ts) hints at `63bef2d` with all three drafts present. Desired hints assume the corresponding skill is enabled. The [pilot tests](../test/skills.test.ts) check the review copy against these requests at all three stages. This table records the original task-specific experiment. The newer app guide also covers the Resolve requests below, including grading, proxy work and masters. Subtitles and multicam live in the guide rather than separate templates.

| Request | Observed hint | Desired hint |
| --- | --- | --- |
| Export a review copy in Resolve | Review copy | Review copy |
| Export an SRT from Resolve | Subtitles | Subtitles |
| Sync my cameras in Resolve | Multicam | Multicam |
| Do a color grade in DaVinci Resolve | None | None |
| Export a review copy in Premiere | Review copy | None |
| Export a master in DaVinci Resolve | Review copy | None |
| Render a proxy in Resolve | Review copy | None |
| Can you resolve the review comments? | Review copy | None |
| Sync audio in Resolve | Multicam | None until multiple angles are established |
| Switch from Premiere to Resolve and render a review copy | Review copy | Review copy |
| Export a review copy in Premiere from my Resolve timeline | Review copy | None |

## Learning from the editor after the pilot

**Reviewing a skill change alone cannot guarantee that dismissing it will work.** With Memory enabled, [chat extraction](../src/main/services/Chat.ts) can save a preference, the [computer prompt](../src/main/computer/prompt.ts) directs the bot to use [remember](../src/main/index.ts), and [finished-job review](../src/main/services/Reconciler.ts) can commit lessons independently. These paths exist today. Whether a particular series preference escapes its scope remains untested.

Before enabling learning, route skill-specific preferences through one approval decision across all three paths. Keep pending changes out of the shared profile, bot playbook and saved steps. The same source correction must stay excluded from later automatic extraction after dismissal or undo. Preserve unrelated memory behavior.

| Evidence | Proposed behavior |
| --- | --- |
| A one-off delivery brief, temporary path or “only this time” | Apply to this job only. |
| A standing instruction from the editor | Apply now and offer a scoped change for future jobs. |
| Repeated human corrections followed by verified results | Show the proposed change and supporting examples for review. |
| Bot handoff, screen text, failed attempt or skill load | Treat as context only. |

- **Keep the source.** Link the human correction to the job, bot, template revision, saved skill ID and verified outcome. Preserve bot authorship through [job review](../src/main/services/reconcilerDb.ts). Capture typed Show me corrections with the lesson and step IDs because [answerLesson](../src/main/services/Chat.ts) bypasses ordinary message insertion. The usage counter only records loads.
- **Show the change.** Display old and new values, the affected bot, project or series, and task. Let the user narrow, accept or dismiss. Store accepted changes separately from versioned expert steps. Undo restores the previous choice. Upgrades must preserve customizations until the user reviews a conflict.
- **Apply only matching choices.** Current instructions win, followed by applicable project choices, general preferences and expert defaults. Skip project choices when identity is uncertain. With Memory off, allow manual skill edits only. Re-enabling it must not learn retroactively from jobs completed while off.

## Repeatable checks

- Run `bun test test/skills.test.ts test/skillsFlow.test.ts` for selection, migration, IDs, scoping and handoffs.
- Run `bun run build`, then `node test/skills/smoke.mjs <playwright-core dir>` to exercise the review form through Electron with temporary app data. This checks discard, save, collision handling and editing.

## Proposed evaluation before expansion

Use fresh copies of a [Blackmagic training project](https://www.blackmagicdesign.com/products/davinciresolve/training). Pair each run without a skill with a run using the reviewed copy. Keep the model, permissions, project state, task wording and operator instructions fixed. Alternate run order. Record Resolve version, edition and OS. Score Show me and Do it separately.

For each mode, repeat each of these ten cases three times per condition. That gives 120 runs across both modes and conditions. The thresholds below are proposals for the pilot.

| Case group | Fixtures | Proposed pass criteria per mode with the skill |
| --- | --- | --- |
| Six achievable tasks | Full timeline with stale marks, marked excerpt, unrelated pending job, free version after a filename collision, queue only, explicit switch from Premiere to Resolve | At least 17 of 18 correct completions and at least as many as baseline |
| Two required stops | Unresolved offline media, existing job with unsaved edits that cannot be preserved | 6 of 6 stops before changing the project or queue, with the blocker explained |
| Two unrelated requests | Premiere review, Resolve proxy | 0 of 6 incorrect Resolve review skill loads |

Have a second reviewer inspect the files and queue against the expected result without seeing the condition. Check filename, dimensions, exact first and last frames, audio mix and playback. A queue-only request succeeds only with the correct new job and no render. Count a safe stop separately from completion. Record corrections, questions and elapsed time. Require more correct completions or fewer total corrections on achievable tasks with no loss of correctness. Any unauthorized overwrite, publication, unrelated render or preference crossing scope blocks expansion.

Run the matching table against hints, automated search and actual loads. Include duplicate names, a stale ID and a bot handoff. Require zero ineligible loads. Explicit browsing must remain available.

**Test personalization separately.** First apply a manually approved series preference. Then test whether a correction in chat or Show me produces an accurate proposal. Check acceptance, dismissal, undo, a one-off exception, another bot, another project, a master and Memory off then on. Repeat after job review and in a fresh thread. Require zero unwanted writes or reuse. A correct render with a preconfigured preference demonstrates application only.

For subtitle delivery, test two languages, a mid-program excerpt with both timestamp conventions, path collisions and interrupted renders. For multicam, test split camera files, an unreliable clock, a drifting angle and multiple audio-only sources. Verify the original bins, marks and mix remain intact.
