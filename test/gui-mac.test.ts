import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { runSwift, section } from './mac-field-provider'

test.skipIf(!Bun.which('swift'))('Mac voice shortcut edges and cancellation without desktop access', () => {
  const script = fileURLToPath(new URL('../gui/mac.swift', import.meta.url))
  const args = ['-swift-version', '5', script]
  if (process.platform === 'darwin') args.push('--self-test')
  const result = spawnSync('swift', args, { encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  expect(result.stdout.trim()).toBe('verified')
}, 95_000)

// Compile both event consumers against the same fake hardware and clock.
// No event taps, app lookup, microphone or screen capture.
test.skipIf(!Bun.which('swift'))('only an uninterrupted physical hold matches a Mac takeover', () => {
  const source = readFileSync(new URL('../gui/mac.swift', import.meta.url), 'utf8')
  const result = runSwift(`
${source.slice(0, source.indexOf('func selfTest()'))}
let pillPID: Int? = 33
enum CGEventType { case keyDown, keyUp, flagsChanged, mouseMoved, tapDisabledByUserInput, tapDisabledByTimeout }
enum Field { case eventSourceUnixProcessID, eventSourceUserData, keyboardEventAutorepeat, keyboardEventKeycode }
struct Flags: OptionSet {
    let rawValue: Int
    static let maskControl = Flags(rawValue: 1)
    static let maskAlternate = Flags(rawValue: 2)
}
struct CGEvent {
    let timestamp: UInt64
    var flags: Flags = []
    var key: Int64 = 0
    var source: Int64 = 0
    func getIntegerValueField(_ field: Field) -> Int64 {
        field == .keyboardEventKeycode ? key : field == .eventSourceUnixProcessID ? source : 0
    }
}
typealias CGKeyCode = Int
var held: Set<Int> = []
enum CGEventSource {
    case hidSystemState
    static func keyState(_ state: CGEventSource, key: Int) -> Bool { held.contains(key) }
}
func heldKeys() -> Set<Int> { held }
func mouseDown() -> Bool { false }
var messages: [[String:String]] = []
func send(_ message: [String:String]) { messages.append(message) }
${source.slice(source.indexOf('func emit('), source.indexOf('// Sample physical'))}
${section('func shortcutEdge(', 'func monitor()')}
typealias CFMachPort = Int
var invalidated = false
func CFMachPortInvalidate(_ port: CFMachPort) { invalidated = true }
${source.slice(source.indexOf('var gesture ='), source.indexOf('func installTap()'))}
let ctrl = CGEvent(timestamp: 1001, flags: .maskControl, key: 59)
let option = CGEvent(timestamp: 1200, flags: [.maskControl, .maskAlternate], key: 58)
let movement = CGEvent(timestamp: 1199)
watchMouse = true
_ = handle(.mouseMoved, CGEvent(timestamp: 1198, source: 20))
precondition(watchMouse && messages.isEmpty)
_ = handle(.mouseMoved, movement)
_ = handle(.mouseMoved, movement)
precondition(!watchMouse && messages.count == 1 && messages.last?["event"] == "mouse")
let takeover = shortcutEdge(.flagsChanged, ctrl)!
for interrupted in [false, true] {
    held = [59]
    _ = handle(.flagsChanged, ctrl)
    if interrupted { _ = handle(.mouseMoved, movement) }
    held = [58, 59]
    _ = handle(.flagsChanged, option)
    precondition(messages.last?["event"] == "down")
    precondition(messages.last?["shortcut"] == (interrupted ? nil : takeover))
    held = [58]
    _ = handle(.flagsChanged, CGEvent(timestamp: 1300, flags: .maskAlternate, key: 59))
    precondition(messages.last?["event"] == "up")
    _ = handle(.mouseMoved, movement)
    precondition(messages.last?["event"] == "cancel")
    gesture.done()
    _ = gesture.clear()
}
held = [100]
gesture = Shortcut(f8: true)
let injected = CGEvent(timestamp: 1400, key: 100, source: 20)
precondition(shortcutEdge(.keyDown, injected) == nil && !handle(.keyDown, injected))
precondition(!gesture.pending)
let f8 = CGEvent(timestamp: 1500, key: 100)
precondition(handle(.keyDown, f8) && messages.last?["shortcut"] == shortcutEdge(.keyDown, f8))
held = []
precondition(handle(.keyUp, f8) && messages.last?["event"] == "up")
precondition(handle(.keyDown, CGEvent(timestamp: 1600, key: 53)) && messages.last?["event"] == "cancel")
tap = 1
disableVoice()
precondition(invalidated && tap == nil && !gesture.pending && consumed.isEmpty)
print("verified")
`)
  expect(result).toBe('verified')
}, 95_000)
