<script module lang="ts">
  // What the job card shows, shared by its toggle in the app bar (BarActions) and the chat that
  // makes room for it (ChatView).
  type Fold = 'sched' | 'notes' | 'instr'
  class JobCardState {
    /** Shown in a job's thread (shut by default; it stays as left across jobs). */
    open = $state(false)
    /** The one line opened in place, if any. */
    fold = $state<Fold | null>(null)
    /** The instructions dialog (BarActions holds it, so it outlives a floating card). */
    editing = $state(false)
    toggle() {
      this.open = !this.open
    }
  }
  export const jobCard = new JobCardState()
  /** The card's width and its gap from the chat's right edge: what the chat moves aside by. */
  export const CARD_ROOM = 336
  /** The chat keeps at least this beside the card; with less, the card floats over it. */
  export const MIN_CHAT = 560
  /** What the card ignores as "away": itself, its toggle, and a dialog opened from it. */
  export const insideCard = (t: EventTarget | null) => t instanceof Element && !!t.closest('[data-jobcard], [data-jobcard-toggle], [role="dialog"]')
</script>

<script lang="ts">
  // The job card: a popover card under its toggle at the top right of a job's thread (or a bot's
  // own thread on it). The bots on the job (each with its presence; a click opens its own thread),
  // what the job has used, and one line each for what its bots scheduled (each can be cancelled),
  // its notes and its instructions, each opened in place, one at a time. The chat makes room for it
  // when it can (ChatView); otherwise it floats over the chat and closes on click-away, focus-away
  // or Esc.
  import { tip } from '@/lib/tooltip'
  import { slide } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { meter } from '@/lib/meter.svelte'
  import { formatPercent, jobUsageLine, shareLabel, sharesLine } from '@shared/usage'
  import { everyText, nextRunText, readingsOf, ruleText, watchAddress } from '@shared/schedules'
  import BotAvatar, { PRESENCE_LABELS } from './BotAvatar.svelte'
  import Icon from './Icon.svelte'
  import UsageBar from './UsageBar.svelte'

  let { floating = false }: { floating?: boolean } = $props()

  const job = $derived(app.currentJob)
  // The job's bots, notes and schedules come a moment after its thread opens.
  const detail = $derived(app.jobDetail && job && app.jobDetail.job.id === job.id ? app.jobDetail : null)
  const openId = $derived(app.view?.session.id ?? '')
  const schedules = $derived(detail?.schedules ?? [])
  const notes = $derived(detail?.notes ?? [])
  const finished = $derived(!!job && job.status !== 'open')
  const ownerName = $derived(app.primaryBot?.name ?? 'Tomo')
  const hasOverride = $derived(app.chat.systemPrompt != null)

  $effect(() => {
    if (job) void meter.loadJob(job.id)
  })
  const shares = $derived(job ? (meter.shares.get(job.id) ?? []) : [])
  /** The meter shows the job's share of the 5-hour window (else the first it has). */
  const lead = $derived(shares.find((s) => s.window === 'five_hour') ?? shares[0] ?? null)
  const spent = $derived(job?.usage && job.usage.replies > 0 ? jobUsageLine(job.usage) : '')
  const usageLine = $derived([spent, sharesLine(shares.filter((s) => s !== lead && s.percent > 0))].filter(Boolean).join(' · '))

  const KIND_LABELS: Record<string, string> = { state: 'Where things stand', left: "What's left", files: 'Files touched', decision: 'Decision', progress: 'Progress' }

  /** A bot's row opens its own thread; the primary's (it has none) the job's shared thread. */
  const openBot = (threadId: string | null) => {
    if (threadId) void app.open(threadId)
    else if (job) void app.openJob(job)
  }
  const fold = (id: 'sched' | 'notes' | 'instr') => (jobCard.fold = jobCard.fold === id ? null : id)
  const schedSummary = $derived(schedules.length === 0 ? '' : schedules[0]!.watch ? 'Watching' : nextRunText(schedules[0]!.nextRunAt, app.minute))
</script>

<aside class="jobcard" data-card-mode={floating ? 'pop' : 'dock'} data-jobcard data-job-bar aria-label="Job details">
  {#if (app.team && detail) || finished}
    <div class="jc-head">
      <span class="t-label">{app.team && detail ? 'Bots' : ''}</span>
      {#if finished}<span class="tag" use:tip={'This job is finished; writing here opens it again'}>Finished</span>{/if}
    </div>
  {/if}
  {#if app.team && detail}
    <div class="flex flex-col" aria-label="Bots on this job">
      {#each detail.bots as b (b.botId)}
        {@const bot = app.bots.find((x) => x.id === b.botId)}
        {#if bot && job}
          {@const presence = app.presence[bot.id] ?? 'idle'}
          {@const on = b.threadId ? openId === b.threadId : openId === job.threadId}
          <button
            class="jc-bot"
            class:on
            aria-current={on || undefined}
            use:tip={`${PRESENCE_LABELS[presence]} · ${b.threadId ? `Open ${bot.name}'s own thread on this job` : bot.isPrimary ? 'The job’s shared thread' : `${bot.name} has no thread of its own here yet`}`}
            data-job-bot={bot.name}
            onclick={() => openBot(b.threadId)}
          >
            <BotAvatar {bot} size={24} {presence} />
            <span class="title">{bot.name}</span>
            {#if presence !== 'idle'}<span class="t-caption text-fg-3">{PRESENCE_LABELS[presence]}</span>{/if}
          </button>
        {/if}
      {/each}
    </div>
    <div class="jc-sep"></div>
  {/if}

  <div class="jc-usage" use:tip={lead ? `${shareLabel(lead)}, an estimate` : 'What this job has used'} data-job-usage>
    <span class="lead"><Icon name="gauge" size={16} /></span>
    <span class="t-strong">Usage</span>
    {#if lead}
      <UsageBar percent={lead.percent} class="flex-1" />
      <span class="t-caption text-fg-3 tabular-nums">{formatPercent(lead.percent)}</span>
    {:else}
      <span class="sum t-caption">{spent || 'None yet'}</span>
    {/if}
  </div>
  {#if lead && usageLine}<p class="jc-sub t-caption">{usageLine}</p>{/if}

  {#if schedules.length}
    <div class="jc-fold">
      <button class="jc-row" aria-expanded={jobCard.fold === 'sched'} data-job-schedules-toggle onclick={() => fold('sched')}>
        <span class="lead"><Icon name="clock" size={16} /></span>
        <span class="t-strong">Scheduled</span>
        <span class="count t-caption tabular-nums">{schedules.length}</span>
        <span class="sum t-caption">{schedSummary}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {#if jobCard.fold === 'sched'}
        <div class="jc-body" transition:slide={{ duration: 160 }} data-job-schedules>
          <p class="jc-text t-caption text-fg-3">
            Work the bots set for later, and what they watch. Each run wakes the bot with its message; a watch wakes it only when what it watches changes. Nothing else runs in between.
          </p>
          {#each schedules as s (s.id)}
            {@const bot = app.bots.find((b) => b.id === s.botId)}
            <div class="jc-item" data-schedule={s.id}>
              <span class="lines">
                {#if s.watch}
                  <span class="flex min-w-0 items-center gap-1 t-caption text-fg-3" data-job-watch>
                    <Icon name="eye" size={16} class="shrink-0" /><span class="shrink-0">Watching ·</span><span class="min-w-0 truncate">{watchAddress(s.watch)}</span>
                  </span>
                  {#if s.watchState?.latest}
                    <span class="line-clamp-2 t-mono text-fg-3">{readingsOf(s.watchState.latest).map(([f, v]) => `${f} ${v}`).join(' · ')}</span>
                  {/if}
                  <span class="line-clamp-3 t-body whitespace-pre-wrap">{s.message}</span>
                  <span class="t-caption text-fg-3">{bot ? `${bot.name} · ` : ''}Checked {s.rule.kind === 'interval' ? everyText(s.rule.everyMs) : ruleText(s)}</span>
                  {#if s.watchState?.error}<span class="t-caption text-danger">Last check failed: {s.watchState.error}</span>{/if}
                {:else}
                  <span class="t-caption text-fg-3">{bot ? `${bot.name} · ` : ''}{nextRunText(s.nextRunAt, app.minute)} · {ruleText(s)}</span>
                  <span class="line-clamp-3 t-body whitespace-pre-wrap">{s.message}</span>
                {/if}
                {#if s.lastError}<span class="t-caption text-danger">Last run failed: {s.lastError}</span>{/if}
              </span>
              <button
                class="icon-btn xs hover:!text-danger"
                use:tip={s.watch ? 'Stop watching' : 'Cancel this schedule'}
                aria-label={s.watch ? 'Stop watching' : 'Cancel this schedule'}
                data-schedule-cancel
                onclick={() => void app.cancelSchedule(s.id)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <div class="jc-fold">
    <button class="jc-row" aria-expanded={jobCard.fold === 'notes'} data-job-notes-toggle onclick={() => fold('notes')}>
      <span class="lead"><Icon name="note" size={16} /></span>
      <span class="t-strong">Notes</span>
      {#if notes.length}<span class="count t-caption tabular-nums">{notes.length}</span>{/if}
      <span class="sum t-caption"></span>
      <Icon name="chevronDown" size={16} />
    </button>
    {#if jobCard.fold === 'notes'}
      <div class="jc-body" transition:slide={{ duration: 160 }} data-job-notes>
        {#if notes.length === 0}
          <p class="jc-text t-body text-fg-3">No notes yet. The bots on this job write down decisions, where things stand and what's left as they go.</p>
        {:else}
          {#each notes as n (n.id)}
            <div class="jc-item" data-note={n.type}>
              <span class="lines">
                <span class="t-caption text-fg-3">{KIND_LABELS[n.type] ?? n.type}{n.title ? ` · ${n.title}` : ''}</span>
                <span class="t-body whitespace-pre-wrap">{n.body}</span>
              </span>
            </div>
          {/each}
        {/if}
      </div>
    {/if}
  </div>

  <div class="jc-fold">
    <button class="jc-row" aria-expanded={jobCard.fold === 'instr'} data-job-instructions-toggle onclick={() => fold('instr')}>
      <span class="lead"><Icon name="file" size={16} /></span>
      <span class="t-strong">Instructions</span>
      <span class="sum t-caption">
        {#if hasOverride}<span class="tag" use:tip={'This job has its own instructions'}>Own</span>{:else}{ownerName}’s{/if}
      </span>
      <Icon name="chevronDown" size={16} />
    </button>
    {#if jobCard.fold === 'instr'}
      <div class="jc-body" transition:slide={{ duration: 160 }} data-job-instructions>
        {#if hasOverride}
          <p class="jc-text t-body whitespace-pre-wrap">{app.chat.systemPrompt}</p>
        {:else}
          <p class="jc-text t-body text-fg-3">{ownerName}’s own. Edit to give this job its own.</p>
        {/if}
        <div class="jc-actions">
          <button class="btn sm" data-job-instructions-edit onclick={() => (jobCard.editing = true)}>Edit</button>
        </div>
      </div>
    {/if}
  </div>
</aside>

<style>
  .jobcard {
    display: flex;
    flex-direction: column;
    width: 320px;
    max-height: calc(100vh - var(--bar-h) - 24px);
    overflow-y: auto;
    scrollbar-width: thin;
    padding: 8px;
    border-radius: var(--r-md);
    background: var(--card);
    box-shadow:
      0 0 0 1px var(--pop-edge),
      var(--pop-shadow);
    animation: pop-in 160ms var(--ease-studio);
  }
  @keyframes pop-in {
    from {
      opacity: 0;
      transform: translateY(-4px) scale(0.98);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .jobcard {
      animation: none;
    }
  }
  .jc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    height: var(--h-xs);
    padding: 0 8px;
  }
  .jc-sep {
    flex-shrink: 0;
    height: 1px;
    margin: 8px;
    background: var(--line);
  }
  .jc-bot,
  .jc-usage,
  .jc-row {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: var(--h-sm);
    padding: 0 8px;
    border-radius: var(--r-sm);
    text-align: left;
  }
  .jc-bot {
    color: var(--fg-2);
  }
  .jc-bot .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .jc-bot:hover,
  .jc-row:hover {
    background: var(--wash);
  }
  .jc-bot.on {
    background: var(--wash);
    color: var(--fg);
  }
  .jc-row {
    color: var(--fg);
  }
  .lead {
    display: grid;
    color: var(--fg-3);
  }
  .count {
    color: var(--fg-4);
  }
  .sum {
    display: flex;
    flex: 1;
    justify-content: flex-end;
    min-width: 0;
    overflow: hidden;
    color: var(--fg-3);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .jc-row > :global(svg:last-child) {
    flex-shrink: 0;
    color: var(--fg-3);
    transition: transform 200ms var(--ease-studio);
  }
  .jc-row[aria-expanded='true'] > :global(svg:last-child) {
    transform: rotate(180deg);
  }
  .jc-sub {
    padding: 0 8px 8px 32px;
    color: var(--fg-3);
  }
  .jc-body {
    display: flex;
    flex-direction: column;
    padding: 0 0 8px 32px;
  }
  .jc-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px;
  }
  .jc-item .lines {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .jc-text {
    padding: 8px;
  }
  .jc-actions {
    display: flex;
    justify-content: flex-end;
    padding: 0 8px;
  }
</style>
