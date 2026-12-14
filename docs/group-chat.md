# Group chats

Choose **+** beside **Groups** in the sidebar. Name the group, select 2–12 saved bots, give members optional roles and choose a lead. Tomo is optional. The lead answers by default and can wrap up a discussion.

You can also ask a bot in a direct chat or job to create a group. Name the members and optionally specify the lead, mode, roles or limits. Review the approval card before creating it. The group appears in the sidebar with an empty conversation.

For a design review, try a group with a designer, a copy editor and a developer. Attach a screen mockup, ask everyone where a first-time user might get stuck, then ask the designer to revise it using the most useful feedback.

## Choose who answers

Set a default when creating the group. The picker in the composer lets you change modes in the open conversation.

| Mode | Who answers | When to use it |
| --- | --- | --- |
| **Direct** | The lead replies once. Start with `@` to choose one or more members instead. | Get a particular bot's opinion or revision. |
| **Roundtable** | Each member gets the same question and earlier context, and answers once without seeing the other answers from this round. | Compare independent suggestions. |
| **Collaborate** | The lead starts. Members take turns, read previous contributions and can invite another member to speak. | Critique a draft together or work toward a decision. |

Choose **Reply or ask another bot** under an answer to quote it. The author is selected by default. Start the reply with another member's `@name` to pass the quote to them. Quoting a member or addressing bots directly selects Direct for that message. Names mentioned in the body of a message or in a bot's answer never trigger more replies.

## How a discussion ends

Use **Stop** at any time to cancel active and queued replies. The chat shows the reason it stopped, the number of turns and the estimated cost when available.

A collaboration ends when the lead concludes, someone asks for your input, everyone passes, a contribution repeats, or no one requests another turn after everyone has spoken. A failed reply also ends a collaboration. In an independent round the other members can still answer. **Retry** asks only the member whose reply failed or was interrupted.

Open **Edit group → Discussion limits** to change the defaults.

- Collaborate allows six turns by default. Choose 1–24. Passing counts as a turn.
- Every mode has a three-minute time limit by default. Choose 10–1,800 seconds.
- The optional dollar limit is checked after each reply. The last reply can take the total over budget. If a price is unavailable, a budgeted discussion stops before another request starts.

**Continue discussion** starts a fresh allowance of turns, time and spending for the same question. If a limit interrupted a handoff, the invited bot goes first if it is still a member. Closing and reopening the app never restarts an interrupted discussion automatically.

## What the bots see

Each member uses its own instructions, model and reasoning effort. Members can discuss files and produce HTML artifacts when enabled. Private conversations, personal playbooks and job histories stay outside the discussion. Members see only the personal facts you explicitly share. Computer access starts off.

New members can see recent messages from the current topic. **New chat** starts a clean topic with the same members. Earlier topics stay in the saved transcript. Archiving hides the group until you restore it from **Archived**.

To keep long chats manageable, each reply uses up to 32 recent messages within about 24,000 characters of context. The current question and an explicit quote (up to 64,000 characters) are separate. Only files on the question or quoted message are sent with the request. Reattach an earlier file when you need a bot to read it again.

Independent replies run up to three at a time. A spending limit makes them run one at a time so the next request can be stopped. Speaker selection uses the current reply and local rules, without a separate model call.

## Group details

Click the group name above the chat to open the right panel. **Members** shows roles, model choices and permissions. Use the pencil to edit roles and limits. Changes to a bot's permissions in Settings apply everywhere that bot works. **Activity** shows recent turns, the current assignment, computer use and requests waiting for you.

### Memory

Save stable decisions such as “Support phone screens down to 320px” in **Memory**. Group notes persist across topics and are available to new members. Edit or remove a note, or open **Note history** to restore a previous version. The panel shows the 100 most recent revisions. Up to eight notes and shared facts fit into each request, with a combined limit of 3,200 characters.

**Choose facts to share** lets you select individual personal facts. Editing or removing a personal fact ends its sharing grant. A fact that has already appeared in a reply remains part of that conversation. Turning memory off globally stops both retrieval and automatic suggestions.

**Suggest group notes** is optional. After a substantial multi-bot exchange the memory model can propose decisions to keep. Review, edit or dismiss each suggestion. Only accepted suggestions enter group memory. This can add one model call, separate from the discussion total. Suggestions skip computer tasks, budgeted runs, retries and continuations.

### Skills

Open **Skills** or the composer's **+** menu. Choose **Record a task** before starting work, then **Save skill** when the group has finished. Alternatively, use **From last discussion** to draft a workflow from the latest completed exchange. For a design review, one step might ask the designer to draw a first draft and the next might ask the editor to check the labels.

Review the draft before saving. Choose the group, a single bot or **Every bot**. A wider scope makes the steps available outside the group, so remove project-specific details first. **Update from last discussion** incorporates corrections into a new draft of an existing group workflow. The saved version changes only when you save the draft.

Members automatically match skills to the question. Each can receive one shared workflow and one of its own techniques. Choose **Use** beside a shared workflow to select it for your next message. A skill can describe handoffs and checks. It cannot authorize actions, force other members to respond in Direct or override discussion limits. For multi-step work, choose **Collaborate**.

### Computer use

Enable **Computer** for the intended operator in **Settings → Bots** and review its permissions. Then open **+** in the group composer, choose that operator and select **Auto**, **Show me** or **Do it**. Auto uses the request and previous computer mode. Show me gives you guided steps. Do it lets the operator act under its own rules. An explicitly addressed message must include the operator.

Only the selected member can operate the computer for that reply. In Collaborate it speaks first. Other members can discuss the task and see its written answer. Screenshots and raw tool activity stay out of other members' prompts. In Collaborate the operator can request a handoff to another eligible member. You must approve that transfer, even if the primary bot normally approves on your behalf.

**Stop** ends the discussion and cancels pending computer work. Retry and Continue never renew access. Select an operator again in a new message to grant access. [Computer use](../README.md#computer-use) covers the system shortcut and platform limitations.
