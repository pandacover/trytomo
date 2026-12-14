<script lang="ts">
  import { untrack } from 'svelte'
  import type { GroupMode, Session } from '@shared/types'
  import { app } from '@/lib/store.svelte'
  import { openSettingsAt } from '@/lib/settingsNav'
  import { isTouch } from '@/lib/device'
  import { tip } from '@/lib/tooltip'
  import BotAvatar from './BotAvatar.svelte'
  import Icon from './Icon.svelte'
  import Modal from './Modal.svelte'
  import Segmented from './Segmented.svelte'

  let { session }: { session: Session | null } = $props()
  const start = untrack(() => session?.group)
  let title = $state(untrack(() => session?.title ?? ''))
  let ids = $state(untrack(() => start?.memberIds.slice() ?? (app.primaryBot ? [app.primaryBot.id] : [])))
  let lead = $state(untrack(() => start?.leadId ?? ids[0]))
  let roles = $state<Record<string, string>>({ ...start?.roles })
  let mode = $state<GroupMode>(start?.mode ?? 'direct')
  let limit = $state(start?.maxReplies ?? 6)
  let seconds = $state(start?.timeoutSeconds ?? 180)
  let cost = $state(start?.maxCost ?? undefined)
  let saving = $state(false)
  let query = $state('')
  const choices = $derived(app.bots.filter((bot) => bot.name.toLowerCase().includes(query.trim().toLowerCase())))
  const members = $derived(ids.filter((id) => app.bots.some((b) => b.id === id)))
  const leadId = $derived(lead && members.includes(lead) ? lead : members[0])
  const allowed = $derived(!saving && !!title.trim() && members.length >= 2 && members.length <= 12 &&
    Number.isInteger(limit) && limit >= 1 && limit <= 24 && Number.isInteger(seconds) && seconds >= 10 && seconds <= 1800 &&
    (cost == null || (cost >= 0.01 && cost <= 1000)))
  const close = () => { if (!saving) app.groupEditor = null }
  const toggle = (id: string) => {
    ids = ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]
    if (lead === id || !lead) lead = ids[0]
  }
  const save = async () => {
    if (!allowed || !leadId) return
    saving = true
    try {
      await app.saveGroup({
        roles: Object.fromEntries(members.filter((id) => roles[id]?.trim()).map((id) => [id, roles[id]!.trim()])),
        title: title.trim(), memberIds: [...members], leadId, mode, maxReplies: limit, timeoutSeconds: seconds, maxCost: cost ?? null
      }, session?.id)
    } finally {
      saving = false
    }
  }
  const archive = async () => {
    if (saving || !session) return
    saving = true
    try {
      await app.archiveGroup(session.id, true)
    } finally {
      saving = false
    }
  }
  const focus = (el: HTMLInputElement) => { if (!isTouch()) el.focus() }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close() } }} />

<Modal z={55} width={480} top="phone" card="glass-strong rounded-2xl" onclose={close} role="dialog" aria-labelledby="group-heading">
  <div class="flex items-center justify-between px-6 pt-5 max-sm:px-4">
    <h2 class="t-title" id="group-heading">{session ? 'Edit group' : 'New group'}</h2>
    <button class="icon-btn" aria-label="Close" onclick={close}><Icon name="x" size={16} /></button>
  </div>
  {#if app.bots.length < 2}
    <div class="space-y-5 p-6 pt-3">
      <p class="text-fg-2">A group needs at least two bots. Add a bot in Settings, then come back to choose who chats together.</p>
      <div class="flex items-center gap-2">
        {#if session}
          <button class="btn quiet mr-auto" disabled={saving} data-group-archive onclick={archive}>Archive</button>
        {/if}
        <button class="btn solid" onclick={() => { close(); openSettingsAt('bots') }}>Open bot settings</button>
      </div>
    </div>
  {:else}
    <form class="flex min-h-0 flex-col" onsubmit={(e) => { e.preventDefault(); void save() }}>
      <div class="fields min-h-0 space-y-4 overflow-y-auto px-6 py-4 max-sm:px-4">
        <label class="block">
          <span class="t-label mb-1.5 block">Group name</span>
          <input id="group-title" use:focus bind:value={title} maxlength={80} placeholder="Design studio" autocomplete="off" />
        </label>
        <section>
          <div class="mb-1.5 flex items-center justify-between">
            <h3 class="t-label">Members · {members.length} of 12</h3>
            <span class="text-caption text-fg-3">Choose at least two</span>
          </div>
          {#if app.bots.length > 8}
            <input type="search" class="mb-1" placeholder="Find a bot" aria-label="Find a bot" bind:value={query} />
          {/if}
          <div class="max-h-52 overflow-y-auto overscroll-contain py-1">
            {#each choices as bot (bot.id)}
              {@const selected = members.includes(bot.id)}
              {@const leads = leadId === bot.id}
              <div class="flex items-center gap-1 rounded-sm pr-1 hover:bg-wash">
                <button type="button" class="flex h-10 min-w-0 flex-1 items-center gap-2 px-2 text-left disabled:opacity-50" aria-pressed={selected} data-group-member={bot.name} disabled={!selected && members.length >= 12} onclick={() => toggle(bot.id)}>
                  <span class="grid size-4 shrink-0 place-items-center rounded-[5px] {selected ? 'bg-solid text-on-solid' : 'border border-fg-4'}">
                    {#if selected}<Icon name="check" size={12} stroke={3} />{/if}
                  </span>
                  <BotAvatar {bot} size={24} />
                  <span class="truncate font-medium">{bot.name}</span>
                </button>
                {#if selected}
                  <button type="button" class="btn sm {leads ? 'solid' : 'quiet'}" data-group-lead={bot.name} aria-label="Make {bot.name} lead" aria-pressed={leads} use:tip={'The lead answers direct messages by default and starts discussions'} onclick={() => (lead = bot.id)}>
                    {leads ? 'Lead' : 'Make lead'}
                  </button>
                {/if}
              </div>
              {#if selected}
                <div class="mb-2 ml-8 mr-1">
                  <input class="!h-8" aria-label="Role for {bot.name}" placeholder="Role in this group (optional)" maxlength={120}
                    data-group-role={bot.name} value={roles[bot.id] ?? ''} oninput={(e) => (roles[bot.id] = e.currentTarget.value)} />
                </div>
              {/if}
            {:else}
              <p class="px-2 py-4 text-fg-3">No bots found</p>
            {/each}
          </div>
          <p class="mt-2 text-caption text-fg-3">Members share this topic, its files and group notes. Direct chats stay private. Roles guide how each bot contributes.</p>
        </section>
        <section>
          <h3 class="t-label mb-1.5">Default mode</h3>
          <Segmented label="Default mode" options={[{id: 'direct', label: 'Direct'}, {id: 'roundtable', label: 'Roundtable'}, {id: 'collaborate', label: 'Collaborate'}]} value={mode} onpick={(id) => (mode = id as GroupMode)} />
          <p class="mt-2 text-caption text-fg-3">
            {mode === 'direct' ? 'The lead replies once. Start with @ to choose another member.' : mode === 'roundtable' ? 'Each member answers once, independently.' : 'Bots build on each other’s replies for up to ' + limit + ' turns.'}
          </p>
        </section>
        <details ontoggle={(e) => { if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' }) }}>
          <summary data-group-limits class="flex h-8 cursor-pointer items-center gap-2 font-medium">
            <Icon name="gauge" size={16} />Discussion limits<Icon name="chevronDown" size={16} class="ml-auto" />
          </summary>
          <div class="mt-2 grid grid-cols-3 gap-2">
            <label class="t-label">Replies<input class="mt-1" id="group-limit" type="number" min="1" max="24" required bind:value={limit} /></label>
            <label class="t-label">Seconds<input class="mt-1" id="group-timeout" type="number" min="10" max="1800" required bind:value={seconds} /></label>
            <label class="t-label">Cost ($)<input class="mt-1" id="group-cost" type="number" min="0.01" max="1000" step="any" placeholder="None" bind:value={cost} /></label>
          </div>
          <p class="mt-2 text-caption text-fg-3">The reply limit applies to Collaborate. All modes use the time limit and stop after reported costs reach the optional budget. A reply can take the total over budget.</p>
        </details>
      </div>
      <div class="flex items-center justify-end gap-2 border-t border-line px-6 py-4 max-sm:px-4">
        {#if session}
          <button type="button" class="btn quiet mr-auto" disabled={saving} data-group-archive onclick={archive}>Archive</button>
        {/if}
        <button type="button" class="btn quiet" onclick={close}>Cancel</button>
        <button type="submit" class="btn solid" data-group-save disabled={!allowed}>{session ? 'Save' : 'Create group'}</button>
      </div>
    </form>
  {/if}
</Modal>

<style>
  @container mobile-viewport (height < 360px) {
    form { flex: none; }
    .fields { overflow: visible; }
  }
  :global([data-touch]) form :is(input, button, summary) { min-height: 40px; }
  :global([data-touch]) section :global(.seg button) { min-height: 36px; }
  input {
    width: 100%;
    height: var(--h-md);
    padding: 0 12px;
    color: var(--fg);
    font: 400 var(--t-body) / var(--lh-body) var(--font-ui);
    background: var(--glass-bg);
    border-radius: var(--r-sm);
    box-shadow: inset 0 0 0 1px var(--ring-2);
  }
  input:focus { outline: 2px solid var(--blue); outline-offset: -2px; }
  section :global(.seg) { display: flex; }
  section :global(.seg button) { flex: 1; padding: 0 4px; }
  summary::-webkit-details-marker { display: none; }
  details[open] summary :global(svg:last-child) { transform: rotate(180deg); }
</style>
