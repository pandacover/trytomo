/** `use:focusSelect`: a field that opens in place of a title takes the keyboard, its text selected. */
export const focusSelect = (el: HTMLInputElement) => {
  el.focus()
  el.select()
}
