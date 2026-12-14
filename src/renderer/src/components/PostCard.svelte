<script lang="ts">
  // What a bot said in the open: a task, message or report in a job's shared thread, or a message
  // another bot sent to a bot's own thread. In Tomo's conversation a report comes as this card,
  // which names who wrote it and who it is for, and says
  // when it is waiting for the user's OK, was declined, or was stopped for bouncing. A watch's wake
  // (services/Scheduler.ts) shows what changed, field by field, then the bot's own message.
  import { copyText } from '@/lib/clipboard'
  import type { Message } from '@shared/types'
  import { parseWatchWake } from '@shared/schedules'
  import AttachmentChip from './AttachmentChip.svelte'
  import { tip } from '@/lib/tooltip'
  import { fly } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import BotAvatar, { PRESENCE_LABELS } from './BotAvatar.svelte'
  import Icon from './Icon.svelte'
  import Markdown from './Markdown.svelte'
  import NeedsLabel from './NeedsLabel.svelte'

  let { message, fresh = false, repeatedReport = false }: { message: Message; fresh?: boolean; repeatedReport?: boolean } = $props()

  const botBy = (id: string | null) => (id ? (app.bots.find((b) => b.id === id) ?? null) : null)
  const author = $derived(botBy(message.authorBotId))
  const to = $derived(message.post?.to ? botBy(message.post.to) : null)
  /** A bot's message in another bot's own thread is a user turn there; it says what it was. */
  const kind = $derived(message.post?.kind ?? 'message')
  const wake = $derived(parseWatchWake(message.content))
  const label = $derived(wake ? 'Watch' : kind === 'task' ? 'Task' : kind === 'report' ? 'Report' : 'Message')
  const wakeHref = $derived(wake ? (/^https?:\/\//.test(wake.address) ? wake.address : `https://${wake.address}`) : '')
  const inThread = $derived(message.role === 'user')
  const postState = $derived(message.post?.state ?? null)
  const presence = $derived(author ? (app.presence[author.id] ?? null) : null)

  let copied = $state(false)
  const copy = async () => {
    await copyText(message.content)
    copied = true
    setTimeout(() => (copied = false), 1400)
  }
</script>

<!-- A post held for the user's OK is a needs-you card (the approval itself is its own card). -->
<div
  class="post tcard group/post {postState === 'held' ? 'needs' : ''}"
  data-post={kind}
  data-post-state={postState ?? undefined}
  data-reply-scope
  in:fly={{ y: 4, duration: fresh ? 220 : 0 }}
>
  <div class="tcard-head" data-post-head>
    <BotAvatar bot={author ?? { name: '?', avatar: null }} size={16} {presence} />
    <span class="shrink-0 text-body font-medium text-fg" use:tip={presence && presence !== 'idle' ? PRESENCE_LABELS[presence] : null}>{author?.name ?? 'A deleted bot'}</span>
    {#if !inThread}
      <Icon name="chevronRight" size={16} class="shrink-0 text-fg-4" />
      <span class="shrink-0 text-body text-fg-2">{to?.name ?? (message.post?.to ? 'A deleted bot' : 'Everyone')}</span>
    {/if}
    <span class="shrink-0">{label}</span>
    <span class="end">
      {#if postState === 'held'}<NeedsLabel glyph="approval" label="Waiting for your OK to pass this on" />{/if}
      <!-- On hover; keyboard focus shows it too, and selecting the text copies it as well. -->
      <button class="icon-btn xs opacity-0 transition-opacity group-hover/post:opacity-100 focus-visible:opacity-100" use:tip={copied ? 'Copied' : 'Copy'} onclick={copy}>
        <Icon name={copied ? 'check' : 'copy'} size={16} />
      </button>
    </span>
  </div>
  <div class="tcard-body">
    {#if wake}
      <div class="flex flex-col gap-2 text-body" data-watch-wake>
        <div class="flex min-w-0 items-center gap-2 text-fg-2">
          <Icon name={wake.stopped ? 'alert' : 'eye'} size={16} class="shrink-0 text-fg-3" />
          <a class="min-w-0 truncate underline decoration-line-2 underline-offset-2 hover:text-fg" href={wakeHref} target="_blank" rel="noreferrer" use:tip={wakeHref}>{wake.address}</a>
          <span class="shrink-0 text-fg-3">{wake.stopped ? 'stopped being watched' : 'changed'}</span>
        </div>
        {#if wake.stopped}
          <p class="text-fg-2">{wake.stopped}</p>
        {:else}
          <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 rounded-sm bg-wash px-4 py-2 font-mono text-caption/5" data-watch-changes>
            {#each wake.changes as c (c.field)}
              <span class="text-fg-3">{c.field}</span>
              <span class="min-w-0 break-words">
                {#if c.from !== null}<span class="text-fg-3 line-through decoration-fg-4">{c.from}</span><span class="px-2 text-fg-4">→</span>{/if}<span class="text-fg">{c.to}</span>
              </span>
            {/each}
          </div>
        {/if}
        {#if wake.message}
          <p class="whitespace-pre-wrap text-fg-2"><span class="text-fg-3">{wake.stopped ? 'It was to:' : 'Then:'}</span> {wake.message}</p>
        {/if}
      </div>
    {:else}
      {#if repeatedReport}
        <details data-repeat-report>
          <summary class="cursor-pointer text-body text-fg-2 hover:text-fg">Report from the job above</summary>
          <Markdown source={message.content} streaming={false} live={false} />
        </details>
      {:else}
        <Markdown source={message.content} streaming={false} live={false} />
      {/if}
      {#if app.isPrimary && kind === 'report' && /\((?:Artifact|Made) “/.test(message.content)}
        <button class="btn" data-report-artifact onclick={() => app.openReportArtifacts(message.id)}>
          <Icon name="window" size={16} />Open artifact
        </button>
      {/if}
    {/if}
    {#if message.attachments.length > 0}
      <!-- What the reporting bot made for you (a screenshot it saved), carried from its thread. -->
      <div class="flex flex-wrap gap-2" data-post-files>
        {#each message.attachments as a (a.id)}
          {#if a.kind === 'image'}
            <div class="group/shot relative max-w-md overflow-hidden rounded-sm shadow-[0_0_0_1px_var(--ring)]">
              <img src={window.api.attachments.url(a.id)} alt={a.name} class="block max-h-72 w-auto" />
              <button class="btn solid sm absolute top-2 right-2 opacity-0 transition-opacity group-hover/shot:opacity-100 focus-visible:opacity-100" use:tip={`Save ${a.name}`} onclick={() => app.saveAttachment(a)}>
                Save
              </button>
            </div>
          {:else}
            <AttachmentChip attachment={a} />
          {/if}
        {/each}
      </div>
    {/if}
    <!-- Held for the user's OK: the head says so (Needs you, the words in its tooltip). -->
    {#if postState && postState !== 'held'}
      <div class="flex items-center gap-2 text-caption text-fg-3">
        <Icon name={postState === 'declined' ? 'x' : postState === 'steered' ? 'check' : 'alert'} size={16} />
        {postState === 'declined'
          ? 'Not passed on: you declined it'
          : postState === 'steered'
            ? `${botBy(message.post?.to ?? null)?.name ?? 'The bot'} took this in while it was working`
            : 'Not passed on: the same request kept bouncing back and forth'}
      </div>
    {/if}
  </div>
</div>
