<script lang="ts">
  import GroupAvatar from './GroupAvatar.svelte'
  import BotAvatar from './BotAvatar.svelte'
  import { shortcut } from '@/lib/keys'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
  import Modal from './Modal.svelte'

  let query = $state('')
  let sel = $state(0)
  let list: HTMLDivElement | undefined = $state()

  const label = $derived(app.groups.length ? 'Search bots and groups' : 'Search bots')
  const q = $derived(query.trim().toLowerCase())
  const hits = $derived([
    ...app.bots.filter((bot) => bot.name.toLowerCase().includes(q)),
    ...app.groups.filter((s) => !s.group?.archived && s.title.toLowerCase().includes(q))
      .map((s) => ({ id: s.id, name: s.title, members: s.group!.memberIds }))
  ])
  $effect(() => {
    void q
    sel = 0
  })

  const close = () => (app.findOpen = false)
  const pick = (e: typeof hits[number] | undefined) => {
    if (!e) return
    close()
    if ('members' in e) void app.openGroup(e.id)
    else void app.openBot(e)
  }

  const parts = (title: string) => {
    const i = q ? title.toLowerCase().indexOf(q) : -1
    return i < 0 ? [title, '', ''] : [title.slice(0, i), title.slice(i, i + q.length), title.slice(i + q.length)]
  }

  const onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      sel = Math.max(0, Math.min(hits.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1)))
      queueMicrotask(() => list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(hits[sel])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  // Hover moves the selection only when the pointer itself moves: a re-render under a still
  // pointer must not take the selection from the arrow keys.
  let lastPt = [-1, -1]
  const hover = (e: PointerEvent, i: number) => {
    if (e.clientX === lastPt[0] && e.clientY === lastPt[1]) return
    lastPt = [e.clientX, e.clientY]
    sel = i
  }

  const focus = (el: HTMLInputElement) => el.focus()
</script>

<Modal z={55} width={640} top popMs={220} card="glass-strong !overflow-hidden rounded-2xl" scrimLabel="Close search" onclose={close} role="dialog" aria-label={label}>
    <div class="flex h-16 shrink-0 items-center gap-2 px-6 text-fg-3 shadow-[inset_0_-1px_0_var(--line)]">
      <Icon name="search" size={16} />
      <input
        use:focus
        bind:value={query}
        {onkeydown}
        placeholder={label}
        autocomplete="off"
        aria-label={label}
        class="min-w-0 flex-1 bg-transparent text-heading text-fg outline-none placeholder:text-fg-4"
      />
      <kbd class="studio-kbd">Esc</kbd>
      <span class="hidden pointer-coarse:block"><button class="icon-btn" aria-label="Close search" onclick={close}><Icon name="x" size={16} /></button></span>
    </div>
    <div bind:this={list} class="max-h-[400px] min-h-0 flex-1 overflow-y-auto p-2" role="listbox" aria-label={label}>
      {#if !hits.length}
        <div class="px-4 py-6 text-center text-body text-fg-3">No matching bots or groups</div>
      {/if}
      {#each hits as e, i (e.id)}
        {@const [a, m, b] = parts(e.name)}
        <button
          role="option"
          aria-selected={i === sel}
          class="flex h-10 pointer-coarse:h-11 w-full items-center gap-2 rounded-md px-2 text-left {i === sel ? 'bg-wash text-fg' : 'text-fg-2'}"
          onpointermove={(ev) => hover(ev, i)}
          onclick={() => pick(e)}
        >
          {#if 'members' in e}
            <GroupAvatar ids={e.members} />
          {:else}
            <BotAvatar bot={e} size={24} presence={app.presence[e.id]} />
          {/if}
          <span class="min-w-0 flex-1 truncate">{a}{#if m}<mark class="bg-transparent font-semibold text-fg">{m}</mark>{/if}{b}</span>
          {#if 'members' in e}<span class="text-caption text-fg-3">Group</span>{/if}
        </button>
      {/each}
    </div>
    <div class="flex gap-4 px-6 py-2 text-caption text-fg-3 shadow-[inset_0_1px_0_var(--line)]" data-kbd-hints>
      <span class="inline-flex items-center gap-1"><kbd class="studio-kbd">↑↓</kbd>Move</span>
      <span class="inline-flex items-center gap-1"><kbd class="studio-kbd">↵</kbd>Open</span>
      <span class="inline-flex items-center gap-1"><kbd class="studio-kbd">{shortcut('K')}</kbd>Search</span>
    </div>
</Modal>
