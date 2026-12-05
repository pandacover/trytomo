<script lang="ts">
  // The end of a needs-you card's header (app.css .tcard.needs): "Needs you" in red, then the
  // status's glyph, whose words are its tooltip and aria-label. The same glyphs as StatusGlyph, but
  // not that component: it marks the sidebar's badge (data-wait-badge), which tests count page-wide.
  import { tip } from '@/lib/tooltip'
  import Icon from './Icon.svelte'

  let { glyph, label }: { glyph: 'ask' | 'approval'; label: string } = $props()
</script>

<span class="needs-label" data-needs-you
  >Needs you<span class="grid size-4 shrink-0 place-items-center" role="img" aria-label={label} use:tip={label}
    ><Icon name={glyph === 'ask' ? 'askQ' : 'shieldQ'} size={16} stroke={2} /></span
  ></span
>
