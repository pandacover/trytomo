<script lang="ts">
  // A card a bot waits on (shared/asks.ts), in the reply that asked: a pick between options, each
  // with its line and an optional preview to compare by, or a private box for a secret. It has the
  // approval card's anatomy (ComputerWaitCard, app.css .tcard.needs): the bot needs the user's say.
  // Escape never answers it; typing in the composer answers a choice.
  import type { Ask } from '@shared/asks'
  import { fly, slide } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import { shortcut } from '@/lib/keys'
  import BotAvatar from './BotAvatar.svelte'
  import Icon from './Icon.svelte'
  import NeedsLabel from './NeedsLabel.svelte'

  let { ask, from = null, focus = false }: { ask: Ask; from?: string | null; focus?: boolean } = $props()

  const bot = $derived(ask.botId ? (app.bots.find((b) => b.id === ask.botId) ?? null) : null)
  const who = $derived(bot?.name ?? 'Tomo')

  // Choice
  let picked = $state<string[]>([])
  let note = $state('')
  /** The option whose preview shows: the one under the pointer, else the last picked, else the first. */
  let hovered = $state<string | null>(null)
  const options = $derived(ask.kind === 'choice' ? ask.options : [])
  const withPreviews = $derived(options.some((o) => o.preview))
  const previewOf = $derived(options.find((o) => o.label === (hovered ?? picked.at(-1) ?? options[0]?.label)) ?? null)
  const canSend = $derived(picked.length > 0 || note.trim().length > 0)

  const pick = (label: string) => {
    if (ask.kind !== 'choice') return
    if (ask.multiple) picked = picked.includes(label) ? picked.filter((l) => l !== label) : [...picked, label]
    else picked = picked[0] === label ? [] : [label]
  }

  // Secret
  let value = $state('')
  let shown = $state(false)
  let input: HTMLInputElement | undefined = $state()
  $effect(() => {
    if (focus && ask.kind === 'secret') input?.focus()
  })

  let sending = $state(false)
  const send = async () => {
    if (sending) return
    sending = true
    try {
      if (ask.kind === 'secret') {
        if (value.trim()) await app.answerAsk(ask.id, { kind: 'secret', value })
      } else if (canSend) await app.answerAsk(ask.id, { kind: 'chose', labels: [...picked], ...(note.trim() ? { note: note.trim() } : {}) })
    } finally {
      sending = false
    }
  }
  const decline = () => void app.answerAsk(ask.id, { kind: 'declined' })

  /** Number keys pick (1–6) with focus in the card but not in a text box; Ctrl/⌘+Enter sends from anywhere in it. */
  const onkeydown = (e: KeyboardEvent) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
    if (ask.kind === 'choice' && !typing && /^[1-9]$/.test(e.key)) {
      const o = options[Number(e.key) - 1]
      if (o) {
        e.preventDefault()
        pick(o.label)
      }
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (ask.kind === 'secret' && typing) || (ask.kind === 'choice' && !typing && canSend))) {
      e.preventDefault()
      void send()
    }
  }
</script>

<div
  class="ask tcard needs @container"
  role="dialog"
  aria-labelledby="ask-{ask.id}"
  data-ask={ask.kind}
  tabindex="-1"
  {onkeydown}
  in:fly={{ y: 4, duration: 220 }}
  out:slide={{ duration: 200 }}
>
  <div class="tcard-head">
    {#if ask.kind === 'secret'}
      <Icon name="lock" size={16} />
      <span class="shrink-0">Private</span>
    {:else}
      <BotAvatar bot={bot ?? app.primaryBot ?? { name: who, avatar: null }} size={16} />
      <span class="truncate">{who} asks</span>
    {/if}
    {#if from}<span class="truncate">· {from}</span>{/if}
    <span class="end">
      {#if ask.kind === 'choice' && ask.multiple}<span>Pick any</span>{/if}
      <NeedsLabel glyph="ask" label={ask.kind === 'secret' ? `Asks you for ${ask.label}` : 'A question waits for you'} />
    </span>
  </div>

  <div class="tcard-body">
    {#if ask.kind === 'choice'}
      <p id="ask-{ask.id}" class="t-heading text-pretty text-fg">{ask.question}</p>
      <div class="grid gap-4 {withPreviews ? '@[600px]:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]' : ''}">
        <div class="flex flex-col" role={ask.multiple ? 'group' : 'radiogroup'} aria-labelledby="ask-{ask.id}">
          {#each options as o, i (o.label)}
            {@const on = picked.includes(o.label)}
            <button
              type="button"
              class="opt flex min-h-12 w-full items-center gap-4 rounded-sm py-2 pr-4 pl-2 text-left"
              class:on
              role={ask.multiple ? 'checkbox' : 'radio'}
              aria-checked={on}
              data-option={o.label}
              onclick={() => pick(o.label)}
              onpointerenter={(e) => e.pointerType === 'mouse' && (hovered = o.label)}
              onpointerleave={(e) => e.pointerType === 'mouse' && (hovered = null)}
              onfocus={() => (hovered = o.label)}
              onblur={() => (hovered = null)}
            >
              <span class="mark ml-2 grid size-4 shrink-0 place-items-center" class:box={ask.multiple} aria-hidden="true">
                {#if on && ask.multiple}<Icon name="check" size={16} stroke={2} />{/if}
              </span>
              <span class="min-w-0 flex-1">
                <span class="block text-body font-medium text-fg">{o.label}</span>
                {#if o.detail}<span class="block text-caption text-fg-3">{o.detail}</span>{/if}
              </span>
              {#if i < 9}<kbd class="kbd shrink-0" aria-hidden="true">{i + 1}</kbd>{/if}
            </button>
          {/each}
        </div>
        {#if withPreviews}
          <div class="min-h-24 rounded-sm bg-canvas shadow-[inset_0_0_0_1px_var(--line)]" aria-live="polite">
            {#if previewOf?.preview}
              <div class="mono-label px-4 pt-2">{previewOf.label}</div>
              <pre class="max-h-64 overflow-auto px-4 pt-2 pb-4 font-mono text-caption whitespace-pre text-fg-2">{previewOf.preview}</pre>
            {:else}
              <div class="grid h-full min-h-24 place-items-center px-4 text-caption text-fg-3">No preview for this one</div>
            {/if}
          </div>
        {/if}
      </div>
      <input
        class="field h-10 w-full rounded-sm bg-canvas px-4 text-body text-fg placeholder:text-fg-3"
        placeholder={picked.length ? 'Add a note (optional)' : 'Or answer in your own words'}
        bind:value={note}
        data-ask-note
      />
    {:else}
      <div>
        <p id="ask-{ask.id}" class="t-heading text-fg">{ask.label}</p>
        {#if ask.reason}<p class="text-body text-pretty text-fg-2">{ask.reason}</p>{/if}
      </div>
      <div class="flex flex-col gap-2">
        <div class="field relative flex h-10 items-center rounded-sm bg-canvas">
          <input
            bind:this={input}
            bind:value
            type={shown ? 'text' : 'password'}
            class="h-full min-w-0 flex-1 bg-transparent pr-2 pl-4 font-mono text-body text-fg placeholder:font-sans placeholder:text-fg-3"
            placeholder="Paste or type it here"
            autocomplete="off"
            spellcheck="false"
            aria-label={ask.label}
            data-secret-input
          />
          <button type="button" class="icon-btn mr-1" aria-label={shown ? 'Hide' : 'Show'} aria-pressed={shown}
            onmousedown={(e) => e.preventDefault()} onclick={() => (shown = !shown)}>
            <Icon name={shown ? 'eyeOff' : 'eye'} size={16} />
          </button>
        </div>
        <p class="text-caption text-fg-3">
          Saved encrypted on this computer as <span class="font-mono text-fg-2">{ask.name}</span>{ask.replaces ? ', replacing the one saved before' : ''}. Bots type
          it by that name: it stays out of the chat and what they read back, though a screenshot of a field that shows it would show it. Settings › Secrets deletes
          it.
        </p>
      </div>
    {/if}

    <!-- Primary last, at the right: Skip (or Decline) before Send. -->
    <div class="tcard-actions">
      {#if ask.kind === 'choice'}
        <button class="btn quiet" onclick={decline} data-ask-decline>Skip</button>
        <button class="btn solid" disabled={!canSend || sending} onclick={send} data-ask-send>
          {ask.multiple && picked.length > 1 ? `Send ${picked.length} picks` : 'Send'}<kbd aria-hidden="true">{shortcut('↵')}</kbd>
        </button>
      {:else}
        <button class="btn quiet" onclick={decline} data-ask-decline>Decline</button>
        <button class="btn solid" disabled={!value.trim() || sending} onclick={send} data-ask-send><Icon name="lock" size={16} />Save privately</button>
      {/if}
    </div>
  </div>
</div>

<style>
  :global([data-touch]) .btn {
    min-height: 40px;
  }
  :global([data-touch] [data-ask-elsewhere]) .ask {
    max-height: max(96px, calc(var(--vvh, 100dvh) - var(--bar-h) - 180px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .ask {
    overflow-wrap: anywhere;
  }
  .opt {
    transition: background-color 120ms ease;
  }
  .opt:hover {
    background: var(--wash);
  }
  .opt.on {
    background: var(--blue-wash);
  }
  .opt:focus-visible,
  .field:focus-within {
    outline: 2px solid color-mix(in srgb, var(--blue) 60%, transparent);
    outline-offset: 1px;
  }
  /* A radio: a ring that fills to a blue dot. A checkbox: a small square that fills blue with a tick. */
  .mark {
    border-radius: 999px;
    box-shadow: inset 0 0 0 1.5px var(--line-2);
    color: var(--on-solid);
  }
  .mark.box {
    border-radius: 4px;
  }
  .opt.on .mark {
    box-shadow: inset 0 0 0 5px var(--blue);
  }
  .opt.on .mark.box {
    background: var(--blue);
    box-shadow: none;
  }
  .field {
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .field input,
  input.field {
    outline: none;
  }
</style>
