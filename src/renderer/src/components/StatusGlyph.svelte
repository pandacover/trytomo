<script lang="ts" module>
  import type { Presence } from '@shared/types'
  import type { Glyph } from '../lib/chats.svelte'
  import type { IconName } from './Icon.svelte'

  type Status = Glyph | 'paused' | Exclude<Presence, 'idle' | 'waiting'>
  const LOOK: Record<Status, { icon: IconName; tone: string }> = {
    thinking: { icon: 'brain', tone: 'text-blue-fg' },
    working: { icon: 'loader', tone: 'text-blue-fg' },
    stuck: { icon: 'alert', tone: 'text-danger' },
    done: { icon: 'check', tone: 'text-ok' },
    ask: { icon: 'askQ', tone: 'text-danger' },
    paused: { icon: 'shieldAlert', tone: 'text-fg-3' },
    approval: { icon: 'shieldQ', tone: 'text-danger' }
  }
</script>

<script lang="ts">
  import Icon from './Icon.svelte'
  import { tip } from '../lib/tooltip'

  let { glyph, label, class: klass = '' }: { glyph: Status; label: string; class?: string } = $props()
</script>

<!-- A fixed 16px box, so a row's status column never moves. The words are the tooltip and aria-label. -->
<span
  class="grid size-4 shrink-0 place-items-center {LOOK[glyph].tone} {klass}"
  role="status"
  aria-label={label}
  use:tip={label}
  data-status={glyph}
  data-wait-badge={glyph === 'ask' || glyph === 'approval' ? '' : undefined}
>
  <Icon name={LOOK[glyph].icon} size={16} stroke={2} class={glyph === 'working' ? 'motion-safe:animate-spin' : ''} />
</span>
