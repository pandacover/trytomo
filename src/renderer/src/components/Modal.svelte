<script lang="ts">
  // A dialog over a scrim: the one shell every dialog uses (confirm, search, a skill's review, a
  // job's instructions). It keeps the card inside the part of the screen that shows, on a phone with
  // its keyboard up too, and scrolls its content inside rather than off the screen's edges
  // (app.css `.modal`). `top` hangs it from near the top (Search); `top="phone"` only on a phone,
  // for dialogs with fields to type in, so the keyboard never covers them.
  // Other attributes (role, aria-*, data-*) go on the dialog itself.
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import { fade, pop } from '@/lib/motion'
  import { dimsBar } from '@/lib/theme.svelte'

  let {
    onclose,
    scrimLabel = 'Close',
    z = 50,
    width = 560,
    top = false,
    card = '',
    popMs,
    children,
    ...rest
  }: {
    onclose: () => void
    /** The scrim is a button that closes it: what a screen reader calls it. */
    scrimLabel?: string
    z?: number
    /** The card's widest, in px. */
    width?: number
    top?: boolean | 'phone'
    /** The card's own classes (its padding, gap, rounding, glass). */
    card?: string
    popMs?: number
    children: Snippet
  } & Omit<HTMLAttributes<HTMLDivElement>, 'children'> = $props()
</script>

<div class="modal {top === 'phone' ? 'top-phone' : top ? 'top' : ''}" style="z-index: {z}" aria-modal="true" {...rest}>
  <button use:dimsBar class="absolute inset-0 bg-scrim backdrop-blur-[4px]" aria-label={scrimLabel} tabindex="-1" transition:fade={{ duration: 150 }} onclick={onclose}></button>
  <div class="modal-card {card}" style="max-width: {width}px" transition:pop={popMs ? { duration: popMs } : undefined}>
    {@render children()}
  </div>
</div>
