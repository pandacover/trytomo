<script lang="ts">
  // The account row at the foot of the sidebar: who is signed in, and under it the usage: the
  // fullest window of a plan ("42% of the 5-hour limit"), a bar past 75%, a paused reply in red, or
  // an API key's dollars this month. "Settings" until there is usage to show. Hovering the usage
  // shows every window; a click on it opens Settings › Usage, anywhere else on the row Settings
  // (the gear, and Ctrl+, as ever). Nothing here asks for a budget: the provider's limits already
  // ration usage.
  import { onDestroy, onMount } from 'svelte'
  import { extraLine, formatMoney, formatPercent, fullest, noticeText, resetPhrase, tone, whenPhrase } from '@shared/usage'
  import { TIP_DELAY, tip } from '@/lib/tooltip'
  import { shortcut } from '@/lib/keys'
  import { meter } from '@/lib/meter.svelte'
  import { app } from '@/lib/store.svelte'
  import Icon from './Icon.svelte'
  import UsageBar from './UsageBar.svelte'

  onMount(() => meter.start())

  const authLabel = $derived(app.settings?.settings.auth === 'apiKey' ? 'API key' : 'ChatGPT sign-in')
  const v = $derived(meter.view)
  const top = $derived(v ? fullest(v.windows) : null)
  const pause = $derived(v?.pauses[0] ?? null)
  const shown = $derived(!!v && (v.auth === 'apiKey' ? true : v.windows.length > 0 || v.pauses.length > 0))
  /** Past 75% the line becomes a bar. */
  const high = $derived(!!top && top.percent !== null && top.percent > 75)

  // Times are re-read while the row is up.
  let now = $state(Date.now())
  const ticker = setInterval(() => (now = Date.now()), 30_000)

  let row: HTMLButtonElement | undefined = $state()
  let line: HTMLSpanElement | undefined = $state()
  let open = $state(false)
  let pos = $state({ left: 0, bottom: 0 })
  let timer: ReturnType<typeof setTimeout> | undefined
  const WIDTH = 264
  const show = () => {
    clearTimeout(timer)
    if (!shown) return
    timer = setTimeout(() => {
      if (!row) return
      const r = row.getBoundingClientRect()
      pos = { left: Math.max(8, Math.min(innerWidth - WIDTH - 8, r.left)), bottom: innerHeight - r.top + 8 }
      now = Date.now()
      open = true
    }, TIP_DELAY)
  }
  const hide = () => {
    clearTimeout(timer)
    open = false
  }
  onDestroy(() => {
    hide()
    clearInterval(ticker)
  })
  $effect(() => {
    if (!line) hide()
  })

  const label = $derived(
    !v
      ? ''
      : pause
        ? `Paused at a usage limit, continues ${whenPhrase(pause.resumeAt, now)}`
        : v.auth === 'apiKey'
          ? `${formatMoney(v.cost.month)} this month`
          : top
            ? `${formatPercent(top.percent)} of the ${top.label} limit used`
            : ''
  )

  /** The usage line opens Settings on Usage; the rest of the row, Settings. */
  const onclick = (e: MouseEvent) => {
    hide()
    if (line && line.contains(e.target as Node)) meter.openSettings()
    else app.settingsOpen = true
  }
</script>

<button
  bind:this={row}
  class="account"
  aria-label={shown && label ? `Settings. ${authLabel}, ${label}` : 'Settings'}
  {onclick}
  onfocus={show}
  onblur={hide}
>
  <span class="avatar size-8 shrink-0 rounded-full"></span>
  <span class="flex min-w-0 flex-1 flex-col">
    <span class="truncate text-body font-medium text-fg">{authLabel}</span>
    {#if shown && v}
      <span
        bind:this={line}
        class="flex h-4 min-w-0 items-center gap-2 text-caption {pause ? 'text-danger' : 'text-fg-3'}"
        data-usage-meter
        role="presentation"
        onpointerenter={show}
        onpointerleave={hide}
      >
        {#if pause}
          <span class="min-w-0 truncate">Paused, continues {whenPhrase(pause.resumeAt, now)}</span>
        {:else if v.auth === 'apiKey'}
          <span class="min-w-0 truncate">{formatMoney(v.cost.month)} this month</span>
        {:else if top && high}
          <span class="shrink-0">{top.label}</span>
          <UsageBar percent={top.percent} class="min-w-8 flex-1" />
          <span class="mono-stat shrink-0 !text-danger">{formatPercent(top.percent)}</span>
        {:else if top}
          <span class="min-w-0 truncate">{formatPercent(top.percent)} of the {top.label} limit</span>
        {/if}
        {#if v.warning && !pause}<i class="size-2 shrink-0 rounded-full bg-danger" aria-hidden="true"></i>{/if}
      </span>
    {:else}
      <span class="truncate text-caption text-fg-3">Settings</span>
    {/if}
  </span>
  <span class="grid size-4 shrink-0 place-items-center text-fg-3" use:tip={{ text: 'Settings', kbd: shortcut(',') }}><Icon name="settings" size={16} /></span>
</button>

{#if open && v}
  <div role="tooltip" class="popover-surface fixed z-[100] rounded-lg p-4 text-caption text-fg-2" style="left: {pos.left}px; bottom: {pos.bottom}px; width: {WIDTH}px">
    {#if v.auth === 'apiKey'}
      <div class="text-body font-medium text-fg">API key spend</div>
      <div class="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <span>Today</span><span class="mono-stat !text-fg-2">{formatMoney(v.cost.today)}</span>
        <span>Last 7 days</span><span class="mono-stat !text-fg-2">{formatMoney(v.cost.week)}</span>
        <span>This month</span><span class="mono-stat !text-fg-2">{formatMoney(v.cost.month)}</span>
      </div>
      <div class="mt-2 text-fg-3">Estimated at API prices. Set spend limits in the OpenAI Platform.</div>
    {:else}
      <div class="text-body font-medium text-fg">Plan usage{v.plan ? ` · ${v.plan[0]!.toUpperCase()}${v.plan.slice(1)}` : ''}</div>
      <div class="mt-2 flex flex-col gap-2">
        {#each v.windows as w (w.id)}
          <div>
            <div class="flex items-baseline gap-2">
              <span class="min-w-0 flex-1 truncate">{w.label}</span>
              <span class="mono-stat {tone(w.percent) === 'ok' ? '!text-fg-2' : '!text-danger'}">{formatPercent(w.percent)}</span>
            </div>
            <UsageBar percent={w.percent} class="mt-1" />
            {#if w.resetsAt}<div class="mt-1 text-fg-3">{resetPhrase(w.resetsAt, now)}</div>{/if}
          </div>
        {/each}
      </div>
      {#if v.extra?.enabled}
        <div class="mt-2 text-fg-3">Extra usage: {extraLine(v.extra)}</div>
      {/if}
    {/if}
    {#if pause}
      <div class="mt-2 flex items-start gap-2 text-danger">
        <span class="shrink-0"><Icon name="alert" size={16} /></span>
        {v.pauses.length === 1 ? 'A reply is' : `${v.pauses.length} replies are`} paused at a limit, and continue{v.pauses.length === 1 ? 's' : ''} {whenPhrase(pause.resumeAt, now)}.
      </div>
    {:else if v.warning}
      <div class="mt-2 flex items-start gap-2 text-danger">
        <span class="shrink-0"><Icon name="alert" size={16} /></span>{noticeText({ kind: 'overage', ...v.warning }, now)}
      </div>
    {/if}
    <div class="mt-2 text-fg-3">Click for details in Settings.</div>
  </div>
{/if}

<style>
  /* 48 tall: the one rich row in the sidebar. The gear says what a click does. */
  .account {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-width: 0;
    height: var(--h-lg);
    padding: 0 8px;
    border-radius: var(--r-sm);
    text-align: left;
    white-space: nowrap;
    transition: background-color 120ms;
  }
  .account:hover {
    background: var(--side-hover);
  }
  .avatar {
    background: conic-gradient(from 200deg, #ffd29a, #f7a8b8, #a8c5ff, #ffd29a);
    box-shadow: inset 0 0 0 1px var(--ring);
  }
</style>
