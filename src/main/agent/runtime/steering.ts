import type { ClientOptions, ResponseEvent } from './client'
import type { Options } from './types'

type Item = Record<string, unknown>
const invalid = () => new Error('The steering continuation could not be verified.')

// A replacement needs the observation, but Stop and takeover must not wait
// for a stalled capture. Keep observing late failures after cancellation.
async function waitForCapture<T>(capture: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = Promise.withResolvers<never>()
  const cancel = () => stopped.reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) cancel()
    const result = await Promise.race([capture, stopped.promise])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function refreshDecision(steering: NonNullable<Options['steering']>, signal: AbortSignal) {
  // Let queued contributions finish this turn before starting a capture.
  // The host snapshots all instructions and recaptures on a version change.
  await new Promise<void>(resolve => setImmediate(resolve))
  signal.throwIfAborted()
  return waitForCapture(steering.refresh(), signal)
}

function callIds(calls: Item[]) {
  const ids = new Set<string>()
  for (const call of calls) {
    if (typeof call.call_id !== 'string' || !call.call_id.trim() || ids.has(call.call_id)) throw invalid()
    ids.add(call.call_id)
  }
  return ids
}

// A steer queues input on this socket. Only a new response.created commits
// it. Keep the predecessor's terminal for accounting, never for execution.
export async function* steerResponses(
  frames: AsyncIterable<ResponseEvent>, socket: WebSocket, body: Item, o: ClientOptions, abort: AbortController
): AsyncGenerator<ResponseEvent> {
  let revision = o.superseded!
  let beforeSend: (() => void) | undefined
  let parent: string | undefined
  let terminal = false
  let required: Set<string> | undefined
  let returned = false
  let pending = false
  let sent = 0
  let bytes = 0
  let items = 0
  const accepted = new Set<string>()
  let capture: Promise<void> | undefined

  function send(payload: Item) {
    const data = JSON.stringify(payload)
    o.signal.throwIfAborted()
    socket.send(data)
    bytes += Buffer.byteLength(data)
    items += (payload.input as Item[]).length
  }

  // Completed client calls already identify the results needed. The server
  // can omit pending if it gets these first. Send only once for the parent.
  function returnSkipped() {
    if (!required?.size || returned || accepted.size !== sent) return
    const input = Array.from(required, call_id => ({
      type: 'function_call_output', call_id,
      output: 'Skipped because the decision was superseded. This call was not executed.'
    }))
    beforeSend!()
    send({ ...body, type: 'response.create', store: false, previous_response_id: parent, input })
    returned = true
  }

  // Observe independently of incoming frames. Reasoning may be silent until
  // long after the user has finished a correction.
  async function update() {
    while (parent && !terminal && !o.signal.aborted) {
      const next = await o.steer!()
      if (!next || !parent || terminal || o.signal.aborted) return
      next.beforeSend()
      if (next.superseded.aborted) continue
      send({ type: 'response.steer', previous_response_id: parent, input: next.input })
      sent++
      beforeSend = next.beforeSend
      revision = next.superseded
      next.sent()
      o.onSteer?.('sent')
      if (!revision.aborted) {
        revision.addEventListener('abort', wake, { once: true })
        return
      }
    }
  }
  function wake() {
    capture = update().catch(error => abort.abort(error))
  }
  // A successor or a refresh needs the staged observation. A stopped task
  // does not, even if the desktop has yet to finish an in-flight capture.
  async function drainCapture() {
    if (!capture) return
    const active = capture
    capture = undefined
    await waitForCapture(active, o.signal)
  }
  function stop() {
    revision.removeEventListener('abort', wake)
    parent = undefined
  }

  try {
    for await (const event of frames) {
      const response = event.response as {
        id?: string; previous_response_id?: string; output?: Item[]; incomplete_details?: { reason?: string }
      } | undefined
      if (event.type === 'response.created') {
        const id = response?.id
        if (parent) {
          if (!terminal || typeof id !== 'string' || !id.trim() || id === parent || accepted.size !== sent ||
              (response?.previous_response_id != null && response.previous_response_id !== parent)) throw invalid()
          o.onContinuation?.(bytes, items, returned)
          accepted.clear()
          bytes = items = sent = 0
          required = undefined
          pending = returned = terminal = false
        }
        if (typeof id === 'string' && id.trim()) {
          parent = id
          if (revision.aborted) wake()
          else revision.addEventListener('abort', wake, { once: true })
        }
      } else if (event.type.startsWith('response.steer.')) {
        const steer = event.steer as { id?: string; previous_response_id?: string } | undefined
        if (!sent || steer?.previous_response_id !== parent || typeof steer?.id !== 'string' || !steer.id.trim()) throw invalid()
        if (event.type === 'response.steer.accepted') {
          if (accepted.size >= sent || accepted.has(steer.id)) throw invalid()
          accepted.add(steer.id)
          o.onSteer?.('accepted')
          returnSkipped()
        } else if (event.type === 'response.steer.pending') {
          if (!terminal || !accepted.has(steer.id) || event.reason !== 'waiting_for_required_input') throw invalid()
          const stubs = event.required_input
          if (!Array.isArray(stubs) || !stubs.length || stubs.some(i => i?.type !== 'function_call_output')) throw invalid()
          const ids = callIds(stubs)
          if (required && (ids.size !== required.size || [...ids].some(id => !required!.has(id)))) throw invalid()
          if (!pending) o.onSteer?.('pending')
          pending = true
          required = ids
          returnSkipped()
        } else throw invalid() // Includes response.steer.failed, which can echo private input.
        continue
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        if (terminal || (beforeSend && response?.id !== parent)) throw invalid()
        revision.removeEventListener('abort', wake)
        terminal = true
        if (!sent) {
          yield event
          return
        }
        o.onSuperseded?.(event)
        if (event.type === 'response.incomplete') {
          if (response?.incomplete_details?.reason !== 'steered') throw invalid()
        } else {
          const calls = response?.output?.filter(i => i.type === 'function_call')
          if (calls?.length && calls.every(i => i.status === undefined || i.status === 'completed')) {
            required = callIds(calls)
            returnSkipped()
          }
        }
        await drainCapture()
        abort.signal.throwIfAborted()
        continue
      } else if (terminal && event.type !== 'error' && event.type !== 'response.failed') {
        // ChatGPT can send codex.response.metadata between a pending
        // continuation and its response.created. Never forward output here.
        if (event.type.startsWith('response.')) throw invalid()
        continue
      }
      yield event
    }
  } finally {
    stop()
    if (!o.signal.aborted) await drainCapture()
    if (sent) o.onSteer?.('failed')
  }
}
