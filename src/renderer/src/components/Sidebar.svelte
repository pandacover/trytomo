<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { untrack } from 'svelte'
  import type { Bot, Session } from '@shared/types'
  import { openBotSettings } from '@/lib/settingsNav'
  import { botWaitGlyph, entries, glyphOf, openEntry, sections, type Entry, type Need } from '@/lib/chats.svelte'
  import type { Section } from '@/lib/sections'
  import { fade } from '@/lib/motion'
  import { shortcut } from '@/lib/keys'
  import { focusSelect } from '@/lib/focus'
  import { longpress } from '@/lib/longpress'
  import { SIDEBAR_WIDTH, app } from '@/lib/store.svelte'
  import { confirmAction } from '@/lib/confirm.svelte'
  import { jobMenu } from '@/lib/jobMenu.svelte'
  import BarTitle from './BarTitle.svelte'
  import BotAvatar, { PRESENCE_LABELS } from './BotAvatar.svelte'
  import Icon from './Icon.svelte'
  import JobMenu from './JobMenu.svelte'
  import StatusGlyph from './StatusGlyph.svelte'
  import UpdateButton from './UpdateButton.svelte'
  import UsageMeter from './UsageMeter.svelte'

  /**
   * What the bar keeps free at its right end for its actions (BarActions: up to four buttons). Over
   * remote access there are two at most, Job details and Panel, and their measured width is kept
   * free, so a phone's title gets the rest.
   */
  const barRoom = $derived(window.api.remote.here ? app.barActionsWidth + 16 : 160)
  /** On a phone the sidebar lies over the chat at a phone's width, whatever width it was dragged to on a wider screen. */
  let vw = $state(window.innerWidth)
  const width = $derived(app.narrow ? Math.min(320, Math.round(vw * 0.85)) : app.sidebarWidth)
  /** On a phone in a job, the bar is the job's title: the bot shows by its avatar, and New topic is in the sidebar. */
  const compact = $derived(app.narrow && !app.isPrimary && !!app.view)

  /**
   * Settled holds open jobs that went quiet beside finished ones: Finish N marks the quiet ones
   * finished in one go (filed in memory; Reopen undoes each), leaving any with a schedule to run.
   */
  const quiet = $derived(app.quietJobs)
  const settleTip = $derived(
    `Mark the ${quiet.length} quiet open ${quiet.length === 1 ? 'job' : 'jobs'} here finished. Jobs with a schedule stay open.`
  )
  const settle = async () => {
    const list = quiet
    const n = list.length
    const shown = list.slice(0, 6).map((j) => `• ${j.title}`).join('\n') + (n > 6 ? `\n…and ${n - 6} more` : '')
    if (
      await confirmAction({
        title: `Finish ${n} quiet ${n === 1 ? 'job' : 'jobs'}?`,
        body: `${shown}\n\nEach is filed in memory, where ${app.primaryBot?.name ?? 'Tomo'} can recall it, and can be reopened.`,
        confirm: `Finish ${n}`
      })
    )
      await app.settleJobs(list.map((j) => j.id))
  }

  /** Pinned jobs; the jobs that need you (no label); then, at the foot, Working and Settled. */
  const all = $derived(entries())
  const parts = $derived(sections(all))

  /** A bot in the roster opens its latest thread of its own; the primary, its conversation. */
  const openBot = (b: Bot) => {
    if (b.isPrimary) return void app.openPrimary()
    const thread = app.latestThreadOf(b.id)
    if (thread) void app.open(thread.id)
    else openBotSettings(b.id)
  }

  // Which sections are open, kept across launches. All but the main one start shut.
  type Folding = Exclude<Section, 'main'>
  const OPEN_KEY = 'tomo:sidebar-sections'
  localStorage.removeItem('chat-v2:collapsed-groups')
  const readOpen = (): Record<Folding, boolean> => {
    try {
      const raw = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') as Partial<Record<Folding, unknown>>
      return { pinned: raw.pinned === true, working: raw.working === true, settled: raw.settled === true }
    } catch {
      return { pinned: false, working: false, settled: false }
    }
  }
  const unfolded = $state(readOpen())
  const toggle = (id: Folding) => {
    unfolded[id] = !unfolded[id]
    localStorage.setItem(OPEN_KEY, JSON.stringify(unfolded))
  }

  type Row = { key: string; entry: Entry; need: Need | null }
  /** What a row shows: a row that shows the same keeps its object, so the list below doesn't redraw it. */
  const sameRow = (a: Row, b: Row) =>
    a.need === b.need &&
    a.entry.draft === b.entry.draft &&
    a.entry.title === b.entry.title &&
    a.entry.job.status === b.entry.job.status &&
    a.entry.job.summary === b.entry.job.summary &&
    a.entry.job.ownerBotId === b.entry.job.ownerBotId &&
    a.entry.job.parentJobId === b.entry.job.parentJobId &&
    a.entry.session.pinnedAt === b.entry.session.pinnedAt &&
    a.entry.session.forkedFromSessionId === b.entry.session.forkedFromSessionId
  /**
   * The lists are worked out again whenever anything they read changes (a keystroke in a draft,
   * the open chat, a refreshed chat list), but each new array makes the keyed lists below measure
   * every row for its glide, which with hundreds of chats forced a layout of the whole window on
   * every key and chat switch. Unchanged rows keep their objects, and an unchanged list its array.
   */
  let last: Record<Section, Row[]> = { pinned: [], main: [], working: [], settled: [] }
  const keep = (id: Section, list: Entry[]): Row[] => {
    const before = new Map(last[id].map((r) => [r.key, r]))
    const out = list.map((entry): Row => {
      const row = { key: `chat:${entry.key}`, entry, need: parts.needs.get(entry.key) ?? null }
      const prev = before.get(row.key)
      return prev && sameRow(prev, row) ? prev : row
    })
    const prev = last[id]
    return (last[id] = out.length === prev.length && out.every((r, i) => r === prev[i]) ? prev : out)
  }
  const pinnedRows = $derived(keep('pinned', parts.pinned))
  const mainRows = $derived(keep('main', parts.main))
  const workingRows = $derived(keep('working', parts.working))
  const settledRows = $derived(keep('settled', parts.settled))
  const allRows = () => [pinnedRows, mainRows, workingRows, settledRows]

  /*
   * Rows glide to their new places when a list changes (FLIP), by hand: Svelte's animate:flip
   * measured every row on every pass over the list, and while a glide was still running each
   * measure forced a layout of the window, row by row. That restarted every row's glide, so
   * typing a new chat's first words took seconds a key. Here positions are read for all rows
   * first and written after, only when the rows really change, and only rows in view move.
   */
  let side: HTMLElement | undefined = $state()
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let tops = new Map<string, number>()
  const lists = () => [...(side?.querySelectorAll<HTMLElement>('[data-list]') ?? [])]
  const rowTops = () => {
    const out = new Map<string, number>()
    for (const list of lists())
      for (const el of list.children) {
        const key = (el as HTMLElement).dataset.row
        if (key) out.set(`${list.dataset.list}/${key}`, (el as HTMLElement).offsetTop)
      }
    return out
  }
  $effect.pre(() => {
    void allRows()
    tops = untrack(rowTops)
  })
  $effect(() => {
    void allRows()
    void [unfolded.pinned, unfolded.working, unfolded.settled]
    if (reduceMotion.matches) return
    const before = tops
    const after = rowTops()
    for (const list of lists()) {
      const top = list.scrollTop - 40
      const bottom = list.scrollTop + list.clientHeight + 40
      for (const child of list.children) {
        const row = child as HTMLElement
        const key = row.dataset.row === undefined ? undefined : `${list.dataset.list}/${row.dataset.row}`
        const from = key === undefined ? undefined : before.get(key)
        const to = key === undefined ? undefined : after.get(key)
        if (from === undefined || to === undefined || from === to) continue
        if (Math.max(from, to) < top || Math.min(from, to) > bottom) continue
        row.animate([{ transform: `translateY(${from - to}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
      }
    }
  })

  /** Renames a row in place (a double-click, or Rename in its menu). */
  const startRename = (s: Session, key: string) => jobMenu.startRename(s.id, 'row', key, s.title)

  // Drag the right edge to resize; the width is kept across launches. Double-click resets it.
  const clampWidth = (px: number) => Math.round(Math.max(208, Math.min(420, window.innerWidth - 640, px)))
  app.sidebarWidth = clampWidth(app.sidebarWidth)
  let resizing = $state(false)
  const setWidth = (px: number) => {
    app.sidebarWidth = clampWidth(px)
    localStorage.setItem('chat-v2:sidebar-width', String(app.sidebarWidth))
  }

  const startResize = (e: PointerEvent) => {
    e.preventDefault()
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    resizing = true
    // Relative to where it was grabbed, so the edge doesn't jump to the pointer.
    const from = app.sidebarWidth - e.clientX
    const move = (ev: PointerEvent) => {
      app.sidebarWidth = clampWidth(from + ev.clientX)
    }
    const up = () => {
      resizing = false
      setWidth(app.sidebarWidth)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
  }
</script>

<svelte:window bind:innerWidth={vw} onresize={() => (app.sidebarWidth = clampWidth(app.sidebarWidth))} />

<!-- A section's label: its count, and a chevron that is always there and turns as it folds. -->
{#snippet head(id: Folding, label: string, count: number)}
  <button class="side-head mono-label" aria-expanded={unfolded[id]} data-row="section:{id}" onclick={() => toggle(id)}>
    {label}<span class="text-fg-4 tabular-nums" data-count>{count}</span>
    <Icon name="chevronDown" size={16} class="transition-transform duration-200 {unfolded[id] ? '' : '-rotate-90'}" />
  </button>
{/snippet}

{#snippet list(id: Section, items: Row[])}
  <!-- The inset keeps room for the open row's ring inside the list's scroll clip. -->
  <div class="relative -mx-1 min-h-0 overflow-y-auto px-1 pb-1 [scrollbar-width:none]" data-list={id}>
    {#each items as row (row.key)}
      <!-- A row that goes leaves at once, so the rows after it glide up in its place. -->
      <div class="row" data-row={row.key} data-need={row.need ?? undefined} in:fade={{ duration: 120 }}>
        {@render item(row, id)}
      </div>
    {/each}
  </div>
{/snippet}

{#snippet item({ entry: e, need }: Row, list: Section)}
  {@const s = e.session}
  {@const key = `${list}/${e.key}`}
  {@const active = app.shownId === e.key || (app.shownId !== '' && app.shownId === app.ownThreadOf(e.job)?.id)}
  {@const owner = app.team ? (app.bots.find((b) => b.id === e.job.ownerBotId) ?? app.primaryBot) : null}
  {@const status = glyphOf(need, e.job.id)}
  {@const where = { jobId: e.job.id, threadId: s.id, from: 'row' as const, key }}
  {@const menuOpen = jobMenu.isOpen(e.job.id, 'row', key)}
  <!-- Right-click opens the job menu, as the ⋯ does; on a touch screen, a long press. -->
  <div
    class="chat-row relative {active ? 'on' : ''}"
    role="presentation"
    data-job-row
    oncontextmenu={(ev) => {
      if (!jobMenu.isRenaming(s.id, 'row', key)) jobMenu.openAt(ev, ev.currentTarget, where)
    }}
    use:longpress={(ev, row) => {
      if (!jobMenu.isRenaming(s.id, 'row', key)) jobMenu.openAt(ev, row, where)
    }}
  >
    {#if jobMenu.isRenaming(s.id, 'row', key) && jobMenu.renaming}
      <div class="nav-item on">
        <input
          use:focusSelect
          bind:value={jobMenu.renaming.draft}
          aria-label="Chat title"
          class="min-w-0 flex-1 bg-transparent text-fg outline-none"
          onkeydown={(ev) => {
            if (ev.key === 'Enter') void jobMenu.commitRename()
            if (ev.key === 'Escape') {
              ev.preventDefault()
              jobMenu.cancelRename()
            }
          }}
          onblur={() => void jobMenu.commitRename()}
        />
      </div>
    {:else}
      <button class="nav-item {active ? 'on' : ''}" use:tip={e.job.summary ?? null} onclick={() => openEntry(e)} ondblclick={() => startRename(s, key)}>
        {#if owner}<span class="lead" use:tip={owner.name} data-row-owner={owner.name}><BotAvatar bot={owner} size={16} /></span>{/if}
        {#if e.draft}<span class="lead !text-blue" use:tip={'Unsent draft'}><Icon name="pen" size={16} /></span>{/if}
        {#if e.job.parentJobId || s.forkedFromSessionId}
          {@const parent = app.jobs.find((x) => x.id === e.job.parentJobId)}
          <span class="lead" use:tip={parent ? `Forked from “${parent.title}”` : 'Forked job'}><Icon name="branch" size={16} /></span>
        {/if}
        <span class="min-w-0 flex-1 truncate text-left">{e.title}</span>
        <!-- A fixed column: the glyph never moves, and the ⋯ appears to its left, never over it. -->
        <span class="status">{#if status}<StatusGlyph glyph={status.glyph} label={status.label} />{/if}</span>
      </button>
      <!-- Over the end of the title, which fades out under it; shown on hover, on the open row and on focus. -->
      <button
        class="icon-btn xs more"
        aria-label="Job actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-tip-no-label
        use:tip={menuOpen ? null : 'Job actions'}
        onclick={(ev) => jobMenu.toggle(ev.currentTarget, where)}
      >
        <Icon name="more" size={16} stroke={2.6} />
      </button>
    {/if}
  </div>
{/snippet}

<!-- One spot for the sidebar toggle and New topic, open or closed, so a second click lands on the
     same button: in the app bar, after a Mac's traffic lights. Nothing marked app-drag may come
     after them over the same spot, or the window takes the click for a drag. -->
<div
  class="app-no-drag bar-controls fixed z-[45] flex min-w-0"
  style="top: var(--bar-ctl-top); left: calc(var(--bar-left) + 8px); max-width: calc(100vw - var(--bar-left) - var(--bar-right) - {barRoom}px); --presence-ring: var(--side)"
>
  <button
    class="icon-btn"
    data-sidebar-toggle
    use:tip={{ text: app.sidebarOpen ? 'Hide sidebar' : 'Show sidebar', kbd: shortcut('B') }}
    onclick={() => (app.sidebarOpen = !app.sidebarOpen)}
  >
    <Icon name="sidebar" size={16} />
  </button>
  {#if !compact || app.sidebarOpen}
    <button class="icon-btn" data-new-topic use:tip={{ text: 'New topic', kbd: shortcut('N') }} onclick={() => app.newSession()}>
      <Icon name="compose" size={16} />
    </button>
  {/if}
  {#if !app.sidebarOpen}
    <!-- Whose conversation is open, while the sidebar that shows it is shut. Part of the bar: it
         moves the window like the rest of it. -->
    {#if app.currentBot}
      {@const bot = app.currentBot}
      <span class="app-drag ml-2 flex min-w-0 items-center gap-2 select-none {compact ? 'shrink-0' : 'pr-2'}" style="height: var(--bar-ctl)" data-bar-bot use:tip={compact ? bot.name : null} in:fade={{ duration: 160 }}>
        <BotAvatar {bot} size={24} presence={app.presence[bot.id] ?? null} />
        {#if !compact}<span class="truncate text-body font-medium text-fg" data-bar-bot-name>{bot.name}</span>{/if}
      </span>
    {/if}
    <!-- And the job, in a job's thread: Tomo › Cat page. -->
    <BarTitle after={!!app.currentBot && !compact} />
  {/if}
</div>
{#if app.sidebarOpen && !app.narrow}
  <!-- The job's title over the left edge of the chat. -->
  <div class="fixed z-[45] flex min-w-0" style="top: var(--bar-ctl-top); left: {app.sidebarWidth + 8}px; right: calc(var(--bar-right) + {barRoom}px)">
    <BarTitle />
  </div>
{/if}

<aside
  bind:this={side}
  class="side relative flex h-full shrink-0 flex-col overflow-hidden bg-side {resizing ? 'cursor-col-resize select-none' : 'transition-[width,opacity] duration-[350ms] ease-out'}"
  style="width: {app.sidebarOpen ? width : 0}px; opacity: {app.sidebarOpen ? 1 : 0}; --presence-ring: var(--side)"
  inert={!app.sidebarOpen}
>
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize sidebar"
    class="absolute right-0 bottom-0 z-10 w-2 cursor-col-resize max-sm:hidden"
    style="top: var(--card-top)"
    use:tip={'Drag to resize · double-click to reset'}
    onpointerdown={startResize}
    ondblclick={() => setWidth(SIDEBAR_WIDTH)}
  ></div>

  <!-- Below the app bar, level with the cards' tops. Rows are 32 and touch; groups are 24 apart.
       The app's name isn't repeated here: Tomo, the row below, is already its name. -->
  <div class="side-inner flex h-full flex-col px-2" style="width: {width}px; padding-top: var(--card-top); padding-bottom: calc(8px + var(--safe-b))">
    <!-- The primary bot's conversation: everything said without picking a job goes here. New
         topic is in the bar, beside the sidebar toggle. -->
    <button class="nav-item {app.showingPrimary ? 'on' : ''}" data-primary-entry onclick={() => app.openPrimary()}>
      <BotAvatar bot={app.primaryBot} size={24} />
      <span class="min-w-0 flex-1 truncate font-medium text-fg">{app.primaryBot?.name ?? 'Tomo'}</span>
      {#if app.isPrimary ? app.hasDraft(app.view?.session.id ?? '') : false}<span class="lead !text-blue" use:tip={'Unsent draft'}><Icon name="pen" size={16} /></span>{/if}
    </button>
    <button class="nav-item" onclick={() => (app.findOpen = true)}>
      <span class="lead"><Icon name="search" size={16} /></span>
      <span class="min-w-0 flex-1 truncate">Search</span>
      <kbd class="studio-kbd">{shortcut('K')}</kbd>
    </button>

    {#if app.team}
      <!-- The roster, once there are several bots: what each is doing. -->
      <div class="mt-6 flex shrink-0 flex-col" data-roster in:fade={{ duration: 160 }}>
        <div class="side-label mono-label">Bots</div>
        {#each app.bots as b (b.id)}
          {@const presence = app.presence[b.id] ?? 'idle'}
          {@const open = app.view?.session.kind === 'worker' && app.view.session.botId === b.id}
          <button
            class="nav-item {open ? 'on' : ''}"
            data-roster-bot={b.name}
            use:tip={b.isPrimary ? `${b.name}'s conversation` : app.latestThreadOf(b.id) ? `${b.name}'s latest thread` : `${b.name} hasn't had a job yet`}
            onclick={() => openBot(b)}
          >
            <BotAvatar bot={b} size={24} {presence} />
            <span class="min-w-0 flex-1 truncate">{b.name}</span>
            {#if presence === 'waiting'}
              {@const wait = botWaitGlyph(b.id)}
              <span class="status"><StatusGlyph glyph={wait.glyph} label={wait.label} /></span>
            {:else if presence !== 'idle'}
              <span class="shrink-0 text-caption {presence === 'stuck' ? 'text-danger' : 'text-fg-3'}" data-presence-label>{PRESENCE_LABELS[presence]}</span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}

    {#if pinnedRows.length}
      <div class="section mt-6 max-h-[40%]" data-section="pinned">
        {@render head('pinned', 'Pinned', pinnedRows.length)}
        {#if unfolded.pinned}{@render list('pinned', pinnedRows)}{/if}
      </div>
    {/if}

    <!-- The jobs that need you: no label, and all the room the others leave. -->
    <div class="relative -mx-1 mt-6 flex min-h-0 flex-1 flex-col px-1" data-section="main">
      {#if all.length === 0}
        <p class="px-2 text-body text-fg-3" in:fade>Your jobs will show up here. Tell {app.primaryBot?.name ?? 'Tomo'} what you're working on.</p>
      {:else if mainRows.length === 0}
        <p class="flex h-8 items-center px-2 text-body text-fg-4" data-nothing-needs-you in:fade={{ duration: 120 }}>Nothing needs you</p>
      {:else}
        {@render list('main', mainRows)}
      {/if}
    </div>

    <!-- At the foot, above the account; open, each grows upward and scrolls in itself. -->
    {#if workingRows.length}
      <div class="section mt-4 {unfolded.working ? 'max-h-[45%]' : ''}" data-section="working" in:fade={{ duration: 120 }}>
        {@render head('working', 'Working', workingRows.length)}
        {#if unfolded.working}{@render list('working', workingRows)}{/if}
      </div>
    {/if}
    {#if settledRows.length}
      <div class="section mt-2 {unfolded.settled ? 'max-h-[45%]' : ''}" data-section="settled">
        <div class="flex items-center justify-between">
          {@render head('settled', 'Settled', settledRows.length)}
          {#if quiet.length}
            <button class="btn quiet sm" use:tip={settleTip} data-settle onclick={settle}>Finish {quiet.length}</button>
          {/if}
        </div>
        {#if unfolded.settled}{@render list('settled', settledRows)}{/if}
      </div>
    {/if}

    <div class="flex shrink-0 flex-col pt-2">
      <UpdateButton />
      <UsageMeter />
    </div>
  </div>
</aside>

<JobMenu />

<style>
  /* On a phone (over remote access) the sidebar lies over the chat rather than beside it. */
  @media (max-width: 640px) {
    .side {
      position: fixed;
      inset-block: 0;
      left: 0;
      z-index: 40;
      max-width: 85vw;
      box-shadow: var(--shadow);
    }
  }
  /*
   * On a short screen (a phone on its side) the sections can't share the height: the jobs' list
   * would be squeezed to nothing. The whole sidebar scrolls instead, each section at its full length.
   */
  @media (max-height: 520px) {
    :global([data-remote]) .side-inner {
      overflow-y: auto;
      scrollbar-width: none;
    }
    :global([data-remote]) .side-inner > :global(*) {
      flex-shrink: 0;
    }
    :global([data-remote]) .side-inner :global([data-section]) {
      max-height: none;
      flex: none;
      min-height: auto;
    }
  }
  /* On a phone or tablet rows are 44 tall, for a finger; section labels 32. */
  :global([data-remote][data-touch]) .nav-item {
    height: 44px;
  }
  :global([data-remote][data-touch]) .side-head {
    height: var(--h-sm);
  }
  :global([data-remote][data-touch]) .row {
    contain-intrinsic-block-size: auto 44px;
  }
  :global([data-remote][data-touch]) .more {
    top: 6px;
  }
  /*
   * A row out of view skips style, layout and paint. With hundreds of chats, anything that touched
   * the whole list (the sidebar's inert switch as it opens and closes, a theme change) restyled
   * thousands of elements in one frame. Rows are a fixed height, so the list's length is right
   * before they are first shown; the margin leaves room for the open row's ring and shadow.
   */
  .row {
    content-visibility: auto;
    contain-intrinsic-block-size: auto 32px;
    overflow-clip-margin: 6px;
  }
  /* A section folds to its label; open, it takes what its max-height allows and its list scrolls. */
  .section {
    display: flex;
    flex: none;
    flex-direction: column;
    min-height: 0;
  }
  /* Labels are 24 tall, in the rows' 8 inset. */
  .side-label {
    display: flex;
    align-items: center;
    height: var(--h-xs);
    padding: 0 8px;
  }
  .side-head {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    align-self: flex-start;
    gap: 8px;
    height: var(--h-xs);
    padding: 0 8px;
    border-radius: var(--r-sm);
    white-space: nowrap;
    transition: color 120ms;
  }
  .side-head:hover {
    color: var(--fg);
  }
  /* Rows: 32 tall, touching; the pitch is the height. */
  .nav-item {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: var(--h-sm);
    padding: 0 8px;
    border-radius: var(--r-sm);
    color: var(--fg-2);
    font-size: var(--t-body);
    line-height: var(--lh-body);
    text-align: left;
    white-space: nowrap;
    transition: background-color 120ms;
  }
  .nav-item:hover,
  .chat-row:hover > .nav-item {
    background: var(--side-hover);
  }
  /* The active row is glass (app.css .glass). */
  .nav-item.on,
  .chat-row:hover > .nav-item.on {
    background: var(--glass-bg);
    -webkit-backdrop-filter: blur(16px) saturate(180%);
    backdrop-filter: blur(16px) saturate(180%);
    color: var(--fg);
    box-shadow:
      inset 0 1px 0 var(--glass-edge),
      0 0 0 1px var(--glass-ring),
      var(--shadow-sm);
  }
  /* A 16 column before the title: an owner, a draft's pen, a fork, the search icon. */
  .lead {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 16px;
    color: var(--fg-3);
  }
  /* The status column at a row's end: 16 wide whether or not there is a glyph. */
  .status {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 16px;
    height: 16px;
  }
  /*
   * A job row's ⋯: over the end of the title, left of the status column (the row's 8 inset, the
   * 16 column and the 8 gap), so the glyph never moves or hides while you point at it. In the
   * row's own colour, with the title fading out under it.
   */
  .chat-row {
    --row-bg: var(--side);
  }
  .chat-row:hover {
    --row-bg: var(--side-hover);
  }
  .chat-row.on {
    --row-bg: var(--glass-on-side);
  }
  .more {
    display: none;
    position: absolute;
    top: 4px;
    right: 32px;
    background: var(--row-bg);
  }
  .more::before {
    content: '';
    position: absolute;
    top: 0;
    right: 100%;
    bottom: 0;
    width: 16px;
    background: linear-gradient(90deg, transparent, var(--row-bg));
    pointer-events: none;
  }
  .chat-row .more:hover,
  .chat-row .more[aria-expanded='true'] {
    background: linear-gradient(var(--wash), var(--wash)), var(--row-bg);
    color: var(--fg);
  }
  /* Hover reveals it only where something hovers: on an iPhone, a tap that reveals something on
     hover goes to the hover, and opening the job took a second tap. On a touch screen it shows on
     the open row, and a long press on any row opens its menu, so the titles keep their room. */
  @media (hover: hover) {
    .chat-row:hover .more {
      display: inline-grid;
    }
  }
  .chat-row.on .more,
  .chat-row:focus-within .more,
  .more[aria-expanded='true'] {
    display: inline-grid;
  }
</style>
