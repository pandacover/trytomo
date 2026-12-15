<script lang="ts">
  import { effortNames, modelEfforts, modelName, supportedEffort, type Effort } from '@shared/models'
  import { tip } from '@/lib/tooltip'
  import { app } from '@/lib/store.svelte'
  import ComposerMenu from './ComposerMenu.svelte'
  import Icon from './Icon.svelte'

  let { model, onmodel, effort, inherited }: {
    model: string
    onmodel: (id: string) => void
    effort: Effort | null | undefined
    inherited?: Effort
  } = $props()

  let query = $state('')
  const results = $derived(app.models.filter((m) => (m.name + ' ' + m.id).toLowerCase().includes(query.trim().toLowerCase())))
  const selected = $derived(app.models.find((m) => m.id === model))
  const name = $derived(selected?.name ?? modelName(model))
  const levels = $derived(modelEfforts(model, selected?.efforts))
  const current = $derived(supportedEffort(levels, effort ?? inherited ?? 'medium'))
  const fallback = $derived(inherited && supportedEffort(levels, inherited))
</script>

<ComposerMenu right label={current ? `Model, ${name}, ${effortNames[current]} effort` : `Model, ${name}`} onopen={() => { query = ''; void app.refreshModels() }}>
  {#snippet trigger(open)}
    <span class="truncate">{name}</span>
    {#if current}<span class="shrink-0 text-caption font-normal text-fg-3">{effortNames[current]}</span>{/if}
    <Icon name="chevronDown" size={16} class="shrink-0 text-fg-3 transition-transform {open ? 'rotate-180' : ''}" />
  {/snippet}
  {#snippet children(close)}
    <div class="flex flex-col" data-column>
      <label class="column-title focus-within:!border-blue">
        <Icon name="search" size={16} class="shrink-0" />
        <input class="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-3" placeholder="Search models…" aria-label="Search models" bind:value={query} />
      </label>
      <div class="min-h-0 overflow-y-auto overscroll-contain" data-model-list>
        {#each results as item (item.id)}
          <button class="menu-item" use:tip={item.note || null} aria-pressed={model === item.id} onclick={() => onmodel(item.id)}>
            <span class="flex-1 truncate">{item.name}</span>
            {#if model === item.id}<Icon name="check" size={16} />{/if}
          </button>
        {:else}
          <p class="p-2 text-body text-fg-3">No matching models</p>
        {/each}
        {#if app.modelStatus}<div class="px-2 py-2 text-caption text-fg-3">{app.modelStatus}</div>{/if}
      </div>
    </div>
    <div class="flex flex-col" data-column>
      <div class="column-title">Reasoning<span class="ml-auto truncate text-caption">{name.replace(/^GPT-/, '')}</span></div>
      <div class="min-h-0 overflow-y-auto overscroll-contain" data-effort-list>
        {#if app.isPrimary && levels.length}
          <p class="px-2 py-1 text-caption text-fg-3">A level carries over to {app.primaryBot?.name}’s own jobs. Auto allows faster computer steps. Other bots use their own settings.</p>
        {/if}
        {#each [...(fallback ? [null] : []), ...levels] as level (level)}
          {@const checked = level === null ? !effort : (!fallback || !!effort) && level === current}
          <button class="menu-item" aria-pressed={checked} onclick={() => { close(); void app.updateSession({ effort: level }) }}>
            <span class="flex-1 truncate">{level ? effortNames[level] : app.isPrimary ? 'Auto for jobs' : 'Default'}</span>
            {#if !level && fallback}<span class="text-caption text-fg-3">{effortNames[fallback]}</span>{/if}
            {#if checked}<Icon name="check" size={16} />{/if}
          </button>
        {:else}
          <p class="p-2 text-body text-fg-3">Fixed for this model</p>
        {/each}
      </div>
    </div>
  {/snippet}
</ComposerMenu>

<style>
  .menu-item {
    height: 36px;
    font-weight: 500;
  }
  .menu-item[aria-pressed='true'] { color: var(--fg); }
  @media (max-width: 480px) {
    .column-title span { display: none; }
    .menu-item { padding-inline: 4px; gap: 4px; }
  }
</style>
