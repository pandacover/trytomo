<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import type { CoreRun } from '@shared/core'
  import Icon from '../components/Icon.svelte'
  import Approval from './Approval.svelte'
  import { active, live, modeNames, OrbController, type Core } from './controller.svelte'
  import { trackWindow } from './geometry'
  import { Speech } from './speech.svelte'

  let { core }: { core: Core } = $props()
  const orb = new OrbController(untrack(() => core), window.api)
  const speech = new Speech(orb, window.api.stt)
  const modes = ['chat', 'desktop', 'background'] as const
  const status = { running: 'Working', correcting: 'Correcting', stopping: 'Stopping', stopped: 'Stopped', complete: 'Complete', error: 'Failed' }
  const outcome = { verified: 'Verified', read: 'Answered', unverified: 'Unverified', partial: 'Partly complete',
    blocked: 'Blocked', denied: 'Denied', failed: 'Failed', uncertain: 'Release unconfirmed' }
  const label = (r: CoreRun) => {
    if (!r.outcome || active(r) || r.status === 'stopped') return status[r.status]
    if (r.status === 'error' && (r.outcome.state === 'verified' || r.outcome.state === 'read')) return status.error
    return outcome[r.outcome.state]
  }
  const activity = (r: CoreRun) => r.status === 'running' && r.activity ? r.activity : label(r)
  const working = $derived(orb.runs.filter(r => active(r) && r.kind !== 'background')
    .sort((a, b) => Number(b.kind === 'desktop') - Number(a.kind === 'desktop')))
  const taskIndex = $derived(orb.task ? orb.tasks.indexOf(orb.task) + 1 : 0)
  const mode = $derived('mode' in orb.target ? orb.target.mode : 'correct')
  const blocked = $derived(orb.blocked(orb.draft))
  const locked = $derived(orb.draft.pending || speech.locked)
  const placeholder = $derived(mode === 'correct' ? 'Correction' : mode === 'desktop' ? 'What to do' : mode === 'background' ? 'New task' : 'Type here')
  let input: HTMLInputElement | undefined = $state()
  let button: HTMLButtonElement | undefined = $state()
  let held = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const focus = async () => {
    await tick()
    input?.focus()
  }
  function compose(next: CoreRun['kind']) {
    orb.compose(next)
    void focus()
  }
  function correct(run: CoreRun) {
    orb.correct(run)
    void focus()
  }
  function closeReview() {
    orb.review = null
    if (orb.writing) void focus()
    else button?.focus()
  }
  async function collapse() {
    orb.collapse()
    await tick()
    button?.focus()
  }

  function press(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary || speech.busy) return
    held = false
    button?.setPointerCapture(e.pointerId)
    timer = setTimeout(() => {
      held = true
      void speech.start()
    }, 260)
  }
  function release() {
    clearTimeout(timer)
    if (held) void speech.finish()
  }
  function cancel() {
    clearTimeout(timer)
    held = false
    speech.cancel()
  }
  function keydown(e: KeyboardEvent) {
    if (e.isComposing || e.repeat) return
    if (e.key === 'Escape') {
      if (speech.busy) cancel()
      else if (orb.review) closeReview()
      else if (orb.writing) void collapse()
    } else if (e.altKey && e.code === 'Space' && !speech.busy) {
      e.preventDefault()
      held = true
      void speech.start()
    }
  }

  onMount(() => {
    const disconnect = orb.connect()
    const off = core.onRearm(cancel)
    return () => { cancel(); disconnect(); off() }
  })
</script>

{#snippet stop(run: CoreRun)}
  <button class="stop black" aria-label="Stop {modeNames[run.kind]} · {run.text}"
    data-desktop-stop={run.kind === 'desktop' ? run.sessionId : undefined}
    disabled={!live(run)} onclick={() => orb.stop(run.sessionId)}>
    <Icon name="stop" filled stroke={3} />{live(run) ? 'Stop' : 'Stopping'}
  </button>
{/snippet}

<svelte:window onkeydown={keydown} onkeyup={e => { if (e.code === 'Space' && held) { release(); held = false } }}
  onblur={() => { if (speech.phase !== 'transcribing') cancel() }} />

{#if orb.enabled}
  <main use:trackWindow={core} aria-label="Tomo" style:--limit={Math.min(760, screen.availHeight - 48) + 'px'}>
    <div class="anchor" class:writing={orb.writing} class:wide={orb.draft.text.length >= 12}>
      {#if orb.writing}
        <form data-hit class="pill" onsubmit={e => { e.preventDefault(); if (!locked) void orb.send() }}>
          <input bind:this={input} aria-label="Message Tomo" {placeholder} autocomplete="off"
            readonly={locked} bind:value={orb.draft.text}
            onkeydown={e => { if (e.key === 'Enter' && (e.isComposing || e.repeat)) e.preventDefault() }} />
          <button type="button" class="round" aria-label={speech.busy ? 'Finish speaking' : 'Speak'}
            title={speech.busy ? 'Finish speaking' : 'Speak · Alt + Space'}
            disabled={speech.phase === 'transcribing' || (!speech.busy && (orb.draft.pending || !!blocked))}
            onclick={() => speech.busy ? speech.finish() : speech.start()}>
            <Icon name={speech.busy ? 'stop' : 'mic'} size={21} filled={speech.busy} />
          </button>
          <button type="submit" class="round black" aria-label="Send" disabled={locked || !!blocked || !orb.draft.text.trim()}>
            <Icon name="arrowUp" size={21} stroke={2} />
          </button>
        </form>
      {:else}
        <button class="orb" data-hit bind:this={button} aria-label="Click to type or hold to speak"
          title="Click to type or hold to speak" onpointerdown={press} onpointerup={release} onpointercancel={cancel}
          oncontextmenu={e => e.preventDefault()}
          onclick={e => {
            if ((!held || !e.detail) && !speech.busy) compose('chat')
            held = false
          }}>
          <svg viewBox="0 0 50 50" aria-hidden="true">
            <path d="M4 14Q14 -2 31 2Q21 1 11 10Z" fill="#fffdfc" opacity=".21" />
            <path d="M8 42Q27 57 44 38Q28 52 8 42Z" fill="white" opacity=".33" />
            {#if speech.phase === 'recording'}
              {#each [6, 14, 21, 12, 25, 16, 7] as h, i}
                {@const height = 3 + h * (.35 + speech.level)}
                <rect x={12 + i * 4} y={25 - height / 2} width="2.2" {height} rx="1.1" fill="white" />
              {/each}
            {:else}
              <g fill="none" stroke="#fffdf8" stroke-width=".72" opacity=".86">
                {#each Array(11) as _, i}
                  {@const y = 22 + i * .6}
                  <path d="M4 {y} C14 {20 + i * 2.4} 16 {2 + i * 2.6} 25 {21 + i * .8} S39 {12 + i * 2.1} 46 {y}" />
                {/each}
              </g>
            {/if}
          </svg>
        </button>
      {/if}
      {#if orb.task}
        <button data-hit class="badge" aria-expanded={orb.review === 'tasks'}
          aria-label="Switch background tasks, {taskIndex} of {orb.tasks.length}"
          title="Task {taskIndex} of {orb.tasks.length} · {orb.task.text}"
          onclick={() => orb.review === 'tasks' ? closeReview() : orb.review = 'tasks'}>{taskIndex}/{orb.tasks.length}</button>
      {/if}
    </div>

    {#if speech.busy}
      <div class="listening" data-hit>
        <span role="status">{speech.phase === 'recording' ? 'Listening' : speech.phase === 'starting' ? 'Opening microphone…' : 'Transcribing…'}</span>
        <button class="round" aria-label="Cancel voice input" onclick={cancel}><Icon name="x" /></button>
      </div>
    {/if}

    {#if orb.writing}
      <section class="panel controls" aria-label="Compose" data-hit>
        <div class="options">
          {#each modes as key}
            <button aria-pressed={mode === key} onclick={() => compose(key)}>{modeNames[key]}</button>
          {/each}
          <button disabled={orb.pointing || !!orb.desktop || speech.busy} title="Choose a screen target for Do it"
            onclick={() => orb.point()}><Icon name="pointer" />Point</button>
          <button class="round" title="History" aria-label="History" onclick={() => orb.review = 'history'}><Icon name="clock" size={18} /></button>
          <button class="round" title="Open companion" aria-label="Open companion" onclick={() => core.openCompanion()}><Icon name="window" size={18} /></button>
          <button class="round" aria-label="Collapse" onclick={collapse}><Icon name="x" size={18} /></button>
        </div>
        {#if mode === 'correct'}
          <div class="context">
            <span class="truncate">Correcting · {orb.correcting?.text ?? 'Ended task'}</span>
            <button disabled={locked} onclick={() => { orb.discardCorrection(); void focus() }}>Discard</button>
          </div>
        {:else if mode === 'desktop' && orb.points.length}
          <div class="context"><span>Screen target attached</span>
            <button disabled={locked} onclick={() => orb.removePoint()}>Remove</button></div>
        {/if}
        {#if blocked}
          <div class="context" role="status">
            <span>{blocked}</span>
            {#if mode === 'desktop' && orb.pointIssue && !orb.desktop}
              <button disabled={locked} onclick={() => orb.removePoint()}>Continue without Point</button>
            {:else if mode === 'correct' && orb.correcting && live(orb.correcting)}
              {@const run = orb.correcting}
              {#if orb.detail?.sessionId === run.sessionId}
                <button class="black" disabled={locked} onclick={() => {
                  orb.draft.target = { sessionId: run.sessionId, expectedRevision: run.revision }
                  void focus()
                }}>Use revision {run.revision}</button>
              {:else}
                <button class="black" onclick={() => orb.inspect(run)}>Review</button>
              {/if}
            {/if}
          </div>
        {/if}
      </section>
    {/if}

    {#if working.length}
      <section class="panel live scroll" data-hit aria-label="In progress">
        {#each working as run (run.sessionId)}
          <div class="row" class:desktop={run.kind === 'desktop'} data-session={run.sessionId}>
            <button class="item" onclick={() => orb.inspect(run)} title={run.text}>
              <Icon name={run.kind === 'desktop' ? 'monitor' : 'chat'} size={18} />
              <span class="truncate">{run.text}<small>{modeNames[run.kind]} · {activity(run)}</small></span>
            </button>
            {#if run.kind === 'desktop' && live(run)}
              <button aria-label="Correct {run.text}" onclick={() => correct(run)}>Correct</button>
            {/if}
            {@render stop(run)}
          </div>
          {#if run.kind === 'desktop' && !orb.shortcut}
            <small class="shortcut" role="status">Stop shortcut unavailable. Use the Stop button here.</small>
          {/if}
        {/each}
      </section>
    {/if}

    {#if orb.needsRelease}
      <div class="panel notice" role="alert" data-hit>
        <span>Desktop release unconfirmed. Check held keys and mouse buttons.</span>
        <button class="black" disabled={orb.releasing || !!orb.desktop} onclick={() => orb.retryRelease()}>Retry release</button>
      </div>
    {/if}

    {#if orb.error}
      <div class="panel notice" role="alert" data-hit>
        <span class="scroll">{orb.error}</span>
        <button class="round" aria-label="Dismiss" onclick={() => orb.error = ''}><Icon name="x" /></button>
      </div>
    {/if}

    {#if orb.approval}
      {#key orb.approval.id}<Approval {orb} wait={orb.approval} />{/key}
    {/if}

    {#if orb.review}
      <section class="panel review scroll" data-hit aria-label="Review">
        {#if orb.review === 'tasks' || orb.review === 'history'}
          {@const tasks = orb.review === 'tasks'}
          {@const list = tasks ? orb.tasks : orb.runs.toReversed()}
          <header>
            <h2>{tasks ? 'Background tasks' : 'History'}</h2>
            {#if tasks}<button onclick={() => orb.review = 'history'}>View all <Icon name="chevronRight" /></button>{/if}
            <button class="round" aria-label="Close review" onclick={closeReview}><Icon name="x" size={18} /></button>
          </header>
          {#each list as run (run.sessionId)}
            <div class="row">
              <button class="item choice" class:selected={tasks && run.sessionId === orb.task?.sessionId}
                onclick={() => orb.inspect(run)}>
                <span class="truncate">{run.text}</span>
                <small>{tasks ? activity(run) : modeNames[run.kind] + ' · ' + label(run)}</small>
              </button>
              {#if run.kind === 'background' && active(run)}{@render stop(run)}{/if}
            </div>
          {:else}
            <p class="meta">{tasks ? 'No background tasks running.' : 'No activity yet.'}</p>
          {/each}
        {:else}
          {@const run = orb.detail}
          <header>
            <button class="round" aria-label="History" onclick={() => orb.review = 'history'}><Icon name="chevronLeft" /></button>
            <p class="meta">{run ? modeNames[run.kind] + ' · ' + activity(run) : 'Waiting for task…'}</p>
            {#if run?.kind === 'background' && active(run)}{@render stop(run)}{/if}
            <button class="round" aria-label="Close review" onclick={closeReview}><Icon name="x" size={18} /></button>
          </header>
          {#if run}
            {#key run.turnId}
              <div class="result">
                <p class="prompt">{run.text}</p>
                {#if run.correction}<p class="prompt">Revision {run.revision} · {run.correction}</p>{/if}
                {#if run.error}<p role="alert">{run.error}</p>{/if}
                {#if run.answer}<p class="answer" aria-live="polite" aria-busy={active(run)}>{run.answer}</p>{/if}
              </div>
            {/key}
          {/if}
        {/if}
      </section>
    {/if}
  </main>
{/if}
