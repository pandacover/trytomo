<script lang="ts">
  // The end of a needs-you card's header (app.css .tcard.needs): the status's glyph alone, red, with
  // its words as the tooltip and aria-label (the spec: one glyph per status, never words beside it).
  // The same glyphs as StatusGlyph, but not that component: it marks the sidebar's badge
  // (data-wait-badge), which tests count page-wide.
  import { tip } from '@/lib/tooltip'
  import Icon from './Icon.svelte'

  let { glyph, label }: { glyph: 'ask' | 'approval'; label: string } = $props()
</script>

<span class="needs-label grid size-4 shrink-0 place-items-center" role="img" aria-label={label} use:tip={label} data-needs-you
  ><Icon name={glyph === 'ask' ? 'askQ' : 'shieldQ'} size={16} stroke={2} /></span
>
