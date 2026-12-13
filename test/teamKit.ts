import { afterEach } from 'bun:test'
import type { Effect } from 'effect'
import type { BotPatch } from '../src/shared/types'
import { Db, type DbApi } from '../src/main/services/Db'
import { Jobs } from '../src/main/services/Jobs'
import { Team } from '../src/main/services/Team'
import type { Call } from './fakeQuery'

export const isAsk = (c: Call) => c.options.persistSession === false
export const systemOf = (c: Call) => (c.options.systemPrompt as { prompt: string }).prompt
export const promptText = (c: Call) => c.prompt.map((b) => b.text ?? `[${b.type}]`).join('\n---\n')
export const botOf = (c: Call) => /You are (\w+), one of the user's bots/.exec(systemOf(c))?.[1] ?? 'Tomo'
export const asked = (c: Call) => {
  const last = c.prompt.at(-1)?.text ?? ''
  return /<from_bot [^>]*>\n([\s\S]*)\n<\/from_bot>/.exec(last)?.[1] ?? last
}

export const toolText = (r: { permission: { behavior: string; message?: string }; result: { content: Array<{ text?: string }> } | null }) =>
  r.permission.behavior === 'deny' ? `denied: ${r.permission.message}` : (r.result?.content ?? []).map((c) => c.text ?? '').join('')

export const useGates = () => {
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  afterEach(() => gates.clear())
  return (name: string) => {
    if (!gates.has(name)) gates.set(name, Promise.withResolvers<void>())
    return gates.get(name)!
  }
}

export const until = async (ok: () => boolean | Promise<boolean>, what = 'test condition', ms = 5000) => {
  const end = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await Bun.sleep(5)
  }
}

export const teamActions = (run: <A, E>(eff: Effect.Effect<A, E, Db | Jobs | Team>) => Promise<A>, calls: Call[]) => {
  const d = <A>(f: (d: DbApi) => A) => run(Db.use((db) => db.use(f)))
  const idle = () => d((x) => [x.primarySession(), ...x.listSessions()].every((s) => x.streamingIds(s.id).length === 0))
  const replies = () => calls.filter((c) => !isAsk(c))
  const addBot = async (patch: BotPatch) => (await run(Team.use((t) => t.createBot(patch)))).find((b) => b.name === patch.name)!
  const send = (text: string) => run(Jobs.use((j) => j.send({ text, attachmentIds: [] })))
  return { d, idle, replies, addBot, send, until }
}
