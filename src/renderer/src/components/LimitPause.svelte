<script lang="ts">
  // Under a reply paused at a usage limit: when it goes on by itself, and Continue now / Cancel.
  // Cancelled, the reply stays stopped with the usual Continue and Retry.
  import { onDestroy } from 'svelte'
  import type { UsagePause } from '@shared/usage'
  import { limitName, whenPhrase } from '@shared/usage'
  import { fade } from '@/lib/motion'
  import { meter } from '@/lib/meter.svelte'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'

  let { pause }: { pause: UsagePause } = $props()
  let now = $state(Date.now())
  const ticker = setInterval(() => (now = Date.now()), 15_000)
  onDestroy(() => clearInterval(ticker))
</script>

<!-- Not a needs-you card: it goes on by itself at the reset. -->
<div class="tcard" data-limit-pause role="status" in:fade>
  <div class="tcard-head">
    <Icon name="gauge" size={16} />
    <span>Usage limit</span>
  </div>
  <div class="tcard-body">
    <div>
      <p class="t-strong text-fg">Paused at your {limitName(pause.window)}</p>
      <p class="text-body text-fg-3">
        Your work so far is saved. Tomo continues {whenPhrase(pause.resumeAt, now)}{pause.resetsAt ? ', once the limit resets' : ''}.
      </p>
    </div>
    <!-- Primary last, at the right. -->
    <div class="tcard-actions">
      <button class="btn quiet" onclick={() => meter.cancel(pause.messageId)}>Cancel</button>
      <button class="btn solid" disabled={app.streaming} onclick={() => meter.continueNow(pause)}>Continue now</button>
    </div>
  </div>
</div>
