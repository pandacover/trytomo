<script lang="ts">
  import { APPROVE_ARM_MS, type ComputerWait } from '@shared/computer'
  import { modKey, shortcut } from '@/lib/keys'
  import { fly, slide } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import BotAvatar from './BotAvatar.svelte'
  import Icon from './Icon.svelte'
  import NeedsLabel from './NeedsLabel.svelte'

  /** What computer use waits on in this reply: an approval, or a Show-me step for the user to do. */
  let { wait, held = false }: { wait: NonNullable<ComputerWait>; held?: boolean } = $props()

  // Approve arms after a short beat, so a key pressed for something else can't say yes (the notch's too).
  // Main sends the wait again on other changes (a new object each time): only a new id re-arms.
  const ARM_MS = APPROVE_ARM_MS
  const waitId = $derived(wait.id)
  let armed = $state(false)
  $effect(() => {
    void waitId
    armed = false
    const t = setTimeout(() => (armed = true), ARM_MS)
    return () => clearTimeout(t)
  })

  let stopping = $state<string | null>(null)
  const answer = async (kind: 'stop' | 'cant_find' | 'hand_over' | 'done') => {
    if (held || wait?.kind !== 'teach' || app.computerWait?.id !== wait.id || stopping === wait.id) return
    const { id, sessionId, messageId } = wait
    if (kind === 'stop') stopping = id
    await app.answerLesson({ id, sessionId, messageId, kind })
    if (stopping === id) stopping = null
  }
  const active = (e: KeyboardEvent) =>
    wait?.kind === 'approval' && !held && app.computerWait?.id === wait.id && !e.defaultPrevented &&
    !e.isComposing && !e.repeat && !document.querySelector('[aria-modal="true"]')

  /** Keys pressed with focus in the card: Enter approves, Escape denies. */
  const oncardkey = (e: KeyboardEvent) => {
    if (!active(e)) return
    if (e.key === 'Enter' && modKey(e) && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      if (armed) void app.approve(wait.id, true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      void app.approve(wait.id, false)
    }
  }

  /**
   * Keys pressed elsewhere. Escape denies only if nothing else used it (cancelling a recording,
   * closing a dialog, a panel or an edit), so it waits until every handler has seen the key.
   */
  const onwindowkey = (e: KeyboardEvent) => {
    if (!active(e)) return
    if (e.key === 'Enter' && modKey(e) && !e.altKey && !e.shiftKey) {
      const target = e.target
      if (target instanceof Element && target.closest('textarea, input, select, button, a, [contenteditable], [role="dialog"], [role="alertdialog"], [inert]')) return
      e.preventDefault()
      if (armed) void app.approve(wait.id, true)
    } else if (e.key === 'Escape') {
      const id = wait.id
      setTimeout(() => {
        if (e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
        if (app.computerWait?.id === id && wait?.id === id) void app.approve(id, false)
      })
    }
  }
  /** Whose reply waits: the bot of the thread the approval came from (the primary when none is set). */
  const bot = $derived.by(() => {
    const session = app.sessions.find((t) => t.id === wait.sessionId)
    if (session?.group || (app.group && app.view?.session.id === wait.sessionId)) {
      const id = app.find(wait.messageId)?.authorBotId ?? session?.group?.run?.operatorId
      return app.bots.find((b) => b.id === id) ?? { name: session?.title ?? 'Group operator', avatar: null }
    }
    const id = session?.botId
    return (id ? app.bots.find((b) => b.id === id) : null) ?? app.primaryBot
  })
  /** A shortcut as key chips: "Ctrl ↵" → Ctrl, ↵. */
  const keys = (s: string) => s.split(' ').filter(Boolean)
  /** Past this many steps the dashes would crowd the line; the count alone says it (as on the overlay's callout). */
  const MAX_DASHES = 8
</script>

<svelte:window onkeydown={onwindowkey} />

<!-- It folds away when the wait is over (an outro; Svelte makes it inert meanwhile). Both kinds wait
     on the user (a step to do is the sidebar's question glyph too), so both are needs-you cards. -->
<div
  class="tcard needs"
  role={wait.kind === 'approval' ? 'alertdialog' : 'status'}
  aria-labelledby="wait-title"
  data-computer-wait={wait.kind}
  tabindex="-1"
  onkeydown={oncardkey}
  inert={held}
  in:fly={{ y: 4, duration: 220 }}
  out:slide={{ duration: 200 }}
>
  <div class="tcard-head">
    {#if wait.kind === 'approval'}
      <BotAvatar bot={bot ?? { name: 'Tomo', avatar: null }} size={16} />
      <span class="truncate">{bot?.name ?? 'Tomo'}</span>
    {:else}
      <Icon name="monitor" size={16} />
      <span class="shrink-0">Showing you</span>
      <span class="shrink-0 tabular-nums">· Step {wait.step} of {wait.total}</span>
    {/if}
    <span class="end">
      <NeedsLabel glyph={wait.kind === 'approval' ? 'approval' : 'ask'} label={wait.kind === 'approval' ? 'Needs your OK' : 'A step waits for you'} />
    </span>
  </div>
  <div class="tcard-body">
    {#if wait.kind === 'approval'}
      <p id="wait-title" class="t-strong text-pretty text-fg">{wait.title}</p>
      {#if wait.detail}
        <pre class="max-h-24 overflow-auto rounded-sm bg-[var(--code-bg)] px-4 py-2 font-mono text-caption break-all whitespace-pre-wrap text-fg-2">{wait.detail}</pre>
      {/if}
    {:else}
      <div>
        <p id="wait-title" class="t-heading text-pretty text-fg">{wait.instruction}</p>
        <p class="text-body text-fg-3">Press Done or tell me what happened. “Do it for me” lets me take control.</p>
      </div>
      {#if wait.total <= MAX_DASHES}
        <div class="flex gap-1" aria-hidden="true">{#each Array(wait.total) as _, i (i)}<i class="h-1 flex-1 rounded-full {i < wait.step ? 'bg-solid' : 'bg-line'}"></i>{/each}</div>
      {/if}
    {/if}
    <!-- Primary last, at the right: Deny before Approve, Stop lesson before Done. Each keeps its key. -->
    <div class="tcard-actions">
      {#if wait.kind === 'approval'}
        <button class="btn quiet" data-deny onclick={() => app.approve(wait.id, false)}>
          Deny <kbd>Esc</kbd>
        </button>
        {#key wait.id}
          <button class="btn solid arm" class:arming={!armed} disabled={!armed} data-approve onclick={() => app.approve(wait.id, true)}>
            <!-- Arming: the pill fills from the left, then takes clicks. -->
            {#if !armed}<span class="cu-fill" style="--arm:{ARM_MS}ms" aria-hidden="true"></span>{/if}
            <span class="arm-label">Approve <kbd aria-label={shortcut('↵')}
                >{#each keys(shortcut('↵')) as k (k)}{#if k === '↵'}<svg class="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
                      ><path d="M13 3.5v4.5a2 2 0 0 1-2 2H3.5" /><path d="M6 7.5 3.5 10 6 12.5" /></svg
                    >{:else}<span aria-hidden="true">{k}</span>{/if}{/each}</kbd
              ></span
            >
          </button>
        {/key}
      {:else}
        <button class="btn quiet" disabled={stopping === wait.id} onclick={() => answer('stop')}>{stopping === wait.id ? 'Stopping…' : 'Stop lesson'}</button>
        <button class="btn quiet" onclick={() => answer('cant_find')}>Can’t find it</button>
        <button class="btn quiet" onclick={() => answer('hand_over')}>Do it for me</button>
        <button class="btn solid" onclick={() => answer('done')}>Done</button>
      {/if}
    </div>
  </div>
</div>

<style>
  :global([data-touch]) .btn {
    min-height: 40px;
  }
  :global([data-touch] [data-approval-elsewhere]) .tcard {
    max-height: max(96px, calc(var(--vvh, 100dvh) - var(--bar-h) - 180px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  #wait-title {
    overflow-wrap: anywhere;
  }
  /* Approve's arming: the track is the solid colour at low strength, so the label stays readable,
     and a fill sweeps it from the left over the beat. Its background eases only into hover: when
     arming ends the track turns solid in the same frame the fill goes. */
  .arm {
    position: relative;
    overflow: hidden;
    transition-property: color, box-shadow;
  }
  .arm.arming,
  .arm.arming:disabled {
    background: color-mix(in oklab, var(--solid) 42%, transparent);
    opacity: 1;
  }
  .cu-fill {
    position: absolute;
    inset: 0;
    background: var(--solid);
    transform-origin: left;
    animation: arm var(--arm, 700ms) linear both;
  }
  .arm-label {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .arm kbd {
    gap: 4px;
  }
  @keyframes arm {
    from {
      transform: scaleX(0);
    }
    to {
      transform: scaleX(1);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .cu-fill {
      display: none;
    }
  }
</style>
