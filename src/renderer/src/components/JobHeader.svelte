<script lang="ts">
  import { effortNames, isOpenAIModel, modelEfforts, modelName } from '@shared/models'
  import type { Bot, Session } from '@shared/types'
  import { app } from '@/lib/store.svelte'
  import { workerAdjustment, workerSummary } from '@/lib/workerSettings'
  import Icon from './Icon.svelte'

  let { session, bot }: { session: Session; bot: Bot } = $props()
  const workers = $derived(app.jobDetail?.bots.flatMap(({ botId, threadId, worker }) => {
    const owner = app.bots.find((b) => b.id === botId)
    return owner && threadId && worker ? [{ owner, threadId, ...worker }] : []
  }) ?? [])
  const current = $derived(workers.find((w) => w.threadId === session.id) ?? workers[0])
  let open = $state(false)
</script>

<header class="mt-[var(--bar-h)] shrink-0 px-5 max-sm:px-3">
  <div class="flex h-14 items-center gap-3">
    <button class="btn quiet sm max-w-[40%]" onclick={() => app.openBot(bot)}>
      <Icon name="chevronLeft" size={16} /><span class="truncate">{bot.name} chat</span>
    </button>
    {#if current}
      <button class="min-w-0 flex-1 text-left" data-job-details aria-label="Job details for {session.title}" aria-expanded={open}
        onclick={() => { open = !open; if (open) void app.refreshModels() }}>
        <span class="flex items-center gap-1 text-body font-medium">
          <span class="truncate" data-chat-title>{session.title}</span>
          <Icon name="chevronDown" size={14} class="shrink-0 {open ? 'rotate-180' : ''}" />
        </span>
        <span class="block truncate text-caption text-fg-3">
          {current.owner.name} · {current.lastRun ? workerSummary(current.lastRun) : 'Job details'}
        </span>
      </button>
    {:else}
      <span class="truncate text-body font-medium" data-chat-title>{session.title}</span>
    {/if}
  </div>
  {#if open && current}
    <section aria-label="Job details" class="mx-auto max-h-[42dvh] max-w-xl space-y-3 overflow-y-auto overscroll-contain pb-3">
      <p class="text-caption text-fg-2">Changes apply to the next reply or continuation on this job. Auto favors faster computer steps.</p>
      {#each workers as worker (worker.threadId)}
        {@const { owner, lastRun, threadId } = worker}
        {@const base = isOpenAIModel(owner.model) ? owner.model : app.settings?.settings.defaultModel ?? ''}
        {@const model = worker.model ?? base}
        {@const selected = app.models.find((m) => m.id === model)}
        {@const levels = modelEfforts(model, selected?.efforts)}
        <div class="rounded-xl bg-wash p-3" data-worker={threadId}>
          <h3 class="break-words text-body font-medium">{owner.name}</h3>
          {#if lastRun}
            <p class="break-all text-body" data-worker-request>Last request · {workerSummary(lastRun)}</p>
            {@const adjustment = workerAdjustment(lastRun)}
            {#if adjustment}<p class="mt-1 text-caption text-fg-2">{adjustment}</p>{/if}
          {:else}
            <p class="text-caption text-fg-3">No request settings recorded yet.</p>
          {/if}
          <div class="mt-2 grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-2 max-sm:grid-cols-1">
            <label class="text-caption text-fg-2">Model for this job
              <select value={worker.model ?? ''} onchange={(e) => app.updateWorker(threadId, { model: e.currentTarget.value || null })}>
                <option value="">Bot default · {modelName(base)}</option>
                {#if worker.model && !selected}<option value={worker.model}>{worker.model}</option>{/if}
                {#each app.models as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
              </select>
            </label>
            <label class="text-caption text-fg-2">Reasoning effort
              <select value={worker.effort ?? ''} disabled={!levels.length && !worker.effort}
                onchange={(e) => app.updateWorker(threadId, { effort: levels.find((level) => level === e.currentTarget.value) ?? null })}>
                <option value="">{levels.length ? 'Auto' : 'Fixed for model'}</option>
                {#if worker.effort && !levels.includes(worker.effort)}
                  <option disabled value={worker.effort}>{effortNames[worker.effort]} (unavailable)</option>
                {/if}
                {#each levels as effort}<option value={effort}>{effortNames[effort]}</option>{/each}
              </select>
            </label>
          </div>
        </div>
      {/each}
    </section>
  {/if}
</header>

<style>
  select {
    display: block;
    margin-top: 4px;
    width: 100%;
    height: var(--h-sm);
    padding-inline: 8px;
    color: var(--fg);
    background: var(--canvas);
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px var(--ring-2);
    font-size: var(--t-body);
  }
</style>
