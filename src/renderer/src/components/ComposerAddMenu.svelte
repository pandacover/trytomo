<script lang="ts">
  import type { ComputerMode } from '@shared/computer'
  import ComposerMenu from './ComposerMenu.svelte'
  import GroupTools from './GroupTools.svelte'
  import ToolOptions from './ToolOptions.svelte'
  import { modKey, shortcut } from '@/lib/keys'
  import { app } from '@/lib/store.svelte'
  import Icon, { type IconName } from './Icon.svelte'

  let {
    requestedMode = $bindable(),
    onattach,
    point = false,
    onpointadded
  }: {
    requestedMode?: ComputerMode
    onattach: () => void
    /** Offers Point (and its shortcut): computer use is on in this chat. */
    point?: boolean
    /** A Point's mark landed in the draft. */
    onpointadded?: () => void
  } = $props()

  const togglePoint = () => void app.attempt(() => window.api.computer.point())

  type Item = { id: string; icon: IconName; title: string; note: string; kbd?: string; checked?: boolean; disabled?: boolean; run: () => void }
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
            disabled: app.demonstrating,
            run: togglePoint
          }
        ]
      : []),
    {
      id: 'record',
      icon: 'record',
      title: app.group ? 'Record a task' : 'Record a skill',
      disabled: app.demonstrating || app.draftingSkill || app.recordingHere || (!!app.group && !!app.recording),
      note: app.demonstrating ? 'Finish your demonstration first'
        : app.recordingHere || (app.group && app.recording) ? 'A recording is already in progress'
        : app.recording ? 'Stops the recording in the other chat' : 'From bot replies and actions in this chat',
      run: () => app.startRecording()
    },
    ...(window.api.remote.here ? [] : [{
      id: 'demonstrate',
      icon: 'pointer' as const,
      title: 'Demonstrate a skill',
      note: app.demonstrating ? 'Finish your demonstration first'
        : app.pointing ? 'Finish pointing first'
        : !app.canDemonstrate ? 'Finish the chat recording first' : 'From your clicks in other apps',
      disabled: !app.canDemonstrate,
      run: () => void app.demonstrate('start')
    }]),
    ...(app.group ? [
      { id: 'learn', icon: 'sparkle' as const, title: 'Learn a skill', note: 'From the last completed discussion',
        disabled: !app.canLearnGroup, run: () => void app.learnGroup() },
      { id: 'skills', icon: 'note' as const, title: 'Group skills', note: 'Choose or edit saved steps', run: () => app.showGroupPanel('skills') },
      { id: 'memory', icon: 'brain' as const, title: 'Group memory', note: 'Notes and shared facts', run: () => app.showGroupPanel('memory') }
    ] : [])
  ])

  // Once a mark is in the draft, the composer takes focus for the message about it.
  let seen = app.pointAdded
  $effect(() => {
    if (app.pointAdded === seen) return
    seen = app.pointAdded
    if (point) onpointadded?.()
  })

  const onWindowKey = (e: KeyboardEvent) => {
    if (!point || app.demonstrating || !modKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'p' || app.settingsOpen || app.groupEditor || app.skillDraft || app.findOpen) return
    e.preventDefault()
    if (!e.repeat) togglePoint()
  }
  const approving = $derived(!app.group && !!app.primaryBot?.approvesForUser)
</script>

<svelte:window onkeydown={onWindowKey} />

<ComposerMenu label={approving ? 'Add and tools, auto-approve on' : 'Add and tools'} active={approving || (point && app.pointing)}>
  {#snippet trigger(open)}
    {#if point && app.pointing && !open}
      <Icon name="crosshair" size={16} />
    {:else}
      <Icon name="plus" size={18} class="transition-transform duration-200 {open ? 'rotate-45' : ''}" />
    {/if}
    {#if approving}<Icon name="shieldCheck" size={12} class="absolute right-0 bottom-0" />{/if}
  {/snippet}
  {#snippet children(close)}
    <div data-column>
      <div class="column-title">Add</div>
      {#each items as item (item.id)}
        <button class="menu-item tall" data-add={item.id} disabled={item.disabled} aria-pressed={item.checked} onclick={() => { close(); item.run() }}>
          <Icon name={item.icon} size={16} />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-body text-fg">{item.title}</span>
            <span class="block truncate text-caption text-fg-3">{item.note}</span>
          </span>
          {#if item.kbd}<kbd>{item.kbd}</kbd>{/if}
        </button>
      {/each}
    </div>
    {#if app.group}
      <GroupTools {close} />
    {:else}
      <ToolOptions bind:requestedMode {close} />
    {/if}
  {/snippet}
</ComposerMenu>

<style>
  .menu-item.tall { height: var(--h-lg); }
</style>
