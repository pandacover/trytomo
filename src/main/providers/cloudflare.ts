/**
 * Cloudflare: a quick tunnel (`cloudflared tunnel --url http://127.0.0.1:<port>`) gives Tomo a
 * public https://<words>.trycloudflare.com address, from anywhere, with nothing to install on the
 * phone. Tomo runs cloudflared while it's on and stops it with the app.
 *
 * It's on the open internet: anyone with the address reaches the pairing page, and only the
 * pairing code lets them further. Cloudflare carries the traffic. A quick tunnel's address is new
 * each time it starts, so devices pair again after Tomo restarts; a fixed address is a named
 * tunnel the user runs (Settings' own address).
 *
 * The address counts as ready once Tomo answers at it (a new name took a minute to reach DNS),
 * asked of Cloudflare's DNS: the computer's own resolver remembers a "no such name" from the first
 * try, before the name existed, for minutes.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns'
import { Resolver } from 'node:dns/promises'
import type { LookupFunction } from 'node:net'
import { request } from 'node:https'
import type { RemoteConfig } from '@shared/devices'
import { trackChild } from '../children'
import { tool } from './tools'
import type { MakeProvider, ProviderEnv, ProviderReport } from './types'

export const tunnelArgs = (port: number) => ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]
/** The address cloudflared prints once the tunnel is up. */
export const tunnelUrl = (output: string): string | undefined => /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(output)?.[0]
/** The few lines that say why it stopped, without the banner. */
const lastLines = (output: string) =>
  output
    .split('\n')
    .map((l) => l.replace(/^\S+\s+(INF|ERR|WRN)\s+/, '').trim())
    .filter((l) => l && !/^\+-|^\|/.test(l))
    .slice(-3)
    .join(' ')

/** Waits between restarts of a tunnel that stopped by itself. */
const BACKOFF_MS = [2000, 5000, 15_000, 60_000]

export interface CloudflareDeps {
  /** Starts cloudflared; a stand-in in tests. */
  readonly spawn?: (args: string[]) => ChildProcess
  /** Whether Tomo answers at the address (remote.ts's x-tomo-server header). */
  readonly reaches?: (url: string) => Promise<boolean>
}

export const answersAsTomo = async (url: string): Promise<boolean> => {
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/api/ping`, { signal: AbortSignal.timeout(4000), redirect: 'manual' })
    return res.headers.get('x-tomo-server') === '1'
  } catch {
    return false
  }
}

const cloudflareDns = new Resolver({ timeout: 3000, tries: 2 })
cloudflareDns.setServers(['1.1.1.1', '1.0.0.1'])
const lookup: LookupFunction = (host, options, done) => {
  cloudflareDns.resolve4(host).then(
    (ips) => (options.all ? done(null, ips.map((address) => ({ address, family: 4 }))) : done(null, ips[0]!, 4)),
    (e: NodeJS.ErrnoException) =>
      // Not there yet: asked again shortly. Cloudflare's DNS out of reach (a network that allows only its own): the computer's.
      e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? done(e, '', 4) : dnsLookup(host, options, done)
  )
}

/** Whether Tomo answers at a new tunnel's address, by way of Cloudflare's DNS. */
export const answersThroughTunnel = (url: string) =>
  new Promise<boolean>((resolve) => {
    const req = request(new URL('api/ping', url.endsWith('/') ? url : `${url}/`), { timeout: 4000, lookup }, (res) => {
      res.resume()
      resolve(res.headers['x-tomo-server'] === '1')
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(false))
    req.end()
  })

export const makeCloudflare =
  (deps: CloudflareDeps = {}): MakeProvider =>
  (changed) => {
    const start = deps.spawn ?? ((args) => trackChild(spawn(tool('cloudflared'), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })))
    const reaches = deps.reaches ?? answersThroughTunnel
    let wanted = false
    let port = 0
    let child: ChildProcess | undefined
    let url: string | undefined
    let ready = false
    let output = ''
    let missing = false
    let failed: string | undefined
    /** The tunnel gave an address, and Tomo never answered there. */
    let silent = false
    let restarts = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const stop = () => {
      clearTimeout(timer)
      const c = child
      child = undefined
      url = undefined
      ready = false
      if (c && c.exitCode === null) c.kill()
    }

    /** Asks the new address until Tomo answers there, three minutes at most. */
    const confirm = async (c: ChildProcess, at: string) => {
      const until = Date.now() + 3 * 60_000
      while (child === c && Date.now() < until) {
        if (await reaches(at)) {
          if (child !== c) return
          ready = true
          restarts = 0
          return changed()
        }
        await new Promise((r) => setTimeout(r, 2000))
      }
      if (child !== c) return
      silent = true
      changed()
    }

    const launch = () => {
      stop()
      output = ''
      failed = undefined
      missing = false
      silent = false
      let c: ChildProcess
      try {
        c = start(tunnelArgs(port))
      } catch (e) {
        missing = true
        failed = String(e)
        return changed()
      }
      child = c
      const hear = (chunk: Buffer) => {
        output = (output + chunk.toString('utf8')).slice(-8000)
        const found = !url && tunnelUrl(output)
        if (found && child === c) {
          url = found
          changed()
          void confirm(c, found)
        }
      }
      c.stdout?.on('data', hear)
      c.stderr?.on('data', hear)
      c.on('error', (e: NodeJS.ErrnoException) => {
        if (child !== c) return
        child = undefined
        if (e.code === 'ENOENT') missing = true
        failed = e.message
        changed()
      })
      c.on('exit', () => {
        if (child !== c) return
        child = undefined
        url = undefined
        ready = false
        failed = lastLines(output) || 'cloudflared stopped.'
        changed()
        // It stopped by itself (the network went, Cloudflare dropped it): started again, less often each time.
        if (wanted && !missing) timer = setTimeout(launch, BACKOFF_MS[Math.min(restarts++, BACKOFF_MS.length - 1)])
      })
      changed()
    }

    const apply = async (config: RemoteConfig, env: ProviderEnv) => {
      const want = config.remoteCloudflare && env.listening
      const moved = env.port !== port
      wanted = want
      port = env.port
      if (!want) return stop()
      if (!child || moved) {
        restarts = 0
        launch()
      }
    }

    const report = async (env: ProviderEnv): Promise<ProviderReport> => {
      const command = `cloudflared ${tunnelArgs(env.port).join(' ')}`
      const base = { id: 'cloudflare' as const, on: wanted || child !== undefined, command, urls: [] }
      if (!wanted) return { ...base, on: false, state: 'off', note: 'Public: works from anywhere, no app on the phone. Anyone with the address reaches the pairing page; only the code lets them in.' }
      if (missing)
        return { ...base, state: 'unavailable', note: "cloudflared isn't installed here, or can't be found. Install it, then try again.", openUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/', openLabel: 'Get cloudflared', retry: 'Try again' }
      if (url && ready)
        return { ...base, state: 'ready', note: `Public at ${url}. Cloudflare carries the traffic. The address is new each time Tomo starts, so devices pair again then.`, urls: [{ url: `${url}/`, label: 'Cloudflare' }] }
      if (url && silent) return { ...base, state: 'error', note: `Cloudflare gave ${url}, but Tomo didn't answer there. Check this computer's firewall lets cloudflared out, then try again.`, retry: 'Try again' }
      if (url) return { ...base, state: 'starting', note: `Waiting for ${url} to answer. A new address takes a minute or two.` }
      if (child) return { ...base, state: 'starting', note: 'Starting a tunnel…' }
      if (failed) return { ...base, state: 'error', note: failed, retry: 'Try again' }
      return { ...base, state: 'starting', note: 'Waiting for Tomo to listen on its port.' }
    }

    return {
      id: 'cloudflare',
      name: 'Cloudflare',
      apply,
      report,
      retry: async (env) => {
        if (!wanted || !env.listening) return
        restarts = 0
        port = env.port
        launch()
      },
      close: async () => {
        wanted = false
        stop()
      },
      owns: (h) => h.endsWith('.trycloudflare.com')
    }
  }
