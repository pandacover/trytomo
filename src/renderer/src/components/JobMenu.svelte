<script lang="ts">
  // The job menu: Pin, Finish (or Reopen), Rename, Export log, Delete. The same menu from a row's ⋯,
  // a right-click on a row, and the job's title in the bar (lib/jobMenu.svelte.ts). Mounted once, by
  // the sidebar, outside its rows. Delete turns the menu into its confirm, where it was clicked.
  // Shuts on Esc (focus goes back to what opened it), a click elsewhere, or focus leaving it.
  import { tick } from 'svelte'
  import { app } from '@/lib/store.svelte'
  import { jobMenu, placeMenu, type JobMenuAt } from '@/lib/jobMenu.svelte'
  import Icon from './Icon.svelte'
  import { widthWatch } from '@/lib/device'
  import { sheet, sheetsOn } from '@/lib/sheet'
  // A phone's keyboard or toolbar changes only the height: that doesn't close it.
  const widened = widthWatch()

  const WIDTH = 272

  const at = $derived(jobMenu.at)
  const job = $derived(at ? (app.jobs.find((j) => j.id === at.jobId) ?? null) : null)
  /** Pin and rename act on the job's own thread, as its row does; Export log on the thread it was opened from. */
  const threadId = $derived(job?.threadId ?? at?.threadId ?? '')
  const pinned = $derived(app.sessions.find((s) => s.id === threadId)?.pinnedAt != null)
  const exporting = $derived(app.exporting !== null && app.exporting === at?.threadId)

  // The confirm belongs to the menu it was asked in: opening another starts on the items again.
  let confirmFor = $state<JobMenuAt | null>(null)
  const confirming = $derived(!!at && confirmFor === at)

  let root: HTMLDivElement | undefined = $state()
  let pos = $state({ left: 0, top: 0 })

  // A job deleted elsewhere takes its menu with it.
  $effect(() => {
    if (at && !job) jobMenu.close()
  })
  // Placed by its size once drawn, and again when it turns into the confirm.
  $effect(() => {
    void confirming
    if (at && root) pos = placeMenu(at, WIDTH, root.offsetHeight)
  })
  // Keyboard reachable: the first item takes focus as it opens; Keep, as the confirm shows.
  $effect(() => {
    if (!at || !root) return
    const el = root
    const wantKeep = confirming
    void tick().then(() => el.querySelector<HTMLElement>(wantKeep ? '[data-confirm-keep]' : '[role="menuitem"]:not(:disabled)')?.focus())
  })

  const items = () => [...(root?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
  const onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      jobMenu.close(true)
      return
    }
    if (e.key === 'Tab') return void jobMenu.close()
    const list = items()
    const i = list.indexOf(document.activeElement as HTMLButtonElement)
    const go = (n: number) => {
      e.preventDefault()
      list[(n + list.length) % list.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
  }

  /**
   * Runs an item, then shuts the menu, focus back on what opened it. In that order: what the item
   * acts on (the job, its thread) is read from the open menu, which closing clears.
   */
  const run = (fn: () => unknown) => () => {
    const done = fn()
    jobMenu.close(true)
    void done
  }
  // Focus goes to the rename field, not back to the trigger.
  const rename = () => {
    if (at && job) jobMenu.startRename(threadId, at.from, at.key, app.sessions.find((s) => s.id === threadId)?.title ?? job.title)
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    const t = e.target as Node
    if (at && root && !root.contains(t) && !at.trigger?.contains(t)) jobMenu.close()
  }}
  onresize={() => widened() && jobMenu.close()}
  onblur={() => jobMenu.close()}
/>

{#if at && job}
  <div
    bind:this={root}
    use:sheet
    class="menu app-no-drag"
    style="left: {pos.left}px; top: {pos.top}px; width: {WIDTH}px"
    role={confirming ? 'alertdialog' : 'menu'}
    aria-label={confirming ? 'Delete this job?' : `${job.title}: job actions`}
    tabindex="-1"
    data-job-menu
    {onkeydown}
    onfocusout={(e) => {
      const to = e.relatedTarget as Node | null
      if (to && root && !root.contains(to)) jobMenu.close()
    }}
  >
    {#if confirming}
      <div class="menu-confirm" data-job-confirm>
        <p class="flex flex-col">
          <span class="text-body font-medium text-fg">Delete this job?</span>
          <span class="text-caption text-fg-3">Its thread and notes go too.</span>
        </p>
        <div>
          <button class="btn quiet" data-confirm-keep onclick={() => jobMenu.close(true)}>Keep</button>
          <button class="btn danger" data-confirm-delete onclick={run(() => app.removeJob(job.id))}>Delete</button>
        </div>
      </div>
    {:else}
      <!-- A sheet rises from the screen's foot, away from the row or title it is about: it names the job. -->
      {#if sheetsOn()}<div class="menu-label truncate" data-job-menu-title>{job.title}</div>{/if}
      <button class="menu-item" role="menuitem" data-job-action="pin" onclick={run(() => app.pin(threadId, !pinned))}>
        <Icon name="pin" />{pinned ? 'Unpin' : 'Pin to the sidebar'}
      </button>
      <button
        class="menu-item"
        role="menuitem"
        data-job-action="finish"
        onclick={run(() => app.setJobStatus(job.id, job.status === 'open' ? 'done' : 'open'))}
      >
        <Icon name={job.status === 'open' ? 'check' : 'undo'} />{job.status === 'open' ? 'Mark finished' : 'Reopen'}
      </button>
      <button class="menu-item" role="menuitem" data-job-action="rename" onclick={rename}>
        <Icon name="edit" /><span class="flex-1">Rename</span>{#if at.from === 'row'}<span class="hint">Double-click</span>{/if}
      </button>
      <!-- The log saves to a file on the computer: not over remote access. -->
      {#if !window.api.remote.here}
        <div class="menu-sep" role="separator"></div>
        <button
          class="menu-item"
          role="menuitem"
          data-job-action="export"
          data-export-log
          disabled={app.exporting !== null}
          onclick={run(() => app.exportLog(at.threadId))}
        >
          <Icon name="download" /><span class="flex-1">{exporting ? 'Exporting the log…' : 'Export log'}</span><span class="hint">to send with an issue</span>
        </button>
      {/if}
      <div class="menu-sep" role="separator"></div>
      <button
        class="menu-item danger"
        role="menuitem"
        data-job-action="delete"
        onclick={() => (confirmFor = at)}
      >
        <Icon name="trash" />Delete…
      </button>
    {/if}
  </div>
{/if}

<style>
  /* A note at an item's end: caption, faint, in the interface font. */
  .hint {
    padding-left: 8px;
    font-size: var(--t-caption);
    line-height: var(--lh-caption);
    color: var(--fg-4);
  }
  .menu:focus {
    outline: none;
  }
</style>
