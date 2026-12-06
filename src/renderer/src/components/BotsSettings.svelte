<script lang="ts">
  // Settings › Bots: each bot's name, avatar, model, thinking and instructions, the tool modules it
  // has, and its rules: allow, ask or block for each kind of tool call. Rules always the user's
  // (irreversible actions) are locked to ask or block. Changes save shortly after the last one.
  // Bots are added and deleted here; any can be made the primary (the fox is the primary's).
  import { onDestroy } from 'svelte'
  import type { Bot, Effort } from '@shared/types'
  import { MODULES, RULE_GROUPS, ruleValue, type ModuleId, type RuleGroup, type RuleId, type Rules, type Verdict } from '@shared/rules'
  import { AVATAR_TINTS, avatarOf, type AvatarTint } from '@shared/bots'
  import { shortcut } from '@/lib/keys'
  import { debounced } from '@/lib/debounce'
  import { fade } from '@/lib/motion'
  import { takeSettingsBot } from '@/lib/settingsNav'
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import BotAvatar from './BotAvatar.svelte'
  import Icon, { type IconName } from './Icon.svelte'
  import ModelPicker from './ModelPicker.svelte'
  import Segmented from './Segmented.svelte'

  let { onstatus, onconnections }: { onstatus: (s: 'saving' | 'saved' | 'idle') => void; onconnections: () => void } = $props()

  const efforts: Array<{ id: Effort; label: string; hint: string }> = [
    { id: 'low', label: 'Low', hint: 'Answers quickly and thinks little. Cheapest.' },
    { id: 'medium', label: 'Medium', hint: 'Thinks where it helps. The default.' },
    { id: 'high', label: 'High', hint: 'Thinks longer before it answers, for harder questions.' },
    { id: 'xhigh', label: 'Higher', hint: 'Thinks much longer. Slower and costs more.' },
    { id: 'max', label: 'Max', hint: 'Thinks as long as it needs. The slowest and most expensive.' }
  ]
  const verdicts: Array<{ id: Verdict; label: string }> = [
    { id: 'allow', label: 'Allow' },
    { id: 'ask', label: 'Ask' },
    { id: 'block', label: 'Block' }
  ]

  // One bot at a time: Tomo until workers arrive, then picked from the row at the top.
  const askedFor = takeSettingsBot()
  let selectedId = $state((askedFor && app.bots.some((b) => b.id === askedFor) ? askedFor : null) ?? app.primaryBot?.id ?? app.bots[0]?.id ?? '')
  const selected = $derived(app.bots.find((b) => b.id === selectedId) ?? null)
  const primaryName = $derived(app.primaryBot?.name ?? 'Tomo')

  type Draft = Pick<Bot, 'name' | 'avatar' | 'model' | 'effort' | 'instructions' | 'modules' | 'rules'>
  const draftOf = (b: Bot | null): Draft => ({
    name: b?.name ?? 'Tomo',
    avatar: b?.avatar ?? null,
    model: b?.model ?? app.settings!.settings.defaultModel,
    effort: b?.effort ?? app.settings!.settings.effort,
    // A worker has only its own; the primary started from Settings' instructions.
    instructions: b?.instructions ?? (b && !b.isPrimary ? '' : app.settings!.settings.systemPrompt),
    modules: [...(b?.modules ?? [])],
    rules: { ...(b?.rules ?? {}) }
  })
  let draft = $state<Draft>(draftOf(app.bots.find((b) => b.id === selectedId) ?? null))

  const save = debounced(450)
  const flush = save.flush
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  /** This page's own saves on their way. */
  let saving = 0
  let shownAt = app.bots.find((b) => b.id === selectedId)?.updatedAt ?? 0
  const persist = async (id: string, patch: Draft) => {
    onstatus('saving')
    const fallback = app.bots.find((b) => b.id === id)?.isPrimary ? 'Tomo' : 'New bot'
    saving++
    const ok = await app.updateBot(id, { ...patch, name: patch.name.trim() || fallback })
    saving--
    // What came back is what this page sent: it shows already, and the draft may be ahead of it.
    if (id === selectedId) shownAt = app.bots.find((b) => b.id === id)?.updatedAt ?? shownAt
    onstatus(ok ? 'saved' : 'idle')
    clearTimeout(savedTimer)
    if (ok) savedTimer = setTimeout(() => onstatus('idle'), 1600)
  }
  /** Saves the draft shortly after the last change. */
  const changed = () => {
    const snapshot = $state.snapshot(draft) as Draft
    const id = selectedId
    save.set(() => void persist(id, snapshot))
  }
  onDestroy(flush)
  // The primary changed this bot from the chat (edit_bot) while Settings is open: show it, unless
  // an edit here waits to save. Not this page's own save coming back: every save moves updatedAt,
  // and putting the saved bot back over the draft took a trailing space from under the caret (the
  // next word joined the last) and refilled a name cleared to type another.
  $effect(() => {
    const at = selected?.updatedAt ?? 0
    if (at === shownAt) return
    shownAt = at
    if (!save.waiting && !saving) draft = draftOf(selected)
  })

  const pick = (id: string) => {
    if (id === selectedId) return
    flush()
    selectedId = id
    draft = draftOf(app.bots.find((b) => b.id === id) ?? null)
    confirmingDelete = false
  }

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    draft[key] = value
    changed()
  }
  const toggleModule = (id: ModuleId) =>
    set('modules', draft.modules.includes(id) ? draft.modules.filter((m) => m !== id) : MODULES.map((m) => m.id).filter((m) => m === id || draft.modules.includes(m)))
  const setRule = (id: RuleId, v: Verdict) => set('rules', { ...draft.rules, [id]: v } as Rules)
  const custom = $derived(RULE_GROUPS.some((g) => g.items.some((i) => ruleValue(draft.rules, i.id) !== ruleValue({}, i.id))))

  const computerOn = $derived(draft.modules.includes('computer') && app.computerSupported)
  const moduleLabel = (id: ModuleId) => MODULES.find((m) => m.id === id)?.label ?? id

  // Rule groups fold; Computer opens first. A folded group says what it holds ("2 allow · 1 ask").
  let openGroups = $state<string[]>(['computer'])
  const toggleGroup = (id: string) => (openGroups = openGroups.includes(id) ? openGroups.filter((g) => g !== id) : [...openGroups, id])
  const summary = (g: RuleGroup) => {
    const n: Record<Verdict, number> = { allow: 0, ask: 0, block: 0 }
    for (const i of g.items) n[ruleValue(draft.rules, i.id)]++
    return (['allow', 'ask', 'block'] as const)
      .filter((v) => n[v] > 0)
      .map((v) => `${n[v]} ${v}`)
      .join(' · ')
  }
  const GROUP_ICONS: Record<string, IconName> = { computer: 'monitor', shell: 'terminal', files: 'file', web: 'search', browser: 'globe', memory: 'brain', jobs: 'jobCard' }

  // Adding, deleting and the primary.
  let confirmingDelete = $state(false)
  const add = async () => {
    flush()
    const bot = await app.createBot({ name: 'New bot' })
    if (!bot) return
    selectedId = bot.id
    draft = draftOf(bot)
    confirmingDelete = false
  }
  const remove = async () => {
    const id = selectedId
    confirmingDelete = false
    save.cancel()
    await app.removeBot(id)
    selectedId = app.primaryBot?.id ?? app.bots[0]?.id ?? ''
    draft = draftOf(app.bots.find((b) => b.id === selectedId) ?? null)
  }
  const makePrimary = async () => {
    flush()
    await app.setPrimary(selectedId)
  }

  // The avatar: the fox (the primary's), an initial on a tint, or a picture.
  const avatar = $derived(avatarOf(draft.avatar))
  const TINT_LABELS: Record<AvatarTint, string> = { plain: 'Plain', blue: 'Blue', green: 'Green', red: 'Red', warm: 'Warm' }
  let picker: HTMLInputElement | undefined = $state()
  /** A picture, cropped square from its centre and shrunk to 96 px, as a small data URL. */
  const pickImage = async (file: File | undefined) => {
    if (!file) return
    try {
      const bitmap = await createImageBitmap(file)
      const side = Math.min(bitmap.width, bitmap.height)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 96
      canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 96, 96)
      set('avatar', `image:${canvas.toDataURL('image/webp', 0.85)}`)
    } catch {
      app.toast("That picture couldn't be read.")
    } finally {
      if (picker) picker.value = ''
    }
  }
</script>

<section id="settings-bots">
  <header class="pane-head">
    <h3 class="t-title">Bots</h3>
    <p>
      Who answers you, and what each may do on its own. {primaryName} hands work to the other bots, and they report back. Anything a rule says to ask about comes to you on an approval card.
    </p>
  </header>

  <div class="mb-6 flex flex-wrap items-center gap-2">
    {#if app.bots.length > 1}
      <div class="contents" role="radiogroup" aria-label="Bot">
        {#each app.bots as b (b.id)}
          <button
            role="radio"
            aria-checked={b.id === selectedId}
            class="flex h-8 items-center gap-2 rounded-full pr-4 pl-1 font-medium transition-colors {b.id === selectedId ? 'glass text-fg' : 'text-fg-2 hover:bg-wash'}"
            data-bot-pick={b.name}
            onclick={() => pick(b.id)}
          >
            <BotAvatar bot={b} size={24} presence={app.presence[b.id] ?? null} />{b.name}
          </button>
        {/each}
      </div>
    {/if}
    <button class="flex h-8 items-center gap-1 rounded-full px-2 text-fg-3 transition-colors hover:bg-wash hover:text-fg" data-add-bot use:tip={`A worker: ${primaryName} hands it jobs, and you can talk to it directly`} onclick={add}>
      <Icon name="plus" size={16} />Add a bot
    </button>
  </div>

  <div data-bot={selected?.id}>
    <div class="sec-head"><h4 class="t-heading">Identity</h4></div>
    <div class="group-card">
      <div class="srow">
        <div class="l">
          <b>Name</b>
          <span>
            {#if selected?.isPrimary}
              Hears everything you say without picking a job (typed, or with <span class="whitespace-nowrap">{shortcut('M')}</span>), opens a job for each topic, and hands jobs to the other bots.
            {:else}
              A worker: {primaryName} hands it jobs, and it reports back. Open any of its threads to talk to it directly.
            {/if}
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <input
            value={draft.name}
            oninput={(e) => set('name', e.currentTarget.value.slice(0, 40))}
            aria-label="Bot name"
            class="h-10 w-[200px] rounded-md bg-card px-4 font-medium shadow-[inset_0_0_0_1px_var(--line)] outline-none transition-shadow focus:shadow-[inset_0_0_0_1px_var(--line-2)]"
          />
          {#if selected?.isPrimary}<span class="tag">Primary</span>{/if}
        </div>
      </div>
      <div class="srow">
        <div class="l"><b>Avatar</b><span>{selected?.isPrimary ? 'The fox, the first letter of its name, or a picture' : 'The first letter of its name on a colour, or a picture'}</span></div>
        <div class="flex shrink-0 items-center gap-2" role="radiogroup" aria-label="Avatar">
          {#if selected?.isPrimary}
            <button role="radio" class="swatch" aria-checked={avatar.kind === 'mascot'} aria-label="The fox" use:tip={'The fox'} onclick={() => set('avatar', 'mascot')}>
              <BotAvatar bot={{ name: draft.name, avatar: 'mascot' }} size={32} />
            </button>
          {/if}
          {#each AVATAR_TINTS as t (t)}
            <button
              role="radio"
              class="swatch"
              aria-checked={avatar.kind === 'initial' && avatar.tint === t}
              aria-label={TINT_LABELS[t]}
              use:tip={TINT_LABELS[t]}
              data-tint={t}
              onclick={() => set('avatar', t === 'plain' ? null : `tint:${t}`)}
            >
              <BotAvatar bot={{ name: draft.name || '?', avatar: `tint:${t}` }} size={32} />
            </button>
          {/each}
          <button role="radio" class="swatch" aria-checked={avatar.kind === 'image'} aria-label="A picture" use:tip={'A picture'} onclick={() => picker?.click()}>
            {#if avatar.kind === 'image'}
              <BotAvatar bot={draft} size={32} />
            {:else}
              <span class="grid size-8 place-items-center rounded-full text-fg-3 shadow-[inset_0_0_0_1px_var(--ring-2)]"><Icon name="camera" size={16} /></span>
            {/if}
          </button>
          <input bind:this={picker} type="file" accept="image/png,image/jpeg,image/webp" class="hidden" onchange={(e) => void pickImage(e.currentTarget.files?.[0])} />
        </div>
      </div>
      {#if selected && !selected.isPrimary}
        <div class="srow">
          <div class="l"><b>Primary</b><span>Make {draft.name || 'it'} the bot that hears everything you say and hands out the work</span></div>
          <button class="btn shrink-0" data-make-primary onclick={makePrimary}>Make primary</button>
        </div>
        <div class="srow">
          {#if confirmingDelete}
            <div class="l" in:fade={{ duration: 120 }}><b>Delete {draft.name || 'this bot'}?</b><span>Its threads and what it said stay, unsigned.</span></div>
            <button class="btn quiet shrink-0" onclick={() => (confirmingDelete = false)}>Keep</button>
            <button class="btn danger shrink-0" data-confirm-delete onclick={remove}>Delete</button>
          {:else}
            <div class="l"><b>Delete</b><span>Stops what it is doing; its threads stay, readable</span></div>
            <button class="btn danger shrink-0" data-delete-bot onclick={() => (confirmingDelete = true)}>Delete bot</button>
          {/if}
        </div>
      {/if}
    </div>

    <div class="sec-head"><h4 class="t-heading">Model</h4></div>
    <div class="group-card">
      <div class="srow">
        <div class="l"><b>Model</b><span>Replies run on this unless a job picks its own</span></div>
        <div class="w-[200px] shrink-0"><ModelPicker block value={draft.model ?? ''} onchange={(id) => set('model', id)} /></div>
      </div>
      <div class="srow">
        <div class="l">
          <b>Thinking</b>
          <span>
            {efforts.find((e) => e.id === draft.effort)?.hint} Models that don't think ignore this.
            {#if computerOn}With Computer on, replies think at most Medium (Low on Sol and Luna), so clicks stay quick.{/if}
          </span>
        </div>
        <Segmented options={efforts} value={draft.effort ?? ''} label="Thinking" onpick={(id) => set('effort', id as Effort)} />
      </div>
    </div>

    <div id="settings-instructions">
      <div class="sec-head">
        <h4 class="t-heading">Instructions</h4>
        <!-- The file opens on the computer, so not over remote access. -->
        {#if selected?.isPrimary && !window.api.remote.here}
          <button class="btn quiet sm end" use:tip={app.settings!.configPath} onclick={() => window.api.settings.openConfigFile()}>
            Open config.json <Icon name="external" size={16} />
          </button>
        {/if}
      </div>
      <div class="group-card">
        <div class="srow !flex-col !items-stretch !gap-2">
          <span class="text-caption text-fg-3">
            {selected?.isPrimary
              ? 'Sent with every reply. A job can replace them with its own from the button at its top right.'
              : `What it is for and how it works. Its first line tells ${primaryName} what to hand it.`}
          </span>
          <textarea
            value={draft.instructions ?? ''}
            oninput={(e) => set('instructions', e.currentTarget.value)}
            rows="5"
            aria-label="Instructions"
            placeholder={selected?.isPrimary ? '' : 'Researches questions on the web and reports what it found, with sources.'}
            class="block w-full resize-y rounded-md bg-card px-4 py-2 text-body shadow-[inset_0_0_0_1px_var(--line)] outline-none placeholder:text-fg-4 focus:shadow-[inset_0_0_0_1px_var(--line-2)]"
          ></textarea>
        </div>
      </div>
    </div>
  </div>

  <div class="sec-head">
    <h4 class="t-heading">Tools</h4>
    <button class="btn quiet sm end" data-open-connections onclick={onconnections}>Connections <Icon name="chevronRight" size={16} /></button>
  </div>
  <p class="sec-desc">
    {app.mcpServers.length ? 'What each server may do is set in Connections.' : 'Tools from other apps and services come from MCP servers, added in Connections.'}
  </p>
  <div class="group-card" aria-label="Tools">
    {#each MODULES as m (m.id)}
      {@const unsupported = m.id === 'computer' && !app.computerSupported}
      <div class="srow">
        <div class="l">
          <b class="!flex items-center gap-2"><Icon name={m.id === 'computer' ? 'monitor' : 'globe'} size={16} class="shrink-0 text-fg-3" />{m.label}</b>
          <span>{unsupported ? "Not available on this system: computer use needs Windows, macOS, or Linux with an X11 display." : m.hint}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.modules.includes(m.id)}
          aria-label={m.label}
          class="switch"
          disabled={unsupported}
          onclick={() => toggleModule(m.id)}
        ></button>
      </div>
    {/each}
    <!-- The MCP servers the user connected (Settings › Connections); a switch here saves at once. -->
    {#each app.mcpServers as s (s.id)}
      {@const on = s.enabled && (s.bots === 'all' || s.bots.includes(selectedId))}
      <div class="srow" data-bot-mcp={s.name}>
        <div class="l">
          <b class="!flex items-center gap-2"><Icon name="plug" size={16} class="shrink-0 text-fg-3" /><span class="truncate font-mono">{s.name}</span></b>
          <span>{s.enabled ? s.note || 'An MCP server you connected' : 'Turned off in Connections'}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={s.name}
          class="switch"
          disabled={!s.enabled}
          onclick={() => app.changeMcp(() => window.api.mcp.setBot(s.id, selectedId, !on), app.mcpWithBot(s.id, selectedId, !on))}
        ></button>
      </div>
    {/each}
  </div>

  <div class="sec-head">
    <h4 class="t-heading">Rules</h4>
    {#if custom}
      <button class="btn quiet sm end" in:fade={{ duration: 120 }} onclick={() => set('rules', {})}>Reset to defaults</button>
    {/if}
  </div>
  <p class="sec-desc">
    Allow runs it. Ask waits for your OK on an approval card. Block never runs it. Some actions are always yours to approve. A bot asking another bot that may do more than it may waits for your OK too.
  </p>
  <div class="group-card overflow-hidden" aria-label="Rules">
    {#each RULE_GROUPS as g (g.id)}
      {@const off = g.needs !== null && !draft.modules.includes(g.needs)}
      {@const open = openGroups.includes(g.id)}
      <div class="grp" data-rule-group={g.id}>
        <button class="flex h-12 w-full items-center gap-2 px-4 text-left transition-colors hover:bg-wash" aria-expanded={open} onclick={() => toggleGroup(g.id)}>
          <Icon name={GROUP_ICONS[g.id] ?? 'shield'} size={16} class="shrink-0 text-fg-3" />
          <span class="font-medium text-fg">{g.label}</span>
          <span class="flex flex-1 items-center justify-end gap-2 text-caption text-fg-3">
            {off ? `Turn on ${moduleLabel(g.needs!)} to use these` : summary(g)}
            <Icon name="chevronDown" size={16} class="transition-transform duration-200 {open ? '' : '-rotate-90'}" />
          </span>
        </button>
        {#if open}
          <div class="pr-4 pb-2 pl-10">
            {#each g.items as item (item.id)}
              {@const value = ruleValue(draft.rules, item.id)}
              <div class="rrow" class:off data-rule={item.id}>
                <div class="l lbl">
                  <b class="!font-normal text-fg-2">{item.label}</b>
                  <span>{item.hint}</span>
                </div>
                <div class="seg verdicts" role="radiogroup" aria-label={item.label}>
                  {#each verdicts as o (o.id)}
                    {@const lockedOut = item.locked && o.id === 'allow'}
                    <button
                      role="radio"
                      aria-checked={value === o.id}
                      class:block={o.id === 'block'}
                      disabled={lockedOut || off}
                      use:tip={lockedOut ? 'Always yours: this always asks first' : ''}
                      onclick={() => setRule(item.id, o.id)}
                    >
                      {#if lockedOut}<Icon name="lock" size={12} />{/if}{o.label}
                    </button>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/each}
  </div>
</section>

<style>
  .grp + .grp {
    box-shadow: inset 0 1px 0 var(--line);
  }
  .rrow.off .lbl {
    opacity: 0.5;
  }
  /* An avatar choice: a ring around the one picked, clear of it by the canvas. */
  .swatch {
    display: grid;
    place-items: center;
    width: var(--h-sm);
    height: var(--h-sm);
    border-radius: 9999px;
    transition: box-shadow 120ms;
  }
  .swatch:hover {
    box-shadow:
      0 0 0 2px var(--canvas),
      0 0 0 3px var(--line-2);
  }
  .swatch[aria-checked='true'] {
    box-shadow:
      0 0 0 2px var(--canvas),
      0 0 0 3.5px var(--fg);
  }
</style>
