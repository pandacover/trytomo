import { expect, test } from 'bun:test'
import { connect, spawnPill } from '../src/main/pill/cli'
import type { Recognize } from '../src/main/pill/voice'

// Exercise the production channel in both directions without a desktop or account.
async function fixture(script: string, recognize?: Recognize) {
  const child = spawnPill(process.execPath, ['--no-env-file', '-e', `
    process.on('disconnect', () => process.exit(0))
    setTimeout(() => process.exit(1), 3000)
    ${script}
  `])
  await connect(child, recognize, new AbortController().signal, recognize ? 'F8' : '',
    () => { throw new Error('Unexpected task') })
  expect(child.exitCode).toBe(0)
}

test('Windows startup CRLF and closed stdin do not interfere with typing or shutdown', async () => {
  await fixture(`
    process.stdout.write('\\r\\n')
    process.stdin.on('end', () => process.send({ action: 'ready' })).resume()
    process.on('message', ({ state, command, id }) => {
      if (state?.phase === 'idle' && state.shortcut === '' && !state.editing)
        process.send({ action: 'edit' })
      if (command === 'focus') process.send({ id, ok: true })
      if (state?.editing && !state.transcript) process.send({ action: 'draft', text: 'test draft' })
      if (state?.transcript === 'test draft') process.send({ action: 'quit' })
    })
  `)
})

test('malformed IPC fails closed even if ready follows, without echoing the payload', async () => {
  await expect(fixture(`
    process.send({ action: 'ready', text: 'private' })
    process.send({ action: 'ready' })
  `)).rejects.toThrow(new Error('Invalid response from the pill. Check that the GUI and host versions match.'))
})

test('an early quit cannot be mistaken for a successful launch', async () => {
  await expect(fixture("process.send({ action: 'quit' })")).rejects.toThrow('closed before startup completed')
})

test('early Electron exit identifies the startup stage and exit code', async () => {
  await expect(fixture('process.exit(7)')).rejects.toThrow('before the pill was ready (exit 7)')
})

test('voice frames and release reach the recognizer through JSON IPC', async () => {
  const events: string[] = []
  await fixture(`
    process.send({ action: 'ready' })
    process.send({ action: 'down', text: '123' })
    process.on('message', ({ capture, token }) => {
      if (capture === 'start') {
        process.send({ action: 'pcm', token, data: 'AQA=' })
        process.send({ action: 'up' })
      }
      if (capture === 'end') {
        process.send({ action: 'drained', token })
        process.send({ action: 'quit' })
      }
    })
  `, () => ({
    audio(frame) { events.push('audio ' + frame.length) },
    end() { events.push('end') },
    cancel() { events.push('cancel') }
  }))
  expect(events).toEqual(['audio 2', 'end', 'cancel'])
})
