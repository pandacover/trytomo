/**
 * Every call the window can make (ipc.ts `handlers`), and what remote access does with it: whether
 * a paired device may make it, and what the other places Tomo is open are told once it has run.
 *
 * Each place only follows what it started: a message sent from the phone wouldn't show in the
 * computer's open chat without an echo. Echoes go into the sync log (syncLog.ts) like any other
 * event, so every device hears them in the same order; the one that made the call is skipped, as it
 * already shows the change (optimistically, then from the call's answer).
 *
 * A channel missing here is refused over remote access (test/remote.test.ts checks every handler
 * is listed), so a call added later can't reach a phone until someone decides it should.
 */
import type { StreamEvent } from '@shared/types'

type Echo = (args: unknown[], value: unknown) => StreamEvent[]
/** A paired device may make the call; what the others hear after it ran. */
type Allowed = { readonly echo?: Echo }
/** Refused over remote access, in words the person reads on the device. */
type Refused = { readonly refuse: string }

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const thread = (id: string | undefined): StreamEvent[] => (id ? [{ type: 'thread', sessionId: id }] : [])
const sessionArg: Echo = (args) => thread(str((args[0] as { sessionId?: unknown } | null)?.sessionId))
const idArg: Echo = (args) => thread(str(args[0]))
/** A call that answers with a thread's view: the thread it made or showed. */
const viewed: Echo = (_args, value) => thread(str((value as { session?: { id?: unknown } } | null)?.session?.id))

const ok: Allowed = {}
const sessions: Allowed = { echo: () => [{ type: 'sessions' }] }
const jobs: Allowed = { echo: () => [{ type: 'jobs' }] }
const bots: Allowed = { echo: () => [{ type: 'bots' }] }
const settings: Allowed = { echo: () => [{ type: 'settings' }] }
const memory: Allowed = { echo: () => [{ type: 'memory', sessionId: '', added: [], removed: [] }] }
const atComputer = (why: string): Refused => ({ refuse: why })

export const CHANNELS: Record<string, Allowed | Refused> = {
  'sessions:list': ok,
  'sessions:markRead': sessions,
  'sessions:create': { echo: (a, v) => [...viewed(a, v), { type: 'jobs' }] },
  'sessions:get': ok,
  'sessions:rename': { echo: (a) => [...idArg(a, null), { type: 'jobs' }] },
  'sessions:update': { echo: idArg },
  'sessions:remove': { echo: (a) => [...idArg(a, null), { type: 'jobs' }] },
  'sessions:exportLog': atComputer('Export the log on the computer: it saves a file there.'),
  'sessions:fork': { echo: (a, v) => [...viewed(a, v), { type: 'jobs' }] },

  'bots:list': ok,
  'bots:update': bots,
  'bots:create': bots,
  'bots:remove': bots,
  'bots:setPrimary': bots,
  'bots:stopApproving': bots,
  'bots:approve': bots,
  'bots:presence': ok,

  'jobs:list': ok,
  'jobs:primary': ok,
  'jobs:send': { echo: (a, v) => [...viewed(a, v), { type: 'jobs' }] },
  'jobs:newTopic': { echo: (a, v) => [...viewed(a, v), { type: 'jobs' }] },
  'jobs:setStatus': jobs,
  'jobs:detail': ok,
  'jobs:rename': jobs,
  'jobs:remove': jobs,
  'jobs:stopApproving': jobs,
  'jobs:approve': jobs,
  'jobs:settle': jobs,

  'schedules:list': ok,
  'schedules:cancel': { echo: () => [{ type: 'schedules' }] },

  'skills:list': ok,
  'skills:draft': ok,
  'skills:save': { echo: () => [{ type: 'skills' }] },
  'skills:remove': { echo: () => [{ type: 'skills' }] },

  'asks:list': ok,
  'asks:answer': ok,
  'asks:secrets': ok,
  'asks:removeSecret': { echo: () => [{ type: 'secrets' }] },

  'memory:get': ok,
  'memory:add': memory,
  'memory:edit': memory,
  'memory:purge': memory,
  'memory:versions': ok,
  'memory:clear': memory,
  'memory:restore': memory,
  'memory:reconcile': memory,

  'chat:send': { echo: sessionArg },
  'chat:edit': { echo: sessionArg },
  'chat:regenerate': { echo: sessionArg },
  'chat:continue': { echo: sessionArg },
  'chat:stop': ok,
  'chat:switchBranch': { echo: sessionArg },
  'chat:linesSince': ok,

  // Bytes: over HTTP (remote.ts /api/upload, which runs it directly), never the socket.
  'attachments:add': { refuse: 'Files attach over /api/upload.' },
  'attachments:addVideoFile': atComputer('Videos from disk attach on the computer.'),
  'attachments:discard': ok,
  'attachments:saveAs': atComputer('Saving asks where on the computer; from here, the file downloads instead.'),
  'attachments:setAnalysis': ok,

  'mcp:list': ok,
  'mcp:create': settings,
  'mcp:update': settings,
  'mcp:remove': settings,
  'mcp:import': settings,
  'mcp:test': ok,
  'mcp:setBot': settings,
  'mcp:openFile': atComputer('That file opens on the computer.'),

  'settings:get': ok,
  'settings:update': settings,
  'chatgpt:signIn': atComputer('Sign in on the computer: the sign-in page opens in its browser.'),
  'chatgpt:cancel': ok,
  'chatgpt:signOut': settings,
  'settings:openConfigFile': atComputer('That file opens on the computer.'),

  'stt:microphone': atComputer('The microphone here is the browser’s to ask for.'),
  // Bytes: over HTTP (remote.ts /api/transcribe, which runs it directly), never the socket.
  'stt:transcribe': { refuse: 'Speech is sent over /api/transcribe.' },

  'artifacts:publish': ok,

  'updates:get': ok,
  'updates:check': ok,
  'updates:download': ok,
  'updates:install': atComputer('Install the update on the computer: Tomo restarts there.'),

  'browser:attach': atComputer('The built-in browser is on the computer.'),
  'browser:screenshot': atComputer('The built-in browser is on the computer.'),
  'browser:capture': atComputer('The built-in browser is on the computer.'),
  'browser:elementAt': atComputer('The built-in browser is on the computer.'),
  'browser:screencast': atComputer('The built-in browser is on the computer.'),
  'browser:saveRecording': atComputer('The built-in browser is on the computer.'),
  'browser:recordReply': atComputer('The built-in browser is on the computer.'),
  'browser:reveal': atComputer('The built-in browser is on the computer.'),

  'usage:get': ok,
  'usage:refresh': ok,
  'usage:cancelPause': jobs,
  'usage:jobShare': ok,
  'usage:share': ok,

  'computer:supported': ok,
  'computer:waiting': ok,
  'computer:approve': ok,
  'computer:teachDone': ok,
  'computer:setMode': ok,
  // Registered by computer/point.ts, not ipc.ts.
  'computer:point': atComputer('Point marks the computer’s screen: use it there.'),

  // Remote access's own settings are the computer's.
  'remote:status': atComputer('Remote access is set up on the computer.'),
  'remote:newCode': atComputer('Remote access is set up on the computer.'),
  'remote:retry': atComputer('Remote access is set up on the computer.')
}

/** Why a paired device may not make this call, or undefined when it may. */
export const refusal = (channel: string): string | undefined => {
  // Own keys only: 'constructor' or '__proto__' are no channels.
  const c = Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel] : undefined
  if (!c) return 'Tomo on the computer doesn’t take that call from another device.'
  return 'refuse' in c ? c.refuse : undefined
}

/** What the other places Tomo is open hear after a call ran: see the top of this file. */
export const echoes = (channel: string, args: unknown[], value: unknown): StreamEvent[] => {
  const c = Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel] : undefined
  return c && 'echo' in c && c.echo ? c.echo(args, value) : []
}

/** What main sends the windows that a paired device hears too: the built-in browser's stay with the computer. */
export const SYNCED = new Set(['chat:event', 'usage:event', 'updates:event'])
