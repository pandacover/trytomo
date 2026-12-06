// The account's usage as the main process reports it (src/main/usage): an API key's dollars and
// replies paused at a limit. Read when the sidebar's meter mounts and when Settings › Usage opens,
// then kept current by usage events; never polled.
import type { UsageEvent, UsagePause, UsageView } from '@shared/usage'
import { app } from './store.svelte'

const api = window.api

class Meter {
  view = $state<UsageView | null>(null)
  /** Settings opens on its Usage tab next time (the meter's click). */
  wantTab = false
  private started = false

  /** The message is in the conversation open now: a job's thread, or a turn of Tomo's conversation. */
  private inView(messageId: string) {
    return app.view?.path.some((n) => n.message.id === messageId) ?? false
  }

  /** Continues a paused reply now, wherever it is. */
  async continueNow(pause: UsagePause) {
    if (this.inView(pause.messageId)) return app.continueReply(pause.messageId)
    await app.attempt(() => api.chat.continue({ sessionId: pause.sessionId, assistantId: pause.messageId }))
  }

  start() {
    if (this.started) return
    this.started = true
    api.usage.onEvent((e) => this.on(e))
    void api.usage.get().then(
      (v) => (this.view = v),
      () => undefined
    )
  }

  pauseFor(messageId: string): UsagePause | null {
    return this.view?.pauses.find((p) => p.messageId === messageId) ?? null
  }

  /** Reads it again (a view of it opened: today's dollars may be yesterday's). */
  async refresh() {
    const v = await app.attempt(() => api.usage.get())
    if (v) this.view = v
  }

  /** The paused reply stays stopped, to continue by hand. */
  async cancel(messageId: string) {
    const v = await app.attempt(() => api.usage.cancelPause(messageId))
    if (v) this.view = v
  }

  openSettings() {
    this.wantTab = true
    app.settingsOpen = true
  }

  /** Settings asks which tab to open on. */
  takeTab() {
    const want = this.wantTab
    this.wantTab = false
    return want
  }

  private on(e: UsageEvent) {
    this.view = e.view
    // A paused reply runs again by itself: the conversation showing it reloads, to stream it. In
    // Tomo's conversation the reply is a turn of a job's thread, so it's found by message.
    if (e.type === 'resumed' && app.view && this.inView(e.messageId)) {
      app.liveIds.add(e.messageId)
      if (app.isPrimary) void app.openPrimary()
      else void app.open(app.view.session.id)
    }
  }
}

export const meter = new Meter()
