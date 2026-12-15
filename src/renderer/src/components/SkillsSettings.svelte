<script lang="ts">
  import { onMount } from 'svelte'
  import { skillTemplates } from '@shared/skills'
  import { app } from '@/lib/store.svelte'
  import { confirmAction } from '@/lib/confirm.svelte'
  import { tip } from '@/lib/tooltip'
  import BotAvatar from './BotAvatar.svelte'
  import Icon from './Icon.svelte'

  onMount(() => void app.loadSkills())

  const remove = async (id: string, name: string) => {
    if (await confirmAction({ title: `Delete “${name}”?`, body: 'Bots stop using it. This can’t be undone.', confirm: 'Delete', danger: true })) await app.removeSkill(id)
  }
</script>

<section id="settings-skills">
  <header class="pane-head">
    <div class="flex items-center gap-4 max-sm:contents">
      <h3 class="t-title">Skills</h3>
      <button class="btn sm:ml-auto max-sm:order-last max-sm:mt-2 max-sm:self-start" onclick={() => app.newSkill()} data-skill-new><Icon name="plus" size={16} />New skill</button>
    </div>
    <p>
      Start from a template or write your own steps. To turn a bot’s replies and actions into a skill, choose Record a skill from the chat’s + menu.
    </p>
  </header>
  <div class="sec-head"><h4 class="t-heading">DaVinci Resolve</h4></div>
  <div class="group-card">
    {#each skillTemplates as template (template.templateId)}
      <div class="srow flex-wrap">
        <div class="l min-w-48 flex-1">
          <b>{template.name}</b>
          <span>{template.when}</span>
        </div>
        <button class="btn" onclick={() => app.newSkill(template)} data-skill-template={template.templateId}>Review template</button>
      </div>
    {/each}
  </div>
  {#if app.skills.length > 0}
    <div class="sec-head"><h4 class="t-heading">Saved skills</h4></div>
    <div class="group-card" data-skills>
      {#each app.skills as s (s.id)}
        {@const bot = s.botId ? app.bots.find((b) => b.id === s.botId) : null}
        <div class="srow !items-start" data-skill={s.id}>
          <div class="flex min-w-0 flex-1 gap-4">
            {#if bot}<span class="shrink-0"><BotAvatar {bot} size={24} /></span>{/if}
            <div class="l min-w-0">
              <b>{s.name}</b>
              <span>{s.groupId ? 'Group · ' + (app.groups.find((g) => g.id === s.groupId)?.title ?? 'Group only') : bot ? bot.name : 'Every bot'}{s.uses ? ` · loaded ${s.uses}×` : ' · not loaded yet'}</span>
              {#if s.when}<span class="!mt-2 line-clamp-2 !text-fg-2">{s.when}</span>{/if}
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button class="icon-btn" use:tip={'Edit'} onclick={() => app.editSkill(s)}><Icon name="edit" size={16} /></button>
            <button class="icon-btn hover:!text-danger" use:tip={'Delete'} onclick={() => remove(s.id, s.name)}><Icon name="trash" size={16} /></button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</section>
