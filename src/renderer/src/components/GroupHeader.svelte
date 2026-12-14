<script lang="ts">
  import type { GroupInfo, Session } from '@shared/types'
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import GroupAvatar from './GroupAvatar.svelte'
  import Icon from './Icon.svelte'

  let { session, group }: { session: Session; group: GroupInfo } = $props()
  const lead = $derived(app.groupMembers.find((b) => b.id === group.leadId))
</script>

<header class="mt-[var(--bar-h)] flex h-14 shrink-0 items-center gap-3 px-5 max-sm:px-3" data-group-header>
  <button class="flex min-w-0 items-center gap-3 text-left" data-group-panel aria-label="Group details for {session.title}"
    use:tip={'Members, memory, skills and activity'} onclick={() => app.showGroupPanel()}>
    <GroupAvatar ids={group.memberIds} header />
    <span class="min-w-0">
      <span class="t-strong flex items-center gap-1"><span class="truncate">{session.title}</span><Icon name="chevronRight" size={14} /></span>
      <span class="block truncate text-caption text-fg-3">
        {#if group.archived}Archived
        {:else if app.groupMembers.length < 2}Add another bot to chat
        {:else}{app.groupMembers.length} members · {lead?.name} leads{/if}
      </span>
    </span>
  </button>
  <span class="ml-auto"></span>
  {#if group.archived}
    <button class="btn" data-group-restore onclick={() => app.archiveGroup(session.id, false)}>Restore</button>
  {:else}
    <button class="icon-btn" aria-label="Edit group" data-group-edit disabled={app.streaming}
      use:tip={app.streaming ? 'Stop the discussion to edit this group' : 'Edit group'} onclick={() => (app.groupEditor = session)}>
      <Icon name="edit" size={16} />
    </button>
  {/if}
</header>
