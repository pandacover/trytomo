<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { GroupInfo, Session } from '@shared/types'
  import { modelName } from '@shared/models'
  import { RULE_GROUPS, ruleValue } from '@shared/rules'
  import { app } from '@/lib/store.svelte'
  import { openBotSettings } from '@/lib/settingsNav'
  import { tip } from '@/lib/tooltip'
  import BotAvatar from './BotAvatar.svelte'
  import GroupActivity from './GroupActivity.svelte'
  import GroupMemory from './GroupMemory.svelte'
  import GroupSkills from './GroupSkills.svelte'
  import Icon from './Icon.svelte'

  let { session, group, tabs, overlay }: { overlay: boolean; session: Session; group: GroupInfo; tabs: Snippet } = $props()
  const sections = [
    ['members', 'Members'], ['memory', 'Memory'], ['skills', 'Skills'], ['activity', 'Activity']
  ] as const
  const permissions = RULE_GROUPS.filter((g) => g.needs === 'computer').flatMap((g) => g.items)
</script>

<section class="@container flex h-full min-w-0 flex-col" aria-label="Group details" data-group-details>
  <header class="flex h-12 shrink-0 items-center gap-2 px-2">
    {@render tabs()}
  </header>
  <div class="details mx-auto flex min-h-0 w-full max-w-[600px] flex-1 flex-col">
    <div class="flex min-h-12 items-center gap-2 px-5">
      <h2 class="t-title min-w-0 flex-1 truncate">{session.title}</h2>
      {#if !group.archived}
        <button class="icon-btn" disabled={app.streaming} aria-label="Edit members and roles"
          use:tip={'Edit members, roles and limits'} onclick={() => (app.groupEditor = session)}>
          <Icon name="edit" size={16} />
        </button>
      {/if}
    </div>
    <nav class="mx-4 flex shrink-0 justify-between border-b border-line" aria-label="Group sections">
      {#each sections as [id, label]}
        <button class="section" class:selected={app.groupSection === id} aria-pressed={app.groupSection === id}
          data-group-section={id} onclick={() => (app.groupSection = id)}>
          {label}
          {#if id === 'activity' && group.run?.status === 'running'}<span class="inline-block size-1.5 rounded-full bg-blue"></span>{/if}
        </button>
      {/each}
    </nav>
    {#key app.groupSection}
      <div class="body min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 pt-5 pb-12 text-body">
        {#if app.groupSection === 'members'}
          <p class="text-fg-2">Only the operator you choose in the composer can use your computer. Access ends with that request.</p>
          <div class="divide-y divide-line">
            {#each app.groupMembers as bot (bot.id)}
              {@const eligible = bot.modules.includes('computer')}
              {@const model = bot.model ?? app.settings?.settings.defaultModel}
              <div class="flex items-start gap-3 py-4 first:pt-0">
                <BotAvatar {bot} size={32} />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="t-strong truncate">{bot.name}</span>
                    {#if bot.id === group.leadId}<span class="text-caption text-blue-fg">Lead</span>{/if}
                    <button class="icon-btn xs ml-auto" use:tip={'Manage bot permissions'} aria-label="Settings for {bot.name}" onclick={() => openBotSettings(bot.id)}>
                      <Icon name="settings" size={16} />
                    </button>
                  </div>
                  {#if group.roles?.[bot.id]}<p class="mb-1 break-words text-fg-2">{group.roles[bot.id]}</p>{/if}
                  <p class="truncate text-caption text-fg-3">{model ? modelName(model) : 'Default model'}{bot.effort ? ' · ' + bot.effort : ''}</p>
                  {#if eligible}
                    <details class="mt-1">
                      <summary class="cursor-pointer text-caption text-fg-2">Computer permissions</summary>
                      <dl class="space-y-1.5 pt-2 text-caption text-fg-2">
                        {#each permissions as rule}
                          <div class="flex items-baseline justify-between gap-2">
                            <dt>{rule.label}</dt><dd class="font-medium capitalize">{ruleValue(bot.rules, rule.id)}</dd>
                          </div>
                        {/each}
                      </dl>
                    </details>
                  {:else}
                    <p class="mt-1 text-caption text-fg-3">Computer off</p>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
          <p class="text-caption text-fg-3">Messages, files and group notes are shared here. Direct chats stay private. Change a bot’s model and permissions in its settings.</p>
        {:else if app.groupSection === 'memory'}
          <GroupMemory id={session.id} {group} />
        {:else if app.groupSection === 'skills'}
          <GroupSkills id={session.id} {overlay} />
        {:else}
          <GroupActivity {group} {overlay} />
        {/if}
      </div>
    {/key}
  </div>
</section>

<style>
  /* In landscape with the keyboard up, let the header scroll away with the content. */
  @container mobile-viewport (height < 360px) {
    [data-group-details] { overflow-y: auto; overscroll-behavior: contain; }
    .details, .body { flex: none; }
    .body { overflow: visible; }
  }
  :global([data-touch]) .body :global(:is(.btn, .icon-btn, summary)) { min-height: 40px; }
  :global([data-touch]) .body :global(.icon-btn) { min-width: 40px; }
  .section {
    padding: 10px 4px;
    color: var(--fg-3);
    font-size: var(--t-body);
    font-weight: 500;
    border-bottom: 2px solid transparent;
  }
  .section:hover, .selected { color: var(--fg); }
  .selected { border-color: var(--fg); }
  @container (width < 360px) {
    .section { font-size: var(--t-caption); padding-inline: 2px; }
  }
</style>
