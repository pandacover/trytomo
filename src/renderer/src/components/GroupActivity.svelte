<script lang="ts">
  import type { GroupInfo } from '@shared/types'
  import { app } from '@/lib/store.svelte'
  import { formatCost } from '@/lib/usage'
  import Icon from './Icon.svelte'
  import BotAvatar from './BotAvatar.svelte'

  let { group, overlay }: { group: GroupInfo; overlay: boolean } = $props()
  const run = $derived(group.run)
  const source = $derived(run?.sourceId ? app.find(run.sourceId) : undefined)
  const wait = $derived(app.computerWait?.sessionId === app.view?.session.id ? app.computerWait : null)
  const name = (id: string) => app.bots.find((bot) => bot.id === id)?.name ?? 'Former member'
  const turns = $derived.by(() => {
    const path = app.view?.path ?? []
    const index = path.findLastIndex((n) => n.message.role === 'user' || n.message.post?.kind === 'topic')
    return path.slice(Math.max(index + 1, path.length - 48)).map((n) => n.message).filter((m) => m.role === 'assistant')
  })
  const review = () => {
    if (overlay) app.togglePanel()
    const el = document.querySelector<HTMLElement>('[data-computer-wait]')
    el?.scrollIntoView({ block: 'center' })
    el?.focus({ preventScroll: true })
  }
</script>

{#if !run}
  <p class="text-fg-2">Send a message to see who replies, who uses the computer and when the discussion stops.</p>
{:else}
  <section class="space-y-1">
    <h3 class="t-heading capitalize">{run.mode}</h3>
    {#if source?.content}<p class="line-clamp-3 break-words">{source.content.slice(0, 200)}</p>{/if}
    <p class="text-fg-2">{run.reason || (run.status === 'running' ? 'Discussing' : 'Finished')}</p>
    <p class="text-caption text-fg-3">
      {run.replies}{run.mode === 'collaborate' ? ' of ' + group.maxReplies : ''} {run.replies === 1 && run.mode !== 'collaborate' ? 'turn' : 'turns'} · {group.timeoutSeconds}s limit
      {#if run.cost !== null} · {formatCost(run.cost)}{/if}
      {#if group.maxCost !== null} · {formatCost(group.maxCost)} budget{/if}
    </p>
    <p class="break-words text-caption text-fg-3">
      {#if run.mode === 'roundtable'}All members answer independently
      {:else if run.recipientIds?.length}Assigned to {run.recipientIds.map(name).join(', ')}
      {:else if run.mode === 'collaborate'}Members take turns
      {:else if !turns.length}Assigned to {name(run.operatorId ?? group.leadId)}{/if}
    </p>
    {#if run.skillId}
      <p class="break-words text-fg-2">Skill · {app.skills.find((s) => s.id === run.skillId)?.name ?? 'Removed skill'}</p>
    {/if}
  </section>
  <section class="space-y-2">
    <h3 class="t-heading flex items-center gap-2"><Icon name="monitor" size={16} />Computer</h3>
    {#if run.operatorId}
      <p class="break-words text-fg-2">{name(run.operatorId)} · {run.status === 'running' ? 'Operator for this request' : 'Access ended'}</p>
    {:else}
      <p class="text-fg-3">Off for this request</p>
    {/if}
    {#if wait}
      <p class="break-words text-fg-2">{wait.kind === 'approval' ? wait.title : wait.instruction}</p>
      <button class="btn" data-group-review onclick={review}>{wait.kind === 'approval' ? 'Review request' : 'Go to step'}</button>
    {/if}
    {#if run.status === 'running'}
      <button class="btn" disabled={app.stoppingHere} onclick={() => app.stop()}><Icon name="stop" size={14} />Stop discussion</button>
    {/if}
  </section>
  <section>
    <h3 class="t-heading">Recent turns</h3>
    {#each turns as m (m.id)}
      {@const bot = app.bots.find((b) => b.id === m.authorBotId) ?? { name: m.formerAuthor ?? 'Former member', avatar: null }}
      {@const doing = app.computerDoing.get(m.id)}
      <div class="flex items-center gap-3 py-2">
        <BotAvatar {bot} size={24} />
        <div class="min-w-0 flex-1">
          <p class="truncate font-medium">{bot.name}</p>
          <p class="truncate text-caption text-fg-3">
            {wait?.messageId === m.id ? 'Waiting for you' : doing?.label ?? (m.status === 'streaming' ? 'Working' :
              m.status === 'complete' ? m.content || m.attachments.length ? 'Replied' : 'Passed' : m.status)}
          </p>
        </div>
        {#if m.usage?.cost != null}<span class="text-caption text-fg-3">{formatCost(m.usage.cost)}</span>{/if}
      </div>
    {/each}
  </section>
{/if}
