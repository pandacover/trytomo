import type { ChatModel, Effort } from './models'
import type { ArtifactBlock } from './artifacts'
import type { Connection } from './sync'
import type { ComputerDoing, ComputerMode, ComputerWait, ComputerSnapshot, LessonAnswer } from './computer'
import type { UsageEvent, UsageView } from './usage'
import type { ModuleId, Rules } from './rules'
import type { McpCheck, McpImportResult, McpServerInput, McpServerView } from './mcp'
import type { Schedule } from './schedules'
import type { GroupMemory, GroupMemoryChange } from './groupMemory'
import type { Skill, SkillDraft } from './skills'
import type { Ask, AskAnswer, SecretInfo } from './asks'

export type Role = 'root' | 'system' | 'user' | 'assistant'

/** An interrupted reply lost its stream on shutdown. Paused replies need Continue. Usage limits use stopped with an automatic UsagePause resume. */
export type MessageStatus = 'complete' | 'streaming' | 'interrupted' | 'stopped' | 'paused' | 'error'

export type AttachmentKind = 'image' | 'pdf' | 'text' | 'audio' | 'video'

/** A video upload's length (seconds) and picture size, read when it is added. */
export interface VideoInfo {
  duration: number
  width: number
  height: number
}

export interface AudioAnalysis {
  duration: number
  sampleRate: number
  channels: number
  /** From the app's own analysis (onset autocorrelation + beat tracking). */
  bpm: number | null
  confidence: number
  beats: number[]
  tempoMap: Array<{ start: number; bpm: number }>
  peaks: number[]
  /** Second opinion from web-audio-beat-detector; `offset` is the beat phase in seconds. */
  library: { bpm: number; offset: number } | null
  agreement: 'agree' | 'octave' | 'differ' | 'n/a'
}

export interface Attachment {
  id: string
  messageId: string | null
  name: string
  mime: string
  size: number
  kind: AttachmentKind
  createdAt: number
  /** Audio only: filled in once the file has been analysed. */
  analysis: AudioAnalysis | null
  /** Video only: null when it couldn't be read (a format Chromium can't decode). */
  video: VideoInfo | null
}

/** Usage sums all calls in a reply. Legacy OpenRouter amounts are in dollars and omit cacheWriteTokens. */
export interface Usage {
  /** Every input token, cached or not. */
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** Input read from the prompt cache. */
  cachedTokens: number
  /** Input written to the prompt cache. */
  cacheWriteTokens?: number
  /** Thinking, counted in completionTokens. */
  reasoningTokens: number
  /** US dollars, as the agent runtime estimates them; null when not reported (a stopped reply). */
  cost: number | null
  /** Model calls behind the reply (more than one when it used tools). */
  requests: number
  /** Last call’s input plus output, including cached input. Older replies may omit it. */
  contextTokens?: number
  /** When the reply ended, in ms since the epoch: the prompt cache was last written then. */
  endedAt?: number
}

export interface Message {
  id: string
  sessionId: string
  parentId: string | null
  /** Which child is shown when walking the active branch down from this node. */
  activeChildId: string | null
  role: Role
  content: string
  status: MessageStatus
  /** Number of complete lines persisted for a streaming message (the durable offset). */
  lineCount: number
  model: string | null
  error: string | null
  createdAt: number
  attachments: Attachment[]
  usage: Usage | null
  /** For user turns, null means the user wrote it. Bots can also send turns to workers. */
  authorBotId: string | null
  /** Keep a group's history legible after a member is deleted from Settings. */
  formerAuthor?: string
  /** An explicit choice on this request, preserved for retries and delegation. */
  requestedMode?: ComputerMode
  /** Bot posts and topic boundaries share the same storage. */
  post: Post | null
}

/** A null recipient addresses the whole job. Held requests await approval, declined ones were refused,
 * stopped ones hit the handoff loop guard, and steered turns were consumed by a running reply.
 * Topic and rollover are session boundaries. The latter is hidden and carries a summary forward. */
export interface Post {
  kind: 'task' | 'message' | 'report' | 'topic' | 'rollover'
  /** Facts recorded by the app, independent of what the reporting bot wrote. */
  outcome?: MessageStatus
  switchedMode?: ComputerMode
  to: string | null
  state: 'held' | 'declined' | 'stopped' | 'steered' | null
}

/** What a bot is doing, shown on its avatar. */
export type Presence = 'idle' | 'thinking' | 'working' | 'waiting' | 'stuck' | 'done'

export interface WorkerSettings {
  /** Overrides for subsequent turns, independent of the most recent request. */
  model: string | null
  effort: Effort | null
  lastRun: WorkerRun | null
}

export interface WorkerRun {
  model: string
  /** Null means the request omitted the reasoning parameter. */
  effort: Effort | null
  requested: Effort
  /** When set, automatic computer use lowered this default before checking model support. */
  loweredFrom: Effort | null
}

export interface JobDetail {
  job: Job
  /** The owner first. Even the primary can have its own worker thread. */
  bots: Array<{ botId: string; threadId: string | null; worker?: WorkerSettings }>
  notes: MemoryRecord[]
  /** Its active schedules (services/Scheduler.ts), soonest first. */
  schedules: Schedule[]
}

export interface Session {
  id: string
  title: string
  model: string | null
  effort: Effort | null
  /** Per-session override of the global system prompt; null means use the global one. */
  systemPrompt: string | null
  rootId: string
  forkedFromSessionId: string | null
  /** The last inferred mode carries over to follow-ups such as “next”. */
  computerMode: ComputerMode
  /** When the chat was pinned to the top of the sidebar; null when it isn't. */
  pinnedAt: number | null
  createdAt: number
  updatedAt: number
  botId: string | null
  /** The job a thread belongs to; null for a bot's own conversation. */
  jobId: string | null
  /** Group transcripts have multiple authors and no single bot owns their execution. */
  kind: SessionKind
  group?: GroupInfo
}

export type SessionKind = 'primary' | 'shared' | 'worker' | 'group'

export type GroupMode = 'direct' | 'roundtable' | 'collaborate'

export interface GroupSettings {
  roles?: Record<string, string>
  title: string
  memberIds: string[]
  leadId: string
  mode: GroupMode
  maxReplies: number
  timeoutSeconds: number
  /** Soft spending limit in USD when the provider reports a cost. */
  maxCost: number | null
}

export interface GroupRun {
  skillId?: string
  operatorId?: string
  status: 'running' | 'complete' | 'stopped' | 'interrupted' | 'error'
  reason: string
  mode: GroupMode
  replies: number
  cost: number | null
  sourceId?: string
  nextId?: string
  replyTo?: string
  recipientIds?: string[]
}

export interface GroupInfo extends Omit<GroupSettings, 'title'> {
  archived: boolean
  run: GroupRun | null
}

export interface GroupSend {
  skillId?: string
  computer?: { operatorId: string; mode?: ComputerMode }
  sessionId: string
  text: string
  attachmentIds: string[]
  mode?: GroupMode
  recipientIds?: string[]
  replyTo?: string
}

export interface ThreadState {
  /** When the user last opened it; null for one never opened. */
  readAt: number | null
  /** When a reply last ended in it or a bot reported back in it; null for neither (the user's own messages never count). */
  activityAt: number | null
  streaming: boolean
  /** How its latest reply (not a post) ended, or that it still runs; null with none. */
  lastReply: MessageStatus | null
  /** A reply in it waits for a usage limit to reset. */
  limitPaused: boolean
}

export interface ListedSession extends Session {
  state: ThreadState
}

/** A persistent agent. The primary bot (Tomo) hears all untargeted input; primary is a setting, not a kind of bot. */
export interface Bot {
  id: string
  name: string
  /** Avatar formats are mascot, null for the default doodle, tint:<name>, or image:<data URL>. */
  avatar: string | null
  instructions: string | null
  model: string | null
  effort: Effort | null
  /** Tool modules it may use (see @shared/rules). */
  modules: ModuleId[]
  /** Allow, ask or block for each kind of tool call; a rule it hasn't set has its default. */
  rules: Rules
  playbook: string | null
  isPrimary: boolean
  /** Primary only. Global approval instructions apply to new jobs too. A job can also grant its own scope. */
  approvesForUser: string | null
  createdAt: number
  updatedAt: number
}

export interface BotPatch {
  name?: string
  avatar?: string | null
  instructions?: string | null
  model?: string | null
  effort?: Effort | null
  modules?: ModuleId[]
  rules?: Rules
}

export type JobStatus = 'open' | 'done'

export interface JobUsage {
  cost: number
  tokens: number
  replies: number
}

export interface Job {
  id: string
  title: string
  status: JobStatus
  ownerBotId: string | null
  parentJobId: string | null
  /** One line on where the job stands, kept fresh after replies. */
  summary: string | null
  /** Tomo may approve only what these instructions cover. Other approvals go to the user. */
  approvesForUser: string | null
  usage: JobUsage | null
  createdAt: number
  updatedAt: number
  /** The job's thread (its first), which opens when the job does. */
  threadId: string | null
}

export type MemoryRecordType = 'preference' | 'person' | 'project' | 'procedure'
export type JobNoteKind = 'decision' | 'state' | 'left' | 'files' | 'progress'
/** Profile is shared across bots. Archive records are available through recall only. */
export type MemoryScope = 'profile' | 'bot' | 'job' | 'archive'
export type MemoryWriter = 'extractor' | 'reconciler' | 'user' | 'bot' | 'archiver'

/** Current record version. Edits and restores keep the same record id. */
export interface MemoryRecord {
  id: number
  /** A MemoryRecordType for the profile and playbooks; a JobNoteKind for job notes; 'job' or 'conversation' in the archive. */
  type: string
  /** A short name (a person, a project); '' when the body says it all. */
  title: string
  /** Other names it goes by, which `recall` matches too. */
  aliases: string[]
  scope: MemoryScope
  /** The bot or job it belongs to, or the archived job or chat; null for the profile. */
  scopeId: string | null
  body: string
  /** Records the body links to with [[title]]. */
  links: Array<{ id: number; title: string }>
  /** How many versions it has had, this one included. */
  versions: number
  writer: MemoryWriter
  createdAt: number
  updatedAt: number
}

/** One version of a record, with where it came from ("Why does Tomo think this?"). */
export interface MemoryVersion {
  id: number
  recordId: number
  body: string
  addedRev: number
  /** The revision that replaced or hid it; null for the current version. */
  removedRev: number | null
  writer: MemoryWriter
  sourceJobId: string | null
  sourceSessionId: string | null
  /** The source chat's title; null without one, or once the chat is deleted. */
  sourceTitle: string | null
  createdAt: number
}

export interface MemoryRevision {
  rev: number
  kind: 'learned' | 'edited' | 'restored' | 'cleared' | 'purged' | 'noted' | 'archived' | 'reconciled'
  writer: MemoryWriter
  sessionId: string | null
  note: string | null
  createdAt: number
  added: string[]
  removed: string[]
}

/** What happened to the last message memory looked at, so Settings can show it. Not saved. */
export interface MemoryRun {
  at: number
  message: string
  /** The memory model; null when the message was skipped before reaching it. */
  model: string | null
  outcome: 'skipped' | 'nothing' | 'saved' | 'unreadable' | 'error'
  added: string[]
  removed: string[]
  /** Facts the model gave that named things the message never mentioned. */
  dropped: string[]
  /** The error, or the start of a reply that wasn't JSON. */
  detail: string | null
}

/** One run of the daily reconciler (reconciler.ts), kept so Settings can say when it last ran and what it did. */
export interface ReconcilerRun {
  id: number
  startedAt: number
  finishedAt: number | null
  trigger: 'idle' | 'manual'
  outcome: 'running' | 'changed' | 'nothing' | 'unreadable' | 'error'
  /** The revision it wrote; null when it changed nothing. */
  rev: number | null
  model: string | null
  jobs: number
  /** What each change it made does, in a few words (never the text itself). */
  changes: string[]
  /** Changes the model proposed that were left out: not tied to a job it read, or not grounded in one. */
  dropped: number
  detail: string | null
}

/** One bot's playbook: its lessons and the user's corrections, written only by the reconciler. */
export interface Playbook {
  botId: string
  botName: string
  avatar: string | null
  records: MemoryRecord[]
}

export interface MemoryView {
  records: MemoryRecord[]
  revisions: MemoryRevision[]
  lastRun: MemoryRun | null
  /** The daily reconciler: its last run, whether one is under way, and the finished jobs it hasn't read. */
  reconciler: { lastRun: ReconcilerRun | null; running: boolean; pending: number }
  /** Every bot's playbook, the primary's first. */
  playbooks: Playbook[]
}

export interface SessionPatch {
  effort?: Effort | null
  model?: string | null
  systemPrompt?: string | null
  pinned?: boolean
}

/** A node on the visible path, with its position among siblings for the ‹ 1/3 › switcher. */
export interface PathNode {
  message: Message
  siblingIds: string[]
  siblingIndex: number
  /** In the primary's conversation: the job a bot's report or message there (and the answer to it) is about. */
  jobId?: string | null
  /** Present on read-only rows shown in a bot chat from another conversation. */
  source?: { title: string; kind: 'job' | 'group' }
}

export interface SessionView {
  session: Session
  path: PathNode[]
  /** Kept separate from the editable branch, its send target and model context. */
  activity?: PathNode[]
}

export type { Effort } from './models'

export interface Settings {
  defaultModel: string
  systemPrompt: string
  effort: Effort
  auth: 'login' | 'apiKey'
  /** Who transcribes voice input: OpenAI, on the sign-in above (or a saved API key), or ElevenLabs Scribe. */
  sttProvider: 'openai' | 'elevenlabs'
  sttModel: string
  sttLanguage: string
  artifactsEnabled: boolean
  promptSuggestionsEnabled: boolean
  /** Names new chats from their first message; '' keeps the start of the message as the title. */
  titleModel: string
  /** Picks facts about the user out of their messages; '' turns memory off (nothing learned or sent). */
  memoryModel: string
  alwaysOnTop: boolean
  /** Providers forward remote access to the local server on this port. */
  remotePort: number
  /** Tailscale Serve: https://<machine>.<tailnet>.ts.net:8443/, on the user's tailnet only. */
  remoteTailscale: boolean
  /** A Cloudflare quick tunnel: a public https://….trycloudflare.com address, new each time it starts. */
  remoteCloudflare: boolean
  /** The same Wi-Fi: Tomo also listens on this computer's private network address, over plain HTTP. */
  remoteLan: boolean
  /** Addresses the user runs themselves (a reverse proxy, another VPN) that lead to Tomo's port. */
  remoteUrls: string[]
}

export interface ChatGptAccount {
  email: string | null
  /** The ChatGPT plan (plus, pro, …), when the sign-in says. */
  plan: string | null
}

export interface SettingsView {
  /** Changes when the account or key is replaced, even when the visible details stay the same. */
  accountRevision?: number
  settings: Settings
  hasOpenAIKey: boolean
  chatgpt: ChatGptAccount | null
  hasElevenLabsKey: boolean
  configPath: string
}

export interface SettingsPatch {
  settings?: Partial<Settings>
  /** `undefined` leaves the key untouched, `''` clears it. */
  openaiKey?: string
  elevenLabsKey?: string
}

export type StreamEvent =
  | { type: 'promptSuggestion'; sessionId: string; messageId: string; text: string }
  | { type: 'clearPromptSuggestions' }
  | { type: 'line'; messageId: string; index: number; text: string }
  | {
      type: 'done'
      messageId: string
      groupRun?: GroupRun
      status: MessageStatus
      error: string | null
      usage: Usage | null
      model: string | null
      /** How many lines the reply has stored: a window that has them all needs not ask for more. */
      lines?: number
    }
  | { type: 'title'; sessionId: string; title: string }
  | { type: 'memory'; sessionId: string; added: string[]; removed: string[] }
  /** The reply's model call failed and is being retried (`attempt` from 1), or went through again (0). */
  | { type: 'retrying'; messageId: string; attempt: number }
  /** A file the assistant added to its reply mid-run (a screenshot it saved for the user). */
  | { type: 'attachment'; messageId: string; attachment: Attachment }
  | { type: 'computer'; waiting: ComputerWait }
  /** The computer tool a reply is running now, live (null once it ends); never saved. */
  | { type: 'computerDoing'; messageId: string; doing: ComputerDoing | null }
  | { type: 'computerMode'; messageId: string; sessionId: string; mode: ComputerMode }
  | { type: 'computerShortcut'; registered: boolean }
  | { type: 'jobs' }
  | { type: 'bots' }
  | { type: 'schedules' }
  | { type: 'skills' }
  | { type: 'group-memory'; sessionId: string }
  /** What bots ask the user and wait on (choice and secret cards) changed: the whole list. */
  | { type: 'asks'; asks: Ask[] }
  | { type: 'secrets' }
  | { type: 'appearance'; theme?: 'system' | 'light' | 'dark'; textSize?: 'compact' | 'default' | 'large' }
  | { type: 'settings' }
  /** A thread changed outside a reply the window started: a bot posted, or a bot's reply began. */
  | {
      type: 'thread'
      sessionId: string
      turn?: { first: string; after: string | null; length: number; nodes: PathNode[]; title: string; updatedAt: number }
      groupReply?: Message
      groupRun?: GroupRun
      groupTailId?: string
    }
  | { type: 'removed'; sessionIds: string[] }
  | { type: 'presence'; presence: Record<string, Presence> }
  /** Point: the user is marking part of the screen (active), or finished; a finished mark brings its image and note for the next message. */
  | { type: 'point'; active: boolean; attachments: Attachment[]; error?: string }
  | { type: 'sessions' }
  | { type: 'remote' }
  /** Local bridge event when a restart or replay gap requires a reload. */
  | { type: 'resync' }

export type ProviderId = 'tailscale' | 'cloudflare' | 'lan' | 'custom'

export interface ProviderLink {
  url: string
  /** How a person tells it apart in the QR picker: "Tailscale", "Wi-Fi 192.168.1.20", "tomo.example.com". */
  label: string
  /** The link a phone's camera opens: Tomo, paired. And that link as a QR code (SVG). */
  pairUrl: string
  qr: string
  /** Own addresses: whether Tomo answered when the computer tried it (null: not tried yet). */
  reaches?: boolean | null
}

export interface ProviderStatus {
  id: ProviderId
  on: boolean
  /** Action requires user intervention. Unavailable means the provider is missing or disconnected. */
  state: 'off' | 'starting' | 'ready' | 'action' | 'unavailable' | 'error'
  note: string
  links: ProviderLink[]
  /** A page the user opens to get it going (Tailscale's HTTPS switch, cloudflared's download). */
  openUrl?: string
  openLabel?: string
  /** The command it runs, for the user to run by hand instead. */
  command?: string
  /** "Try again" does something useful now (run serve again, restart the tunnel, look again). */
  retry?: string
}

export interface RemoteDevice {
  /** As a person names it: "Safari on iPhone". */
  device: string
  /** When it connected (ISO). */
  since: string
  /** The way it came in: "Tailscale", "Cloudflare", "Wi-Fi", the address's host. */
  via: string
}

export interface RemoteStatus {
  /** Some way of reaching it is on, so the server runs. */
  on: boolean
  port: number
  listening: boolean
  /** Why it isn't listening though it's on (the port is taken). */
  error?: string
  /** The pairing code, as a person types it: xxxx-xxxx-xxxx. */
  code: string
  local: string
  providers: ProviderStatus[]
  paired?: { device: string; at: string }
  devices: RemoteDevice[]
}

export interface AppError {
  tag: string
  message: string
}

export type IpcResult<A> = { ok: true; value: A } | { ok: false; error: AppError }

export interface NewAttachmentInput {
  name: string
  mime: string
  data: ArrayBuffer
}

/** App update status. `manual` is true on macOS, where the new DMG is opened instead of installed in place. */
export interface UpdateState {
  /** Downloaded updates install on restart or quit. Installing means the app is quitting to update. */
  status: 'unsupported' | 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing'
  current: string
  next: string | null
  /** What changed in `next`: its release notes as plain text (the commit message). */
  notes: string | null
  percent: number | null
  /** Why the last check or download failed; cleared by the next one. */
  error: string | null
  /** When a check last got an answer (ms since the epoch). */
  checkedAt: number | null
}

export interface LogExport {
  path: string
  /** Attachments listed in it but left out: too big, or their file was gone. */
  skipped: number
  transcripts: number
  attachments: number
}

export interface Api {
  sessions: {
    list(): Promise<ListedSession[]>
    markRead(id: string): Promise<void>
    create(): Promise<SessionView>
    get(id: string): Promise<SessionView>
    rename(id: string, title: string): Promise<void>
    remove(id: string): Promise<void>
    update(id: string, patch: SessionPatch): Promise<void>
    fork(sessionId: string, messageId: string): Promise<SessionView>
    /** Exports all job threads, related primary turns, transcripts and attachments. Null on cancellation. */
    exportLog(id: string): Promise<LogExport | null>
  }
  groups: {
    memory(id: string): Promise<GroupMemory>
    changeMemory(id: string, change: GroupMemoryChange): Promise<GroupMemory>
    create(settings: GroupSettings): Promise<SessionView>
    update(id: string, settings: GroupSettings): Promise<SessionView>
    archive(id: string, archived: boolean): Promise<SessionView>
    newTopic(id: string): Promise<SessionView>
    send(input: GroupSend): Promise<SessionView>
    continue(id: string): Promise<SessionView>
    retry(id: string, messageId: string): Promise<SessionView>
    stop(id: string): Promise<void>
  }
  bots: {
    list(): Promise<Bot[]>
    chat(id: string, newTopic?: boolean): Promise<SessionView>
    reportArtifacts(reportId: string): Promise<ArtifactBlock[]>
    update(id: string, patch: BotPatch): Promise<Bot[]>
    /** A new worker bot; returns every bot, the new one last. */
    create(patch: BotPatch): Promise<Bot[]>
    /** Deletes a worker (never the primary); its threads stay, readable. */
    remove(id: string): Promise<Bot[]>
    setPrimary(id: string): Promise<Bot[]>
    stopApproving(): Promise<Bot[]>
    /** Tomo approves for the user everywhere, by these words (null: off). */
    approve(words: string | null): Promise<Bot[]>
    presence(): Promise<Record<string, Presence>>
  }
  jobs: {
    list(): Promise<Job[]>
    /** The primary bot's conversation: its turns from every job thread, oldest first. */
    primary(): Promise<SessionView>
    send(input: { text: string; attachmentIds: string[]; requestedMode?: ComputerMode }): Promise<SessionView>
    newTopic(): Promise<SessionView>
    setStatus(id: string, status: JobStatus): Promise<void>
    detail(id: string): Promise<JobDetail>
    remove(id: string): Promise<void>
    stopApproving(id: string): Promise<void>
    /** Tomo approves for the user on this job, by these words (null: off). */
    approve(id: string, words: string | null): Promise<void>
    /** Finishes these jobs (those still open) in one go: how many it finished. */
    settle(ids: string[]): Promise<number>
  }
  schedules: {
    /** The active ones, soonest first (every one, ended ones after, with `all`); a job's only when given. */
    list(filter?: { jobId?: string; all?: boolean }): Promise<Schedule[]>
    cancel(id: string): Promise<Schedule | null>
  }
  skills: {
    list(): Promise<Skill[]>
    demonstrate(action: import('./skills').DemonstrationAction): Promise<import('./skills').DemonstrationStatus>
    /** A draft from what came after `fromMessageId` in the chat (null: all of it); nothing is saved. */
    draft(input: { sessionId: string; fromMessageId: string | null; note?: string | null; latestRun?: boolean; updateId?: string }): Promise<SkillDraft>
    save(draft: SkillDraft): Promise<Skill>
    remove(id: string): Promise<void>
  }
  asks: {
    list(): Promise<Ask[]>
    /** False when the card no longer waits. */
    answer(id: string, answer: AskAnswer): Promise<boolean>
    secrets(): Promise<SecretInfo[]>
    removeSecret(name: string): Promise<void>
  }
  memory: {
    get(): Promise<MemoryView>
    add(fact: string): Promise<MemoryView>
    edit(id: number, fact: string): Promise<MemoryView>
    /** Deletes a record and every version of it, for good (unlike clear, which hides). */
    purge(id: number): Promise<MemoryView>
    /** A record's versions, newest first, each with its source: "Why does Tomo think this?" */
    versions(id: number): Promise<MemoryVersion[]>
    clear(): Promise<MemoryView>
    /** Brings back the facts as they were after revision `rev` (as a new revision). */
    restore(rev: number): Promise<MemoryView>
    /** Runs the daily reconciler now, whenever it last ran; resolves once it has finished. */
    reconcile(): Promise<MemoryView>
  }
  chat: {
    send(input: { sessionId: string; parentId: string; text: string; attachmentIds: string[]; requestedMode?: ComputerMode }): Promise<SessionView>
    edit(input: { sessionId: string; messageId: string; text: string; attachmentIds: string[] }): Promise<SessionView>
    regenerate(input: { sessionId: string; assistantId: string }): Promise<SessionView>
    continue(input: { sessionId: string; assistantId: string }): Promise<SessionView>
    stop(messageId: string): Promise<void>
    switchBranch(input: { sessionId: string; messageId: string }): Promise<SessionView>
    /** Lines persisted at or after `fromIndex`, for re-attaching after a reload. */
    linesSince(messageId: string, fromIndex: number): Promise<{ lines: string[]; status: MessageStatus }>
    onEvent(listener: (event: StreamEvent) => void): () => void
  }
  attachments: {
    add(input: NewAttachmentInput): Promise<Attachment>
    /** A video file from disk (picked or dropped), copied by the main process; null when it isn't on disk. */
    addVideoFile(file: File): Promise<Attachment | null>
    setAnalysis(id: string, analysis: AudioAnalysis): Promise<void>
    discard(id: string): Promise<void>
    /** Asks where to save a copy of the file and writes it; null when the user cancels. */
    saveAs(id: string, name: string): Promise<string | null>
    url(id: string): string
  }
  /** The user's MCP servers (Settings › Connections). Env and header values never come back, only their keys. */
  mcp: {
    list(): Promise<McpServerView[]>
    create(input: McpServerInput): Promise<{ servers: McpServerView[]; id: string }>
    update(id: string, input: McpServerInput): Promise<McpServerView[]>
    remove(id: string): Promise<McpServerView[]>
    /** Adds the servers in JSON pasted from a server's instructions ({"mcpServers": {...}}). */
    import(text: string): Promise<McpImportResult>
    /** Connects to a saved server as a reply would (no model call), and keeps how it went and its tools. */
    test(id: string): Promise<{ servers: McpServerView[]; check: McpCheck }>
    setBot(id: string, botId: string, on: boolean): Promise<McpServerView[]>
    openFile(): Promise<void>
  }
  settings: {
    models(): Promise<ChatModel[] | null>
    get(): Promise<SettingsView>
    update(patch: SettingsPatch): Promise<SettingsView>
    openConfigFile(): Promise<void>
    deleteAllData(): Promise<void>
  }
  chatgpt: {
    /** Opens ChatGPT's sign-in page in the browser and resolves once the user has signed in there. */
    signIn(): Promise<SettingsView>
    cancel(): Promise<void>
    signOut(): Promise<SettingsView>
  }
  stt: {
    /** Asks for microphone access where the OS requires it (macOS); false when it is off. */
    microphone(): Promise<boolean>
    transcribe(audio: ArrayBuffer, mime: string): Promise<string>
  }
  artifacts: {
    /** Registers HTML for the sandboxed artifact:// scheme and returns its URL. */
    publish(html: string): Promise<string>
  }
  browser: BrowserApi
  computer: {
    supported(): Promise<boolean>
    waiting(): Promise<ComputerWait>
    snapshot(): Promise<ComputerSnapshot>
    answer(input: LessonAnswer): Promise<void>
    approve(id: string, approved: boolean): Promise<void>
    teachDone(id: string): Promise<void>
    setMode(sessionId: string, messageId: string, mode: ComputerMode): Promise<void>
    /** Starts Point (the user marks a spot or box on screen for the next message), or cancels the one under way. True once it is on. */
    point(): Promise<boolean>
  }
  usage: {
    get(): Promise<UsageView>
    /** Keeps a reply paused at a limit from continuing by itself. */
    cancelPause(messageId: string): Promise<UsageView>
    onEvent(listener: (event: UsageEvent) => void): () => void
  }
  /** The window around the page: its buttons in the app bar follow the page's theme, dimmed under a modal's scrim. */
  appWindow: {
    setTheme(theme: 'light' | 'dark', dimmed: boolean): void
  }
  updates: {
    get(): Promise<UpdateState>
    check(): Promise<UpdateState>
    download(): Promise<UpdateState>
    install(): Promise<UpdateState>
    onEvent(listener: (state: UpdateState) => void): () => void
  }
  remote: {
    /** True in a browser over remote access, false in Tomo's own window. */
    readonly here: boolean
    status(): Promise<RemoteStatus>
    /** A new pairing code: every paired device is signed out. */
    newCode(): Promise<RemoteStatus>
    retry(provider: ProviderId): Promise<RemoteStatus>
    /** Over remote access: the connection to the computer, as it changes (the window is always online). */
    onConnection(listener: (state: Connection) => void): () => void
  }
}

export interface ElementInfo {
  selector: string
  tag: string
  text: string
  html: string
  rect: { x: number; y: number; width: number; height: number }
}

/** The reply driving the browser, and its thread: the browser shows in that thread's panel. */
export interface BrowserOwner {
  sessionId: string
  messageId: string
}

export type BrowserEvent =
  /** The browser is needed: in `sessionId`'s panel (the reply's thread), or the open chat's when null. */
  | { type: 'open'; sessionId: string | null }
  | { type: 'cursor'; x: number; y: number; click: boolean }
  /** A reply drives the browser (or, inactive, has handed it back); `by` is that reply, null for none. */
  | { type: 'control'; active: boolean; label: string; by: BrowserOwner | null }
  | { type: 'frame'; data: string }
  | { type: 'record'; on: boolean }

/** The panel's answer to a `record` event: started, or the finished video of an assistant recording. */
export type RecordReply = { ok: true; data?: ArrayBuffer; seconds?: number } | { ok: false; error: string }

export interface BrowserApi {
  attach(webContentsId: number): Promise<void>
  /** The single panel may move between chats without replacing its guest. */
  setPanelSession(webContentsId: number, sessionId: string | null): Promise<void>
  /** Saves a screenshot of the page (or a region, in page CSS pixels) as a pending attachment. */
  screenshot(rect?: { x: number; y: number; width: number; height: number }): Promise<Attachment>
  /** PNG data URL of a page region, for compositing annotations. */
  capture(rect: { x: number; y: number; width: number; height: number }): Promise<string>
  elementAt(x: number, y: number): Promise<ElementInfo | null>
  screencast(on: boolean): Promise<void>
  /** Tells the browser whether its panel can be seen: off show, the assistant's cursor doesn't wait to glide. */
  shown(on: boolean): Promise<void>
  saveRecording(data: ArrayBuffer): Promise<string>
  /** Answers a `record` event. With a finished video, saves it and returns its path. */
  recordReply(reply: RecordReply): Promise<string | null>
  onEvent(listener: (event: BrowserEvent) => void): () => void
}
