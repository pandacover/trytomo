import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { Effect } from 'effect'
import { computerAccount, ensureLogin, type ComputerAuth } from './auth'
import { createDiagnostics, diagnosticsRoot } from './diagnostics'
import { COMPUTER_EFFORT, COMPUTER_MODEL, runComputer } from './run'
import { openMac } from './macos'
import { desktopPlatform, type DesktopPlatform } from './desktop'
import { openWindows } from './windows'

// Don't interpret model output as terminal control sequences.
const printable = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2), allowPositionals: true,
    options: {
      windows: { type: 'boolean' }, help: { type: 'boolean' },
      'no-diagnostics': { type: 'boolean' }, login: { type: 'boolean' }, logout: { type: 'boolean' }, 'api-key': { type: 'boolean' }
    }
  })
  if (values.help) {
    console.log(`Usage: bun run computer [--api-key] [--no-diagnostics] [instruction]
       bun run computer --login | --logout

Run on macOS 14+ with Xcode Command Line Tools, or Windows (including WSL) with Windows PowerShell.
ChatGPT sign-in is the default. Only --api-key uses OPENAI_API_KEY.
Local logs include the instruction, replies and screenshots. Use --no-diagnostics to disable them.
Computer use defaults to ${COMPUTER_MODEL} with ${COMPUTER_EFFORT} reasoning. Set TOMO_MODEL to override the model. Desktop consent is required for each run.`)
    return
  }
  const platform = desktopPlatform()
  if (values.windows && platform !== 'windows') throw new Error('--windows requires a Windows desktop.')
  if (platform === 'windows' && !Bun.which('powershell.exe'))
    throw new Error('Windows PowerShell (powershell.exe) is required.')
  if ((values.login || values.logout) && process.argv.length !== 3)
    throw new Error('Run --login or --logout on its own.')
  if (!process.stdin.isTTY) throw new Error('Use an interactive terminal to run Tomo.')
  const controller = new AbortController()
  const stop = () => controller.abort(new Error('Stopped.'))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    let auth: ComputerAuth
    if (values['api-key']) {
      const key = process.env.OPENAI_API_KEY?.trim()
      if (!key) throw new Error('Set OPENAI_API_KEY or omit --api-key to use ChatGPT.')
      auth = { kind: 'apiKey', key }
    } else {
      const account = await computerAccount()
      if (values.logout) {
        await Effect.runPromise(account.signOut)
        console.log('Signed out of ChatGPT in the Tomo terminal runner.')
        return
      }
      await ensureLogin(account, controller.signal, values.login)
      controller.signal.throwIfAborted()
      console.log('Signed in with ChatGPT.')
      if (values.login) return
      auth = { kind: 'login', account }
    }
    await instructionPrompt(positionals.join(' ').trim(), auth, platform, controller.signal, !values['no-diagnostics'])
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

async function instructionPrompt(input: string, auth: ComputerAuth, platform: DesktopPlatform, signal: AbortSignal, diagnosticsEnabled: boolean) {
  const instruction = input || prompt('What should Tomo do?')?.trim()
  if (!instruction) return
  const model = process.env.TOMO_MODEL?.trim() || COMPUTER_MODEL
  console.log(`Tomo will send your instruction and screenshots of the ${platform === 'macos' ? 'macOS' : 'Windows'} primary monitor to OpenAI (${model}, ${COMPUTER_EFFORT} reasoning, ${auth.kind === 'login' ? 'ChatGPT' : 'API key'}).
Tomo takes a screenshot after each input or batch and whenever the model asks to look.
Tomo can check named fields locally and send comparison results.
Input can affect ANY focused app and replace text in an unfocused field of the front window. Use a disposable desktop with no sensitive content.
Move the mouse or press a key to take over. Ctrl+C in this terminal stops the run.`)
  if (diagnosticsEnabled) console.log(`Local diagnostics save your instruction, model replies, tool activity and screenshots in ${diagnosticsRoot()} until deleted. Use --no-diagnostics to disable.`)
  const consent = prompt('For this instruction, type "allow" for observation and input, or "look" for observation only (screenshots and field checks).')?.trim()
  if (consent !== 'allow' && consent !== 'look') {
    console.log('Cancelled.')
    return
  }
  const sessionsDir = await mkdtemp(join(tmpdir(), 'tomo-computer-'))
  try {
    console.log('Focus the target app now. Starting in 5 seconds…')
    await delay(5000, undefined, { signal })
    const diagnostics = diagnosticsEnabled ? await createDiagnostics(platform).catch(() => {
      console.warn('Cannot create the diagnostics directory. Continuing without logging.')
      return undefined
    }) : undefined
    if (diagnostics) console.log(`Diagnostics saved in ${diagnostics.directory}`)
    console.log('Tomo is running.')
    await runComputer({
      instruction, auth, model, sessionsDir, diagnostics,
      open: platform === 'macos' ? stop => openMac(stop, consent === 'allow') : openWindows,
      signal: AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]),
      permissions: { screenshots: true, input: consent === 'allow' },
      onAction: kind => console.log(`\n[${kind}]`),
      onText: delta => process.stdout.write(printable(delta))
    })
    console.log('\nReply ended. Check the result in the app.')
  } finally {
    await rm(sessionsDir, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(printable(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
})
