<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { isTouch } from '@/lib/device'
  import { isOpenAIModel } from '@shared/models'
  import { fly } from '@/lib/motion'
  import { app, standIn } from '@/lib/store.svelte'
  import { voice } from '@/lib/voice.svelte'
  import type { PathNode } from '@shared/types'
  import GroupHeader from './GroupHeader.svelte'
  import GroupProgress from './GroupProgress.svelte'
  import Composer from './Composer.svelte'
  import AskCard from './AskCard.svelte'
  import ComputerWaitCard from './ComputerWaitCard.svelte'
  import Icon from './Icon.svelte'
  import MessageItem from './MessageItem.svelte'
  import SelectionReply from './SelectionReply.svelte'

  let scroller: HTMLDivElement | undefined = $state()
  let threadWidth = $state(0)
  let dock: HTMLDivElement | undefined = $state()
  let dockH = $state(0)
  let composer: ReturnType<typeof Composer> | undefined = $state()
  let pinned = $state(true)

  const view = $derived(app.view && { session: app.view.session, path: app.timeline })
  const empty = $derived(app.emptyChat)
  const pendingNodes = $derived.by<PathNode[]>(() => {
    const out = app.pending
    if (out.length === 0) return []
    const node = (message: PathNode['message']): PathNode => ({ message, siblingIds: [], siblingIndex: 0 })
    return [
      ...out.map((p) => node(standIn({ id: `pending-user-${p.id}`, role: 'user', content: p.text, attachments: p.attachments }))),
      // A reply already running answers these next; until then one starts under them.
      ...(app.streaming || app.group ? [] : [node(standIn({ id: 'pending-reply', role: 'assistant', status: 'streaming', authorBotId: app.currentBot?.id ?? null }))])
    ]
  })
  // Match the runtime's thread → bot → app fallback, including chats with legacy ids.
  const model = $derived([app.chat.model, app.currentBot?.model].find(isOpenAIModel) ?? app.settings?.settings.defaultModel ?? '')
  /** Group by thread because a bot chat combines several. Bot posts do not answer queued messages. */
  const queued = $derived.by(() => {
    const out = new Set<string>()
    const answered = new Set<string>()
    const path = view?.path ?? []
    for (let i = path.length - 1; i >= 0; i--) {
      const m = path[i]!.message
      if (m.role === 'assistant' && !m.post) answered.add(m.sessionId)
      else if (m.role === 'user' && m.post?.state !== 'steered' && !answered.has(m.sessionId)) out.add(m.id)
    }
    return out
  })
  // Only the most recent attempt per member on the latest question can be retried.
  const groupRetries = $derived.by(() => {
    const failed = new Set<string>()
    if (!app.group?.run || !view || app.streaming || app.groupReadOnly) return failed
    const seen = new Set<string>()
    for (let i = view.path.length - 1; i > app.groupTopic; i--) {
      const m = view.path[i]!.message
      if (m.role === 'user') break
      if (!m.authorBotId || seen.has(m.authorBotId)) continue
      seen.add(m.authorBotId)
      if (app.group.memberIds.includes(m.authorBotId) && ['error', 'interrupted', 'stopped'].includes(m.status)) failed.add(m.id)
    }
    return failed
  })
  /** Show approvals across chats. The primary can also answer Show-me steps in other threads. */
  const elsewhere = $derived.by(() => {
    const w = app.computerWait
    if (!w || app.find(w.messageId)) return null
    if (w.kind === 'approval' || (w.kind === 'teach' && app.isPrimary)) return w
    return null
  })
  /** Show the oldest pending card from other threads above the composer. */
  const askElsewhere = $derived(app.asks.find((a) => !app.find(a.messageId)) ?? null)
  /** A secret card shows here (in the open thread, or above the composer): the composer says to type it there, not here. */
  const secretHere = $derived(askElsewhere?.kind === 'secret' || app.asks.some((a) => a.kind === 'secret' && app.find(a.messageId)))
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
    if (!id || empty) return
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

  // A keyboard resize must keep the field being edited in view, even far above the newest reply.
  const followFocus = () => {
    const field = document.activeElement
    if (!isTouch() || !scroller || !scroller.contains(field) || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return false
    const view = scroller.getBoundingClientRect()
    const top = view.top + parseFloat(getComputedStyle(scroller).scrollPaddingTop)
    const bottom = view.bottom - 8 - (dock && getComputedStyle(dock).visibility !== 'hidden' ? dock.clientHeight : 0)
    const rect = field.getBoundingClientRect()
    const actions = field.closest('.msg')?.querySelector('[data-edit-actions], .tcard-actions')?.getBoundingClientRect()
    const end = actions && actions.bottom - rect.top <= bottom - top ? actions.bottom : rect.bottom
    if (rect.top < top) scroller.scrollTop += rect.top - top
    else if (end > bottom) scroller.scrollTop += Math.min(end - bottom, rect.top - top)
    return true
  }

  // Observe size before paint so late images and newly laid out messages also keep the bottom pinned.
  let thread: HTMLDivElement | undefined = $state()
  $effect(() => {
    const el = thread
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (!followFocus() && pinned) toBottom()
    })
    observer.observe(el)
    return () => observer.disconnect()
  })

  // The column narrows when the artifact panel opens; stay on the newest line while it does.
  $effect(() => {
    const el = scroller
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      // The content box excludes the scrollbar, including when it appears mid-chat.
      threadWidth = entry!.contentRect.width
      if (!followFocus() && pinned) toBottom()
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
    void tick().then(() => { if (!followFocus()) toBottom() })
    untrack(() => {
      if (id !== opened) {
        opened = id
        nearTop = false
        voice.leaveHome()
        if (!isTouch()) box?.focus()
        return
      }
      if (isTouch()) return
      // Never steal focus from a secret field. Subsequent keystrokes could be saved as a draft.
      const last = view?.path.at(-1)?.message
      const active = document.activeElement
      if ((last?.role === 'user' && !last.post) || !active || active === document.body || box?.holdsFocus()) box?.focus()
    })
  })

  let lastTop: number | null = null
  $effect.pre(() => {
    void empty
    lastTop = dock?.getBoundingClientRect().top ?? null
  })
  $effect(() => {
    void empty
    const el = dock
    if (!el || lastTop === null) return
    const dy = lastTop - el.getBoundingClientRect().top
    if (Math.abs(dy) < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const motion = el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
      duration: 220,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
    })
    return () => motion.cancel()
  })
</script>

<section
  class="canvas relative flex min-w-0 flex-1 flex-col overflow-hidden"
  inert={app.changingBot}
  data-chat
>

  {#if view && app.group}
    <GroupHeader session={view.session} group={app.group} />
  {:else if view?.session.jobId && app.currentBot}
    {@const bot = app.currentBot}
    <header class="mt-[var(--bar-h)] flex h-12 shrink-0 items-center gap-3 px-5 max-sm:px-3">
      <button class="btn quiet sm shrink-0" onclick={() => app.openBot(bot)}>
        <Icon name="chevronLeft" size={16} />{bot.name} chat
      </button>
      <span class="truncate text-body font-medium" data-chat-title>{view.session.title}</span>
    </header>
  {/if}
  {#if empty}
    <div class="min-h-0 flex-1"></div>
  {:else if view}
    <div class="relative min-h-0 flex-1 transition-opacity duration-150 {app.opening !== null && app.opening !== view.session.id ? 'opacity-50' : ''}" data-opening={app.opening !== null && app.opening !== view.session.id ? '' : undefined}>
      <div bind:this={scroller} {onscroll} onfocusin={followFocus} class="thread h-full overflow-y-auto thread-fade" class:group-thread={!!app.group}>
        <div bind:this={thread} class="chat-column flex flex-col gap-8 px-4 {app.group ? 'pt-6' : 'pt-16'}" style="padding-bottom: {Math.ceil((dockH + 32) / 8) * 8}px">
          {#each shown as node, i (node.message.id)}
            {#if node.source && (i === 0 || shown[i - 1]?.message.sessionId !== node.message.sessionId)}
              <button class="flex min-w-0 items-center gap-2 self-start text-caption text-fg-3 hover:text-fg -mb-5 max-w-full"
                data-activity-source={node.source.kind} onclick={() => app.open(node.message.sessionId)}>
                <Icon name={node.source.kind === 'group' ? 'members' : 'jobCard'} size={16} />
                <span class="truncate">{node.source.kind === 'group' ? 'Group' : 'Job'} · {node.source.title}</span>
                <Icon name="chevronRight" size={14} />
              </button>
            {:else if !node.source && shown[i - 1]?.source && node.message.post?.kind !== 'topic'}
              <div class="-mb-5 flex items-center gap-2 text-caption text-fg-3">
                <Icon name="chat" size={16} />Direct chat
              </div>
            {/if}
            <MessageItem
              {node}
              previous={shown[i - 1]}
              last={from + i === view.path.length - 1 && pendingNodes.length === 0}
              far={from + i < view.path.length - 4}
              primary={app.isPrimary}
              onGroupReply={app.group && !app.groupReadOnly && from + i > app.groupTopic ? (id) => composer?.replyToGroup(id) : undefined}
              groupRetry={groupRetries.has(node.message.id)}
              showAuthor
              queued={queued.has(node.message.id)}
            />
          {/each}
          {#if app.group?.run && !app.pending.length}
            <GroupProgress run={app.group.run} />
          {/if}
          {#each pendingNodes as node (node.message.id)}
            <MessageItem {node} primary />
          {/each}
        </div>
      </div>

      {#if !pinned}
        <!-- Centred by a wrapper so the fly transition's transform doesn't fight the centring. -->
        <!-- Under the composer's layer, so the composer's popovers (the model list) cover it. -->
        <div class="jump pointer-events-none absolute inset-x-0 z-[2] flex justify-center" style="bottom: {dockH + 16}px" transition:fly={{ y: 6, duration: 160 }}>
          <button class="btn glass-float pointer-events-auto !shadow-[inset_0_1px_0_var(--glass-edge),0_0_0_1px_var(--glass-ring),var(--shadow-float)]" onclick={scrollToEnd}>
            <Icon name="arrowDown" size={16} /> Scroll to end
          </button>
        </div>
      {/if}
    </div>
  {/if}

  <div
    bind:this={dock}
    bind:clientHeight={dockH}
    class="dock z-[3] w-full shrink-0 {empty ? 'relative px-8 max-sm:px-3' : 'absolute bottom-0 left-0'}"
    style:width={!empty && threadWidth ? `${threadWidth}px` : undefined}
    style:padding-bottom={empty ? '0px' : `calc(var(--dock-gap, ${app.narrow ? 12 : 24}px) + var(--safe-b))`}
  >
   <div class={empty ? 'mx-auto max-w-[720px]' : 'chat-column'}>
    {#if askElsewhere && !elsewhere}
      <div class="mb-2" data-ask-elsewhere>
        {#key askElsewhere.id}<AskCard ask={askElsewhere} focus={askElsewhere.kind === 'secret'} />{/key}
      </div>
    {/if}
    {#if elsewhere}
      <div class="mb-2" data-approval-elsewhere>
        <ComputerWaitCard wait={elsewhere} />
      </div>
    {/if}
    <Composer
      bind:this={composer}
      tall={empty}
      placeholder={secretHere ? 'Type the secret in the private card above, not here' : empty ? 'Ask anything' : view?.path.at(-1)?.source ? `Message ${app.currentBot?.name} directly` : 'Reply'}
      {model}
      onmodel={(id) => app.updateSession({ model: id })}
    />
   </div>
  </div>

  {#if empty}<div class="min-h-0 flex-1"></div>{/if}
</section>

<SelectionReply {scroller} onreply={(block) => composer?.append(block)} />

<style>
  /* Reports and the composer frame the 656px reading column with 16px on each side. */
  .chat-column {
    width: min(688px, 100% - 32px);
    margin-inline: auto;
  }
  @media (max-width: 640px) {
    .chat-column {
      width: calc(100% - 24px);
    }
  }
  .group-thread { --fade-start: 0px; }
  :global(:root[data-touch]) .thread {
    scroll-padding-top: calc(var(--fade-start, var(--bar-h)) + 8px);
  }
  :global(:root[data-touch]) :is([data-ask-elsewhere], [data-approval-elsewhere]) {
    max-height: max(80px, calc(var(--vvh, 100dvh) - var(--bar-h) - 172px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  @container mobile-viewport (height < 300px) {
    .dock { --dock-gap: 6px; }
    .jump { display: none; }
    /* Landscape fields run out of room before the keyboard is fully open. */
    .canvas:has(.thread:focus-within) .dock { visibility: hidden; }
  }
  /* Leave the editor and its actions above the software keyboard. Keep the padding
     in the scroll area stable as the field gains and loses focus. */
  :global(:root[data-keyboard]) .canvas:has(.thread:focus-within) :is(.dock, .jump) {
    visibility: hidden;
  }
  :global(:root[data-keyboard]) .canvas:has(.thread:focus-within) .thread {
    mask-image: none;
  }
  .thread-fade {
    mask-image: linear-gradient(to bottom, transparent var(--fade-start, var(--bar-h)), #000 calc(var(--fade-start, var(--bar-h)) + 22px), #000 calc(100% - 46px), transparent calc(100% - 16px));
  }
</style>
