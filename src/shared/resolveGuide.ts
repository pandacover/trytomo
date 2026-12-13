// The entire handbook is copied into the user's skill. Edits and old copies never
// inherit changes to the bundled text. Keep these page headings stable across releases.
export const RESOLVE_GUIDE_ID = 'davinci-resolve.guide'

const guide = {
  General: `Work in DaVinci Resolve. Follow the user's brief, current permissions and Show me or Do it mode. For a question, explain the relevant controls. For a walkthrough, guide one action at a time. For hands-on work, inspect the current view before acting.

1. Establish the outcome, target project, timeline version and selection. Check the installed version, Free or Studio edition and available controls where they matter. Use visible labels instead of assuming default shortcuts or a particular workspace. If a feature is unavailable, offer a manual route.
2. Match the workflow to the job. Media handles ingest and source links, Cut assembles selects, Edit refines timing, Fusion builds effects, Color grades shots, Fairlight mixes sound and Deliver creates outputs. Switch pages only as needed. Load another page of this skill when the task crosses disciplines.
3. Respect existing creative choices. For a substantial change, work on a named timeline duplicate or a new version. A duplicate can still share source metadata, remote grades and project settings. Check the scope first. Protect the original media, current edit and other people's changes. Obtain the required approvals immediately before irreversible actions, overwrites or external sharing.
4. For subjective work, find a reference or try one representative shot or passage before applying changes widely. Follow the editor's corrections immediately. Keep one-off directions local. Only the user edits saved procedures.
5. Verify in context. Check the selection, inspect the result before and after the change and play across the affected boundaries. Report what changed, what you checked and any uncertainty. Stills cannot establish smooth motion or audio quality. If a tool or control differs, inspect the installed Help documentation or consult Blackmagic Design's training before guessing.`,

  Media: `Project setup and ingest
1. Check the intended delivery frame rate, resolution, aspect ratio and color workflow against representative file metadata. In a new project set the intended timeline rate before editing. Do not accept a frame-rate change prompt blindly, especially with mixed-rate or high-speed footage.
2. In Media Storage locate the originals. Import the intended selection into Media Pool bins. Preserve camera folder structures and keep verified backups before reusing any card. Importing a reference does not back up the media.
3. Organize by shoot day, scene, camera or sound roll using the production's naming convention. Use metadata and Smart Bins for changing groups. Compare clip counts, duration, timecode, channel mapping and a few first and last frames with the source.

Offline media and proxies
1. Distinguish an unmounted volume, broken link, missing proxy and unsupported codec. Compare the Media Pool path and proxy status with the files on disk. For a moved folder, relink a small, known selection to its new location. Check reel, source timecode, duration and picture, especially for repeated camera filenames, before expanding.
2. For choppy playback, test reduced timeline playback resolution first. For sustained source decoding problems, check proxy format, resolution, location and free space, then generate proxy media for selected clips. Prefer proxies for editing and verify that the proxy column and playback reflect the change. For a heavy effect, try render cache on that section.
3. Before finishing, verify originals are online and check source quality choices on Deliver. Never fix an offline warning by blindly pointing originals at low-resolution files.

Handoff and recovery
A project export (.drp) alone does not contain the camera media. For a portable archive inspect the Project Manager archive options, target space and included media. Verify a restore under a separate name before releasing storage. For a backup recovery, keep the current version and compare the restored timeline against it.`,

  Cut: `Selects and rough assembly
1. Identify the story beats, target length and best dialogue. Create a selects or rough-cut timeline. Narrow the current bin, set its order, then use Source Tape to skim the bin continuously. Mark useful In and Out points and leave handles for later trims.
2. Use Append at End to build the spine in order. Smart Insert targets the edit nearest the playhead and pushes later material, so check the smart indicator first. Use Place on Top for a cutaway over continuing dialogue. Verify that the cutaway did not introduce unwanted camera audio.
3. Use the upper timeline to navigate the whole piece and the lower timeline for local timing. Check both sides of every change. Use a roll to move a cut without changing runtime. Save complex track work for Edit.
4. For interviews, preserve the speaker's meaning. Use transcript search or text-based editing if available, checking the actual media around each selection. Otherwise mark takes in the viewer. Build a dialogue pass before covering joins with B-roll. Check breaths, eyelines, continuity and the first and last words around edits.`,

  Edit: `Precision editing
1. Check track destinations, locks, sync locks, auto track selectors and linked selection. Set source and timeline marks deliberately. Insert shifts later material. Overwrite replaces the destination interval. Place on Top preserves the underlying picture. Check affected tracks afterward.
2. In Trim Edit mode use a ripple to change duration and close the gap, a roll to move the shared cut while preserving total length, a slip to change source frames in a fixed slot or a slide to move the shot while trimming its neighbors. Check handles, downstream sync and runtime. For a J or L cut, trim one audio edge separately and restore linked selection.
3. For a transition, check available source frames on both sides. Trim for handles or shorten the transition if needed. For speed ramps, mark speed points in Retime Controls, smooth speed changes in Retime Curve and check duration, audio and interpolation artifacts at motion edges.
4. For vertical or square versions, duplicate the timeline and set the new timeline format. Reframe shots individually in Inspector using Position and Zoom, adding keyframes for moving subjects. Check crops, titles and captions at the destination aspect ratio. For stabilization, test one clip and inspect crop, warping and intended camera movement.

Sync and multicam
1. For separate sound, match takes by reliable timecode or a shared waveform. In the Media Pool use Auto Sync Audio and retain the original camera channels when needed. Check a slate or consonant near both ends for offset and drift before syncing batches.
2. For multiple cameras select clips for the same take and create a new multicam clip. Choose timecode, sound or matching In points on slate contact. Verify camera metadata before grouping split files. Keep source clips in their original bins. Check angle order and alignment at two distant events.
3. For a continuous external mix, verify the reference angle and channels. Reference Audio/Angle 1 can pick the first audio-only angle or fall back to angle one. Switch video only when cutting. Stop after alignment for a sync-only request.

Titles, captions and interchange
1. Add a title on a higher track and adjust it in Inspector. Use a subtitle track for timed captions. Import the correct language file, create cues manually or use transcription if available. Check spelling, names, line breaks, timing, legibility and safe margins at playback size. Check sidecar versus burn-in on Deliver.
2. For XML, AAF or EDL handoff agree on handles, timecode and media references. Keep the working edit intact. Compare a round trip against a reference movie at cuts, retimes, nested clips, graphics and transitions. Flag unsupported effects.`,

  Fusion: `Compositing and motion graphics
1. Open the intended clip or Fusion composition and trace the current flow to MediaOut. Check clip duration, frame range, working resolution and alpha. Preserve existing branches. View intermediate nodes to isolate a blank or unexpected result.
2. For a lower third, feed Text+ through a Transform into a Merge foreground. Connect the underlying picture to the background and route the result to MediaOut. Use the blue mask input to restrict an effect. Animate position or blend with keyframes. In Spline adjust easing and check endpoints, readable hold time and edge clearance on Edit.
3. For a screen replacement, pick a sharp reference frame and track a textured planar region with Planar Tracker. Exclude moving occluders. Track forward and backward, inspect drift and correct bad spans. Use a corner pin or derived planar transform for the insert. Match perspective, blur, grain, light and foreground occlusion.
4. For a green screen, sample the backing with Delta Keyer. Inspect the matte in alpha view, refine the solid areas and soft edges, limit the key with a garbage mask and control spill. Composite over the destination and inspect hair and moving edges over bright and dark backgrounds.
5. For a problem shot, bypass one node at a time on a copy. Check disconnected inputs, masks, alpha, frame bounds, cached frames and resource-heavy operations. Review the final result on the Edit timeline at delivery size.`,

  Color: `Color pipeline and shot matching
1. Establish input camera gamut and transfer function, working space, output target and monitoring. Check project and timeline color management, clip input tags, RAW decode, group and timeline nodes, LUTs and Color Space Transforms. Trace the whole path before adding a transform. Avoid normalizing log footage twice. Do not guess a camera profile or change the project pipeline to fix one shot.
2. Save a Gallery still or create a grade version. Check whether nodes affect the clip, group or timeline and whether grades are shared. Start with a representative hero frame. Balance exposure and white balance, then tune contrast, pivot and saturation. Check waveform for tonal placement, RGB parade for channel balance and vectorscope for hue and saturation.
3. Compare neighboring shots using Gallery wipes or split screen. Match black level, highlights, midtones and subject appearance across the cut before applying a look. Keep technical corrections and the creative look on separate, labeled nodes. Check clipping and color shifts over time before propagating grades.
4. For skin, sky or product color, isolate a range with the Qualifier and inspect Highlight view. Refine and soften the matte, intersect it with a Power Window if needed, and track from a clear reference both ways. Check for chatter, halos and leaks through motion or occlusion. For privacy blur, check every affected frame and flag gaps.
5. For mismatched exports compare the same frames, tags, data levels and viewing environment. Verify the output transform and target display before altering the grade. A screenshot alone cannot certify final color or HDR mastering.`,

  Fairlight: `Dialogue, music and mixing
1. Identify the dialogue, effects, ambience and music tracks. Check source channel mapping, panning, track mutes and solos, sends, bus assignments and the intended output layout. For missing audio follow signal from clip to track meter to bus meter to monitor and Deliver output.
2. Fix obvious source problems first. Select the clean mic, adjust clip gain for inconsistent phrases and smooth edits with short fades and matching room tone. Check sync at the start and end. Preserve a clean version before processing.
3. On a representative passage, use EQ for specific rumble or resonances, gentle dynamics for level control and de-essing only where necessary. Audition noise reduction or voice isolation if available. Compare bypassed and processed sound at similar levels for pumping, lost consonants and metallic artifacts. Use clip edits and automation when advanced tools are unavailable.
4. Set dialogue balance before adding music and effects. Use volume keyframes or fader automation to duck music under speech. Check transitions back to full level and return automation to a safe playback mode.
5. Confirm the delivery loudness and true-peak requirements. Reset the meter and measure the complete intended mix. Check peaks, integrated loudness, channel layout and mono compatibility. For stems isolate and verify each requested bus, including shared effects returns. Restore temporary mutes and solos. State which listening checks still need the editor.`,

  Deliver: `Rendering, subtitles and verification
1. Identify the exact cut, audience, format, range, duration, resolution, frame rate, aspect ratio, audio mix and caption requirements. Resolve ambiguous marks or offline sources first. Check for an existing job under edit before touching settings. If Update Job is visible, preserve any pending edits.
2. On Deliver choose Single Clip for a continuous movie or Individual Clips for requested per-shot files. For reviews use a compatible local preset such as H.264 MP4 when suitable. For masters follow the recipient's codec, bit depth, color tags, data levels, audio and handle specifications. Verify original media and cache quality. Check Entire Timeline versus In/Out Range and the displayed duration.
3. For SRT only use the subtitle track export command where available. Establish whether the recipient wants program or excerpt-relative timestamps. For video plus SRT choose separate subtitle export and the correct track. For permanent text choose Burn into video and check the visible language. Preserve track visibility and restore temporary changes, including after failures when permitted.
4. Check every path and generated filename against existing files and queued destinations before writing. Prefer a fresh version. For an explicitly requested overwrite use ask_approval with the exact path immediately before replacement. Stop if denied. Keep uploads off unless separately requested and approved.
5. Add a new job. For queue-only requests stop there. Otherwise select just the intended job, confirm Render 1 or equivalent and recheck paths. Avoid Render All. For failures note the error and frame, inspect source availability, disk space and effects at that frame, then isolate with a short test range if authorized.
6. Verify the new file, not just the queue status. Compare dimensions, duration, opening and closing frames and a middle sample using Tomo's frames tool when permitted. Inspect first and last subtitle cues and sample inside and outside a caption. Check playback and audio separately. Report output paths and unresolved checks.`
}

export const resolvePages = Object.keys(guide)
export const resolveGuide = {
  templateId: RESOLVE_GUIDE_ID,
  name: 'Work in DaVinci Resolve',
  when: 'Help with DaVinci Resolve projects, media, proxies, editing, multicam, subtitles, Fusion effects, color grading, Fairlight audio, delivery and troubleshooting.',
  steps: Object.entries(guide).map(([page, text]) => `## ${page}\n${text}`).join('\n\n'),
  botId: null,
  sourceSessionId: null
} as const

// Keep the saved text self-contained. An unfamiliar format falls back to plain text,
// so an edited or older copy never loses instructions when the app changes.
export const splitResolveGuide = (steps: string): string[] | null => {
  const parts = steps.split(/(?:^|\n\n)## ([^\n]+)\n/)
  if (parts[0] !== '' || parts.length !== 1 + 2 * resolvePages.length) return null
  if (resolvePages.some((page, i) => page !== parts[2 * i + 1])) return null
  return resolvePages.map((_, i) => parts[2 * i + 2]!)
}

export const joinResolveGuide = (parts: string[], pages?: readonly string[]) =>
  resolvePages.flatMap((page, i) =>
    i === 0 || !pages?.length || pages.includes(page) ? [`## ${page}\n${parts[i]}`] : []
  ).join('\n\n')

export const resolveInstructions = (steps: string, pages?: readonly string[]) => {
  if (!pages?.length) return steps
  const selected = pages.map((name) => resolvePages.find((page) => page.toLowerCase() === name.trim().toLowerCase()))
  const parts = splitResolveGuide(steps)
  if (!parts || selected.includes(undefined)) return steps
  return joinResolveGuide(parts, selected.filter((name) => name !== undefined))
}
