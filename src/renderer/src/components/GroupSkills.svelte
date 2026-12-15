<script lang="ts">
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import Icon from './Icon.svelte'

  let { id, overlay }: { id: string; overlay: boolean } = $props()
  const skills = $derived([
    ...app.groupSkills.filter((s) => s.groupId === id),
    ...app.groupSkills.filter((s) => !s.groupId),
    ...app.skills.filter((s) => s.botId && app.group?.memberIds.includes(s.botId))
  ])
  const select = (skillId: string) => {
    app.groupSkillId = skillId
    if (overlay) app.togglePanel()
  }
  const record = () => {
    app.startRecording()
    if (overlay) app.togglePanel()
  }
</script>

<div class="space-y-3">
  <h3 class="t-heading">Learn a skill</h3>
  <p class="text-fg-2">Turn a task into reusable steps. Review what gets saved and choose who can use it.</p>
  <div class="flex flex-wrap gap-2">
    <button class="btn" data-group-learn disabled={!app.canLearnGroup} onclick={() => app.learnGroup()}>
      <Icon name="sparkle" size={16} />From last discussion
    </button>
    <button class="btn" data-group-record disabled={!!app.recording || app.demonstrating || app.draftingSkill || app.groupReadOnly} onclick={record}>
      <Icon name="record" size={16} />{app.recordingHere ? 'Recording' : 'Record a task'}
    </button>
    <button class="btn" data-group-skill-new disabled={app.groupReadOnly || app.draftingSkill}
      onclick={() => app.newSkill({ groupId: id, name: '', steps: '', when: '', botId: null, sourceSessionId: null })}>
      <Icon name="plus" size={16} />Write steps
    </button>
  </div>
  {#if app.draftingSkill}
    <p class="thinking text-caption" role="status">Writing up the steps…</p>
  {:else if app.group?.run?.status !== 'complete'}
    <p class="text-caption text-fg-3">Finish a discussion to learn from it.</p>
  {/if}
</div>
<section>
  <h3 class="t-heading">Available skills</h3>
  <p class="mt-1 text-caption text-fg-3">Bots match skills automatically. Choose Use for the next message. Computer access is separate.</p>
  <div class="divide-y divide-line">
    {#each skills as skill (skill.id)}
      {@const owner = skill.botId && app.groupMembers.find((bot) => bot.id === skill.botId)}
      <article class="space-y-1.5 py-4" data-group-skill={skill.id}>
        <div class="flex items-center gap-2">
          <h4 class="min-w-0 flex-1 break-words font-medium">{skill.name}</h4>
          <button class="icon-btn xs" aria-label="Edit {skill.name}" use:tip={'Edit saved steps'} onclick={() => app.editSkill(skill)}>
            <Icon name="edit" size={16} />
          </button>
          {#if !owner}
            <button class="btn sm" data-group-use disabled={app.groupReadOnly} onclick={() => select(skill.id)}>
              {app.groupSkillId === skill.id ? 'Selected' : 'Use'}
            </button>
          {/if}
        </div>
        <p class="break-words text-caption text-fg-3">{skill.groupId ? 'This group' : owner ? owner.name + ' only' : 'Every bot'} · {skill.uses ? `Loaded ${skill.uses}×` : 'Not used yet'}</p>
        {#if skill.when}<p class="line-clamp-3 break-words text-fg-2">{skill.when}</p>{/if}
        <details>
          <summary class="cursor-pointer text-caption text-fg-2">Steps and history</summary>
          <p class="my-2 max-h-52 overflow-y-auto whitespace-pre-wrap break-words text-fg-2">{skill.steps}</p>
          <p class="text-caption text-fg-3">Saved {new Date(skill.createdAt).toLocaleDateString()}{skill.sourceSessionId === id ? ' from this group' : ''}</p>
          {#if skill.updatedAt !== skill.createdAt}<p class="text-caption text-fg-3">Updated {new Date(skill.updatedAt).toLocaleString()}</p>{/if}
          {#if skill.lastUsedAt}<p class="text-caption text-fg-3">Last loaded {new Date(skill.lastUsedAt).toLocaleString()}</p>{/if}
        </details>
        {#if skill.groupId && !skill.templateId && app.canLearnGroup}
          <button class="btn sm" data-group-skill-update onclick={() => app.learnGroup(skill.id)}>Update from last discussion</button>
        {/if}
      </article>
    {:else}
      <p class="pt-5 text-fg-3">No skills available yet.</p>
    {/each}
  </div>
</section>
