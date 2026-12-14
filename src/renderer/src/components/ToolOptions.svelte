<script lang="ts">
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import { openBotSettings } from '@/lib/settingsNav'
  import Icon from './Icon.svelte'

  import type { ComputerMode } from '@shared/computer'

  let { requestedMode = $bindable(), close }: { requestedMode?: ComputerMode; close: () => void } = $props()
  const modeOptions = [
    { value: undefined, label: 'Auto' },
    { value: 'teach', label: 'Show me' },
    { value: 'do', label: 'Do it' }
  ] as const
  const computerOn = $derived(app.chat.computerEnabled && app.computerSupported)
  const botName = $derived(app.currentBot?.name ?? 'Tomo')
  const name = $derived(app.primaryBot?.name ?? 'Tomo')

  const on = $derived(!!app.primaryBot?.approvesForUser)
  const toSettings = () => {
    close()
    if (app.currentBot) openBotSettings(app.currentBot.id)
  }
</script>

<div data-tools-menu data-column>
  <div class="column-title">Tools<span class="ml-auto truncate text-caption">{botName}</span></div>
  <div class="menu-item static">
    <Icon name="globe" size={16} />Browser<span class="state">{app.chat.browserEnabled ? 'On' : 'Off'}</span>
  </div>
  {#if app.computerSupported}
    <div class="menu-item static">
      <Icon name="monitor" size={16} />Computer<span class="state">{computerOn ? 'On' : 'Off'}</span>
    </div>
  {/if}
  {#if app.computerSupported && (computerOn || (app.isPrimary && app.bots.some((b) => b.modules.includes('computer'))))}
    <div class="menu-label">Next message</div>
    <div class="flex gap-1 px-2 pb-2" role="group" aria-label="Computer mode">
      {#each modeOptions as opt (opt.label)}
        <button
          class="btn sm flex-1"
          class:solid={requestedMode === opt.value}
          aria-pressed={requestedMode === opt.value}
          onclick={() => { requestedMode = opt.value; close() }}
        >{opt.label}</button>
      {/each}
    </div>
  {/if}
  <button class="menu-item" data-tools-settings onclick={toSettings}><Icon name="settings" size={16} />Manage tools</button>
  {#if app.primaryBot}
    <div class="menu-sep"></div>
    <div class="approval" use:tip={app.primaryBot.approvesForUser}>
      <span class="min-w-0 flex-1">
        <span class="block text-body font-medium text-fg">Answer approvals for me</span>
        <span class="block text-caption whitespace-normal text-fg-3">Everywhere. Irreversible actions still ask you.</span>
      </span>
      <button class="switch" role="switch" aria-checked={on} aria-label="{name} approves for you" data-approver-switch onclick={() => on ? app.stopApprovingEverywhere() : app.approveEverywhere()}></button>
    </div>
  {/if}
</div>

<style>
  .menu-item.static {
    cursor: default;
  }
  .menu-item.static:hover {
    background: transparent;
    color: var(--fg-2);
  }
  .state {
    margin-left: auto;
    font-size: var(--t-caption);
    line-height: var(--lh-caption);
    color: var(--fg-3);
  }
  .approval {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 8px;
  }
</style>
