<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { tick, untrack } from 'svelte'
  import { isOpenAIModel } from '@shared/models'
  import { fade, fly } from '@/lib/motion'
  import { shortcut } from '@/lib/keys'
  import { app, standIn } from '@/lib/store.svelte'
  import { clock, voice } from '@/lib/voice.svelte'
  import type { PathNode } from '@shared/types'
  import Composer from './Composer.svelte'
  import AskCard from './AskCard.svelte'
  import ComputerWaitCard from './ComputerWaitCard.svelte'
  import JobCard, { CARD_ROOM, MIN_CHAT, insideCard, jobCard } from './JobCard.svelte'
  import Mascot from './Mascot.svelte'
  import Icon from './Icon.svelte'
  import MessageItem from './MessageItem.svelte'
  import SelectionReply from './SelectionReply.svelte'

  let canvas: HTMLElement | undefined = $state()
  let scroller: HTMLDivElement | undefined = $state()
  let dock: HTMLDivElement | undefined = $state()
  let dockH = $state(0)
  let heroSlot: HTMLDivElement | undefined = $state()
  let stageSlot: HTMLDivElement | undefined = $state()
  let mascotHost: HTMLDivElement | undefined = $state()
  let composer: ReturnType<typeof Composer> | undefined = $state()
  let pinned = $state(true)

  const view = $derived(app.view)
  const empty = $derived((!view || view.path.length === 0) && app.pending.length === 0)
  const pendingNodes = $derived.by<PathNode[]>(() => {
    const out = app.pending
    if (out.length === 0) return []
    const node = (message: PathNode['message']): PathNode => ({ message, siblingIds: [], siblingIndex: 0 })
    return [
      ...out.map((p) => node(standIn({ id: `pending-user-${p.id}`, role: 'user', content: p.text, attachments: p.attachments }))),
      // A reply already running answers these next; until then one starts under them.
      ...(app.streaming ? [] : [node(standIn({ id: 'pending-reply', role: 'assistant', status: 'streaming', authorBotId: app.currentBot?.id ?? null }))])
    ]
  })
  const stage = $derived(empty && voice.home !== 'off')
  // Match the runtime's thread → bot → app fallback, including chats with legacy ids.
  const model = $derived([app.chat.model, app.currentBot?.model].find(isOpenAIModel) ?? app.settings?.settings.defaultModel ?? '')
  /** Group by thread because the primary view combines several. Bot posts do not answer queued messages. */
  const queued = $derived.by(() => {
    const out = new Set<string>()
    const answered = new Set<string>()
    const path = view?.path ?? []
    for (let i = path.length - 1; i >= 0; i--) {
      const m = path[i]!.message
      if (m.role === 'assistant' && !m.post) answered.add(m.sessionId)
      else if (m.role === 'user' && !answered.has(m.sessionId)) out.add(m.id)
    }
    return out
  })
  /** The job a turn of the primary's conversation is in, or (a bot's report there) is about. */
  const jobOf = (node: PathNode) => app.jobByThread.get(node.message.sessionId) ?? (node.jobId ? (app.jobs.find((j) => j.id === node.jobId) ?? null) : null)
  const worker = $derived(view?.session.kind === 'worker')
  const showAuthor = $derived(!app.isPrimary && !!view && (worker || view.path.some((n) => n.message.post)))
  /** Show approvals across chats. The primary can also answer Show-me steps in other threads. */
  const elsewhere = $derived.by(() => {
    const w = app.computerWait
    if (!w || app.find(w.messageId)) return null
    if (w.kind === 'approval' || (w.kind === 'teach' && app.isPrimary)) return w
    return null
  })
  /** Show the oldest pending card from other threads above the composer. */
  const askElsewhere = $derived(app.asks.find((a) => !app.find(a.messageId)) ?? null)
  const askFrom = $derived.by(() => {
    const s = askElsewhere ? app.sessions.find((x) => x.id === askElsewhere.sessionId) : undefined
    return s ? { id: s.id, label: `“${s.title}”` } : null
  })
  /** A secret card shows here (in the open thread, or above the composer): the composer says to type it there, not here. */
  const secretHere = $derived(askElsewhere?.kind === 'secret' || app.asks.some((a) => a.kind === 'secret' && app.find(a.messageId)))
  const elsewhereFrom = $derived.by(() => {
    const s = elsewhere ? app.sessions.find((x) => x.id === elsewhere.sessionId) : undefined
    if (!s) return null
    const bot = app.bots.find((b) => b.id === s.botId)
    return { id: s.id, label: s.kind === 'worker' && bot ? `${bot.name}'s thread on “${s.title}”` : `“${s.title}”` }
  })

  /** Offscreen messages acquire their actual height during the glide, so its target can move. */
  let chasing = false
  let seenTop = 0
  let seenHeight = 0
  /** Layout shifts and clamping also fire scroll events. Only upward movement should release the pin. */
  const onscroll = () => {
    const el = scroller
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    const up = el.scrollTop < seenTop && el.scrollHeight >= seenHeight
    nearTop = el.scrollTop < NEAR_TOP
    seenTop = el.scrollTop
    seenHeight = el.scrollHeight
    if (chasing && !near) return
    chasing = false
    if (near) pinned = true
    else if (up) pinned = false
  }

  const toBottom = (behavior: ScrollBehavior = 'auto') => scroller?.scrollTo({ top: scroller.scrollHeight, behavior })
  const scrollToEnd = () => {
    pinned = true
    chasing = true
    toBottom('smooth')
  }

  /* Mount the tail first. Prepend older messages in idle chunks up to MOUNT_CAP, then wait for upward scrolling. */
  const FIRST = 24
  const CHUNK = 40
  const MIN_CHUNK = 6
  const MOUNT_CAP = 150
  const NEAR_TOP = 1600
  let nearTop = $state(false)
  let mounted = $state<{ id: string; from: number } | null>(null)
  const from = $derived.by(() => {
    if (!view) return 0
    const opening = Math.max(0, view.path.length - FIRST)
    // Never past the last few: a branch switched while it mounts can make the chat shorter.
    return mounted?.id === view.session.id ? Math.min(mounted.from, opening) : opening
  })
  $effect(() => {
    const id = view?.session.id
    const start = from
    if (!id) return
    if (untrack(() => mounted?.id) !== id) mounted = { id, from: start }
    if (start === 0) return
    // (The scroller is asked too: a thread too short to scroll never says where it is.)
    if (view!.path.length - start >= MOUNT_CAP && !nearTop && (scroller?.scrollTop ?? 0) >= NEAR_TOP) return
    const idle = requestIdleCallback(
      async (deadline) => {
        const el = scroller
        // CHUNK caps the cost of unusually heavy messages even when the idle budget is large.
        const count = deadline.didTimeout ? MIN_CHUNK : Math.max(MIN_CHUNK, Math.min(CHUNK, Math.floor(deadline.timeRemaining())))
        // At the top Chromium skips scroll anchoring. Compensate only for the movement it missed.
        const first = !pinned ? (thread?.firstElementChild as HTMLElement | null | undefined) : null
        const was = first?.getBoundingClientRect().top
        mounted = { id, from: Math.max(0, start - count) }
        if (!el || !first || was === undefined) return
        await tick()
        if (first.isConnected) el.scrollTop += first.getBoundingClientRect().top - was
      },
      { timeout: 400 }
    )
    return () => cancelIdleCallback(idle)
  })
  const shown = $derived(view ? (from > 0 ? view.path.slice(from) : view.path) : [])

  // Observe size before paint so late images and newly laid out messages also keep the bottom pinned.
  let thread: HTMLDivElement | undefined = $state()
  $effect(() => {
    const el = thread
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (pinned) toBottom()
    })
    observer.observe(el)
    return () => observer.disconnect()
  })

  // The column narrows when the artifact panel opens; stay on the newest line while it does.
  $effect(() => {
    const el = scroller
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (pinned) toBottom()
    })
    observer.observe(el)
    // Explicitly cancel the smooth scroll. Chromium can continue it through wheel input.
    const takeOver = () => {
      if (!chasing) return
      chasing = false
      el.scrollTo({ top: el.scrollTop })
      pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    }
    // The glide ended short of an end that moved meanwhile: finish the chase there.
    const ended = () => {
      if (chasing && el.scrollHeight - el.scrollTop - el.clientHeight >= 80) toBottom()
    }
    el.addEventListener('wheel', takeOver, { passive: true })
    el.addEventListener('pointerdown', takeOver)
    el.addEventListener('keydown', takeOver)
    el.addEventListener('scrollend', ended)
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', takeOver)
      el.removeEventListener('pointerdown', takeOver)
      el.removeEventListener('keydown', takeOver)
      el.removeEventListener('scrollend', ended)
    }
  })

  // Avoid forcing layout on refreshes that keep the same chat and tail.
  const sessionId = $derived(view?.session.id)
  const lastId = $derived(view?.path.at(-1)?.message.id)
  let opened: string | null | undefined = null
  $effect(() => {
    const id = sessionId
    const box = composer
    void lastId
    pinned = true
    seenTop = seenHeight = 0
    // An equal-height fork does not trigger the resize observer.
    void tick().then(() => toBottom())
    untrack(() => {
      if (id !== opened) {
        opened = id
        nearTop = false
        voice.leaveHome()
        box?.focus()
        return
      }
      // Never steal focus from a secret field. Subsequent keystrokes could be saved as a draft.
      const last = view?.path.at(-1)?.message
      const active = document.activeElement
      if ((last?.role === 'user' && !last.post) || !active || active === document.body || box?.holdsFocus()) box?.focus()
    })
  })

  let lastTop: number | null = null
  $effect.pre(() => {
    void empty
    void stage
    lastTop = dock?.getBoundingClientRect().top ?? null
  })
  $effect(() => {
    void empty
    void stage
    const el = dock
    if (!el || lastTop === null) return
    const dy = lastTop - el.getBoundingClientRect().top
    if (Math.abs(dy) < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
      duration: 650,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
    })
  })

  let mascotAt = $state<{ x: number; y: number; s: number } | null>(null)
  let mascotGlides = $state(false)
  const place = () => {
    const slot = stage ? stageSlot : heroSlot
    if (!canvas || !slot) return
    const c = canvas.getBoundingClientRect()
    const r = slot.getBoundingClientRect()
    const s = stage ? 168 : 88
    mascotAt = { x: r.left - c.left + r.width / 2 - s / 2, y: r.top - c.top + r.height / 2 - s / 2, s }
  }
  $effect(() => {
    void stage
    void empty
    void heroSlot
    void stageSlot
    void tick().then(place)
  })
  $effect(() => {
    if (!canvas) return
    const observer = new ResizeObserver(() => {
      mascotGlides = false
      place()
      requestAnimationFrame(() => (mascotGlides = true))
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  })

  $effect(() => {
    void voice.spikes
    const host = untrack(() => mascotHost)
    if (!host || !untrack(() => stage) || untrack(() => voice.spikes) === 0) return
    const ring = document.createElement('span')
    ring.className = 'ripple'
    ring.style.setProperty('--rs', '168px')
    ring.style.setProperty('--rg', '1.55')
    host.append(ring)
    ring.addEventListener('animationend', () => ring.remove())
  })

  /** Wide layouts reserve space for the job card inside the scroller. Narrow layouts use a dismissible popover. */
  let chatW = $state(0)
  const cardShown = $derived(jobCard.open && !!view && !app.isPrimary)
  const docked = $derived(chatW - CARD_ROOM >= MIN_CHAT)
  const room = $derived(cardShown && docked ? CARD_ROOM : 0)
  $effect(() => {
    if (!cardShown || docked) return
    const away = (e: Event) => {
      if (!insideCard(e.target)) jobCard.open = false
    }
    const esc = (e: KeyboardEvent) => {
      // Esc with a dialog open (the card's instructions) closes the dialog only.
      if (e.key === 'Escape' && !jobCard.editing && !document.querySelector('[role="dialog"][aria-modal="true"]')) jobCard.open = false
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('focusin', away)
    window.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('focusin', away)
      window.removeEventListener('keydown', esc)
    }
  })

  const gutter = $derived(app.narrow ? 12 : 32)

  const mascotState = $derived(voice.phase === 'recording' || voice.phase === 'starting' ? 'listening' : voice.phase === 'transcribing' ? 'thinking' : '')
  const homeVoice = $derived(empty)
</script>

<section
  bind:this={canvas}
  bind:clientWidth={chatW}
  class="canvas relative flex min-w-0 flex-1 flex-col overflow-hidden shadow-[inset_1px_0_0_var(--line)]"
  style="background: var(--canvas-glow), var(--canvas)"
  class:voice={stage}
  data-chat
>

  {#if empty}
    <div class="min-h-0 flex-1"></div>
    <div class="hero flex w-full flex-col items-center px-8 text-center {stage ? 'pointer-events-none absolute inset-x-0 top-[30%]' : ''}" in:fade={{ duration: 260 }}>
      <div bind:this={heroSlot} class="size-[88px]"></div>
      <div class="fadeable">
        <h1 class="t-display mt-4 mb-4 text-balance">What are we working on?</h1>
        <p class="t-body mb-8 text-fg-3">
          Type, talk, or let Tomo use your browser{app.computerSupported ? ' and computer' : ''}.
          {#if app.settings && app.settings.settings.auth === 'apiKey' && !app.settings.hasOpenAIKey}
            <button class="ml-1 text-fg-2 underline decoration-fg-4 underline-offset-4 hover:decoration-fg" onclick={() => (app.settingsOpen = true)}>
              Add your OpenAI API key to begin.
            </button>
          {/if}
        </p>
      </div>
    </div>
  {:else if view}
    <div class="relative min-h-0 flex-1 transition-opacity duration-150 {app.opening !== null && app.opening !== view.session.id ? 'opacity-50' : ''}" data-opening={app.opening !== null && app.opening !== view.session.id ? '' : undefined}>
      <div bind:this={scroller} {onscroll} class="thread h-full overflow-y-auto thread-fade" style="padding-right: {room}px">
        <div bind:this={thread} class="mx-auto flex max-w-[720px] flex-col gap-8 px-8 pt-16 max-sm:px-4" style="padding-bottom: {Math.ceil((dockH + 32) / 8) * 8}px">
          {#each shown as node, i (node.message.id)}
            <MessageItem
              {node}
              last={from + i === view.path.length - 1 && pendingNodes.length === 0}
              far={from + i < view.path.length - 4}
              primary={app.isPrimary}
              job={app.isPrimary ? jobOf(node) : null}
              {showAuthor}
              queued={queued.has(node.message.id)}
            />
          {/each}
          {#each pendingNodes as node (node.message.id)}
            <MessageItem {node} primary />
          {/each}
        </div>
      </div>

      {#if !pinned}
        <!-- Centred by a wrapper so the fly transition's transform doesn't fight the centring. -->
        <!-- Under the composer's layer, so the composer's popovers (the model list) cover it. -->
        <div class="pointer-events-none absolute inset-x-0 z-[2] flex justify-center" style="bottom: {dockH + 16}px; padding-right: {room}px" transition:fly={{ y: 6, duration: 160 }}>
          <button class="btn glass-float pointer-events-auto !shadow-[inset_0_1px_0_var(--glass-edge),0_0_0_1px_var(--glass-ring),var(--shadow-float)]" onclick={scrollToEnd}>
            <Icon name="arrowDown" size={16} /> Scroll to end
          </button>
        </div>
      {/if}
    </div>
    <div class="topfade pointer-events-none absolute inset-x-0 top-0 z-[2]" aria-hidden="true"></div>
  {/if}

  <div
    bind:this={dock}
    bind:clientHeight={dockH}
    class="dock z-[3] w-full shrink-0 {empty ? 'relative' : 'absolute inset-x-0 bottom-0'}"
    style="padding-left: {gutter}px; padding-right: {room + gutter}px; padding-bottom: {empty && !stage ? '0px' : `calc(${app.narrow ? 12 : 24}px + var(--safe-b))`}"
  >
   <div class="mx-auto w-full {empty ? 'max-w-[720px]' : 'max-w-[656px]'}">
    {#if askElsewhere && !elsewhere}
      <div class="mb-2" data-ask-elsewhere>
        {#if askFrom}
          <button class="t-caption mb-2 inline-flex h-6 max-w-full items-center gap-1 px-2 text-fg-3 transition-colors hover:text-fg" onclick={() => app.open(askFrom.id)}>
            <span class="truncate">From {askFrom.label}</span><Icon name="chevronRight" size={16} class="shrink-0" />
          </button>
        {/if}
        {#key askElsewhere.id}<AskCard ask={askElsewhere} focus={askElsewhere.kind === 'secret'} />{/key}
      </div>
    {/if}
    {#if elsewhere}
      <div class="mb-2" data-approval-elsewhere>
        {#if elsewhereFrom}
          <button class="t-caption mb-2 inline-flex h-6 max-w-full items-center gap-1 px-2 text-fg-3 transition-colors hover:text-fg" onclick={() => app.open(elsewhereFrom.id)}>
            <span class="truncate">From {elsewhereFrom.label}</span><Icon name="chevronRight" size={16} class="shrink-0" />
          </button>
        {/if}
        <ComputerWaitCard wait={elsewhere} />
      </div>
    {/if}
    <Composer
      bind:this={composer}
      tall={empty && !stage}
      inChat={!homeVoice}
      placeholder={secretHere ? 'Type the secret in the private card above, not here' : empty ? 'Ask anything' : 'Reply'}
      {model}
      onmodel={(id) => app.updateSession({ model: id })}
    />
   </div>
  </div>

  {#if cardShown}
    <div class="absolute right-2 z-30" style="top: calc(var(--bar-h) + 4px)">
      <JobCard floating={!docked} />
    </div>
  {/if}

  {#if empty}
    <div class="min-h-0 transition-[flex-grow] duration-500 {stage ? 'flex-[0]' : 'flex-1'}"></div>

    <div
      class="vstage pointer-events-none absolute inset-x-0 top-14 bottom-[152px] flex flex-col items-center justify-center transition-opacity duration-[400ms] ease-out {stage ? 'opacity-100' : 'opacity-0'}"
      aria-hidden={!stage}
    >
      <div bind:this={stageSlot} class="size-[176px]"></div>
      <div class="t-display mt-8 h-10" aria-live="polite">
        {#if voice.home === 'ready' && voice.phase === 'idle'}Ready when you are{:else if voice.phase === 'transcribing'}<span class="thinking">Transcribing</span>{:else}<span class="thinking">Listening</span>{/if}
      </div>
      <div class="t-body mt-2 flex h-5 items-center gap-2 text-fg-3">
        {#if voice.home === 'ready' && voice.phase === 'idle'}
          <span>Enter to send · {shortcut('M')} to keep talking · Esc to start over</span>
        {:else if voice.phase !== 'transcribing'}
          <span class="t-mono text-fg-2">{clock(voice.elapsed)}</span>
          <span>{voice.held ? 'Release to transcribe' : `${shortcut('M')} or the mic to finish · Esc to cancel`}</span>
        {/if}
      </div>
    </div>

    {#if mascotAt}
      <!-- Not a control: voice starts and stops from the composer's mic and Ctrl+M (Cmd+M). -->
      <div
        bind:this={mascotHost}
        class="pointer-events-none absolute z-[2] {mascotGlides ? 'mascot-glide' : ''}"
        style="left: {mascotAt.x}px; top: {mascotAt.y}px; width: {mascotAt.s}px; height: {mascotAt.s}px"
        in:fade={{ duration: 260 }}
        onintroend={() => (mascotGlides = true)}
      >
        <Mascot size="100%" state={stage ? mascotState : ''} level={stage && voice.recording ? voice.level : undefined} />
      </div>
    {/if}
  {/if}
</section>

<SelectionReply {scroller} onreply={(block) => composer?.append(block)} />

<style>
  .fadeable {
    transition:
      opacity 0.35s var(--ease-studio),
      transform 0.5s var(--ease-studio);
  }
  .canvas.voice .fadeable {
    opacity: 0;
    transform: translateY(-8px);
  }
  .thread-fade {
    mask-image: linear-gradient(to bottom, #000 calc(100% - 46px), transparent calc(100% - 16px));
  }
  .topfade {
    height: calc(var(--bar-h) + 16px);
    background: linear-gradient(var(--canvas) 50%, transparent);
  }
  .thread,
  .dock {
    transition: padding-right 300ms var(--ease-studio);
  }
  .mascot-glide {
    transition:
      left 650ms var(--ease-studio),
      top 650ms var(--ease-studio),
      width 650ms var(--ease-studio),
      height 650ms var(--ease-studio);
  }
</style>
