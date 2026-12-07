<script lang="ts">
  import { tick } from 'svelte'
  import { MODELS, modelName } from '@shared/models'
  import Icon from './Icon.svelte'
  import { sheet, within } from '@/lib/sheet'

  let {
    value,
    onchange,
    block = false,
    placement = 'down',
    noneLabel
  }: {
    value: string
    onchange: (id: string) => void
    block?: boolean
    placement?: 'up' | 'down'
    /** Offers an empty choice with this label (value ''). */
    noneLabel?: string
  } = $props()

  const choices = $derived([...(noneLabel ? [{ id: '', name: noneLabel, note: '' }] : []), ...MODELS])
  const label = $derived(value === '' && noneLabel ? noneLabel : modelName(value))

  let open = $state(false)
  let cursor = $state(0)
  let root: HTMLDivElement | undefined = $state()
  let list: HTMLUListElement | undefined = $state()

  const pick = (id: string) => {
    onchange(id)
    open = false
  }

  const toggle = async () => {
    open = !open
    cursor = Math.max(0, choices.findIndex((m) => m.id === value))
    await tick()
    list?.focus()
  }

  const onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      cursor = Math.min(choices.length - 1, Math.max(0, cursor + (e.key === 'ArrowDown' ? 1 : -1)))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const m = choices[cursor]
      if (m) pick(m.id)
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      open = false
    }
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (open && !within(root, e.target)) open = false
  }}
/>

<div class="relative {block ? 'w-full' : 'min-w-0'}" bind:this={root} data-model-picker>
  <button
    type="button"
    class="picker {block ? 'block-picker' : ''}"
    onclick={toggle}
    aria-haspopup="listbox"
    aria-expanded={open}
  >
    <span class="truncate {block ? 'text-fg' : ''}">{label}</span>
    <Icon name="chevronDown" size={16} class="flex-none text-fg-3 transition-transform duration-200 {open ? 'rotate-180' : ''} {block ? 'ml-auto' : ''}" />
  </button>

  {#if open}
    <ul
      bind:this={list}
      class="menu pick outline-none {placement === 'up' ? 'up' : 'down'}"
      use:sheet
      role="listbox"
      tabindex="-1"
      {onkeydown}
    >
      {#each choices as m, i (m.id)}
        <li role="option" aria-selected={m.id === value}>
          <button
            type="button"
            tabindex="-1"
            class="menu-item {m.note ? 'tall' : ''} {i === cursor ? 'on' : ''}"
            onpointerenter={(e) => e.pointerType === 'mouse' && (cursor = i)}
            onclick={() => pick(m.id)}
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium {m.id ? 'text-fg' : 'text-fg-2'}">{m.name}</span>
              {#if m.note}<span class="block truncate text-caption text-fg-3">{m.note}</span>{/if}
            </span>
            <Icon name="check" size={16} class={m.id === value ? 'text-fg' : 'opacity-0'} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  /* A 32 pill: the model's name and a chevron. */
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
