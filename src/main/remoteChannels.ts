// Unlisted IPC channels are denied remotely. Echo changes to other clients through the ordered sync log.
import { turnEvent } from './turnEvent'
import type { SessionView, StreamEvent } from '@shared/types'
import { type McpServerView, parseMcpImport } from '@shared/mcp'

type Echo = (args: unknown[], value: unknown) => StreamEvent[]
type Allowed = { readonly echo?: Echo }
type Refused = { readonly refuse: string }

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const thread = (id: string | undefined): StreamEvent[] => (id ? [{ type: 'thread', sessionId: id }] : [])
const sessionArg: Echo = (args) => thread(str((args[0] as { sessionId?: unknown } | null)?.sessionId))
const idArg: Echo = (args) => thread(str(args[0]))
/** A call that answers with a thread's view: the thread it made or showed. */
const viewed: Echo = (_args, value) => thread(str((value as { session?: { id?: unknown } } | null)?.session?.id))
const sent: Echo = (args, value) => {
  const view = value as SessionView | null
  if (view?.session && Array.isArray(view.path)) return [turnEvent(view)]
  return view?.session ? viewed(args, value) : sessionArg(args, value)
}
const groupChanged: Allowed = { echo: (args, value) => [...viewed(args, value), { type: 'sessions' }] }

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
  // Explicit effort on a primary chat also updates its bot default. This command returns no session.
  'sessions:update': { echo: (args) => str((args[1] as { effort?: unknown } | null)?.effort)
    ? [...idArg(args, null), { type: 'bots' }]
    : idArg(args, null) },
  'sessions:remove': { echo: (a) => [...idArg(a, null), { type: 'jobs' }] },
  'sessions:exportLog': atComputer('Export the log on the computer: it saves a file there.'),
  'sessions:fork': { echo: (a, v) => [...viewed(a, v), { type: 'jobs' }] },

  'groups:memory': ok,
  'groups:changeMemory': { echo: ([id]) => typeof id === 'string' ? [{ type: 'group-memory', sessionId: id }] : [] },
  'groups:create': groupChanged,
  'groups:update': groupChanged,
  'groups:archive': groupChanged,
  'groups:newTopic': groupChanged,
  // Groups broadcasts both the start and end of each run, including progress between speakers.
  'groups:send': ok,
  'groups:continue': ok,
  'groups:retry': ok,
  'groups:stop': ok,

  'bots:list': ok,
  'bots:reportArtifacts': ok,
  'bots:chat': { echo: (args, view) => args[1] === true ? viewed(args, view) : [] },
  'bots:update': bots,
  'bots:create': bots,
  'bots:remove': bots,
  'bots:setPrimary': bots,
  'bots:stopApproving': bots,
  'bots:approve': bots,
  'bots:presence': ok,

  'jobs:list': ok,
  'jobs:primary': ok,
  'jobs:send': { echo: (a, v) => [...sent(a, v), { type: 'jobs' }] },
  'jobs:newTopic': { echo: (a, v) => [...viewed(a, v), { type: 'jobs' }] },
  'jobs:setStatus': jobs,
  'jobs:detail': ok,
  'jobs:remove': jobs,
  'jobs:stopApproving': jobs,
  'jobs:approve': jobs,
  'jobs:settle': jobs,

  'schedules:list': ok,
  'schedules:cancel': { echo: () => [{ type: 'schedules' }] },

  'skills:list': ok,
  'skills:demonstrate': atComputer('Record a demonstration in the desktop app.'),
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

  'chat:send': { echo: sent },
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

  'settings:deleteAllData': atComputer('Only the desktop app can reset Tomo.'),
  'settings:models': ok,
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
  'browser:setPanelSession': atComputer('The built-in browser is on the computer.'),
  'browser:screenshot': atComputer('The built-in browser is on the computer.'),
  'browser:capture': atComputer('The built-in browser is on the computer.'),
  'browser:elementAt': atComputer('The built-in browser is on the computer.'),
  'browser:screencast': atComputer('The built-in browser is on the computer.'),
  'browser:shown': atComputer('The built-in browser is on the computer.'),
  'browser:saveRecording': atComputer('The built-in browser is on the computer.'),
  'browser:recordReply': atComputer('The built-in browser is on the computer.'),

  'usage:get': ok,
  'usage:cancelPause': jobs,

  'computer:supported': ok,
  'computer:waiting': ok,
  'computer:snapshot': ok,
  'computer:answer': ok,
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

export const refusal = (channel: string): string | undefined => {
  // Own keys only: 'constructor' or '__proto__' are no channels.
  const c = Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel] : undefined
  if (!c) return 'Tomo on the computer doesn’t take that call from another device.'
  return 'refuse' in c ? c.refuse : undefined
}

/**
 * MCP calls a device may make only for servers reached at a URL. A stdio server is a command the
 * computer runs: one defined or changed from a device (or a cookie sniffed off plain-HTTP Wi-Fi)
 * would run anything there. These are decided on the server they'd leave, which takes the saved list.
 */
export const COMMAND_CHANNELS = new Set(['mcp:create', 'mcp:update', 'mcp:import', 'mcp:test'])
const RUNS_HERE = 'A server that runs a command on the computer is added, changed and tested there.'

export const commandRefusal = async (channel: string, args: unknown[], list: () => Promise<readonly McpServerView[] | undefined>): Promise<string | undefined> => {
  const input = (args[channel === 'mcp:update' ? 1 : 0] ?? {}) as Record<string, unknown>
  // Read as ipc.ts mcpInput reads it: a kind it doesn't know is dropped, so the server keeps its own,
  // and a new one starts out stdio (McpStore blankServer).
  const stdio = (transport: unknown, otherwise: string = 'stdio') =>
    (transport === 'stdio' || transport === 'http' || transport === 'sse' ? transport : otherwise) === 'stdio'
  if (channel === 'mcp:create') return stdio(input.transport) ? RUNS_HERE : undefined
  if (channel === 'mcp:import') {
    const parsed = parseMcpImport(String(args[0] ?? ''))
    return Array.isArray(parsed) && parsed.some((e) => 'input' in e && stdio(e.input.transport)) ? RUNS_HERE : undefined
  }
  const servers = await list()
  if (!servers) return RUNS_HERE
  const saved = servers.find((s) => s.id === args[0])
  if (!saved) return undefined
  if (channel === 'mcp:test') return saved.transport === 'stdio' ? RUNS_HERE : undefined
  if (!stdio(input.transport, saved.transport)) return undefined
  if (saved.transport !== 'stdio') return RUNS_HERE
  // Saving the form resends the command as it was: only a different one is refused.
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((a): a is string => typeof a === 'string') : [])
  if (typeof input.command === 'string' && input.command.trim() !== saved.command) return RUNS_HERE
  if (Array.isArray(input.args) && JSON.stringify(strings(input.args)) !== JSON.stringify(saved.args)) return RUNS_HERE
  if (Array.isArray(input.env)) {
    const pairs = (input.env as Array<{ key?: unknown; value?: unknown }>).filter((p) => typeof p?.key === 'string' && p.key.trim())
    const keys = (list: string[]) => JSON.stringify([...list].sort())
    if (keys(pairs.map((p) => String(p.key).trim())) !== keys(saved.env.map((e) => e.key))) return RUNS_HERE
    // A value typed in changes it; an empty one left on a variable that has none leaves it as it was.
    if (pairs.some((p) => typeof p.value === 'string' && (p.value !== '' || saved.env.find((e) => e.key === String(p.key).trim())?.set))) return RUNS_HERE
  }
  return undefined
}

export const echoes = (channel: string, args: unknown[], value: unknown): StreamEvent[] => {
  const c = Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel] : undefined
  return c && 'echo' in c && c.echo ? c.echo(args, value) : []
}

export const SYNCED = new Set(['chat:event', 'usage:event', 'updates:event'])
