// The macOS adapter with stand-ins for the OS's tools (it has not run on a Mac here), and the
// process runner it shares with Linux, which runs anywhere.
import { describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { type MacTool, makeMacPlatform, pngSize } from '../../src/main/computer/platform/macos'
import { runProcess } from '../../src/main/computer/platform/proc'

const OWN_PID = 4242

/** A PNG's first 24 bytes, and the smallest JPEG `jpegSize` reads, of the given size. */
const pngHead = (width: number, height: number) => {
  const b = Buffer.alloc(24)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}
const jpeg = (width: number, height: number) => {
  const b = Buffer.alloc(24)
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08])
  b.writeUInt16BE(height, 7)
  b.writeUInt16BE(width, 9)
  return b
}

/**
 * Runs ui_elements' script as osascript would, against a window of `count` buttons, each of which
 * takes `costMs` to answer (on the script's own clock).
 */
const runUiScript = (script: string, ui: { count: number; costMs: number }) => {
  let clock = 0
  const button = (i: number) => ({
    role: () => {
      clock += ui.costMs
      return 'AXButton'
    },
    name: () => `Button ${i}`,
    description: () => '',
    title: () => '',
    position: () => [10, 30 * i],
    size: () => [80, 24],
    enabled: () => true
  })
  const win = { name: () => 'A big window', entireContents: () => Array.from({ length: ui.count }, (_, i) => button(i)) }
  const front = { name: () => 'Notes', unixId: () => 77, windows: [win] }
  const Application = () => ({ processes: { whose: () => [front] } })
  return new Function('Application', 'Date', `${script}; return run()`)(Application, { now: () => clock }) as string
}

/**
 * The tools a Mac has, faked: a 2880x1800 capture of a 1440x900 primary display, with `front` the
 * app in front. Every run is recorded.
 */
const mac = (front: { name: string; pid: number; title: string }) => {
  const runs: Array<{ cmd: string; args: string[]; script: string }> = []
  const state = { front, ui: { count: 3, costMs: 1 } }
  const run: MacTool = async (cmd, args, input) => {
    const script = input ?? ''
    runs.push({ cmd, args, script })
    if (cmd === 'screencapture') {
      writeFileSync(args.at(-1)!, pngHead(2880, 1800))
      return ''
    }
    if (cmd === 'sips') {
      const at = args.indexOf('--resampleWidth')
      const width = at < 0 ? 2880 : Number(args[at + 1])
      writeFileSync(args.at(-1)!, jpeg(width, Math.round((1800 * width) / 2880)))
      return ''
    }
    if (cmd !== 'osascript') throw new Error(`unexpected tool ${cmd}`)
    if (script.includes('NSScreen')) return JSON.stringify({ width: 1440, height: 900 })
    if (script.includes('entireContents')) return runUiScript(script, state.ui)
    if (script.includes('.activate()')) {
      state.front = { name: 'Notes', pid: 77, title: 'Shopping' }
      return 'null'
    }
    if (script.includes('frontmost: true')) return JSON.stringify(state.front)
    if (script.includes('CGWindowListCopyWindowInfo')) return JSON.stringify('Notes')
    return 'null'
  }
  return { p: makeMacPlatform({ ownerPid: OWN_PID, run }), runs, state }
}
const notes = { name: 'Notes', pid: 77, title: 'Shopping' }
const ownApp = { name: 'Tomo', pid: OWN_PID, title: 'Tomo' }

describe('macOS screenshots', () => {
  test('a PNG header gives the size; anything else is refused', () => {
    expect(pngSize(pngHead(2880, 1800))).toEqual({ width: 2880, height: 1800 })
    expect(() => pngSize(jpeg(10, 10))).toThrow('not a PNG')
    expect(() => pngSize(Buffer.alloc(8))).toThrow('not a PNG')
  })

  test('the whole display: captured as PNG, made a JPEG once at its final size, in four runs', async () => {
    const { p, runs } = mac(notes)
    const shot = await p.screenshot(1024)
    expect(shot).toMatchObject({ mime: 'image/jpeg', imageWidth: 1024, imageHeight: 640, screen: { x: 0, y: 0, width: 1440, height: 900 }, window: { title: 'Shopping', process: 'Notes' } })
    expect(Buffer.from(shot.data, 'base64').equals(jpeg(1024, 640))).toBe(true)
    // It was six: a JPEG capture, two size reads, a second JPEG encode, the display, the app in front.
    expect(runs.map((r) => r.cmd).sort()).toEqual(['osascript', 'osascript', 'screencapture', 'sips'])
    const capture = runs.find((r) => r.cmd === 'screencapture')!.args
    expect(capture.slice(0, 5)).toEqual(['-x', '-C', '-m', '-t', 'png'])
    const sips = runs.find((r) => r.cmd === 'sips')!.args
    expect(sips.slice(0, 5)).toEqual(['-s', 'format', 'jpeg', '--resampleWidth', '1024'])
    expect(sips.at(-2)).toBe('--out')
    expect(sips.at(-1)!.endsWith('shot.jpg')).toBe(true)
    // The frame is the primary display's (the one -m captures), not the one with keyboard focus.
    const display = runs.find((r) => r.script.includes('NSScreen'))!.script
    expect(display).toContain('NSScreen.screens.objectAtIndex(0)')
    expect(display).not.toContain('mainScreen')
  })

  test('a region, and an image that already fits, are converted without resizing', async () => {
    const { p, runs } = mac(notes)
    const shot = await p.screenshot(4000, { region: { x: 10.4, y: 20, width: 300, height: 200 } })
    expect(shot.screen).toEqual({ x: 10.4, y: 20, width: 300, height: 200 })
    expect(shot.imageWidth).toBe(2880)
    // No display read for a region: three runs.
    expect(runs.map((r) => r.cmd).sort()).toEqual(['osascript', 'screencapture', 'sips'])
    expect(runs.find((r) => r.cmd === 'screencapture')!.args).toContain('-R10,20,300,200')
    expect(runs.find((r) => r.cmd === 'sips')!.args).not.toContain('--resampleWidth')
  })

  test('maxHeight shrinks it further', async () => {
    const { p } = mac(notes)
    const shot = await p.screenshot(2000, { maxHeight: 450 })
    expect(shot).toMatchObject({ imageWidth: 720, imageHeight: 450 })
  })
})

describe('macOS focus', () => {
  test('with another app in front already, giving focus back asks once', async () => {
    const { p, runs } = mac(notes)
    expect(await p.restoreFocus()).toEqual({ title: 'Shopping', process: 'Notes' })
    expect(runs).toHaveLength(1)
  })

  test('with the app itself in front, the remembered app is activated and read again', async () => {
    const { p, runs, state } = mac(ownApp)
    // Nothing remembered yet: nothing to go back to, and it says so in one run.
    expect(await p.restoreFocus()).toEqual({ title: 'Tomo', process: 'Tomo' })
    expect(runs).toHaveLength(1)
    expect((await p.remember()).process).toBe('Notes')
    runs.length = 0
    expect(await p.restoreFocus()).toEqual({ title: 'Shopping', process: 'Notes' })
    expect(runs.map((r) => (r.script.includes('.activate()') ? 'activate' : 'front'))).toEqual(['front', 'activate', 'front'])
    expect(state.front.name).toBe('Notes')
  })
})

describe('macOS control lists', () => {
  test('a quick window is listed whole, up to the number asked for', async () => {
    const { p, state } = mac(notes)
    state.ui = { count: 10, costMs: 1 }
    const all = await p.uiTree(50)
    expect(all.elements).toHaveLength(10)
    expect(all.truncated).toBeUndefined()
    expect(all.elements[1]).toMatchObject({ type: 'Button', name: 'Button 1', x: 10, y: 30, width: 80, height: 24 })
    const some = await p.uiTree(4)
    expect(some.elements).toHaveLength(4)
    expect(some.truncated).toBe(true)
    // Ids are never reused from one list to the next.
    expect(some.elements[0]!.id).toBe(all.elements.at(-1)!.id + 1)
  })

  test('a slow window gives the controls read within the time budget, marked as cut short', async () => {
    const { p, state } = mac(notes)
    // A second an element: it used to read all 400 and run into the 20 s kill, an error with no list.
    state.ui = { count: 400, costMs: 1000 }
    const r = await p.uiTree(200)
    expect(r.elements.map((e) => e.name)).toEqual(['Button 0', 'Button 1', 'Button 2'])
    expect(r.truncated).toBe(true)
  })
})

describe('the tool runner (macOS and Linux)', () => {
  const me = process.execPath
  const opts = { timeoutMs: 5000, kill: ['SIGKILL'] as const, graceMs: 200 }

  test('what a tool printed, its exit code, and its stderr', async () => {
    const ok = await runProcess(me, ['-e', "console.log('hello'); console.error('careful')"], opts)
    expect({ out: ok.out.toString().trim(), err: ok.err.trim(), code: ok.code, timedOut: ok.timedOut }).toEqual({ out: 'hello', err: 'careful', code: 0, timedOut: false })
    const bad = await runProcess(me, ['-e', 'process.exit(3)'], opts)
    expect(bad).toMatchObject({ code: 3, timedOut: false })
  })

  test('its input, and the processes it tells of', async () => {
    const seen: string[] = []
    const r = await runProcess(me, ['-e', "process.stdin.on('data', (d) => process.stdout.write(String(d).toUpperCase()))"], {
      ...opts,
      input: 'typed in',
      started: (p) => void seen.push(`started ${typeof p.pid}`),
      ended: () => void seen.push('ended')
    })
    expect(r.out.toString()).toBe('TYPED IN')
    expect(seen).toEqual(['started number', 'ended'])
  })

  test('a tool that never finishes is signalled and the call ends, with what it printed so far', async () => {
    const signals: string[] = []
    const t0 = Date.now()
    const r = await runProcess(me, ['-e', "console.log('partial'); setInterval(() => {}, 1000)"], {
      timeoutMs: 400,
      kill: ['SIGTERM', 'SIGKILL'],
      graceMs: 300,
      started: (p) => {
        const kill = p.kill.bind(p)
        p.kill = (s) => (signals.push(String(s)), kill(s))
      }
    })
    expect(r.timedOut).toBe(true)
    expect(r.out.toString().trim()).toBe('partial')
    expect(signals[0]).toBe('SIGTERM')
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  test('a killed tool whose child still holds its output does not hold the call', async () => {
    // The child inherits the pipes and lives 3 s; 'close' waits for it, the call doesn't.
    const script = "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000)"
    const t0 = Date.now()
    const r = await runProcess(me, ['-e', script], { timeoutMs: 400, kill: ['SIGKILL'], graceMs: 300 })
    expect(r).toMatchObject({ timedOut: true, code: null })
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  test('a tool that is not there fails to start', async () => {
    const e = await runProcess('no-such-tool-anywhere', [], opts).then(
      () => null,
      (e: NodeJS.ErrnoException) => e
    )
    expect(e?.code).toBe('ENOENT')
  })
})
