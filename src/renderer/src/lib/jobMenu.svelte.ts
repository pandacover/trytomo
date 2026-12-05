// The job menu (components/JobMenu.svelte): one menu for a job, the same from its row's ⋯, a
// right-click on the row, and the job's title in the bar. One is open at a time; the sidebar mounts
// the one menu outside its rows (a row's content-visibility would clip a fixed menu inside it).
// Rename happens where the menu was opened: in the row, or in the bar's title.
import { app } from './store.svelte'

/** Where the menu was opened from: a sidebar row (its ⋯ or a right-click) or the bar's title. */
export type JobMenuFrom = 'row' | 'bar'

export interface JobMenuAt {
  jobId: string
  /** The thread the menu acts on: the job's thread from a row, the open thread from the title. */
  threadId: string
  from: JobMenuFrom
  /** Which row, when a job shows in two sections (pinned, and needing you). */
  key?: string
  /** Where it opens: under the trigger, or at the pointer; `flipY` is its bottom edge when there is no room below. */
  x: number
  y: number
  flipY: number
  /** The control that opened it, which gets focus back when it closes. */
  trigger: HTMLElement | null
}

class JobMenu {
  at = $state<JobMenuAt | null>(null)
  /** A job being renamed (by its thread, as its row renames it), where, and the title being typed. */
  renaming = $state<{ threadId: string; from: JobMenuFrom; key?: string; draft: string } | null>(null)

  /** Renames in place: the row (a double-click, or the menu from it) or the bar's title. */
  startRename(threadId: string, from: JobMenuFrom, key: string | undefined, title: string) {
    this.close()
    this.renaming = { threadId, from, key, draft: title }
  }

  isRenaming(threadId: string, from: JobMenuFrom, key?: string) {
    const r = this.renaming
    return !!r && r.threadId === threadId && r.from === from && r.key === key
  }

  async commitRename() {
    const r = this.renaming
    this.renaming = null
    const title = r?.draft.trim()
    if (r && title) await app.rename(r.threadId, title)
  }

  cancelRename() {
    this.renaming = null
  }

  /** Opens the menu under a trigger (⋯, the title), or shuts it when that trigger's menu is open. */
  toggle(trigger: HTMLElement, at: Where) {
    if (this.at?.trigger === trigger) return this.close()
    const r = trigger.getBoundingClientRect()
    this.at = { ...at, x: r.left, y: r.bottom + 4, flipY: r.top - 4, trigger }
  }

  /** Opens the menu at the pointer (a right-click), or by the row when the keyboard asked. */
  openAt(e: MouseEvent, row: HTMLElement, at: Where) {
    e.preventDefault()
    const trigger = row.querySelector<HTMLElement>('button')
    // The context-menu key (or Shift+F10) fires with no pointer position: it opens under the row.
    if (e.clientX === 0 && e.clientY === 0) {
      const r = row.getBoundingClientRect()
      this.at = { ...at, x: r.left + 8, y: r.bottom + 4, flipY: r.top - 4, trigger }
    } else this.at = { ...at, x: e.clientX, y: e.clientY, flipY: e.clientY, trigger }
  }

  isOpen(jobId: string, from: JobMenuFrom, key?: string) {
    return this.at?.jobId === jobId && this.at.from === from && this.at.key === key
  }

  /** Shuts it; `refocus` puts focus back on what opened it (Esc, a chosen item). */
  close(refocus = false) {
    const trigger = this.at?.trigger
    this.at = null
    if (refocus && trigger?.isConnected) trigger.focus()
  }
}

type Where = Omit<JobMenuAt, 'x' | 'y' | 'flipY' | 'trigger'>

export const jobMenu = new JobMenu()

/**
 * Where a menu of this size goes: at its point, kept 8px inside the window, and above the point
 * when there is no room below it (a row at the sidebar's foot).
 */
export const placeMenu = (at: Pick<JobMenuAt, 'x' | 'y' | 'flipY'>, width: number, height: number) => {
  const left = Math.max(8, Math.min(at.x, innerWidth - width - 8))
  let top = at.y
  if (top + height > innerHeight - 8) top = at.flipY - height
  if (top < 8) top = Math.max(8, innerHeight - 8 - height)
  return { left, top }
}
