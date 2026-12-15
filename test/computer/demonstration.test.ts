import { afterEach, describe, expect, test } from 'bun:test'
import { STOPPED_TEXT, type ComputerUseApi } from '../../src/main/computer'
import { disposeAll, harness, textOf, until } from './fakes'

afterEach(disposeAll)

// The recording session releases the computer synchronously when asked to stop.
const record = (cu: ComputerUseApi) => {
  let stops = 0
  const release = cu.demonstrate(() => {
    stops++
    release!()
  })
  expect(release).toBeFunction()
  return { release: release!, stops: () => stops }
}

describe('skill demonstrations', () => {
  test('recording blocks a second recorder, tool permissions and direct MCP calls until release', async () => {
    const h = await harness()
    const session = record(h.cu)
    expect(h.cu.demonstrate(() => {})).toBeNull()
    const r = await h.reply()
    expect(await r.tool('press_keys', { combo: 'a' })).toMatchObject({ denied: expect.stringContaining('demonstration') })
    expect(textOf(await r.rawTool('press_keys', { combo: 'a' }))).toContain('demonstration')
    expect(textOf(await r.rawTool('look_at_screen'))).toContain('demonstration')
    expect(h.calls).not.toContain('keys a')
    expect(h.overlay.protect).toEqual([])
    session.release()
    expect(h.overlay.stopKey.at(-1)).toBe(true)
    expect(textOf(await r.tool('press_keys', { combo: 'b' }))).toStartWith('Pressed.')
    expect(h.calls).toContain('keys b')
    await r.mod.end!()
    expect(h.overlay.stopKey.at(-1)).toBe(false)
  })

  test('recording waits for the reply holding the computer to end', async () => {
    const h = await harness()
    const r = await h.reply()
    await r.tool('look_at_screen')
    expect(h.cu.demonstrate(() => {})).toBeNull()
    await r.mod.end!()
    record(h.cu).release()
  })

  test('an approval from another tool also prevents recording', async () => {
    const h = await harness()
    const approval = h.run(h.cu.ask({ sessionId: 's', messageId: 'm' }, 'Submit form', 'example.com'))
    await until(() => h.cu.waiting()?.kind === 'approval')
    expect(h.cu.demonstrate(() => {})).toBeNull()
    await h.run(h.cu.approve(h.cu.waiting()!.id, false))
    expect(await approval).toBe(false)
    record(h.cu).release()
  })

  test('Stop ends recording once and keeps queued input stopped', async () => {
    const h = await harness()
    const r = await h.reply()
    const session = record(h.cu)
    await h.run(h.cu.stop)
    await h.run(h.cu.stop)
    expect(session.stops()).toBe(1)
    expect(await r.tool('press_keys', { combo: 'a' })).toEqual({ denied: STOPPED_TEXT })
    expect(h.calls).not.toContain('keys a')
    await r.mod.end!()
  })

  test('the Stop shortcut stays registered for the entire recording, even after the last reply ends', async () => {
    const h = await harness()
    const session = record(h.cu)
    expect(h.overlay.stopKey).toEqual([true])
    const r = await h.reply()
    await r.mod.end!()
    expect(h.overlay.stopKey).toEqual([true])
    h.overlay.pressStopKey()
    await until(() => session.stops() === 1)
    expect(h.overlay.stopKey).toEqual([true, false])
  })

  test('Point ends recording and prevents another session until Point closes', async () => {
    const h = await harness()
    const session = record(h.cu)
    h.cu.pointing(true)
    expect(session.stops()).toBe(1)
    expect(h.cu.demonstrate(() => {})).toBeNull()
    h.cu.pointing(false)
    const next = record(h.cu)
    session.release()
    expect(h.cu.demonstrate(() => {})).toBeNull()
    next.release()
  })
})
