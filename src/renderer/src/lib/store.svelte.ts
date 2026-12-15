import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { parseContentCached, type ArtifactBlock } from '@shared/artifacts'
import { parseStep } from '@shared/steps'
import { Latest, Optimist } from './optimistic'
import { mentionPattern } from './mentions'
import { stopShortcutLabel, type ComputerDoing, type ComputerMode, type ComputerWait, type LessonAnswer, type LessonTarget } from '@shared/computer'
import { MODELS, type ChatModel } from '@shared/models'
import type { UpdateState } from '@shared/types'
import type { Connection } from '@shared/sync'
import type { McpServerInput, McpServerView } from '@shared/mcp'
import type { Schedule } from '@shared/schedules'
import { hasSkillText, type DemonstrationAction, type DemonstrationStatus, type Skill, type SkillDraft } from '@shared/skills'
import type { Ask, AskAnswer, SecretInfo } from '@shared/asks'
import { settleable } from '@shared/settle'
import type {
  Attachment,
  Bot,
  BotPatch,
  BrowserEvent,
  BrowserOwner,
  GroupMode,
  GroupSend,
  GroupSettings,
  Session,
  Job,
  JobDetail,
  JobStatus,
  ListedSession,
  MemoryView,
  Message,
  PathNode,
  Presence,
  SessionPatch,
  SessionView,
  SettingsView,
  StreamEvent
} from '@shared/types'

type ComputerEvent = Extract<StreamEvent, { type: 'computer' | 'computerShortcut' | 'computerMode' | 'computerDoing' | 'done' }>

const api = window.api

export interface Toast {
  id: number
  kind: 'error' | 'info'
  text: string
}

export interface OpenArtifact {
  identifier: string
  /** Which message's version is shown. */
  messageId: string
}

export type GroupSection = 'members' | 'memory' | 'skills' | 'activity'
export type PanelTab = { kind: 'group' } | { kind: 'browser' } | ({ kind: 'artifact' } & OpenArtifact)
export const tabKey = (t: PanelTab) => (t.kind === 'artifact' ? `artifact:${t.identifier}` : t.kind)

export interface PanelState {
  tabs: PanelTab[]
  active: string | null
  shown: boolean
}

/** An artifact of the open chat, with every complete version of it along the visible branch. */
export interface ChatArtifact {
  identifier: string
  title: string
  versions: Array<{ messageId: string; block: ArtifactBlock }>
}

/** Unsent composer text, keyed by chat id ('' is the new chat). `at` orders drafts in the sidebar. */
export interface Draft {
  replyTo?: string
  lesson?: LessonTarget
  requestedMode?: ComputerMode
  text: string
  at: number
}

const DRAFTS_KEY = 'chat-v2.drafts'

export const SIDEBAR_WIDTH = 256

/** A message the user sent that the main process hasn't taken yet. */
export interface Outgoing {
  id: number
  /** The chat it was sent in ('' is the new chat). */
  sessionId: string
  text: string
  attachments: Attachment[]
}

export const standIn = (over: Partial<Message> & Pick<Message, 'id' | 'role'>): Message => ({
  sessionId: '',
  parentId: null,
  activeChildId: null,
  content: '',
  status: 'complete',
  lineCount: 0,
  model: null,
  error: null,
  createdAt: Date.now(),
  attachments: [],
  usage: null,
  authorBotId: null,
  post: null,
  ...over
})

const restoreInto = <T extends { id: string }>(list: T[], removed: Array<{ item: T; at: number }>) => {
  for (const { item, at } of removed) if (!list.some((x) => x.id === item.id)) list.splice(Math.min(at, list.length), 0, item)
}

const loadDrafts = (): Array<[string, Draft]> => {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{}') as Record<string, Draft>
    return Object.entries(raw).filter(([, d]) => typeof d?.text === 'string' && d.text.trim() !== '')
  } catch {
    return []
  }
}

const draftTitle = (text: string) => {
  // Bound work on each keystroke even for megabyte pastes.
  const line = text.trimStart().slice(0, 400).replace(/\s+/g, ' ').trim()
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line || 'New chat'
}

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** Scope granted by the approval switch. See main/agent/deputy.ts. */
export const SWITCH_WORDS = 'Approve what my bots need to do the tasks I give them. Ask me about anything risky or outside the task.'

type SentNode = { node: PathNode; index: number }

class AppState {
  /** Every thread but the primary's conversation, each with where it stands (running, unread…). */
  sessions = $state<ListedSession[]>([])
  /** The open conversation with the primary bot or another bot. */
  view = $state<SessionView | null>(null)
  /** The view's messages as the main process last sent them (not reactive), by id. */
  private sent = new Map<string, SentNode>()

  bots = $state<Bot[]>([])
  jobs = $state<Job[]>([])
  primaryBot = $derived(this.bots.find((b) => b.isPrimary) ?? null)
  groups = $derived(this.sessions.filter((s) => s.kind === 'group' && s.group))
  group = $derived(this.view?.session.group)
  groupTopic = $derived(this.group && this.view ? this.view.path.findLastIndex((n) => n.message.post?.kind === 'topic') : -1)
  groupMembers = $derived.by(() => {
    if (!this.group) return []
    const botById = new Map(this.bots.map((bot) => [bot.id, bot]))
    return this.group.memberIds.flatMap((id) => botById.get(id) ?? [])
  })
  groupMentionPattern = $derived(mentionPattern(this.groupMembers))
  groupReadOnly = $derived(!!this.group && (this.group.archived || this.groupMembers.length < 2))
  groupEditor = $state<Session | 'new' | null>(null)
  private groupModes = new SvelteMap<string, GroupMode>()
  groupMode = $derived(this.groupModes.get(this.view?.session.id ?? '') ?? this.group?.mode ?? 'direct')
  groupBusy = new SvelteSet<string>()
  groupMemoryChanged = $state(0)
  currentBot = $derived(this.group ? null : (this.view?.session.botId ? this.bots.find((b) => b.id === this.view!.session.botId) : undefined) ?? this.primaryBot)
  primaryId = $state<string | null>(null)
  private activity = $state<Record<string, Presence>>({})
  // Questions arrive independently of computer approvals and running replies.
  presence = $derived.by(() => {
    if (!this.asks.length) return this.activity
    const visible = { ...this.activity }
    for (const ask of this.asks) {
      const id = ask.botId ?? this.sessions.find((s) => s.id === ask.sessionId)?.botId
      if (id) visible[id] = 'waiting'
    }
    return visible
  })
  team = $derived(this.bots.length > 1)
  jobDetail = $state<JobDetail | null>(null)
  /** Every active schedule (bots' own future work), soonest first. */
  schedules = $state<Schedule[]>([])
  skills = $state<Skill[]>([])
  groupSkillId = $state<string>()
  groupSkills = $derived(this.group ? this.skills.filter((s) => !s.botId && (!s.groupId || s.groupId === this.view?.session.id)) : [])
  groupSkill = $derived(this.groupSkillId ? this.groupSkills.find((s) => s.id === this.groupSkillId) : undefined)

  /** Cards bots wait on: a pick between options, or a secret (shared/asks.ts). Oldest first. */
  asks = $state<Ask[]>([])
  /** The secrets typed into those cards, by name (never values): Settings › Secrets. */
  secrets = $state<SecretInfo[]>([])
  /** Device-local recording. A null session binds on first send, a null message records from the start. */
  recording = $state<{ sessionId: string | null; fromMessageId: string | null; startedAt: number } | null>(null)
  /** A desktop demonstration belongs to this window, independently of the open chat. */
  demonstration = $state<DemonstrationStatus | null>(null)
  private demonstrationGroup?: string
  demonstrationBusy = $state(false)
  demonstrating = $derived(!!this.demonstration || this.demonstrationBusy)
  reviewingDemonstration = $state(false)
  draftingSkill = $state(false)
  skillDraft = $state<SkillDraft | null>(null)
  isPrimary = $derived(this.view?.session.kind === 'primary')
  jobByThread = $derived(new Map(this.jobs.flatMap((j) => (j.threadId ? [[j.threadId, j] as const] : []))))
  /** Index once to avoid searching all threads for each sidebar row. */
  private ownThreadByJob = $derived.by(() => {
    const primary = this.primaryBot?.id
    const out = new Map<string, ListedSession>()
    for (const s of this.sessions) if (s.kind === 'worker' && s.botId === primary && s.jobId && !out.has(s.jobId)) out.set(s.jobId, s)
    return out
  })
  /** Optimistic sends stay here until confirmed. On failure the composer restores text and files. */
  outbox = $state<Outgoing[]>([])
  pending = $derived(this.outbox.filter((o) => o.sessionId === (this.view?.session.id ?? '')))
  // Merge only for display. In particular the last activity row must never
  // become the parent of a direct message or the start of a skill recording.
  timeline = $derived.by(() => {
    const path = this.view?.path ?? []
    const activity = this.view?.activity
    if (!activity?.length) return path
    const out: PathNode[] = []
    let i = 0
    for (const node of path) {
      while (i < activity.length && activity[i]!.message.createdAt < node.message.createdAt) out.push(activity[i++]!)
      out.push(node)
    }
    return out.concat(activity.slice(i))
  })
  private activityById = $derived(new Map(this.view?.activity?.map((n) => [n.message.id, n.message])))
  emptyChat = $derived(this.pending.length === 0 && (!this.timeline.length || this.timeline.at(-1)?.message.post?.kind === 'topic'))
  /** The chat being opened: the sidebar marks it at once, before its messages load. */
  opening = $state<string | null>(null)
  private openingBot = $state<string | null>(null)
  selectedBotId = $derived(this.openingBot ?? this.currentBot?.id)
  changingBot = $derived(this.opening !== null ? this.opening !== this.view?.session.id : this.openingBot !== null && this.openingBot !== this.currentBot?.id)
  shownId = $derived(this.opening ?? this.view?.session.id ?? '')
  showingPrimary = $derived(this.opening !== null ? this.opening === this.primaryId : this.view?.session.kind === 'primary')
  /** Replies the user stopped, until they end: Stop shows that it was pressed. */
  stopping = new SvelteSet<string>()
  /** Replies whose model call dropped and is being retried, with the attempt: they show as reconnecting. */
  retrying = new SvelteMap<string, number>()
  currentJob = $derived.by<Job | null>(() => {
    const view = this.view
    if (!view || this.isPrimary) return null
    return this.jobByThread.get(view.session.id) ?? this.jobs.find((j) => j.id === view.session.jobId) ?? null
  })
  settings = $state<SettingsView | null>(null)
  // Suggestions are transient. A branch switch must never offer another reply's text.
  private suggestions = new SvelteMap<string, { messageId: string; text: string }>()
  get promptSuggestion() {
    if (!this.settings?.settings.promptSuggestionsEnabled || !this.view || this.opening || this.pending.length || this.streaming) return null
    const last = this.view.path.at(-1)?.message
    const suggestion = this.suggestions.get(this.view.session.id)
    return last?.status === 'complete' && last.role === 'assistant' && last.id === suggestion?.messageId ? suggestion : null
  }
  dismissSuggestion() {
    if (this.view) this.suggestions.delete(this.view.session.id)
  }
  models = $state.raw<readonly ChatModel[]>(MODELS)
  modelStatus = $state('')
  private catalogRequest = 0
  private catalogBusy = false

  // One catalog for every picker. Ignore a slow response from a previous sign-in.
  async refreshModels(reset = false) {
    if (!reset && this.catalogBusy) return
    const request = ++this.catalogRequest
    const view = this.settings
    if (reset) this.models = MODELS
    if (!view || !(view.settings.auth === 'apiKey' ? view.hasOpenAIKey : view.chatgpt)) {
      this.catalogBusy = false
      this.modelStatus = 'Connect an account to see available models'
      return
    }
    this.catalogBusy = true
    this.modelStatus = 'Checking available models…'
    const models = await api.settings.models().catch(() => null)
    if (request !== this.catalogRequest) return
    this.catalogBusy = false
    if (models) this.models = models
    this.modelStatus = !models ? 'Couldn’t refresh models. Reopen to retry.' : !models.length ? 'No chat models available for this account' : ''
  }
  /** The user's MCP servers (Settings › Connections); loaded when Settings opens. */
  mcpServers = $state<McpServerView[]>([])
  /** Settings is a modal over the chat; the chat stays mounted so drafts and scroll survive. */
  page = $state<'chat' | 'settings'>('chat')

  get settingsOpen(): boolean {
    return this.page === 'settings'
  }

  set settingsOpen(open: boolean) {
    this.page = open ? 'settings' : 'chat'
  }
  toasts = $state<Toast[]>([])
  findOpen = $state(false)
  /** Message ids whose replies started streaming in this window (artifacts auto-open for these). */
  liveIds = new SvelteSet<string>()
  narrow = $state(typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches)
  sidebarOpen = $state(!this.narrow)
  /** Over remote access: the connection to the computer ('online' always, in Tomo's own window). */
  connection = $state<Connection>('online')
  /** Bumped when remote access changed on the computer (a device paired, connected or went): Settings reads it again. */
  remoteChanged = $state(0)
  barActionsWidth = $state(0)
  sidebarWidth = $state(Number(localStorage.getItem('chat-v2:sidebar-width')) || SIDEBAR_WIDTH)

  update = $state<UpdateState | null>(null)
  /** The time, to the minute: what reads it (the sidebar's sections) is worked out again each minute. */
  minute = $state(Date.now())

  /** Pending composer attachments of the open chat. Shared so the browser panel can add captures. */
  draftAttachments = $state<Attachment[]>([])

  /** Unsent text per chat, saved on this device so it survives a restart. */
  drafts = new SvelteMap<string, Draft>(loadDrafts())
  /** Pending attachments of chats that aren't open (kept for this run only). */
  private parked = new SvelteMap<string, Attachment[]>()
  private draftsTimer: ReturnType<typeof setTimeout> | undefined

  memory = $state<MemoryView | null>(null)

  // Panel tabs belong to each chat. Hidden panels retain their tabs.
  panelTabs = $state<PanelTab[]>([])
  panelActive = $state<string | null>(null)
  panelShown = $state(false)
  private panels = new Map<string, PanelState>()
  /** The single browser stays mounted in its owning chat, even when a different chat is open. */
  browserSession = $state<string | null>(null)
  browserAlive = $derived(this.browserSession !== null)
  browser = $state({ url: '', title: '', loading: false, canBack: false, canForward: false })
  /** Set while the model is driving the browser; `by` is the reply driving it. */
  control = $state<{ active: boolean; label: string; by: BrowserOwner | null }>({ active: false, label: '', by: null })
  browsingHere = $derived(this.control.active && this.browserSession !== null && this.browserSession === (this.view?.session.id ?? ''))
  browsingFor(messageId: string): string | null {
    return this.control.active && this.control.by?.messageId === messageId ? this.control.label || 'Working' : null
  }
  /** Pointer and last click positions in page pixels. A new click restarts the ripple. */
  cursor = $state({ x: 0, y: 0, visible: false, click: null as { x: number; y: number } | null })

  computerSupported = $state(false)
  // Deliberately transient. Never restore a grant when reopening a draft, retrying, or continuing.
  groupComputer = $state<GroupSend['computer']>()
  clearGroupTools() {
    this.groupComputer = undefined
    this.groupSkillId = undefined
  }
  groupOperators = $derived(this.computerSupported ? this.groupMembers.filter((bot) => bot.modules.includes('computer')) : [])
  groupOperator = $derived(this.groupOperators.find((bot) => bot.id === this.groupComputer?.operatorId))
  computerWait = $state<ComputerWait>(null)
  /** Current computer activity, by message id (live only; never saved). */
  computerDoing = new SvelteMap<string, ComputerDoing>()
  computerModes = new SvelteMap<string, ComputerMode>()
  computerOwners = new SvelteMap<string, string>()
  pointAvailable = $state(false)
  shortcutRegistered = $state(false)
  hostMac = $state(false)
  stopShortcut = $derived(this.shortcutRegistered ? stopShortcutLabel(this.hostMac) : null)
  lesson = $derived(
    this.computerWait?.kind === 'teach' && (this.computerWait.sessionId === this.view?.session.id || this.isPrimary)
      ? this.computerWait
      : null
  )

  // Replay live state changes over a delayed snapshot without another round trip. A newer
  // resync replaces this buffer and invalidates the older response.
  private loadingComputer: ComputerEvent[] | null = null
  private async loadComputer() {
    const events: ComputerEvent[] = []
    this.loadingComputer = events
    const s = await api.computer.snapshot().catch(() => null)
    if (events !== this.loadingComputer) return
    this.loadingComputer = null
    if (!s) return
    this.computerSupported = s.supported
    this.pointAvailable = s.pointAvailable && !api.remote.here
    this.hostMac = s.hostMac
    this.shortcutRegistered = s.shortcutRegistered
    this.computerWait = s.waiting
    this.computerModes.clear()
    this.computerOwners.clear()
    this.computerDoing.clear()
    for (const r of s.runs) {
      this.computerOwners.set(r.messageId, r.sessionId)
      this.computerModes.set(r.messageId, r.mode)
      if (r.doing) this.computerDoing.set(r.messageId, r.doing)
    }
    for (const e of events) this.updateComputer(e)
  }

  private updateComputer(e: ComputerEvent) {
    this.loadingComputer?.push(e)
    if (e.type === 'computerShortcut') this.shortcutRegistered = e.registered
    else if (e.type === 'computer') this.computerWait = e.waiting
    else if (e.type === 'computerDoing') {
      if (e.doing) this.computerDoing.set(e.messageId, e.doing)
      else this.computerDoing.delete(e.messageId)
    } else if (e.type === 'computerMode') {
      this.computerOwners.set(e.messageId, e.sessionId)
      this.computerModes.set(e.messageId, e.mode)
    } else {
      this.computerDoing.delete(e.messageId)
      this.computerOwners.delete(e.messageId)
      this.computerModes.delete(e.messageId)
    }
  }

  pointing = $state(false)
  /** Bumped each time a finished Point adds its attachments, so the composer can take focus. */
  pointAdded = $state(0)
  /** Point's image and note belong together: removing one from the draft removes the other. */
  private pointPairs = new Map<string, string>()
  pointPartner(id: string): string | undefined {
    return this.pointPairs.get(id)
  }

  private toastSeq = 0
  private backfilling = new Map<string, Promise<void>>()
  private backfillAgain = new Set<string>()
  private optimist = new Optimist()
  private nav = new Latest()
  private outSeq = 0
  private standInSeq = 0

  private optimistic<A>(key: string, apply: () => (() => void) | void, call: () => Promise<A>, settle?: (result: A) => void, resync?: () => void) {
    return this.optimist.run({ key, apply, call, settle, resync, fail: (e) => this.toast(describe(e)) })
  }

  // Derived rather than getters: these are read all over the layout, and a getter would
  // re-scan (and for artifacts, re-parse) the whole conversation on every streamed line.
  streaming = $derived(this.group?.run?.status === 'running' || !!this.view?.path.some((n) => n.message.status === 'streaming'))

  private lastArtifacts: ChatArtifact[] = []
  private reports = new SvelteMap<string, ArtifactBlock[]>()
  async openReportArtifacts(messageId: string) {
    const blocks = this.reports.get(messageId) ?? await this.attempt(() => api.bots.reportArtifacts(messageId))
    if (!blocks || !this.isPrimary || !this.find(messageId)) return
    if (!blocks.length) return this.toast('This artifact is no longer available.')
    this.reports.set(messageId, blocks)
    for (const block of blocks) this.showArtifact({ identifier: block.identifier, messageId })
  }
  /** Positions of artifact-bearing messages, updated when a view arrives or an opening tag streams in. */
  private artifactSources = $state.raw<number[]>([])
  /** Complete versions in branch order, grouped by the first appearance of each artifact. */
  chatArtifacts = $derived.by((): ChatArtifact[] => {
    const byId = new Map<string, ChatArtifact>()
    for (const index of this.artifactSources) {
      const message = this.view?.path[index]?.message
      if (!message) continue
      const blocks = message.role === 'assistant' ? parseContentCached(message.content, message.id) : this.reports.get(message.id)
      if (!blocks) continue
      for (const b of blocks) {
        if (b.type !== 'artifact' || !b.complete) continue
        const a = byId.get(b.identifier) ?? { identifier: b.identifier, title: b.title, versions: [] }
        a.title = b.title
        a.versions.push({ messageId: message.id, block: b })
        byId.set(b.identifier, a)
      }
    }
    const out = [...byId.values()]
    // Preserve identity so unrelated streamed lines do not redraw artifact panels.
    const last = this.lastArtifacts
    return same(out, last) ? last : (this.lastArtifacts = out)
  })

  versionsOf(identifier: string): ChatArtifact['versions'] {
    return this.chatArtifacts.find((a) => a.identifier === identifier)?.versions ?? []
  }

  chat = $derived({
    model: (this.isPrimary ? this.primaryBot?.model : this.view?.session.model) ?? null,
    effort: this.view?.session.effort,
    systemPrompt: this.view?.session.systemPrompt ?? null,
    // What the chat's bot can use (Settings › Bots), not a switch of the chat's own.
    browserEnabled: this.currentBot?.modules.includes('browser') ?? false,
    computerEnabled: this.currentBot?.modules.includes('computer') ?? false
  })

  /** The panel's tabs that have something to show: an artifact not on this branch any more waits. */
  shownTabs = $derived.by(() => {
    const tabs = this.panelTabs.filter((t) => t.kind !== 'artifact' || this.versionsOf(t.identifier).length > 0)
    if (this.group) tabs.unshift({ kind: 'group' })
    return tabs
  })
  groupSection = $state<GroupSection>('members')
  showGroupPanel(section: GroupSection = 'members') {
    if (!this.group) return
    this.groupSection = section
    this.panelActive = 'group'
    this.panelShown = true
  }
  activeTab = $derived<PanelTab | null>(this.shownTabs.find((t) => tabKey(t) === this.panelActive) ?? this.shownTabs[0] ?? null)
  browserOpen = $derived(this.panelTabs.some((t) => t.kind === 'browser'))
  panelOpen = $derived(this.panelShown)
  artifact = $derived<OpenArtifact | null>(
    this.panelShown && this.activeTab?.kind === 'artifact' ? { identifier: this.activeTab.identifier, messageId: this.activeTab.messageId } : null
  )

  private openTab(tab: PanelTab) {
    // Over remote access the built-in browser is the computer's (a <webview> works only in Tomo's window).
    if (tab.kind === 'browser' && api.remote.here) return
    const key = tabKey(tab)
    const at = this.panelTabs.findIndex((t) => tabKey(t) === key)
    if (at === -1) this.panelTabs.push(tab)
    else this.panelTabs[at] = tab
    this.panelActive = key
    this.panelShown = true
    if (tab.kind === 'browser') this.browserSession = this.view?.session.id ?? ''
  }

  /** Move the single browser to the requesting chat, which may be in the background. */
  private placeBrowser(sessionId: string) {
    const here = this.view?.session.id ?? ''
    const was = this.browserSession
    if (was !== null && was !== sessionId) {
      if (was === here) this.closeTab('browser')
      else {
        const p = this.panels.get(was)
        if (p) {
          p.tabs = p.tabs.filter((t) => t.kind !== 'browser')
          if (p.active === 'browser') p.active = null
          if (p.tabs.length === 0) p.shown = false
        }
      }
    }
    if (sessionId === here) return this.openTab({ kind: 'browser' })
    const p = this.panels.get(sessionId) ?? { tabs: [], active: null, shown: false }
    if (!p.tabs.some((t) => t.kind === 'browser')) p.tabs.push({ kind: 'browser' })
    p.active = 'browser'
    p.shown = true
    this.panels.set(sessionId, p)
    this.browserSession = sessionId
  }

  private switchPanel(from: string, to: string) {
    if (from === to) return
    this.clearGroupTools()
    this.groupSection = 'members'
    this.panels.set(from, { tabs: this.panelTabs, active: this.panelActive, shown: this.panelShown })
    const next = this.panels.get(to)
    this.panels.delete(to)
    this.panelTabs = next?.tabs ?? []
    this.panelActive = next?.active ?? null
    this.panelShown = next?.shown ?? false
  }

  /** Only prune previously listed chats. A new thread may still be missing from the list. */
  private prunePanels(gone: ReadonlySet<string>) {
    for (const id of gone) this.panels.delete(id)
    const b = this.browserSession
    if (b !== null && gone.has(b) && b !== (this.view?.session.id ?? '')) this.browserSession = null
  }

  showArtifact(artifact: OpenArtifact) {
    this.openTab({ kind: 'artifact', identifier: artifact.identifier, messageId: artifact.messageId })
  }

  pickVersion(identifier: string, messageId: string) {
    const tab = this.panelTabs.find((t) => t.kind === 'artifact' && t.identifier === identifier)
    if (tab?.kind === 'artifact') tab.messageId = messageId
  }

  openBrowser() {
    this.openTab({ kind: 'browser' })
  }

  selectTab(key: string) {
    this.panelActive = key
  }

  closeTab(key: string) {
    const shown = this.shownTabs.map(tabKey)
    const at = shown.indexOf(key)
    this.panelTabs = this.panelTabs.filter((t) => tabKey(t) !== key)
    if (this.panelActive === key || this.panelActive === null) this.panelActive = shown[at + 1] ?? shown[at - 1] ?? null
    if (!this.group && this.panelTabs.length === 0) this.panelShown = false
    if (key === 'browser' && this.browserSession === (this.view?.session.id ?? '')) this.browserSession = null
  }

  togglePanel() {
    this.panelShown = !this.panelShown
  }

  addDraftAttachment(attachment: Attachment) {
    this.draftAttachments.push(attachment)
  }

  /** Late uploads and failed sends return to the original chat even after navigation. */
  attachTo(key: string, files: Attachment[]) {
    if (files.length === 0) return
    if ((this.view?.session.id ?? '') === key) this.draftAttachments.push(...files)
    else this.parked.set(key, [...(this.parked.get(key) ?? []), ...files])
  }

  /** Audio uploads being measured; sending waits for these. */
  analyzing = new SvelteSet<string>()

  async analyzeDraft(attachment: Attachment, data: ArrayBuffer) {
    this.analyzing.add(attachment.id)
    try {
      const { analyzeAudio } = await import('./analyzeAudio')
      const analysis = await analyzeAudio(data)
      await api.attachments.setAnalysis(attachment.id, analysis)
      // The file may wait in a chat that isn't open.
      const drafts = [this.draftAttachments, ...this.parked.values()].flat()
      const draft = drafts.find((a) => a.id === attachment.id)
      if (draft) draft.analysis = analysis
    } catch (e) {
      this.toast(`Couldn't analyse ${attachment.name}: ${describe(e)}`)
    } finally {
      this.analyzing.delete(attachment.id)
    }
  }

  async saveAttachment(a: Attachment) {
    const path = await this.attempt(() => api.attachments.saveAs(a.id, a.name))
    if (path) this.toast(`Saved to ${path}`, 'info')
  }

  draftText(key: string) {
    return this.drafts.get(key)?.text ?? ''
  }

  hasDraft(key: string) {
    if (this.drafts.has(key)) return true
    const open = (this.view?.session.id ?? '') === key
    return open ? this.draftAttachments.length > 0 : (this.parked.get(key)?.length ?? 0) > 0
  }

  setDraft(key: string, text: string, lesson?: LessonTarget, requestedMode?: ComputerMode, replyTo?: string) {
    const prev = this.drafts.get(key)
    const sameTarget = prev?.replyTo === replyTo && prev?.lesson?.id === lesson?.id && prev?.requestedMode === requestedMode
    if (prev?.text === text && sameTarget) return
    if (!/\S/.test(text)) {
      if (!prev) return
      this.drafts.delete(key)
    } else if (sameTarget && prev && this.newestDraft() === key && (key !== '' || draftTitle(prev.text) === draftTitle(text))) {
      // Preserve list identity when typing changes neither the draft order nor the sidebar title.
      prev.text = text
      prev.at = Date.now()
    } else {
      this.drafts.set(key, { text, at: Date.now(), lesson, requestedMode, replyTo })
    }
    clearTimeout(this.draftsTimer)
    this.draftsTimer = setTimeout(() => this.saveDrafts(), 300)
  }

  private newestDraft(): string | null {
    let key: string | null = null
    let at = -Infinity
    for (const [k, d] of this.drafts) if (d.at > at) [key, at] = [k, d.at]
    return key
  }

  saveDrafts() {
    clearTimeout(this.draftsTimer)
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(this.drafts)))
    } catch {
      // Storage full or unavailable: drafts still last until the app closes.
    }
  }

  parkAttachments(key: string) {
    if (this.draftAttachments.length > 0) this.parked.set(key, this.draftAttachments)
    else this.parked.delete(key)
    this.draftAttachments = []
  }

  unparkAttachments(key: string) {
    this.draftAttachments = this.parked.get(key) ?? []
    this.parked.delete(key)
  }

  discardDraft(key: string) {
    const open = (this.view?.session.id ?? '') === key
    const files = open ? this.draftAttachments : (this.parked.get(key) ?? [])
    for (const a of files) void api.attachments.discard(a.id).catch(() => {})
    if (open) this.draftAttachments = []
    this.parked.delete(key)
    this.setDraft(key, '')
  }

  private onBrowserEvent(e: BrowserEvent) {
    // The browser opens in the thread of the reply that needs it, not in whichever chat is open.
    if (e.type === 'open') this.placeBrowser(e.sessionId ?? this.view?.session.id ?? '')
    else if (e.type === 'control') {
      this.control = { active: e.active, label: e.label, by: e.by }
      if (e.active) this.placeBrowser(e.by?.sessionId ?? this.view?.session.id ?? '')
      else {
        this.cursor.visible = false
        this.cursor.click = null
      }
    } else if (e.type === 'cursor') {
      this.cursor.x = e.x
      this.cursor.y = e.y
      this.cursor.visible = true
      if (e.click) this.cursor.click = { x: e.x, y: e.y }
    }
  }

  async init() {
    api.chat.onEvent((e) => this.onEvent(e))
    api.browser.onEvent((e) => this.onBrowserEvent(e))
    api.updates.onEvent((s) => (this.update = s))
    api.remote.onConnection((s) => (this.connection = s))
    void this.loadComputer()
    void api.asks.list().then((a) => (this.asks = a)).catch(() => {})
    void api.updates.get().then((s) => (this.update = s)).catch(() => {})
    void api.bots.presence().then((p) => (this.activity = p)).catch(() => {})
    addEventListener('beforeunload', () => this.saveDrafts())
    setInterval(() => (this.minute = Date.now()), 60_000)
    void this.loadSchedules()
    void this.loadSkills()
    const before = this.changes
    const [listed, , , primary] = await Promise.all([this.refreshSessions(), this.loadSettings(), this.loadBots(), this.attempt(() => api.jobs.primary())])
    // The new chat's unsent draft (from before bots) is now said to the primary.
    const loose = this.drafts.get('')
    if (loose && primary && !this.drafts.has(primary.session.id)) this.drafts.set(primary.session.id, loose)
    // Prune only after both lists load. A failed read would erase drafts.
    if (listed && primary) this.pruneDrafts(primary.session.id)
    if (primary && !this.view) {
      this.setView(primary)
      if (before !== this.changes) this.requestRefresh()
    }
  }

  pruneDrafts(primaryId: string) {
    const listed = new Set(this.sessions.map((s) => s.id))
    for (const key of [...this.drafts.keys()]) if (key !== primaryId && !listed.has(key)) this.setDraft(key, '')
  }

  /** Reload after a remote restart or a gap too large for event replay. */
  private async resync() {
    // We may have missed the end of a reply. Drop stale lines even if the snapshot fails.
    this.computerDoing.clear()
    this.retrying.clear()
    void this.loadComputer()
    void api.bots.presence().then((p) => (this.activity = p)).catch(() => {})
    void api.asks.list().then((a) => (this.asks = a)).catch(() => {})
    await Promise.all([
      this.refreshSessions(),
      this.loadBots(),
      this.loadSchedules(),
      this.loadSkills(),
      this.loadSettings(),
      this.loadMcp(),
      this.loadSecrets(),
      ...(this.memory ? [this.loadMemory()] : []),
      this.view ? this.reloadView() : this.openPrimary(),
      ...(this.jobDetail ? [this.loadJobDetail(this.jobDetail.job.id)] : [])
    ])
  }

  async loadMcp() {
    const servers = await this.attempt(() => api.mcp.list())
    if (servers) this.mcpServers = servers
  }

  mcpWith(id: string, input: Pick<McpServerInput, 'enabled' | 'access' | 'toolAccess'>) {
    return (servers: McpServerView[]) =>
      servers.map((s) =>
        s.id !== id
          ? s
          : {
              ...s,
              ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
              ...(input.access !== undefined ? { access: input.access } : {}),
              ...(input.toolAccess !== undefined ? { toolAccess: input.toolAccess } : {})
            }
      )
  }

  mcpWithBot(id: string, botId: string, on: boolean) {
    const all = this.bots.map((b) => b.id)
    return (servers: McpServerView[]) =>
      servers.map((s) => {
        if (s.id !== id) return s
        const had = s.bots === 'all' ? all : s.bots
        const bots = on ? (s.bots === 'all' || had.includes(botId) ? s.bots : [...had, botId]) : had.filter((b) => b !== botId)
        return { ...s, bots }
      })
  }

  /** Predict simple changes immediately, then replace them with the confirmed server list. */
  async changeMcp(f: () => Promise<McpServerView[]>, predict?: (servers: McpServerView[]) => McpServerView[]) {
    const servers = await this.optimistic(
      'mcp',
      () => {
        if (!predict) return
        const was = this.mcpServers
        this.mcpServers = predict($state.snapshot(was) as McpServerView[])
        return () => (this.mcpServers = was)
      },
      f,
      (list) => (this.mcpServers = list),
      () => void this.loadMcp()
    )
    return servers.ok
  }

  askIn(messageId: string) {
    return this.asks.find((a) => a.messageId === messageId) ?? null
  }

  /** Answers a card; the list comes back by event. False when it had already gone (answered elsewhere, or the reply stopped). */
  async answerAsk(id: string, answer: AskAnswer) {
    const ok = await this.attempt(() => api.asks.answer(id, answer))
    if (ok === false) this.asks = this.asks.filter((a) => a.id !== id)
    return ok === true
  }

  async loadSecrets() {
    const list = await this.attempt(() => api.asks.secrets())
    if (list) this.secrets = list
  }

  async removeSecret(name: string) {
    this.secrets = this.secrets.filter((s) => s.name !== name)
    await this.attempt(() => api.asks.removeSecret(name))
    void this.loadSecrets()
  }

  async loadSkills() {
    const list = await this.attempt(() => api.skills.list())
    if (list) this.skills = list
  }

  recordingProgress = $derived.by(() => {
    const r = this.recording
    const path = this.view?.path ?? []
    const at = r?.fromMessageId ? path.findIndex((n) => n.message.id === r.fromMessageId) : -1
    const missing = !!r?.fromMessageId && at < 0
    let replies = 0
    let actions = 0
    if (r && this.recordingHere && !missing) {
      for (let i = Math.max(this.groupTopic, at) + 1; i < path.length; i++) {
        const m = path[i]!.message
        if (m.role !== 'assistant' || m.post || m.status !== 'complete' || !hasSkillText(m.content)) continue
        replies++
        actions += m.content.match(/^::step /gm)?.length ?? 0
      }
    }
    const busy = this.streaming || this.pending.length > 0
    return { replies, actions, missing, busy, ready: replies > 0 && !busy }
  })

  get recordingHere() {
    const r = this.recording
    return !!r && (r.sessionId === null ? this.view === null : r.sessionId === this.view?.session.id)
  }

  get canDemonstrate() {
    if (api.remote.here || this.demonstrating || this.draftingSkill || this.skillDraft || this.pointing) return false
    if (!this.recording) return true
    const progress = this.recordingProgress
    return this.recordingHere && !progress.replies && !progress.missing && !progress.busy
  }

  async demonstrate(action: DemonstrationAction) {
    if (api.remote.here || this.demonstrationBusy) return
    const current = this.demonstration
    if (action === 'status') {
      if (current?.phase !== 'recording') return
      // A slow poll must never bring a discarded or reviewed recording back.
      const status = await api.skills.demonstrate(action).catch(() => ({ ...current, notice: 'Couldn’t check recording status. Retrying…' }))
      if (this.demonstration === current && !this.demonstrationBusy) this.demonstration = status.phase === 'idle' ? null : status
      return
    }
    if (action === 'start' ? !this.canDemonstrate : !current) return
    if (action === 'review' && (!current?.count || this.skillDraft || this.draftingSkill)) return
    const groupId = this.group ? this.view?.session.id : undefined
    this.demonstrationBusy = true
    try {
      const result = await this.attempt(() => api.skills.demonstrate(action))
      if (!result) return
      this.demonstration = result.phase === 'idle' ? null : result
      // Keep an empty chat recording if native consent or setup was cancelled.
      if (action === 'start' && this.demonstration) {
        this.demonstrationGroup = groupId
        this.recording = null
      }
      if (action === 'review') {
        if (!result.draft || !hasSkillText(result.draft.steps)) return this.toast('No clicks were captured to review.')
        this.reviewingDemonstration = true
        this.skillDraft = this.demonstrationGroup ? { ...result.draft, groupId: this.demonstrationGroup } : result.draft
      }
    } finally {
      this.demonstrationBusy = false
    }
  }

  startRecording() {
    if (this.demonstrating || this.draftingSkill || this.recordingHere) return
    const view = this.view
    const path = view?.path ?? []
    // A reply in progress keeps its message ID when it finishes. Anchor
    // before the request so both the request and that reply are recorded.
    const active = path.findLastIndex((n) => n.message.status === 'streaming')
    const run = view?.session.group?.run
    let start = path.length
    if (run?.status === 'running') {
      const source = path.findIndex((n) => n.message.id === run.sourceId)
      if (source >= 0) start = source
    } else if (active >= 0) {
      start = path[active - 1]?.message.role === 'user' ? active - 1 : active
    }
    this.recording = { sessionId: view?.session.id ?? null, fromMessageId: path[start - 1]?.message.id ?? null, startedAt: Date.now() }
  }

  cancelRecording() {
    this.recording = null
  }

  async finishRecording() {
    const r = this.recording
    if (!r?.sessionId || !this.recordingHere || this.demonstrating || this.draftingSkill || !this.recordingProgress.ready) return
    const sessionId = r.sessionId
    this.draftingSkill = true
    try {
      const draft = await this.attempt(() => api.skills.draft({ sessionId, fromMessageId: r.fromMessageId }))
      if (!draft || this.recording !== r) return
      if (!hasSkillText(draft.steps)) return this.toast('The draft had no steps. Your recording is still here. Try again after a completed reply.')
      this.recording = null
      this.skillDraft = draft
    } finally {
      this.draftingSkill = false
    }
  }

  canLearnGroup = $derived(this.group?.run?.status === 'complete' && !this.demonstrating && !this.draftingSkill && !this.groupReadOnly && !this.streaming)

  async learnGroup(updateId?: string) {
    const sessionId = this.view?.session.id
    if (!sessionId || !this.canLearnGroup) return
    this.draftingSkill = true
    try {
      const draft = await this.attempt(() => api.skills.draft({ sessionId, fromMessageId: null, latestRun: true, updateId }))
      if (draft) this.skillDraft = draft
    } finally {
      this.draftingSkill = false
    }
  }

  newSkill(template?: SkillDraft) {
    this.skillDraft = template ? { ...template } : { name: '', when: '', steps: '', botId: null, sourceSessionId: null }
  }

  editSkill(s: Skill) {
    this.skillDraft = { id: s.id, templateId: s.templateId, name: s.name, when: s.when, steps: s.steps, botId: s.botId, groupId: s.groupId, sourceSessionId: s.sourceSessionId }
  }

  closeSkillReview() {
    this.skillDraft = null
    this.reviewingDemonstration = false
  }

  async saveSkill(draft: SkillDraft) {
    const saved = await this.attempt(() => api.skills.save(draft))
    if (!saved) return false
    this.closeSkillReview()
    this.toast(draft.id ? 'Skill updated' : `Saved the skill “${saved.name}”`, 'info')
    await this.loadSkills()
    return true
  }

  async removeSkill(id: string) {
    const at = this.skills.findIndex((s) => s.id === id)
    const removed = at >= 0 ? this.skills.splice(at, 1) : []
    const ok = await this.attempt(() => api.skills.remove(id).then(() => true))
    if (!ok && removed[0]) this.skills.splice(at, 0, removed[0])
  }

  async loadSchedules() {
    const list = await this.attempt(() => api.schedules.list())
    if (list) this.schedules = list
  }

  async cancelSchedule(id: string) {
    const ended = await this.optimistic(
      `schedule:${id}`,
      () => {
        const fromList = this.schedules.findIndex((x) => x.id === id)
        const removed = fromList >= 0 ? this.schedules.splice(fromList, 1).map((item) => ({ item, at: fromList })) : []
        const detail = this.jobDetail
        const fromDetail = detail ? detail.schedules.findIndex((x) => x.id === id) : -1
        const removedDetail = detail && fromDetail >= 0 ? detail.schedules.splice(fromDetail, 1).map((item) => ({ item, at: fromDetail })) : []
        return () => {
          restoreInto(this.schedules, removed)
          if (detail && this.jobDetail === detail) restoreInto(detail.schedules, removedDetail)
        }
      },
      () => api.schedules.cancel(id)
    )
    if (ended.ok) this.toast('Schedule cancelled', 'info')
    await this.loadSchedules()
    if (this.jobDetail) await this.loadJobDetail(this.jobDetail.job.id)
  }

  private async syncBots(bots: Bot[]) {
    // A deleted bot may still have messages in an open group it left earlier.
    const ids = this.group && new Set(bots.map((bot) => bot.id))
    const deleted = ids && this.bots.some((old) => !ids.has(old.id))
    this.bots = bots
    // A second window can promote or remove the bot whose conversation is open here.
    const session = this.view?.session
    if (session && !session.jobId && session.kind === 'shared' && !bots.some((b) => b.id === session.botId && !b.isPrimary)) {
      await this.openPrimary()
    } else if (deleted || (session?.kind === 'primary' &&
      (session.botId !== this.primaryBot?.id || (session.effort && session.effort !== this.primaryBot.effort)))) {
      await this.reloadView()
    }
  }

  async loadBots() {
    const bots = await this.attempt(() => api.bots.list())
    if (bots) await this.syncBots(bots)
  }

  async updateBot(id: string, patch: BotPatch) {
    const bots = await this.optimistic(
      `bot:${id}`,
      () => {
        const at = this.bots.findIndex((b) => b.id === id)
        const before = this.bots[at]
        if (!before) return
        const was = $state.snapshot(before) as Bot
        this.bots[at] = { ...was, ...patch }
        return () => {
          const now = this.bots.findIndex((b) => b.id === id)
          if (now >= 0) this.bots[now] = was
        }
      },
      () => api.bots.update(id, patch),
      (list) => (this.bots = list),
      () => void this.loadBots()
    )
    if (bots.ok && this.isPrimary && this.primaryBot?.id === id && patch.effort !== undefined && this.chat.effort && patch.effort !== this.chat.effort)
      await this.reloadView()
    return bots.ok
  }

  async createBot(patch: BotPatch = {}) {
    const bots = await this.attempt(() => api.bots.create(patch))
    if (!bots) return null
    this.bots = bots
    return bots.at(-1) ?? null
  }

  async removeBot(id: string) {
    const bots = await this.attempt(() => api.bots.remove(id))
    if (bots) await this.syncBots(bots)
    if (bots && this.view?.session.botId === id) await this.openPrimary()
    await this.refreshSessions()
  }

  async setPrimary(id: string) {
    const bots = await this.attempt(() => api.bots.setPrimary(id))
    if (bots) this.bots = bots
    await this.refreshSessions()
    if (this.isPrimary || this.view?.session.botId === id) await this.openPrimary()
  }

  // A single pass per changed session list, even with many bots and old jobs.
  private directChats = $derived.by(() => {
    const chats = new Map<string, ListedSession>()
    for (const s of this.sessions) if (s.botId && !s.jobId && s.kind === 'shared') chats.set(s.botId, s)
    return chats
  })

  directChat(botId: string) {
    return this.directChats.get(botId)
  }

  async openBot(bot: Bot) {
    if (this.narrow) this.sidebarOpen = false
    if (bot.isPrimary) return this.openPrimary()
    const chat = this.directChat(bot.id)
    await this.navigate(chat?.id ?? null, () => api.bots.chat(bot.id), bot.id)
    if (!chat) void this.refreshSessions()
  }

  private jobsTimer: ReturnType<typeof setTimeout> | undefined
  private schedulesTimer: ReturnType<typeof setTimeout> | undefined
  private jobsLoad = new Latest()
  async refreshJobs() {
    const load = this.jobsLoad.take()
    clearTimeout(this.jobsTimer)
    const jobs = await this.attempt(() => api.jobs.list())
    if (jobs && load.current()) this.jobs = keepRows(this.jobs, jobs)
  }

  async openGroup(id: string) {
    if (this.narrow) this.sidebarOpen = false
    await this.open(id)
  }

  async saveGroup(settings: GroupSettings, id?: string) {
    const view = await this.attempt(() => id ? api.groups.update(id, settings) : api.groups.create(settings))
    if (!view) return
    this.groupEditor = null
    if (this.narrow) this.sidebarOpen = false
    this.clearGroupTools()
    this.groupModes.delete(view.session.id)
    this.setView(view)
    void this.refreshSessions()
  }

  async archiveGroup(id: string, archived: boolean) {
    const view = await this.attempt(() => api.groups.archive(id, archived))
    if (!view) return
    this.groupEditor = null
    if (archived && this.recording?.sessionId === id) this.cancelRecording()
    if (!archived) {
      if (this.narrow) this.sidebarOpen = false
      this.setView(view)
    } else if (this.view?.session.id === id) await this.openPrimary()
    void this.refreshSessions()
  }

  chooseGroupMode(mode: GroupMode) {
    if (this.view && this.group) this.groupModes.set(this.view.session.id, mode)
  }

  async resumeGroup(messageId?: string) {
    const id = this.view?.session.id
    if (!id || !this.group || this.streaming || this.groupBusy.has(id)) return
    this.groupBusy.add(id)
    try {
      const view = await this.attempt(() => messageId ? api.groups.retry(id, messageId) : api.groups.continue(id))
      if (view) await this.afterTurn(view, id)
    } finally {
      this.groupBusy.delete(id)
    }
  }

  async openPrimary() {
    await this.navigate(this.primaryId, () => api.jobs.primary(), this.primaryBot?.id)
  }

  /** Highlight immediately. Only the latest navigation can replace the view. */
  private async navigate(id: string | null, load: () => Promise<SessionView>, botId?: string) {
    const before = this.changes
    const ticket = this.nav.take()
    this.opening = id
    this.openingBot = botId ?? null
    const view = await this.attempt(load)
    if (!ticket.current()) return
    this.opening = null
    this.openingBot = null
    if (view) {
      this.setView(view)
      // A replay or a concurrent send may have arrived while this chat was opening.
      if (before !== this.changes) this.requestRefresh()
    }
  }

  private reloads = new Latest()
  /** A refresh must not replace a newer refresh, turn or branch selection in the same thread. */
  async reloadView() {
    const current = this.view
    if (!current) return
    const path = current.path
    const ticket = this.reloads.take()
    const primary = current.session.kind === 'primary'
    const view = await this.attempt(() => primary ? api.jobs.primary() : api.sessions.get(current.session.id))
    if (!view || !ticket.current() || this.view !== current || current.path !== path) return
    if (!primary) for (const n of view.path) if (n.message.status === 'streaming') this.liveIds.add(n.message.id)
    this.setView(view)
  }

  /** Self-assigned jobs open in the primary’s worker thread. The shared thread only holds the task and report. */
  ownThreadOf(job: Job): ListedSession | null {
    const primary = this.primaryBot
    if (!primary || job.ownerBotId !== primary.id) return null
    return this.ownThreadByJob.get(job.id) ?? null
  }

  async openJob(job: Job) {
    const id = this.ownThreadOf(job)?.id ?? job.threadId
    if (id) await this.open(id)
  }

  private patchJob<K extends keyof Job>(id: string, field: K, value: Job[K]) {
    const job = this.jobs.find((j) => j.id === id)
    if (!job) return
    const was = job[field]
    job[field] = value
    return () => {
      const now = this.jobs.find((j) => j.id === id)
      if (now) now[field] = was
    }
  }

  async setJobStatus(id: string, status: JobStatus) {
    await this.optimistic(
      `job-status:${id}`,
      () => this.patchJob(id, 'status', status),
      () => api.jobs.setStatus(id, status),
      () => void this.refreshJobs(),
      () => void this.refreshJobs()
    )
  }

  get quietJobs() {
    return settleable({
      // A job with an unsent draft stays with the jobs that need the user.
      jobs: this.jobs.filter((j) => !j.threadId || !this.hasDraft(j.threadId)),
      threads: this.sessions,
      scheduled: new Set(this.schedules.flatMap((s) => (s.status === 'active' && s.jobId ? [s.jobId] : []))),
      waitingIn: new Set([...(this.computerWait ? [this.computerWait.sessionId] : []), ...this.asks.map((a) => a.sessionId)]),
      now: this.minute
    })
  }

  async settleJobs(ids: string[]) {
    for (const id of ids) this.patchJob(id, 'status', 'done')
    await this.attempt(() => api.jobs.settle(ids))
    void this.refreshJobs()
  }

  async stopApproving(id: string) {
    await this.optimistic(
      `job-approver:${id}`,
      () => this.patchJob(id, 'approvesForUser', null),
      () => api.jobs.stopApproving(id),
      () => void this.refreshJobs(),
      () => void this.refreshJobs()
    )
  }

  async approveOnJob(id: string) {
    await this.optimistic(
      `job-approver:${id}`,
      () => this.patchJob(id, 'approvesForUser', SWITCH_WORDS),
      () => api.jobs.approve(id, SWITCH_WORDS),
      () => void this.refreshJobs(),
      () => void this.refreshJobs()
    )
  }

  approveEverywhere() {
    return this.setApprovingEverywhere(SWITCH_WORDS)
  }

  stopApprovingEverywhere() {
    return this.setApprovingEverywhere(null)
  }

  private async setApprovingEverywhere(words: string | null) {
    const primary = this.primaryBot
    if (!primary) return
    await this.optimistic(
      `bot-approver`,
      () => {
        const at = this.bots.findIndex((b) => b.id === primary.id)
        const was = this.bots[at]?.approvesForUser ?? null
        if (at >= 0) this.bots[at]!.approvesForUser = words
        return () => {
          const now = this.bots.findIndex((b) => b.id === primary.id)
          if (now >= 0) this.bots[now]!.approvesForUser = was
        }
      },
      () => (words === null ? api.bots.stopApproving() : api.bots.approve(words)),
      (list) => (this.bots = list),
      () => void this.loadBots()
    )
  }

  private retitle(sessionId: string | null, jobId: string | null, title: string) {
    const session = sessionId ? this.sessions.find((s) => s.id === sessionId) : undefined
    const job = jobId ? this.jobs.find((j) => j.id === jobId) : sessionId ? this.jobByThread.get(sessionId) : undefined
    const threadId = sessionId ?? job?.threadId ?? null
    const open = threadId && this.view?.session.id === threadId ? this.view : null
    const was = { session: session?.title, job: job?.title, open: open?.session.title }
    if (session) session.title = title
    if (job) job.title = title
    if (open) open.session.title = title
    return () => {
      // Only what still shows this title goes back: a title the model set meanwhile stays.
      if (session && session.title === title && was.session !== undefined) session.title = was.session
      if (job && job.title === title && was.job !== undefined) job.title = was.job
      if (open && open.session.title === title && was.open !== undefined) open.session.title = was.open
    }
  }

  /** Remove optimistically but keep drafts until deletion succeeds. */
  private hideJob(job: Job | undefined, threadId: string | null) {
    const sessionGone = (s: ListedSession) => s.id === threadId || (!!job && s.jobId === job.id)
    const sessions = this.sessions.flatMap((item, at) => (sessionGone(item) ? [{ item, at }] : []))
    const jobs = job ? this.jobs.flatMap((item, at) => (item.id === job.id ? [{ item, at }] : [])) : []
    if (sessions.length) this.sessions = this.sessions.filter((s) => !sessionGone(s))
    if (jobs.length) this.jobs = this.jobs.filter((j) => j.id !== job!.id)
    return () => {
      restoreInto(this.sessions, sessions)
      restoreInto(this.jobs, jobs)
    }
  }

  async removeJob(id: string) {
    const job = this.jobs.find((j) => j.id === id)
    const threadId = job?.threadId ?? null
    const open = !!threadId && this.view?.session.id === threadId
    const done = await this.optimistic(
      `remove:${id}`,
      () => this.hideJob(job, threadId),
      () => api.jobs.remove(id)
    )
    if (!done.ok) return void (await this.refreshSessions())
    if (threadId) this.discardDraft(threadId)
    await this.refreshSessions()
    if (open && this.view?.session.id === threadId) await this.openPrimary()
    else if (this.isPrimary) await this.reloadView()
  }

  toast(text: string, kind: Toast['kind'] = 'error') {
    const id = ++this.toastSeq
    this.toasts.push({ id, kind, text })
    setTimeout(() => this.dismiss(id), kind === 'error' ? 8000 : 3500)
  }

  dismiss(id: number) {
    this.toasts = this.toasts.filter((t) => t.id !== id)
  }

  async attempt<A>(f: () => Promise<A>): Promise<A | undefined> {
    try {
      return await f()
    } catch (e) {
      this.toast(describe(e))
      return undefined
    }
  }

  /** Reads the threads (and the jobs) again; false when the threads couldn't be read. */
  async refreshSessions() {
    const load = this.sessionsLoad.take()
    clearTimeout(this.sessionsTimer)
    this.sessionsTimer = undefined
    const [list] = await Promise.all([this.attempt(() => api.sessions.list()), this.refreshJobs()])
    if (!list || !load.current()) return false
    const now = new Set(list.map((s) => s.id))
    const gone = new Set(this.sessions.flatMap((s) => (now.has(s.id) ? [] : [s.id])))
    this.sessions = keepRows(this.sessions, list)
    if (gone.size > 0) {
      this.prunePanels(gone)
      const open = this.view?.session
      if (open && open.kind !== 'primary' && gone.has(open.id) && !this.opening) void this.openPrimary()
    }
    return true
  }

  /** Replies start and end in bursts (a job's bots, a reply and its report): one reload for them all. */
  private sessionsLoad = new Latest()
  private sessionsTimer: ReturnType<typeof setTimeout> | undefined
  private refreshSessionsSoon() {
    this.sessionsTimer ??= setTimeout(() => void this.refreshSessions(), 150)
  }

  markRead(id: string) {
    const s = this.sessions.find((x) => x.id === id)
    if (s) s.state.readAt = Date.now()
    void api.sessions.markRead(id).catch(() => {})
  }

  async loadSettings() {
    const s = await this.attempt(() => api.settings.get())
    if (s) this.settings = s
  }

  async setPinned(on: boolean) {
    await this.optimistic(
      'always-on-top',
      () => {
        const settings = this.settings
        if (!settings) return
        const was = settings.settings.alwaysOnTop
        settings.settings.alwaysOnTop = on
        return () => {
          if (this.settings === settings) settings.settings.alwaysOnTop = was
        }
      },
      () => api.settings.update({ settings: { alwaysOnTop: on } }),
      (view) => (this.settings = view),
      () => void this.loadSettings()
    )
  }

  setView(view: SessionView) {
    if (view.session.kind === 'primary') this.primaryId = view.session.id
    if (this.recording?.sessionId === null && this.view === null) this.recording.sessionId = view.session.id
    this.switchPanel(this.view?.session.id ?? '', view.session.id)
    // Another device can also start a topic, archive this group or change its membership.
    const group = view.session.group
    if (group && (this.groupComputer || this.groupSkillId) && (group.archived ||
      !same(this.group?.memberIds, group.memberIds) ||
      this.groupTopic !== view.path.findLastIndex((n) => n.message.post?.kind === 'topic'))) this.clearGroupTools()
    // Reuse unchanged messages, including lines already received since the last snapshot.
    const previous = this.view?.session.id === view.session.id ? this.view.path : undefined
    const sent = new Map<string, SentNode>()
    const sources: number[] = []
    const path = view.path.map((node, index) => {
      const id = node.message.id
      sent.set(id, { node, index })
      const old = previous && this.sent.get(id)
      const shown = old && previous[old.index]
      // An optimistic edit may have replaced this position with a stand-in.
      const keep = shown?.message.id === id && same(old?.node, node) ? shown : node
      if (keep.message.post?.kind === 'report' || (keep.message.role === 'assistant' && /<artifact/i.test(keep.message.content))) sources.push(index)
      return keep
    })
    this.sent = sent
    if (view.session.kind === 'primary') {
      for (const id of this.reports.keys()) if (!sent.has(id)) this.reports.delete(id)
    }
    this.artifactSources = sources
    this.view = { ...view, path }
    for (const { message } of view.activity ?? []) {
      if (message.status === 'streaming') void this.backfill(message.id)
    }
    const jobId = view.session.kind === 'primary' ? null : view.session.jobId
    if (jobId !== this.jobDetail?.job.id) this.jobDetail = null
    if (jobId) void this.loadJobDetail(jobId)
    // Opening the primary’s own worker thread also marks its shared job thread read.
    if (view.session.kind !== 'primary') this.markRead(view.session.id)
    const job = view.session.kind === 'worker' && view.session.botId === this.primaryBot?.id ? this.jobs.find((j) => j.id === view.session.jobId) : undefined
    if (job?.threadId && job.threadId !== view.session.id) this.markRead(job.threadId)
    for (const node of view.path) {
      if (node.message.status === 'streaming') void this.backfill(node.message.id)
    }
  }

  async open(sessionId: string) {
    await this.navigate(sessionId, () => api.sessions.get(sessionId))
  }

  /** Start fresh after the divider. Empty or already divided conversations stay unchanged. */
  async newSession() {
    if (this.changingBot) return
    if (this.narrow) this.sidebarOpen = false
    if (this.view && this.group) {
      if (this.streaming || this.group.archived) return
      const id = this.view.session.id
      this.clearGroupTools()
      return this.navigate(id, () => api.groups.newTopic(id))
    }
    const bot = this.currentBot
    if (bot && !bot.isPrimary) return this.navigate(this.view?.session.id ?? null, () => api.bots.chat(bot.id, true))
    await this.navigate(this.primaryId, () => api.jobs.newTopic())
  }

  async rename(id: string, title: string) {
    await this.optimistic(
      `title:${id}`,
      () => this.retitle(id, null, title),
      () => api.sessions.rename(id, title),
      () => void this.refreshSessions(),
      () => void this.refreshSessions()
    )
  }

  exporting = $state<string | null>(null)

  async exportLog(id: string) {
    if (this.exporting) return
    this.exporting = id
    try {
      const saved = await this.attempt(() => api.sessions.exportLog(id))
      if (!saved) return
      const left = saved.skipped ? ` ${saved.skipped} ${saved.skipped === 1 ? 'file was' : 'files were'} too big or gone, and left out.` : ''
      this.toast(`Saved the log to ${saved.path}.${left}`, 'info')
    } finally {
      this.exporting = null
    }
  }

  async pin(id: string, pinned: boolean) {
    await this.optimistic(
      `pin:${id}`,
      () => {
        const session = this.sessions.find((s) => s.id === id)
        if (!session) return
        const was = session.pinnedAt
        session.pinnedAt = pinned ? (was ?? Date.now()) : null
        return () => {
          const now = this.sessions.find((s) => s.id === id)
          if (now) now.pinnedAt = was
        }
      },
      () => api.sessions.update(id, { pinned }),
      () => void this.refreshSessions(),
      () => void this.refreshSessions()
    )
  }

  async remove(id: string) {
    const job = this.jobByThread.get(id)
    if (job) return this.removeJob(job.id)
    const done = await this.optimistic(
      `remove:${id}`,
      () => this.hideJob(undefined, id),
      () => api.sessions.remove(id)
    )
    if (!done.ok) return void (await this.refreshSessions())
    if (this.recording?.sessionId === id) this.cancelRecording()
    this.discardDraft(id)
    await this.refreshSessions()
    if (this.view?.session.id === id) await this.openPrimary()
  }

  async updateSession(patch: SessionPatch) {
    if (!this.view) {
      await this.openPrimary()
      if (!this.isPrimary) return
    }
    const view = this.view
    if (!view) return
    // Primary effort is saved with the session so Auto and a deliberate choice are distinct.
    const { model, ...rest } = patch
    if (this.isPrimary && model !== undefined && this.primaryBot) {
      await this.updateBot(this.primaryBot.id, { model })
      if (Object.keys(rest).length === 0) return
      patch = rest
    }
    const id = view.session.id
    const changed = { ...patch }
    delete changed.pinned
    const ok = await this.optimistic(
      `session:${id}`,
      () => {
        const session = this.view?.session
        if (!session || session.id !== id) return
        const was = { model: session.model, effort: session.effort, systemPrompt: session.systemPrompt }
        Object.assign(session, changed)
        return () => {
          const now = this.view?.session
          if (now?.id === id) Object.assign(now, was)
        }
      },
      () => api.sessions.update(id, patch)
    )
    if (ok.ok && view.session.kind === 'primary' && patch.effort) await this.loadBots()
    if (ok.ok && this.view?.session.id === id) await this.reloadView()
  }

  async updateWorker(id: string, patch: Pick<SessionPatch, 'model' | 'effort'>) {
    const detail = this.jobDetail
    if (!detail?.bots.some((b) => b.threadId === id && b.worker)) return
    if (this.view?.session.id === id) return this.updateSession(patch)
    await this.attempt(() => api.sessions.update(id, patch))
    await this.loadJobDetail(detail.job.id)
  }

  /** The thread a message is in: in the primary's conversation, each turn is in its job's. */
  private sessionOf(messageId: string) {
    return this.find(messageId)?.sessionId ?? this.view?.session.id ?? ''
  }

  /** Ignore turns from a chat the user has since left. */
  private async afterTurn(view: SessionView | undefined, from: string) {
    if (!view) return
    for (const n of view.path) if (n.message.status === 'streaming') this.liveIds.add(n.message.id)
    const here = this.view?.session.id ?? ''
    // An action on a turn of the primary's conversation answers with its thread; the conversation stays open.
    if (here === from && view.session.id !== from) await this.reloadView()
    else if (here === from || here === view.session.id) this.setView(view)
    // The real message is visible. Retire its stand-in without waiting for the sidebar.
    void this.refreshSessions()
  }

  private enqueue(sessionId: string, text: string, attachments: Attachment[]) {
    const out: Outgoing = { id: ++this.outSeq, sessionId, text, attachments }
    this.outbox.push(out)
    return () => (this.outbox = this.outbox.filter((o) => o.id !== out.id))
  }

  async send(text: string, attachments: Attachment[], requestedMode?: ComputerMode, route?: Omit<GroupSend, 'sessionId' | 'text' | 'attachmentIds'>) {
    // A failed initial load is not a request to create a disposable job. Recover
    // the conversation first. In particular, a lost answer must never delete a send.
    if (!this.view) {
      await this.openPrimary()
      if (!this.isPrimary) return false
    }
    const view = this.view
    if (!view) return false
    const before = this.changes
    const from = view.session.id
    const done = this.enqueue(from, text, attachments)
    try {
      const attachmentIds = attachments.map((a) => a.id)
      if (this.group) {
        const result = await this.attempt(() => api.groups.send({ sessionId: from, text, attachmentIds, ...route }))
        if (result) await this.afterTurn(result, from)
        return !!result
      }
      if (this.isPrimary) {
        const result = await this.attempt(() => api.jobs.send({ text, attachmentIds, requestedMode }))
        if (!result) return false
        const reply = result.path.at(-1)?.message
        if (reply?.status === 'streaming') this.liveIds.add(reply.id)
        if (this.isPrimary) this.setView(result)
        void this.refreshSessions()
        return true
      }
      const parentId = view.path.at(-1)?.message.id ?? view.session.rootId
      const sessionId = view.session.id
      const result = await this.attempt(() => api.chat.send({ sessionId, parentId, text, attachmentIds, requestedMode }))
      await this.afterTurn(result, from)
      return result !== undefined
    } finally {
      done()
      // A cached reply to a retried send can predate a change delivered during replay.
      if (before !== this.changes && this.view?.session.id === from) this.requestRefresh()
    }
  }

  /** Rollback restores the original branch only while this optimistic replacement is visible. */
  private branchAt(index: number, tail: Message[]) {
    const view = this.view
    if (!view || index < 0) return
    const was = view.path
    const next: PathNode[] = [...was.slice(0, index), ...tail.map((message) => ({ message, siblingIds: [], siblingIndex: 0 }))]
    view.path = next
    // The path as the view holds it (state wraps what it is given), to tell whether it is still on show.
    const shown = view.path
    return () => {
      if (this.view === view && view.path === shown) view.path = was
    }
  }

  private replyStandIn(sessionId: string, authorBotId: string | null) {
    return standIn({ id: `stand-in-${++this.standInSeq}`, role: 'assistant', sessionId, status: 'streaming', authorBotId })
  }

  private get answeringBot() {
    return this.currentBot?.id ?? null
  }

  private async turn(apply: (view: SessionView) => (() => void) | void, call: () => Promise<SessionView>) {
    const view = this.view
    if (!view) return
    const from = view.session.id
    const result = await this.optimistic(`turn:${from}`, () => apply(view), call)
    await this.afterTurn(result.ok ? result.value : undefined, from)
  }

  async edit(messageId: string, text: string, attachmentIds: string[]) {
    const sessionId = this.sessionOf(messageId)
    await this.turn(
      (view) => {
        const index = view.path.findIndex((n) => n.message.id === messageId)
        const old = view.path[index]?.message
        if (!old) return
        const kept = old.attachments.filter((a) => attachmentIds.includes(a.id))
        const edited = standIn({ ...$state.snapshot(old), id: `stand-in-${++this.standInSeq}`, content: text, attachments: kept })
        return this.branchAt(index, [edited, this.replyStandIn(sessionId, this.answeringBot)])
      },
      () => api.chat.edit({ sessionId, messageId, text, attachmentIds })
    )
  }

  async regenerate(assistantId: string) {
    const sessionId = this.sessionOf(assistantId)
    await this.turn(
      (view) => {
        const index = view.path.findIndex((n) => n.message.id === assistantId)
        const old = view.path[index]?.message
        if (!old) return
        return this.branchAt(index, [this.replyStandIn(sessionId, old.authorBotId)])
      },
      () => api.chat.regenerate({ sessionId, assistantId })
    )
  }

  async continueReply(assistantId: string) {
    await this.turn(
      () => {
        const message = this.find(assistantId)
        if (!message || message.status === 'streaming') return
        const was = message.status
        message.status = 'streaming'
        return () => {
          if (message.status === 'streaming') message.status = was
        }
      },
      () => api.chat.continue({ sessionId: this.sessionOf(assistantId), assistantId })
    )
  }

  /** Keep accepting final lines until the main process confirms the stop. */
  async stopReply(id: string) {
    await this.optimistic(
      `stop:${id}`,
      () => {
        this.stopping.add(id)
        return () => this.stopping.delete(id)
      },
      () => api.chat.stop(id)
    )
  }

  async stop() {
    if (this.group && this.view) {
      const id = this.view.session.id
      if (this.stopping.has(id)) return
      this.stopping.add(id)
      try {
        await this.attempt(() => api.groups.stop(id))
      } finally {
        this.stopping.delete(id)
      }
      return
    }
    const id = this.view?.path.findLast((n) => n.message.status === 'streaming')?.message.id
    if (id) await this.stopReply(id)
  }

  // A getter: a derived over the set can go stale when read outside a component.
  get stoppingHere() {
    if (this.group && this.view) return this.stopping.has(this.view.session.id)
    for (const id of this.stopping) if (this.find(id)?.status === 'streaming') return true
    return false
  }

  async takeOverBrowser() {
    const id = this.control.by?.messageId
    if (id) await this.stopReply(id)
    else await this.stop()
  }

  /** Hide the card optimistically. Computer use waits for the main process to receive the answer. */
  private answerWait(id: string, call: () => Promise<unknown>) {
    return this.optimistic(
      `wait:${id}`,
      () => {
        const wait = this.computerWait
        if (!wait || wait.id !== id) return
        this.computerWait = null
        return () => {
          if (this.computerWait === null) this.computerWait = wait
        }
      },
      call
    )
  }

  async approve(id: string, approved: boolean) {
    if (!(await this.answerWait(id, () => api.computer.approve(id, approved))).ok) void this.loadComputer()
  }

  async answerLesson(input: LessonAnswer) {
    const result = input.kind === 'stop'
      ? await this.optimistic(`wait:${input.id}`, () => {}, () => api.computer.answer(input))
      : await this.answerWait(input.id, () => api.computer.answer(input))
    if (!result.ok) void this.loadComputer()
    return result.ok
  }

  async setComputerMode(messageId: string, mode: ComputerMode) {
    const view = this.view
    if (!view) return
    await this.optimistic(
      `computer-mode:${messageId}`,
      () => {
        const was = this.computerModes.get(messageId)
        this.computerModes.set(messageId, mode)
        return () => {
          if (this.computerModes.get(messageId) !== mode) return
          if (was === undefined) this.computerModes.delete(messageId)
          else this.computerModes.set(messageId, was)
        }
      },
      () => api.computer.setMode(this.computerOwners.get(messageId) ?? this.sessionOf(messageId), messageId, mode)
    )
  }

  async switchBranch(messageId: string) {
    const view = this.view
    if (!view) return
    await this.navigate(view.session.id, () => api.chat.switchBranch({ sessionId: this.sessionOf(messageId), messageId }))
  }

  async fork(messageId: string) {
    const view = this.view
    if (!view) return
    const next = await this.attempt(() => api.sessions.fork(this.sessionOf(messageId), messageId))
    if (!next) return
    await this.refreshSessions()
    this.toast('Forked into a new job', 'info')
    // Opens the fork, unless the user went elsewhere meanwhile.
    if (this.view === view) this.setView(next)
  }

  /** Look up a persisted message only if it is still visible on the current branch. */
  find(messageId: string): Message | undefined {
    const path = this.view?.path
    const row = this.sent.get(messageId)
    const message = row && path?.[row.index]?.message
    return message?.id === messageId ? message : this.activityById.get(messageId)
  }

  /** A draft can survive starting a fresh topic. Its reply target cannot. */
  groupQuote(messageId: string) {
    return (this.sent.get(messageId)?.index ?? -1) > this.groupTopic ? this.find(messageId) : undefined
  }

  /** Fetch missing persisted lines after a reload or a gap in live events. */
  backfill(messageId: string): Promise<void> {
    const inFlight = this.backfilling.get(messageId)
    if (inFlight) {
      // A burst of gaps during one slow request needs only one more read, shared by all callers.
      this.backfillAgain.add(messageId)
      return inFlight
    }
    const catchUp = async () => {
      try {
        do {
          await this.fetchMissing(messageId)
        } while (this.backfillAgain.delete(messageId))
      } finally {
        this.backfillAgain.delete(messageId)
        this.backfilling.delete(messageId)
      }
    }
    const run = catchUp()
    this.backfilling.set(messageId, run)
    return run
  }

  private async fetchMissing(messageId: string) {
    try {
      const message = this.find(messageId)
      if (!message) return
      // A number, not the message: the message is live state that events change meanwhile.
      const from = message.lineCount
      const { lines, status } = await api.chat.linesSince(messageId, from)
      const current = this.find(messageId)
      // A replacement snapshot has its own backfill. A late response must not reopen a finished reply.
      if (current !== message || current.lineCount > from + lines.length) return
      // Events may have advanced the message while the request was in flight.
      const fresh = lines.slice(current.lineCount - from)
      if (fresh.length) this.appendLines(current, fresh.join('\n'), fresh.length)
      if (current.status === 'streaming') current.status = status
    } catch {
      // The next event or a reload will retry.
    }
  }

  private appendLines(message: Message, text: string, count = 1) {
    message.content = message.lineCount === 0 ? text : `${message.content}\n${text}`
    message.lineCount += count
    if (/<artifact/i.test(text)) {
      const row = this.sent.get(message.id)
      if (row && !this.artifactSources.includes(row.index)) this.artifactSources = [...this.artifactSources, row.index].sort((a, b) => a - b)
    }
  }

  async loadMemory() {
    const m = await this.attempt(() => api.memory.get())
    if (m) this.memory = m
  }

  async editMemory(f: () => Promise<MemoryView>) {
    const m = await this.attempt(f)
    if (m) this.memory = m
    return m !== undefined
  }

  private changes = 0
  private refreshing = false
  private refreshAgain = false

  /** Coalesce invalidations while a read is in flight. A sustained stream of events
   * must neither cancel every completed read nor postpone the first one. */
  private async requestRefresh() {
    if (this.refreshing) {
      this.refreshAgain = true
      return
    }
    this.refreshing = true
    try {
      do {
        this.refreshAgain = false
        await this.reloadView()
      } while (this.refreshAgain)
    } finally {
      this.refreshing = false
    }
  }

  /** Append a committed turn in this event, without waiting for another round trip.
   * A different branch, gap or optimistic replacement needs a fresh snapshot. */
  private appendTurn(e: Extract<StreamEvent, { type: 'thread' }>) {
    const view = this.view
    const turn = e.turn
    if (!view || !turn || view.session.id !== e.sessionId) return false
    const { nodes, first, after, length } = turn
    const last = view.path.at(-1)?.message
    if (!nodes.length || (last?.id ?? null) !== after || nodes.some(n => this.find(n.message.id))) return false
    const trim = view.path.length + nodes.length - length
    if (trim < 0 || (trim && !this.isPrimary) || (view.path[trim] ?? nodes[0])?.message.id !== first) return false
    this.reloads.take()
    // The invalidated read may also have contained an earlier change to the chat.
    if (this.refreshing) this.refreshAgain = true
    if (last && nodes[0]!.message.parentId === last.id) last.activeChildId = nodes[0]!.message.id
    view.session.title = turn.title
    view.session.updatedAt = turn.updatedAt
    if (view.session.group && e.groupRun) view.session.group.run = e.groupRun
    for (const node of nodes) {
      const m = node.message
      if (m.status === 'streaming') this.liveIds.add(m.id)
      this.sent.set(m.id, { node, index: view.path.length })
      view.path.push(node)
    }
    if (trim) {
      // Rebuild the indexes after the primary's rolling window discards old turns.
      this.setView({ ...view, path: view.path.slice(trim) })
    } else {
      if (!this.isPrimary) this.markRead(e.sessionId)
      for (const { message } of nodes) if (message.status === 'streaming') void this.backfill(message.id)
    }
    return true
  }

  private detailLoad = new Latest()
  async loadJobDetail(jobId: string | null) {
    if (!jobId) return void (this.jobDetail = null)
    if (this.view?.session.jobId !== jobId) return
    const load = this.detailLoad.take()
    const detail = await this.attempt(() => api.jobs.detail(jobId))
    const open = this.view?.session
    if (load.current() && detail && open && open.kind !== 'primary' && open.jobId === jobId) this.jobDetail = detail
  }

  private onEvent(e: StreamEvent) {
    if (e.type === 'promptSuggestion') {
      this.suggestions.set(e.sessionId, { messageId: e.messageId, text: e.text })
      return
    }
    if (e.type === 'clearPromptSuggestions') {
      this.suggestions.clear()
      return
    }
    if (e.type === 'presence') {
      this.activity = e.presence
      this.refreshSessionsSoon()
      return
    }
    if (e.type === 'removed') {
      this.changes++
      const removed = new Set(e.sessionIds)
      for (const id of removed) this.suggestions.delete(id)
      if (removed.has(this.opening ?? this.view?.session.id ?? '')) void this.openPrimary()
      else if (this.isPrimary || this.view?.activity?.some((n) => removed.has(n.message.sessionId))) void this.requestRefresh()
      this.refreshSessionsSoon()
      return
    }
    if (e.type === 'thread') {
      this.changes++
      const chat = this.view?.session
      if (chat?.botId && !chat.jobId && e.sessionId !== chat.id) {
        // New worker threads can arrive before the sidebar knows about them.
        const source = this.sessions.find((s) => s.id === e.sessionId)
        const relevant = e.groupReply ? e.groupReply.authorBotId === chat.botId
          : e.groupRun ? !source || source.group?.memberIds.includes(chat.botId)
          : !source || source.botId === chat.botId || source.group?.memberIds.includes(chat.botId) || this.isPrimary
        if (relevant) void this.requestRefresh()
      }
      if (e.groupRun && e.groupTailId) {
        this.refreshSessionsSoon()
        const view = this.view
        if (view?.session.id !== e.sessionId) return
        if (e.groupRun.status === 'running') {
          // Our send, retry or continue already returns the starting snapshot.
          if (this.pending.length || this.groupBusy.has(e.sessionId) || this.find(e.groupTailId)) return
        } else if (view.session.group && view.path.at(-1)?.message.id === e.groupTailId &&
          !view.path.some((n) => n.message.status === 'streaming')) {
          // We received all replies and their final events. Only the summary changed.
          this.reloads.take()
          view.session.group.run = e.groupRun
          return
        }
      }
      // A new speaker appends to the same discussion. Stream into that row immediately
      // instead of downloading the whole transcript after every handoff.
      if (e.groupReply && e.groupRun) {
        const view = this.view
        if (view?.session.id !== e.sessionId) return
        const message = e.groupReply
        if (this.find(message.id)) return
        const last = view.path.at(-1)?.message
        if (view.session.group && last && last.id === message.parentId) {
          this.reloads.take() // A snapshot requested before this handoff may lack the new row.
          last.activeChildId = message.id
          const node = { message, siblingIds: [message.id], siblingIndex: 0 }
          this.sent.set(message.id, { node, index: view.path.length })
          this.liveIds.add(message.id)
          view.path.push(node)
          view.session.group.run = e.groupRun
          return
        }
        // A gap, or a device that missed the start of the round, needs a snapshot.
      }
      this.refreshSessionsSoon()
      if (this.jobDetail && (this.view?.session.id === e.sessionId || this.jobDetail.bots.some((b) => b.threadId === e.sessionId)))
        void this.loadJobDetail(this.jobDetail.job.id)
      if (this.appendTurn(e)) return
      if (this.view?.session.id === e.sessionId) void this.requestRefresh()
      return
    }
    if (e.type === 'sessions') {
      this.refreshSessionsSoon()
      return
    }
    if (e.type === 'remote') {
      this.remoteChanged++
      return
    }
    if (e.type === 'resync') {
      this.suggestions.clear()
      this.changes++
      void this.resync()
      return
    }
    if (e.type === 'bots') {
      void this.loadBots()
      return
    }
    if (e.type === 'schedules') {
      clearTimeout(this.schedulesTimer)
      this.schedulesTimer = setTimeout(() => {
        void this.loadSchedules()
        if (this.jobDetail) void this.loadJobDetail(this.jobDetail.job.id)
      }, 120)
      return
    }
    if (e.type === 'group-memory') {
      if (this.view?.session.id === e.sessionId) this.groupMemoryChanged++
      return
    }
    if (e.type === 'skills') {
      void this.loadSkills()
      return
    }
    if (e.type === 'asks') {
      this.asks = e.asks
      return
    }
    if (e.type === 'secrets') {
      void this.loadSecrets()
      return
    }
    // A theme or text size Tomo changed: main.ts applies it (the store stays free of the window's media queries, for tests).
    if (e.type === 'appearance') return
    if (e.type === 'settings') {
      void this.loadSettings()
      void this.loadMcp()
      return
    }
    if (e.type === 'jobs') {
      // Summaries and usage land in bursts after each reply: one reload for them all.
      clearTimeout(this.jobsTimer)
      this.jobsTimer = setTimeout(() => {
        void this.refreshJobs()
        if (this.view?.session.jobId) void this.loadJobDetail(this.view.session.jobId)
      }, 120)
      return
    }
    if (e.type === 'memory') {
      if (this.memory) void this.loadMemory()
      const quote = (fact: string) => `“${fact.replace(/\.$/, '')}”`
      if (e.added.length > 0)
        this.toast(`Remembered ${e.added.length === 1 ? quote(e.added[0]!) : `${e.added.length} things about you`}`, 'info')
      else if (e.removed.length > 0)
        this.toast(`Forgot ${e.removed.length === 1 ? quote(e.removed[0]!) : `${e.removed.length} things about you`}`, 'info')
      return
    }
    if (e.type === 'computerShortcut' || e.type === 'computer' || e.type === 'computerDoing' || e.type === 'computerMode')
      return this.updateComputer(e)
    if (e.type === 'point') {
      if (api.remote.here) return
      this.pointing = e.active
      for (const a of e.attachments) this.addDraftAttachment(a)
      const [first, second] = e.attachments
      if (first && second) {
        this.pointPairs.set(first.id, second.id)
        this.pointPairs.set(second.id, first.id)
      }
      if (e.error) this.toast(e.error)
      if (e.attachments.length) this.pointAdded++
      return
    }
    if (e.type === 'title') {
      const session = this.sessions.find((s) => s.id === e.sessionId)
      if (session) session.title = e.title
      const job = this.jobByThread.get(e.sessionId)
      if (job) job.title = e.title
      if (this.view?.session.id === e.sessionId) this.view.session.title = e.title
      return
    }
    if (e.type === 'retrying') {
      if (e.attempt > 0) this.retrying.set(e.messageId, e.attempt)
      else this.retrying.delete(e.messageId)
      return
    }
    if ((e.type === 'line' || e.type === 'done') && this.retrying.size > 0) this.retrying.delete(e.messageId)
    const message = this.find(e.messageId)
    if (!message && e.type === 'line' && this.computerOwners.has(e.messageId) && parseStep(e.text)?.tool === 'computer_takeover')
      this.toast('You have control. Send a new message to continue.', 'info')
    if (e.type === 'done') {
      // Continue can finish again with the same message id and different content.
      if (message && this.suggestions.get(message.sessionId)?.messageId === e.messageId) this.suggestions.delete(message.sessionId)
      // Independent speakers can still be working or waiting for approval.
      const group = this.view?.session.group
      if (message && e.groupRun && group?.run?.status === 'running' && group.run.sourceId === e.groupRun.sourceId &&
        group.run.replies < e.groupRun.replies) group.run = e.groupRun
      // A reply ending in the open primary view also marks its underlying thread read.
      if (message && !this.activityById.has(message.id)) this.markRead(message.sessionId)
      this.stopping.delete(e.messageId)
      this.updateComputer(e)
      if (!message) this.liveIds.delete(e.messageId)
      this.refreshSessionsSoon()
    }
    if (!message) return
    if (e.type === 'line') {
      if (e.index < message.lineCount) return // already have it
      if (e.index > message.lineCount) return void this.backfill(e.messageId) // missed some
      this.appendLines(message, e.text)
      return
    }
    if (e.type === 'attachment') {
      if (!message.attachments.some((a) => a.id === e.attachment.id)) message.attachments.push(e.attachment)
      return
    }
    const end = () => {
      this.liveIds.delete(e.messageId)
      const m = this.find(e.messageId)
      if (!m) return
      m.status = e.status
      m.error = e.error
      if (e.usage) m.usage = e.usage
      if (e.model) m.model = e.model
      if (e.status === 'error' && e.error) this.toast(e.error)
    }
    // Fetch any final lines flushed after the last live event before ending the reply.
    if (message.lineCount === e.lines) end()
    else void this.backfill(e.messageId).then(end)
  }
}

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** Reuse unchanged rows and lists to avoid redrawing the sidebar on every reply. */
const keepRows = <T extends { id: string }>(shown: T[], next: T[]): T[] => {
  const byId = new Map(shown.map((row) => [row.id, row]))
  const out = next.map((row) => {
    const was = byId.get(row.id)
    return was && same(was, row) ? was : row
  })
  return out.length === shown.length && out.every((row, i) => row === shown[i]) ? shown : out
}

export const app = new AppState()
