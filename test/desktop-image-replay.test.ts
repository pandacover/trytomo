import { afterEach, expect, test } from 'bun:test'
import { compactDesktopContext, createDesktopImageOptimizer, EARLIER_OBSERVATION } from '../src/main/agent/runtime/desktopContext'
import { IMAGE_OMITTED, inputOf, type Entry, type Item } from '../src/main/agent/runtime/sessions'
import { createComputerTask } from '../src/main/computer/run'
import { call, fakeApi, text as reply } from './fakeResponses'
import { screen } from './visual-screen'

const text = (text: string) => ({ type: 'input_text', text })
const image = (image_url: string) => ({ type: 'input_image', detail: 'auto', image_url })
const png = (x: number) => image('data:image/png;base64,' + screen(x, true).data)
const jpeg = async (pixels: string) =>
  image('data:image/jpeg;base64,' + await new Bun.Image(Buffer.from(pixels, 'base64')).jpeg().toBase64())
const pixels = (part: Item) => new Bun.Image(Buffer.from(String(part.image_url).split(',')[1]!, 'base64'))
  .png({ compressionLevel: 0 }).buffer()
const entry = (kind: Entry['kind'], item: Item): Entry => ({
  kind, items: [item], uuid: kind + (item.call_id ?? ''), cost: 0, parentUuid: null, at: ''
})
const capture = (call_id: string, view: Item, masked = true) => [
  entry('assistant', { type: 'function_call', call_id, name: 'mcp__computer__look_at_screen',
    arguments: masked ? JSON.stringify('[arguments withheld]') : '{}' }),
  entry('tools', { type: 'function_call_output', call_id, output: [text('Receipt ' + call_id), view] })
]

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0)) close() })

function attempt() {
  const optimize = createDesktopImageOptimizer()
  cleanup.push(optimize.close)
  return (chain: Entry[]) => {
    let pending: Promise<void> | undefined
    const context = inputOf(chain, compactDesktopContext, (items, protectedImages) => {
      pending = optimize(items, protectedImages)
    })
    return { context, pending }
  }
}

test('minimal replays shrink prior distinct screens without changing decoded pixels or the journal', async () => {
  const replay = attempt()
  const chain: Entry[] = []
  for (let i = 1; i <= 9; i++) {
    const frame = screen(30 * i, true)
    chain.push(...capture(String(i), await jpeg(frame.data)))
    const baseline = inputOf(chain, compactDesktopContext)
    const original = structuredClone(chain)
    const { context, pending } = replay(chain)
    const sent = structuredClone(context)
    await pending
    expect(context).toEqual(sent)
    expect(chain).toEqual(original)
    expect(context.at(-1)).toBe(baseline.at(-1)!)
    if (i > 1) expect(JSON.stringify(context).length).toBeLessThan(JSON.stringify(baseline).length)
    for (const [index, item] of context.entries()) {
      const prior = baseline[index]!
      if (item === context.at(-1) || !Array.isArray(prior.output) || prior.output[1].type !== 'input_image') {
        expect(item).toEqual(prior)
        continue
      }
      const smaller = (item.output as Item[])[1]!
      expect(smaller.image_url).toMatch(/^data:image\/jpeg;base64,/)
      expect(await pixels(smaller)).toEqual(await pixels(prior.output[1]))
      expect(item).toEqual({ ...prior, output: [prior.output[0], { ...prior.output[1], image_url: smaller.image_url }] })
    }
  }
})

test('labeled historical references stay in place and relocated user views keep their original bytes', async () => {
  const replay = attempt()
  const reference = png(10), live = png(20)
  const user = entry('user', { type: 'message', role: 'user', content: [
    text('Historical pre-edit reference'), reference, text('Current view'), live, text('Preserve the border.')
  ] })
  const chain = [user, ...capture('same', png(20))]
  await replay(chain).pending
  chain.push(...capture('next', png(10)))
  const { context, pending } = replay(chain)
  await pending
  expect((context[0]!.content as Item[]).slice(0, 2)).toEqual([text('Historical pre-edit reference'), reference])
  expect(context[2]).toBe(chain[2]!.items[0]!)
  expect(context.at(-1)).toBe(chain.at(-1)!.items[0]!)
  const same = entry('user', { type: 'message', role: 'user', content: [
    text('Historical pre-edit reference'), reference, text('Current view'), png(10)
  ] })
  expect(replay([same]).context).toEqual(same.items)
})

test('a newly labeled reference supersedes its earlier placeholder or receipt without losing the current view', async () => {
  const replay = attempt()
  const old = entry('user', { type: 'message', role: 'user', content: [text(EARLIER_OBSERVATION), png(10)] })
  const revised = entry('user', { type: 'message', role: 'user', content: [
    text('Historical pre-edit reference'), png(10), text('Current view'), png(20)
  ] })
  expect(replay([old, revised]).context).toEqual(revised.items)
  const pair = capture('match', png(10))
  await replay(pair).pending
  const { context } = replay([...pair, revised])
  expect(context).toEqual([pair[0]!.items[0]!, {
    ...pair[1]!.items[0]!, output: [text('Receipt match'), text(IMAGE_OMITTED)]
  }, revised.items[0]!])
})

test('an explicit reference can shrink on a masked replay with its orientation, label and pixels intact', async () => {
  const replay = attempt()
  const source = await jpeg(screen(10).data)
  const data = Buffer.from(source.image_url.split(',')[1]!, 'base64')
  const orientation = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex')
  const reference = image('data:image/jpeg;base64,' +
    Buffer.concat([data.subarray(0, 2), orientation, data.subarray(2)]).toString('base64'))
  const live = await jpeg(screen(20).data)
  const user = entry('user', { type: 'message', role: 'user', content: [
    text('Historical pre-edit reference'), reference, text('Current screenshot'), live
  ] })
  const initial = replay([user])
  await initial.pending
  expect(initial.context).toEqual(user.items)
  const chain = [user, ...capture('edit', await jpeg(screen(30).data))]
  const { context } = replay(chain)
  const smaller = (context[0]!.content as Item[])[1]!
  expect(String(smaller.image_url).length).toBeLessThan(reference.image_url.length)
  expect(Buffer.from(String(smaller.image_url).split(',')[1]!, 'base64').includes(orientation)).toBeTrue()
  expect(await pixels(smaller)).toEqual(await pixels(reference))
  expect(context[0]!.content).toEqual([text('Historical pre-edit reference'), smaller, text('Current screenshot'), live])
  expect(context.at(-1)).toEqual(chain.at(-1)!.items[0]!)
})

test('unmasked appends preserve their exact prefixes before and after a masked replay', async () => {
  const replay = attempt()
  const chain = capture('a', await jpeg(screen(20).data))
  const first = replay(chain)
  await first.pending
  chain.push(...capture('b', png(40), false))
  expect(replay(chain).context.slice(0, 2)).toEqual(first.context)
  chain.push(...capture('c', png(60)))
  const changed = replay(chain)
  await changed.pending
  expect(JSON.stringify(changed.context).length).toBeLessThan(JSON.stringify(inputOf(chain)).length)
  chain.push(...capture('d', png(80), false))
  expect(replay(chain).context.slice(0, -2)).toEqual(changed.context)
})

test('unreadable, remote and unsupported frames stay untouched', async () => {
  const replay = attempt()
  const chain: Entry[] = []
  for (const frame of [image('data:image/jpeg;base64,/9j/AA=='), image('https://example.invalid/image'), png(30)]) {
    chain.push(...capture(String(chain.length), frame))
    const { context, pending } = replay(chain)
    await pending
    expect(context).toEqual(inputOf(chain, compactDesktopContext))
  }
})

test('a late encoding cannot rewrite a superseding context or a later attempt', async () => {
  const replay = attempt()
  const chain = capture('a', await jpeg(screen(20).data))
  const stale = replay(chain)
  const fresh = [entry('user', { type: 'message', role: 'user', content: [text('Correction'), png(30)] })]
  const replacement = replay(fresh)
  await stale.pending
  expect(stale.context).toEqual(inputOf(chain))
  expect(replacement.context).toEqual(inputOf(fresh))
  chain.push(...capture('b', png(40)))
  for (const next of [replay, attempt()]) {
    const { context, pending } = next(chain)
    await pending
    expect(context).toEqual(inputOf(chain))
  }
})

function observeEncoder(unavailable = false) {
  const original = globalThis.Worker
  const stopped = Promise.withResolvers<void>()
  const encoded = Promise.withResolvers<void>()
  let starts = 0
  globalThis.Worker = new Proxy(original, {
    construct(target, args) {
      starts++
      if (unavailable) throw new Error('No worker')
      const worker = Reflect.construct(target, args)
      worker.addEventListener('message', () => encoded.resolve())
      worker.addEventListener('close', () => stopped.resolve())
      return worker
    }
  })
  cleanup.push(() => { globalThis.Worker = original })
  return { stopped: stopped.promise, encoded: encoded.promise, get starts() { return starts } }
}

test('an unavailable worker leaves the original images intact without retrying each turn', async () => {
  const worker = observeEncoder(true)
  const replay = attempt()
  const chain: Entry[] = []
  for (const x of [10, 20, 30]) {
    chain.push(...capture(String(x), await jpeg(screen(x).data)))
    expect(replay(chain).context).toEqual(inputOf(chain))
  }
  expect(worker.starts).toBe(1)
})

test('the encoder starts lazily, skips a busy turn and stops even during startup', async () => {
  const worker = observeEncoder()
  const optimize = createDesktopImageOptimizer()
  try {
    const a = capture('a', await jpeg(screen(10).data))
    const b = capture('b', await jpeg(screen(20).data))
    expect(optimize(inputOf(capture('a', png(10))), new Set())).toBeUndefined()
    expect(worker.starts).toBe(0)
    const pending = optimize(inputOf(a), new Set())
    expect(pending).toBeDefined()
    expect(optimize(inputOf([...a, ...b]), new Set())).toBeUndefined()
    optimize.close()
    await pending
    await worker.stopped
    expect(optimize(inputOf(b), new Set())).toBeUndefined()
    expect(worker.starts).toBe(1)
  } finally {
    optimize.close()
  }
})

test('the minimal runner replays the smaller prior JPEG and releases its worker on return', async () => {
  const worker = observeEncoder()
  const task = createComputerTask('Inspect twice', { desktopMode: 'minimal', continuousObservation: false })
  try {
    const views = await Promise.all([10, 40, 80].map(x => jpeg(screen(x).data)))
    const look = () => call('mcp__computer__look_at_screen', {})
    const api = fakeApi(look(), async () => { await worker.encoded; return look() }, reply('Finished'))
    const state = await task.start({
      auth: { kind: 'apiKey', key: 'fixture' }, sessionsDir: '', fetch: api.fetch,
      signal: AbortSignal.timeout(3000), checkTarget: () => true, permissions: { screenshots: true, input: false },
      open: async () => ({
        platform: 'macos', async close() {},
        async perform(action) {
          if (action.kind !== 'look_at_screen') throw new Error('Unexpected input')
          return { width: 640, height: 384, mimeType: 'image/jpeg', data: views[api.requests.length]!.image_url.split(',')[1]! }
        }
      })
    })
    expect(state.status).toBe('returned')
    await worker.stopped
    expect(worker.starts).toBe(1)
    const last = api.requests[2]!.body.input as Item[]
    const images = last.flatMap(item => (item.content ?? item.output ?? []) as Item[]).filter(p => p.type === 'input_image')
    expect(images[0]).toEqual(views[0]!)
    expect(images[2]).toEqual(views[2]!)
    expect(String(images[1]!.image_url).length).toBeLessThan(views[1]!.image_url.length)
    expect(await pixels(images[1]!)).toEqual(await pixels(views[1]!))
  } finally {
    if (task.snapshot.status === 'running') task.stop()
  }
})
