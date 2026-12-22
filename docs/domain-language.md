# Tomo's domain language

Use this vocabulary when discussing what Tomo knows, perceives and does. The terms describe the experience we want. They leave room for different implementations.

## Agreed direction

- **One Tomo, one ongoing conversation.** The user can change subjects, interfaces or models and return years later without managing threads or projects.
- **Continuity has several sources.** History preserves what happened. Memory carries forward what Tomo understands. A task tracks what Tomo owes the user. An artifact preserves what they can return to and change.
- **Tomo exercises judgment.** It can explain, guide, demonstrate or act as the situation changes. Its judgment about what would help is separate from permission to act.
- **V1 uses request-response models.** Ordinary tasks observe on demand. During authorized hands-free decisions, Tomo [samples the screen by default](decisions/0017-hands-free-defaults.md) and can refresh its view when the scene changes. An observation can change what Tomo knows without changing the user’s instructions. A hands-free listening session requires separate opt-in and may span several replies.

## Working definitions

Use these meanings across sessions. A named concept does not necessarily need its own stored record.

### Conversation and knowledge

| Term | Meaning |
| --- | --- |
| **Tomo** | The personal assistant the user builds a relationship with over time. The model that responds on a given occasion can change. |
| **Conversation** | The ongoing dialogue between the user and Tomo across subjects and interfaces. A session is a period of use within it. |
| **Interaction** | A particular exchange or contribution, such as a question, a reply, a correction or pointing at something. It can refer to existing work, start work or stand alone. |
| **History** | The chronological record of interactions and outcomes. Keep the full interaction history by default, subject to user deletion. Passive screen and audio capture fall outside that default. |
| **Memory** | A piece of Tomo's evolving understanding. A preference, a shared decision and a tentative inference can all be memories. Preserve the distinction between what the user said and what Tomo inferred. |
| **Provenance** | Where a memory came from, including the interactions, observations or earlier memories that support it. Repeated reflection on one source adds no independent evidence. |
| **Entity** | Something Tomo can recognize across interactions, such as a person, an application or a particular video. |
| **Relationship** | A connection between entities. A video can be about Tomo and belong to the user's channel at the same time. |

**Learning** is how Tomo forms and revises memories automatically. **Reflection** is how it revisits existing knowledge to find connections or reconsider conclusions. The user can say “my project” in ordinary language without creating a project in Tomo.

### Perception and awareness

| Term | Meaning |
| --- | --- |
| **Perception** | How Tomo acquires information about the current environment. |
| **Observation** | What Tomo detected from a particular source at a particular time. “Clip 4 was selected when I looked.” |
| **Context** | The relevant, permitted information Tomo can use right now, drawn from history, memories, observations, instructions and work in progress. |
| **Awareness** | Tomo's current interpretation of the situation. “You probably mean clip 4.” It can be uncertain or out of date. |
| **Attention** | What the user or Tomo is focusing on. A shift in attention alone leaves existing commitments unchanged. |

### Work and execution

| Term | Meaning |
| --- | --- |
| **Intent** | What the user is trying to achieve. Tomo may need to clarify it. |
| **Commitment** | An outcome Tomo has accepted responsibility for delivering or maintaining. A conversation about a goal alone creates no obligation. |
| **Task** | A finite commitment with an identifiable outcome. It can survive an interruption, a change of approach or a restart. |
| **Responsibility** | A standing commitment that can give rise to multiple tasks. Preparing a brief every Friday is a responsibility. Preparing this Friday's brief is a task. |
| **Artifact** | Something the user or Tomo can revisit, edit or reuse, such as a draft. It can outlive a task or emerge through collaboration without an outstanding task. |
| **Listening session** | A user-initiated period of microphone access. Confirmed speech can add to or revise the same task across attempts. Ending capture leaves submitted work intact. |
| **Plan** | The current ordered steps toward a task, including any dependencies. A step keeps its identity across revisions. Changing the plan preserves the original instructions and execution evidence. |
| **Execution evidence** | What the host observed about an action, including a dispatch whose effect remains uncertain. A plan marking a step done expresses Tomo’s interpretation. |
| **Attempt** | One effort to carry out work. It can involve several model requests and actions. Resuming the same task can start another attempt. |
| **Capability** | Something Tomo has the means to do, such as inspect a document or edit a clip. |
| **Permission** | What Tomo is allowed to do in the circumstances. An **approval** is a specific decision authorizing a proposed action. |
| **Action** | One use of a capability, such as inspecting a selection or saving a draft. |
| **Verification** | Checking evidence against the requested outcome. A save can be verified while the user's satisfaction with the draft remains unknown. |

**Approach** describes how Tomo helps. **Execution environment** describes where it acts. Foreground and background describe how work proceeds alongside the user. None of these defines a task's identity.

## One example across sessions

| What happens | How we describe it |
| --- | --- |
| “Why does this shot look flat?” | An interaction. Tomo inspects the shot and explains. No outstanding task is needed. |
| “Adjust the contrast on this clip and save it.” | Tomo accepts a task. The clip is the artifact. The first attempt begins. |
| “Wait, let me try.” | Tomo yields control. The attempt ends and the task pauses. |
| “What's the difference between 24 and 30 fps?” | Attention shifts. The paused task stays intact. |
| Tomorrow, “Carry on with that shot.” | Tomo identifies the task and checks the current clip, permissions and any human edits before a fresh attempt. If the target is unclear, it asks. |
| The app closes during the save. | The outcome is uncertain. Tomo checks the destination before retrying or claiming success. |

In the pill, **Pause** and physical takeover preserve progress and require explicit Resume. A recognized standalone “stop” pauses locally. The **Stop** control ends the task. These controls apply to the in-memory desktop task.

## Still open

- When should Tomo turn an implicit request into a commitment, and how should it communicate that decision?
- When does a change of instruction revise the same task or create another?
- How should Tomo decide what requires fresh approval, what a pause preserves and what a stop ends?
- How should Tomo organize knowledge, enforce information boundaries and decide when to volunteer an insight?

The [architecture overview](architecture.md) tracks implementation and links to the decisions behind it. The [earlier foundation proposal](shared-foundation.md) contains candidate answers and recovery scenarios. When a design discussion settles a question, update the relevant definition here so the next session starts from that decision.
