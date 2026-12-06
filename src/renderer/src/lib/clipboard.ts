// Copying text. navigator.clipboard is only there in a secure context: Tomo's window, and pages
// over HTTPS. Over the Wi-Fi's plain-HTTP address (main/providers/lan.ts) it is missing, and the
// old copy command still works from a click.
export const copyText = async (text: string): Promise<void> => {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
  document.body.append(area)
  const focused = document.activeElement as HTMLElement | null
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error("This browser wouldn't copy.")
  } finally {
    area.remove()
    focused?.focus?.()
  }
}
