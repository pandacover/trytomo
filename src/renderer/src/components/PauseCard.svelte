<script lang="ts">
  import { fly } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
  import StatusGlyph from './StatusGlyph.svelte'

  /**
   * A reply paused because it seemed stuck (main's agent/watch.ts): what was noticed, in plain
   * words, and Continue, which picks the reply up where it stopped with all its work kept.
   */
  let { messageId, reason, busy = false }: { messageId: string; reason: string | null; busy?: boolean } = $props()
</script>

<div class="tcard" role="status" aria-labelledby="pause-title-{messageId}" data-paused in:fly={{ y: 4, duration: 220 }}>
  <div class="tcard-head">
    <Icon name="stop" size={16} />
    <span>Paused</span>
    <span class="end"><StatusGlyph glyph="paused" label="Paused: waiting for you to continue" /></span>
  </div>
  <div class="tcard-body">
    <div>
      <p id="pause-title-{messageId}" class="t-strong text-pretty text-fg">This looked stuck, so I stopped.</p>
      {#if reason}<p class="text-body text-fg-2" data-pause-reason>{reason}</p>{/if}
      <p class="text-body text-fg-3">Everything so far is kept. Continue picks up where it stopped, or tell me what to try instead.</p>
    </div>
    <!-- Primary last, at the right. -->
    <div class="tcard-actions">
      <button class="btn quiet" disabled={busy} onclick={() => app.regenerate(messageId)}><Icon name="refresh" size={16} />Retry</button>
      <button class="btn solid" disabled={busy} onclick={() => app.continueReply(messageId)}>Continue</button>
    </div>
  </div>
</div>
