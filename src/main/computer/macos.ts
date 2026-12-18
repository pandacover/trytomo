import { fileURLToPath } from 'node:url'
import { openNative } from './native'

export function openMac(takeover: (shortcut?: string) => void, input: boolean) {
  const script = fileURLToPath(new URL('./macos.swift', import.meta.url))
  return openNative('macos', '/usr/bin/swift', ['-swift-version', '5', script], JSON.stringify({ input }), takeover)
}
