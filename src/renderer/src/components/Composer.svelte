<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { untrack } from 'svelte'
  import type { ComputerMode, LessonTarget } from '@shared/computer'
  import type { Attachment, Bot, GroupMode } from '@shared/types'
  import { modKey, shortcut } from '@/lib/keys'
  import { fade, pop, slide } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { clock, voice } from '@/lib/voice.svelte'
  import { applyEdit, listEditing } from '@/lib/textarea'
  import { isTouch } from '@/lib/device'
  import AttachmentChip from './AttachmentChip.svelte'
  import Icon from './Icon.svelte'
  import Mascot from './Mascot.svelte'
  import { computerEffort, lowerEffort } from '@shared/models'
  import ComposerModelMenu from './ComposerModelMenu.svelte'
  import ComposerAddMenu from './ComposerAddMenu.svelte'
  import { mentions, mentionOffsets } from '@/lib/mentions'
  import { highlightDraft, nativeDraftHighlights } from '@/lib/mentionHighlights'
  import GroupMentions from './GroupMentions.svelte'
  import Picker from './Picker.svelte'
  import RecordingStrip from './RecordingStrip.svelte'

  let {
    placeholder = 'Message',
    tall = false,
    model,
    onmodel
  }: {
    placeholder?: string
    tall?: boolean
    model: string
    onmodel: (id: string) => void
  } = $props()

  let text = $state('')
  const key = $derived(app.view?.session.id ?? '')
  /** Files on their way in, each for the chat it was added in: it shows as a chip there at once, until it is stored (or fails). */
  let uploads = $state<Array<{ key: number; chat: string; name: string; size: number }>>([])
  let uploadSeq = 0
  const uploadsHere = $derived(uploads.filter((u) => u.chat === key))
  const uploading = $derived(uploadsHere.length)
  let dragging = $state(false)
  let focused = $state(false)
  let textarea: HTMLTextAreaElement | undefined = $state()
  /** Measure in script only on browsers without CSS field-sizing. */
  const sizedByCss = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')
  $effect(() => {
    void text
    if (sizedByCss || !textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  })
  let fileInput: HTMLInputElement | undefined = $state()

  let pressedAt = 0
  let micButton: HTMLButtonElement | undefined = $state()
  const listening = $derived(voice.phase === 'recording' || voice.phase === 'starting' || voice.phase === 'transcribing')

  const busy = $derived(app.streaming)
  const group = $derived(app.group)
  let quoted = $state<string>()
  let picks = $state<string[]>([])
  let menu = $state<ReturnType<typeof GroupMentions>>()
  let dismissed = $state<string>()
  const addressed = $derived(group ? mentions(text, app.groupMembers, picks) : null)
  // Bound work on each keystroke even when a large file is pasted into the input.
  const preview = $derived(group ? text.slice(0, 65_536) : '')
  const marks = $derived(mentionOffsets(preview, app.groupMentionPattern))
  let backdrop = $state<HTMLDivElement>()
  const syncScroll = () => {
    if (textarea && backdrop) backdrop.scrollTop = textarea.scrollTop
  }
  $effect(() => {
    if (nativeDraftHighlights && textarea) return highlightDraft(textarea, marks)
    if (marks.length) syncScroll()
  })
  const quote = $derived(quoted && group ? app.groupQuote(quoted) : null)
  const recipient = $derived(app.groupMembers.find((b) => b.id === quote?.authorBotId))
  const lead = $derived(app.groupMembers.find((b) => b.id === group?.leadId))
  const to = $derived(addressed?.recipients.length ? addressed.recipients : recipient ? [recipient] : [])
  const directBot = $derived(app.groupOperator ?? lead)
  const operatorConflict = $derived(!!app.groupComputer && to.length > 0 && !to.some((b) => b.id === app.groupComputer?.operatorId))
  const modes = $derived([
    { id: 'direct', name: 'Direct', note: (directBot?.name ?? 'The lead') + ' or the bots you @mention' },
    { id: 'roundtable', name: 'Roundtable', note: 'Ask all ' + app.groupMembers.length + ' members independently' },
    { id: 'collaborate', name: 'Collaborate', note: 'Discuss together for up to ' + group?.maxReplies + ' turns' }
  ])
  const modeLabel = $derived(app.groupMode === 'direct' ? 'Direct · ' + (directBot?.name ?? 'Lead') :
    app.groupMode === 'roundtable' ? 'Roundtable · ' + app.groupMembers.length : 'Collaborate · ' + group?.maxReplies)
  const blocked = $derived(!!group && (app.groupReadOnly || app.groupBusy.has(key) || app.pending.length > 0 ||
    operatorConflict || (!!app.groupComputer && !app.groupOperator) || (!!app.groupSkillId && !app.groupSkill)))
  const partialMention = $derived(!!addressed && addressed.at >= 0)
  const chooseMember = (bot: Bot) => {
    if (!addressed || !textarea) return
    const prefix = text.slice(0, addressed.at) + '@' + bot.name + ' '
    picks = [...addressed.recipients.map((b) => b.id), bot.id]
    applyEdit(textarea, { value: prefix + text.slice(addressed.end).trimStart(), start: prefix.length, end: prefix.length })
  }

  export const replyToGroup = (id: string) => {
    quoted = id
    textarea?.focus()
  }
  // A test, not text.trim(): that copied the whole draft on every key, and a paste can be megabytes.
  const hasText = $derived(/\S/.test(text))
  // Messages sent during a reply queue until it ends.
  const sendsWhileBusy = $derived(!group && !!app.view && (hasText || app.draftAttachments.length > 0))
  const canSend = $derived(!listening && !blocked && !partialMention && (hasText || app.draftAttachments.length > 0) && uploading === 0 && app.analyzing.size === 0 && (!busy || sendsWhileBusy))
  // undefined follows the current step until drafting starts. null means a separate message.
  let target = $state<LessonTarget | null | undefined>(undefined)
  let requestedMode = $state<ComputerMode>()
  const lessonTarget = (): LessonTarget | null => {
    const w = app.lesson
    return w ? { id: w.id, sessionId: w.sessionId, messageId: w.messageId } : null
  }
  const toStep = $derived(target === undefined ? app.lesson : target)
  const answering = $derived(!!toStep && hasText)
  const outdated = $derived(!!toStep && toStep.id !== app.lesson?.id)
  const computerRuns = $derived(
    app.isPrimary ? [...app.computerOwners].filter(([, id]) => app.sessions.some((s) => s.id === id && s.jobId)) : []
  )
  const computerOn = $derived((group ? !!app.groupOperator : app.chat.computerEnabled) && app.computerSupported)
  const botEffort = $derived(app.currentBot?.effort ?? app.settings?.settings.effort ?? 'medium')
  const defaultEffort = $derived(computerOn ? lowerEffort(botEffort, computerEffort(model)) : botEffort)
  const stopping = $derived(busy && !answering && !sendsWhileBusy)

  let root: HTMLDivElement | undefined = $state()
  export const focus = () => textarea?.focus()
  export const holdsFocus = () => !!root?.contains(document.activeElement)

  /** Adds a block (such as a quoted reply) after the draft, as one undoable step. */
  export const append = (block: string) => {
    if (!textarea) return
    const head = text.trimEnd()
    const value = head ? `${head}\n\n${block}` : block
    applyEdit(textarea, { value, start: value.length, end: value.length })
    textarea.scrollTop = textarea.scrollHeight
  }

  let loaded: string | null = null
  $effect.pre(() => {
    const next = key
    untrack(() => {
      if (next === loaded) return
      if (loaded !== null) app.parkAttachments(loaded)
      loaded = next
      const draft = app.drafts.get(next)
      text = draft?.text ?? ''
      target = draft ? draft.lesson ?? null : undefined
      requestedMode = draft?.requestedMode
      quoted = draft?.replyTo
      picks = []
      dismissed = undefined
      app.unparkAttachments(next)
    })
  })
  $effect.pre(() => {
    const drafting = hasText || listening
    untrack(() => {
      if (drafting && target === undefined) target = lessonTarget()
      if (!drafting) target = undefined
    })
  })
  $effect(() => {
    const value = text
    const lesson = target ?? undefined
    const mode = requestedMode
    const replyTo = quoted
    untrack(() => loaded !== null && app.setDraft(loaded, value, lesson, mode, replyTo))
  })
  // The draft was thrown away from the sidebar (or its chat deleted).
  $effect(() => {
    const stored = app.drafts.get(key)
    untrack(() => {
      if (!stored && loaded === key && hasText) text = ''
    })
  })

  const VIDEO_FILE = /\.(mp4|m4v|mov|qt|webm|mkv|avi|wmv|mpe?g|3gp|ogv|flv|m2ts)$/i
  const isVideo = (f: File) => VIDEO_FILE.test(f.name) || (f.type.startsWith('video/') && !/\.m?ts$/i.test(f.name))

  const addFiles = async (files: Iterable<File>) => {
    // The chat they are for: a file stored after another chat was opened still goes to this one.
    const chat = key
    const queued = [...files].map((file) => ({ file, key: ++uploadSeq }))
    uploads.push(...queued.map(({ file, key }) => ({ key, chat, name: file.name || 'pasted-image.png', size: file.size })))
    for (const { file, key } of queued) {
      try {
        // A video on disk is copied by the main process: it may be far too big to pass through here.
        // Undefined: it failed (and said why); null: it isn't on disk, so it is read here like any file.
        const onDisk = isVideo(file) ? await app.attempt(() => window.api.attachments.addVideoFile(file)) : null
        if (onDisk === undefined) continue
        const data = onDisk ? null : await app.attempt(() => file.arrayBuffer())
        if (data === undefined) continue
        const added =
          onDisk ??
          (await app.attempt(() => window.api.attachments.add({ name: file.name || 'pasted-image.png', mime: file.type, data: data! })))
        if (added) {
          app.attachTo(chat, [added])
          if (added.kind === 'audio' && data) void app.analyzeDraft(added, data)
        }
      } finally {
        uploads = uploads.filter((u) => u.key !== key)
      }
    }
    if (!isTouch() && key === chat) textarea?.focus()
  }

  const removeAttachment = (a: Attachment) => {
    const gone = new Set([a.id, app.pointPartner(a.id)].filter((id): id is string => !!id && app.draftAttachments.some((x) => x.id === id)))
    app.draftAttachments = app.draftAttachments.filter((x) => !gone.has(x.id))
    for (const id of gone) void window.api.attachments.discard(id)
  }

  /** Restore failed sends above any newer draft in the original chat. */
  const giveBack = (chat: string, body: string, files: Attachment[], lesson?: LessonTarget, mode?: ComputerMode, replyTo?: string) => {
    const here = chat === key
    const back = [body, here ? text : app.draftText(chat)].filter((s) => /\S/.test(s)).join('\n\n')
    if (here) {
      text = back
      target = lesson ?? null
      requestedMode = mode
      quoted = replyTo
    } else app.setDraft(chat, back, lesson, mode, replyTo)
    app.attachTo(chat, files)
  }

  const answer = async () => {
    const chat = key
    if (!toStep || outdated) return
    const { id, sessionId, messageId } = toStep
    const lesson = { id, sessionId, messageId }
    const body = text
    text = ''
    if (!(await app.answerLesson({ ...lesson, kind: 'said', text: body }))) giveBack(chat, body, [], lesson)
  }

  const submit = async () => {
    if (listening) return
    if (answering) return answer()
    if (!canSend) return
    const chat = key
    const body = text
    const files = app.draftAttachments
    const route = group ? {
      mode: to.length ? 'direct' as const : app.groupMode,
      recipientIds: to.length ? to.map((bot) => bot.id) : undefined,
      replyTo: quote?.id,
      computer: app.groupComputer ? { ...app.groupComputer } : undefined,
      skillId: app.groupSkillId
    } : undefined
    if (group) app.clearGroupTools()
    quoted = undefined
    picks = []
    text = ''
    app.draftAttachments = []
    const mode = requestedMode
    requestedMode = undefined
    if (!(await app.send(body, files, mode, route))) giveBack(chat, body, files, undefined, mode, route?.replyTo)
  }

  // On a touch screen the keyboard has no Shift+Enter: Return starts a new line there, and the send button sends.
  const returnSends = !isTouch()
  const suggestion = $derived(
    text === '' && !listening && !blocked && !toStep && !quoted && !requestedMode && !app.asks.length &&
    !app.draftAttachments.length && !uploading && !app.recordingHere && !app.draftingSkill && !app.groupSkillId && !app.groupComputer
      ? app.promptSuggestion : null
  )
  const acceptSuggestion = () => {
    // The DOM may have an edit that Svelte hasn't reflected yet.
    if (!suggestion || !textarea || textarea.value !== '') return
    const value = suggestion.text
    app.dismissSuggestion()
    applyEdit(textarea, { value, start: value.length, end: value.length })
  }
  const onkeydown = (e: KeyboardEvent) => {
    if (menu && (e.key === 'Escape' || menu.navigate(e))) {
      if (e.key === 'Escape') dismissed = text
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (suggestion && textarea?.value === '' && !e.defaultPrevented && !e.isComposing &&
        !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && ['Tab', 'ArrowRight', 'Escape'].includes(e.key)) {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') app.dismissSuggestion()
      else acceptSuggestion()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && returnSends) {
      e.preventDefault()
      void submit()
    }
  }

  const onpaste = (e: ClipboardEvent) => {
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length > 0) {
      e.preventDefault()
      void addFiles(files)
    }
  }

  let speechChat = ''
  voice.onTranscript = (transcript) => {
    // Transcription may finish after switching chats. Keep it in the draft it came from.
    if (speechChat !== key) {
      const draft = app.drafts.get(speechChat)
      app.setDraft(speechChat, [draft?.text.trimEnd(), transcript].filter(Boolean).join(' '), draft?.lesson, draft?.requestedMode, draft?.replyTo)
      return
    }
    text = hasText ? `${text.trimEnd()} ${transcript}` : transcript
    if (!isTouch()) queueMicrotask(() => textarea?.focus())
  }
  voice.onClear = () => {
    text = ''
  }
  voice.hasText = () => hasText

  const micDown = async (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return
    if (voice.recording) {
      void voice.finish()
      pressedAt = 0
      return
    }
    if (voice.busy) return
    speechChat = key
    pressedAt = Date.now()
    await voice.start()
    // Still pressed once the mic opened: this is push-to-talk.
    if (pressedAt && voice.recording) voice.held = true
  }

  const micUp = (e: PointerEvent) => {
    if (!e.isPrimary) return
    if (pressedAt && e.type === 'pointercancel') voice.cancel()
    else if (pressedAt && Date.now() - pressedAt > 400) {
      if (voice.phase === 'starting') voice.cancel()
      else void voice.finish()
    } else voice.held = false
    pressedAt = 0
  }

  const onWindowKey = (e: KeyboardEvent) => {
    if (app.settingsOpen || app.findOpen || app.groupEditor || app.skillDraft) return
    if (modKey(e) && e.key.toLowerCase() === 'm') {
      e.preventDefault()
      // Holding the keys down must not flip the mic on and off.
      if (e.repeat) return
      if (!voice.busy) speechChat = key
      voice.toggle()
    }
    if (e.key === 'Escape' && !e.defaultPrevented) {
      if (voice.recording || voice.phase === 'starting') {
        e.preventDefault()
        voice.cancel()
      } else if (voice.home === 'ready' && voice.phase === 'idle') {
        e.preventDefault()
        voice.startOver()
      }
    }
  }

  $effect(() => {
    void voice.spikes
    const host = untrack(() => micButton)
    if (!host || !untrack(() => listening) || untrack(() => voice.spikes) === 0) return
    const ring = document.createElement('span')
    ring.className = 'ripple'
    ring.style.setProperty('--rs', '32px')
    ring.style.setProperty('--rg', '1.9')
    host.append(ring)
    ring.addEventListener('animationend', () => ring.remove())
  })

  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files')
</script>

<svelte:window
  onkeydown={onWindowKey}
  ondragover={(e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragging = true
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget) dragging = false
  }}
  ondrop={(e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragging = false
    void addFiles(e.dataTransfer?.files ?? [])
  }}
/>

{#if dragging}
  <div class="pointer-events-none fixed inset-2 z-40 grid place-items-center rounded-2xl bg-bg/85 shadow-[inset_0_0_0_1px_var(--fg-2)]" transition:fade={{ duration: 120 }}>
    <div class="text-center">
      <div class="font-serif text-title">Drop to attach</div>
      <div class="mt-1 text-body text-muted">Images, PDFs, text and code</div>
    </div>
  </div>
{/if}

<div bind:this={root} class="composer @container relative z-0 w-full rounded-2xl text-left transition-shadow duration-200" class:focused class:hidden={app.groupReadOnly && !busy}>
  {#if addressed && partialMention && dismissed !== text && focused}
    <GroupMentions bind:this={menu} choices={addressed.choices} pick={chooseMember} />
  {/if}
  <div class="extras">
  {#if group && (app.groupComputer || app.groupSkillId)}
    <div class="mx-3 mt-3 flex flex-wrap items-center gap-2 text-caption">
      {#if app.groupComputer}
        <button class="btn sm min-w-0 max-w-full" data-group-computer aria-label="Remove computer access"
          use:tip={'Remove computer access'} onclick={() => (app.groupComputer = undefined)}>
          <Icon name="monitor" size={14} />
          <span class="truncate">{app.groupOperator?.name ?? 'Unavailable'} · {app.groupComputer.mode === 'teach' ? 'Show me' : app.groupComputer.mode === 'do' ? 'Do it' : 'Computer · Auto'}</span>
          <Icon name="x" size={14} />
        </button>
      {/if}
      {#if app.groupSkillId}
        <button class="btn sm min-w-0 max-w-full" data-group-skill-chip aria-label="Remove skill" use:tip={'Remove skill'}
          onclick={() => (app.groupSkillId = undefined)}>
          <Icon name="sparkle" size={14} /><span class="truncate">{app.groupSkill?.name ?? 'Unavailable skill'}</span><Icon name="x" size={14} />
        </button>
      {/if}
      {#if operatorConflict}
        <p class="text-danger" role="status">Include the operator in your @mentions or remove computer access.</p>
      {/if}
    </div>
  {/if}
  {#if quote}
    <div class="mx-3 mt-3 flex items-center gap-2 rounded-sm bg-wash py-1 pl-2 pr-1 text-caption">
      <Icon name="reply" size={16} class="shrink-0" />
      <span class="truncate"><b>{recipient?.name ?? 'Reply'}</b> · {quote.content.slice(0, 140)}</span>
      <button class="icon-btn xs ml-auto" aria-label="Cancel reply" onclick={() => (quoted = undefined)}><Icon name="x" size={16} /></button>
    </div>
  {/if}
  {#if app.recordingHere || app.draftingSkill}
    <div transition:slide={{ duration: 200 }}><RecordingStrip /></div>
  {/if}
  {#if app.draftAttachments.length > 0 || uploading > 0}
    <div class="attachments flex flex-wrap items-center gap-2 px-2 pt-2" data-hscroll>
      {#each app.draftAttachments as a (a.id)}<AttachmentChip attachment={a} onremove={() => removeAttachment(a)} />{/each}
      {#each uploadsHere as u (u.key)}
        <div class="flex h-12 items-center gap-2 rounded-lg bg-card pr-4 pl-2 shadow-[0_0_0_1px_var(--ring)]" data-uploading in:pop>
          <div class="grid size-8 animate-pulse place-items-center rounded-sm bg-bubble text-fg-3" aria-hidden="true"><Icon name="paperclip" size={16} /></div>
          <div class="min-w-0">
            <div class="max-w-36 truncate text-caption text-fg-2">{u.name}</div>
            <div class="thinking text-caption">Uploading…</div>
          </div>
        </div>
      {/each}
      {#if app.analyzing.size > 0}<span class="thinking px-2 text-caption" in:fade>Finding the beat…</span>{/if}
    </div>
  {/if}

  {#each computerRuns as [messageId, sessionId] (messageId)}
    {@const mode = app.computerModes.get(messageId)}
    {@const owner = app.sessions.find((s) => s.id === sessionId)?.botId}
    <div class="flex items-center gap-2 px-4 pt-2 text-caption text-fg-3">
      <span class="min-w-0 flex-1 truncate">{app.bots.find((bot) => bot.id === owner)?.name ?? app.primaryBot?.name}</span>
      <button class="btn sm" onclick={() => app.setComputerMode(messageId, mode === 'do' ? 'teach' : 'do')}
        use:tip={mode === 'do' ? 'Show me how instead' : 'Do it for me instead'}>{mode === 'do' ? 'Doing it' : 'Showing you'}</button>
      <button class="btn sm" onclick={() => app.stopReply(messageId)}>Stop</button>
    </div>
  {/each}
  {#if toStep || app.lesson || requestedMode}
    <div class="flex flex-wrap items-center gap-2 px-4 pt-2 text-caption text-fg-2">
      {#if toStep}
        <span>{outdated ? 'That step has ended' : `Answering step ${app.lesson?.step}`}</span>
        <button class="btn sm" onclick={() => (target = null)}>New message</button>
      {:else if requestedMode}
        <button class="btn sm" onclick={() => (requestedMode = undefined)} use:tip={'Use automatic detection again'}>
          {requestedMode === 'teach' ? 'Show me' : 'Do it'} <Icon name="x" size={12} />
        </button>
      {:else}
        <span>New message</span>
      {/if}
      {#if app.lesson && (!toStep || outdated)}
        <button class="btn sm" onclick={() => (target = lessonTarget())}>Answer step {app.lesson.step}</button>
      {/if}
    </div>
  {/if}
  </div>
  <div class="relative" class:predicting={!!suggestion}>
    {#if !nativeDraftHighlights && marks.length && !listening}
      <!-- Older remote browsers can paint just the backgrounds behind the native input. -->
      <div bind:this={backdrop} aria-hidden="true" class="mention-backdrop pointer-events-none absolute inset-0 overflow-y-auto px-4 pt-4 pb-1 text-reading break-words whitespace-pre-wrap text-transparent select-none">{#each marks as mark, i}{preview.slice(marks[i - 1]?.end ?? 0, mark.start)}<span>{preview.slice(mark.start, mark.end)}</span>{/each}{preview.slice(marks.at(-1)?.end)}{preview.endsWith('\n') ? '\u200b' : ''}</div>
    {/if}
    <textarea
      bind:this={textarea}
      onscroll={syncScroll}
      bind:value={text}
      use:listEditing
      {onkeydown}
      {onpaste}
      onfocus={() => { focused = true; dismissed = undefined }}
      onblur={() => (focused = false)}
      rows="1"
      enterkeyhint={returnSends ? 'send' : 'enter'}
      aria-label={suggestion ? 'Message' : undefined}
      aria-describedby={suggestion ? 'follow-up-hint' : undefined}
      placeholder={suggestion ? '' : toStep && !outdated ? 'Tell it what happened, or press Done' :
        quote ? 'Reply or @mention another member' : group ? 'Message the group or start with @' : placeholder}
      class="fit relative block max-h-56 w-full resize-none bg-transparent px-4 pt-4 pb-1 text-reading outline-none placeholder:text-fg-4 {tall ? 'min-h-16' : 'min-h-12'} {listening
        ? 'invisible'
        : ''}"
    ></textarea>
    {#if suggestion}
      <div id="follow-up-hint" class="hint pointer-events-none relative self-start px-4 pt-4 pb-1 text-reading text-fg-4 select-none">
        <span class="sr-only">Suggested next message. </span>{suggestion.text}
        <button type="button" tabindex="-1" class="pointer-events-auto ms-1 inline-flex align-middle text-fg-3 hover:text-fg"
          aria-label="Accept suggested message" onmousedown={(e) => e.preventDefault()} onclick={acceptSuggestion}>
          {#if isTouch()}<Icon name="chevronRight" size={16} />{:else}<kbd class="studio-kbd">Tab</kbd>{/if}
        </button>
        <span class="sr-only">Press Tab or Right Arrow to accept, Escape to dismiss.</span>
      </div>
    {/if}
    {#if listening}
      <div class="listen absolute inset-x-0 top-0 flex items-center gap-2 px-4 pt-4 text-reading" in:fade={{ duration: 120 }}>
        <span class="thinking">{voice.phase === 'transcribing' ? 'Transcribing' : 'Listening'}</span>
        {#if voice.phase !== 'transcribing'}
          <span class="font-label text-caption font-medium text-fg-3 tabular-nums">{clock(voice.elapsed)}</span>
          <kbd class="studio-kbd ml-auto">{voice.held ? 'Release to transcribe' : 'Esc to cancel'}</kbd>
          {#if isTouch()}
            <button class="btn quiet ml-auto" aria-label="Cancel voice input" onclick={() => voice.cancel()}>Cancel</button>
          {/if}
        {/if}
      </div>
    {/if}
  </div>

  <!-- A container, so the row can drop labels when the composer itself is narrow. -->
  <div class="toolbar @container relative flex items-center gap-1 p-2">
    <input
      bind:this={fileInput}
      type="file"
      multiple
      class="hidden"
      onchange={(e) => {
        const input = e.currentTarget
        void addFiles([...(input.files ?? [])]).then(() => (input.value = ''))
      }}
    />
    <ComposerAddMenu bind:requestedMode onattach={() => fileInput?.click()} point={computerOn && app.pointAvailable} onpointadded={() => textarea?.focus()} />
    <span class="ml-auto"></span>
    {#if group}
      {#if to.length || partialMention}
        <span class="min-w-0 truncate px-2 text-body font-medium text-fg-2" data-group-target>
          {partialMention ? 'Choose a member' : 'To ' + to.map((b) => b.name).join(', ')}
        </span>
      {:else}
        <Picker title="Group mode" value={app.groupMode} choices={modes} label={modeLabel} placement="up" data-group-mode
          onchange={(id) => { app.chooseGroupMode(id as GroupMode); textarea?.focus() }} />
      {/if}
    {:else}
      <ComposerModelMenu
        {model}
        {onmodel}
        effort={app.chat.effort}
        inherited={app.isPrimary ? botEffort : defaultEffort}
      />
    {/if}
    <button
      bind:this={micButton}
      class="relative grid size-10 shrink-0 place-items-center rounded-full text-fg-2 transition-colors select-none hover:bg-wash"
      aria-label={voice.recording ? 'Finish talking' : 'Talk'}
      data-longpress
      data-tip-no-label
      use:tip={{ text: 'Voice: hold to talk, or click to start and stop', kbd: shortcut('M') }}
      disabled={voice.phase === 'transcribing'}
      onpointerdown={micDown}
      onpointerup={micUp}
      onpointerleave={micUp}
      onpointercancel={micUp}
      oncontextmenu={(e) => e.preventDefault()}
      style="touch-action: none"
    >
      {#if listening}
        <Mascot size={32} state={voice.phase === 'transcribing' ? 'thinking' : 'listening'} level={voice.recording ? voice.level : undefined} />
      {:else}
        <Icon name="mic" size={16} />
      {/if}
    </button>
    <button
      class="grid size-10 shrink-0 place-items-center rounded-full transition-[background-color,color,transform] duration-150 active:scale-[0.94] {(stopping && !app.stoppingHere) || canSend || answering
        ? 'bg-solid text-on-solid hover:bg-solid-hover'
        : 'bg-wash text-fg-4'}"
      data-group-stop={group && stopping ? '' : undefined}
      aria-busy={stopping && app.stoppingHere}
      use:tip={stopping
        ? app.stoppingHere
          ? 'Stopping…'
          : computerOn && app.stopShortcut
          ? { text: window.api.remote.here ? 'Stop. Shortcut works on the host computer' : 'Stop. Works from any app too', kbd: app.stopShortcut }
          : 'Stop generating'
        : { text: answering ? 'Answer the step' : 'Send', kbd: 'Enter' }}
      disabled={stopping ? app.stoppingHere : listening || outdated || (!canSend && !answering)}
      onmousedown={(e) => { if (isTouch() && document.activeElement === textarea) e.preventDefault() }}
      onclick={() => (stopping ? app.stop() : submit())}
    >
      {#key stopping}
        <span in:pop={{ duration: 160 }} class={stopping && app.stoppingHere ? 'animate-pulse' : ''}><Icon name={stopping ? 'stop' : 'arrowUp'} size={16} stroke={2} filled={stopping} /></span>
      {/key}
      <span class="sr-only">{stopping ? 'Stop' : 'Send'}</span>
    </button>
  </div>
</div>

<style>
  /* Apply frosting behind the composer so the model menu can still blur the page outside it. */
  .composer {
    box-shadow: inset 0 1px 0 var(--glass-edge), 0 0 0 1px var(--pane-edge), var(--pane-shadow);
  }
  .composer::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: linear-gradient(145deg, rgb(255 255 255 / .09), transparent 65%), var(--composer-tint);
    backdrop-filter: blur(18px) saturate(125%);
  }
  .composer.focused {
    box-shadow: inset 0 1px 0 var(--glass-edge), 0 0 0 1px var(--glass-edge), 0 0 0 3px var(--pane-tint), var(--pane-shadow);
  }
  .predicting {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .predicting > :is(.fit, .hint) {
    grid-area: 1 / 1;
  }
  .hint {
    overflow-wrap: anywhere;
  }
  /* CSS sizing avoids a forced layout on every keystroke. */
  .fit {
    field-sizing: content;
  }
  .extras {
    display: contents;
  }
  :global(:root[data-touch]) .extras {
    display: block;
    max-height: clamp(48px, calc(var(--vvh, 100dvh) * .24), 200px);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  :global(:root[data-touch]) .attachments {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding-block: 4px;
    scrollbar-width: none;
  }
  :global(:root[data-touch]) .attachments > :global(*) {
    flex-shrink: 0;
  }
  :global(:root[data-touch]) .fit {
    max-height: clamp(48px, calc(var(--vvh, 100dvh) * .33 - 20px), 224px);
    overscroll-behavior: contain;
  }
  @container mobile-viewport (height < 260px) {
    .fit { min-height: 44px; padding-top: 8px; }
    .toolbar { padding-block: 4px; }
    :global(:root[data-touch]) .attachments { padding-block: 0; }
    :global(:root[data-touch]) .extras {
      max-height: clamp(32px, calc(var(--vvh, 100dvh) - var(--bar-h) - 100px), 48px);
    }
  }
  .mention-backdrop {
    scrollbar-color: transparent transparent;
  }
  .mention-backdrop span {
    background-color: var(--mention-bg);
  }
  :global(:root[data-touch]) .mention-backdrop {
    font-size: max(16px, 1em);
  }
  .listen {
    height: calc(var(--reading-lh) + 16px);
  }
</style>
