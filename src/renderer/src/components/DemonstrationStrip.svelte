<script lang="ts">
  import type { DemonstrationStatus } from '@shared/skills'
  import { app } from '@/lib/store.svelte'

  let { status }: { status: DemonstrationStatus } = $props()
  const recording = $derived(status.phase === 'recording')
</script>

<div class="glass-strong mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-4 py-2 text-body" data-demonstration>
  <div class="flex flex-wrap items-center gap-2" role="status">
    {#if recording}<span class="size-2 rounded-full bg-danger" aria-hidden="true"></span>{/if}
    <span class="font-medium">{recording ? 'Recording clicks' : 'Demonstration stopped'}</span>
    <span class="text-caption text-fg-2 tabular-nums">
      {status.count} {status.count === 1 ? 'click' : 'clicks'} · {status.skipped} skipped
    </span>
  </div>
  <div class="ml-auto flex items-center gap-2">
    <button class="btn quiet sm" data-demonstration-discard disabled={app.demonstrationBusy}
      onclick={() => void app.demonstrate('discard')}>Discard</button>
    <button class="btn solid sm" data-demonstration-review disabled={!status.count || app.demonstrationBusy}
      onclick={() => void app.demonstrate('review')}>{recording ? 'Stop and review' : 'Review steps'}</button>
  </div>
  <p class="w-full text-caption text-fg-2" aria-live="polite">
    {#if status.notice}
      {status.notice}
    {:else if recording}
      Tomo captures clicks and labels in other apps. Add typing and gestures during review.
    {/if}
    {#if !recording && !status.count}No clicks to review.{/if}
  </p>
</div>
