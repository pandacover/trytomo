<script lang="ts">
  // The open job's title in the app bar, when a job's thread (or a bot's own thread on it) is open:
  // a button with a chevron that opens the job menu (components/JobMenu.svelte), what the job has
  // used on hover, and a Finished tag when it is finished. Nothing in Tomo's own conversation.
  // Not part of the window's drag area, so it takes clicks and its tooltip shows; the bar around it
  // still drags.
  import { tip } from '@/lib/tooltip'
  import { app } from '@/lib/store.svelte'
  import { jobMenu } from '@/lib/jobMenu.svelte'
  import { jobUsageLine } from '@shared/usage'
  import { fade } from '@/lib/motion'
  import { focusSelect } from '@/lib/focus'
  import Icon from './Icon.svelte'

  /** After the bot's name (the sidebar shut): a chevron between them. */
  let { after = false }: { after?: boolean } = $props()

  const job = $derived(app.currentJob)
  const usageTip = $derived(job?.usage && job.usage.replies > 0 ? `Used ${jobUsageLine(job.usage)}` : null)
  const open = $derived(!!job && jobMenu.isOpen(job.id, 'bar'))
  const renaming = $derived(!!job?.threadId && jobMenu.isRenaming(job.threadId, 'bar'))
</script>

{#if !app.isPrimary && app.view}
  {@const view = app.view}
  <span class="flex min-w-0 items-center gap-2 select-none" style="height: var(--bar-ctl)" in:fade={{ duration: 160 }}>
    {#if after}<Icon name="chevronRight" size={16} class="shrink-0 text-fg-3" />{/if}
    {#if renaming && jobMenu.renaming}
      <input
        use:focusSelect
        bind:value={jobMenu.renaming.draft}
        aria-label="Job title"
        class="title-input app-no-drag"
        onkeydown={(e) => {
          if (e.key === 'Enter') void jobMenu.commitRename()
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            jobMenu.cancelRename()
          }
        }}
        onblur={() => void jobMenu.commitRename()}
      />
    {:else if job}
      <button
        class="title-btn app-no-drag"
        aria-haspopup="menu"
        aria-expanded={open}
        data-job-menu-trigger
        use:tip={open || !usageTip ? null : { text: usageTip, placement: 'bottom' }}
        onclick={(e) => jobMenu.toggle(e.currentTarget, { jobId: job.id, threadId: view.session.id, from: 'bar' })}
      >
        <span class="min-w-0 truncate" data-chat-title>{view.session.title}</span>
        <Icon name="chevronDown" size={16} class="text-fg-3" />
      </button>
    {:else}
      <!-- A thread with no job: its title, with nothing to act on. -->
      <span class="app-no-drag min-w-0 truncate px-2 text-body font-medium text-fg" data-chat-title>{view.session.title}</span>
    {/if}
    {#if job?.status === 'done'}
      <span class="tag app-no-drag shrink-0" use:tip={'This job is finished; writing here opens it again'} data-job-finished>Finished</span>
    {/if}
  </span>
{/if}

<style>
  /* The title as a button: 32 tall, the row's 8 inset, a chevron that says it opens a menu. */
  .title-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 420px;
    height: var(--bar-ctl);
    padding: 0 8px;
    border-radius: var(--r-sm);
    font-size: var(--t-body);
    line-height: var(--lh-body);
    font-weight: 500;
    color: var(--fg);
    transition: background-color 120ms;
  }
  .title-btn:hover,
  .title-btn[aria-expanded='true'] {
    background: var(--wash);
  }
  .title-input {
    width: 320px;
    min-width: 0;
    max-width: 100%;
    height: var(--bar-ctl);
    padding: 0 8px;
    border-radius: var(--r-sm);
    background: var(--wash);
    font-size: var(--t-body);
    line-height: var(--lh-body);
    font-weight: 500;
    color: var(--fg);
    outline: none;
  }
</style>
