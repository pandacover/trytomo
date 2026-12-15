<script lang="ts">
  // Templates, recordings and manual edits stay local to the form until Save.
  import { untrack } from 'svelte'
  import { existingTemplate, hasSkillText, skillStepsLimit, SKILL_NAME_CHARS, SKILL_WHEN_CHARS, type SkillDraft } from '@shared/skills'
  import { RESOLVE_GUIDE_ID, joinResolveGuide, resolvePages, splitResolveGuide } from '@shared/resolveGuide'
  import { confirmAction, confirmer } from '@/lib/confirm.svelte'
  import { isTouch } from '@/lib/device'
  import { app } from '@/lib/store.svelte'
  import BotAvatar from './BotAvatar.svelte'
  import Modal from './Modal.svelte'
  import Picker from './Picker.svelte'

  let { draft }: { draft: SkillDraft } = $props()

  // A copy to edit; the store's draft stays as it came until saved (App.svelte keys this on the draft).
  const start = untrack(() => draft)
  let name = $state(start.name)
  let when = $state(start.when)
  const isGuide = start.templateId === RESOLVE_GUIDE_ID
  const maxSteps = skillStepsLimit(start.templateId)
  let parts = $state(isGuide ? splitResolveGuide(start.steps) : null)
  let page = $state(0)
  let plainSteps = $state(start.steps)
  const steps = $derived(parts ? joinResolveGuide(parts) : plainSteps)
  const group = $derived(start.groupId ? app.groups.find((g) => g.id === start.groupId) : undefined)
  let target = $state(start.groupId ? `group:${start.groupId}` : start.botId ?? '')
  const scope = $derived(target.startsWith('group:')
    ? { groupId: target.slice(6), botId: null }
    : { groupId: undefined, botId: target || null })
  let botPickerOpen = $state(false)
  let saving = $state(false)
  const choices = $derived([
    ...(group ? [{ id: `group:${group.id}`, name: group.title, note: 'Only in this group', bot: null }] : []),
    { id: '', name: 'Every bot', bot: null },
    ...app.bots.filter((bot) => !start.groupId || group?.group?.memberIds.includes(bot.id)).map((bot) => ({ id: bot.id, name: bot.name, note: bot.isPrimary ? 'Primary' : '', bot }))
  ])
  const selected = $derived(choices.find((choice) => choice.id === target))

  const conflict = $derived(existingTemplate(app.skills, { ...draft, ...scope }))
  const canSave = $derived(!!selected && !conflict && hasSkillText(name) && hasSkillText(steps) && steps.length <= maxSteps && !saving)
  const close = async () => {
    if (saving || confirmer.open) return
    if (app.reviewingDemonstration && !await confirmAction({
      title: 'Discard this demonstration?', body: 'The captured steps and your edits will be lost.',
      cancel: 'Keep editing', confirm: 'Discard', danger: true
    })) return
    if (app.skillDraft === start) app.closeSkillReview()
  }

  const save = async () => {
    if (!canSave) return
    saving = true
    try {
      await app.saveSkill({ ...draft, name, when, steps, ...scope })
    } finally {
      saving = false
    }
  }

  const focusFirst = (el: HTMLInputElement) => {
    // A touch user may only want to review a template. Wait for a tap to open the keyboard.
    if (isTouch()) return
    el.focus()
    if (!draft.id && el.value) el.select()
  }

  // Capture, before Settings' own Escape closes it too.
  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || botPickerOpen || confirmer.open) return
      e.preventDefault()
      e.stopImmediatePropagation()
      close()
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  })

  const field = 'w-full rounded-sm bg-[var(--glass-bg)] px-4 py-2 text-body shadow-[inset_0_0_0_1px_var(--line)] outline-none focus:shadow-[inset_0_0_0_1px_var(--line-2)]'
</script>

<Modal z={80} width={624} top="phone" card="glass-strong rounded-2xl p-6 max-sm:p-4" onclose={close} role="dialog" aria-labelledby="skill-review-title" data-skill-review>
    <h2 id="skill-review-title" class="t-title">
      {draft.id ? 'Edit skill' : draft.templateId ? 'Review template' : app.reviewingDemonstration ? 'Review demonstration' : draft.sourceSessionId ? 'Save as a skill' : 'New skill'}
    </h2>
    <p class="mt-1 text-body text-fg-3">
      {#if isGuide}
        One skill for all seven pages. Put shared preferences in General and customize each page below. Save once for the whole guide.
      {:else if draft.templateId}
        For local review exports in DaVinci Resolve. Customize your copy and choose who can use it. Try it on a test project first.
      {:else if app.reviewingDemonstration}
        Tomo captured only clicks and labels. Check the steps, remove private details and add any missing field names, typing or gestures.
      {:else if draft.sourceSessionId && !draft.id}
        {start.groupId ? 'Drafted from group activity.' : 'Drafted from what you recorded.'} Check the steps before saving.
      {:else}
        Bots follow these steps when a task like this comes up.
      {/if}
    </p>
    <div class="skill-fields mt-6 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 pb-1">
      <label class="block">
        <span class="mono-label mb-2 block">Name</span>
        <input use:focusFirst bind:value={name} maxlength={SKILL_NAME_CHARS} placeholder="Book a meeting room" class="{field} h-10" data-skill-name />
      </label>
      <label class="block">
        <span class="mono-label mb-2 block">When to use it</span>
        <input bind:value={when} maxlength={SKILL_WHEN_CHARS} placeholder="When I ask to book a room for a meeting" class="{field} h-10" />
      </label>
      {#if parts}
        <div class="flex flex-wrap gap-1" role="group" aria-label="Guide sections">
          {#each resolvePages as title, i}
            <button type="button" class="btn {page === i ? 'solid' : 'quiet'}" aria-pressed={page === i} onclick={() => (page = i)}>{title}</button>
          {/each}
        </div>
      {/if}
      <label class="flex flex-1 flex-col">
        <span class="mono-label mb-2 block">{parts ? resolvePages[page] : 'Steps'}</span>
        {#key page}
          <textarea
            value={parts ? parts[page] : plainSteps}
            oninput={(e) => {
              if (parts) parts[page] = e.currentTarget.value
              else plainSteps = e.currentTarget.value
            }}
            maxlength={parts ? undefined : maxSteps}
            rows="12"
            class="{field} min-h-48 flex-1 resize-y font-mono text-caption/5"
            data-skill-steps
          ></textarea>
        {/key}
        {#if steps.length > maxSteps}
          <span role="alert" class="text-caption text-danger">Shorten the guide by {steps.length - maxSteps} characters before saving.</span>
        {/if}
      </label>
      <div>
        <span class="mono-label mb-2 block">For</span>
        <Picker
          data-skill-bot
          title="For"
          {choices}
          label={selected ? (scope.groupId ? `Group · ${selected.name}` : selected.name) : 'Choose who can use this skill'}
          value={target}
          onchange={(id) => (target = id)}
          bind:open={botPickerOpen}
          field="{field} h-10"
          placement="up"
        >
          {#snippet icon(choice)}
            {#if choice.bot}<span class="flex shrink-0" aria-hidden="true"><BotAvatar bot={choice.bot} size={20} /></span>{/if}
          {/snippet}
        </Picker>
        {#if start.groupId && !scope.groupId}
          <p class="mt-2 text-caption text-fg-2">Saving here lets {scope.botId ? selected?.name : 'every bot'} use these steps outside the group. Remove any private details first.</p>
        {/if}
      </div>
    </div>
    {#if conflict}
      {@const copy = conflict}
      <div class="mt-4 flex flex-wrap items-center gap-2 text-caption" role="status">
        <span class="min-w-0 flex-1 break-words">“{copy.name}” already covers {copy.botId ? app.bots.find((b) => b.id === copy.botId)?.name ?? 'this bot' : 'every bot'}. Edit that copy or choose another bot.</span>
        <button class="btn" onclick={() => app.editSkill(copy)} data-skill-edit-copy>Edit saved copy</button>
      </div>
    {/if}
    <div class="mt-6 flex flex-wrap items-center gap-2">
      <span class="text-caption text-fg-4 max-sm:w-full">Never keep passwords or codes in a skill.</span>
      <button class="btn ml-auto" onclick={close}>{draft.id ? 'Cancel' : 'Discard'}</button>
      <button class="btn solid" disabled={!canSave} onclick={save} data-skill-save>{saving ? 'Saving…' : 'Save skill'}</button>
    </div>
</Modal>

<style>
  :global([data-touch]) .btn {
    min-height: 40px;
  }
  /* A keyboard can leave less room than the intro and actions alone. Scroll the whole card. */
  :global([data-touch]) .skill-fields {
    flex: none;
    overflow: visible;
  }
  :global([data-touch]) .skill-fields textarea {
    flex: none;
    height: clamp(12rem, 32svh, 20rem);
  }
</style>
