<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { quartOut } from 'svelte/easing'
  import ArtifactPanel from './components/ArtifactPanel.svelte'
  import BarActions from './components/BarActions.svelte'
  import BrowserPanel from './components/BrowserPanel.svelte'
  import ChatView from './components/ChatView.svelte'
  import ConfirmDialog from './components/ConfirmDialog.svelte'
  import SkillReview from './components/SkillReview.svelte'
  import FindModal from './components/FindModal.svelte'
  import Icon from './components/Icon.svelte'
  import PanelHome from './components/PanelHome.svelte'
  import PanelTabs from './components/PanelTabs.svelte'
  import SettingsPage from './components/SettingsPage.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import { modKey } from './lib/keys'
  import { fade, fly } from './lib/motion'
  import { app, tabKey } from './lib/store.svelte'

  let ready = $state(false)
  let resizing = $state(false)
  // Pixel width, kept by the panel's contents while it slides in and out.
  let panelWidth = $state(Math.round(window.innerWidth * 0.44))
  // The chat keeps at least 388px beside the sidebar, whatever width the sidebar was dragged to.
  // On a phone the panel covers the chat, edge to edge.
  const clampPanel = (px: number) =>
    app.narrow ? window.innerWidth : Math.round(Math.min(window.innerWidth - 388 - (app.sidebarOpen ? app.sidebarWidth : 0), Math.max(360, px)))
  $effect(() => {
    void app.narrow
    void app.sidebarOpen
    void app.sidebarWidth
    panelWidth = clampPanel(untrack(() => panelWidth))
  })
  // A phone turned on its side, or a window made narrow: the layout follows.
  $effect(() => {
    const q = matchMedia('(max-width: 640px)')
    const follow = () => (app.narrow = q.matches)
    q.addEventListener('change', follow)
    return () => q.removeEventListener('change', follow)
  })
  // On a phone the sidebar lies over the chat: going to a thread, Search or Settings closes it.
  $effect(() => {
    void [app.view?.session.id, app.findOpen, app.settingsOpen]
    if (app.narrow) untrack(() => (app.sidebarOpen = false))
  })

  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  /**
   * The panel opens and closes the way the sidebar does: its width grows from or shrinks to
   * nothing, so the chat narrows and widens with it, and it fades as it goes (350 ms, ease-out).
   * Its contents keep their width and stay on the right edge, so only the panel's left edge moves.
   * From `from` to `to` (0 shut, 1 open), so a toggle mid-way turns back from where it is.
   */
  const SLIDE_MS = 350
  const slideFrames = (width: number, from: number, to: number): Keyframe[] =>
    Array.from({ length: 25 }, (_, i) => {
      const t = from + (to - from) * quartOut(i / 24)
      return { width: `${t * width}px`, opacity: t }
    })
  /** How open the panel shows now, 0 to 1: part way while a slide runs. */
  const shownOpen = (el: HTMLElement, width: number) => Math.min(1, Math.max(0, el.getBoundingClientRect().width / width))

  /**
   * The panel's element is always there. Closed, it is parked: out of the layout, transparent and
   * click-through, holding the browser while a chat that isn't open has it (a job's thread drives
   * it while you talk to Tomo), so its page keeps running and can be read and captured. (A hidden
   * or off-screen webview stops painting, and its screenshots never come back.)
   */
  let panelEl: HTMLDivElement | undefined = $state()
  let parked = $state(untrack(() => !app.panelOpen))
  /** Sliding out: what it shows stays until it is gone. */
  let leaving = $state(false)
  let slide: Animation | null = null
  let wasOpen = untrack(() => app.panelOpen)
  // Before the DOM updates, so what it shows is still there when the slide out starts.
  $effect.pre(() => {
    const open = app.panelOpen
    untrack(() => {
      if (open === wasOpen) return
      wasOpen = open
      const el = panelEl
      const width = panelWidth
      // Turned back mid-slide: go on from where it shows now.
      const from = slide && el ? shownOpen(el, width) : open ? 0 : 1
      slide?.cancel()
      slide = null
      if (open) {
        parked = false
        leaving = false
        if (!el) return
        if (!reduce.matches) {
          const s = (slide = el.animate(slideFrames(width, from, 1), { duration: SLIDE_MS * (1 - from) }))
          s.onfinish = () => {
            if (slide === s) slide = null
          }
        }
        return
      }
      if (!el || reduce.matches) {
        parked = true
        leaving = false
        return
      }
      // It stays beside the chat while it shrinks, so the chat widens with it, and parks once gone.
      leaving = true
      const s = (slide = el.animate(slideFrames(width, from, 0), { duration: SLIDE_MS * from, fill: 'forwards' }))
      s.onfinish = () => {
        if (slide !== s) return
        slide = null
        parked = true
        leaving = false
        s.cancel()
      }
    })
  })

  // The browser is told whether its panel can be seen: parked, or behind another tab, the
  // assistant's cursor has nobody to glide for, and its clicks don't wait for it.
  $effect(() => {
    if (!app.browserAlive) return
    const shown = !parked && app.browserOpen && app.activeTab?.kind === 'browser'
    void window.api.browser.shown(shown).catch(() => undefined)
  })

  onMount(async () => {
    await app.init()
    ready = true
  })

  // Cmd on a Mac, Ctrl elsewhere.
  const onkeydown = (e: KeyboardEvent) => {
    if (!modKey(e)) return
    const key = e.key.toLowerCase()
    // Settings and search sit over the chat as modals; shortcuts would act unseen behind them.
    if (key === 'k' && !app.settingsOpen) {
      e.preventDefault()
      app.findOpen = !app.findOpen
      return
    }
    if ((app.settingsOpen && key !== ',') || app.findOpen) return
    if (key === 'n') {
      e.preventDefault()
      void app.newSession()
    } else if (key === ',') {
      e.preventDefault()
      app.settingsOpen = true
    } else if (key === 'b') {
      e.preventDefault()
      app.sidebarOpen = !app.sidebarOpen
    }
  }

  // Drag the gap left of the panel to resize it.
  const startResize = (e: PointerEvent) => {
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    resizing = true
    const move = (ev: PointerEvent) => {
      panelWidth = clampPanel(window.innerWidth - ev.clientX)
    }
    const up = () => {
      resizing = false
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }

</script>

<svelte:window {onkeydown} onresize={() => (panelWidth = clampPanel(panelWidth))} />

<!-- The panel's tabs, at the start of whichever header shows. -->
{#snippet panelTabs()}
  <PanelTabs />
{/snippet}

<!-- The app bar: the window's top strip moves the window where nothing clickable sits (app.css).
     The chat and the panel run up under it; its controls sit on their canvas. -->
<div class="app-drag fixed inset-x-0 top-0 h-[var(--bar-h)]" aria-hidden="true"></div>

{#if ready}
  <!-- Behind a modal nothing takes focus or clicks. -->
  <div class="flex h-full {resizing ? 'cursor-col-resize select-none' : ''}" inert={app.settingsOpen || app.findOpen} in:fade={{ duration: 200 }}>
    <Sidebar />
    {#if app.narrow && app.sidebarOpen}
      <button class="fixed inset-0 z-30 bg-scrim" aria-label="Close the sidebar" transition:fade={{ duration: 200 }} onclick={() => (app.sidebarOpen = false)}></button>
    {/if}
    <!-- The chat (and the panel beside it) fill the window to its top, right and bottom edges. -->
    <main class="relative flex min-w-0 flex-1">
      <div class="flex min-w-0 flex-1" inert={app.page !== 'chat'}>
        <ChatView />
        <div
          bind:this={panelEl}
          class="flex shrink-0 justify-end overflow-hidden {parked ? 'pointer-events-none absolute inset-y-0 right-0 opacity-0' : app.narrow ? 'absolute inset-y-0 right-0 z-20' : 'relative'}"
          style="width: {panelWidth}px"
          inert={!app.panelOpen}
          aria-hidden={!app.panelOpen || undefined}
          data-panel={parked ? 'parked' : 'open'}
        >
          {#if app.panelOpen || leaving || app.browserAlive}
            <div class="relative flex h-full shrink-0" style="width: {panelWidth}px">
              <!-- The panel's hairline is its resize handle: it darkens under the pointer. Below the bar,
                   whose strip moves the window. -->
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize panel"
                class="group absolute bottom-0 left-0 z-10 w-2 cursor-col-resize max-sm:hidden"
                style="top: var(--bar-h)"
                onpointerdown={startResize}
              >
                <span class="absolute inset-y-0 left-0 w-px transition-colors group-hover:bg-line-2 {resizing ? '!bg-line-2' : ''}"></span>
              </div>
              <!-- Runs up under the bar (its controls sit on it); what it shows starts below. -->
              <section
                class="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-card pt-[var(--bar-h)] shadow-[inset_1px_0_0_var(--line)] {resizing ? 'pointer-events-none' : ''}"
              >
                <!-- Every tab stays mounted, so switching tabs never reloads the page or an artifact. The
                     browser is outside the list: a list moves its items, and a moved webview reloads. -->
                {#each app.shownTabs as t (tabKey(t))}
                  {#if t.kind === 'artifact'}
                    {@const on = app.activeTab !== null && tabKey(app.activeTab) === tabKey(t)}
                    <div class="absolute inset-x-0 top-[var(--bar-h)] bottom-0 {on ? '' : 'invisible'}" inert={!on}><ArtifactPanel tabs={panelTabs} open={t} active={on} /></div>
                  {/if}
                {/each}
                <!-- Mounted wherever the browser is open, in this chat's panel or another's, so its page
                     keeps running. Off show it is transparent and click-through rather than hidden: a
                     hidden webview stops painting, and the agent's screenshots of it never come back. -->
                {#if app.browserAlive}
                  {@const on = app.browserOpen && app.activeTab?.kind === 'browser'}
                  <div class="absolute inset-x-0 top-[var(--bar-h)] bottom-0 {on ? '' : 'pointer-events-none opacity-0'}" inert={!on} data-browser={on ? 'shown' : 'away'}>
                    <BrowserPanel tabs={panelTabs} />
                  </div>
                {/if}
                {#if app.shownTabs.length === 0}<PanelHome tabs={panelTabs} />{/if}
              </section>
            </div>
          {/if}
        </div>
      </div>
    </main>
  </div>

  <!-- The app bar's right end: the conversation's and the window's actions, and the panel toggle.
       After the bar's drag strip in the page, so its buttons take clicks (app.css). -->
  <BarActions />

  {#if app.page === 'settings' && app.settings}
    <SettingsPage />
  {/if}
  {#if app.findOpen}
    <FindModal />
  {/if}
  {#if app.skillDraft}
    {#key app.skillDraft}<SkillReview draft={app.skillDraft} />{/key}
  {/if}
  <ConfirmDialog />
{/if}

<!-- Over remote access, while the connection to the computer is down: what the user does waits, and goes when it's back. -->
{#if app.connection === 'offline'}
  <div class="pointer-events-none fixed inset-x-0 top-[calc(var(--bar-h)+8px)] z-[60] flex justify-center px-4" transition:fade={{ duration: 150 }}>
    <div class="t-strong flex h-8 items-center gap-2 rounded-full bg-solid px-4 text-caption text-on-solid shadow-float" role="status" data-connection="offline">
      <span class="size-2 animate-pulse rounded-full bg-on-solid/70"></span>Reconnecting to Tomo on your computer…
    </div>
  </div>
{/if}

<!-- At the foot; on a phone at the top, under the bar, clear of the composer and the keyboard. -->
<div class="pointer-events-none fixed inset-x-0 z-[70] flex flex-col items-center gap-2 px-4 bottom-[calc(24px+var(--safe-b))] max-sm:top-[calc(var(--bar-h)+8px)] max-sm:bottom-auto">
  {#each app.toasts as t (t.id)}
    <div
      class="t-strong pointer-events-auto flex min-h-10 max-w-[560px] items-center gap-2 rounded-full bg-solid py-1 pr-1 pl-4 text-on-solid shadow-float"
      role={t.kind === 'error' ? 'alert' : 'status'}
      in:fly={{ y: 16, duration: 300 }}
      out:fade={{ duration: 140 }}
    >
      {#if t.kind === 'error'}<Icon name="alert" size={16} />{/if}
      <span class="min-w-0 break-words">{t.text}</span>
      <button class="grid size-8 shrink-0 place-items-center rounded-full opacity-60 hover:opacity-100" aria-label="Dismiss" onclick={() => app.dismiss(t.id)}>
        <Icon name="x" size={16} />
      </button>
    </div>
  {/each}
</div>
