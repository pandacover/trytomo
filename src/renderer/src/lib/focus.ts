import { tick } from 'svelte'

/** `use:focusSelect`: a field that opens in place of a title takes the keyboard, its text selected. */
export const focusSelect = (el: HTMLInputElement) => {
  el.focus()
  // Its text (bind:value) is put in after this runs: selected at once there was nothing to select,
  // and what was typed next went after the old title instead of replacing it.
  void tick().then(() => el.select())
}
