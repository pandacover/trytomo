<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { fade } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
</script>

<div
  class="app-no-drag bar-controls fixed z-[45] flex items-center"
  style="right: calc(var(--bar-right) + 8px); top: var(--safe-t); height: calc(var(--bar-h) - var(--safe-t))"
  bind:clientWidth={app.barActionsWidth}
  data-bar-actions
>
  {#if app.view && !app.emptyChat && !window.api.remote.here}
    {@const id = app.view.session.id}
    <button
      class="icon-btn"
      data-export-log
      aria-label="Export log"
      disabled={app.exporting !== null}
      use:tip={app.exporting === id ? 'Exporting the log…' : 'Export log, to send with an issue'}
      onclick={() => app.exportLog(id)}
      in:fade={{ duration: 160 }}
    >
      <Icon name="download" size={16} />
    </button>
  {/if}
  <!-- Keeps the computer's window on top: nothing to pin over remote access. -->
  {#if app.settings && !window.api.remote.here}
    {@const onTop = app.settings.settings.alwaysOnTop}
    <button
      class="icon-btn {onTop ? '!text-fg' : ''}"
      aria-pressed={onTop}
      aria-label="Keep on top"
      use:tip={onTop ? 'Unpin window' : 'Keep on top of other apps'}
      onclick={() => app.setPinned(!onTop)}
    >
      <Icon name="pin" size={16} class="transition-transform duration-200 {onTop ? '' : 'rotate-45'}" />
    </button>
  {/if}
  <!-- The right panel's one toggle, mirroring the sidebar's: it shows or hides the panel, its tabs
       kept. The browser and the chat's artifacts open from the + in the panel's tab strip. -->
  <button
    class="icon-btn relative {app.panelOpen ? '!text-fg' : ''}"
    aria-pressed={app.panelOpen}
    aria-label="Panel"
    data-panel-toggle
    use:tip={app.panelOpen ? 'Hide panel' : 'Show panel'}
    onclick={() => app.togglePanel()}
  >
    <Icon name="sidebar" size={16} class="-scale-x-100" />
    <!-- The assistant is using the browser while the panel is hidden. -->
    {#if app.browsingHere && !app.panelOpen}<span class="dot"></span>{/if}
  </button>
</div>

<style>
  /* The bar's buttons sit near the window's edge; their state dot at the top right corner. */
  .dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--blue);
  }
</style>
