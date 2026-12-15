<script lang="ts">
  import { tick, untrack } from 'svelte'
  import Mascot from '../components/Mascot.svelte'
  import { cubicOut } from 'svelte/easing'
  import { APPROVE_ARM_MS } from '@shared/computer'
  import type { ComputerOverlayBridge, OverlayState } from '../../../preload/computer-overlay'

  /**
   * Full-screen, click-through layer above everything.
   *  - While computer use drives: a hairline around the screen (the chat says what it's doing).
   *  - In Show-me mode: a spotlight on the exact control, with the instruction beside it. The
   *    spotlight glides from step to step; the user can drag the callout aside.
   *  - While the chat is out of sight: a notch at the top of the screen with what it's doing, Point
   *    and Stop. An approval opens the same notch downwards into a small panel.
   * The look (tokens, pills, keys) is shared with the chat: computer.css.
   */
  const bridge = (window as unknown as { computerOverlay: ComputerOverlayBridge }).computerOverlay

  import { BAR_HEIGHT, clamp, lessonHeightLimit, lessonPosition, notchPosition, pinnedPosition, spotlight } from './layout'
  let vw = $state(window.innerWidth)
  let vh = $state(window.innerHeight)

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  /** Enter and leave: short eased fades; things that come from an edge slide from it. */
  const fade = (_: Element, { duration = 200, y = 0 }: { duration?: number; y?: number } = {}) => ({
    duration: reduce.matches ? 0 : duration,
    easing: cubicOut,
    css: (t: number) => `opacity:${t};${y ? `transform:translateY(${(1 - t) * y}px)` : ''}`
  })
  const drop = (_: Element, { duration = 280 }: { duration?: number } = {}) => ({
    duration: reduce.matches ? 0 : duration,
    easing: cubicOut,
    css: (t: number) => `transform:translateY(${(t - 1) * 100}%);opacity:${Math.min(1, t * 1.6)}`
  })

  /**
   * What is drawn. A part that main turns off stays HOLD ms more, so a state that flaps (the notch
   * as the chat window takes focus for a moment, a step ending just as the next one starts) doesn't
   * blink; the next step glides from the last one instead of fading out and in.
   */
  const HOLD = 160
  let st = $state<OverlayState>({ acting: false, teach: null, notch: null })
  let raw = $state.raw<OverlayState>({ acting: false, teach: null, notch: null })
  let release: ReturnType<typeof setTimeout> | undefined

  /** Where the user dragged the callout, and the grab point while they drag it. */
  let pin = $state<{ left: number; top: number } | null>(null)
  let drag = $state<{ dx: number; dy: number } | null>(null)
  let calloutEl: HTMLElement | undefined = $state()

  const show = (next: OverlayState) => {
    // Where the user dragged the callout holds for the rest of the lesson (a lesson starts at
    // step 1), unless it would cover the next target.
    if (next.teach?.step === 1 && st.teach?.step !== 1) pin = null
    if (drag && (next.teach?.id !== st.teach?.id || next.teach?.step !== st.teach?.step)) onup()
    st = next
  }
  $effect(() => {
    const off = bridge.onState((s) => {
      raw = s
      const held = (st.acting && !s.acting) || (!!st.teach && !s.teach) || (!!st.notch && !s.notch)
      show({ acting: s.acting || (held && st.acting), teach: s.teach ?? st.teach, notch: s.notch ?? st.notch })
      if (!held) {
        clearTimeout(release)
        release = undefined
      } else
        release ??= setTimeout(() => {
          release = undefined
          show(raw)
        }, HOLD)
    })
    return () => {
      off()
      clearTimeout(release)
    }
  })

  /**
   * The overlay covers the whole screen, so it may only take the mouse while the pointer is on one
   * of its controls (`data-hit`). A click-through window hears no mouse moves of its own, so main
   * watches the pointer; this tells it where the controls are. While anything moves (a glide, the
   * notch opening, a part leaving) it reports every frame, so the area main uses never lags what
   * is drawn. A part on its way out (Svelte makes it inert) takes no clicks. Mid-drag the whole
   * window counts, so a quick drag can't slip off the callout.
   */
  let sent = ''
  const report = () => {
    const rects = drag
      ? [{ x: 0, y: 0, width: innerWidth, height: innerHeight }]
      : [...document.querySelectorAll('[data-hit]')]
          .filter((el) => !el.closest('[inert]'))
          .map((el) => {
            const r = el.getBoundingClientRect()
            return { x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) }
          })
    const key = JSON.stringify(rects)
    if (key === sent) return
    sent = key
    bridge.hits(rects)
  }
  let followUntil = 0
  let following = false
  const follow = (ms = 520) => {
    followUntil = Math.max(followUntil, performance.now() + ms)
    if (following) return
    following = true
    const frame = () => {
      report()
      if (performance.now() < followUntil) requestAnimationFrame(frame)
      else following = false
    }
    requestAnimationFrame(frame)
  }
  $effect(() => {
    void st
    void pinned
    void dock
    void tick().then(() => {
      report()
      follow()
    })
  })
  $effect(() => {
    const settled = () => report()
    const moving = () => follow()
    const on = [['transitionrun', moving], ['animationstart', moving], ['transitionend', settled], ['animationend', settled]] as const
    for (const [type, f] of on) addEventListener(type, f)
    return () => on.forEach(([type, f]) => removeEventListener(type, f))
  })

  const ondown = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button') || !calloutEl) return
    const r = calloutEl.getBoundingClientRect()
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }
    calloutEl.setPointerCapture(e.pointerId)
    report()
  }
  const onmove = (e: PointerEvent) => {
    if (!drag || !calloutEl) return
    if (!(e.buttons & 1)) return onup()
    pin = { left: clamp(e.clientX - drag.dx, innerWidth - calloutEl.offsetWidth), top: clamp(e.clientY - drag.dy, innerHeight - calloutEl.offsetHeight) }
  }
  const onup = () => {
    if (!drag) return
    drag = null
    report()
    bridge.press('moved')
  }

  const n = $derived(st.notch)
  const ask = $derived(raw.notch?.approval ?? null)
  /** The approval the panel shows; kept while it closes, so its text doesn't vanish before it folds away. */
  let shownAsk = $state<NonNullable<typeof ask> | null>(null)
  $effect.pre(() => {
    if (ask) shownAsk = ask
  })

  /**
   * The panel stays open HOLD ms after an approval is answered while the notch stays up, so a
   * next approval that follows at once (back to back) replaces it in place instead of the panel
   * folding and opening again. Its buttons are inert meanwhile.
   */
  let asking = $state(false)
  let askRelease: ReturnType<typeof setTimeout> | undefined
  $effect.pre(() => {
    const open = !!ask
    const up = !!n
    untrack(() => {
      clearTimeout(askRelease)
      if (open) asking = true
      else if (asking && up) askRelease = setTimeout(() => (asking = false), HOLD)
      else asking = false
    })
  })
  $effect(() => () => clearTimeout(askRelease))

  // Approve in the notch arms after the same beat as the chat's, so a click meant for the app
  // under it can't say yes. Every state push is a new object: only a new approval re-arms.
  const askId = $derived(ask?.id ?? null)
  let armed = $state(false)
  $effect(() => {
    if (!askId) return
    armed = false
    const timer = setTimeout(() => (armed = true), APPROVE_ARM_MS)
    return () => clearTimeout(timer)
  })

  /** The approval's text runs past what the notch shows: it offers the chat's card, which has it all. */
  let titleEl: HTMLElement | undefined = $state()
  let detailEl: HTMLElement | undefined = $state()
  let clipped = $state(false)
  $effect(() => {
    void shownAsk
    void vw
    void vh
    void tick().then(() => {
      const over = (el: HTMLElement | undefined) => !!el && el.scrollHeight > el.clientHeight + 1
      clipped = over(titleEl) || over(detailEl)
    })
  })

  const t = $derived(st.teach)
  const hole = $derived(t?.rect ? spotlight(t.rect, vw, vh) : null)
  // Keep the instruction in one place. The status bar is the shortcut back to chat.
  const status = $derived(n?.waiting && t && !ask ? 'Your turn' : n?.text)
  const calloutWidth = $derived(Math.min(336, vw - 16))
  const calloutLimit = $derived(lessonHeightLimit(vh, hole, !!n))
  /** The callout's rendered height (a guess until it has rendered once). */
  let calloutH = $state(124)
  /**
   * The callout glides from step to step, but not into its first place: until it has been
   * measured, its height is a guess, and a correction that glided would drift it on entry.
   */
  let placed = $state(false)
  $effect(() => {
    if (!calloutEl) {
      placed = false
      return
    }
    let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => (placed = true))))
    return () => cancelAnimationFrame(raf)
  })
  /** A step's ping waits for the spotlight's glide to the new target to end; the first one sooner. */
  const GLIDE = 420
  let pingDelay = $state(120)
  let pingKey: string | number | null = null
  $effect.pre(() => {
    const k = t ? (t.id ?? t.step) : null
    untrack(() => {
      if (k !== pingKey) pingDelay = pingKey !== null && k !== null ? GLIDE : 120
      pingKey = k
    })
  })

  const callout = $derived(t ? lessonPosition(vw, vh, calloutWidth, calloutH, hole) : null)
  const tail = $derived.by(() => {
    if (!hole || !callout || callout.side === 'free') return null
    const vertical = callout.side === 'below' || callout.side === 'above'
    const middle = vertical ? hole.x + hole.w / 2 - callout.left : hole.y + hole.h / 2 - callout.top
    return Math.max(24, Math.min(middle, (vertical ? calloutWidth : calloutH) - 24))
  })
  const pinned = $derived(pinnedPosition(pin, vw, vh, calloutWidth, calloutH, hole, !!drag))
  let panelHeight = $state(0)
  const dock = $derived.by(() => {
    const card = callout ? {
      x: pinned?.left ?? callout.left,
      y: pinned?.top ?? callout.top,
      w: calloutWidth, h: calloutH
    } : null
    return notchPosition(vw, vh, n?.camera ?? null, panelHeight, hole, card)
  })
</script>

<svelte:window bind:innerWidth={vw} bind:innerHeight={vh} />

{#if st.acting}
  <!-- Computer use is driving: a hairline around the screen. The chat says what it's doing. -->
  <div class="frame" aria-hidden="true" in:fade={{ duration: 320 }} out:fade={{ duration: 240 }}></div>
{/if}

{#if t && hole && callout}
  <div class="spot" aria-hidden="true" style="left:{hole.x}px;top:{hole.y}px;width:{hole.w}px;height:{hole.h}px" in:fade={{ duration: 260 }} out:fade={{ duration: 180 }}>
    <span class="ring"></span>
    <!-- Once per step, a single soft ring draws the eye to the target. -->
    {#key t.id ?? t.step}<span class="ping" style="--ping-delay:{pingDelay}ms"></span>{/key}
  </div>
{/if}

{#if t && callout}
  <div
    class="callout cu-ink"
    inert={!raw.teach}
    class:pinned={!!pinned}
    class:placed
    style:max-height={`${calloutLimit}px`}
    style="left:{pinned?.left ?? callout.left}px;top:{pinned?.top ?? callout.top}px;width:{calloutWidth}px"
    role="dialog"
    tabindex="-1"
    aria-label="Step {t.step} of {t.total}"
    aria-describedby="instruction"
    data-hit
    bind:this={calloutEl}
    bind:offsetHeight={calloutH}
    onpointerdown={ondown}
    onpointermove={onmove}
    onpointerup={onup}
    onpointercancel={onup}
    onlostpointercapture={onup}
    in:fade={{ duration: 220, y: callout.side === 'above' && !pinned ? -6 : 6 }}
    out:fade={{ duration: 160 }}
  >
    {#if tail && !pinned}
      <svg class="cue {callout.side}" style:--tip={`${tail}px`} width="26" height="14" viewBox="0 0 26 14" aria-hidden="true">
        <path d="M0 12.5C6 12.5 9 2 13 2S20 12.5 26 12.5V14H0Z" />
        <path d="M0 12.5C6 12.5 9 2 13 2S20 12.5 26 12.5" fill="none" stroke="#ffffff2b" />
      </svg>
    {/if}
    <div class="meta">
      {#if hole}
        <span class="progress" aria-hidden="true" style="--progress:{100 * t.step / t.total}%"></span>
      {:else}
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <rect x="1.5" y="4" width="17" height="12" rx="3" />
          <path d="M5 8h.1M8.3 8h.1M11.6 8h.1M15 8h.1M6.5 12h7" />
        </svg>
      {/if}
      <span class="count">Step {t.step} of {t.total}</span>
      <svg class="grip" width="18" height="12" viewBox="0 0 18 12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
        <title>Drag to move</title><path d="M4 3.5h.01M9 3.5h.01M14 3.5h.01M4 8.5h.01M9 8.5h.01M14 8.5h.01" />
      </svg>
    </div>
    {#key t.id ?? t.step}
      <p id="instruction" aria-live="polite">{t.instruction}</p>
      <div class="row">
        <button class="cu-btn line" onclick={() => t.id && bridge.press('cant_find', t.id)}>Can’t find it</button>
        <button class="cu-btn" onclick={() => t.id && bridge.press('hand_over', t.id)}>Do it for me</button>
        <button class="cu-btn primary" onclick={() => t.id && bridge.press('done', t.id)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m3 8 3 3 7-7"/>
          </svg>Done
        </button>
      </div>
    {/key}
  </div>
{/if}

{#if n}
  <!-- The chat is out of sight: what computer use is doing, at the top of the screen. On a MacBook
       with a camera notch it wraps around the housing, with the status left of it and the buttons
       right. An approval opens it downwards (the same element, so nothing re-enters). -->
  <div
    class="notch cu-ink"
    class:camera={dock.camera}
    style:top={`${dock.y}px`}
    style:width={`${dock.w}px`}
    style:--head-h={`${dock.camera ? n.camera?.height : BAR_HEIGHT}px`}
    style:left={`${dock.x}px`}
    class:asking
    style:--cam-w={`${n.camera?.width ?? 0}px`}
    role={ask ? 'alertdialog' : 'status'}
    inert={!raw.notch}
    aria-labelledby={ask ? 'ask-title' : undefined}
    data-hit
    in:drop
    out:drop={{ duration: 200 }}
  >
    <div class="head">
      <button class="status" onclick={() => bridge.press('chat')} title={`${status} · Show chat`}>
        <Mascot size={24} state={n.waiting ? '' : 'thinking'} />
        <!-- A new status fades in where the last one was, which goes at once: two never overlap. -->
        <span class="text-slot">{#key status}<span class="text" in:fade={{ duration: 120 }}>{status}</span>{/key}</span>
      </button>
      {#if dock.camera}<span class="housing" aria-hidden="true"></span>{/if}
      <span class="actions">
        <!-- Point: mark something on screen for the next message (PointLayer.svelte). -->
        <button class="cu-btn small" onclick={() => bridge.press('point')} title="Point at something on screen for your next message">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
            <path d="M2 2 14 7l-5 1.7L7 14z" />
          </svg>Point
        </button>
        <button class="cu-btn small cu-stop" onclick={() => bridge.press('stop')}>
          <span aria-hidden="true"></span>Stop
        </button>
      </span>
    </div>
    <!-- An approval waits: asked right here, answered through the same call as the chat's card. -->
    <div class="body" bind:offsetHeight={panelHeight} inert={!ask}>
      <div class="body-in">
        {#if shownAsk}
          <p class="ask-title" id="ask-title" bind:this={titleEl}>{shownAsk.title}</p>
          {#if shownAsk.detail}<div class="ask-detail" bind:this={detailEl}>{shownAsk.detail}</div>{/if}
          {#key shownAsk.id}
            <div class="ask-row">
              {#if clipped}<button class="cu-btn small see-all" onclick={() => bridge.press('chat')}>See all in chat</button>{/if}
              <button class="cu-btn line deny" onclick={() => ask && bridge.press('deny', ask.id)}>Deny</button>
              <button class="cu-btn primary approve" class:arming={!armed} class:armed disabled={!armed} onclick={() => ask && bridge.press('approve', ask.id)}>
                {#if !armed}<span class="cu-fill" style="--arm:{APPROVE_ARM_MS}ms" aria-hidden="true"></span>{/if}
                <span class="cu-label">Approve</span>
              </button>
            </div>
          {/key}
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  :global(*),
  :global(*::before),
  :global(*::after) {
    box-sizing: border-box;
  }
  :global(html),
  :global(body) {
    margin: 0;
    padding: 0;
    background: transparent;
    overflow: hidden;
    width: 100vw;
    height: 100vh;
    user-select: none;
    font-family: var(--cu-font);
    font-size: 13px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
    font-optical-sizing: auto;
  }
  /* As app.css: no loops or glides for people who asked for less motion. */
  @media (prefers-reduced-motion: reduce) {
    :global(*),
    :global(*::before),
    :global(*::after) {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }

  /* ---------------------------------------------------------------- acting */
  /* Static edges avoid a full-screen gradient repaint on every frame of a long run. */
  .frame {
    position: fixed;
    inset: 0;
    border: 2px solid;
    border-image: linear-gradient(125deg, #8a7ce2, #c3b6ff 28%, #88e3cf 72%, #39b29c) 1;
    pointer-events: none;
  }

  /* ---------------------------------------------------------------- Show me */
  .spot {
    position: fixed;
    border-radius: 10px;
    /* The dim is the spotlight's own shadow, so the hole is always exact. */
    box-shadow: 0 0 0 200vmax rgb(20 20 36 / 0.16);
    transition:
      left var(--cu-glide) var(--cu-ease),
      top var(--cu-glide) var(--cu-ease),
      width var(--cu-glide) var(--cu-ease),
      height var(--cu-glide) var(--cu-ease);
    pointer-events: none;
  }
  /* A dark keyline keeps the mint edge visible over white applications. */
  .ring,
  .ping {
    position: absolute;
    inset: 0;
    border-radius: inherit;
  }
  .ring {
    box-shadow: var(--cu-outline);
  }
  .cue {
    position: absolute;
    pointer-events: none;
    translate: -50% -12px;
    transform-origin: 50% 12px;
    fill: var(--cu-ink);
  }
  .cue.below {
    left: var(--tip);
    top: 0;
  }
  .cue.above {
    left: var(--tip);
    top: 100%;
    rotate: 180deg;
  }
  .cue.right {
    left: 0;
    top: var(--tip);
    rotate: -90deg;
  }
  .cue.left {
    left: 100%;
    top: var(--tip);
    rotate: 90deg;
  }
  /* The ping grows by the same 8 px on every side, whatever the target's size. */
  .ping {
    outline: 2px solid var(--cu-accent);
    outline-offset: 0;
    opacity: 0;
    animation: ping 900ms var(--cu-ease) var(--ping-delay, 120ms) both;
  }
  @keyframes ping {
    from {
      opacity: 0.85;
      outline-offset: 0;
    }
    to {
      opacity: 0;
      outline-offset: 8px;
    }
  }

  .callout {
    position: fixed;
    display: flex;
    flex-direction: column;
    background: var(--cu-ink);
    padding: 14px;
    border-radius: var(--cu-r-card);
    cursor: grab;
    touch-action: none;
  }
  .callout.placed {
    transition:
      left var(--cu-glide) var(--cu-ease),
      top var(--cu-glide) var(--cu-ease);
  }
  /* Dragged by the user: it stays where they put it, without gliding. */
  .callout.pinned.placed {
    transition: none;
  }
  .callout:active {
    cursor: grabbing;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 18px;
    flex-shrink: 0;
    color: var(--cu-accent);
    font-size: 12px;
    font-weight: 550;
    font-variant-numeric: tabular-nums;
  }
  .progress {
    width: 15px;
    height: 15px;
    background: conic-gradient(currentColor var(--progress), var(--cu-hair-strong) 0);
    mask: radial-gradient(closest-side, transparent 64%, #000 70% 92%, transparent 100%);
  }
  .grip {
    margin-left: auto;
    color: var(--cu-fg-3);
  }
  .callout p {
    overflow-y: auto;
    scrollbar-width: thin;
    margin: 9px 0 15px;
    font-family: var(--cu-display);
    font-size: 16px;
    font-weight: 470;
    line-height: 1.35;
    letter-spacing: -0.012em;
    text-wrap: pretty;
    overflow-wrap: anywhere;
  }
  .row {
    flex-shrink: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .row .cu-btn {
    height: 32px;
    padding: 0 12px;
    font-size: 12.5px;
  }
  @media (max-width: 330px) {
    .row .cu-btn {
      padding: 0 7px;
      font-size: 12px;
    }
  }
  .row .primary {
    margin-left: auto;
    --cu-primary-bg: var(--cu-accent);
    --cu-primary-hover: #c0f8e9;
  }

  /* ---------------------------------------------------------------- notch */
  .notch {
    position: fixed;
    border-radius: 21px;
    overflow: hidden;
    --ripple: #a396fb44;
    --ease-studio: var(--cu-ease);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--head-h);
    padding: 0 7px 0 12px;
  }
  /* The camera sits between two equal 178 px wings (including the head's padding). */
  .notch.camera {
    border-radius: 0 0 16px 16px;
    background: #000;
  }
  .notch.camera .head {
    display: grid;
    grid-template-columns: 166px var(--cam-w) 171px;
    gap: 0;
  }
  .housing {
    height: 100%;
  }
  .actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: 5px;
    margin-left: auto;
  }
  .actions .cu-btn {
    height: 28px;
  }
  .status {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 8px;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--cu-fg);
    font: inherit;
    font-weight: 500;
    cursor: default;
  }
  .status:focus-visible {
    outline: 2px solid var(--cu-accent);
    outline-offset: -3px;
    border-radius: var(--cu-r-pill);
  }
  .status:hover .text {
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: var(--cu-fg-3);
  }
  .text-slot {
    display: grid;
    min-width: 0;
  }
  .text {
    grid-area: 1 / 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    text-align: left;
  }
  /* The approval panel: the notch opens downwards (grid rows 0fr → 1fr), and folds back. */
  .body {
    display: grid;
    grid-template-rows: 0fr;
    visibility: hidden;
    transition:
      grid-template-rows var(--cu-morph) var(--cu-ease),
      visibility 0s linear var(--cu-morph);
  }
  .notch.asking .body {
    grid-template-rows: 1fr;
    visibility: inherit;
    transition:
      grid-template-rows var(--cu-morph) var(--cu-ease),
      visibility 0s;
  }
  .body-in {
    min-height: 0;
    overflow: hidden;
    padding: 0 14px;
    opacity: 0;
    transition: opacity 160ms var(--cu-ease);
  }
  .notch.asking .body-in {
    opacity: 1;
    transition: opacity 200ms var(--cu-ease);
  }
  .ask-title {
    border-top: 1px solid var(--cu-hair);
    padding-top: 10px;
    margin: 2px 0 0;
    font-family: var(--cu-display);
    font-size: 16px;
    font-weight: 470;
    overflow-wrap: anywhere;
    line-height: 1.3;
    letter-spacing: -0.01em;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  /* Up to four lines of the exact target; longer scrolls (the chat's card has it all too). */
  .ask-detail {
    margin: 8px 0 0;
    padding: 6px 10px;
    border-radius: var(--cu-r-inner);
    background: var(--cu-ink-raised);
    box-shadow: inset 0 0 0 1px var(--cu-hair);
    color: var(--cu-fg-2);
    font-family: var(--cu-mono);
    font-size: 12px;
    line-height: 1.5;
    max-height: calc(4 * 1.5em + 12px);
    overflow-y: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    scrollbar-width: thin;
    scrollbar-color: var(--cu-hair-strong) transparent;
  }
  .ask-row {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    flex-wrap: wrap;
    margin: 12px 0 0;
    padding-bottom: 14px;
  }
  .ask-row .cu-btn {
    height: 30px;
    padding: 0 14px;
    font-size: 12.5px;
  }
  .see-all {
    margin-right: auto;
    margin-left: -10px;
  }
</style>
