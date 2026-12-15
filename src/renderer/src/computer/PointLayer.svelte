<script lang="ts">
  import { cubicOut } from 'svelte/easing'
  import type { ComputerOverlayBridge, OverlayPoint, OverlayPointHit, OverlayRect } from '../../../preload/computer-overlay'

  /**
   * Point mode, over the whole display (main makes the window take every click meanwhile): a
   * crosshair; hovering highlights the control under the pointer where the platform reads
   * controls; a click marks a spot (or that control), a drag marks a box, Esc or a right-click
   * cancels. Main captures the screen and adds the mark to the next message.
   */
  const bridge = (window as unknown as { computerOverlay: ComputerOverlayBridge }).computerOverlay

  /** Below this many DIPs a press is a click, not a drag. */
  const DRAG_PX = 5
  /** How long the pointer rests before main is asked what is under it. */
  const REST_MS = 70

  let canStop = $state(false)
  $effect(() => bridge.onState((state) => { canStop = !!state.notch }))
  let point = $state<OverlayPoint | null>(null)
  let hover = $state<OverlayPointHit['control']>(null)
  let box = $state<OverlayRect | null>(null)
  let down: { x: number; y: number; id: number } | null = null
  let dragging = false
  let at = { x: -1, y: -1 }
  let asked = { x: -1, y: -1 }
  let rest: ReturnType<typeof setTimeout> | undefined

  const reset = () => {
    clearTimeout(rest)
    at = asked = { x: -1, y: -1 }
    hover = null
    box = null
    down = null
    dragging = false
  }

  $effect(() =>
    bridge.onPoint((p) => {
      reset()
      point = p
    })
  )
  const inside = (r: OverlayRect, x: number, y: number) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height

  $effect(() =>
    bridge.onPointHit((hit) => {
      if (!point || down || hit.x !== asked.x || hit.y !== asked.y) return
      const r = hit.control?.rect
      // Only while the pointer is still on it.
      hover = r && inside(r, at.x, at.y) ? hit.control : null
    })
  )

  const ondown = (e: PointerEvent) => {
    if (!point || down || e.button !== 0) return
    clearTimeout(rest)
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    down = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  const onmove = (e: PointerEvent) => {
    if (!point) return
    at = { x: e.clientX, y: e.clientY }
    if (down) {
      if (down.id !== e.pointerId) return
      if (!dragging && Math.hypot(e.clientX - down.x, e.clientY - down.y) < DRAG_PX) return
      if (!dragging) {
        dragging = true
        hover = null
        bridge.pointDragging(true)
      }
      const x = Math.min(down.x, e.clientX)
      const y = Math.min(down.y, e.clientY)
      box = { x, y, width: Math.abs(e.clientX - down.x), height: Math.abs(e.clientY - down.y) }
      return
    }
    if (hover && !inside(hover.rect, at.x, at.y)) hover = null
    clearTimeout(rest)
    rest = setTimeout(() => {
      asked = { x: Math.round(at.x), y: Math.round(at.y) }
      bridge.pointHover(asked)
    }, REST_MS)
  }
  const onup = (e: PointerEvent) => {
    if (!point || !down || e.pointerId !== down.id) return
    const start = down
    const wasDrag = dragging && box && box.width >= DRAG_PX && box.height >= DRAG_PX
    const rect = wasDrag ? box : null
    if (dragging) bridge.pointDragging(false)
    reset()
    point = null
    bridge.pointDone(rect ? { point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, rect: { ...rect } } : { point: { x: start.x, y: start.y }, rect: null })
  }
  const cancel = () => {
    if (!point) return
    reset()
    point = null
    bridge.pointCancel()
  }
  const onkeydown = (e: KeyboardEvent) => {
    if (point && e.key === 'Escape') {
      e.preventDefault()
      cancel()
    }
  }

  const tagAbove = (r: OverlayRect) => Math.max(8, Math.min(innerHeight - 34, r.y >= 42 ? r.y - 34 : r.y + r.height + 8))
  /** A tag starts at its mark's left edge, but stays 8 px inside the screen. */
  let tagW = $state(0)
  const tagLeft = (r: OverlayRect) => Math.max(8, Math.min(r.x, innerWidth - tagW - 8))

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  const fade = (_: Element, { duration = 160, y = 0 }: { duration?: number; y?: number } = {}) => ({
    duration: reduce.matches ? 0 : duration,
    easing: cubicOut,
    css: (t: number) => `opacity:${t};${y ? `transform:translateY(${(1 - t) * y}px)` : ''}`
  })
</script>

<svelte:window {onkeydown} />

{#if point}
  <!-- It leaves at once (no fade): the click that ends it is followed by a capture of the screen. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="point"
    class:boxing={!!box}
    data-point
    onpointerdown={ondown}
    onpointermove={onmove}
    onpointerup={onup}
    onpointercancel={cancel}
    oncontextmenu={(e) => {
      e.preventDefault()
      cancel()
    }}
    in:fade
  >
    {#if box}
      <div class="box" style="left:{box.x}px;top:{box.y}px;width:{box.width}px;height:{box.height}px"></div>
      <span class="tag cu-ink mono" style="left:{tagLeft(box)}px;top:{tagAbove(box)}px" bind:offsetWidth={tagW}>{Math.round(box.width)} × {Math.round(box.height)}</span>
    {:else if hover}
      <div class="control" style="left:{hover.rect.x}px;top:{hover.rect.y}px;width:{hover.rect.width}px;height:{hover.rect.height}px"></div>
      <span class="tag cu-ink" style="left:{tagLeft(hover.rect)}px;top:{tagAbove(hover.rect)}px" bind:offsetWidth={tagW}>{hover.label}</span>
    {/if}
  </div>
  <div
    class="hint cu-ink"
    class:dragging={!!box}
    role="status"
    in:fade={{ duration: 200, y: -6 }}
  >
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6 2H2v4M14 2h4v4M2 14v4h4M18 14v4h-4M6 10h8M10 6v8" />
    </svg>
    <span>Click a spot or drag to select an area</span>
    <button class="cu-btn small" onclick={cancel}>Cancel <kbd class="cu-kbd">Esc</kbd></button>
    {#if canStop}
      <button class="cu-btn small cu-stop" onclick={() => { cancel(); bridge.press('stop') }}>
        <span aria-hidden="true"></span>Stop
      </button>
    {/if}
  </div>
{/if}

<style>
  /* Only this layer takes input while Point is active. Hide the lesson and status without
     destroying them or re-arming approvals. Their geometry is restored when Point ends. */
  :global(#app:has([data-point]) > :is(.notch, .callout, .frame, .spot)) {
    visibility: hidden;
  }
  .point {
    position: fixed;
    inset: 0;
    cursor: crosshair;
    background: rgb(20 20 36 / 0.12);
    touch-action: none;
  }
  /* While a box is drawn the dim moves to the box's shadow, so the box itself shows clear. */
  .point.boxing {
    background: transparent;
  }
  .box,
  .control {
    position: absolute;
    pointer-events: none;
    border-radius: 6px;
    box-shadow: var(--cu-outline);
  }
  .box {
    border-radius: 2px;
    box-shadow: var(--cu-outline), 0 0 0 200vmax rgb(20 20 36 / 0.2);
  }
  .box::after {
    content: '';
    position: absolute;
    inset: -6px;
    --handle: radial-gradient(circle, var(--cu-accent) 2px, var(--cu-ink) 3px, transparent 4px);
    background: var(--handle) top left, var(--handle) top right, var(--handle) bottom left, var(--handle) bottom right;
    background-size: 8px 8px;
    background-repeat: no-repeat;
  }
  .tag {
    position: absolute;
    max-width: min(360px, 100vw - 16px);
    height: 26px;
    padding: 0 10px;
    border-radius: 9px;
    font-size: 12px;
    font-weight: 500;
    line-height: 26px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
  }
  .mono {
    font-family: var(--cu-mono);
    color: var(--cu-accent);
    font-variant-numeric: tabular-nums;
  }
  .hint {
    position: fixed;
    bottom: 24px;
    left: 0;
    right: 0;
    width: max-content;
    max-width: calc(100vw - 16px);
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 42px;
    padding: 7px 7px 7px 14px;
    border-radius: 21px;
    cursor: default;
    pointer-events: none;
  }
  .hint.dragging {
    visibility: hidden;
  }
  .hint svg {
    flex: none;
    color: var(--cu-accent);
  }
  .hint .cu-btn {
    margin-left: 2px;
    height: 28px;
    pointer-events: auto;
  }
  .hint .cu-kbd {
    color: var(--cu-fg-2);
  }
</style>
