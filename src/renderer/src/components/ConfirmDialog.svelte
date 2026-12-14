<script lang="ts">
  // The app's one confirmation dialog (lib/confirm.svelte.ts). It opens over everything, Settings
  // included: Escape and the scrim cancel only it, Enter confirms.
  import { confirmer } from '@/lib/confirm.svelte'
  import Modal from './Modal.svelte'

  const req = $derived(confirmer.open)

  const focusConfirm = (el: HTMLElement) => el.focus()

  // Capture, before Settings' own Escape on the window sees the key and closes itself too.
  $effect(() => {
    if (!req) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      confirmer.answer(false)
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  })
</script>

{#if req}
  <Modal
    z={90}
    width={400}
    card="glass-strong gap-4 rounded-2xl p-6"
    scrimLabel={req.cancel ?? 'Cancel'}
    onclose={() => confirmer.answer(false)}
    role="alertdialog"
    aria-labelledby="confirm-title"
    aria-describedby={req.body ? 'confirm-body' : undefined}
    data-confirm
  >
      <div class="flex flex-col gap-1 wrap-anywhere">
        <h2 id="confirm-title" class="t-title">{req.title}</h2>
        {#if req.body}<p id="confirm-body" class="text-body whitespace-pre-line text-fg-3">{req.body}</p>{/if}
      </div>
      <!-- Primary last: Cancel, then the action (red when it deletes). -->
      <div class="flex flex-wrap items-center justify-end gap-2">
        <button class="btn" data-confirm-cancel onclick={() => confirmer.answer(false)}>{req.cancel ?? 'Cancel'}</button>
        <button
          use:focusConfirm
          class="btn solid {req.danger ? '!bg-danger !text-on-solid' : ''}"
          data-confirm-ok
          onclick={() => confirmer.answer(true)}>{req.confirm}</button
        >
      </div>
  </Modal>
{/if}

<style>
  :global([data-touch]) .btn {
    min-height: 40px;
  }
</style>
