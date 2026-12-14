<script lang="ts">
  // The right panel's tab strip, at the start of whichever header shows: a tab for each thing open
  // (the browser, an artifact of the open chat), each with its close button, then + to open
  // another, from a menu of what there is.
  import { tick } from 'svelte'
  import { tip } from '@/lib/tooltip'
  import { app, tabKey, type PanelTab } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
  import PanelChoices from './PanelChoices.svelte'
  import { sheet, within } from '@/lib/sheet'

  let open = $state(false)
  let root: HTMLDivElement | undefined = $state()
  let menu: HTMLDivElement | undefined = $state()

  const activeKey = $derived(app.activeTab ? tabKey(app.activeTab) : null)
  const label = (t: PanelTab) =>
    t.kind === 'group' ? 'Group' : t.kind === 'browser' ? app.browser.title || 'Browser' : (app.chatArtifacts.find((a) => a.identifier === t.identifier)?.title ?? 'Artifact')

  const toggle = async () => {
    open = !open
    await tick()
    menu?.querySelector<HTMLButtonElement>('button')?.focus()
  }

  const onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      open = false
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (open && !within(root, e.target)) open = false
  }}
/>

<div class="relative mr-auto flex min-w-0 items-center gap-2" bind:this={root} data-panel-tabs>
  {#if app.shownTabs.length > 0}
    <div class="tabs flex min-w-0 overflow-x-auto" role="tablist" aria-label="Panel" data-hscroll>
      {#each app.shownTabs as t (tabKey(t))}
        {@const key = tabKey(t)}
        {@const on = key === activeKey}
        <div
          class="group/tab flex h-8 max-w-60 min-w-18 shrink items-center rounded-full transition-colors {on ? 'glass text-fg' : 'text-fg-2 hover:text-fg'}"
          data-panel-tab={key}
        >
          <button role="tab" aria-selected={on} class="inline-flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-body font-medium" onclick={() => app.selectTab(key)}>
            <Icon name={t.kind === 'group' ? 'members' : t.kind === 'browser' ? 'globe' : 'window'} size={16} class="shrink-0" />
            <span class="truncate">{label(t)}</span>
            {#if t.kind === 'browser' && app.control.active}<span class="size-2 shrink-0 rounded-full bg-blue"></span>{/if}
          </button>
          {#if t.kind === 'group'}
            <span class="w-3"></span>
          {:else}
            <button
              class="icon-btn xs mr-1 ml-1 !rounded-full transition-opacity focus-visible:opacity-100 {on ? '' : 'opacity-0 group-hover/tab:opacity-100'}"
              use:tip={'Close tab'}
              data-panel-close={key}
              onclick={() => app.closeTab(key)}
            >
              <Icon name="x" size={16} />
            </button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
  <button
    class="icon-btn shrink-0"
    aria-haspopup="menu"
    aria-expanded={open}
    use:tip={open ? null : window.api.remote.here ? 'Open an artifact' : 'Open the browser or an artifact'}
    data-panel-add
    onclick={toggle}
  >
    <Icon name="plus" size={16} />
  </button>

  {#if open}
    <!-- Opaque: it always sits over a page or an artifact, which would show through the glass. -->
    <div
      bind:this={menu}
      use:sheet
      role="menu"
      tabindex="-1"
      class="menu !absolute top-full left-0 mt-2 max-h-[min(384px,60vh)] w-76 max-w-[80vw] overflow-y-auto"
      data-panel-menu
      {onkeydown}
    >
      <div class="menu-label">Open in the panel</div>
      <PanelChoices onpick={() => (open = false)} />
    </div>
  {/if}
</div>

<style>
  :global([data-touch]) [data-panel-tab] { min-width: 108px; height: 40px; }
  :global([data-touch]) [data-panel-close] { min-width: 36px; min-height: 36px; }
  .tabs {
    scrollbar-width: none;
  }
</style>
