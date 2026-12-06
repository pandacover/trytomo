import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { net, protocol } from 'electron'
import type { ManagedRuntime } from 'effect'
import { Attachments, byteRange } from './services/Attachments'

/**
 * Artifacts load from their own scheme rather than `srcdoc`, because srcdoc
 * frames inherit the app's strict CSP. Each artifact gets a permissive CSP of
 * its own and runs in an opaque-origin sandbox (no allow-same-origin).
 */
const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com",
  "style-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://fonts.googleapis.com",
  'img-src data: blob: https:',
  'font-src data: https:',
  'media-src data: blob: https:',
  'connect-src https:',
  "worker-src blob:"
].join('; ')

const artifacts = new Map<string, string>()
const MAX_ARTIFACTS = 200

export const publishArtifact = (html: string): string => {
  const id = createHash('sha256').update(html).digest('hex').slice(0, 32)
  artifacts.delete(id)
  artifacts.set(id, html)
  // Content is re-derived from messages on every render, so old entries are safe to evict.
  while (artifacts.size > MAX_ARTIFACTS) artifacts.delete(artifacts.keys().next().value!)
  return `artifact://view/${id}`
}

/** A published artifact and its policy, for remote access (remote.ts), which serves it over HTTP. */
export const artifactPage = (id: string) => {
  const html = artifacts.get(id)
  return html === undefined ? undefined : { html, csp: ARTIFACT_CSP }
}

export const registerSchemes = () => {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'artifact', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'attachment', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
  ])
}

export const handleProtocols = (runtime: ManagedRuntime.ManagedRuntime<Attachments, unknown>, quitting: () => boolean) => {
  protocol.handle('artifact', (request) => {
    const id = new URL(request.url).pathname.replace(/^\//, '')
    const html = artifacts.get(id)
    if (!html) return new Response('Artifact expired; reopen it from the chat.', { status: 404 })
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': ARTIFACT_CSP } })
  })

  // Streamed from the file: it used to be read whole and copied twice more (up to 25 MB three
  // times) each time an <img> mounted. An id's file never changes, so the page may keep it.
  protocol.handle('attachment', async (request) => {
    const id = new URL(request.url).hostname
    if (quitting()) return new Response('The app is closing', { status: 503 })
    try {
      const file = await runtime.runPromise(Attachments.use((a) => a.locate(id)))
      const kept = { 'content-type': file.mime, 'cache-control': 'private, max-age=31536000, immutable', 'accept-ranges': 'bytes' }
      const header = request.headers.get('range')
      if (header) {
        const { size } = await stat(file.path)
        const range = byteRange(header, size)
        if (range === 'none') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
        if (range) {
          const part = Readable.toWeb(createReadStream(file.path, range)) as ReadableStream<Uint8Array>
          return new Response(part, { status: 206, headers: { ...kept, 'content-range': `bytes ${range.start}-${range.end}/${size}`, 'content-length': String(range.end - range.start + 1) } })
        }
      }
      const res = await net.fetch(pathToFileURL(file.path).toString())
      if (!res.ok) return new Response('Not found', { status: 404 })
      const headers = new Headers(res.headers)
      for (const [name, value] of Object.entries(kept)) headers.set(name, value)
      return new Response(res.body, { status: 200, headers })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
