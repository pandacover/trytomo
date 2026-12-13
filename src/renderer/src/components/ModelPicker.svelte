<script lang="ts">
  import { modelName } from '@shared/models'
  import { app } from '@/lib/store.svelte'
  import Picker from './Picker.svelte'

  let {
    value,
    onchange,
    block = false,
    placement = 'down',
    noneLabel
  }: {
    value: string
    onchange: (id: string) => void
    block?: boolean
    placement?: 'up' | 'down'
    /** Offers an empty choice with this label (value ''). */
    noneLabel?: string
  } = $props()

  const choices = $derived([...(noneLabel ? [{ id: '', name: noneLabel, note: '' }] : []), ...app.models])
  const label = $derived(choices.find((m) => m.id === value)?.name ?? modelName(value))
</script>

<Picker data-model-picker title="Model" onopen={() => void app.refreshModels()} status={app.modelStatus} {choices} {label} {value} {onchange} {block} {placement} />
