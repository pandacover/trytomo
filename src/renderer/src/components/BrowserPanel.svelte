<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import type { ElementInfo } from '@shared/types'
  import { normalizeUrl } from '@shared/url'
  import { fade, fly, pop } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import type { Snippet } from 'svelte'
  import Icon from './Icon.svelte'

  /** The panel's tabs (App.svelte), at the start of the header. */
  let { tabs }: { tabs: Snippet } = $props()

  type WebviewEl = HTMLElement & {
    getWebContentsId(): number
    getURL(): string
    getTitle(): string
    canGoBack(): boolean
    canGoForward(): boolean
    goBack(): void
    goForward(): void
    reload(): void
    stop(): void
    loadURL(url: string): Promise<void>
    isLoading(): boolean
  }

  let view: WebviewEl | undefined = $state()
  let stage: HTMLDivElement | undefined = $state()
  let address = $state('')
  let editingAddress = $state(false)
  let attachedId = $state<number | null>(null)
  // A chat switch can move the panel without another dom-ready. Reattaching
  // would invalidate live references and register duplicate guest listeners.
  $effect(() => {
    if (attachedId !== null)
      void window.api.browser.setPanelSession(attachedId, app.browserSession || null).catch(() => undefined)
  })
  // Read once: rebinding src on every navigation would reload the page.
  const initialSrc = untrack(() => app.browser.url || 'about:blank')

  // Annotation: freehand marks become a cropped screenshot; element picks become text context.
  let mode = $state<'none' | 'draw' | 'select'>('none')
  let strokes = $state<Array<Array<{ x: number; y: number }>>>([])
  let drawing = false
  let hovered = $state<ElementInfo | null>(null)
  let pending = $state<{ kind: 'draw'; rect: Rect } | { kind: 'select'; element: ElementInfo } | null>(null)
  let note = $state('')
  let busyCapture = $state(false)

  // Recording: screencast frames are painted to a canvas that MediaRecorder captures.
  let recorder: MediaRecorder | null = null
  let recording = $state(false)
  let recStart = 0
  let recElapsed = $state(0)
  let recTimer: ReturnType<typeof setInterval> | undefined
  let paintTimer: ReturnType<typeof setInterval> | undefined
  let lastFrame: HTMLImageElement | null = null
  let offFrames: (() => void) | null = null
  // Who started the recording: the user's goes into their message, the assistant's back to its reply.
  let recordingFor: 'user' | 'agent' = 'user'
  let recLimit: ReturnType<typeof setTimeout> | undefined
  /** How long the assistant may record before the panel stops it. */
  const AGENT_RECORDING_MS = 5 * 60_000

  type Rect = { x: number; y: number; width: number; height: number }

  const isBlank = $derived(!app.browser.url || app.browser.url === 'about:blank')
  const host = $derived.by(() => {
    try {
      return new URL(app.browser.url).host
    } catch {
      return ''
    }
  })

  const sync = () => {
    if (!view) return
    const url = view.getURL()
    app.browser.url = url
    app.browser.title = view.getTitle()
    app.browser.canBack = view.canGoBack()
    app.browser.canForward = view.canGoForward()
    if (!editingAddress) address = url === 'about:blank' ? '' : url
  }

  onMount(() => {
    const el = view
    if (!el) return
    let requested: number | null = null
    const detach = () => {
      requested = null
      if (attachedId !== null) void window.api.browser.setPanelSession(attachedId, null).catch(() => undefined)
      attachedId = null
    }
    const onReady = () => {
      const id = el.getWebContentsId()
      if (id !== requested) {
        detach()
        requested = id
        void window.api.browser.attach(id).then(() => {
          if (requested === id) attachedId = id
        }).catch(() => {
          if (requested === id) requested = null
        })
      }
      sync()
    }
    const start = () => (app.browser.loading = true)
    const stop = () => {
      app.browser.loading = false
      sync()
    }
    const listeners: Array<[string, () => void]> = [
      ['dom-ready', onReady],
      ['did-navigate', sync],
      ['did-navigate-in-page', sync],
      ['page-title-updated', sync],
      ['did-start-loading', start],
      ['did-stop-loading', stop]
    ]
    for (const [type, f] of listeners) el.addEventListener(type, f)
    const offRecord = window.api.browser.onEvent((e) => {
      if (e.type === 'record') void (e.on ? agentStart() : agentStop())
    })
    return () => {
      detach()
      offRecord()
      for (const [type, f] of listeners) el.removeEventListener(type, f)
    }
  })

  onDestroy(() => {
    if (recording) void stopRecording()
  })

  const go = () => {
    if (!view || !address.trim()) return
    editingAddress = false
    void view.loadURL(normalizeUrl(address)).catch(() => undefined)
    view.focus()
  }

  const setMode = (next: typeof mode) => {
    mode = mode === next ? 'none' : next
    strokes = []
    hovered = null
    pending = null
    note = ''
  }

  // ── Freehand ────────────────────────────────────────────────────────────
  const local = (e: PointerEvent) => {
    const r = stage!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const drawDown = (e: PointerEvent) => {
    if (pending) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drawing = true
    strokes.push([local(e)])
  }
  const drawMove = (e: PointerEvent) => {
    if (!drawing) return
    strokes[strokes.length - 1]!.push(local(e))
  }
  const drawUp = () => {
    if (!drawing) return
    drawing = false
    const points = strokes.flat()
    if (points.length < 2) return
    const pad = 18
    const xs = points.map((p) => p.x)
    const ys = points.map((p) => p.y)
    const bounds = stage!.getBoundingClientRect()
    const x = Math.max(0, Math.min(...xs) - pad)
    const y = Math.max(0, Math.min(...ys) - pad)
    pending = {
      kind: 'draw',
      rect: { x, y, width: Math.min(bounds.width, Math.max(...xs) + pad) - x, height: Math.min(bounds.height, Math.max(...ys) + pad) - y }
    }
  }

  const path = (pts: Array<{ x: number; y: number }>) => pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')

  /** Crops the page to the marked area and paints the marks on top. */
  const composite = async (rect: Rect) => {
    // Plain copy: reactive proxies cannot cross IPC.
    const dataUrl = await window.api.browser.capture($state.snapshot(rect))
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    // capturePage takes CSS pixels and returns device pixels.
    const scale = img.naturalWidth / rect.width
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#e5703f'
    ctx.lineWidth = 3 * scale
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const s of strokes) {
      ctx.beginPath()
      s.forEach((p, i) => {
        const px = (p.x - rect.x) * scale
        const py = (p.y - rect.y) * scale
        if (i) ctx.lineTo(px, py)
        else ctx.moveTo(px, py)
      })
      ctx.stroke()
    }
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
    return blob.arrayBuffer()
  }

  // ── Element picker ──────────────────────────────────────────────────────
  let probing = false
  let queued: { x: number; y: number } | null = null
  const probe = async (x: number, y: number) => {
    if (probing) {
      queued = { x, y }
      return
    }
    probing = true
    try {
      hovered = await window.api.browser.elementAt(x, y)
    } catch {
      hovered = null
    } finally {
      probing = false
      if (queued) {
        const next = queued
        queued = null
        void probe(next.x, next.y)
      }
    }
  }
  const selectMove = (e: PointerEvent) => {
    if (pending) return
    const p = local(e)
    void probe(p.x, p.y)
  }
  const selectClick = () => {
    if (pending || !hovered) return
    pending = { kind: 'select', element: hovered }
  }

  const stamp = () => new Date().toISOString().slice(11, 19).replace(/:/g, '')
  /** Saves `body` as a Markdown attachment. */
  const addMarkdown = (name: string, body: string) => window.api.attachments.add({ name, mime: 'text/markdown', data: new TextEncoder().encode(body).buffer })

  const attachAnnotation = async () => {
    if (!pending) return
    busyCapture = true
    try {
      const page = `${app.browser.title || host} (${app.browser.url})`
      if (pending.kind === 'draw') {
        const data = await composite(pending.rect)
        const image = await window.api.attachments.add({ name: `annotation-${stamp()}.png`, mime: 'image/png', data })
        app.addDraftAttachment(image)
        if (note.trim()) {
          const body = `Comment on ${image.name}, marked on ${page}:\n\n${note.trim()}\n`
          app.addDraftAttachment(await addMarkdown(`comment-${stamp()}.md`, body))
        }
      } else {
        const el = pending.element
        const body = [
          `Comment on an element on ${page}`,
          `Selector: ${el.selector}`,
          `Element: <${el.tag}>${el.text ? ` "${el.text}"` : ''}`,
          note.trim() ? `\nNote: ${note.trim()}` : '',
          '\nHTML:\n```html\n' + el.html + '\n```\n'
        ].join('\n')
        app.addDraftAttachment(await addMarkdown(`element-${el.tag}-${stamp()}.md`, body))
      }
      app.toast('Added to your message', 'info')
      setMode('none')
    } catch (e) {
      app.toast(`Could not capture: ${e instanceof Error ? e.message : e}`)
    } finally {
      busyCapture = false
    }
  }

  const popoverAt = $derived.by(() => {
    if (!pending || !stage) return null
    const r = pending.kind === 'draw' ? pending.rect : pending.element.rect
    const bounds = stage.getBoundingClientRect()
    const width = 300
    const left = Math.min(bounds.width - width - 8, Math.max(8, r.x))
    const below = r.y + r.height + 8
    const top = below + 150 < bounds.height ? below : Math.max(8, r.y - 158)
    return { left, top, width }
  })

  // ── Screenshot & recording ──────────────────────────────────────────────
  const screenshot = async () => {
    busyCapture = true
    const shot = await app.attempt(() => window.api.browser.screenshot())
    busyCapture = false
    if (shot) {
      app.addDraftAttachment(shot)
      app.toast('Screenshot added to your message', 'info')
    }
  }

  const startRecording = async (by: 'user' | 'agent' = 'user') => {
    recordingFor = by
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    const sizeFrom = stage!.getBoundingClientRect()
    canvas.width = Math.round(sizeFrom.width * devicePixelRatio)
    canvas.height = Math.round(sizeFrom.height * devicePixelRatio)
    offFrames = window.api.browser.onEvent((e) => {
      if (e.type !== 'frame') return
      const img = new Image()
      img.onload = () => {
        if (canvas.width !== img.naturalWidth) {
          canvas.width = img.naturalWidth
          canvas.height = img.naturalHeight
        }
        lastFrame = img
      }
      img.src = `data:image/jpeg;base64,${e.data}`
    })
    // Frames only arrive when the page repaints, so repaint the latest one on a steady tick.
    paintTimer = setInterval(() => {
      if (lastFrame) ctx.drawImage(lastFrame, 0, 0, canvas.width, canvas.height)
    }, 1000 / 30)
    await app.attempt(() => window.api.browser.screencast(true))
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm'
    const chunks: Blob[] = []
    recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 6_000_000 })
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: 'video/webm' })
      const seconds = Math.round((Date.now() - recStart) / 1000)
      if (by === 'agent') {
        // The reply that asked for it is told where it went; the user sees it here.
        const path = await app.attempt(async () => window.api.browser.recordReply({ ok: true, data: await blob.arrayBuffer(), seconds }))
        if (path) app.toast(`Recording saved to ${path}`, 'info')
        return
      }
      const path = await app.attempt(async () => window.api.browser.saveRecording(await blob.arrayBuffer()))
      if (!path) return
      const body = `Screen recording of ${app.browser.title || host} (${app.browser.url}), ${seconds}s.\nSaved to: ${path}\n`
      const note = await app.attempt(() => addMarkdown(`recording-${stamp()}.md`, body))
      if (note) app.addDraftAttachment(note)
      app.toast(`Recording saved to ${path}`, 'info')
    }
    recorder.start(1000)
    recStart = Date.now()
    recElapsed = 0
    recTimer = setInterval(() => (recElapsed = Math.floor((Date.now() - recStart) / 1000)), 250)
    if (by === 'agent') recLimit = setTimeout(() => void stopRecording(), AGENT_RECORDING_MS)
    recording = true
  }

  const stopRecording = async () => {
    recording = false
    clearTimeout(recLimit)
    clearInterval(recTimer)
    clearInterval(paintTimer)
    offFrames?.()
    offFrames = null
    lastFrame = null
    await window.api.browser.screencast(false).catch(() => undefined)
    if (recorder?.state !== 'inactive') recorder?.stop()
    recorder = null
  }

  // The assistant's browser_record: each start and stop is answered, a stop with the finished video (see onstop).
  const agentStart = async () => {
    if (recording) {
      const reply = recordingFor === 'agent' ? { ok: true as const } : { ok: false as const, error: 'The user is already recording the browser.' }
      return void window.api.browser.recordReply(reply).catch(() => undefined)
    }
    try {
      await startRecording('agent')
      await window.api.browser.recordReply({ ok: true })
    } catch (e) {
      await window.api.browser.recordReply({ ok: false, error: e instanceof Error ? e.message : String(e) }).catch(() => undefined)
    }
  }
  const agentStop = async () => {
    if (recording && recordingFor === 'agent') return stopRecording()
    // No recording of the assistant's is running (it already ended, or this one is the user's): no video to send.
    await window.api.browser.recordReply({ ok: true }).catch(() => undefined)
  }

  const clock = $derived(`${Math.floor(recElapsed / 60)}:${String(recElapsed % 60).padStart(2, '0')}`)

  const onkeydown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    if (mode !== 'none') {
      e.preventDefault()
      setMode('none')
    }
  }
</script>

<svelte:window {onkeydown} />

<section class="flex h-full min-w-0 flex-col" aria-label="Browser">
  <!-- The panel toggle at the right of the app bar closes it. -->
  <header class="flex h-12 shrink-0 items-center gap-2 px-2">
    {@render tabs()}
  </header>

  <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
    <!-- The address, then what you can do with the page: capture it, or point at part of it. -->
    <div class="flex shrink-0 items-center gap-2 px-2 py-1" data-browser-bar>
      <form
        class="flex h-10 min-w-0 flex-1 items-center pr-4"
        onsubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <button type="button" class="icon-btn" use:tip={'Back'} disabled={!app.browser.canBack || app.control.active} onclick={() => view?.goBack()}><Icon name="chevronLeft" size={16} /></button>
        <button type="button" class="icon-btn" use:tip={'Forward'} disabled={!app.browser.canForward || app.control.active} onclick={() => view?.goForward()}><Icon name="chevronRight" size={16} /></button>
        <button type="button" class="icon-btn" use:tip={app.browser.loading ? 'Stop loading' : 'Reload'} disabled={app.control.active} onclick={() => (app.browser.loading ? view?.stop() : view?.reload())}>
          <Icon name={app.browser.loading ? 'x' : 'refresh'} size={16} />
        </button>
        {#if app.browser.loading}
          <span class="mx-2 size-2 shrink-0 animate-pulse rounded-full bg-fg-3"></span>
        {:else if app.browser.url.startsWith('https:')}
          <span class="mx-2 grid shrink-0 place-items-center text-ok"><Icon name="lock" size={16} /></span>
        {/if}
        <input
          bind:value={address}
          onfocus={(e) => {
            editingAddress = true
            e.currentTarget.select()
          }}
          onblur={() => (editingAddress = false)}
          disabled={app.control.active}
          placeholder="Search or enter address"
          aria-label="Address"
          spellcheck="false"
          class="ml-2 min-w-0 flex-1 bg-transparent font-mono text-caption text-fg-2 outline-none placeholder:text-fg-4"
        />
        {#if app.control.active}
          <span class="ml-2 inline-flex shrink-0 items-center gap-2 text-caption font-medium text-blue-fg"><i class="size-2 rounded-full bg-blue [animation:rec-pulse_1.2s_infinite]"></i>Tomo is browsing</span>
        {/if}
      </form>
      <div class="flex shrink-0 items-center">
        <button class="icon-btn {mode === 'select' ? '!bg-wash !text-fg' : ''}" aria-pressed={mode === 'select'} use:tip={'Comment on an element'} disabled={isBlank || app.control.active} onclick={() => setMode('select')}>
          <Icon name="pointer" size={16} />
        </button>
        <button class="icon-btn {mode === 'draw' ? '!bg-wash !text-fg' : ''}" aria-pressed={mode === 'draw'} use:tip={'Draw to comment'} disabled={isBlank || app.control.active} onclick={() => setMode('draw')}>
          <Icon name="pen" size={16} />
        </button>
        <button class="icon-btn" use:tip={'Screenshot to message'} disabled={isBlank || busyCapture} onclick={screenshot}><Icon name="camera" size={16} /></button>
        <button
          class="icon-btn {recording ? '!bg-danger !text-white' : ''}"
          use:tip={recording ? 'Stop recording' : 'Record video'}
          disabled={isBlank && !recording}
          onclick={() => (recording ? stopRecording() : startRecording())}
        >
          <Icon name={recording ? 'stop' : 'record'} size={16} />
        </button>
        {#if recording}<span class="pl-2 font-mono text-caption text-fg-2 tabular-nums" in:fade>{clock}</span>{/if}
      </div>
    </div>

    {#if app.control.active}
      <div class="flex px-2 pb-2" transition:fly={{ y: -4, duration: 180 }}>
        <div class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full bg-blue-wash pr-1 pl-4 text-body">
          <span class="min-w-0 flex-1 truncate text-fg">{app.control.label || 'The assistant is using the browser'}</span>
          <button class="btn solid sm" onclick={() => app.takeOverBrowser()}>Take over</button>
        </div>
      </div>
    {:else if mode !== 'none'}
      <div class="flex px-2 pb-2" transition:fly={{ y: -4, duration: 160 }}>
        <div class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full bg-wash pr-1 pl-4 text-body text-fg-2">
          <span class="min-w-0 flex-1 truncate">{mode === 'draw' ? 'Draw around what you want to point at.' : 'Click an element to comment on it.'}</span>
          <button class="btn sm" onclick={() => setMode('none')}>Done</button>
        </div>
      </div>
    {/if}

    <div bind:this={stage} class="relative min-h-0 flex-1 overflow-hidden {isBlank ? '' : 'bg-white'}">
      <webview bind:this={view} src={initialSrc} partition="persist:browser" class="absolute inset-0 size-full"></webview>

      {#if isBlank && !app.control.active}
        <div class="absolute inset-0 grid place-items-center bg-canvas" transition:fade={{ duration: 150 }}>
          <div class="text-center">
            <div class="t-title">Browser</div>
            <p class="mt-1 max-w-[30ch] text-body text-fg-3">Enter an address above, or turn on Browser in the composer to let the assistant use it.</p>
          </div>
        </div>
      {/if}

      {#if app.control.active}
        <!-- The agent has the page: block stray input and show where it acts. -->
        <div class="absolute inset-0 cursor-not-allowed" aria-hidden="true"></div>
        <div class="agent-mist pointer-events-none absolute inset-0" transition:fade={{ duration: 300 }}></div>
      {/if}

      {#if app.cursor.visible && app.control.active}
        <!-- Keep the click at its actual coordinates while the pointer glides. -->
        {#key app.cursor.click}
          {#if app.cursor.click}
            <span class="agent-ripple pointer-events-none" style:left={app.cursor.click.x + 3 + 'px'} style:top={app.cursor.click.y + 3 + 'px'}></span>
          {/if}
        {/key}
        <div class="agent-cursor pointer-events-none absolute top-0 left-0" style="transform: translate({app.cursor.x}px, {app.cursor.y}px)" transition:fade={{ duration: 150 }}>
          <svg width="20" height="20" viewBox="0 0 20 20" class="drop-shadow"><path d="M3 2l13 7-5.6 1.4L8 16z" fill="var(--fg)" stroke="var(--bg)" stroke-width="1.4" stroke-linejoin="round" /></svg>
        </div>
      {/if}

      {#if mode === 'draw'}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="absolute inset-0 cursor-crosshair" onpointerdown={drawDown} onpointermove={drawMove} onpointerup={drawUp}>
          <svg class="size-full">
            {#each strokes as s, i (i)}
              <path d={path(s)} fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
            {/each}
            {#if pending?.kind === 'draw'}
              <rect x={pending.rect.x} y={pending.rect.y} width={pending.rect.width} height={pending.rect.height} rx="6" fill="none" stroke="var(--fg-2)" stroke-dasharray="4 4" />
            {/if}
          </svg>
        </div>
      {:else if mode === 'select'}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div class="absolute inset-0 cursor-default" onpointermove={selectMove} onpointerleave={() => !pending && (hovered = null)} onclick={selectClick}>
          {#if (pending?.kind === 'select' ? pending.element : hovered)?.rect}
            {@const r = (pending?.kind === 'select' ? pending.element : hovered)!.rect}
            <div class="pointer-events-none absolute rounded-sm bg-accent-wash shadow-[0_0_0_1.5px_var(--accent)] transition-[transform,width,height] duration-75" style="transform: translate({r.x}px, {r.y}px); width: {r.width}px; height: {r.height}px"></div>
            {#if !pending && hovered}
              <div class="pointer-events-none absolute rounded-sm bg-fg px-1 font-mono text-caption text-bg" style="transform: translate({r.x}px, {Math.max(0, r.y - 22)}px)">{hovered.tag}</div>
            {/if}
          {/if}
        </div>
      {/if}

      {#if pending && popoverAt}
        <div
          class="tcard absolute z-10 p-4"
          style="left: {popoverAt.left}px; top: {popoverAt.top}px; width: {popoverAt.width}px"
          transition:pop={{ duration: 150 }}
        >
          {#if pending.kind === 'select'}
            <div class="mb-2 truncate font-mono text-caption text-muted" use:tip={pending.element.selector}>{pending.element.selector}</div>
          {/if}
          <!-- svelte-ignore a11y_autofocus -->
          <textarea
            autofocus
            bind:value={note}
            rows="2"
            placeholder="Add a comment (optional)"
            class="w-full resize-none rounded-sm bg-bg px-2 py-2 text-body outline-none placeholder:text-muted focus:shadow-[0_0_0_1px_var(--muted)]"
            onkeydown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void attachAnnotation()
              }
            }}
          ></textarea>
          <div class="mt-2 flex items-center justify-end gap-2">
            <button class="btn quiet" onclick={() => ((pending = null), (strokes = []), (note = ''))}>Discard</button>
            <button class="btn solid" disabled={busyCapture} onclick={attachAnnotation}>
              {busyCapture ? 'Adding…' : 'Add to message'}
            </button>
          </div>
        </div>
      {/if}
    </div>
  </div>
</section>
