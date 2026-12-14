<script lang="ts">
  // One of a few options, side by side (app.css .seg). `verdicts`: the narrower allow/ask/block kind, whose Block shows red when picked.
  let {
    options,
    value,
    onpick,
    label,
    verdicts = false
  }: { options: ReadonlyArray<{ id: string; label: string }>; value: string; onpick: (id: string) => void; label?: string; verdicts?: boolean } = $props()
</script>

<div class={['seg', verdicts && 'verdicts']} role="radiogroup" aria-label={label}>
  {#each options as o (o.id)}
    <button type="button" role="radio" aria-checked={value === o.id} class:block={verdicts && o.id === 'block'} onclick={() => onpick(o.id)}>{o.label}</button>
  {/each}
</div>
