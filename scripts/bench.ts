// bun scripts/bench.ts — local, warmed medians. No model calls, network probes or DOM rendering.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sseEvents } from '../src/main/agent/runtime/client'
import { makeCustom } from '../src/main/providers/custom'
import { makeRemote } from '../src/main/remote'
import { makeSyncLog } from '../src/main/syncLog'
import { makeDb } from '../src/main/services/Db'

const dir = mkdtempSync(join(tmpdir(), 'tomo-bench-'))
const file = join(dir, 'chat.db')
const db = makeDb(file)
const session = db.primarySession()
const n = 20_000
const raw = new DatabaseSync(file)
raw.exec(`begin;
  with recursive seq(i) as (values(1) union all select i+1 from seq where i<${n})
  insert into messages (id, session_id, parent_id, active_child_id, role, content, status, created_at, via_session_id)
  select printf('%036d', i), '${session.id}', iif(i=1, '${session.rootId}', printf('%036d', i-1)), iif(i=${n}, null, printf('%036d', i+1)),
         iif(i%2, 'user', 'assistant'), printf('%0256d',i), 'complete', i, iif(i%2, '${session.id}', null) from seq;
  update messages set active_child_id=printf('%036d',1) where id='${session.rootId}';
  update messages set content=printf('%01048576d',1), line_count=1 where id=printf('%036d',${n});
  commit;`)
raw.close()

const bench = async (name: string, rounds: number, call: () => unknown, prepare?: () => void) => {
  const times = []
  for (let i = -3; i < rounds; i++) {
    prepare?.()
    const start = performance.now()
    const result = call()
    if (result instanceof Promise) await result
    if (i >= 0) times.push(performance.now() - start)
  }
  console.log(name, times.sort((a, b) => a - b)[Math.floor(rounds / 2)]!.toFixed(6), 'ms')
}

try {
  const last = db.activeLeaf(session)
  if (last !== String(n).padStart(36, '0')) throw new Error('Incomplete benchmark conversation')
  console.log('SQLite, 20,000 messages')
  await bench('activeLeaf', 101, () => db.activeLeaf(session))
  await bench('activeTail(2)', 51, () => db.activeTail(session, 2))
  await bench('primaryPath', 15, () => db.primaryPath(session.id))
  await bench('linesSince (1 MiB reply, up to date)', 101, () => db.linesSince(last, 1))
  await bench('newTopic', 11, () => db.newTopic(session.id), () =>
    db.insertMessage({ sessionId: session.id, parentId: db.activeLeaf(session), role: 'assistant', content: 'a', status: 'complete' }))
} finally {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}

const home = mkdtempSync(join(tmpdir(), 'tomo-status-'))
writeFileSync(join(home, 'remote.json'), JSON.stringify({ code: 'abcdefghjkmn', sessions: [] }))
const remote = makeRemote({
  home, page: { dir: home }, log: makeSyncLog(), providers: [makeCustom({ reaches: async () => true })],
  attachment: async () => null, artifact: () => undefined, invoke: async () => ({ ok: true, value: null })
})

try {
  const remoteUrls = ['https://desk.ts.net:8443/', 'https://tomo.example.com/', 'http://192.168.0.5:8138/']
  await remote.apply({ remotePort: 0, remoteUrls, remoteTailscale: false, remoteLan: false, remoteCloudflare: false })
  await bench('100 Devices refreshes, 3 unchanged links', 5, async () => {
    for (let i = 0; i < 100; i++) {
      const links = (await remote.status()).providers[0]!.links
      if (links.length !== 3 || !links.every((link) => link.qr.startsWith('<svg'))) throw new Error('Missing QR')
    }
  })
} finally {
  await remote.close()
  rmSync(home, { recursive: true, force: true })
}

const bytes = new TextEncoder().encode('data: ' + JSON.stringify({ type: 'delta', text: 'x'.repeat(1024 * 1024) }) + '\n\n')
await bench('1 MiB SSE event in 1 KiB chunks', 5, async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 1024) c.enqueue(bytes.subarray(i, i + 1024))
      c.close()
    }
  })
  const [event] = await Array.fromAsync(sseEvents(stream, new AbortController().signal))
  if (String(event?.text).length !== 1024 * 1024) throw new Error('Incomplete SSE event')
})

await import('../test/renderer/svelteModules')
Object.assign(globalThis, {
  localStorage: { getItem: () => null },
  window: { api: { chat: { linesSince: async () => ({ lines: [], status: 'streaming' }) } } }
})
const { app, standIn } = await import('../src/renderer/src/lib/store.svelte')
const path = Array.from({ length: 5000 }, (_, i) => ({
  message: standIn({ id: String(i), role: i % 2 ? 'assistant' : 'user', sessionId: 'primary', lineCount: 1,
    content: 'some text from a conversation', status: i === 4999 ? 'streaming' : 'complete' }),
  siblingIds: [], siblingIndex: 0
}))
app.setView({ session: { id: 'primary', kind: 'primary' }, path })
await Bun.sleep(1)
let index = 1
await bench('Renderer store, 100 line events in 5,000 messages', 5, () => {
  for (let i = 0; i < 100; i++) app.onEvent({ type: 'line', messageId: '4999', index: index++, text: 'more text' })
  if (app.view.path.at(-1).message.lineCount !== index) throw new Error('Dropped lines')
})
