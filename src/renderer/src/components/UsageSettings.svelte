<script lang="ts">
  // Settings › Usage: an API key's dollars (a ChatGPT plan's usage OpenAI shows only in ChatGPT),
  // replies paused at a limit, and the current job's use. Opening it reads usage again; nothing is polled.
  import { onDestroy, onMount } from 'svelte'
  import { formatMoney, jobUsageLine, limitName, whenPhrase } from '@shared/usage'
  import { meter } from '@/lib/meter.svelte'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'

  const v = $derived(meter.view)
  let now = $state(Date.now())
  const ticker = setInterval(() => (now = Date.now()), 30_000)
  onDestroy(() => clearInterval(ticker))

  /** The job the open thread is on (none in Tomo's conversation). */
  const job = $derived(app.currentJob)
  onMount(() => {
    meter.start()
    void meter.refresh()
  })

  /** A paused reply's job, by its thread. */
  const titleOf = (sessionId: string) => app.jobByThread.get(sessionId)?.title ?? app.sessions.find((s) => s.id === sessionId)?.title ?? 'A job'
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
        OpenAI doesn't report plan limits to apps: ChatGPT Settings › Usage shows how much is left. Tomo sets no budget of its own: when a limit is reached, a reply pauses
        with its work saved and goes on by itself once the limit resets.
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
  {/if}

  {#if v && job}
    <div class="sec-head"><h4 class="t-heading">This job</h4></div>
    <div class="group-card">
      <div class="srow" data-usage-job={job.id}>
        <div class="l">
          <b class="truncate">{job.title}</b>
          <span>
            {job.usage && job.usage.replies > 0 ? `${jobUsageLine(job.usage)} over ${job.usage.replies} ${job.usage.replies === 1 ? 'reply' : 'replies'}, at API prices.` : 'Nothing used yet.'}
          </span>
        </div>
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
