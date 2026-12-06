<script lang="ts">
  // Search: a modal over everything, opened from the sidebar or Ctrl K (Cmd K). Empty, it lists the
  // jobs that need you, then the latest others; typed, the jobs whose title matches, best first,
  // with the match in bold.
  import { NEED_LABELS, glyphOf, openEntry, sections, type Entry } from '@/lib/chats.svelte'
  import { fade, pop } from '@/lib/motion'
  import { shortcut } from '@/lib/keys'
  import { dimsBar } from '@/lib/theme.svelte'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
  import StatusGlyph from './StatusGlyph.svelte'

  let query = $state('')
  let sel = $state(0)
  let list: HTMLDivElement | undefined = $state()

  const q = $derived(query.trim().toLowerCase())
  /** Jobs that need you first, then the rest by recency; each with what it shows on the right. */
  const ranked = $derived.by(() => {
    const parts = sections()
    const first = new Set(parts.main)
    const working = new Set(parts.working)
    const settled = new Set(parts.settled)
    const rest = [...parts.pinned.filter((e) => !first.has(e)), ...parts.working, ...parts.settled].sort((a, b) => b.job.updatedAt - a.job.updatedAt)
    // A job with a status glyph shows the glyph, its words in the tooltip (and "New" beside the
    // blue dot); the rest say what they are.
    const label = (e: Entry) => {
      const need = parts.needs.get(e.key)
      const glyph = glyphOf(need, e.job.id)
      if (glyph && glyph.glyph !== 'unread') return { glyph, text: '' }
      return { glyph, text: need ? NEED_LABELS[need] : working.has(e) ? 'Working' : e.session.pinnedAt != null ? 'Pinned' : e.job.status === 'done' ? 'Finished' : settled.has(e) ? 'Settled' : 'Recent' }
    }
    return { list: [...parts.main, ...rest], label }
  })
  const hits = $derived.by(() => {
    const all = ranked.list
    if (!q) return all.slice(0, 6)
    return all
      .filter((e) => e.title.toLowerCase().includes(q))
      .sort((a, b) => a.title.toLowerCase().indexOf(q) - b.title.toLowerCase().indexOf(q))
  })
  $effect(() => {
    void q
    sel = 0
  })

  const close = () => (app.findOpen = false)
  const pick = (e: Entry | undefined) => {
    if (!e) return
    close()
    void openEntry(e)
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

<div class="fixed inset-0 z-[55] flex items-start justify-center px-6 pt-24" role="dialog" aria-modal="true" aria-label="Search jobs">
  <button use:dimsBar class="absolute inset-0 bg-scrim backdrop-blur-[4px]" aria-label="Close search" tabindex="-1" transition:fade={{ duration: 200 }} onclick={close}></button>
  <div class="glass-strong relative w-[min(640px,100%)] overflow-hidden rounded-2xl" transition:pop={{ duration: 220 }}>
    <div class="flex h-16 items-center gap-2 px-6 text-fg-3 shadow-[inset_0_-1px_0_var(--line)]">
      <Icon name="search" size={16} />
      <input
        use:focus
        bind:value={query}
        {onkeydown}
        placeholder="Search jobs"
        autocomplete="off"
        aria-label="Search jobs"
        class="min-w-0 flex-1 bg-transparent text-heading text-fg outline-none placeholder:text-fg-4"
      />
      <kbd class="studio-kbd">Esc</kbd>
    </div>
    <div bind:this={list} class="max-h-[min(400px,56vh)] overflow-y-auto p-2" role="listbox" aria-label="Jobs">
      {#if hits.length > 0}
        <span class="t-label block p-2">{q ? 'Jobs' : 'Recent'}</span>
      {:else}
        <div class="px-4 py-6 text-center text-body text-fg-3">{q ? 'No job matches.' : 'Your jobs will show up here.'}</div>
      {/if}
      {#each hits as e, i (e.key)}
        {@const [a, m, b] = parts(e.title)}
        {@const status = ranked.label(e)}
        <button
          role="option"
          aria-selected={i === sel}
          class="flex h-10 w-full items-center gap-2 rounded-md px-2 text-left {i === sel ? 'bg-wash text-fg' : 'text-fg-2'}"
          onpointermove={(ev) => hover(ev, i)}
          onclick={() => pick(e)}
        >
          <Icon name={e.draft ? 'pen' : e.session.forkedFromSessionId ? 'branch' : 'chat'} size={16} class="shrink-0 {e.draft ? 'text-blue' : 'text-fg-3'}" />
          <span class="min-w-0 flex-1 truncate">{a}{#if m}<mark class="bg-transparent font-semibold text-fg">{m}</mark>{/if}{b}</span>
          <span class="flex shrink-0 items-center gap-2">
            {#if status.glyph}<StatusGlyph glyph={status.glyph.glyph} label={status.glyph.label} />{/if}
            {#if status.text}<span class="text-caption text-fg-3">{status.text}</span>{/if}
          </span>
        </button>
      {/each}
    </div>
    <div class="flex gap-4 px-6 py-2 text-caption text-fg-3 shadow-[inset_0_1px_0_var(--line)]" data-kbd-hints>
      <span class="inline-flex items-center gap-1"><kbd class="studio-kbd">↑↓</kbd>Move</span>
      <span class="inline-flex items-center gap-1"><kbd class="studio-kbd">↵</kbd>Open</span>
      <span class="inline-flex items-center gap-1"><kbd class="studio-kbd">{shortcut('K')}</kbd>Search</span>
    </div>
  </div>
</div>
