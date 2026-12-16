/** Installed alongside a normal observation in the existing isolated world.
 * Keep nodes, form details and identities there. A probe returns only flags
 * and opaque refs from this one snapshot. It cannot change refs or give input.
 */
export const WATCH_PAGE_JS = `
  const present = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('[aria-hidden=true],[hidden]')
  const dialogs = () => Array.from(document.querySelectorAll('[role=alertdialog],[aria-modal=true],dialog[open],[role=dialog]')).filter(present)
  const busy = () => document.readyState === 'loading' ||
    Array.from(document.querySelectorAll('[aria-busy=true],[role=progressbar],progress')).some(el => {
      if (!present(el)) return false
      if (el.tagName === 'PROGRESS') return el.position < 1
      const value = el.getAttribute('aria-valuenow')
      return value === null || Number(value) < Number(el.getAttribute('aria-valuemax') ?? 100)
    })
  const originalDialogs = dialogs()
  const changedDialog = () => dialogs().find(el => !originalDialogs.includes(el))
  const attributes = el => JSON.stringify([el.disabled, el.readOnly, el.checked, el.selected,
    el.getAttribute('aria-selected'), el.getAttribute('aria-checked'), el.getAttribute('aria-expanded'),
    !!el.closest('[inert],[aria-disabled=true],[aria-busy=true]')])
  state.attributes = attributes
  state.pending = busy()
  // Re-evaluate dependencies in the same JS turn as target resolution.
  // A background load or non-modal notice outside the target is advisory.
  state.stale = (record, afterInput) => {
    const el = record.el
    if (dialogs().some(d => !originalDialogs.includes(d) && !d.contains(el) &&
        (d.matches(':modal,[aria-modal=true]') || d.contains(document.activeElement)))) return true
    if (record.attributes === undefined) return false
    return record.attributes !== attributes(el) || (!afterInput && record.wasBlank && el.value !== '')
  }
  state.changes = () => {
    const targets = []
    for (const [id, r] of refs) {
      const el = r.el
      if (!el.isConnected || !present(el) || rect(el) !== r.rect || attributes(el) !== r.attributes ||
          identity(el) !== r.identity || (r.wasBlank && el.value !== '')) targets.push(id)
    }
    return {
      busy: busy(), dialog: !!changedDialog(),
      focus: (focus?.el ?? null) !== document.activeElement, targets
    }
  }
`

export const changeProbeJs = (observation: string) => `(() => {
  const observation = ${JSON.stringify(observation)}
  const page = globalThis[Symbol.for('tomo.observation')]
  const state = page?.observation === observation ? page : globalThis[Symbol.for('tomo.screenshot')]
  if (!state?.changes || state.observation !== observation) return null
  return { ...state.changes(), initiallyBusy: state.pending }
})()`

// Cleanup can race a replacement observation. Only the original token may
// detach its DOM observer and release the references in this isolated world.
export const dropObservationJs = (observation: string) => `(() => {
  for (const name of ['tomo.observation', 'tomo.screenshot']) {
    const key = Symbol.for(name)
    const state = globalThis[key]
    if (state?.observation === ${JSON.stringify(observation)}) {
      state.stop()
      delete globalThis[key]
    }
  }
})()`

export interface PageSignals {
  initiallyBusy: boolean
  busy: boolean
  dialog: boolean
  focus: boolean
  targets: string[]
}

/** Edges only. A busy region can appear during inference and then complete
 * before the next action. A signal alone never invalidates an observation. */
export function pageChanges(before: PageSignals | undefined, now: PageSignals) {
  const result: Array<'loaded' | 'dialog' | 'focus' | 'target'> = []
  if ((before?.busy ?? now.initiallyBusy) && !now.busy) result.push('loaded')
  if (now.dialog && !before?.dialog) result.push('dialog')
  if (now.focus && !before?.focus) result.push('focus')
  const old = new Set(before?.targets)
  if (now.targets.some(id => !old.has(id))) result.push('target')
  return result
}

// One probe at a time. A permission or ownership change even during the
// asynchronous read ends this stream. Ignore a delayed result after Stop.
export function watchPageSignals(
  signal: AbortSignal,
  allowed: () => boolean,
  sample: () => Promise<PageSignals | null>,
  notify: (change: ReturnType<typeof pageChanges>[number]) => void,
  interval = 80
) {
  let before: PageSignals | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', end)
    before = undefined
  }
  const poll = async () => {
    try {
      if (signal.aborted || !allowed()) return end()
      const now = await sample()
      if (!now || signal.aborted || !allowed()) return end()
      for (const reason of pageChanges(before, now)) notify(reason)
      before = now
      schedule()
    } catch { end() }
  }
  const schedule = () => {
    timer = setTimeout(() => void poll(), interval)
    timer.unref?.()
  }
  if (!signal.aborted) {
    signal.addEventListener('abort', end, { once: true })
    schedule()
  }
}
