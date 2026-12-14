<script lang="ts">
  import { tick, type Snippet } from 'svelte'
  import { sheet, within } from '@/lib/sheet'
  import { tip } from '@/lib/tooltip'
  import { isTouch } from '@/lib/device'

  let { label, trigger, children, right = false, active = false, onopen }: {
    label: string
    trigger: Snippet<[boolean]>
    children: Snippet<[() => void]>
    right?: boolean
    active?: boolean
    onopen?: () => void
  } = $props()

  const id = $props.id()
  let root: HTMLDivElement
  let button: HTMLButtonElement
  let panel: HTMLDivElement | undefined = $state()
  let open = $state(false)

  const dismiss = () => {
    open = false
    button.focus({ preventScroll: true })
  }

  const toggle = async () => {
    if (open) return dismiss()
    open = true
    onopen?.()
    await tick()
    const first = panel?.querySelector<HTMLElement>('input, button:not(:disabled)')
    if (isTouch() && panel) panel.focus({ preventScroll: true })
    else first?.focus({ preventScroll: true })
    const selected = panel?.querySelector<HTMLElement>('[data-model-list] [aria-pressed="true"]')
    const list = selected?.parentElement
    if (selected && list) list.scrollTop += Math.max(0, selected.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom)
  }

  const onkeydown = (e: KeyboardEvent) => {
    if (!panel) return
    const target = e.target as HTMLElement
    const column = target.closest('[data-column]')
    if (e.key === 'Escape') dismiss()
    else if (target instanceof HTMLInputElement && e.key === 'Enter') {
      column?.querySelector('button')?.click()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (target instanceof HTMLInputElement) return
      const next = panel.querySelectorAll('[data-column]')[e.key === 'ArrowLeft' ? 0 : 1]
      const selected = next?.querySelector<HTMLElement>('[aria-pressed="true"]')
      const first = selected ?? next?.querySelector<HTMLElement>('input, button:not(:disabled)')
      first?.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...(column ?? panel).querySelectorAll<HTMLElement>('input, button:not(:disabled)')]
      const i = items.indexOf(target)
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    } else return
    e.stopPropagation()
    e.preventDefault()
  }
</script>

<svelte:window
  onpointerdown={(e) => { if (open && !within(root, e.target)) open = false }}
  onfocusin={(e) => { if (open && !within(root, e.target)) open = false }}
/>

<div bind:this={root} class={right ? 'min-w-0' : 'shrink-0'} data-model-picker={right || undefined} data-add-menu={!right || undefined}>
  <button
    bind:this={button}
    type="button"
    class="trigger relative"
    class:right
    class:active
    aria-label={label}
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-controls={open ? id : undefined}
    use:tip={open || right ? null : label}
    onclick={toggle}
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        void toggle()
      }
    }}
  >
    {@render trigger(open)}
  </button>
  {#if open}
    <div {id} bind:this={panel} class="menu popover" class:right use:sheet role="dialog" tabindex="-1" aria-label={right ? 'Model and reasoning' : 'Add and tools'} {onkeydown}>
      {@render children(dismiss)}
    </div>
  {/if}
</div>

<style>
  .trigger {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: var(--h-md);
    height: var(--h-md);
    border-radius: 999px;
    color: var(--fg-2);
    transition: background-color 120ms, color 120ms;
  }
  .trigger.right {
    width: auto;
    max-width: 100%;
    height: var(--h-sm);
    padding: 0 8px 0 12px;
    font-size: var(--t-body);
    font-weight: 500;
  }
  .trigger:hover, .trigger[aria-expanded='true'] {
    background: var(--wash);
    color: var(--fg);
  }
  .trigger.active {
    background: var(--blue-wash);
    color: var(--blue-fg);
  }
  :global(:root[data-touch]) .trigger {
    min-height: 40px;
  }
  :global(:root[data-touch]) .trigger:not(.right) {
    min-width: 40px;
  }
  .popover {
    position: absolute;
    bottom: 100%;
    left: 8px;
    width: min(564px, 100cqw);
    max-height: min(384px, calc(50dvh - var(--bar-h) - 8px));
    padding: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
    overflow: hidden;
    border-radius: 14px;
    background: color-mix(in srgb, var(--canvas) 78%, transparent);
    backdrop-filter: blur(18px) saturate(125%);
    box-shadow: inset 0 1px var(--glass-edge), 0 0 0 1px var(--glass-ring), 0 12px 44px -12px rgb(24 24 55 / 0.24);
  }
  .popover.right {
    left: auto;
    right: clamp(8px, calc(100cqw - 532px), 96px);
    width: min(540px, 100cqw);
    grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }
  .popover :global([data-column]) {
    min-width: 0;
    min-height: 0;
    padding: 0 8px 8px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .popover :global([data-column] + [data-column]) {
    border-left: 1px solid var(--ring);
  }
  .popover :global(.column-title) {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 42px;
    flex: none;
    padding: 0 6px;
    margin: 0 2px 6px;
    color: var(--fg-3);
    font-size: var(--t-body);
    font-weight: 500;
    border-bottom: 1px solid var(--ring);
  }
  @container (max-width: 500px) {
    .popover:not(.right) { display: block; overflow-y: auto; }
    .popover:not(.right) :global([data-column] + [data-column]) { border-left: 0; }
  }
  @media (max-width: 640px) {
    .popover { display: block; }
    .popover.right { display: grid; grid-template-columns: 55% 45%; }
    .popover:not(.right) :global([data-column] + [data-column]) { border-left: 0; }
  }
  @container (max-width: 440px) {
    .trigger.right { padding: 0 4px; font-size: var(--t-caption); }
  }
</style>
