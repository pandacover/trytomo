<script lang="ts">
  import type { GroupInfo, MemoryRecord } from '@shared/types'
  import { GROUP_NOTE_LIMIT, type GroupMemory, type GroupMemoryChange, type GroupNote } from '@shared/groupMemory'
  import { isTouch } from '@/lib/device'
  import { app } from '@/lib/store.svelte'
  import { openSettingsAt } from '@/lib/settingsNav'
  import { tip } from '@/lib/tooltip'
  import Icon from './Icon.svelte'

  let { id, group }: { id: string; group: GroupInfo } = $props()
  let memory = $state.raw<GroupMemory>()
  let failed = $state(false)
  let historyOpen = $state(false)
  const currentVersions = $derived(new Set(memory?.notes.map((note) => note.revision)))
  let busy = $state(false)
  let editing = $state.raw<GroupNote>()
  let body = $state('')
  let suggestions = $state<Record<string, string>>({})
  let facts = $state.raw<MemoryRecord[]>()
  let selected = $state<number[]>([])
  let input = $state<HTMLTextAreaElement>()
  let generation = 0
  const enabled = $derived(!!app.settings?.settings.memoryModel)
  const locked = $derived(busy || group.archived)

  const refresh = async () => {
    const read = ++generation
    const next = await app.attempt(() => window.api.groups.memory(id))
    if (read !== generation) return
    failed = !next
    if (next) memory = next
  }
  $effect(() => {
    void app.groupMemoryChanged
    void refresh()
  })

  const change = async (request: GroupMemoryChange) => {
    if (locked) return false
    busy = true
    try {
      const read = ++generation
      const next = await app.attempt(() => window.api.groups.changeMemory(id, request))
      if (!next) {
        void refresh()
        return false
      }
      if (read === generation) memory = next
      return true
    } finally {
      busy = false
    }
  }
  const edit = (note?: GroupNote) => {
    editing = note
    body = note?.body ?? ''
    // Finishing or cancelling an edit should not reopen the soft keyboard.
    if (note || !isTouch()) {
      input?.focus({ preventScroll: true })
      input?.scrollIntoView({ block: 'nearest' })
    }
  }
  const save = async () => {
    if (!body.trim()) return
    if (await change({ type: 'save', body: body.trim(), id: editing?.id, revision: editing?.revision })) edit()
  }
  // Profile data is fetched only after opening this picker. Send the reviewed versions so
  // a fact edited on another device can never be shared without the updated text being seen.
  const chooseFacts = async () => {
    if (facts) {
      facts = undefined
      return
    }
    busy = true
    try {
      const result = await app.attempt(() => window.api.memory.get())
      if (!result) return
      // Check sharing after reading the profile. Changing a fact invalidates its previous grant.
      const current = await app.attempt(() => window.api.groups.memory(id))
      if (!current) return
      facts = result.records.filter((f) => f.scope === 'profile')
      selected = facts.filter((f) => current.sharedFactIds.includes(f.id)).map((f) => f.id)
    } finally {
      busy = false
    }
  }
  const share = async () => {
    const picks = facts?.filter((f) => selected.includes(f.id)) ?? []
    const ok = await change({ type: 'share', factIds: picks.map((f) => f.id), versions: picks.map((f) => f.versions) })
    if (ok) facts = undefined
  }
</script>

{#if !memory}
  {#if failed}<button class="btn" onclick={refresh}>Retry loading memory</button>
  {:else}<p class="text-fg-3" role="status">Opening group memory…</p>{/if}
{:else}
  <section class="space-y-2">
    <h3 class="t-heading">Group notes</h3>
    <p class="text-fg-2">These notes stay with this group across topics. All members can use them.</p>
    {#if !enabled}
      <p class="text-caption text-fg-3">Memory is off. Bots won’t use these notes or suggest new ones.</p>
      <button class="btn sm" onclick={() => openSettingsAt('memory')}>Memory settings</button>
    {/if}
    <textarea bind:this={input} rows="3" bind:value={body} data-group-note disabled={locked}
      aria-label="Group note" placeholder="Add a decision or preference…" maxlength={GROUP_NOTE_LIMIT}></textarea>
    <div class="flex items-center justify-end gap-2">
      <span class="mr-auto text-caption text-fg-3">{body.length} / {GROUP_NOTE_LIMIT}</span>
      {#if editing}<button class="btn sm" disabled={locked} onclick={() => edit()}>Cancel</button>{/if}
      <button class="btn sm solid" data-group-note-save disabled={locked || !body.trim()} onclick={save}>{editing ? 'Save changes' : 'Add note'}</button>
    </div>
    {#each memory.notes as note (note.id)}
      <div class="flex items-start gap-1 border-t border-line pt-3">
        <div class="min-w-0 flex-1">
          <p class="whitespace-pre-wrap break-words">{note.body}</p>
          <p class="mt-1 text-caption text-fg-3">{note.sourceId ? 'From discussion · ' : ''}v{note.revision} · {new Date(note.createdAt).toLocaleDateString()}</p>
        </div>
        <button class="icon-btn xs" use:tip={'Edit note'} aria-label="Edit note" data-group-note-edit disabled={locked} onclick={() => edit(note)}><Icon name="edit" /></button>
        <button class="icon-btn xs" use:tip={'Remove note'} aria-label="Remove note" data-group-note-delete disabled={locked || editing?.id === note.id}
          onclick={() => change({ type: 'delete', id: note.id, revision: note.revision })}><Icon name="trash" /></button>
      </div>
    {/each}
    {#if memory.history.length}
      <details bind:open={historyOpen}>
        <summary data-group-note-history class="cursor-pointer py-2 text-fg-2">Note history</summary>
        {#each historyOpen ? memory.history : [] as version (version.id + ':' + version.revision)}
          {@const current = currentVersions.has(version.revision)}
          <div class="border-t border-line py-2 text-caption">
            <div class="flex items-center gap-1 text-fg-3">
              <span class="min-w-0 flex-1">{new Date(version.createdAt).toLocaleString()} · v{version.revision}{current ? ' · Current' : ''}</span>
              {#if !current && !version.deleted}
                <button class="btn sm" data-group-note-restore disabled={locked || editing?.id === version.id}
                  onclick={() => change({ type: 'restore', id: version.id, revision: version.revision })}>Restore</button>
              {/if}
            </div>
            <p class="mt-1 whitespace-pre-wrap break-words text-fg-2">{version.deleted ? 'Note removed' : version.body}</p>
          </div>
        {/each}
      </details>
    {/if}
  </section>
  <section class="space-y-2 border-t border-line pt-4">
    <div class="flex items-center justify-between gap-2">
      <h3 class="t-heading">Suggest group notes</h3>
      <button class="switch" role="switch" aria-label="Suggest group notes" data-group-suggestions aria-checked={memory.suggestionsEnabled}
        disabled={locked || (!enabled && !memory.suggestionsEnabled)} onclick={() => change({ type: 'suggestions', enabled: !memory?.suggestionsEnabled })}></button>
    </div>
    <p class="text-caption text-fg-3">The memory model can review completed discussions and suggest notes for your approval. It skips computer tasks and discussions with a cost limit.</p>
    {#each memory.suggestions as suggestion (suggestion.id)}
      {@const text = suggestions[suggestion.id] ?? suggestion.body}
      <div class="space-y-2 pt-2">
        <textarea aria-label="Suggested note" rows="3" maxlength={GROUP_NOTE_LIMIT} disabled={locked} value={text}
          oninput={(e) => (suggestions[suggestion.id] = e.currentTarget.value)}></textarea>
        <div class="flex justify-end gap-2">
          <button class="btn sm" data-group-dismiss disabled={locked} onclick={() => change({ type: 'dismiss', id: suggestion.id })}>Dismiss</button>
          <button class="btn sm solid" data-group-accept disabled={locked || !text.trim()} onclick={() => change({ type: 'accept', id: suggestion.id, body: text.trim() })}>Accept</button>
        </div>
      </div>
    {/each}
  </section>
  <section class="space-y-2 border-t border-line pt-4">
    <h3 class="t-heading">Personal facts</h3>
    <p class="text-fg-2">Only facts you choose are shared with this group. Editing a fact stops sharing it.</p>
    <button class="btn" data-group-share disabled={locked} onclick={chooseFacts}>
      {facts ? 'Cancel' : memory.sharedFactIds.length ? `Manage shared facts (${memory.sharedFactIds.length})` : 'Choose facts to share'}
    </button>
    {#if facts}
      <div class="max-h-64 space-y-3 overflow-y-auto overscroll-contain p-1">
        {#each facts as fact (fact.id)}
          <label class="flex items-start gap-2">
            <input type="checkbox" class="mt-1" value={fact.id} bind:group={selected} data-group-fact={fact.id} disabled={locked} />
            <span class="min-w-0 break-words">{#if fact.title}<b>{fact.title}</b> · {/if}{fact.body}</span>
          </label>
        {:else}
          <p class="text-caption text-fg-3">No personal facts saved.</p>
        {/each}
      </div>
      <button class="btn solid" data-group-share-save disabled={locked} onclick={share}>Save sharing ({selected.length})</button>
    {/if}
  </section>
{/if}

<style>
  textarea {
    display: block;
    width: 100%;
    padding: 10px 12px;
    color: var(--fg);
    background: var(--glass-bg);
    border-radius: var(--r-sm);
    box-shadow: inset 0 0 0 1px var(--ring-2);
    resize: vertical;
  }
  textarea:focus { outline: 2px solid var(--blue); outline-offset: -2px; }
</style>
