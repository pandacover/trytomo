<script lang="ts">
  import { copyText } from '@/lib/clipboard'
  import { tip } from '@/lib/tooltip'
  import { untrack } from 'svelte'
  import { parseContentCached, type ContentBlock } from '@shared/artifacts'
  import { modelName } from '@shared/models'
  import { splitSteps, type Step } from '@shared/steps'
  import AskCard from './AskCard.svelte'
  import ComputerWaitCard from './ComputerWaitCard.svelte'
  import LimitPause from './LimitPause.svelte'
  import { meter } from '@/lib/meter.svelte'
  import PauseCard from './PauseCard.svelte'
  import StepList from './StepList.svelte'
  import type { PathNode } from '@shared/types'
  import BotAvatar from './BotAvatar.svelte'
  import { collapse, fade } from '@/lib/motion'
  import { app } from '@/lib/store.svelte'
  import AttachmentChip from './AttachmentChip.svelte'
  import BranchSwitcher from './BranchSwitcher.svelte'
  import Icon from './Icon.svelte'
  import Markdown from './Markdown.svelte'
  import Mascot from './Mascot.svelte'
  import PostCard from './PostCard.svelte'
  import { formatCost, usageDetail } from '@/lib/usage'
  import { listEditing } from '@/lib/textarea'
  import { highlightMessage } from '@/lib/mentionHighlights'
  import { isTouch } from '@/lib/device'

  let {
    node,
    previous,
    last = false,
    far = false,
    primary = false,
    onGroupReply,
    groupRetry = false,
    showAuthor = false,
    queued = false
  }: {
    node: PathNode
    previous?: PathNode | undefined
    last?: boolean
    /** Well before the end of the chat: skips layout and paint while off-screen (app.css .far). */
    far?: boolean
    /** The primary view combines jobs and disables branch edits. */
    primary?: boolean
    onGroupReply?: (id: string) => void
    groupRetry?: boolean
    showAuthor?: boolean
    queued?: boolean
  } = $props()
  const message = $derived(node.message)
  // Self-assigned jobs return a report of the reply we just displayed.
  // Keep the full card if the original reply is missing, incomplete or elsewhere.
  const repeatedReport = $derived(primary && message.post?.kind === 'report' && !!node.jobId &&
    previous?.source?.kind === 'job' && previous.message.role === 'assistant' && previous.message.status === 'complete' &&
    previous.message.authorBotId === message.authorBotId && app.sessions.some((s) => s.id === previous.message.sessionId && s.jobId === node.jobId))
  let userText = $state<HTMLDivElement>()
  $effect(() => {
    if (userText && app.groupMentionPattern && message.content.includes('@'))
      return highlightMessage(userText, app.groupMentionPattern)
  })
  const author = $derived.by(() => {
    if (!primary && !showAuthor) return null
    const bot = app.bots.find((b) => b.id === message.authorBotId)
    if (bot) return bot
    if (app.group) return { name: message.formerAuthor ?? 'Former member', avatar: null }
    return primary ? app.primaryBot : null
  })
  const streaming = $derived(message.status === 'streaming')
  /** Paused at a usage limit: stopped, and goes on by itself once it resets (lib/meter.svelte.ts). A stuck pause is status 'paused'. */
  const limitPause = $derived(message.status === 'stopped' ? meter.pauseFor(message.id) : null)
  // Lines animate only when they arrive while you watch, never on history or a backfill.
  const live = $derived(streaming && app.liveIds.has(message.id))
  type Block = ContentBlock | { type: 'steps'; steps: Step[] }
  const blocks = $derived<Block[]>(
    message.role === 'assistant'
      ? splitSteps(message.content).flatMap((seg, i): readonly Block[] =>
          seg.type === 'steps' ? [seg] : parseContentCached(seg.content, seg.content === message.content ? message.id : `${message.id}:${i}`)
        )
      : []
  )
  const branchable = $derived(!node.source && !primary && !app.group)
  const busy = $derived(app.streaming)
  const wait = $derived(app.computerWait?.messageId === message.id ? app.computerWait : null)
  const asked = $derived(app.askIn(message.id))
  // The Stop shortcut works while another app covers the chat; say so while a computer reply runs.
  // Tomo's own conversation never uses the computer: that work runs in a job's thread.
  const computerRun = $derived(streaming && !primary && app.computerSupported &&
    (app.group || node.source ? app.computerOwners.has(message.id) : app.chat.computerEnabled))
  const doing = $derived(streaming && !wait ? (app.computerDoing.get(message.id) ?? null) : null)
  /** Keep the finished Show-me card inert briefly so consecutive steps reuse it without flickering. */
  const WAIT_HOLD = 200
  let shownWait = $state(untrack(() => wait))
  let waitHeld = $state(false)
  let waitRelease: ReturnType<typeof setTimeout> | undefined
  $effect.pre(() => {
    const w = wait
    untrack(() => {
      clearTimeout(waitRelease)
      if (w || shownWait?.kind !== 'teach' || !streaming) {
        shownWait = w
        waitHeld = false
        return
      }
      waitHeld = true
      waitRelease = setTimeout(() => {
        shownWait = null
        waitHeld = false
      }, WAIT_HOLD)
    })
  })
  $effect(() => () => clearTimeout(waitRelease))
  /** Hold Working between tools until the first step arrives to avoid flashing Thinking. */
  const hasSteps = $derived(blocks.some((b) => b.type === 'steps'))
  const browsing = $derived(streaming ? app.browsingFor(message.id) : null)
  let computerLatched = $state(false)
  $effect.pre(() => {
    const on = streaming && (!!browsing || !!doing) && !hasSteps
    const still = streaming
    untrack(() => {
      if (!still) computerLatched = false
      else if (on) computerLatched = true
    })
  })
  const placeholder = $derived(streaming && blocks.at(-1)?.type !== 'steps' && (!!browsing || !!doing || (computerLatched && !hasSteps)))
  const mode = $derived(computerRun ? (app.computerModes.get(message.id) ?? null) : null)
  // The turn you just sent slides in; opening, switching or forking a chat renders still.
  const fresh = untrack(
    () => app.liveIds.has(node.message.id) || (!!node.message.activeChildId && app.liveIds.has(node.message.activeChildId))
  )

  let copied = $state(false)
  let editing = $state(false)
  let draft = $state('')
  let keptAttachments = $state<string[]>([])

  const announced = new Set<string>()
  $effect(() => {
    if (!app.liveIds.has(message.id)) return
    for (const b of blocks) {
      if (b.type === 'artifact' && b.complete && !announced.has(b.identifier)) {
        announced.add(b.identifier)
        // Don't pull focus away from the browser while the agent is using it.
        if (!node.source && !app.browsingHere) app.showArtifact({ identifier: b.identifier, messageId: message.id })
      }
    }
  })

  const openArtifact = async (identifier: string) => {
    if (node.source) await app.open(message.sessionId)
    if (app.view?.session.id === message.sessionId || !node.source) app.showArtifact({ identifier, messageId: message.id })
  }

  const copy = async () => {
    await copyText(message.content)
    copied = true
    setTimeout(() => (copied = false), 1400)
  }

  const startEdit = () => {
    draft = message.content
    keptAttachments = message.attachments.map((a) => a.id)
    editing = true
  }

  const unchanged = () =>
    draft === message.content &&
    keptAttachments.length === message.attachments.length

  const submitEdit = async () => {
    if (!draft.trim() && keptAttachments.length === 0) return
    editing = false
    if (unchanged()) return
    // A state proxy can't cross IPC ("An object could not be cloned").
    await app.edit(message.id, draft, $state.snapshot(keptAttachments))
  }

  const autosize = (el: HTMLTextAreaElement) => {
    const fit = () => {
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 360)}px`
    }
    // The text is bound in after this runs: sized again once it's there.
    fit()
    requestAnimationFrame(() => {
      fit()
      el.setSelectionRange(el.value.length, el.value.length)
    })
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
    el.addEventListener('input', fit)
    // Measure again after the bubble widens because line wrapping may change.
    let width = el.clientWidth
    const resized = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fit()
    })
    resized.observe(el)
    return {
      destroy: () => {
        el.removeEventListener('input', fit)
        resized.disconnect()
      }
    }
  }

  /** The retry the reply's model call is on, while its connection is being restored (0 when it isn't). */
  const reconnecting = $derived(streaming ? (app.retrying.get(message.id) ?? 0) : 0)

  const notice: Record<string, string> = {
    interrupted: 'Tomo closed before this reply finished. Everything so far is kept.',
    stopped: 'Stopped.',
    error: 'Something went wrong.'
  }

  const stat = $derived(
    [message.model ? modelName(message.model) : '', message.usage && message.usage.cost !== null ? formatCost(message.usage.cost) : ''].filter(Boolean).join(' · ')
  )

  // Counted, not split: an artifact being written is counted again on every line.
  const lines = (s: string) => {
    let n = 1
    for (let i = s.indexOf('\n'); i !== -1; i = s.indexOf('\n', i + 1)) n++
    return `${n} ${n === 1 ? 'line' : 'lines'}`
  }
</script>

{#snippet queuedNote(pad: string)}
  <div class="mono-label flex h-4 items-center gap-1 {pad}" data-queued use:tip={'Sent while a reply was running: answered as soon as it ends'} in:fade={{ duration: 160 }} out:fade={{ duration: 120 }}>
    <Icon name="clock" size={16} />Queued
  </div>
{/snippet}

{#if message.post?.kind === 'rollover'}
  <!-- Tomo started afresh by itself here: never shown, the chat reads as one. -->
{:else if message.post?.kind === 'topic'}
  <div class="msg flex items-center gap-4 {far ? 'far' : ''}" role="separator" aria-label="New topic" data-topic in:fade={{ duration: fresh ? 200 : 0 }}>
    <span class="flex-1 border-t border-line"></span>
    <span class="mono-label shrink-0" use:tip={`${app.group ? 'The group' : app.currentBot?.name ?? 'Tomo'} starts afresh from here`}>New topic</span>
    <span class="flex-1 border-t border-line"></span>
  </div>
{:else if message.post || (message.role === 'user' && message.authorBotId)}
  <div class="msg {message.post?.kind === 'report' ? '-mx-4' : ''} {far ? 'far' : ''}">
    <PostCard {message} {fresh} {repeatedReport} />
    {#if primary && node.jobId && message.post?.kind === 'report' && !repeatedReport}
      {@const job = app.jobs.find((j) => j.id === node.jobId)}
      {#if job}
        <button class="btn quiet sm mt-1" onclick={() => app.openJob(job)}>
          <Icon name="jobCard" size={16} />Open job
        </button>
      {/if}
    {/if}
    {#if queued}{@render queuedNote('mt-2 pl-2')}{/if}
  </div>
{:else if message.role === 'user'}
  <div class="msg user group flex flex-col items-end gap-2 {far ? 'far' : ''}">
    {#if message.attachments.length > 0}
      <div class="flex flex-wrap justify-end gap-2">
        {#each editing ? message.attachments.filter((a) => keptAttachments.includes(a.id)) : message.attachments as a (a.id)}
          <AttachmentChip
            attachment={a}
            onremove={editing ? () => (keptAttachments = keptAttachments.filter((id) => id !== a.id)) : undefined}
          />
        {/each}
      </div>
    {/if}

    <div class="user-row flex w-full flex-row-reverse items-start gap-2">
    {#if message.content || editing}
      <!-- The same box switches between text and textarea, so editing does not move anything. -->
      <div
        class="min-w-0 rounded-lg bg-bubble transition-shadow duration-150 {editing ? 'w-full shadow-[0_0_0_1px_var(--ring-2)]' : 'max-w-[80%]'}"
      >
        {#if editing}
          <textarea
            use:autosize
            use:listEditing
            rows="1"
            bind:value={draft}
            aria-label="Edit message"
            class="block w-full resize-none bg-transparent px-4 py-2 text-reading text-fg outline-none"
            onkeydown={(e) => {
              // As in the composer: on a touch screen Return starts a new line, and Send sends.
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isTouch()) {
                e.preventDefault()
                submitEdit()
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                editing = false
              }
            }}
            onblur={(e) => {
              // Leaving an untouched edit just closes it; a changed draft stays open.
              const next = e.relatedTarget as HTMLElement | null
              if (!unchanged() || next?.closest('[data-edit-actions]') || next?.closest('.msg') === e.currentTarget.closest('.msg')) return
              editing = false
            }}
          ></textarea>
        {:else}
          <div bind:this={userText} class="px-4 py-2 text-reading break-words whitespace-pre-wrap text-fg" data-user-text>{message.content}</div>
        {/if}
      </div>
    {/if}

    {#if !editing}
      <div class="flex h-8 shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100" data-user-actions>
        {#if branchable}
          <BranchSwitcher {node} disabled={busy} />
          <button class="icon-btn" use:tip={'Edit · makes a branch'} disabled={busy} onclick={startEdit}><Icon name="edit" size={16} /></button>
        {/if}
        <button class="icon-btn" use:tip={copied ? 'Copied' : 'Copy'} onclick={copy}><Icon name={copied ? 'check' : 'copy'} size={16} /></button>
      </div>
    {/if}
    </div>

    {#if queued && !editing}{@render queuedNote('pr-2')}{/if}

    {#if editing}
      <div class="flex items-center gap-2" data-edit-actions in:fade={{ duration: 120 }}>
        <span class="mr-2 text-caption text-fg-3">Sends as a new branch</span>
        <button class="btn sm" onclick={() => (editing = false)}>Cancel</button>
        <button class="btn solid sm" disabled={busy || (!draft.trim() && !keptAttachments.length)} onclick={submitEdit}>Send</button>
      </div>
    {/if}
  </div>
{:else if message.role === 'assistant' && !(app.group && message.status === 'complete' && !/\S/.test(message.content) && !message.attachments.length)}
  <!-- data-reply-scope: text selected in here can be quoted in a reply (SelectionReply). -->
  <div class="msg group flex flex-col gap-4 {far ? 'far' : ''}" data-reply-scope in:fade={{ duration: fresh ? 200 : 0 }}>
    {#if author}
      <div class="flex h-6 min-w-0 items-center gap-2 text-body" data-reply-author>
        <BotAvatar bot={author} size={24} state={streaming ? 'thinking' : ''} presence={showAuthor && streaming && 'id' in author ? (app.presence[author.id] ?? null) : null} />
        <span class="max-w-[65%] shrink-0 truncate font-medium text-fg">{author.name}</span>
        {#if app.group?.roles && message.authorBotId && app.group.roles[message.authorBotId]}
          <span class="truncate text-caption text-fg-3">{app.group.roles[message.authorBotId]}</span>
        {/if}
        {#if app.group && computerRun}<Icon name="monitor" size={16} />{/if}
      </div>
    {/if}
    {#each blocks as block, i (i)}
      {#if block.type === 'text'}
        <Markdown source={block.content} mentions={app.groupMentionPattern} streaming={streaming && i === blocks.length - 1} live={live && i === blocks.length - 1} />
      {:else if block.type === 'steps'}
        <StepList steps={block.steps} {live} running={streaming && i === blocks.length - 1} done={!streaming} doing={i === blocks.length - 1 ? doing : null} {browsing} />
      {:else}
        {@const active = app.artifact?.identifier === block.identifier && app.artifact?.messageId === message.id}
        <button
          class="tcard group/card relative flex w-full max-w-[400px] items-center gap-4 overflow-hidden p-2 pr-4 text-left"
          disabled={!block.complete}
          aria-current={active || undefined}
          onclick={() => openArtifact(block.identifier)}
        >
          <span class="grid size-12 shrink-0 place-items-center rounded-sm text-fg-2" style="background: var(--thumb)"><Icon name="window" size={16} /></span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-body font-medium text-fg">{block.title}</span>
            <span class="block text-caption text-fg-3">
              {#if block.complete}Artifact · HTML · {lines(block.content)}{:else}Writing… {lines(block.content)}{/if}
            </span>
          </span>
          {#if block.complete}
            <Icon name="chevronRight" size={16} class="text-fg-4 transition-colors group-hover/card:text-fg" />
          {:else}
            <span class="absolute inset-x-0 bottom-0 h-px overflow-hidden"><span class="block h-full w-1/3 animate-[slide_1.2s_ease-in-out_infinite] bg-fg-2"></span></span>
          {/if}
        </button>
      {/if}
    {/each}

    {#if message.attachments.length > 0}
      <div class="flex flex-wrap gap-2">
        {#each message.attachments as a (a.id)}
          {#if a.kind === 'image'}
            <div class="group/shot relative max-w-md overflow-hidden rounded-lg shadow-[0_0_0_1px_var(--ring)]" in:fade={{ duration: live ? 200 : 0 }}>
              <img src={window.api.attachments.url(a.id)} alt={a.name} class="block max-h-80 w-auto" />
              <button
                class="btn solid sm absolute top-2 right-2 opacity-0 transition-opacity group-hover/shot:opacity-100 focus-visible:opacity-100"
                use:tip={`Save ${a.name}`}
                onclick={() => app.saveAttachment(a)}>Save</button
              >
            </div>
          {:else}
            <AttachmentChip attachment={a} />
          {/if}
        {/each}
      </div>
    {/if}

    {#if asked}
      <AskCard ask={asked} focus />
    {:else if shownWait}
      <ComputerWaitCard wait={shownWait} held={waitHeld} />
    {:else if placeholder}
      <StepList steps={[]} live running {doing} {browsing} />
    {:else if streaming && blocks.length === 0 && !reconnecting}
      <div class="flex h-6 items-center gap-2 text-body" aria-live="polite">
        <Mascot size={24} state="thinking" /><span class="thinking">Thinking</span>
      </div>
    {/if}
    {#if reconnecting}
      <div class="flex h-6 items-center gap-2 text-body text-fg-3" aria-live="polite" data-reconnecting in:fade={{ duration: 160 }}>
        <span class="size-2 animate-pulse rounded-full bg-current"></span>
        Connection dropped. Reconnecting{reconnecting > 1 ? ` (try ${reconnecting})` : ''}…
      </div>
    {/if}
    {#if blocks.some((block) => block.type === 'steps' && block.steps.some((step) => step.tool === 'computer_takeover'))}
      <p class="text-body text-fg-2" role="status">You have control. Send a new message to continue.</p>
    {/if}
    {#if computerRun}
      <div class="-mt-2 flex h-6 items-center gap-2 text-caption text-fg-3" in:fade={{ duration: 200 }} out:collapse>
        {#if app.stopShortcut}
          <span class="inline-flex items-center gap-1 text-fg-2" aria-label={app.stopShortcut}>{#each app.stopShortcut.split(' ') as k (k)}<kbd class="kbd" aria-hidden="true">{k}</kbd>{/each}</span>
          <span>{window.api.remote.here ? 'on the host stops it' : 'stops it from any app'}</span>
        {:else}
          <span class="truncate" use:tip={'The host could not register the shortcut. Another app may already use it.'}>Stop shortcut unavailable</span>
          <button class="btn sm" onclick={() => app.stopReply(message.id)}>Stop</button>
        {/if}
        {#if mode}
          <button
            class="btn sm ml-auto"
            data-computer-mode={mode}
            use:tip={mode === 'do' ? 'Show me how instead' : 'Do it for me instead'}
            in:fade={{ duration: 160 }}
            onclick={() => app.setComputerMode(message.id, mode === 'do' ? 'teach' : 'do')}>{mode === 'do' ? 'Doing it' : 'Showing you'}</button
          >
        {/if}
      </div>
    {/if}

    <!-- A reply is paused one way or the other: stuck (status 'paused', PauseCard) or at a usage
         limit (stopped, with a pause that continues by itself at the reset, LimitPause). -->
    {#if limitPause}
      <LimitPause pause={limitPause} />
    {:else if message.status === 'paused' && node.source}
      <button class="btn sm self-start" onclick={() => app.open(message.sessionId)}>Paused · Open thread to continue</button>
    {:else if message.status === 'paused'}
      <PauseCard messageId={message.id} reason={message.error} {busy} />
    {:else if message.status === 'interrupted' || message.status === 'stopped' || message.status === 'error'}
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-body {message.status === 'error' ? 'text-danger' : 'text-fg-3'}" in:fade>
        <span class="flex min-w-0 items-start gap-2">
          {#if message.status === 'error'}<Icon name="alert" size={16} class="mt-[2px] shrink-0" />{/if}
          <span class="min-w-0">{notice[message.status]}{#if message.error}{' '}<span class="text-fg-2">{message.error}</span>{/if}</span>
        </span>
        <span class="flex items-center gap-2">
          {#if groupRetry}
            <button class="btn sm" data-group-retry disabled={busy || app.groupBusy.has(app.shownId)} onclick={() => app.resumeGroup(message.id)}>Retry</button>
          {:else if !app.group && !node.source}
            <button class="btn sm" disabled={busy} onclick={() => app.regenerate(message.id)}>Retry</button>
            {#if message.status !== 'error' || message.content}
              <button class="btn solid sm" disabled={busy} data-resume={message.status === 'interrupted' || undefined} onclick={() => app.continueReply(message.id)}
                >{message.status === 'interrupted' ? 'Resume' : 'Continue'}</button
              >
            {/if}
          {/if}
        </span>
      </div>
    {/if}

    {#if !streaming}
      <div
        class="-ml-2 flex h-8 min-w-0 items-center transition-opacity duration-150 select-none {last
          ? 'opacity-100'
          : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'}"
      >
        {#if branchable}<BranchSwitcher {node} disabled={busy} />{/if}
        <button class="icon-btn" use:tip={copied ? 'Copied' : 'Copy'} onclick={copy}><Icon name={copied ? 'check' : 'copy'} size={16} /></button>
        {#if branchable}
          <button class="icon-btn" use:tip={'Regenerate · makes a branch'} disabled={busy} onclick={() => app.regenerate(message.id)}>
            <Icon name="refresh" size={16} />
          </button>
        {/if}
        {#if onGroupReply && message.content}
          <button class="icon-btn" data-group-handoff use:tip={'Reply or ask another bot'} aria-label="Reply or ask another bot" onclick={() => onGroupReply?.(message.id)}>
            <Icon name="reply" size={16} />
          </button>
        {/if}
        {#if stat || message.usage}
          <span class="mono-stat ml-2 min-w-0 truncate" use:tip={message.usage ? usageDetail(message.usage) : null} data-reply-stat in:fade={{ duration: 200 }}
            >{stat || 'Usage'}</span
          >
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  :global(:root[data-touch]) [data-edit-actions] button {
    min-height: 40px;
  }
  :global(:root[data-touch]) .user-row textarea {
    max-height: max(44px, calc(var(--vvh, 100dvh) - var(--bar-h) - 84px));
  }
  /* Keep long messages readable even when the branch switcher and both actions are present. */
  @media (max-width: 640px) and (pointer: coarse) {
    .user-row {
      flex-direction: column;
      align-items: flex-end;
      gap: 4px;
    }
    [data-user-actions] {
      height: 40px;
    }
  }
</style>
