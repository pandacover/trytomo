<script lang="ts">
  // The right panel with nothing open in it: its tab strip (+ alone), and what it can open.
  import type { Snippet } from 'svelte'
  import PanelChoices from './PanelChoices.svelte'

  let { tabs }: { tabs: Snippet } = $props()
</script>

<section class="flex h-full min-w-0 flex-col" aria-label="Panel" data-panel-home>
  <header class="flex h-12 shrink-0 items-center gap-2 bg-canvas px-2">
    {@render tabs()}
  </header>
  <div class="grid min-h-0 flex-1 place-items-center overflow-y-auto bg-canvas p-6">
    <div class="w-full max-w-[320px]">
      <div class="mb-6 text-center">
        <div class="t-title">Nothing open</div>
        <p class="mt-1 text-body text-fg-3">{window.api.remote.here ? 'Open an artifact from this chat.' : 'Open the browser, or an artifact from this chat.'}</p>
      </div>
      <div class="tcard p-2">
        <PanelChoices role={undefined} />
      </div>
    </div>
  </div>
</section>
