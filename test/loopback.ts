// Route the normal desktop client to an in-process Responses peer. Passing
// request.fetch would switch the product to HTTP and bypass the socket.
export async function withResponsesSocket<T>(
  message: (send: (event: object) => void, body: Record<string, any>) => void,
  run: () => Promise<T>,
  fallback?: (body: Record<string, any>) => Response
): Promise<T> {
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      if (!server.upgrade(request)) return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, data) { message(event => ws.send(JSON.stringify(event)), JSON.parse(String(data))) }
    }
  })
  const original = { WebSocket, fetch }
  try {
    globalThis.WebSocket = new Proxy(WebSocket, {
      construct(target) { return new target('ws://127.0.0.1:' + server.port + '/v1/responses') }
    })
    globalThis.fetch = new Proxy(fetch, {
      async apply(_, __, [, init]) {
        return fallback?.(JSON.parse(String(init.body))) ?? new Response('Unexpected HTTP request', { status: 400 })
      }
    })
    return await run()
  } finally {
    Object.assign(globalThis, original)
    await server.stop(true)
  }
}
