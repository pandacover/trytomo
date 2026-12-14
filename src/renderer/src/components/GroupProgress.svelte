<script lang="ts">
  import type { GroupRun } from '@shared/types'
  import { app } from '@/lib/store.svelte'
  import { formatCost } from '@/lib/usage'
  import Icon from './Icon.svelte'

  let { run }: { run: GroupRun } = $props()
  const running = $derived(run.status === 'running')
</script>

<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-caption text-fg-3" data-group-run={run.status}>
  <span class="inline-flex items-center gap-2" role="status">
    {#if running}<Icon name="loader" class="motion-safe:animate-spin" size={14} />{/if}
    {run.reason || (running ? 'Discussing' : 'Finished')}
    {#if run.replies} · {run.replies} {run.replies === 1 ? 'turn' : 'turns'}{/if}
    {#if run.cost !== null} · {formatCost(run.cost)}{/if}
  </span>
  {#if !running && run.mode === 'collaborate' && !app.groupReadOnly}
    <button class="btn" data-group-continue disabled={app.streaming || app.groupBusy.has(app.shownId)} onclick={() => app.resumeGroup()}>
      Continue discussion
    </button>
  {/if}
</div>
