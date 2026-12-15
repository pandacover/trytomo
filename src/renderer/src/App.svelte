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
  import GroupEditor from './components/GroupEditor.svelte'
  import Icon from './components/Icon.svelte'
  import PanelHome from './components/PanelHome.svelte'
  import PanelTabs from './components/PanelTabs.svelte'
  import SettingsPage from './components/SettingsPage.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import { modKey } from './lib/keys'
  import { fade, fly } from './lib/motion'
  import { app, tabKey } from './lib/store.svelte'

  // A saved key can change even while hasOpenAIKey stays true. Keep the last successful
  // catalog across unrelated settings edits and transient connection failures.
  const account = $derived.by(() => {
    const view = app.settings
    return view && JSON.stringify([view.accountRevision, view.settings.auth, view.hasOpenAIKey, view.chatgpt])
  })
  $effect(() => {
    if (account) untrack(() => void app.refreshModels(true))
  })

  let ready = $state(false)
  let resizing = $state(false)
  // A phone or split-screen tablet may have room for chat or the panel, but not both.
  // Keep the user's preferred width through rotation and sidebar changes.
  let viewportWidth = $state(window.innerWidth)
  let preferredWidth = $state(Math.round(window.innerWidth * 0.44))
  const available = $derived(viewportWidth - (app.sidebarOpen && !app.narrow ? app.sidebarWidth : 0))
  const overlay = $derived(app.narrow || (window.api.remote.here && available < 388 + 360))
  const clampPanel = (px: number) => Math.round(Math.min(available - 388, Math.max(360, px)))
  const panelWidth = $derived(overlay ? available : clampPanel(preferredWidth))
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
  /** Interpolate from the current width so reversing mid-slide does not jump. */
  const SLIDE_MS = 200
  const slideFrames = (width: number, from: number, to: number): Keyframe[] =>
    Array.from({ length: 25 }, (_, i) => {
      const t = from + (to - from) * quartOut(i / 24)
      return { width: `${t * width}px`, opacity: t }
    })
  const shownOpen = (el: HTMLElement, width: number) => Math.min(1, Math.max(0, el.getBoundingClientRect().width / width))

  /** Keep parked webviews painting for background jobs. Hiding them or moving them offscreen can stall screenshots. */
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
      const from = slide && el ? shownOpen(el, width) : open ? 0 : 1
      slide?.cancel()
      slide = null
      if (open) {
        parked = false
        leaving = false
        if (!el) return
        if (!overlay && !reduce.matches) {
          const s = (slide = el.animate(slideFrames(width, from, 1), { duration: SLIDE_MS * (1 - from) }))
          s.onfinish = () => {
            if (slide === s) slide = null
          }
        }
        return
      }
      if (!el || overlay || reduce.matches) {
        parked = true
        leaving = false
        return
      }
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

  // Skip cursor events when the browser is invisible and not recording.
  $effect(() => {
    if (!app.browserAlive) return
    const shown = !parked && app.browserOpen && app.activeTab?.kind === 'browser'
    void window.api.browser.shown(shown).catch(() => undefined)
  })

  onMount(async () => {
    await app.init()
    ready = true
  })

  // Each status response schedules the next check. A native stop ends polling.
  $effect(() => {
    if (app.demonstration?.phase !== 'recording' || app.demonstrationBusy) return
    const timer = setTimeout(() => void app.demonstrate('status'), 750)
    return () => clearTimeout(timer)
  })

  const onkeydown = (e: KeyboardEvent) => {
    if (!modKey(e) || app.groupEditor || app.skillDraft) return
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

  const startResize = (e: PointerEvent) => {
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    resizing = true
    const move = (ev: PointerEvent) => {
      if (!overlay) preferredWidth = clampPanel(window.innerWidth - ev.clientX)
    }
    const up = () => {
      resizing = false
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
  }

</script>

<svelte:window {onkeydown} bind:innerWidth={viewportWidth} />

{#snippet panelTabs()}
  <PanelTabs />
{/snippet}

<!-- The empty strip acts as the native title bar. Interactive children must opt out of dragging. -->
<div class="app-drag fixed inset-x-0 top-0 h-[var(--bar-h)]" aria-hidden="true"></div>

{#if ready}
  <div class="workspace relative flex h-full {resizing ? 'cursor-col-resize select-none' : ''}" inert={app.settingsOpen || app.findOpen || !!app.groupEditor || !!app.skillDraft} in:fade={{ duration: 200 }}>
    <Sidebar />
    {#if app.narrow && app.sidebarOpen}
      <button class="fixed inset-0 z-30 bg-scrim" aria-label="Close the sidebar" transition:fade={{ duration: 200 }} onclick={() => (app.sidebarOpen = false)}></button>
    {/if}
    <main class="relative flex min-w-0 flex-1">
      <div class="flex min-w-0 flex-1" inert={app.page !== 'chat'}>
        <ChatView />
        <div
          bind:this={panelEl}
          class="flex shrink-0 justify-end overflow-hidden {parked ? 'pointer-events-none absolute inset-y-0 right-0 opacity-0' : overlay ? 'absolute inset-y-0 right-0 z-20' : 'relative'}"
          style:width={overlay ? '100%' : `${panelWidth}px`}
          inert={!app.panelOpen}
          aria-hidden={!app.panelOpen || undefined}
          data-overlay={overlay && !parked ? '' : undefined}
          data-panel={parked ? 'parked' : 'open'}
        >
          {#if app.panelOpen || leaving || app.browserAlive}
            <div class="relative flex h-full shrink-0" style:width={overlay ? '100%' : `${panelWidth}px`}>
              <!-- Extend the resize target past the visible hairline. -->
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize panel"
                class="group absolute bottom-0 left-0 z-10 w-2 touch-none cursor-col-resize"
                hidden={overlay}
                style="top: var(--bar-h)"
                onpointerdown={startResize}
              >
                <span class="absolute inset-y-0 left-0 w-px transition-colors group-hover:bg-line-2 {resizing ? '!bg-line-2' : ''}"></span>
              </div>
              <section
                class="right-pane relative flex min-w-0 flex-1 flex-col overflow-hidden pt-[var(--bar-h)] {resizing ? 'pointer-events-none' : ''}"
              >
                <!-- Keep tabs mounted so switching preserves page and artifact state. -->
                {#each app.shownTabs as t (tabKey(t))}
                  {#if t.kind === 'artifact'}
                    {@const on = app.activeTab !== null && tabKey(app.activeTab) === tabKey(t)}
                    <div class="absolute inset-x-0 top-[var(--bar-h)] bottom-0 {on ? '' : 'invisible'}" inert={!on}><ArtifactPanel tabs={panelTabs} open={t} active={on} /></div>
                  {/if}
                {/each}
                {#if (app.panelOpen || leaving) && app.view && app.group && app.activeTab?.kind === 'group'}
                  {@const session = app.view.session}
                  {@const group = app.group}
                  {#key session.id}
                    {#await import('./components/GroupPanel.svelte')}
                      <p class="p-5 text-body text-fg-3" role="status">Opening group details…</p>
                    {:then panel}
                      <panel.default tabs={panelTabs} {session} {group} {overlay} />
                    {:catch}
                      <div class="space-y-3 p-5">
                        <p role="alert">Couldn’t load group details. Reopen the panel to try again.</p>
                        <button class="btn" onclick={() => app.togglePanel()}>Close panel</button>
                      </div>
                    {/await}
                  {/key}
                {/if}
                <!-- The browser can belong to another chat. -->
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

  <BarActions />

  {#if app.page === 'settings' && app.settings}
    <SettingsPage />
  {/if}
  {#if app.findOpen}
    <FindModal />
  {/if}
  {#if app.groupEditor}
    <GroupEditor session={app.groupEditor === 'new' ? null : app.groupEditor} />
  {/if}
  {#if app.skillDraft}
    {#key app.skillDraft}<SkillReview draft={app.skillDraft} />{/key}
  {/if}
  <ConfirmDialog />
{/if}

{#if app.connection === 'offline'}
  <div class="pointer-events-none fixed inset-x-0 top-[calc(var(--bar-h)+8px)] z-[60] flex justify-center px-4" transition:fade={{ duration: 150 }}>
    <div class="t-strong flex h-8 items-center gap-2 rounded-full bg-solid px-4 text-caption text-on-solid shadow-float" role="status" data-connection="offline">
      <span class="size-2 animate-pulse rounded-full bg-on-solid/70"></span>Reconnecting to Tomo on your computer…
    </div>
  </div>
{/if}

<div class="pointer-events-none fixed inset-x-0 z-[70] flex flex-col items-center gap-2 px-4 bottom-[calc(24px+var(--safe-b))] max-sm:top-[calc(var(--bar-h)+8px)] max-sm:bottom-auto">
  {#each app.toasts as t (t.id)}
    <div
      class="t-strong flex min-h-10 max-w-[min(100%,560px)] items-center gap-2 rounded-full bg-solid py-1 pr-1 pl-4 text-on-solid shadow-float"
      role={t.kind === 'error' ? 'alert' : 'status'}
      in:fly={{ y: 16, duration: 300 }}
      out:fade={{ duration: 140 }}
    >
      {#if t.kind === 'error'}<Icon name="alert" size={16} />{/if}
      <span class="min-w-0 break-words">{t.text}</span>
      <button class="pointer-events-auto grid size-8 shrink-0 place-items-center rounded-full opacity-60 hover:opacity-100" aria-label="Dismiss" onclick={() => app.dismiss(t.id)}>
        <Icon name="x" size={16} />
      </button>
    </div>
  {/each}
</div>
