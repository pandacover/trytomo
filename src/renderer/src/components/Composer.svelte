<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { untrack } from 'svelte'
  import type { ComputerMode, LessonTarget } from '@shared/computer'
  import type { Attachment } from '@shared/types'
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
  import EffortPicker from './EffortPicker.svelte'
  import ModelPicker from './ModelPicker.svelte'
  import ComposerAddMenu from './ComposerAddMenu.svelte'
  import RecordingStrip from './RecordingStrip.svelte'
  import ToolsChip from './ToolsChip.svelte'

  let {
    placeholder = 'Message',
    tall = false,
    inChat = true,
    model,
    onmodel
  }: {
    placeholder?: string
    tall?: boolean
    inChat?: boolean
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
  const listenLine = $derived(inChat && listening)

  const busy = $derived(app.streaming)
  // A test, not text.trim(): that copied the whole draft on every key, and a paste can be megabytes.
  const hasText = $derived(/\S/.test(text))
  // Messages sent during a reply queue until it ends.
  const sendsWhileBusy = $derived((app.isPrimary || !!app.view?.session.jobId) && (hasText || app.draftAttachments.length > 0))
  const canSend = $derived((hasText || app.draftAttachments.length > 0) && uploading === 0 && app.analyzing.size === 0 && (!busy || sendsWhileBusy))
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
  const computerOn = $derived(app.chat.computerEnabled && app.computerSupported)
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
    untrack(() => loaded !== null && app.setDraft(loaded, value, lesson, mode))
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
        const data = onDisk ? null : await file.arrayBuffer()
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
    textarea?.focus()
  }

  const removeAttachment = (a: Attachment) => {
    const gone = new Set([a.id, app.pointPartner(a.id)].filter((id): id is string => !!id && app.draftAttachments.some((x) => x.id === id)))
    app.draftAttachments = app.draftAttachments.filter((x) => !gone.has(x.id))
    for (const id of gone) void window.api.attachments.discard(id)
  }

  /** Restore failed sends above any newer draft in the original chat. */
  const giveBack = (chat: string, body: string, files: Attachment[], lesson?: LessonTarget, mode?: ComputerMode) => {
    const here = chat === key
    const back = [body, here ? text : app.draftText(chat)].filter((s) => /\S/.test(s)).join('\n\n')
    if (here) {
      text = back
      target = lesson ?? null
      requestedMode = mode
    } else app.setDraft(chat, back, lesson, mode)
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
    if (answering) return answer()
    if (!canSend) return
    const chat = key
    const body = text
    const files = app.draftAttachments
    text = ''
    app.draftAttachments = []
    const mode = requestedMode
    requestedMode = undefined
    if (!(await app.send(body, files, mode))) giveBack(chat, body, files, undefined, mode)
  }

  // On a touch screen the keyboard has no Shift+Enter: Return starts a new line there, and the send button sends.
  const returnSends = !isTouch()
  const onkeydown = (e: KeyboardEvent) => {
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

  voice.onTranscript = (transcript) => {
    text = hasText ? `${text.trimEnd()} ${transcript}` : transcript
    queueMicrotask(() => textarea?.focus())
  }
  voice.onClear = () => {
    text = ''
  }
  voice.hasText = () => hasText

  const micDown = async (e: PointerEvent) => {
    if (e.button !== 0) return
    if (voice.recording) {
      void voice.finish()
      pressedAt = 0
      return
    }
    pressedAt = Date.now()
    await voice.start()
    // Still pressed once the mic opened: this is push-to-talk.
    if (pressedAt && voice.recording) voice.held = true
  }

  const micUp = () => {
    if (pressedAt && voice.recording && Date.now() - pressedAt > 400) void voice.finish()
    else voice.held = false
    pressedAt = 0
  }

  const onWindowKey = (e: KeyboardEvent) => {
    if (app.settingsOpen || app.findOpen) return
    if (modKey(e) && e.key.toLowerCase() === 'm') {
      e.preventDefault()
      // Holding the keys down must not flip the mic on and off.
      if (e.repeat) return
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
    if (!host || !untrack(() => listenLine) || untrack(() => voice.spikes) === 0) return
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

<div bind:this={root} class="composer @container relative z-0 w-full rounded-2xl text-left transition-shadow duration-200" class:focused>
  {#if app.recordingHere || app.draftingSkill}
    <div transition:slide={{ duration: 200 }}><RecordingStrip /></div>
  {/if}
  {#if app.draftAttachments.length > 0 || uploading > 0}
    <div class="flex flex-wrap items-center gap-2 px-2 pt-2">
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
    <div class="flex items-center gap-2 px-4 pt-2 text-caption text-fg-3">
      <button class="min-w-0 flex-1 truncate text-left" onclick={() => app.open(sessionId)}>
        {app.sessions.find((s) => s.id === sessionId)?.title}
      </button>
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
  <div class="relative">
    <textarea
      bind:this={textarea}
      bind:value={text}
      use:listEditing
      {onkeydown}
      {onpaste}
      onfocus={() => (focused = true)}
      onblur={() => (focused = false)}
      rows="1"
      enterkeyhint={returnSends ? 'send' : 'enter'}
      placeholder={toStep && !outdated ? 'Tell it what happened, or press Done' : placeholder}
      class="fit block max-h-56 w-full resize-none bg-transparent px-4 pt-4 pb-1 text-reading outline-none placeholder:text-fg-4 {tall ? 'min-h-16' : 'min-h-12'} {listenLine
        ? 'invisible'
        : ''}"
    ></textarea>
    {#if listenLine}
      <div class="listen absolute inset-x-0 top-0 flex items-center gap-2 px-4 pt-4 text-reading" in:fade={{ duration: 120 }}>
        <span class="thinking">{voice.phase === 'transcribing' ? 'Transcribing' : 'Listening'}</span>
        {#if voice.phase !== 'transcribing'}
          <span class="font-label text-caption font-medium text-fg-3 tabular-nums">{clock(voice.elapsed)}</span>
          <kbd class="studio-kbd ml-auto">{voice.held ? 'Release to transcribe' : 'Esc to cancel'}</kbd>
        {/if}
      </div>
    {/if}
  </div>

  <!-- A container, so the row can drop labels when the composer itself is narrow. -->
  <div class="@container flex items-center gap-1 p-2">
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
    <ComposerAddMenu onattach={() => fileInput?.click()} point={computerOn && app.pointAvailable} onpointadded={() => textarea?.focus()} />
    <ToolsChip bind:requestedMode />
    <span class="ml-auto"></span>
    <ModelPicker placement="up" value={model} onchange={onmodel} />
    <EffortPicker
      {model}
      value={app.isPrimary ? botEffort : app.chat.effort}
      inherited={app.isPrimary ? undefined : defaultEffort}
      onchange={(effort) => app.updateSession({ effort })}
    />
    <button
      bind:this={micButton}
      class="relative grid size-10 shrink-0 place-items-center rounded-full text-fg-2 transition-colors select-none hover:bg-wash {!inChat && listening
        ? '!bg-solid !text-on-solid'
        : ''}"
      aria-label={voice.recording ? 'Finish talking' : 'Talk'}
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
      {#if listenLine}
        <Mascot size={32} state={voice.phase === 'transcribing' ? 'thinking' : 'listening'} level={voice.recording ? voice.level : undefined} />
      {:else}
        <Icon name="mic" size={16} />
      {/if}
    </button>
    <button
      class="grid size-10 shrink-0 place-items-center rounded-full transition-[background-color,color,transform] duration-150 active:scale-[0.94] {(stopping && !app.stoppingHere) || canSend || answering
        ? 'bg-solid text-on-solid hover:bg-solid-hover'
        : 'bg-wash text-fg-4'}"
      aria-busy={stopping && app.stoppingHere}
      use:tip={stopping
        ? app.stoppingHere
          ? 'Stopping…'
          : computerOn && app.stopShortcut
          ? { text: window.api.remote.here ? 'Stop. Shortcut works on the host computer' : 'Stop. Works from any app too', kbd: app.stopShortcut }
          : 'Stop generating'
        : { text: answering ? 'Answer the step' : 'Send', kbd: 'Enter' }}
      disabled={stopping ? app.stoppingHere : outdated || (!canSend && !answering)}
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
    box-shadow:
      inset 0 1px 0 var(--glass-edge),
      0 0 0 1px var(--glass-ring),
      var(--shadow-float);
  }
  .composer::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: var(--glass-bg);
    -webkit-backdrop-filter: blur(24px) saturate(180%);
    backdrop-filter: blur(24px) saturate(180%);
  }
  .composer.focused {
    box-shadow:
      inset 0 1px 0 var(--glass-edge),
      0 0 0 1px var(--ring-2),
      0 0 0 4px var(--wash),
      var(--shadow-float);
  }
  /* CSS sizing avoids a forced layout on every keystroke. */
  .fit {
    field-sizing: content;
  }
  .listen {
    height: calc(var(--reading-lh) + 16px);
  }
</style>
