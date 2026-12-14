<script lang="ts">
  import { app } from '@/lib/store.svelte'
  import BotAvatar from './BotAvatar.svelte'
  import Icon from './Icon.svelte'

  let { close }: { close: () => void } = $props()
  const modes = [
    { id: undefined, label: 'Auto' },
    { id: 'teach', label: 'Show me' },
    { id: 'do', label: 'Do it' }
  ] as const
</script>

<div data-column data-group-tools>
  <div class="column-title"><Icon name="monitor" size={16} />Computer</div>
  {#if !app.computerSupported}
    <p class="px-2 pb-2 text-caption text-fg-3">Computer use is unavailable on this device.</p>
  {:else if !app.groupOperators.length}
    <p class="px-2 pb-2 text-caption text-fg-3">Enable Computer for a member in bot settings to choose an operator.</p>
  {:else}
    <p class="px-2 pb-2 text-caption text-fg-3">Choose one operator for your next message. It can see your screen and use apps, files and commands under its permissions.</p>
    <button class="menu-item" aria-pressed={!app.groupComputer} onclick={() => { app.groupComputer = undefined; close() }}>
      <Icon name="lock" size={16} />Off
      {#if !app.groupComputer}<Icon name="check" size={16} class="ml-auto" />{/if}
    </button>
    {#each app.groupOperators as bot (bot.id)}
      {@const selected = app.groupComputer?.operatorId === bot.id}
      <button class="menu-item" data-group-operator={bot.name} aria-pressed={selected}
        onclick={() => (app.groupComputer = { operatorId: bot.id, mode: app.groupComputer?.mode })}>
        <BotAvatar {bot} size={20} />
        <span class="truncate">{bot.name}</span>
        {#if selected}<Icon name="check" size={16} class="ml-auto" />{/if}
      </button>
      {#if selected}
        <div class="flex gap-1 px-2 pb-2" role="group" aria-label="Computer mode">
          {#each modes as option}
            <button class="btn sm flex-1" data-group-computer-mode={option.id ?? 'auto'}
              class:solid={app.groupComputer?.mode === option.id} aria-pressed={app.groupComputer?.mode === option.id}
              onclick={() => { app.groupComputer = { operatorId: bot.id, mode: option.id }; close() }}>
              {option.label}
            </button>
          {/each}
        </div>
      {/if}
    {/each}
  {/if}
  <button class="menu-item" data-group-permissions onclick={() => { close(); app.showGroupPanel('members') }}>
    <Icon name="shield" size={16} />Member permissions
  </button>
</div>
