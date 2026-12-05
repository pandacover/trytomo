<script lang="ts">
  // Settings › Usage: what OpenAI reports for the account (a plan's windows when reported,
  // or an API key's dollars), replies paused at a limit, and the current job's use and estimated share.
  // Opening it reads the meter again; nothing is polled.
  import { onDestroy, onMount } from 'svelte'
  import { extraLine, formatMoney, formatPercent, jobUsageLine, limitName, noticeText, resetPhrase, shareLabel, tone, whenPhrase } from '@shared/usage'
  import { fade } from '@/lib/motion'
  import { meter } from '@/lib/meter.svelte'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
  import UsageBar from './UsageBar.svelte'

  const v = $derived(meter.view)
  let now = $state(Date.now())
  const ticker = setInterval(() => (now = Date.now()), 30_000)
  onDestroy(() => clearInterval(ticker))

  /** The job the open thread is on (none in Tomo's conversation). */
  const job = $derived(app.currentJob)
  const shares = $derived(job ? (meter.shares.get(job.id) ?? []) : [])
  const loadShare = () => (job ? meter.loadJob(job.id) : Promise.resolve())
  onMount(() => {
    meter.start()
    void meter.refresh().then(loadShare)
  })

  /** A paused reply's job, by its thread. */
  const titleOf = (sessionId: string) => app.jobByThread.get(sessionId)?.title ?? app.sessions.find((s) => s.id === sessionId)?.title ?? 'A job'
  const ago = (at: number) => {
    const s = Math.round((now - at) / 1000)
    return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  }
  const planName = (p: string) => `${p[0]!.toUpperCase()}${p.slice(1)}`
</script>

<section id="settings-usage">
  <header class="pane-head">
    <h3 class="t-title">Usage</h3>
    {#if !v}
      <p>Loading…</p>
    {:else if v.auth === 'apiKey'}
      <p>
        Replies run on your API key and are billed by the token. These are Tomo's estimates at API prices; the OpenAI Platform has the bill, and its spend limits are the
        way to cap it.
      </p>
    {:else}
      <p>
        Your plan's limits, as OpenAI reports them. Tomo sets no budget of its own: when a limit is reached, a reply pauses with its work saved and goes on by itself once the
        limit resets.
      </p>
    {/if}
  </header>
  {#if !v}
    <!-- Loading: the header says so. -->
  {:else if v.auth === 'apiKey'}
    <div class="group-card">
      <div class="srow"><div class="l"><b>Today</b></div><span class="t-mono text-fg-2">{formatMoney(v.cost.today)}</span></div>
      <div class="srow"><div class="l"><b>Last 7 days</b></div><span class="t-mono text-fg-2">{formatMoney(v.cost.week)}</span></div>
      <div class="srow"><div class="l"><b>This month</b></div><span class="t-mono text-fg-2">{formatMoney(v.cost.month)}</span></div>
    </div>
    <a href="https://platform.openai.com/settings/organization/limits" target="_blank" rel="noreferrer" class="btn quiet -mt-4 mb-8 !text-fg-3"
      >Spend limits on the Platform <Icon name="external" size={16} /></a
    >
  {:else}

    {#if v.warning}
      <div class="warn mb-8 flex items-start gap-2 rounded-lg p-4 text-danger" in:fade>
        <span class="grid h-5 shrink-0 place-items-center"><Icon name="alert" size={16} /></span>
        <span>{noticeText({ kind: 'overage', ...v.warning }, now)}</span>
      </div>
    {/if}

    <div class="sec-head">
      <h4 class="t-heading">Limits{v.plan ? ` · ${planName(v.plan)} plan` : ''}</h4>
      <span class="text-caption text-fg-3" aria-live="polite">
        {#if v.refreshing}Checking…{:else if v.checkedAt}Checked {ago(v.checkedAt)}{/if}
      </span>
      <button class="btn quiet sm end" disabled={v.refreshing} onclick={() => meter.refresh().then(loadShare)}><Icon name="refresh" size={16} />Refresh</button>
    </div>
    <div class="group-card">
      {#each v.windows as w (w.id)}
        <div class="srow" data-usage-window={w.id}>
          <div class="l">
            <b>{w.label}</b>
            <span>{w.resetsAt ? resetPhrase(w.resetsAt, now) : 'No reset time reported'}</span>
          </div>
          <div class="flex w-[240px] shrink-0 items-center gap-4">
            <UsageBar percent={w.percent} class="flex-1" />
            <span class="t-mono w-10 text-right {tone(w.percent) === 'ok' ? 'text-fg-2' : 'text-danger'}">{formatPercent(w.percent)}</span>
          </div>
        </div>
      {:else}
        <div class="srow text-fg-3">
          {v.limits === false ? "OpenAI doesn't report plan limits to apps. ChatGPT Settings › Usage shows how much is left." : v.error ? `Couldn't read usage: ${v.error}` : 'Nothing reported yet.'}
        </div>
      {/each}
      {#if v.error && v.windows.length > 0}
        <div class="srow !block text-fg-3">Couldn't read usage just now ({v.error}). Showing the last reading.</div>
      {/if}
    </div>

    {#if v.extra}
      <div class="sec-head"><h4 class="t-heading">Extra usage</h4></div>
      <div class="group-card">
        <div class="srow">
          <div class="l">
            <b>{v.extra.enabled ? extraLine(v.extra) : 'Off'}</b>
            <span>{v.extra.enabled ? 'Past a limit, work goes on at API prices up to your monthly limit. Tomo warns first.' : "Past a limit, replies pause until it resets."}</span>
          </div>
          {#if v.extra.enabled && v.extra.percent !== null}
            <div class="flex w-[240px] shrink-0 items-center gap-4">
              <UsageBar percent={v.extra.percent} class="flex-1" />
              <span class="t-mono w-10 text-right text-fg-2">{formatPercent(v.extra.percent)}</span>
            </div>
          {/if}
        </div>
      </div>
    {/if}

  {/if}

  {#if v && job}
    <div class="sec-head"><h4 class="t-heading">This job</h4></div>
    <div class="group-card">
      <div class="srow" data-usage-job={job.id}>
        <div class="l">
          <b class="truncate">{job.title}</b>
          <span>
            {job.usage && job.usage.replies > 0 ? `${jobUsageLine(job.usage)} over ${job.usage.replies} ${job.usage.replies === 1 ? 'reply' : 'replies'}, at API prices.` : 'Nothing used yet.'}
            {#if shares.length > 0}Its share is an estimate: OpenAI reports usage per account, so each rise is split across the replies that ran then, by what they'd cost.{/if}
          </span>
        </div>
        {#if shares.length > 0}
          <span class="flex shrink-0 flex-col items-end text-fg-2">
            {#each shares as s (s.window)}<span data-usage-share={s.window}>{shareLabel(s)}</span>{/each}
          </span>
        {/if}
      </div>
    </div>
  {/if}

  {#if v && v.pauses.length > 0}
    <div class="sec-head"><h4 class="t-heading">Paused replies</h4></div>
    <ul class="group-card">
      {#each v.pauses as p (p.messageId)}
        <li class="srow">
          <div class="l">
            <b class="truncate">{titleOf(p.sessionId)}</b>
            <span>Paused at your {limitName(p.window)}. Continues {whenPhrase(p.resumeAt, now)}.</span>
          </div>
          <div class="flex shrink-0 gap-2">
            <button class="btn" onclick={() => meter.cancel(p.messageId)}>Cancel</button>
            <button class="btn solid" onclick={() => meter.continueNow(p)}>Continue now</button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .warn {
    background: var(--danger-wash);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--danger) 22%, transparent);
  }
</style>
