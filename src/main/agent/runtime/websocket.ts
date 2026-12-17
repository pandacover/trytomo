// One in-flight response per socket. Leave the connection open between requests.
export async function* exchange(
  socket: WebSocket, payload: string, signal: AbortSignal, connectMs: number, idleMs: number,
  onSend: () => void
) {
  let timer: ReturnType<typeof setTimeout>
  let abort: () => void
  const detach = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    socket.onmessage = socket.onclose = socket.onerror = socket.onopen = null
  }
  const frames = new ReadableStream<string>({
    start(controller) {
      // An unsuccessful handshake can fire both error and close in the same tick.
      const fail = (error: unknown) => {
        detach()
        controller.error(error)
      }
      abort = () => fail(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      const arm = (ms: number) => {
        clearTimeout(timer)
        timer = setTimeout(() => fail(new Error('The Responses WebSocket timed out.')), ms)
      }
      const send = () => {
        try {
          signal.throwIfAborted()
          onSend()
          socket.send(payload)
          arm(idleMs)
        } catch (error) {
          fail(error)
        }
      }
      socket.onmessage = ({ data }) => {
        arm(idleMs)
        controller.enqueue(String(data))
      }
      // Drain already received frames, including any terminal event, before reporting a drop.
      socket.onclose = () => controller.close()
      socket.onerror = () => fail(new Error('The Responses WebSocket failed.'))
      if (socket.readyState === WebSocket.OPEN) send()
      else if (socket.readyState === WebSocket.CONNECTING) {
        arm(connectMs)
        socket.onopen = send
      } else controller.close()
    }
  })
  try {
    for await (const data of frames) {
      signal.throwIfAborted()
      const event = JSON.parse(data)
      if (typeof event?.type !== 'string') throw new Error('Malformed Responses WebSocket event.')
      yield event as { type: string; [key: string]: unknown }
    }
  } finally {
    detach()
  }
}
