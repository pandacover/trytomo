<script lang="ts">
  import { onMount } from 'svelte'
  import { APPROVE_ARM_MS, type ComputerWait } from '@shared/computer'
  import type { OrbController } from './controller.svelte'

  let { orb, wait }: { orb: OrbController; wait: Extract<ComputerWait, { kind: 'approval' }> } = $props()
  let armed = $state(false)
  // Keyed by wait ID at the call site. Streaming activity doesn't restart the safety delay.
  onMount(() => {
    const timer = setTimeout(() => armed = true, APPROVE_ARM_MS)
    return () => clearTimeout(timer)
  })
</script>

<div class="panel approval" data-hit role="alertdialog" aria-labelledby="request-title">
  <div class="scroll">
    <p class="meta">Do it · Needs your OK</p>
    <h2 id="request-title">{wait.title}</h2>
    {#if wait.detail}<p class="detail">{wait.detail}</p>{/if}
  </div>
  <div class="actions">
    <button disabled={orb.answering === wait.id} onclick={() => orb.answer(wait.id, false)}>Deny</button>
    <button class="black" disabled={!armed || orb.answering === wait.id} onclick={() => orb.answer(wait.id, true)}>Approve</button>
  </div>
</div>
