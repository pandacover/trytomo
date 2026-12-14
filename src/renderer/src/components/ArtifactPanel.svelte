<script lang="ts">
  import { copyText } from '@/lib/clipboard'
  import { tip } from '@/lib/tooltip'
  import { escapeHtml, highlighter } from '@/lib/highlight.svelte'
  import { fade } from '@/lib/motion'
  import { app, type OpenArtifact } from '@/lib/store.svelte'
  import { tick, type Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  import { widthWatch } from '@/lib/device'
  import { sheet } from '@/lib/sheet'
  // A phone's keyboard or toolbar changes only the height: that doesn't close it.
  const widened = widthWatch()

  /**
   * One artifact tab of the panel: `open` is the artifact and the version it shows, `active` whether
   * its tab is the one on show. The panel's tabs (App.svelte) start the header.
   */
  let { tabs, open, active }: { tabs: Snippet; open: OpenArtifact; active: boolean } = $props()

  let tab = $state<'preview' | 'code'>('preview')
  let url = $state<string | null>(null)
  let reloadKey = $state(0)
  let loading = $state(true)

  const versions = $derived(app.versionsOf(open.identifier))
  // Off-branch selection (e.g. after switching branches) falls back to the newest version.
  const found = $derived(versions.findIndex((v) => v.messageId === open.messageId))
  const index = $derived(found === -1 ? versions.length - 1 : found)
  const current = $derived(versions[index])

  // Plain strings, so a streamed line that leaves the artifact unchanged doesn't
  // re-publish it or re-highlight its code.
  const html = $derived(current?.block.content)
  const highlighted = $derived(highlighter.hljs?.highlight(html ?? '', { language: 'xml' }).value ?? escapeHtml(html ?? ''))

  $effect(() => {
    if (html === undefined) return
    let cancelled = false
    void window.api.artifacts.publish(html).then((u) => {
      if (cancelled) return
      if (u !== url) loading = true
      url = u
    })
    return () => {
      cancelled = true
    }
  })

  const select = (i: number) => {
    const v = versions[i]
    if (v) app.pickVersion(open.identifier, v.messageId)
  }

  const download = () => {
    if (!current) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([current.block.content], { type: 'text/html' }))
    a.download = `${current.block.identifier}.html`
    a.click()
    // The save dialog reads the blob after the user picks a folder, so it must outlive that.
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  }

  const copy = async () => {
    if (!current) return
    await copyText(current.block.content)
    app.toast('Copied the HTML', 'info')
  }
  const reload = () => {
    loading = true
    reloadKey++
  }

  // The ⋯ menu (the one menu, app.css .menu): Reload, Copy HTML, Download. Fixed, so it is placed
  // from its button, right-aligned under it and kept inside the window.
  let menuOpen = $state(false)
  let more: HTMLButtonElement | undefined = $state()
  let menu: HTMLDivElement | undefined = $state()
  let menuAt = $state({ top: 0, right: 0 })
  const openMenu = async () => {
    if (!more) return
    const r = more.getBoundingClientRect()
    menuAt = { top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) }
    menuOpen = true
    await tick()
    menu?.querySelector<HTMLButtonElement>('button')?.focus()
  }
  const closeMenu = (refocus = false) => {
    menuOpen = false
    if (refocus) more?.focus()
  }
  const run = (act: () => unknown) => {
    closeMenu(true)
    void act()
  }
  const onmenukey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // Used here: the panel's own Escape (closing the tab) and an approval's (deny) leave it be.
      e.preventDefault()
      e.stopPropagation()
      closeMenu(true)
      return
    }
    if (e.key === 'Tab') return closeMenu()
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (menuOpen && !menu?.contains(e.target as Node) && !more?.contains(e.target as Node)) closeMenu()
  }}
  onblur={() => menuOpen && closeMenu()}
  onresize={() => widened() && menuOpen && closeMenu()}
  onkeydown={(e) => {
    // Yield to dialogs and to any handler that already used the key.
    if (e.key !== 'Escape' || e.defaultPrevented || app.page !== 'chat' || !active || !app.panelOpen || document.querySelector('[aria-modal="true"]')) return
    e.preventDefault()
    app.closeTab(`artifact:${open.identifier}`)
  }}
/>

{#if current}
  <section class="@container flex h-full min-w-0 flex-col" aria-label="Artifact">
    <!-- Its tab's close button closes it (Esc does too); the app bar's panel toggle hides the panel. -->
    <header class="flex h-12 shrink-0 items-center gap-2 px-2">
      {@render tabs()}
      {#if versions.length > 1}
        <div class="flex shrink-0 items-center font-mono text-caption text-fg-3 tabular-nums">
          <button class="icon-btn xs" aria-label="Previous version" disabled={index === 0} onclick={() => select(index - 1)}>
            <Icon name="chevronLeft" size={16} />
          </button>
          <span>v{index + 1}/{versions.length}</span>
          <button class="icon-btn xs" aria-label="Next version" disabled={index === versions.length - 1} onclick={() => select(index + 1)}>
            <Icon name="chevronRight" size={16} />
          </button>
        </div>
      {/if}
      <div class="seg" role="tablist" aria-label="View">
        <button role="tab" aria-selected={tab === 'preview'} onclick={() => (tab = 'preview')}>Preview</button>
        <button role="tab" aria-selected={tab === 'code'} onclick={() => (tab = 'code')}>Code</button>
      </div>
      <button
        bind:this={more}
        class="icon-btn"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        use:tip={menuOpen ? null : 'Artifact actions'}
        data-artifact-menu
        onclick={() => (menuOpen ? closeMenu() : openMenu())}
      >
        <Icon name="more" size={16} stroke={2.6} />
      </button>
    </header>
    {#if menuOpen}
      <div bind:this={menu} use:sheet class="menu" style="top: {menuAt.top}px; right: {menuAt.right}px" role="menu" tabindex="-1" aria-label="Artifact actions" data-artifact-actions onkeydown={onmenukey}>
        <button role="menuitem" class="menu-item" data-artifact-reload onclick={() => run(reload)}><Icon name="refresh" size={16} />Reload</button>
        <button role="menuitem" class="menu-item" data-artifact-copy onclick={() => run(copy)}><Icon name="copy" size={16} />Copy HTML</button>
        <button role="menuitem" class="menu-item" data-artifact-download onclick={() => run(download)}><Icon name="download" size={16} />Download .html</button>
      </div>
    {/if}

    <div class="relative min-h-0 flex-1 bg-canvas">
      <div class="relative h-full overflow-hidden">
        {#if tab === 'preview'}
          {#if url}
            {#key `${url}:${reloadKey}`}
              <!-- Opaque-origin sandbox: scripts run, but cannot reach the app, its storage, or the parent window. -->
              <iframe
                title={current.block.title}
                src={url}
                sandbox="allow-scripts allow-forms allow-modals allow-pointer-lock"
                allow="fullscreen; clipboard-write"
                class="size-full bg-white transition-opacity duration-200 {loading ? 'opacity-0' : 'opacity-100'}"
                onload={() => (loading = false)}
              ></iframe>
            {/key}
          {/if}
          {#if loading}
            <div class="absolute inset-0 grid place-items-center" out:fade={{ duration: 150 }}><span class="thinking text-body">Loading</span></div>
          {/if}
        {:else}
          <div class="h-full overflow-auto p-4" in:fade={{ duration: 140 }}>
            <pre class="text-caption/5"><code class="hljs font-mono">{@html highlighted}</code></pre>
          </div>
        {/if}
      </div>
    </div>
  </section>
{/if}

<style>
  /* A version switcher and the view controls can otherwise squeeze every tab out of reach. */
  @container (width < 480px) {
    header { height: auto; flex-wrap: wrap; row-gap: 4px; padding-block: 4px; }
    header :global([data-panel-tabs]) { flex-basis: 100%; }
    .seg { margin-left: auto; }
    .seg button { padding-inline: 8px; }
  }
  :global([data-touch]) .seg button { min-height: 36px; }
  :global([data-touch]) .icon-btn.xs { min-width: 36px; min-height: 40px; }
</style>
