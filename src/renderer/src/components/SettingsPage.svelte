<script lang="ts">
  import { tip } from '@/lib/tooltip'
  import { onDestroy, onMount, tick } from 'svelte'
  import type { MemoryRecord, MemoryRevision, MemoryRun, MemoryVersion, MemoryWriter, ReconcilerRun, Settings, UpdateState } from '@shared/types'
  import { shortcut } from '@/lib/keys'
  import { modelName } from '@shared/models'
  import { BACKGROUNDS, CODE_FONTS, READING_FONTS, READING_SIZES, UI_FONTS, appearance, type FontOption, type ReadingSize } from '@/lib/appearance.svelte'
  import { fade, pop } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { debounced } from '@/lib/debounce'
  import { focusSelect } from '@/lib/focus'
  import { dimsBar, theme, type ThemePref } from '@/lib/theme.svelte'
  import { confirmRestart } from '@/lib/confirm.svelte'
  import SkillsSettings from './SkillsSettings.svelte'
  import SecretsSettings from './SecretsSettings.svelte'
  import RemoteSettings from './RemoteSettings.svelte'
  import Icon, { type IconName } from './Icon.svelte'
  import ModelPicker from './ModelPicker.svelte'
  import Segmented from './Segmented.svelte'
  import UsageSettings from './UsageSettings.svelte'
  import { meter } from '@/lib/meter.svelte'
  import BotsSettings from './BotsSettings.svelte'
  import McpSettings from './McpSettings.svelte'
  import ScheduleSettings from './ScheduleSettings.svelte'
  import BotAvatar from './BotAvatar.svelte'
  import Mascot from './Mascot.svelte'
  import { takeSettingsTab } from '@/lib/settingsNav'
  import logo from '@/assets/logo.png'

  let form = $state<Settings>({ ...app.settings!.settings })
  let keys = $state({ openaiKey: '', elevenLabsKey: '' })
  let status = $state<'idle' | 'saving' | 'saved'>('idle')
  let scroller: HTMLDivElement | undefined = $state()
  /** The page has scrolled under Close: the button gets a glass backing so it reads over what passes. */
  let scrolled = $state(false)

  // One tab at a time, picked from the list on the left. Missing the API key it needs, the account comes first.
  type Tab = 'bots' | 'skills' | 'scheduled' | 'connections' | 'secrets' | 'model' | 'memory' | 'voice' | 'account' | 'usage' | 'appearance' | 'devices' | 'about'
  const tabs: Array<{ id: Tab; label: string; icon: IconName; keywords: string }> = [
    { id: 'account', label: 'Account', icon: 'key', keywords: 'sign in login chatgpt api key openai elevenlabs delete all data reset factory erase' },
    { id: 'usage', label: 'Usage', icon: 'gauge', keywords: 'limits plan cost tokens' },
    { id: 'bots', label: 'Bots', icon: 'members', keywords: 'name avatar doodle primary model effort instructions tools rules permissions' },
    { id: 'skills', label: 'Skills', icon: 'record', keywords: 'templates record steps' },
    { id: 'scheduled', label: 'Scheduled', icon: 'clock', keywords: 'automation tasks reminders' },
    { id: 'connections', label: 'Connections', icon: 'plug', keywords: 'mcp servers integrations' },
    { id: 'secrets', label: 'Secrets', icon: 'lock', keywords: 'passwords credentials' },
    { id: 'model', label: 'Model', icon: 'sparkle', keywords: 'small summaries artifacts' },
    { id: 'memory', label: 'Memory', icon: 'brain', keywords: 'history facts lessons review' },
    { id: 'voice', label: 'Voice', icon: 'mic', keywords: 'microphone speech language transcription' },
    { id: 'appearance', label: 'Appearance', icon: 'sun', keywords: 'theme light dark wallpaper landscape background fonts reading size pin keep on top' },
    { id: 'devices', label: 'Devices', icon: 'monitor', keywords: 'remote access phone pairing' },
    { id: 'about', label: 'About', icon: 'info', keywords: 'version updates' }
  ]
  // Filter only the navigation so an unfinished edit stays open while searching.
  const groups: Array<{ label: string; ids: Tab[] }> = [
    { label: 'Personal', ids: ['account', 'usage', 'appearance', 'voice'] },
    { label: 'Workspace', ids: ['bots', 'skills', 'scheduled', 'model', 'memory'] },
    { label: 'System', ids: ['connections', 'secrets', 'devices', 'about'] }
  ]
  const tabOf = (id: Tab) => tabs.find((t) => t.id === id)!
  let search = $state('')
  const query = $derived(search.trim().toLowerCase())
  const matches = $derived(groups.map((group) => ({
    label: group.label,
    items: group.ids.map(tabOf).filter((t) => `${t.label} ${t.keywords}`.toLowerCase().includes(query))
  })).filter((group) => group.items.length))
  const requestedTab = takeSettingsTab()
  const asked = tabs.find((t) => t.id === requestedTab)?.id
  const metered = !asked && meter.takeTab()
  let tab = $state<Tab>(asked ?? (metered ? 'usage' : (app.settings!.settings.auth === 'apiKey' ? !app.settings!.hasOpenAIKey : !app.settings!.chatgpt) ? 'account' : 'bots'))
  // On a phone the list of sections is a page of its own: picking one opens it, Back returns.
  let listing = $state(app.narrow && !asked && !metered)
  const show = (id: Tab) => {
    tab = id
    search = ''
    listing = false
    // While the list is showing the pane is display:none, and cannot be scrolled.
    void tick().then(() => scroller?.scrollTo({ top: 0 }))
  }
  const searchKey = async (e: KeyboardEvent) => {
    if (e.isComposing) return
    if (e.key === 'Escape' && search) {
      e.preventDefault()
      search = ''
    } else if (e.key === 'Enter' && query) {
      const results = matches.flatMap((group) => group.items)
      const first = results.find((t) => t.label.toLowerCase().startsWith(query)) ?? results[0]
      if (!first) return
      show(first.id)
      await tick()
      scroller?.focus()
    }
  }

  // Plain settings save on their own, shortly after the last change.
  const save = debounced(450)
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  let first = true
  $effect(() => {
    const snapshot = $state.snapshot(form)
    if (first) {
      first = false
      return
    }
    save.set(() => void persist(snapshot))
  })

  /**
   * Saves what this page changed, and only that: Settings may be open on another device too
   * (Settings › Devices), and the whole form would put back what was changed there meanwhile.
   */
  let saved = { ...app.settings!.settings }
  const persist = async (settings: Settings) => {
    const changed = Object.fromEntries(Object.entries(settings).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k as keyof Settings]))) as Partial<Settings>
    if (Object.keys(changed).length === 0) return
    status = 'saving'
    const view = await app.attempt(() => window.api.settings.update({ settings: changed }))
    if (!view) return void (status = 'idle')
    // What this page now knows it saved (a key changed elsewhere stays out of its next save).
    saved = { ...saved, ...changed }
    app.settings = view
    status = 'saved'
    clearTimeout(savedTimer)
    savedTimer = setTimeout(() => (status = 'idle'), 1600)
  }

  // Leaving mid-debounce still saves.
  onDestroy(save.flush)

  type KeyId = 'openaiKey' | 'elevenLabsKey'
  const keyRows = $derived([
    {
      id: 'openaiKey' as const,
      label: 'OpenAI',
      has: app.settings!.hasOpenAIKey,
      link: 'https://platform.openai.com/api-keys',
      hint: 'sk-…',
      use: form.auth === 'apiKey' ? 'Chat replies, titles, memory and voice input.' : "Voice input, if your sign-in can't transcribe it (optional)."
    },
    {
      id: 'elevenLabsKey' as const,
      label: 'ElevenLabs',
      has: app.settings!.hasElevenLabsKey,
      link: 'https://elevenlabs.io/app/settings/api-keys',
      hint: 'Paste your key',
      use: form.sttProvider === 'elevenlabs' ? 'Voice input and video transcripts.' : 'Video transcripts, and voice input as a fallback.'
    }
  ])

  const saveKey = async (id: KeyId) => {
    const value = keys[id].trim()
    if (!value) return
    const view = await app.attempt(() => window.api.settings.update({ [id]: value }))
    if (!view) return
    app.settings = view
    keys[id] = ''
    app.toast(`${id === 'openaiKey' ? 'OpenAI' : 'ElevenLabs'} key saved`, 'info')
  }

  let resetting = $state(false)
  const reset = async () => {
    resetting = true
    await app.attempt(() => window.api.settings.deleteAllData())
    resetting = false
  }

  // Sign in with ChatGPT: the browser opens OpenAI's page; the call ends once the user is back.
  let signingIn = $state(false)
  const signIn = async () => {
    signingIn = true
    try {
      const view = await app.attempt(() => window.api.chatgpt.signIn())
      if (view) {
        app.settings = view
        app.toast('Signed in with ChatGPT', 'info')
      }
    } finally {
      signingIn = false
    }
  }
  const signOut = async () => {
    const view = await app.attempt(() => window.api.chatgpt.signOut())
    if (view) app.settings = view
  }

  const clearKey = async (id: KeyId) => {
    const view = await app.attempt(() => window.api.settings.update({ [id]: '' }))
    if (view) app.settings = view
  }

  const close = () => (app.page = 'chat')

  // Memory: what the app has learned, as records edited in place. Every change is a new version.
  onMount(() => void app.loadMemory())
  // Bots and Connections both show the MCP servers.
  onMount(() => void app.loadMcp())
  let newFact = $state('')
  let editing = $state<number | null>(null)
  let editDraft = $state('')
  let confirmForget = $state(false)
  let showHistory = $state(false)
  // "Why does Tomo think this?": one record's versions, each with where it came from.
  let why = $state<number | null>(null)
  let versions = $state<MemoryVersion[] | null>(null)
  let confirmPurge = $state<number | null>(null)

  const loadVersions = async (id: number) => {
    const list = await app.attempt(() => window.api.memory.versions(id))
    if (why === id && list) versions = list
  }

  const toggleWhy = (id: number) => {
    if (why === id) return void (why = null)
    why = id
    versions = null
    void loadVersions(id)
  }

  const purge = async (id: number) => {
    confirmPurge = null
    if (why === id) why = null
    if (await app.editMemory(() => window.api.memory.purge(id))) app.toast('Deleted it and its history', 'info')
  }

  // [[Links]] read as the names they are.
  const plain = (text: string) => text.replace(/\[\[([^[\]\n]{1,80})\]\]/g, '$1')

  const WRITERS: Record<MemoryWriter, string> = {
    extractor: 'Learned',
    reconciler: 'Tidied up in the daily review',
    user: 'Written by you',
    bot: 'Saved by Tomo when asked',
    archiver: 'Summed up when a job ended'
  }

  const addFact = async () => {
    const fact = newFact.trim()
    if (fact && (await app.editMemory(() => window.api.memory.add(fact)))) newFact = ''
  }

  const saveEdit = async () => {
    const id = editing
    editing = null
    if (id !== null && editDraft.trim() && (await app.editMemory(() => window.api.memory.edit(id, editDraft.trim()))) && why === id) void loadVersions(id)
  }

  const forget = async () => {
    confirmForget = false
    await app.editMemory(() => window.api.memory.clear())
  }

  const restore = async (rev: number) => {
    if (await app.editMemory(() => window.api.memory.restore(rev))) app.toast(`Restored memory to version ${rev}`, 'info')
  }

  const KINDS: Record<MemoryRevision['kind'], string> = {
    learned: 'Learned from a chat',
    edited: 'Edited by you',
    restored: 'Restored',
    cleared: 'Forgot everything',
    purged: 'Deleted a record and its history',
    noted: 'Job note',
    archived: 'Archived a job',
    reconciled: 'Daily review'
  }

  // The daily review (the reconciler): when it last ran, the revision it wrote, and Run now.
  let reviewing = $state(false)
  const lastReview = $derived(app.memory?.reconciler.lastRun ?? null)
  const reviewRevision = $derived.by(() => {
    const rev = lastReview?.rev ?? null
    return rev === null ? null : (app.memory?.revisions.find((r) => r.rev === rev) ?? null)
  })
  const runReview = async () => {
    reviewing = true
    const ok = await app.editMemory(() => window.api.memory.reconcile())
    reviewing = false
    const run = app.memory?.reconciler.lastRun
    if (ok && run) app.toast(run.outcome === 'changed' ? `The review made ${run.changes.length} change${run.changes.length === 1 ? '' : 's'}` : REVIEW[run.outcome](run), 'info')
  }
  const jobsRead = (n: number) => `${n} finished job${n === 1 ? '' : 's'}`
  const REVIEW: Record<ReconcilerRun['outcome'], (r: ReconcilerRun) => string> = {
    running: () => 'Reviewing now…',
    changed: (r) => `Read ${jobsRead(r.jobs)} and made ${r.changes.length} change${r.changes.length === 1 ? '' : 's'}.`,
    nothing: (r) => (r.jobs === 0 ? 'No finished jobs to read.' : `Read ${jobsRead(r.jobs)}; nothing needed changing.`),
    unreadable: (r) => `${r.model ? modelName(r.model) : 'The model'} didn't reply with the JSON the review needs.`,
    error: (r) => `Failed: ${r.detail ?? 'unknown error'}`
  }

  const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

  const OUTCOMES: Record<MemoryRun['outcome'], (r: MemoryRun) => string> = {
    skipped: () => "Skipped before the model: it doesn't say anything about you.",
    nothing: (r) => `${modelName(r.model!)} found nothing to keep.`,
    saved: (r) => `${modelName(r.model!)} updated memory.`,
    unreadable: (r) => `${modelName(r.model!)} didn't reply with the JSON memory needs.`,
    error: (r) => `${modelName(r.model!)} failed.`
  }

  // Focus moves into the dialog on open, so Tab starts inside it.
  const focusSelf = (el: HTMLElement) => el.focus()

  const field =
    'h-10 w-[200px] shrink-0 rounded-md bg-card px-4 text-body font-medium shadow-[inset_0_0_0_1px_var(--line)] outline-none transition-shadow placeholder:text-fg-4 placeholder:font-normal focus:shadow-[inset_0_0_0_1px_var(--line-2)]'

  const auths = [
    { id: 'login', label: 'ChatGPT', hint: '' },
    { id: 'apiKey', label: 'API key', hint: '' }
  ]
  const sttProviders = [
    { id: 'openai', label: 'OpenAI' },
    { id: 'elevenlabs', label: 'ElevenLabs' }
  ]

  const themes = [
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
    { id: 'system', label: 'System' }
  ]

  // Settings › About: check, download or restart into an update (the sidebar's row does the same).
  const updateAction = async (call: () => Promise<UpdateState>) => {
    const next = await app.attempt(call)
    if (next) app.update = next
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault()
      close()
    }
  }}
/>

{#snippet toggle(on: boolean, label: string, set: () => void)}
  <button type="button" role="switch" aria-checked={on} aria-label={label} class="switch" onclick={set}></button>
{/snippet}

{#snippet whyPanel()}
    <div class="mt-2 rounded-md bg-canvas px-4 py-2 shadow-[inset_0_0_0_1px_var(--line)]" transition:fade={{ duration: 120 }}>
      <div class="mono-label mb-2">Why Tomo thinks this</div>
      {#if !versions}
        <div class="text-fg-3">Loading…</div>
      {:else}
        <ol class="flex flex-col gap-2">
          {#each versions as v (v.id)}
            <li>
              <div class="flex flex-wrap items-baseline gap-x-2 text-caption text-fg-3">
                <span class="font-label text-fg-4">{when(v.createdAt)}</span>
                <span>
                  {WRITERS[v.writer]}{#if v.sourceSessionId}{' '}{v.writer === 'user' ? 'from' : 'in'}
                    {#if v.sourceTitle}{v.sourceTitle}{:else}a job that has since been deleted{/if}{:else if v.sourceJobId}{' '}on a job that has since been deleted{/if}
                </span>
                {#if v.removedRev === null}<span class="mono-label ml-auto">Current</span>{/if}
              </div>
              <div class={v.removedRev === null ? 'text-fg-2' : 'text-fg-3 line-through decoration-fg-4'}>{plain(v.body)}</div>
            </li>
          {/each}
        </ol>
      {/if}
    </div>
{/snippet}

{#snippet recordActions(r: MemoryRecord, editable: boolean)}
  {#if confirmPurge === r.id}
    <span class="flex max-w-full flex-wrap items-center justify-end gap-2" in:fade={{ duration: 120 }}>
      <span class="text-fg-2">Delete it and its history for good?</span>
      <button class="btn quiet sm" onclick={() => (confirmPurge = null)}>Keep</button>
      <button class="btn danger sm" onclick={() => purge(r.id)}>Delete</button>
    </span>
  {:else}
    <span class="mono-label shrink-0 !text-fg-4">{r.type}</span>
    <span class="flex shrink-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 {why === r.id ? '' : 'opacity-0'}">
      {#if editable}<button class="icon-btn xs" use:tip={'Edit'} onclick={() => ((editing = r.id), (editDraft = r.body))}><Icon name="edit" size={16} /></button>{/if}
      <button class="icon-btn xs" use:tip={editable ? 'Why does Tomo think this?' : 'Where did this come from?'} aria-expanded={why === r.id} onclick={() => toggleWhy(r.id)}><Icon name="info" size={16} /></button>
      <button class="icon-btn xs hover:!text-danger" use:tip={'Forget this for good'} onclick={() => (confirmPurge = r.id)}><Icon name="trash" size={16} /></button>
    </span>
  {/if}
{/snippet}

{#snippet changes(added: string[], removed: string[], pad: string)}
  {#each added as fact, j (j)}<div class="{pad}text-fg-2"><span class="text-fg-3">+</span> {fact}</div>{/each}
  {#each removed as fact, j (j)}<div class="{pad}text-fg-3 line-through decoration-fg-4">{fact}</div>{/each}
{/snippet}

{#snippet playbookRow(r: MemoryRecord)}
  <li class="fact group !block">
    <div class="fact-row flex min-h-8 items-center gap-2 pl-8">
      <span class="min-w-0 flex-1">
        <span class="text-fg">{#if r.title}<span class="text-fg-3">{r.title}:</span>{' '}{/if}{plain(r.body)}</span>
      </span>
      {@render recordActions(r, false)}
    </div>
    {#if why === r.id}<div class="pl-8">{@render whyPanel()}</div>{/if}
  </li>
{/snippet}

{#snippet fontPicker(options: FontOption[], value: string, set: (id: string) => void, sample: string)}
  <div class="font-options mt-4 grid grid-cols-3 gap-2" role="radiogroup">
    {#each options as f (f.id)}
      <button
        role="radio"
        aria-checked={value === f.id}
        class="flex flex-col items-start gap-1 rounded-md bg-card px-4 py-2 text-left transition-shadow duration-150 {value === f.id
          ? 'shadow-[inset_0_0_0_1.5px_var(--solid)]'
          : 'shadow-[inset_0_0_0_1px_var(--line)] hover:shadow-[inset_0_0_0_1px_var(--line-2)]'}"
        onclick={() => set(f.id)}
      >
        <span class="text-title text-fg" style="font-family: {f.stack}">{sample}</span>
        <span class="text-caption text-fg-3">{f.label}</span>
      </button>
    {/each}
  </div>
{/snippet}

<!-- Clear of the app bar, where the window's own buttons are. -->
<div class="settings-wrap fixed inset-0 z-50 grid place-items-center p-6 pt-[var(--card-top)] max-sm:p-0" role="dialog" aria-modal="true" aria-label="Settings" data-listing={listing || undefined}>
  <button use:dimsBar class="absolute inset-0 bg-indigo-950/15 backdrop-blur-[5px] dark:bg-slate-950/35" aria-label="Close settings" transition:fade={{ duration: 150 }} onclick={close}></button>
  <section
    use:focusSelf
    tabindex="-1"
    class="settings-card relative flex h-[min(748px,calc(var(--vvh,100vh)-var(--card-top)-24px))] w-[min(992px,calc(100vw-48px))] overflow-hidden rounded-2xl outline-none max-sm:h-full max-sm:w-full max-sm:rounded-none max-sm:pt-[var(--safe-t)]"
    transition:pop={{ duration: 170 }}
  >
    <nav style:--scene={`url("${appearance.background.preview[theme.resolved]}")`} class="settings-nav flex w-[clamp(192px,24vw,244px)] shrink-0 flex-col px-3 pt-6" aria-label="Settings sections">
      <div class="mb-4 flex items-center justify-between px-2">
        <h2 class="t-title flex items-center gap-2"><Mascot size={32} />Settings</h2>
        <button class="icon-btn sm:!hidden" aria-label="Close settings" onclick={close}><Icon name="x" size={16} /></button>
      </div>
      <label class="settings-search flex h-9 shrink-0 items-center gap-2 rounded-xl px-3 text-fg-3">
        <Icon name="search" size={16} />
        <input
          type="search" aria-label="Search settings" placeholder="Search settings" bind:value={search}
          class="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-3"
          onkeydown={searchKey}
        />
      </label>
      <div class="mt-2 min-h-0 overflow-y-auto overscroll-contain pb-[calc(24px+var(--safe-b))]">
        {#each matches as g (g.label)}
          <div class="flex flex-col pt-3" role="group" aria-label={g.label}>
            <div class="t-label px-3 pb-1" aria-hidden="true">{g.label}</div>
            {#each g.items as t (t.id)}
              <button
                aria-current={tab === t.id ? 'page' : undefined}
                class="settings-link flex h-9 w-full items-center gap-3 rounded-xl px-3 text-left text-fg-2 transition-colors hover:bg-wash max-sm:h-11"
                onclick={() => show(t.id)}
              >
                <Icon name={t.icon} size={17} />
                {t.label}
                <Icon name="chevronRight" size={16} class="ml-auto text-fg-4 sm:hidden" />
              </button>
            {/each}
          </div>
        {:else}
          <p role="status" class="px-3 pt-5 text-fg-3">No matching settings</p>
        {/each}
      </div>
    </nav>

    <div class="settings-body relative min-w-0 flex-1">
      <!-- On a phone, a header strip under Back and Close once the page scrolls under them. -->
      <div class="pointer-events-none absolute inset-x-0 top-0 z-[5] h-14 bg-[var(--glass-bg-strong)] shadow-[inset_0_-1px_0_var(--line)] backdrop-blur-xl transition-opacity duration-200 sm:hidden {scrolled ? 'opacity-100' : 'opacity-0'}" aria-hidden="true"></div>
      <!-- On a phone, back to the list of sections. -->
      <button class="btn quiet sm absolute top-3 left-2 z-10 sm:!hidden" data-settings-back onclick={() => (listing = true)}>
        <Icon name="chevronLeft" size={16} />Settings
      </button>
      <!-- Outside the scroller, so Close stays put while the page scrolls under it. -->
      <div class="absolute top-6 right-6 z-10 flex items-center gap-2 max-sm:top-3 max-sm:right-3" data-settings-close>
        <span class="text-caption text-fg-3" aria-live="polite">
          {#if status === 'saving'}<span in:fade>Saving…</span>{:else if status === 'saved'}<span class="flex items-center gap-1" in:fade><Icon name="check" size={16} /> Saved</span>{/if}
        </span>
        <button class="icon-btn transition-shadow {scrolled && !app.narrow ? 'glass-float' : ''}" use:tip={{ text: 'Close', kbd: 'Esc' }} aria-label="Close settings" onclick={close}>
          <Icon name="x" size={16} />
        </button>
      </div>

    <div bind:this={scroller} tabindex="-1" class="settings-pane relative h-full overflow-y-auto px-[clamp(20px,3vw,40px)] pt-8 pb-12 text-body outline-none max-sm:px-4 max-sm:pt-16 max-sm:pb-[calc(48px+var(--safe-b))]" data-settings-scroller onscroll={() => (scrolled = (scroller?.scrollTop ?? 0) > 8)}>
      {#if tab === 'account'}
        <section id="settings-account">
          <header class="pane-head">
            <h3 class="t-title">Account</h3>
            <p>Choose how Tomo connects to OpenAI.</p>
          </header>
          <div class="group-card">
            <div class="srow">
              <div class="l">
                <b>Sign in with</b>
                <span>
                  {#if form.auth === 'login'}
                    Replies use your ChatGPT plan. ChatGPT Settings › Usage shows how much is left.
                  {:else}
                    Billed to your OpenAI Platform account. The OPENAI_API_KEY environment variable also works.
                  {/if}
                </span>
              </div>
              <Segmented options={auths} value={form.auth} onpick={(v) => (form.auth = v as Settings['auth'])} />
            </div>
            {#if form.auth === 'login'}
              <div class="srow" data-chatgpt>
                <div class="l">
                  <b>ChatGPT</b>
                  <span>
                    {#if app.settings?.chatgpt}
                      Signed in{app.settings.chatgpt.email ? ` as ${app.settings.chatgpt.email}` : ''}{app.settings.chatgpt.plan ? ` (${app.settings.chatgpt.plan})` : ''}.
                    {:else if signingIn}
                      Finish signing in in your browser.
                    {:else}
                      Not signed in.
                    {/if}
                  </span>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  {#if app.settings?.chatgpt}
                    <button class="btn quiet hover:!text-danger" onclick={signOut}>Sign out</button>
                  {:else if signingIn}
                    <button class="btn quiet" onclick={() => void window.api.chatgpt.cancel()}>Cancel</button>
                  {:else}
                    <button class="btn solid" onclick={signIn}>Continue with ChatGPT</button>
                  {/if}
                </div>
              </div>
            {/if}
          </div>

          <div class="sec-head"><h4 class="t-heading">API keys</h4></div>
          <p class="sec-desc">Encrypted with your operating system's keychain and stored on this device only.</p>
          <div class="group-card">
            {#each keyRows as k (k.id)}
              <div class="srow">
                <div class="l">
                  <b>{k.label} key</b>
                  <span>
                    For {k.use.replace(/\.$/, '').toLowerCase()}.
                    <a href={k.link} target="_blank" rel="noreferrer" class="inline-flex items-center gap-1 text-fg-2 hover:text-fg">Get a key <Icon name="external" size={12} /></a>
                  </span>
                </div>
                <div class="flex w-full max-w-[320px] items-center gap-2">
                  <label class="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl bg-card px-3 shadow-[inset_0_0_0_1px_var(--line)] focus-within:shadow-[inset_0_0_0_1px_var(--accent)]">
                    <input
                      type="password"
                      bind:value={keys[k.id]}
                      aria-label="{k.label} key"
                      placeholder={k.has ? 'Paste to replace' : k.hint}
                      class="min-w-0 flex-1 bg-transparent text-body text-fg-2 outline-none placeholder:text-fg-4"
                      onkeydown={(e) => e.key === 'Enter' && saveKey(k.id)}
                    />
                    {#if k.has && !keys[k.id].trim()}<span class="shrink-0 text-caption font-medium text-ok">Saved</span>{/if}
                  </label>
                  {#if keys[k.id].trim()}
                    <button class="btn solid" in:fade={{ duration: 120 }} onclick={() => saveKey(k.id)}>Save</button>
                  {:else if k.has}
                    <button class="btn quiet hover:!text-danger" onclick={() => clearKey(k.id)}>Remove</button>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
          {#if !window.api.remote.here}
            <div class="sec-head"><h4 class="t-heading">Reset Tomo</h4></div>
            <div class="group-card">
              <div class="srow">
                <div class="l">
                  <b>Start fresh</b>
                  <span>Erase all local data, including chats, memories, bots, instructions and saved keys. Tomo will restart.</span>
                </div>
                <button class="btn danger shrink-0" disabled={resetting} onclick={reset}>Delete all data</button>
              </div>
            </div>
          {/if}
        </section>
      {/if}

      {#if tab === 'usage'}
        <UsageSettings />
      {/if}

      {#if tab === 'bots'}
        <BotsSettings onstatus={(s) => (status = s)} onconnections={() => show('connections')} />
      {/if}

      {#if tab === 'skills'}
        <SkillsSettings />
      {/if}

      {#if tab === 'scheduled'}
        <ScheduleSettings />
      {/if}

      {#if tab === 'connections'}
        <McpSettings />
      {/if}

      {#if tab === 'secrets'}
        <SecretsSettings />
      {/if}

      {#if tab === 'model'}
        <section id="settings-model">
          <header class="pane-head">
            <h3 class="t-title">Model</h3>
            <p>Manage summaries and interactive replies. Choose each bot’s default model in Bots.</p>
          </header>
          <div class="group-card">
            <div class="srow">
              <div class="l"><b>Small model</b><span>Writes short summaries of conversations. Choose None to turn summaries off.</span></div>
              <div class="w-[200px] shrink-0"><ModelPicker block value={form.titleModel} onchange={(id) => (form.titleModel = id)} noneLabel="None" /></div>
            </div>
            <div class="srow">
              <div class="l"><b>Interactive artifacts</b><span>The model can build small HTML apps that run in the side panel</span></div>
              {@render toggle(form.artifactsEnabled, 'Interactive artifacts', () => (form.artifactsEnabled = !form.artifactsEnabled))}
            </div>
          </div>
        </section>
      {/if}

      {#if tab === 'memory'}
        <section id="settings-memory">
          <header class="pane-head">
            <h3 class="t-title">Memory</h3>
            <p>
              A model reads each message you send for lasting facts about you, like your name, work or how you like answers, and keeps them on this device. Each new chat starts with them.
              Passwords, keys and account numbers are never kept. Every change is versioned, and forgetting a fact deletes it and its history for good.
            </p>
          </header>
          <div class="group-card !mb-4">
            <div class="srow">
              <div class="l">
                <b>Memory model</b>
                <span>{form.memoryModel ? "Messages that don't talk about you are skipped first, for free." : 'Nothing is learned, and chats start without the facts below.'}</span>
              </div>
              <div class="w-[200px] shrink-0"><ModelPicker block value={form.memoryModel} onchange={(id) => (form.memoryModel = id)} noneLabel="None: memory off" /></div>
            </div>
            {#if app.memory?.lastRun}
              {@const r = app.memory.lastRun}
              <div class="srow !block" aria-live="polite">
                <div class="flex flex-wrap items-baseline gap-2">
                  <span class="font-medium text-fg">Last message</span>
                  <span class="min-w-24 flex-1 truncate text-fg-3">“{r.message}”</span>
                  <span class="shrink-0 font-label text-caption text-fg-4">{when(r.at)}</span>
                </div>
                <div class={r.outcome === 'error' || r.outcome === 'unreadable' ? 'text-danger' : 'text-fg-2'}>{OUTCOMES[r.outcome](r)}</div>
                {#if r.detail}<div class="font-mono text-caption break-words text-fg-3">{r.detail}</div>{/if}
                {@render changes(r.added, r.removed, '')}
                {#if r.dropped.length > 0}
                  <div class="text-fg-3">Not kept, because they name things your message didn't mention: {r.dropped.join(' ')}</div>
                {/if}
              </div>
            {/if}
          </div>

          <div class="group-card" id="memory-review">
            <div class="srow">
              <div class="l">
                <b>Daily review</b>
                <span>
                  {#if !form.memoryModel}
                    Off while memory is off.
                  {:else}
                    Once a day, while the app is idle, it reads the jobs you finished and tidies memory: merges repeats into traits, dates corrections, keeps each bot's playbook and prunes what's stale.
                    {#if app.memory && app.memory.reconciler.pending > 0}{jobsRead(app.memory.reconciler.pending)} not read yet.{/if}
                  {/if}
                </span>
              </div>
              <button class="btn shrink-0" disabled={!form.memoryModel || reviewing || app.memory?.reconciler.running} onclick={runReview}>
                {reviewing || app.memory?.reconciler.running ? 'Reviewing…' : 'Run now'}
              </button>
            </div>
            {#if lastReview}
              <div class="srow !block" aria-live="polite">
                <div class="flex flex-wrap items-baseline gap-2">
                  <span class="font-medium text-fg">Last review</span>
                  <span class="min-w-24 flex-1 truncate text-fg-3">{lastReview.trigger === 'manual' ? 'Run from here' : 'Daily, while idle'}{#if lastReview.rev !== null}{' '}· Rev {lastReview.rev}{/if}</span>
                  <span class="shrink-0 font-label text-caption text-fg-4">{when(lastReview.finishedAt ?? lastReview.startedAt)}</span>
                </div>
                <div class={lastReview.outcome === 'error' || lastReview.outcome === 'unreadable' ? 'text-danger' : 'text-fg-2'}>{REVIEW[lastReview.outcome](lastReview)}</div>
                {#if reviewRevision}
                  {@render changes(reviewRevision.added.map(plain), reviewRevision.removed.map(plain), '')}
                {:else}
                  {#each lastReview.changes as change, j (j)}<div class="text-fg-3">{change}</div>{/each}
                {/if}
                {#if lastReview.dropped > 0}
                  <div class="text-fg-3">Left out {lastReview.dropped} proposed change{lastReview.dropped === 1 ? '' : 's'} it couldn't tie to the jobs it read.</div>
                {/if}
              </div>
            {/if}
          </div>

          <div class="sec-head">
            <h4 class="t-heading">What Tomo knows about you</h4>
            {#if app.memory && app.memory.records.length > 0}
              <span class="mono-stat">{app.memory.records.length}</span>
              <span class="end flex items-center gap-2">
                {#if confirmForget}
                  <span class="text-fg-2" in:fade={{ duration: 120 }}>Forget all of it?</span>
                  <button class="btn quiet sm" onclick={() => (confirmForget = false)}>Keep</button>
                  <button class="btn danger sm" onclick={forget}>Forget</button>
                {:else}
                  <button class="btn quiet sm hover:!text-danger" onclick={() => (confirmForget = true)}>Forget everything</button>
                {/if}
              </span>
            {/if}
          </div>
          <ul class="group-card">
            {#each app.memory?.records ?? [] as r (r.id)}
              <li class="fact group !block">
                <div class="fact-row flex min-h-8 items-center gap-2">
                  {#if editing === r.id}
                    <input
                      use:focusSelect
                      bind:value={editDraft}
                      aria-label="Edit fact"
                      class="h-8 min-w-0 flex-1 rounded-md bg-canvas px-2 outline-none"
                      onkeydown={(e) => {
                        if (e.key === 'Enter') void saveEdit()
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          editing = null
                        }
                      }}
                      onblur={saveEdit}
                    />
                  {:else}
                    <span class="min-w-0 flex-1">
                      <span class="text-fg">{plain(r.body)}</span>
                      {#if r.title || r.aliases.length > 0 || r.links.length > 0}
                        <span class="block truncate text-caption text-fg-3">
                          {[r.title, ...r.aliases].filter(Boolean).join(' · ')}{#if r.links.length > 0}{r.title || r.aliases.length > 0 ? ' · ' : ''}Links to {r.links.map((l) => l.title).join(', ')}{/if}
                        </span>
                      {/if}
                    </span>
                    {@render recordActions(r, true)}
                  {/if}
                </div>
                {#if why === r.id}{@render whyPanel()}{/if}
              </li>
            {:else}
              <li class="fact text-fg-3">{app.memory ? 'Nothing yet. Tell it about yourself in any chat, or add a fact below.' : 'Loading…'}</li>
            {/each}
            <li class="fact">
              <Icon name="plus" size={16} class="shrink-0 text-fg-3" />
              <input
                bind:value={newFact}
                aria-label="Add a fact"
                placeholder="Add a fact, e.g. Prefers metric units."
                class="h-8 min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-4"
                onkeydown={(e) => e.key === 'Enter' && addFact()}
              />
              {#if newFact.trim()}<button class="btn solid sm" in:fade={{ duration: 120 }} onclick={addFact}>Add</button>{/if}
            </li>
          </ul>

          {#if app.memory && app.memory.playbooks.length > 0}
            <div class="sec-head">
              <h4 class="t-heading">Playbooks</h4>
              <span class="end text-caption text-fg-4">Written by the daily review only</span>
            </div>
            <ul class="group-card" id="memory-playbooks">
              {#each app.memory.playbooks as p (p.botId)}
                <li class="fact !block" data-playbook={p.botId}>
                  <div class="flex min-h-8 items-center gap-2">
                    <BotAvatar bot={{ name: p.botName, avatar: p.avatar }} size={24} />
                    <span class="font-medium text-fg">{p.botName}</span>
                    <span class="mono-stat">{p.records.length}</span>
                  </div>
                  {#if p.records.length === 0}
                    <div class="pl-8 text-fg-3">No lessons yet. They come from the jobs you finish with {p.botName}, and how you corrected it there.</div>
                  {/if}
                </li>
                {#each p.records as r (r.id)}
                  {@render playbookRow(r)}
                {/each}
              {/each}
            </ul>
          {/if}

          {#if app.memory && app.memory.revisions.length > 0}
            <div class="sec-head">
              <button class="flex items-center gap-2 rounded-md text-fg hover:text-fg-2" aria-expanded={showHistory} onclick={() => (showHistory = !showHistory)}>
                <span class="t-heading">History</span>
                <span class="mono-stat">{app.memory.revisions.length}</span>
                <Icon name="chevronDown" size={16} class="text-fg-3 transition-transform duration-200 {showHistory ? '' : '-rotate-90'}" />
              </button>
            </div>
            {#if showHistory}
              <ol class="group-card" transition:fade={{ duration: 120 }}>
                {#each app.memory.revisions as r, i (r.rev)}
                  <li class="fact !block">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="mono-label w-14 shrink-0 tabular-nums">Rev {r.rev}</span>
                      <span class="min-w-28 flex-1 text-fg-2">{r.note ?? KINDS[r.kind]}</span>
                      <span class="shrink-0 font-label text-caption text-fg-4">{when(r.createdAt)}</span>
                      {#if i > 0}
                        <button class="btn sm" use:tip={'Bring back the facts as they were after this change'} onclick={() => restore(r.rev)}>Restore</button>
                      {:else}
                        <span class="mono-label shrink-0 pr-2">Current</span>
                      {/if}
                    </div>
                    {@render changes(r.added, r.removed, 'pl-16 max-sm:pl-0 ')}
                  </li>
                {/each}
              </ol>
            {/if}
          {/if}
        </section>
      {/if}

      {#if tab === 'voice'}
        <section id="settings-voice">
          <header class="pane-head">
            <h3 class="t-title">Voice</h3>
            <p>
              Click the mic or press {shortcut('M')} to talk. {form.sttProvider === 'elevenlabs' ? 'ElevenLabs Scribe transcribes it.' : `OpenAI transcribes it, on your ${form.auth === 'apiKey' ? 'API key' : 'ChatGPT sign-in'}.`}
            </p>
          </header>
          <div class="group-card">
            <div class="srow">
              <div class="l"><b>Transcribed by</b><span>OpenAI uses the account replies use. Video transcripts always use ElevenLabs</span></div>
              <Segmented
                options={sttProviders}
                value={form.sttProvider}
                onpick={(v) => {
                  if (v === form.sttProvider) return
                  form.sttProvider = v as Settings['sttProvider']
                  // Each provider has its own models: the field starts from the new one's default.
                  form.sttModel = v === 'elevenlabs' ? 'scribe_v2' : 'gpt-4o-transcribe'
                }}
              />
            </div>
            <label class="srow">
              <span class="l"><b>Speech model</b><span>The {form.sttProvider === 'elevenlabs' ? 'ElevenLabs' : 'OpenAI'} model that transcribes your voice</span></span>
              <input bind:value={form.sttModel} class={field} />
            </label>
            <label class="srow">
              <span class="l"><b>Language</b><span>Detect it, or set one for better accuracy</span></span>
              <input bind:value={form.sttLanguage} placeholder="Detect automatically" class={field} />
            </label>
          </div>
        </section>
      {/if}

      {#if tab === 'appearance'}
        <section id="settings-appearance">
          <header class="pane-head">
            <h3 class="t-title">Appearance</h3>
            <p>Customize how Tomo looks on this device.</p>
          </header>
          <div class="group-card">
            <div class="srow">
              <div class="l"><b>Theme</b><span>Each landscape has a day and night view.</span></div>
              <Segmented options={themes} value={theme.pref} onpick={(v) => theme.set(v as ThemePref)} />
            </div>
            <div class="srow !block">
              <fieldset>
                <legend class="font-medium">Background</legend>
                <div class="scene-picker mt-3 grid grid-cols-2 gap-3">
                  {#each BACKGROUNDS as scene (scene.id)}
                    {@const selected = appearance.background.id === scene.id}
                    <label class="relative cursor-pointer text-center text-caption">
                      <input
                        type="radio"
                        name="background"
                        class="peer sr-only"
                        value={scene.id}
                        checked={selected}
                        onchange={() => appearance.set('background', scene.id)}
                      />
                      <img
                        class="mb-2 aspect-[4/3] w-full rounded-xl object-cover transition-shadow peer-checked:ring-2 peer-checked:ring-accent peer-checked:ring-offset-2 peer-checked:ring-offset-canvas peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4"
                        src={scene.preview[theme.resolved]}
                        draggable="false"
                        alt=""
                      />
                      {#if selected}
                        <span class="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full bg-accent text-white shadow-sm">
                          <Icon name="check" size={14} />
                        </span>
                      {/if}
                      <span class={selected ? 'font-medium text-fg' : 'text-fg-3'}>{scene.label}</span>
                    </label>
                  {/each}
                </div>
              </fieldset>
            </div>
            <div class="srow !flex-nowrap">
              <div class="l"><b>Keep on top</b><span>Keep Tomo above other windows.</span></div>
              {@render toggle(form.alwaysOnTop, 'Keep on top', () => (form.alwaysOnTop = !form.alwaysOnTop))}
            </div>
            <div class="srow">
              <div class="l"><b>Reading size</b><span>For replies, in pixels</span></div>
              <Segmented options={READING_SIZES} value={appearance.prefs.size} onpick={(v) => appearance.set('size', v as ReadingSize)} />
            </div>
          </div>

          <div class="sec-head">
            <h4 class="t-heading">Fonts</h4>
            <button class="btn quiet sm end" onclick={() => appearance.resetFonts()}>Reset fonts</button>
          </div>
          <div class="group-card">
            <div class="srow !block">
              <div class="l"><b>Reading font</b><span>For replies</span></div>
              {@render fontPicker(READING_FONTS, appearance.prefs.reading, (id) => appearance.set('reading', id), 'Ag')}
              <p class="prose-chat mt-4 rounded-md bg-canvas px-4 py-2 shadow-[inset_0_0_0_1px_var(--line)]">
                Replies are set like this. A sentence with <em>emphasis</em>, some <strong>weight</strong>, and <code>inline code</code>.
              </p>
            </div>
            <div class="srow !block">
              <div class="l"><b>Interface font</b></div>
              {@render fontPicker(UI_FONTS, appearance.prefs.ui, (id) => appearance.set('ui', id), 'Ag')}
            </div>
            <div class="srow !block">
              <div class="l"><b>Code font</b></div>
              {@render fontPicker(CODE_FONTS, appearance.prefs.code, (id) => appearance.set('code', id), '{ }')}
            </div>
          </div>
        </section>
      {/if}

      {#if tab === 'devices'}
        <RemoteSettings {form} />
      {/if}

      {#if tab === 'about'}
        {@const u = app.update}
        <section id="settings-about">
          <header class="pane-head">
            <h3 class="t-title">About</h3>
          </header>
          <div class="mb-8 flex items-center gap-4">
            <img src={logo} alt="" width="56" height="56" class="size-14 shrink-0 select-none" draggable="false" />
            <p class="text-fg-3">Tomo {u?.current ?? ''}</p>
          </div>
          <div class="group-card">
            <div class="srow">
              <div class="l">
                {#if !u || u.status === 'unsupported'}
                  <b>Development build</b><span>Updates apply to installed versions.</span>
                {:else if u.status === 'available'}
                  <b>{u.next} is available</b><span>You have {u.current}.</span>
                {:else if u.status === 'downloading'}
                  <b>Downloading {u.next}: {u.percent ?? 0}%</b><span>In the background.</span>
                {:else if u.status === 'downloaded' || u.status === 'installing'}
                  <b>{u.next} is ready</b><span>Downloaded in the background. Restart now, or it installs when you quit.</span>
                {:else}
                  <b>{u.status === 'checking' ? 'Checking for updates…' : u.error ? "Couldn't check for updates" : u.checkedAt ? `Tomo ${u.current} is up to date` : `Tomo ${u.current}`}</b>
                  <span>{u.checkedAt ? `Last ${u.error ? 'successful check' : 'checked'} ${when(u.checkedAt)}.` : 'Not checked yet.'} Updates are checked every 30 minutes.</span>
                {/if}
                {#if u?.error}<span class="!mt-1 flex items-start gap-1 !text-danger"><span class="shrink-0"><Icon name="alert" size={16} /></span>{u.error}</span>{/if}
              </div>
              {#if u?.status === 'idle' || u?.status === 'checking'}
                <button class="btn" disabled={u.status === 'checking'} onclick={() => updateAction(window.api.updates.check)}>Check for updates</button>
              {:else if u?.status === 'available'}
                <button class="btn solid" onclick={() => updateAction(window.api.updates.download)}>Download</button>
              {:else if u?.status === 'downloaded' || u?.status === 'installing'}
                <button class="btn solid" disabled={u.status === 'installing'} onclick={async () => (await confirmRestart(u.next)) && updateAction(window.api.updates.install)}>Restart to update</button>
              {/if}
            </div>
            {#if u?.notes && (u.status === 'available' || u.status === 'downloading' || u.status === 'downloaded')}
              <div class="srow !block">
                <div class="l"><b>What's new</b></div>
                <p class="line-clamp-6 text-body whitespace-pre-line text-fg-2">{u.notes}</p>
              </div>
            {/if}
          </div>
        </section>
      {/if}
    </div>
    </div>
  </section>
</div>

<style>
  .settings-card {
    --veil: rgb(247 248 255 / .53);
    --sheet: rgb(251 251 255 / .47);
    --fg: #222136;
    --fg-2: #39374d;
    --fg-3: #59596f;
    --fg-4: #6c6c82;
    --accent: #6655ce;
    --solid: #514698;
    --solid-hover: #443a85;
    --line: rgb(55 49 94 / .1);
    --line-2: rgb(55 49 94 / .25);
    --glass-bg: rgb(255 255 255 / .52);
    --glass-edge: rgb(255 255 255 / .69);
    --glass-ring: rgb(67 52 94 / .07);
    --shadow-sm: 0 2px 6px rgb(45 45 90 / .035);
    color: var(--fg);
    background: var(--veil);
    backdrop-filter: blur(24px) saturate(125%);
    box-shadow: 0 0 0 1px var(--glass-edge), 0 24px 90px -20px rgb(26 19 60 / .32);
  }
  :global([data-theme='dark']) .settings-card {
    --veil: rgb(16 18 38 / .64);
    --sheet: rgb(25 26 48 / .48);
    --fg: #f7f6ff;
    --fg-2: #e0dfef;
    --fg-3: #bbbcd3;
    --fg-4: #a4a4bc;
    --accent: #a699ff;
    --solid: #c2baff;
    --solid-hover: #d2ccff;
    --on-solid: #231e43;
    --line: rgb(203 199 255 / .12);
    --line-2: rgb(203 199 255 / .26);
    --card: #262840;
    --canvas: #1b1d33;
    --glass-bg: rgb(164 166 232 / .09);
    --glass-edge: rgb(240 238 255 / .12);
    --glass-ring: rgb(200 200 255 / .08);
  }
  .settings-wrap {
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  .settings-nav {
    position: relative;
    isolation: isolate;
  }
  .settings-nav::before {
    content: '';
    position: absolute;
    inset: auto 0 0;
    height: min(46%, 300px);
    z-index: -1;
    background: var(--scene) 55% 60% / cover;
    mask-image: linear-gradient(transparent, rgb(0 0 0 / .22) 65%, rgb(0 0 0 / .68));
  }
  .settings-search {
    background: var(--wash);
    box-shadow: inset 0 0 0 1px var(--glass-ring);
  }
  .settings-search:focus-within {
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .settings-link[aria-current] {
    background: color-mix(in srgb, var(--card) 70%, transparent);
    box-shadow: inset 0 1px var(--glass-edge), 0 1px 4px var(--glass-ring);
    color: var(--solid);
    font-weight: 600;
  }
  .settings-link:focus-visible {
    outline-offset: -2px;
  }
  .settings-body {
    background: var(--sheet);
    box-shadow: inset 1px 0 var(--glass-edge);
  }
  .settings-pane {
    container-type: inline-size;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    scroll-padding-top: 60px;
  }
  .settings-pane :global(.group-card) {
    border-radius: 16px;
    margin-bottom: 24px;
  }
  .settings-pane :global(.srow) {
    padding: 16px 20px;
    gap: 12px 20px;
  }
  .settings-pane :global(.l > span) {
    margin-top: 3px;
    font-size: 13px;
    line-height: 18px;
  }
  .settings-pane :global(.pane-head .t-title) {
    font-size: 24px;
    line-height: 32px;
    letter-spacing: -.035em;
    font-weight: 600;
  }
  .settings-pane :global(.seg button[aria-checked='true']) {
    background: var(--card);
    color: var(--solid);
    box-shadow: 0 1px 4px var(--ring);
  }
  .settings-pane :global(.seg.verdicts button.block[aria-checked='true']) {
    color: var(--danger);
  }
  .settings-pane :global(.switch[aria-checked='true']) {
    background: var(--accent);
  }
  .settings-pane :global(.switch[aria-checked='true']::after) {
    background: white;
  }
  :global([data-touch]) .settings-card :global(:is(.btn, .icon-btn, .picker, .seg button, [data-bot-pick], [data-mcp-bot], .settings-link, .settings-search, .fact input)) {
    min-height: 40px;
  }
  :global([data-touch]) .settings-card :global(.icon-btn) {
    min-width: 40px;
  }
  /* Keep the switch compact while making the entire strip around the thumb tappable. */
  :global([data-touch]) .settings-card :global(.switch::before) {
    content: '';
    position: absolute;
    inset: -10px -2px;
  }
  @container (max-width: 520px) {
    .fact-row {
      flex-wrap: wrap;
      justify-content: space-between;
      padding-inline-start: 0;
    }
    .fact-row > span:first-child {
      flex-basis: 100%;
    }
  }
  @container (max-width: 390px) {
    .font-options {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @container (min-width: 510px) {
    .scene-picker {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  @container (max-width: 460px) {
    .settings-pane :global(.srow) {
      padding: 14px;
    }
    .settings-pane :global(.rrow) {
      flex-wrap: wrap;
      gap: 8px;
    }
  }
  /* Allow room for a 16px search field, including the native clear button. */
  @media (pointer: coarse) and (min-width: 640px) {
    .settings-nav {
      min-width: 220px;
    }
  }
  /* Keep the two-pane layout steady as a tablet keyboard changes the available height. */
  @media (max-height: 520px) and (min-width: 640px), (pointer: coarse) and (min-width: 640px) and (max-width: 960px) {
    .settings-wrap {
      padding: 0;
    }
    .settings-card {
      width: 100%;
      height: 100%;
      border-radius: 0;
      padding-top: var(--safe-t);
      padding-left: var(--safe-l);
      padding-right: var(--safe-r);
    }
  }
  /* On a phone, Settings fills the screen and shows either its list of sections or one section. */
  @media (max-width: 639.98px) {
    .settings-card {
      padding-inline: var(--safe-l) var(--safe-r);
    }
    .settings-nav {
      width: 100%;
      padding-inline: 8px;
      padding-top: 12px;
    }
    [data-listing] .settings-body,
    :not([data-listing]) > section > .settings-nav {
      display: none;
    }
  }
  /*
   * One page anatomy for every tab (the tabs in their own components use these classes too): the
   * title, its description under it, then sections, each a heading and one card of rows
   * (.group-card, .srow, .l in app.css).
   */
  .settings-pane :global(.pane-head) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 24px;
    /* Room for Saved and Close, which stay put at the top right. */
    padding-right: 72px;
  }
  @media (max-width: 639.98px) {
    .settings-pane :global(.pane-head) {
      padding-right: 0;
    }
  }
  .settings-pane :global(.pane-head > p) {
    max-width: 60ch;
    color: var(--fg-3);
  }
  .settings-pane :global(.sec-head) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-height: var(--h-sm);
    margin-bottom: 8px;
  }
  .settings-pane :global(.sec-head .end) {
    margin-left: auto;
  }
  .settings-pane :global(.sec-desc) {
    max-width: 60ch;
    margin-bottom: 8px;
    font-size: var(--t-caption);
    line-height: var(--lh-caption);
    color: var(--fg-3);
  }
  .fact {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: var(--h-lg);
    padding: 8px 8px 8px 16px;
    box-shadow: inset 0 1px 0 var(--line);
  }
  .fact:first-child {
    box-shadow: none;
  }
</style>
