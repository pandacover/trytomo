<script lang="ts">
  // The app bar's right end: what acts on the open conversation and the window, in the same row as
  // the sidebar toggle at the left. The job card's toggle (in a job's thread) or Export log (in
  // Tomo's conversation; a job's is in the job menu), keeping the window on top, and the right
  // panel's toggle, always last, mirroring the sidebar's. The row is anchored at its right end, so
  // the buttons that come and go are first: they move nothing to their right. On Windows the row
  // stops short of the window's buttons (--bar-right); a Mac has its traffic lights at the left, so
  // it runs to the edge. The controls sit on the chat's canvas, centred in the bar.
  import { untrack } from 'svelte'
  import { tip } from '@/lib/tooltip'
  import { dimsBar } from '@/lib/theme.svelte'
  import { fade, pop } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { voice } from '@/lib/voice.svelte'
  import Icon from './Icon.svelte'
  import { jobCard } from './JobCard.svelte'

  /** Voice on a new chat clears the stage: the bar's actions step back, as the chat's header did. */
  const stage = $derived((!app.view || app.view.path.length === 0) && app.pending.length === 0 && voice.home !== 'off')
  const hasOverride = $derived(app.chat.systemPrompt != null)
  const inJob = $derived(!!app.view && !app.isPrimary)

  // The job's instructions: opened from the job card's Instructions line. The dialog lives here,
  // not in the card, so a card floating over the chat can close without taking it along.
  let promptDraft = $state('')
  $effect(() => {
    if (jobCard.editing) promptDraft = untrack(() => app.chat.systemPrompt ?? app.primaryBot?.instructions ?? app.settings?.settings.systemPrompt ?? '')
  })
  // Another conversation: the dialog was about the one before.
  $effect(() => {
    void app.view?.session.id
    jobCard.editing = false
  })
  const close = () => (jobCard.editing = false)
  const savePrompt = async (value: string | null) => {
    jobCard.editing = false
    await app.updateSession({ systemPrompt: value })
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && jobCard.editing && close()} />

<div
  class="app-no-drag bar-controls fixed top-0 z-[45] flex h-[var(--bar-h)] items-center transition-opacity duration-300 ease-out {stage ? 'pointer-events-none opacity-0' : ''}"
  style="right: calc(var(--bar-right) + 8px)"
  data-bar-actions
>
  {#if inJob}
    <!-- The job card: its bots, usage, schedules, notes and instructions. -->
    <button
      class="icon-btn"
      aria-expanded={jobCard.open}
      aria-label="Job details"
      data-jobcard-toggle
      use:tip={jobCard.open ? 'Hide job details' : 'Job details: bots, usage, schedules, notes, instructions'}
      onclick={() => jobCard.toggle()}
      in:fade={{ duration: 160 }}
    >
      <Icon name="jobCard" size={16} />
    </button>
  {:else if app.view && app.view.path.length > 0 && !window.api.remote.here}
    <!-- Export log: Tomo's conversation, for the user to send with an issue. A job's is in its menu.
         It saves a file on the computer, so not over remote access. -->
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

{#if jobCard.editing && inJob}
  <div class="fixed inset-0 z-50 grid place-items-center p-6" role="dialog" aria-modal="true" aria-label="Instructions for this job" data-instructions-dialog>
    <button use:dimsBar class="absolute inset-0 bg-scrim backdrop-blur-[4px]" aria-label="Close" transition:fade={{ duration: 150 }} onclick={close}></button>
    <div class="glass-strong relative flex w-full max-w-[560px] flex-col gap-4 rounded-2xl p-6" transition:pop>
      <div class="flex flex-col gap-1">
        <h2 class="t-title">Instructions for this job</h2>
        <p class="t-body text-fg-3">Replace {app.primaryBot?.name ?? 'Tomo'}’s instructions in this job only.</p>
      </div>
      <!-- svelte-ignore a11y_autofocus -->
      <textarea
        autofocus
        bind:value={promptDraft}
        rows="9"
        class="w-full resize-y rounded-md bg-[var(--glass-bg)] px-4 py-2 font-mono text-caption shadow-[inset_0_0_0_1px_var(--line)] outline-none focus:shadow-[inset_0_0_0_1px_var(--line-2)]"
      ></textarea>
      <div class="flex items-center gap-2">
        {#if hasOverride}
          <button class="btn quiet" onclick={() => savePrompt(null)}>Use {app.primaryBot?.name ?? 'Tomo'}’s</button>
        {/if}
        <button class="btn quiet ml-auto" onclick={close}>Cancel</button>
        <button class="btn solid" onclick={() => savePrompt(promptDraft)}>Save</button>
      </div>
    </div>
  </div>
{/if}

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
