# DaVinci Resolve skill drafts

The local review export has its own template. The [app guide](../src/shared/resolveGuide.ts) covers subtitle delivery and multicam sync alongside other Resolve work. The longer versions below are reference drafts for testing. None has been run in Resolve. Check the visible controls for the installed edition and version. The [pilot proposal](prebuilt-skills.md) covers selection, learning and evaluation.

To try the [built-in review template](../src/shared/resolveReview.ts), open **Settings → Skills → DaVinci Resolve → Render a review copy in Resolve → Review template**. Choose a test bot, edit the copy and save. Use a disposable project and name Resolve and the review export in your request. The app keeps the template association even after renaming. Copying the text into a blank skill would bypass the template’s task checks.

## Render a review copy in Resolve

**When to use it**

Export a local preview of a DaVinci Resolve timeline or a marked range for client feedback.

**Steps**

```markdown
1. Confirm the target is a local review file in DaVinci Resolve. Exclude masters, proxies, individual clips and publishing. In Show me, guide one step at a time. In Do it, stay within the bot’s permissions.
2. Identify the project, timeline and cut version. Compare the requested range with the duration and existing In/Out marks. Clarify any ambiguity. Stop if media in the requested section is offline and unresolved. Do not relink or substitute footage on your own.
3. On Deliver, inspect the queue and Render Settings before changing anything. If Update Job is visible, an existing job is being edited. Preserve the editor’s work. If a fresh job cannot be started without losing or applying edits, pause for the editor. Never update or discard another job.
4. Choose a local file preset or Custom Export and Single Clip. Keep uploads off. Choose Entire Timeline or In/Out Range as requested. Check the displayed duration against the intended cut, especially if old marks are present.
5. Use the requested spec or matching review preset. For an SDR preview without a spec, consider H.264 in MP4 with the timeline frame rate, original aspect ratio and intended audio mix. Check resolution, audio output, subtitle mode and timecode burn-in. Leave project color settings intact. Clarify uncertain HDR requirements.
6. Check the destination folder and filename against existing files and pending job paths. Prefer a free version number. If an exact requested name conflicts, resolve the conflict before queuing. Never silently replace a file or reuse another job’s destination.
7. Add a new job to the Render Queue. Verify that exactly one job was added with the intended timeline, range and path. If asked only to queue, report the queued job and stop.
8. Select only that new job. Confirm its identity and a single-job action such as Render 1. Stop if the control shows Render All, multiple jobs, or an uncertain selection. Recheck the destination immediately before rendering. If a file appeared, pause. For an explicitly requested overwrite, call ask_approval with the exact path immediately before the action that would overwrite it. Stop on denial. Recheck the selection after any interruption.
9. After rendering, check the job status and the newly produced file at the expected path. If permitted, use Tomo’s video frames tool with the full path. Compare dimensions and approximate duration and sample the opening, middle and closing shots. An old file at that path is insufficient evidence of success.
10. Report the path, status and checks actually completed. Flag any failed or unavailable checks. Whole-second duration and stills cannot prove frame-accurate boundaries, smooth motion or audio quality. Recommend a full watch and listen before client delivery. Leave sending to a separate request.
```

Blackmagic’s [Colorist Guide, “Editing Render Jobs”](https://documents.blackmagicdesign.com/UserManuals/DaVinci-Resolve-20-Colorist-Guide.pdf?_v=1757574010000#page=471) explains job editing and selection. The [delivery guide](https://www.blackmagicdesign.com/products/davinciresolve/media) covers uploads. [Jonny Elwyn’s export checklist](https://blog.frame.io/2023/03/16/essential-editing-techniques-for-any-editor/) explains the playback check.

## Deliver subtitles and SRT files in Resolve

**When to use it**

Prepare captions as a separate SRT sidecar or burn the selected language into a DaVinci Resolve video.

**Steps**

```markdown
1. Use only for existing subtitles in DaVinci Resolve. Identify the timeline, version, language, range and required outputs. Distinguish an SRT alone, a clean video plus SRT and a video with permanently visible subtitles. In Show me, guide one step at a time.
2. For an excerpt, establish the timestamp convention before exporting. A cue 62 seconds into a program excerpted from 60 seconds starts at 2 seconds relative to the excerpt or 62 seconds relative to the program. Ask if the recipient’s requirement is unclear.
3. On Edit, identify the subtitle track by cue text and language. Check early and late cues against the picture. Record the current track visibility before changing it. Stop on missing tracks or unresolved offline footage. Leave text, translations and the edit intact.
4. Before any export, check every intended output path, including automatically generated sidecar names, for conflicts with files or pending jobs. Keep video and sidecar version names aligned. Use free filenames. If the destination cannot be predicted, choose an empty dedicated folder with the user’s agreement. Recheck before writing. Any requested overwrite requires ask_approval for the exact target immediately before replacement.
5. For an SRT alone, use the track export command if available and select SRT. Verify support for the requested range and timestamp convention. If the workflow would require extra media, timing changes or a timeline edit, explain the limitation and obtain permission before proceeding. Do not start a video render for a subtitle-only request.
6. For video, check Deliver for an existing job under edit before changing settings. Preserve its edits. Verify range, picture settings and mix. In Subtitle Settings, enable subtitle export. For a sidecar choose a separate SRT file and the intended track. For burn-in choose Burn into video and confirm the visible language.
7. Add a new local video job only when requested. Keep uploads off. Verify exactly the new job is selected and recheck all paths before rendering. Stop on ambiguous selection, a new collision or a control that would render other jobs.
8. Restore temporary track visibility after completion, cancellation or failure when permitted. If interrupted before restoration, report what changed and what still needs restoring. Respect a user stop.
9. Open the SRT and check first and last relevant cue times and text against the requested time origin. For video, sample frames inside and outside cues. Check language, wrapping and cropping for burn-in or a clean picture for a sidecar. Report each path and unresolved issues, including any unverified timing against speech.
```

See Blackmagic’s [subtitle formats](https://www.blackmagicdesign.com/products/davinciresolve/edit) and [Chapman’s subtitle delivery exercise](https://chapman.atlassian.net/wiki/spaces/FDG/pages/1889337346/Subtitling%2BCaptioning%2Bfor%2BDelivery%2Bwith%2BResolve). Test excerpt timing and track-only export on each supported version.

## Sync multicam footage in Resolve

**When to use it**

Align multiple camera angles in DaVinci Resolve using timecode, audio waveforms or a slate.

**Steps**

```markdown
1. Confirm the request involves multiple camera angles in DaVinci Resolve. Identify the take, cameras and intended audio source. Check filenames, camera metadata, frame rates, timecodes, overlap and current bins. Separate unrelated takes. In Show me, guide one step at a time.
2. Choose a sync reference. Use Timecode for reliably synchronized clocks or Sound for a shared clear audio event. For a slate, set an In point on the same event in each angle, such as the first frame of slate contact, and choose In Points for Angle Sync. Preserve existing marks by using working copies where needed. If an angle has no reliable reference, pause for a shared cue.
3. In the Media Pool select the matching clips and choose Create New Multicam Clip Using Selected Clips. Give it a distinct name. Set Angle Sync to the chosen method. Leave the option to move source clips into a new bin off. If the original bin layout cannot be preserved, stop before creating the clip.
4. Check the camera identifier used for grouping against the actual clips. Group a camera’s split files on the same angle only when the metadata reliably distinguishes the cameras. Resolve missing or duplicate identifiers before accepting automatic grouping.
5. For a fixed external mix, inspect Multicam Audio. In Resolve 20, Reference Audio/Angle 1 uses the first audio-only angle, falling back to the first angle if none is audio-only. Verify that this choice leads to the intended recorder and channels. If there are multiple possible mixes, clarify which to use. Do not assume the default is correct.
6. Create the clip and inspect it before using it in an edit. Check angle count and order, split-file placement, original bin locations and the actual reference audio source. Compare common events or waveform peaks near the start and end of the overlap. Report drift or an incorrect reference before attempting any correction.
7. For a sync-only request, stop before cutting a timeline. If editing was also requested, use video-only angle switches for a continuous external mix and verify the audio source stays fixed. Report the clip name, sync method, audio source, points checked and any unresolved angles. Avoid claims of sample-accurate sync from thumbnails.
```

Blackmagic’s [editing guide](https://www.blackmagicdesign.com/products/davinciresolve/edit) covers sync and switching. The [Resolve 20 New Features Guide, page 56](https://documents.blackmagicdesign.com/SupportNotes/DaVinci_Resolve_20_New_Features_Guide.pdf#page=56) describes reference audio selection and shows the multicam creation dialog.
