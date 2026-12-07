<script lang="ts">
  // The composer's +: one place for what can be added to a message or started from it, as the one
  // menu (a title and a note per row). Files still drop and paste in.
  //
  // Point (main's computer/point.ts) lives here too, while computer use is on in the chat: the user
  // marks a spot or a box on their screen, and it goes into the next message as a marked image and a
  // note with its coordinates. Ctrl+P (Cmd+P on a Mac) starts it, or cancels the one under way, with
  // the menu shut; the + shows the crosshair while it is on.
  import { tick } from 'svelte'
  import { modKey, shortcut } from '@/lib/keys'
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import Icon, { type IconName } from './Icon.svelte'
  import { sheet, within } from '@/lib/sheet'

  let {
    onattach,
    point = false,
    onpointadded
  }: {
    onattach: () => void
    /** Offers Point (and its shortcut): computer use is on in this chat. */
    point?: boolean
    /** A Point's mark landed in the draft. */
    onpointadded?: () => void
  } = $props()

  let open = $state(false)
  let cursor = $state(0)
  let root: HTMLDivElement | undefined = $state()
  let list: HTMLDivElement | undefined = $state()

  const togglePoint = () => void app.attempt(() => window.api.computer.point())

  type Item = { id: string; icon: IconName; title: string; note: string; kbd?: string; checked?: boolean; run: () => void }
  const items = $derived<Item[]>([
    { id: 'attach', icon: 'paperclip', title: 'Attach files', note: 'Images, PDFs, text, code or video', run: onattach },
    ...(point
      ? [
          {
            id: 'point',
            icon: 'crosshair' as const,
            title: app.pointing ? 'Cancel pointing' : 'Point at something',
            note: app.pointing ? 'Pointing now: nothing is added' : 'On your screen, for Tomo to see',
            kbd: shortcut('P'),
            checked: app.pointing,
            run: togglePoint
          }
        ]
      : []),
    {
      id: 'record',
      icon: 'record',
      title: 'Record a skill',
      note: app.recording && !app.recordingHere ? 'Stops the recording in the other chat' : "Save a task's steps for bots to reuse",
      run: () => app.startRecording()
    }
  ])

  const choose = (i: number) => {
    open = false
    items[i]?.run()
  }

  const toggle = async () => {
    open = !open
    cursor = 0
    await tick()
    list?.focus()
  }

  const onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      cursor = (cursor + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      choose(cursor)
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      open = false
    }
  }

  // Once a mark is in the draft, the composer takes focus for the message about it.
  let seen = app.pointAdded
  $effect(() => {
    if (app.pointAdded === seen) return
    seen = app.pointAdded
    if (point) onpointadded?.()
  })

  const onWindowKey = (e: KeyboardEvent) => {
    if (!point || !modKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'p' || app.settingsOpen) return
    e.preventDefault()
    if (!e.repeat) togglePoint()
  }
</script>

<svelte:window
  onkeydown={onWindowKey}
  onpointerdown={(e) => {
    if (open && !within(root, e.target)) open = false
  }}
/>

<div class="relative flex-none" bind:this={root} data-add-menu>
  <button
    class="add {open ? 'open' : ''} {point && app.pointing ? 'pointing' : ''}"
    aria-label="Add"
    aria-haspopup="menu"
    aria-expanded={open}
    data-pointing={point ? app.pointing : undefined}
    data-tip-no-label
    use:tip={open ? null : point && app.pointing ? { text: 'Pointing at your screen', kbd: shortcut('P') } : point ? 'Attach files, point, or record a skill' : 'Attach files or record a skill'}
    onclick={toggle}
  >
    {#if point && app.pointing && !open}
      <Icon name="crosshair" size={16} />
    {:else}
      <Icon name="plus" size={16} class="transition-transform duration-200 {open ? 'rotate-45' : ''}" />
    {/if}
  </button>
  {#if open}
    <div bind:this={list} class="menu up outline-none" use:sheet role="menu" data-add-list tabindex="-1" {onkeydown}>
      {#each items as item, i (item.id)}
        <button
          type="button"
          role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked}
          tabindex="-1"
          class="menu-item tall {i === cursor ? 'on' : ''}"
          data-add={item.id}
          onpointerenter={(e) => e.pointerType === 'mouse' && (cursor = i)}
          onclick={() => choose(i)}
        >
          <Icon name={item.icon} size={16} />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-body text-fg">{item.title}</span>
            <span class="block truncate text-caption text-fg-3">{item.note}</span>
          </span>
          {#if item.kbd}<kbd class="kbd">{item.kbd}</kbd>{/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  /* A 40 round, as the mic and send are. */
  .add {
    display: grid;
    place-items: center;
    width: var(--h-md);
    height: var(--h-md);
    border-radius: 999px;
    color: var(--fg-3);
    transition:
      color 120ms var(--ease-out),
      background-color 120ms var(--ease-out);
  }
  .add:hover,
  .add.open {
    background: var(--wash);
    color: var(--fg);
  }
  /* Point is on: the + shows it, solid, as the Point button did. */
  .add.pointing {
    background: var(--solid);
    color: var(--on-solid);
  }
  .menu.up {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    z-index: 50;
    width: 320px;
  }
  .menu-item.tall {
    height: var(--h-lg);
  }
  .menu-item .kbd {
    margin-left: auto;
    color: var(--fg-3);
  }
</style>
