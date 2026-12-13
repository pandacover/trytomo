<script lang="ts">
  import { effortNames, modelEfforts, supportedEffort, type Effort } from '@shared/models'
  import { app } from '@/lib/store.svelte'
  import Picker from './Picker.svelte'

  let { model, value, inherited, onchange, block = false }: {
    model: string
    value: Effort | null | undefined
    inherited?: Effort
    onchange: (effort: Effort | null) => void
    block?: boolean
  } = $props()

  const hints: Record<Effort, string> = {
    none: 'Answer without extra reasoning',
    minimal: 'A brief reasoning step',
    low: 'Quick replies for simple tasks',
    medium: 'Balance speed and depth',
    high: 'Spend more time on harder problems',
    xhigh: 'Think longer on complex tasks',
    max: 'Use the most reasoning available'
  }
  const levels = $derived(modelEfforts(model, app.models.find((m) => m.id === model)?.efforts))
  const active = $derived(supportedEffort(levels, value ?? inherited ?? 'medium'))
  const choices = $derived([
    ...(inherited ? [{ id: '', name: 'Use default', note: effortNames[supportedEffort(levels, inherited) ?? inherited] }] : []),
    ...levels.map((id) => ({ id, name: effortNames[id], note: hints[id] }))
  ])
</script>

{#if active}
  <Picker
    data-effort-picker
    title="Reasoning effort"
    {block}
    placement={block ? 'down' : 'up'}
    {choices}
    label={effortNames[active]}
    value={inherited && !value ? '' : active}
    onchange={(id) => onchange(levels.find((level) => level === id) ?? null)}
  />
{:else if block}
  <span class="text-body text-fg-3">Unavailable for this model</span>
{/if}
