<script lang="ts" generics="T extends { id: string; name: string; note?: string }">
  import { tick, type Snippet } from 'svelte'
  import { sheet, within } from '@/lib/sheet'
  import { widthWatch } from '@/lib/device'
  import Icon from './Icon.svelte'

  let {
    title, choices, label, value, onchange, icon, field, block = false, placement = 'down',
    open = $bindable(false), onopen, status, ...attrs
  }: {
    title: string
    choices: readonly T[]
    label: string
    value: string
    onchange: (id: string) => void
    icon?: Snippet<[T]>
    field?: string
    block?: boolean
    placement?: 'up' | 'down'
    open?: boolean
    onopen?: () => void
    status?: string
    [attr: `data-${string}`]: boolean | string
  } = $props()

  const id = $props.id()
  const widened = widthWatch()
  const selected = $derived(choices.find((item) => item.id === value))
  let cursor = $state(0)
  let root: HTMLDivElement
  let trigger: HTMLButtonElement
  let list: HTMLDivElement | undefined = $state()

  const move = (index: number) => {
    cursor = Math.max(0, Math.min(index, choices.length - 1))
    list?.children[cursor]?.scrollIntoView({ block: 'nearest' })
  }

  const toggle = async () => {
    open = !open
    if (!open) return
    prefix = ''
    onopen?.()
    cursor = Math.max(0, choices.findIndex((item) => item.id === value))
    await tick()
    if (list && !list.classList.contains('sheet')) {
      const rect = trigger.getBoundingClientRect()
      const above = rect.top - 16
      const below = window.innerHeight - rect.bottom - 16
      if (placement === 'down' && below < list.offsetHeight && above > below) {
        list.style.top = 'auto'
        list.style.bottom = 'calc(100% + 8px)'
      }
      if (list.getBoundingClientRect().left < 8) list.style.right = (rect.right - list.offsetWidth - 8) + 'px'
    }
    list?.focus({ preventScroll: true })
    move(cursor)
  }

  // Live choices can arrive after opening. Preserve the highlighted item when possible.
  let previous: readonly T[] = []
  $effect(() => {
    const next = choices
    if (open && previous !== next && list) {
      const active = previous[cursor]?.id
      const index = next.findIndex((item) => item.id === active)
      move(index < 0 ? next.findIndex((item) => item.id === value) : index)
    }
    previous = next
  })

  const dismiss = () => {
    open = false
    trigger.focus({ preventScroll: true })
  }

  const pick = (item: T) => {
    dismiss()
    onchange(item.id)
  }

  let prefix = ''
  let lastKey = 0
  const onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(cursor + 1)
    else if (e.key === 'ArrowUp') move(cursor - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(choices.length - 1)
    else if (e.key === 'Enter' || e.key === ' ') {
      const item = choices[cursor]
      if (item) pick(item)
    } else if (e.key === 'Escape') dismiss()
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      prefix = (e.timeStamp - lastKey < 750 ? prefix : '') + e.key.toLowerCase()
      lastKey = e.timeStamp
      const index = choices.findIndex((item) => (item.name + ' ' + item.id).toLowerCase().includes(prefix))
      if (index >= 0) move(index)
    } else {
      if (e.key === 'Tab') dismiss()
      return
    }
    e.preventDefault()
    e.stopPropagation()
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (open && !within(root, e.target)) open = false
  }}
  onresize={() => widened() && (open = false)}
/>

<div class="relative {block || field ? 'w-full' : 'min-w-0'}" bind:this={root} {...attrs}>
  <button
    bind:this={trigger}
    type="button"
    class={field ? `${field} flex items-center gap-2` : `picker ${block ? 'block-picker' : ''}`}
    onclick={toggle}
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        void toggle()
      }
    }}
    aria-label={`${title}, ${label}`}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={open ? id : undefined}
  >
    {#if selected}{@render icon?.(selected)}{/if}
    <span class="truncate {block || field ? 'text-fg' : ''}">{label}</span>
    <Icon name="chevronDown" size={16} class="flex-none text-fg-3 transition-transform duration-200 {open ? 'rotate-180' : ''} {block || field ? 'ml-auto' : ''}" />
  </button>

  {#if open}
    <div
      {id}
      bind:this={list}
      class="menu pick outline-none {placement} {field ? 'field' : ''}"
      use:sheet
      role="listbox"
      aria-label={title}
      aria-activedescendant={choices.length ? `${id}-${cursor}` : undefined}
      tabindex="-1"
      {onkeydown}
    >
      {#each choices as item, i (item.id)}
        <button
          id="{id}-{i}"
          type="button"
          role="option"
          aria-selected={item.id === value}
          tabindex="-1"
          class="menu-item {item.note ? 'tall' : ''} {i === cursor ? 'on' : ''}"
          onpointermove={(e) => e.pointerType === 'mouse' && (cursor = i)}
          onclick={() => pick(item)}
        >
          {@render icon?.(item)}
          <span class="min-w-0 flex-1">
            <span class="block truncate text-body font-medium {item.id ? 'text-fg' : 'text-fg-2'}">{item.name}</span>
            {#if item.note}<span class="block truncate text-caption text-fg-3">{item.note}</span>{/if}
          </span>
          <Icon name="check" size={16} class={item.id === value ? 'text-fg' : 'opacity-0'} />
        </button>
      {/each}
      {#if status}<div class="px-3 py-2 text-caption text-fg-3" role="presentation">{status}</div>{/if}
    </div>
  {/if}
</div>

<style>
  /* A 32 pill: the selected name and a chevron. */
  .picker {
    display: flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    height: var(--h-sm);
    padding: 0 8px 0 16px;
    border-radius: 999px;
    color: var(--fg-2);
    font-size: var(--t-body);
    line-height: var(--lh-body);
    font-weight: 500;
    transition:
      background-color 120ms,
      color 120ms;
  }
  @container (max-width: 440px) {
    .picker:not(.block-picker) {
      gap: 1px;
      padding: 0 3px;
      font-size: var(--t-caption);
    }
  }
  .picker:hover,
  .picker[aria-expanded='true'] {
    background: var(--wash);
    color: var(--fg);
  }
  /* In a settings row: full width, with a hairline ring. */
  .block-picker {
    width: 100%;
    box-shadow: inset 0 0 0 1px var(--ring-2);
  }
  .menu.pick {
    position: absolute;
    z-index: 50;
    width: 304px;
    max-width: 80vw;
    max-height: min(360px, 45dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .menu.pick.field {
    width: 100%;
    max-height: min(256px, 36dvh);
  }
  .pick.up {
    bottom: calc(100% + 8px);
  }
  .pick.down {
    top: calc(100% + 8px);
  }
  /* Right-aligned to the trigger, so a list wider than a settings picker opens inward. */
  .menu.pick {
    right: 0;
  }
  .menu-item.tall {
    height: var(--h-lg);
  }
</style>
