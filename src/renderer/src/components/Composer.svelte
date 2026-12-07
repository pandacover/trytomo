<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { untrack } from 'svelte'
  import { stopShortcutLabel } from '@shared/computer'
  import type { Attachment } from '@shared/types'
  import { isMac, modKey, shortcut } from '@/lib/keys'
  import { fade, pop, slide } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { clock, voice } from '@/lib/voice.svelte'
  import { applyEdit, listEditing } from '@/lib/textarea'
  import { isTouch } from '@/lib/device'
  import AttachmentChip from './AttachmentChip.svelte'
  import Icon from './Icon.svelte'
  import Mascot from './Mascot.svelte'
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
    /** Home: a taller box. */
    tall?: boolean
    /** In a chat the mascot takes the mic's place while it listens; on Home the mascot is in the middle. */
    inChat?: boolean
    model: string
    onmodel: (id: string) => void
  } = $props()

  let text = $state('')
  /** The open chat ('' is the new chat): what is unsent is kept by it. */
  const key = $derived(app.view?.session.id ?? '')
  /** Files on their way in, each for the chat it was added in: it shows as a chip there at once, until it is stored (or fails). */
  let uploads = $state<Array<{ key: number; chat: string; name: string; size: number }>>([])
  let uploadSeq = 0
  const uploadsHere = $derived(uploads.filter((u) => u.chat === key))
  const uploading = $derived(uploadsHere.length)
  let dragging = $state(false)
  let focused = $state(false)
  let textarea: HTMLTextAreaElement | undefined = $state()
  /**
   * The box grows with its text by CSS (field-sizing). A browser without it (Safari before it
   * shipped) would keep it one line tall, hiding what is typed: there script sizes it.
   */
  const sizedByCss = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')
  $effect(() => {
    void text
    if (sizedByCss || !textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  })
  let fileInput: HTMLInputElement | undefined = $state()

  // Push-to-talk (lib/voice.svelte.ts): hold the mic to talk, or click once to start and again to stop.
  let pressedAt = 0
  let micButton: HTMLButtonElement | undefined = $state()
  const listening = $derived(voice.phase === 'recording' || voice.phase === 'starting' || voice.phase === 'transcribing')
  /** The composer shows the listening line in place of the text (in a chat; Home has the stage). */
  const listenLine = $derived(inChat && listening)

  const busy = $derived(app.streaming)
  // A test, not text.trim(): that copied the whole draft on every key, and a paste can be megabytes.
  const hasText = $derived(/\S/.test(text))
  // Nothing waits on a reply: a message sent while one runs (to Tomo, in a job or a bot's own
  // thread) is queued and answered as soon as it ends.
  const sendsWhileBusy = $derived((app.isPrimary || !!app.view?.session.jobId) && (hasText || app.draftAttachments.length > 0))
  const canSend = $derived((hasText || app.draftAttachments.length > 0) && uploading === 0 && app.analyzing.size === 0 && (!busy || sendsWhileBusy))
  // While a Show-me step waits, a message answers it (the reply goes on); attachments stay in the draft.
  const answering = $derived(app.teaching && hasText)
  const computerOn = $derived(app.chat.computerEnabled && app.computerSupported)
  const stopping = $derived(busy && !answering && !sendsWhileBusy)


  let root: HTMLDivElement | undefined = $state()
  export const focus = () => textarea?.focus()
  /** Whether the keyboard is in the composer: its text, or one of its buttons. */
  export const holdsFocus = () => !!root?.contains(document.activeElement)

  /** Adds a block (such as a quoted reply) after the draft, as one undoable step. */
  export const append = (block: string) => {
    if (!textarea) return
    const head = text.trimEnd()
    const value = head ? `${head}\n\n${block}` : block
    applyEdit(textarea, { value, start: value.length, end: value.length })
    textarea.scrollTop = textarea.scrollHeight
  }

  // Each chat keeps its own unsent text and attachments.
  let loaded: string | null = null
  $effect.pre(() => {
    const next = key
    untrack(() => {
      if (next === loaded) return
      if (loaded !== null) app.parkAttachments(loaded)
      loaded = next
      text = app.draftText(next)
      app.unparkAttachments(next)
    })
  })
  $effect(() => {
    const value = text
    untrack(() => loaded !== null && app.setDraft(loaded, value))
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
    // Every file shows at once, by name, before any of them is read.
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
    // A Point's image and note go together.
    const gone = new Set([a.id, app.pointPartner(a.id)].filter((id): id is string => !!id && app.draftAttachments.some((x) => x.id === id)))
    app.draftAttachments = app.draftAttachments.filter((x) => !gone.has(x.id))
    for (const id of gone) void window.api.attachments.discard(id)
  }

  /**
   * A send that failed: its text and files go back to the chat it was sent in, also when another is
   * open by now (they used to land in whichever was), above anything written there since.
   */
  const giveBack = (chat: string, body: string, files: Attachment[]) => {
    const here = chat === key
    const back = [body, here ? text : app.draftText(chat)].filter((s) => /\S/.test(s)).join('\n\n')
    if (here) text = back
    else app.setDraft(chat, back)
    app.attachTo(chat, files)
  }

  const answer = async () => {
    const chat = key
    const body = text
    text = ''
    if (!(await app.send(body, []))) giveBack(chat, body, [])
  }

  const submit = async () => {
    if (answering) return answer()
    if (!canSend) return
    const chat = key
    const body = text
    const files = app.draftAttachments
    text = ''
    app.draftAttachments = []
    // Put the draft back when it didn't go, so nothing is lost.
    if (!(await app.send(body, files))) giveBack(chat, body, files)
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

  // The transcript joins the draft; the voice stage can also clear it (Esc to start over).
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
    // Cmd+M on a Mac, Ctrl+M elsewhere.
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

  // A ring leaves the mic's mascot on each spike in the voice.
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
        <!-- A file on its way in: its chip, by name, at once; the stored file takes its place. -->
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
      placeholder={app.teaching ? 'Tell it what happened, or press Done' : placeholder}
      class="fit block max-h-56 w-full resize-none bg-transparent px-4 pt-4 pb-1 text-reading outline-none placeholder:text-fg-4 {tall ? 'min-h-16' : 'min-h-12'} {listenLine
        ? 'invisible'
        : ''}"
    ></textarea>
    {#if listenLine}
      <!-- Voice in a chat: the mascot takes the mic's place, and this line the text's. -->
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
    <!-- Left: what to add or start (+, Point among them), then what this chat's bot may do and
         whether Tomo answers its approvals. Space alone groups them apart from the right. -->
    <ComposerAddMenu onattach={() => fileInput?.click()} point={computerOn && !window.api.remote.here} onpointadded={() => textarea?.focus()} />
    <ToolsChip />
    <span class="ml-auto"></span>
    <ModelPicker placement="up" value={model} onchange={onmodel} />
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
          : computerOn
          ? { text: 'Stop. Works from any app too', kbd: stopShortcutLabel(isMac) }
          : 'Stop generating'
        : { text: answering ? 'Answer the step' : 'Send', kbd: 'Enter' }}
      disabled={stopping ? app.stoppingHere : !canSend && !answering}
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
  /*
   * Glass, as app.css .glass-float, but the frosting is on a layer behind the content rather than on
   * the box itself: a box with a backdrop filter stops its children's own backdrop filters seeing
   * past it, and the model list (glass too) opens outside the composer.
   */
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
  /* Focused, its ring firms up and a soft halo joins it. */
  .composer.focused {
    box-shadow:
      inset 0 1px 0 var(--glass-edge),
      0 0 0 1px var(--ring-2),
      0 0 0 4px var(--wash),
      var(--shadow-float);
  }
  /*
   * The box grows with its text up to its max-height. Script measured it on every key (height
   * auto, then read scrollHeight), a forced layout of the window each time.
   */
  .fit {
    field-sizing: content;
  }
  /* The listening line sits on the textarea's first line, at its height. */
  .listen {
    height: calc(var(--reading-lh) + 16px);
  }
</style>
