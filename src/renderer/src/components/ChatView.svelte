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
  /** The docked composer floats over the thread (its glass frosts the lines under it): the thread keeps room for it. */
  let dockH = $state(0)
  let heroSlot: HTMLDivElement | undefined = $state()
  let stageSlot: HTMLDivElement | undefined = $state()
  let mascotHost: HTMLDivElement | undefined = $state()
  let composer: ReturnType<typeof Composer> | undefined = $state()
  let pinned = $state(true)

  const view = $derived(app.view)
  // A message shows the moment it is sent, so the chat isn't empty (or behind) while it is on its way.
  const empty = $derived((!view || view.path.length === 0) && app.pending.length === 0)
  /** The messages on their way, and the reply starting under them, until the turn lands. */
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
  /** Voice on a new chat: the composer docks, the rest fades, and the mascot takes the centre. */
  const stage = $derived(empty && voice.home !== 'off')
  // A chat from before Claude keeps its old model id; it now runs on the default.
  const model = $derived(isOpenAIModel(app.chat.model) ? app.chat.model : (app.settings?.settings.defaultModel ?? ''))
  /**
   * Messages sent while a reply ran, still waiting: turns after their thread's last reply (the
   * primary's conversation runs across threads, so each thread is looked at on its own). Bots'
   * posts in a job's shared thread answer nothing.
   */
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
  /** A bot's own thread on a job. */
  const worker = $derived(view?.session.kind === 'worker')
  /** Several bots write here: replies say whose they are. */
  const showAuthor = $derived(!app.isPrimary && !!view && (worker || view.path.some((n) => n.message.post)))
  /**
   * Approvals always come to you: one asked in a thread that isn't open (a bot's own, asking to
   * pass a request on) shows above the composer, saying where it is from. So does a Show-me step
   * waiting in a thread while you talk to Tomo: what you say to Tomo then answers it (Jobs.send).
   */
  const elsewhere = $derived.by(() => {
    const w = app.computerWait
    if (!w || view?.path.some((n) => n.message.id === w.messageId)) return null
    if (w.kind === 'approval' || (w.kind === 'teach' && app.isPrimary)) return w
    return null
  })
  /**
   * A bot's card waiting in a thread that isn't open (a job's thread while you talk to Tomo, or
   * another job's): it shows above the composer too, saying where it is from, so it can be
   * answered without going there. The oldest first, one at a time.
   */
  const askElsewhere = $derived(app.asks.find((a) => !view?.path.some((n) => n.message.id === a.messageId)) ?? null)
  const askFrom = $derived.by(() => {
    const s = askElsewhere ? app.sessions.find((x) => x.id === askElsewhere.sessionId) : undefined
    return s ? { id: s.id, label: `“${s.title}”` } : null
  })
  /** A secret card shows here (in the open thread, or above the composer): the composer says to type it there, not here. */
  const secretHere = $derived(askElsewhere?.kind === 'secret' || app.asks.some((a) => a.kind === 'secret' && view?.path.some((n) => n.message.id === a.messageId)))
  const elsewhereFrom = $derived.by(() => {
    const s = elsewhere ? app.sessions.find((x) => x.id === elsewhere.sessionId) : undefined
    if (!s) return null
    const bot = app.bots.find((b) => b.id === s.botId)
    return { id: s.id, label: s.kind === 'worker' && bot ? `${bot.name}'s thread on “${s.title}”` : `“${s.title}”` }
  })

  /**
   * Scroll to end glides to the end and keeps chasing it until it gets there: messages far up the
   * chat take their real height as they come into view (app.css .msg.far), so the end moves while it
   * glides. A wheel or a press on the thread hands the scroll back.
   */
  let chasing = false
  let seenTop = 0
  let seenHeight = 0
  /**
   * Keep the newest line in view unless the user scrolled up to read. Only a move up lets go of
   * the end: the browser also scrolls when the thread gets shorter (the view is clamped) and to
   * keep what's on screen in place while messages above it are laid out, and neither is the user.
   */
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

  /*
   * A chat opens with its last messages, and the earlier ones are added above them while the
   * window is idle, a chunk at a time. Making every message of a long chat at once held the
   * window for a quarter of a second at 60 turns, longer the longer the chat. Pinned to the end,
   * the view stays there as they arrive; scrolled up, what you read stays in place.
   *
   * Only up to MOUNT_CAP of them by itself: Tomo's own conversation grows for ever, and every
   * message of it would be made each time it opens. The ones before those are added as the user
   * scrolls up to within NEAR_TOP pixels of the first one made.
   */
  const FIRST = 24
  const CHUNK = 40
  const MIN_CHUNK = 6
  const MOUNT_CAP = 150
  const NEAR_TOP = 1600
  let nearTop = $state(false)
  let mounted = $state<{ id: string; from: number } | null>(null)
  /** Index of the first message on screen. */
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
        // As many as fit in the idle time left, at about a millisecond each, so a frame stays short.
        // Replies heavy with code or tables cost more; the cap of CHUNK is what bounds those.
        const count = deadline.didTimeout ? MIN_CHUNK : Math.max(MIN_CHUNK, Math.min(CHUNK, Math.floor(deadline.timeRemaining())))
        // Scrolled up: the message that was first stays where it was on screen. The browser's own
        // scroll anchoring does this, but not at the very top, where what you read would be pushed
        // down by all that was added; whatever it already moved is counted.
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

  // The thread grows (a streamed line, an image loading, a message laid out for the first time as
  // it scrolls into view): follow it while pinned. Watching its size rather than every message's
  // text also scrolls before the frame paints, not a tick after.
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
    // The user scrolls (a wheel, the scrollbar, a key): Scroll to end stops chasing the end, and its
    // glide stops where it is (Chromium would carry a script's smooth scroll on through a wheel).
    const takeOver = () => {
      if (!chasing) return
      chasing = false
      el.scrollTo({ top: el.scrollTop })
      // Stopped short of the end: no longer following it, and Scroll to end is on offer again.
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

  // What opens the chat at its end again: another chat, or a message added at its end (one the
  // user sent included). Not every new copy of the same chat: each made the thread lay out at once.
  const sessionId = $derived(view?.session.id)
  const lastId = $derived(view?.path.at(-1)?.message.id)
  let opened: string | null | undefined = null
  $effect(() => {
    const id = sessionId
    const box = composer
    void lastId
    pinned = true
    seenTop = seenHeight = 0
    // A chat opens at its end, also when its thread is as tall as the last one's (a fork of its
    // last message), which the thread's size observer doesn't see.
    void tick().then(() => toBottom())
    untrack(() => {
      if (id !== opened) {
        // Another chat: the voice stage is over, and what is typed next is for this one.
        opened = id
        nearTop = false
        voice.leaveHome()
        box?.focus()
        return
      }
      // A message added to the open chat (a bot's report, a reply starting) doesn't take the
      // keyboard from where the user is typing: a card's secret field (the rest of the secret
      // would go into the composer, and be kept as a draft), a title being renamed, a message
      // being edited, the browser's address. Nor does it end a voice recording. The composer
      // gets the keyboard when nothing else has it, and after a message of the user's own.
      const last = view?.path.at(-1)?.message
      const active = document.activeElement
      if ((last?.role === 'user' && !last.post) || !active || active === document.body || box?.holdsFocus()) box?.focus()
    })
  })

  // The composer starts centred and glides to the bottom on the first message, and on the voice
  // stage (FLIP).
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

  /**
   * The Home mascot floats over the canvas, over whichever slot holds it: the hero's, or the voice
   * stage's centre. It glides between them, growing as it goes.
   */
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

  // A ring leaves the mascot on each spike in the voice.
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

  /**
   * The job card, in a job's thread (or a bot's own thread on it). With room the chat moves aside
   * for it (the thread's scroller and the composer get padding at the right, so the scrollbar stays
   * at the window's edge and the card covers nothing); without it the card floats over the chat and
   * closes when you click or tab away, or press Esc.
   */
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

  /** The composer's side margins: 32, or 12 on a phone, where every pixel of the line is wanted. */
  const gutter = $derived(app.narrow ? 12 : 32)

  const mascotState = $derived(voice.phase === 'recording' || voice.phase === 'starting' ? 'listening' : voice.phase === 'transcribing' ? 'thinking' : '')
  const homeVoice = $derived(empty)
</script>

<!-- The chat fills the window to its top, right and bottom edges; a hairline divides it from the
     sidebar (and the panel's own hairline from the panel). The bar's controls sit on its canvas. -->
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
    <!-- Home: one screen, no scroll. -->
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
    <!-- Another chat is being opened: this one steps back at once, until the other's messages load. -->
    <div class="relative min-h-0 flex-1 transition-opacity duration-150 {app.opening !== null && app.opening !== view.session.id ? 'opacity-50' : ''}" data-opening={app.opening !== null && app.opening !== view.session.id ? '' : undefined}>
      <!-- The thread runs on under the composer's glass, and fades out in the strip below it. -->
      <div bind:this={scroller} {onscroll} class="thread h-full overflow-y-auto thread-fade" style="padding-right: {room}px">
        <div bind:this={thread} class="mx-auto flex max-w-[720px] flex-col gap-8 px-8 pt-16 max-sm:px-4" style="padding-bottom: {Math.ceil((dockH + 32) / 8) * 8}px">
          {#each shown as node, i (node.message.id)}
            <!-- The last few always render, so a chat opens at its true end. -->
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
    <!-- The thread fades out under the bar's controls. -->
    <div class="topfade pointer-events-none absolute inset-x-0 top-0 z-[2]" aria-hidden="true"></div>
  {/if}

  <!-- Full width, so only its contents move aside for the job card. -->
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
    <!-- The job card: a popover card under its toggle at the top right of the chat. -->
    <div class="absolute right-2 z-30" style="top: calc(var(--bar-h) + 4px)">
      <JobCard floating={!docked} />
    </div>
  {/if}

  {#if empty}
    <div class="min-h-0 transition-[flex-grow] duration-500 {stage ? 'flex-[0]' : 'flex-1'}"></div>

    <!-- The voice stage on a new chat. -->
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
  /* Lines that scroll past the composer fade out in the strip below it. */
  .thread-fade {
    mask-image: linear-gradient(to bottom, #000 calc(100% - 46px), transparent calc(100% - 16px));
  }
  /* The thread fades out under the app bar's controls. */
  .topfade {
    height: calc(var(--bar-h) + 16px);
    background: linear-gradient(var(--canvas) 50%, transparent);
  }
  /* The chat moves aside for the job card, and back. */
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
