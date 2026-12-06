/**
 * Finding the command-line tools providers run. An app opened from the Finder or the Start menu
 * may not have the PATH a terminal has, so where the installers put them is tried too.
 */
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'

const PLACES: Record<string, string[]> = {
  tailscale: [
    'C:/Program Files/Tailscale/tailscale.exe',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/usr/bin/tailscale'
  ],
  cloudflared: [
    'C:/Program Files (x86)/cloudflared/cloudflared.exe',
    'C:/Program Files/cloudflared/cloudflared.exe',
    '/opt/homebrew/bin/cloudflared',
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared'
  ]
}

/** The tool's path where an installer put it, or its bare name for the PATH to find. */
export const tool = (name: string): string => PLACES[name]?.find((p) => existsSync(p)) ?? name

/** Runs a tool and answers its output, or undefined when it failed or isn't there. */
export const run = (name: string, args: string[], timeout = 4000) =>
  new Promise<string | undefined>((resolve) => {
    execFile(tool(name), args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? undefined : stdout))
  })
