import { expect, test } from 'bun:test'
import { createCompatibilityClassifier, type CompatibilityContext } from '../src/main/computer/compatibility'
import { fakeApi, hanging, sse, text, textEvents } from './fakeResponses'
import { withResponsesSocket } from './loopback'

const account = {
  token: async () => 'fixture',
  async refresh() { throw Error('Unexpected refresh') },
  invalidate() { throw Error('Unexpected sign-out') }
}
const context: CompatibilityContext = {
  goal: 'Arrange the photos side by side.', state: 'Album page 2',
  previous: ['Center the pair.'], completed: ['Moved beach photo to left'],
  pending: ['Move lake photo to right'], guidance: 'And add a caption underneath.',
  frame: { width: 600, height: 400, mimeType: 'image/png', data: 'cGl4ZWxz' }
}
const signal = new AbortController().signal

test('Luna gets a fresh signed-in, stateless request with separate evidence, exact guidance and one permitted image', async () => {
  const api = fakeApi(text('A'), text('C'), text('R'), text('X'), text('H'))
  let checks = 0
  const classifier = createCompatibilityClassifier(account, api.fetch, () => { checks++ })
  try {
    expect(await classifier.classify({ ...context, pending: [] }, signal)).toBe('invalid')
    expect(await classifier.classify({ ...context, guidance: '  ' }, signal)).toBe('invalid')
    expect(api.requests).toHaveLength(0)
    for (const result of ['append', 'continue', 'revise', 'replace', 'hold'] as const) {
      expect(await classifier.classify(context, signal)).toBe(result)
    }
    expect(checks).toBe(5)
    for (const { body, url, headers } of api.requests) {
      expect(url).toBe('https://api.openai.com/v1/responses')
      expect(headers.get('authorization')).toBe('Bearer fixture')
      expect(body).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'none' }, store: false, stream: true })
      expect(body).not.toHaveProperty('previous_response_id')
      expect(body).not.toHaveProperty('tools')
      const { frame, ...task } = context
      expect(body.input).toEqual([{ role: 'user', content: [
        { type: 'input_text', text: JSON.stringify({ ...task, screenshot: { width: frame!.width, height: frame!.height } }) },
        { type: 'input_image', image_url: 'data:image/png;base64,cGl4ZWxz', detail: 'auto' }
      ] }])
    }
  } finally { classifier.close() }
})

test('only the sole completed assistant output can confirm compatibility', async () => {
  const message = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'C' }] }
  const done = (output: unknown, status = 'completed') => sse([{ type: 'response.completed', response: { status, output } }])
  const invalid = [
    done([message], 'incomplete'), done([{ ...message, status: 'in_progress' }]),
    done([message, message]), done([{ ...message, role: 'user' }]), done([message, { type: 'function_call' }]),
    done([{ ...message, content: [...message.content, ...message.content] }]), done([{ ...message, content: [{ type: 'refusal', text: 'C' }] }]),
    done([]), done(null), text('continue'), text('A.'), text('constructor'), text('a'),
    sse([{ type: 'response.incomplete', response: { status: 'completed', output: [message] } }]),
    sse([{ type: 'response.completed', response: { status: 'completed', output: [message], error: { message: 'failed' } } }])
  ]
  const api = fakeApi(...invalid, done([{ type: 'reasoning' }, message]))
  const classifier = createCompatibilityClassifier(account, api.fetch)
  try {
    for (let i = 0; i < invalid.length; i++) expect(await classifier.classify(context, signal)).toBe('invalid')
    expect(await classifier.classify(context, signal)).toBe('continue')
  } finally { classifier.close() }
})

test('the single warm socket waits for the terminal event and never inherits or replays a request', async () => {
  const sent: Record<string, any>[] = []
  const tokens: string[] = []
  let fallback = false
  await withResponsesSocket((send, body) => {
    sent.push(body)
    if (sent.length === 3) return send({ type: 'error', status: 503, message: 'sensitive message' })
    const events = textEvents(['R'])
    for (const event of events) send(event.type === 'response.output_text.delta' ? { ...event, delta: 'C' } : event)
  }, async () => {
    const classifier = createCompatibilityClassifier({ ...account, async token() { tokens.push('token'); return 'fixture' } })
    try {
      expect(tokens).toHaveLength(1)
      expect(sent).toHaveLength(0)
      expect(await classifier.classify(context, signal)).toBe('revise')
      expect(await classifier.classify(context, signal)).toBe('revise')
      expect(tokens).toHaveLength(1)
      expect(await classifier.classify(context, signal)).toBe('error')
      expect(sent).toHaveLength(3)
      expect(fallback).toBe(false)
      for (const body of sent) {
        expect(body).toMatchObject({ type: 'response.create', model: 'gpt-6-luna', store: false })
        expect(body).not.toHaveProperty('previous_response_id')
      }
    } finally { classifier.close() }
  }, () => { fallback = true; return text('C') })
})

test('a stalled tentative allow times out, aborts the reader and cannot affect the next request', async () => {
  const api = fakeApi(hanging(textEvents(['C']).slice(0, -1)), text('R'))
  const classifier = createCompatibilityClassifier(account, api.fetch, undefined, 50)
  try {
    expect(await classifier.classify(context, signal)).toBe('timeout')
    expect(api.requests[0]?.signal?.aborted).toBe(true)
    expect(await classifier.classify(context, signal)).toBe('revise')
  } finally { classifier.close() }
})

test('revocation or shutdown interrupts even a stalled sign-in and prevents late sends', async () => {
  const token = Promise.withResolvers<string>()
  const api = fakeApi(text('C'))
  const classifier = createCompatibilityClassifier({ ...account, token: () => token.promise }, api.fetch)
  const stop = new AbortController()
  const first = classifier.classify(context, stop.signal)
  stop.abort()
  expect(await first).toBe('aborted')
  const second = classifier.classify(context, signal)
  classifier.close()
  expect(await second).toBe('aborted')
  expect(await classifier.classify(context, signal)).toBe('aborted')
  token.resolve('fixture')
  await Bun.sleep(1)
  expect(api.requests).toHaveLength(0)
})

test('permission loss at send, sign-in failure and API errors return fixed codes without retry', async () => {
  const api = fakeApi(new Response('private message', { status: 401 }))
  const denied = createCompatibilityClassifier(account, api.fetch, () => { throw Error('private target') })
  const unavailable = createCompatibilityClassifier({ ...account, async token() { throw Error('private credential') } }, api.fetch)
  const refused = createCompatibilityClassifier(account, api.fetch)
  try {
    expect(await denied.classify(context, signal)).toBe('error')
    expect(await unavailable.classify(context, signal)).toBe('error')
    expect(api.requests).toHaveLength(0)
    expect(await refused.classify(context, signal)).toBe('error')
    expect(api.requests).toHaveLength(1)
  } finally { denied.close(); unavailable.close(); refused.close() }
})

test('superseding a live classification retires its socket before a new request can read a late allow', async () => {
  const started = Promise.withResolvers<void>()
  let finishOld: (() => void) | undefined
  let handshakes = 0
  await withResponsesSocket(send => {
    if (!finishOld) {
      finishOld = () => send(textEvents(['C']).at(-1)!)
      started.resolve()
      return
    }
    finishOld()
    send(textEvents(['H']).at(-1)!)
  }, async () => {
    const classifier = createCompatibilityClassifier({ ...account, async token() { handshakes++; return 'fixture' } })
    try {
      const first = classifier.classify(context, signal)
      await started.promise
      const second = classifier.classify({ ...context, guidance: 'Wait, which photo?' }, signal)
      expect(await first).toBe('aborted')
      expect(await second).toBe('hold')
      expect(handshakes).toBe(2)
    } finally { classifier.close() }
  })
})
