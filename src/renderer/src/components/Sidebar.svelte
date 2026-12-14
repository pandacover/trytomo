<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { botWaitGlyph } from '@/lib/chats.svelte'
  import { fade } from '@/lib/motion'
  import { shortcut } from '@/lib/keys'
  import { SIDEBAR_WIDTH, app } from '@/lib/store.svelte'
  import BotAvatar, { PRESENCE_LABELS } from './BotAvatar.svelte'
  import GroupAvatar from './GroupAvatar.svelte'
  import Icon from './Icon.svelte'
  import StatusGlyph from './StatusGlyph.svelte'
  import UpdateButton from './UpdateButton.svelte'
  import UsageMeter from './UsageMeter.svelte'

  /** Leave room for four desktop actions. Remote layouts use their measured width. */
  const barRoom = $derived(window.api.remote.here ? app.barActionsWidth + 16 : 160)
  let vw = $state(window.innerWidth)
  const width = $derived(app.narrow ? Math.min(320, Math.round(vw * 0.85)) : app.sidebarWidth)
  const compact = $derived(app.narrow && !app.isPrimary && !!app.view)
  const archived = $derived(app.groups.filter((s) => s.group?.archived))
  let showArchived = $state(false)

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

<!-- One spot for the sidebar toggle and New chat, open or closed, so a second click lands on the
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
    <button class="icon-btn" disabled={!!app.group && (app.streaming || app.group.archived)} data-new-topic use:tip={{ text: 'New chat', kbd: shortcut('N') }} onclick={() => app.newSession()}>
      <Icon name="compose" size={16} />
    </button>
  {/if}
  {#if !app.sidebarOpen}
    <!-- Whose conversation is open, while the sidebar that shows it is shut. Part of the bar: it
         moves the window like the rest of it. -->
    {#if app.currentBot}
      {@const bot = app.currentBot}
      <span class="app-drag ml-2 flex min-w-0 items-center gap-2 select-none {compact ? 'shrink-0' : 'pr-2'}" style="height: var(--bar-ctl)" data-bar-bot use:tip={compact ? bot.name : null} in:fade={{ duration: 160 }}>
        <BotAvatar {bot} size={24} presence={app.presence[bot.id] ?? 'idle'} />
        {#if !compact}<span class="truncate text-body font-medium text-fg" data-bar-bot-name>{bot.name}</span>{/if}
      </span>
    {/if}
  {/if}
</div>

<aside
  class="side relative flex h-full shrink-0 flex-col overflow-hidden {app.narrow ? 'frosted-pane' : ''} {resizing ? 'cursor-col-resize select-none' : 'transition-[width,opacity] duration-200 ease-out'}"
  style="width: {app.sidebarOpen ? width : 0}px; opacity: {app.sidebarOpen ? 1 : 0}; --presence-ring: var(--side)"
  inert={!app.sidebarOpen}
>
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize sidebar"
    class="absolute right-0 bottom-0 z-10 w-2 touch-none cursor-col-resize"
    hidden={app.narrow}
    style="top: var(--card-top)"
    use:tip={'Drag to resize · double-click to reset'}
    onpointerdown={startResize}
    ondblclick={() => setWidth(SIDEBAR_WIDTH)}
  ></div>

  <div class="side-inner flex h-full flex-col px-2" style="width: {width}px; padding-top: var(--card-top); padding-bottom: calc(8px + var(--safe-b))">
    <button class="nav-item search" onclick={() => (app.findOpen = true)}>
      <Icon name="search" size={16} />
      <span class="min-w-0 flex-1 truncate">{app.groups.length ? 'Search' : 'Search bots'}</span>
      <kbd class="studio-kbd">{shortcut('K')}</kbd>
    </button>
    <div class="-mx-1 mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 py-1" data-roster>
      <div class="group-tools flex min-h-8 shrink-0 flex-wrap items-center gap-1 px-2">
        <span class="t-label mr-auto">Groups</span>
        {#if archived.length}
          <button class="btn quiet sm" aria-expanded={showArchived} data-group-archived onclick={() => (showArchived = !showArchived)}>
            Archived · {archived.length} <Icon name="chevronDown" size={12} class={showArchived ? 'rotate-180' : ''} />
          </button>
        {/if}
        <button class="icon-btn" data-new-group use:tip={'New group'} aria-label="New group" onclick={() => (app.groupEditor = 'new')}>
          <Icon name="plus" size={18} />
        </button>
      </div>
      {#if showArchived}
        {#each archived as session (session.id)}
          <div class="flex min-h-8 shrink-0 items-center gap-2 px-2 text-fg-3">
            <span class="flex-1 truncate">{session.title}</span>
            <button class="btn sm" data-group-restore={session.title} onclick={() => app.archiveGroup(session.id, false)}>Restore</button>
          </div>
        {/each}
      {/if}
      {#each app.groups as session (session.id)}
        {#if session.group && !session.group.archived}
          {@const active = app.shownId === session.id}
          {@const running = session.group.run?.status === 'running'}
          <button class="nav-item" class:on={active} aria-current={active ? 'page' : undefined}
            data-roster-group={session.title} onclick={() => app.openGroup(session.id)}>
            <GroupAvatar ids={session.group.memberIds} />
            <span class="min-w-0 flex-1 truncate {active ? 'font-bold' : 'font-medium'}">{session.title}</span>
            {#if app.hasDraft(session.id)}<span class="text-blue" use:tip={'Unsent draft'}><Icon name="pen" size={16} /></span>{/if}
            {#if running}
              <StatusGlyph glyph="working" label="Discussing" />
            {:else if !active && (session.state.activityAt ?? 0) > (session.state.readAt ?? 0)}
              <span class="size-2 shrink-0 rounded-full bg-blue" use:tip={'Unread replies'}></span>
            {/if}
          </button>
        {/if}
      {/each}
      <div class="t-label px-2 pt-2">Bots</div>
      {#each app.bots as bot (bot.id)}
        {@const presence = app.presence[bot.id] ?? 'idle'}
        {@const primary = bot.isPrimary}
        {@const id = primary ? app.primaryId : app.directChat(bot.id)?.id}
        {@const active = app.selectedBotId === bot.id}
        <button
          class="nav-item"
          class:on={active}
          aria-current={active ? 'page' : undefined}
          data-primary-entry={primary ? '' : undefined}
          data-roster-bot={bot.name}
          data-presence={presence}
          onclick={() => app.openBot(bot)}
        >
          <BotAvatar {bot} size={28} state={presence === 'thinking' || presence === 'working' ? 'thinking' : ''} />
          <span class="min-w-0 flex-1 truncate {active ? 'font-bold' : 'font-medium'}">{bot.name}</span>
          {#if id && app.hasDraft(id)}<span class="text-blue" use:tip={'Unsent draft'}><Icon name="pen" size={16} /></span>{/if}
          {#if presence === 'waiting'}
            {@const wait = botWaitGlyph(bot.id)}
            <StatusGlyph glyph={wait.glyph} label={wait.label} />
          {:else if presence !== 'idle'}
            <StatusGlyph glyph={presence} label={PRESENCE_LABELS[presence]} />
          {/if}
        </button>
      {/each}
    </div>

    <div class="flex shrink-0 flex-col pt-2">
      <UpdateButton />
      <UsageMeter />
    </div>
  </div>
</aside>


<style>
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
  :global([data-touch]) .side-inner {
    padding-left: calc(8px + var(--safe-l));
  }
  :global([data-touch]) .group-tools {
    padding-inline: 4px;
    gap: 0;
  }
  :global([data-touch]) .group-tools [data-group-archived] {
    padding-inline: 4px;
    gap: 2px;
  }
  :global([data-touch]) [data-roster] .btn {
    min-height: 40px;
    padding-inline: 8px;
  }
  :global([data-remote][data-touch]) .nav-item {
    height: 44px;
  }
  .search kbd {
    background: transparent;
    padding-right: 0;
  }
  .nav-item {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: var(--h-md);
    padding: 0 8px;
    border-radius: var(--r-sm);
    color: var(--fg-2);
    font-size: var(--t-body);
    line-height: var(--lh-body);
    text-align: left;
    white-space: nowrap;
    transition: color 120ms, transform 120ms;
  }
  .nav-item:hover,
  .nav-item.on {
    color: var(--fg);
  }
  @media (hover: hover) {
    [data-roster-group]:hover,
    [data-roster-bot]:hover {
      transform: translateX(2px);
    }
  }
</style>
