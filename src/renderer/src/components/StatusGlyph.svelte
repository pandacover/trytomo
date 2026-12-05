<script lang="ts" module>
  import type { Glyph } from '../lib/chats.svelte'
  import type { IconName } from './Icon.svelte'

  // One glyph per status, the same everywhere (sidebar, roster, card heads, Search). Red for what
  // needs the user or failed, grey for paused, a blue dot for new.
  const LOOK: Record<Exclude<Glyph, 'unread'>, { icon: IconName; tone: string }> = {
    ask: { icon: 'askQ', tone: 'text-danger' },
    approval: { icon: 'shieldQ', tone: 'text-danger' },
    paused: { icon: 'shieldAlert', tone: 'text-fg-3' },
    failed: { icon: 'shieldX', tone: 'text-danger' }
  }
</script>

<script lang="ts">
  import Icon from './Icon.svelte'
  import { tip } from '../lib/tooltip'

  let { glyph, label, class: klass = '' }: { glyph: Glyph; label: string; class?: string } = $props()
</script>

<!-- A fixed 16px box, so a row's status column never moves. The words are the tooltip and aria-label. -->
<span
  class="grid size-4 shrink-0 place-items-center {glyph === 'unread' ? '' : LOOK[glyph].tone} {klass}"
  role="status"
  aria-label={label}
  use:tip={label}
  data-status={glyph}
  data-wait-badge={glyph === 'ask' || glyph === 'approval' ? '' : undefined}
  data-unread-badge={glyph === 'unread' ? '' : undefined}
>
  {#if glyph === 'unread'}
    <span class="size-2 rounded-full bg-blue"></span>
  {:else}
    <Icon name={LOOK[glyph].icon} size={16} stroke={2} />
  {/if}
</span>
