<script lang="ts">
  // The composer's tools chip: what this chat's bot can use (set in Settings › Bots, shown here, not
  // switched), and whether Tomo answers approvals for the user (main/agent/deputy.ts). One chip, one
  // popover: the tools, a way to Settings › Bots, and the approval switch. The chip says
  // "Auto-approve" in blue while the switch is on, so the state shows without opening it.
  //
  // Where the deputy answers, as services/Chat.ts decides it: the job's own words first, else the
  // primary's for everything (Tomo's own chat and new chats included). Turned on in a job's thread, it
  // covers that job; anywhere else, everywhere. Irreversible actions always ask the user.
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import { openSettingsAt } from '@/lib/settingsNav'
  import Icon from './Icon.svelte'
  import { sheet, within } from '@/lib/sheet'

  import type { ComputerMode } from '@shared/computer'

  let { requestedMode = $bindable() }: { requestedMode?: ComputerMode } = $props()
  const modeOptions = [
    { value: undefined, label: 'Auto' },
    { value: 'teach', label: 'Show me' },
    { value: 'do', label: 'Do it' }
  ] as const
  const computerOn = $derived(app.chat.computerEnabled && app.computerSupported)
  const botName = $derived(app.currentBot?.name ?? 'Tomo')
  const tools = $derived([
    ...(app.chat.browserEnabled ? [{ id: 'browser', icon: 'globe' as const, label: 'the browser' }] : []),
    ...(computerOn ? [{ id: 'computer', icon: 'monitor' as const, label: 'your computer' }] : [])
  ])
  const toolsTip = $derived(
    tools.length > 0
      ? `${botName} can use ${tools.map((t) => t.label).join(' and ')}`
      : `${botName} has no tools on. Turn on the browser or computer in Settings › Bots`
  )

  // The approval switch (formerly ApprovalToggle), its logic unchanged.
  const job = $derived(app.view?.session.jobId ? (app.jobs.find((j) => j.id === app.view!.session.jobId) ?? null) : null)
  const everywhere = $derived(app.primaryBot?.approvesForUser ?? null)
  const words = $derived(job?.approvesForUser ?? everywhere)
  const on = $derived(!!words)
  /** What turning it off would end: the job's own grant, or the standing one. */
  const scope = $derived(job?.approvesForUser ? 'job' : 'everywhere')
  const name = $derived(app.primaryBot?.name ?? 'Tomo')

  const approvalTip = $derived(
    on
      ? `${name} answers approvals for you ${scope === 'job' ? 'on this job' : 'everywhere'}, by your words: “${words}”. Irreversible actions still ask you.${
          scope === 'everywhere' && job ? ' Turning it off stops it everywhere.' : ''
        }`
      : `Let ${name} answer approvals for you ${job ? 'on this job' : 'everywhere'}: what the task needs. Irreversible actions still ask you.`
  )
  /** The switch's note: where it applies, and what is never answered for you. Its words are in the tooltip. */
  const approvalNote = $derived(
    on
      ? `${scope === 'job' ? 'On this job' : 'Everywhere'}. Irreversible actions still ask you.${scope === 'everywhere' && job ? ' Off stops it everywhere.' : ''}`
      : `${job ? 'On this job' : 'Everywhere'}. Irreversible actions still ask you.`
  )

  const toggleApproval = () => {
    if (on) void (scope === 'job' && job ? app.stopApproving(job.id) : app.stopApprovingEverywhere())
    else void (job ? app.approveOnJob(job.id) : app.approveEverywhere())
  }

  let open = $state(false)
  let root: HTMLDivElement | undefined = $state()

  const toSettings = () => {
    open = false
    openSettingsAt('bots')
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (open && !within(root, e.target)) open = false
  }}
  onkeydown={(e) => {
    if (open && e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault()
      open = false
    }
  }}
/>

<!-- Esc closes it here first, so the composer's own Esc (cancel voice, start over) never sees it. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="relative flex-none"
  bind:this={root}
  onkeydown={(e) => {
    if (open && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      open = false
    }
  }}
>
  <button
    class="tools"
    class:auto={app.primaryBot && on}
    aria-label="{botName}'s tools{app.primaryBot && on ? ', auto-approve on' : ''}"
    aria-haspopup="true"
    aria-expanded={open}
    data-tools={tools.map((t) => t.id).join(' ') || 'none'}
    data-approver={app.primaryBot ? '' : undefined}
    aria-pressed={app.primaryBot ? on : undefined}
    data-tip-no-label
    use:tip={open ? null : app.primaryBot && on ? approvalTip : toolsTip}
    onclick={() => (open = !open)}
  >
    {#each tools as t (t.id)}<Icon name={t.icon} size={16} />{:else}<Icon name="sliders" size={16} />{/each}
    {#if app.primaryBot && on}
      <span class="sep" aria-hidden="true"></span>
      <Icon name="shieldCheck" size={16} />
      <span class="label">Auto-approve</span>
    {/if}
  </button>

  {#if open}
    <div class="menu up" use:sheet role="dialog" aria-label="{botName}'s tools" data-tools-menu>
      <div class="menu-label">{botName} can use</div>
      <div class="menu-item static">
        <Icon name="globe" size={16} />Browser<span class="state">{app.chat.browserEnabled ? 'On' : 'Off'}</span>
      </div>
      {#if app.computerSupported}
        <div class="menu-item static">
          <Icon name="monitor" size={16} />Computer<span class="state">{computerOn ? 'On' : 'Off'}</span>
        </div>
      {/if}
      {#if app.computerSupported && (computerOn || (app.isPrimary && app.bots.some((b) => b.modules.includes('computer'))))}
        <div class="menu-label">Computer mode for the next message</div>
        <div class="flex gap-1 px-2 pb-2" role="group" aria-label="Computer mode">
          {#each modeOptions as opt (opt.label)}
            <button
              class="btn sm flex-1"
              class:solid={requestedMode === opt.value}
              aria-pressed={requestedMode === opt.value}
              onclick={() => { requestedMode = opt.value; open = false }}
            >{opt.label}</button>
          {/each}
        </div>
      {/if}
      <button class="menu-item" data-tools-settings onclick={toSettings}><Icon name="sliders" size={16} />Change in Settings › Bots</button>
      {#if app.primaryBot}
        <div class="menu-sep"></div>
        <div class="approval" use:tip={approvalTip}>
          <span class="min-w-0 flex-1">
            <span class="block text-body font-medium text-fg">Answer approvals for me</span>
            <span class="block text-caption whitespace-normal text-fg-3">{approvalNote}</span>
          </span>
          <button class="switch" role="switch" aria-checked={on} aria-label="{name} approves for you" data-approver-switch onclick={toggleApproval}></button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* The chip: quiet tool icons; blue with "Auto-approve" while Tomo answers approvals. */
  .tools {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: var(--h-sm);
    padding: 0 8px;
    border-radius: 999px;
    color: var(--fg-3);
    white-space: nowrap;
    transition:
      background-color 150ms,
      color 150ms;
  }
  .tools:hover,
  .tools[aria-expanded='true'] {
    background: var(--wash);
    color: var(--fg);
  }
  .tools.auto {
    background: var(--blue-wash);
    color: var(--blue-fg);
  }
  .tools.auto:hover,
  .tools.auto[aria-expanded='true'] {
    background: color-mix(in srgb, var(--blue) 16%, transparent);
    color: var(--blue-fg);
  }
  .sep {
    width: 1px;
    height: 16px;
    background: var(--line-2);
  }
  .tools.auto .sep {
    background: currentColor;
    opacity: 0.3;
  }
  .label {
    font-size: var(--t-caption);
    line-height: var(--lh-caption);
    font-weight: 500;
  }
  /* A narrow composer keeps the shield and drops the word. */
  @container (max-width: 480px) {
    .label {
      display: none;
    }
  }

  /* The one menu, opening up from the chip. */
  .menu.up {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    z-index: 50;
    width: 288px;
  }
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
