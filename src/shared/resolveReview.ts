import type { SkillDraft } from './skills'

export const RESOLVE_REVIEW_ID = 'davinci-resolve.review-export'

export const resolveReview = {
  templateId: RESOLVE_REVIEW_ID,
  name: 'Render a review copy in Resolve',
  when: 'Export a local preview of a DaVinci Resolve timeline or a marked range for client feedback.',
  steps: `1. Confirm the target is a local review file in DaVinci Resolve. Exclude masters, proxies, individual clips and publishing. In Show me, guide one step at a time. In Do it, stay within the bot’s permissions.
2. Identify the project, timeline and cut version. Compare the requested range with the duration and existing In/Out marks. Clarify any ambiguity. Stop if media in the requested section is offline and unresolved. Do not relink or substitute footage on your own.
3. On Deliver, inspect the queue and Render Settings before changing anything. If Update Job is visible, an existing job is being edited. Preserve the editor’s work. If a fresh job cannot be started without losing or applying edits, pause for the editor. Never update or discard another job.
4. Choose a local file preset or Custom Export and Single Clip. Keep uploads off. Choose Entire Timeline or In/Out Range as requested. Check the displayed duration against the intended cut, especially if old marks are present.
5. Use the requested spec or matching review preset. For an SDR preview without a spec, consider H.264 in MP4 with the timeline frame rate, original aspect ratio and intended audio mix. Check resolution, audio output, subtitle mode and timecode burn-in. Leave project color settings intact. Clarify uncertain HDR requirements.
6. Check the destination folder and filename against existing files and pending job paths. Prefer a free version number. If an exact requested name conflicts, resolve the conflict before queuing. Never silently replace a file or reuse another job’s destination.
7. Add a new job to the Render Queue. Verify that exactly one job was added with the intended timeline, range and path. If asked only to queue, report the queued job and stop.
8. Select only that new job. Confirm its identity and a single-job action such as Render 1. Stop if the control shows Render All, multiple jobs, or an uncertain selection. Recheck the destination immediately before rendering. If a file appeared, pause. For an explicitly requested overwrite, call ask_approval with the exact path immediately before the action that would overwrite it. Stop on denial. Recheck the selection after any interruption.
9. After rendering, check the job status and the newly produced file at the expected path. If permitted, use Tomo’s video frames tool with the full path. Compare dimensions and approximate duration and sample the opening, middle and closing shots. An old file at that path is insufficient evidence of success.
10. Report the path, status and checks actually completed. Flag any failed or unavailable checks. Whole-second duration and stills cannot prove frame-accurate boundaries, smooth motion or audio quality. Recommend a full watch and listen before client delivery. Leave sending to a separate request.`,
  botId: null,
  sourceSessionId: null
} as const satisfies SkillDraft
