<script lang="ts">
  // Recording a skill (shared/skills.ts), as the composer's top line while it runs: what is asked
  // and done in this chat from here on, how long, how many actions so far, and the two ways out.
  // While Tomo drafts the skill from it, the line says so; the review opens when the draft is ready.
  import { onDestroy } from 'svelte'
  import { app } from '@/lib/store.svelte'
  import { clock } from '@/lib/voice.svelte'
  import { tip } from '@/lib/tooltip'

  let now = $state(Date.now())
  const timer = setInterval(() => (now = Date.now()), 1000)
  onDestroy(() => clearInterval(timer))

  const elapsed = $derived(app.recording ? Math.max(0, Math.floor((now - app.recording.startedAt) / 1000)) : 0)
  const progress = $derived(app.recordingProgress)
  const count = $derived(!app.group && progress.actions
    ? `${progress.actions} action${progress.actions === 1 ? '' : 's'}`
    : `${progress.replies} ${progress.replies === 1 ? 'reply' : 'replies'}`)
  const hint = $derived(progress.missing ? 'Return to the original chat branch to finish recording.'
    : progress.busy ? 'Save when the reply finishes.'
    : !progress.ready ? 'Ask Tomo to do a task in this chat. The recorder doesn’t capture your clicks or typing in other apps.'
    : 'Draft the recorded steps for you to check.')
</script>

<div class="strip" data-recording aria-live="polite">
  {#if app.draftingSkill}
    <span class="dot drafting" aria-hidden="true"></span>
    <span class="thinking font-medium">Writing up the steps</span>
  {:else}
    <span class="dot" aria-hidden="true"></span>
    <span class="font-medium text-fg">Recording a skill</span>
    <span class="meta">
      <span class="tabular-nums">{clock(elapsed)}</span>
      {#if progress.ready}
        <span class="count"><span aria-hidden="true">·</span> {count}</span>
      {/if}
    </span>
    <span class="ml-auto flex shrink-0 items-center gap-2">
      <button class="btn quiet sm" data-recording-cancel use:tip={'Stop recording and keep nothing'} onclick={() => app.cancelRecording()}>Discard</button>
      <button class="btn solid sm" data-recording-save disabled={!progress.ready} use:tip={hint} onclick={() => void app.finishRecording()}>Save skill</button>
    </span>
    {#if !progress.ready}
      <span class="guidance">
        {hint}
        {#if app.canDemonstrate}
          <button class="font-medium text-blue-fg hover:underline" data-recording-demonstrate onclick={() => void app.demonstrate('start')}>Demonstrate a skill instead</button>
        {/if}
      </span>
    {/if}
  {/if}
</div>

<style>
  .strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-height: var(--h-lg);
    margin: 0 8px;
    padding: 8px 0 8px 8px;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-body);
    line-height: var(--lh-body);
    white-space: nowrap;
  }
  .guidance {
    flex-basis: 100%;
    font-size: var(--t-caption);
    color: var(--fg-2);
    white-space: normal;
  }
  .meta {
    display: inline-flex;
    flex: 0 1 auto;
    min-width: 0;
    gap: 4px;
    color: var(--fg-3);
    font-size: var(--t-caption);
    line-height: var(--lh-caption);
  }
  .count {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The record light: a red dot with a soft ring that breathes. */
  .dot {
    position: relative;
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--danger);
  }
  .dot::after {
    content: '';
    position: absolute;
    inset: -4px;
    border-radius: 50%;
    background: var(--danger);
    opacity: 0.18;
    animation: breathe 1.8s ease-in-out infinite;
  }
  .dot.drafting {
    background: var(--fg-4);
  }
  .dot.drafting::after {
    background: var(--fg-4);
  }
  @keyframes breathe {
    50% {
      transform: scale(1.5);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot::after {
      animation: none;
    }
  }
  @container (max-width: 560px) {
    .count {
      display: none;
    }
  }
</style>
