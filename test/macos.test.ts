import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { runSwift, section, syntheticAX } from './mac-field-provider'
import { fileURLToPath } from 'node:url'
import { verification } from '../src/main/computer/desktop'
import { openNative } from '../src/main/computer/native'
import { planPath } from '../src/main/computer/paths'

test.skipIf(process.platform !== 'darwin')('native macOS helper self-test requires no desktop permissions', () => {
  const script = fileURLToPath(new URL('../src/main/computer/macos.swift', import.meta.url))
  const result = spawnSync('/usr/bin/swift', ['-swift-version', '5', script, '--self-test'],
    { encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  expect(JSON.parse(result.stdout)).toEqual({ verified: true })
}, 95_000)

test.skipIf(process.platform !== 'darwin')('the Mac click check compares clipped pixels and rechecks geometry after capture', () => {
  const output = runSwift(`
import Foundation
import CoreGraphics
func image(_ x: Int, _ y: Int) -> CGImage {
    var bytes = [UInt8](repeating: 255, count: 20 * 16 * 4)
    bytes[(20 * y + x) * 4] = 0
    return CGImage(width: 20, height: 16, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 80,
                   space: CGColorSpaceCreateDeviceRGB(),
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                   provider: CGDataProvider(data: Data(bytes) as CFData)!, decode: nil,
                   shouldInterpolate: false, intent: .defaultIntent)!
}
enum Change: Error { case window, display }
var change: Change?
var captured = false
struct Frame {
    func point(_ x: Int, _ y: Int) throws -> CGPoint {
        if captured && change == .display { throw Change.display }
        return .zero
    }
    func checkWindow() throws { if captured && change == .window { throw Change.window } }
}
func checkStop() {}
func capture(_ frame: Frame) -> CGImage {
    captured = true
    return image(19, 15)
}
${section('func clickPatch(', '// Field queries')}
if #available(macOS 14.0, *) {
    let screen = image(19, 15)
    precondition(clickPatch(screen, x: 0, y: 0)?.count == 4 * 4 * 4)
    precondition(clickPatch(screen, x: 19, y: 15)?.count == 5 * 5 * 4)
    func matches(_ x: Int, _ y: Int) -> Bool? {
        captured = false
        return try? checkClick(Frame(), image(x, y), x: 8, y: 5)
    }
    precondition(matches(4, 1) == false && matches(11, 8) == false)
    precondition(matches(3, 1) == true && matches(11, 9) == true)
    change = .window
    precondition(matches(19, 15) == nil)
    change = .display
    precondition(matches(19, 15) == nil)
    print("ok")
}
`)
  expect(output).toBe('ok')
}, 95_000)

test('native click checks send only proposed coordinates and require an explicit match', async () => {
  const helper = `
    import { createInterface } from 'node:readline'
    let reference = false
    createInterface({ input: process.stdin }).on('line', line => {
      const a = JSON.parse(line)
      if (a.input) return console.log('{"ready":true}')
      if (a.kind === 'look_at_screen') {
        reference = a.checkClicks === true
        return console.log('{"frame":{"width":80,"height":60,"mimeType":"image/jpeg","data":"YWJj"}}')
      }
      if (a.kind !== 'check_click' || Object.keys(a).length !== 3) return console.log('{"error":"Unexpected command"}')
      console.log(JSON.stringify({matches: reference && a.x === 10 && a.y === 25}))
    })`
  const signal = new AbortController().signal
  const desktop = await openNative('macos', process.execPath, ['-e', helper], '{"input":true}', () => {})
  try {
    await desktop.perform({ kind: 'look_at_screen' }, signal)
    expect(await desktop.checkClick!(10, 25, signal)).toBeFalse()
    await desktop.perform({ kind: 'look_at_screen', checkClicks: true }, signal)
    expect(await desktop.checkClick!(10, 25, signal)).toBeTrue()
    expect(await desktop.checkClick!(25, 10, signal)).toBeFalse()
  } finally {
    await desktop.close()
  }
}, 15_000)

test('the Mac helper protocol carries frames and verification and interrupts on takeover', async () => {
  const helper = `
    import { createInterface } from 'node:readline'
    createInterface({ input: process.stdin }).on('line', line => {
      const action = JSON.parse(line)
      if (action.input === true) console.log('{"ready":true}')
      else if (action.kind === 'look_at_screen') console.log('{"frame":{"width":720,"height":480,"mimeType":"image/jpeg","data":"YWJj"}}')
      else if (action.kind === 'verify') console.log('{"verification":{"verified":false,"outcome":"contradicted","reason":"password"}}')
      else console.log('{"takeover":true}')
    })`
  const controller = new AbortController()
  const desktop = await openNative('macos', process.execPath, ['-e', helper], '{"input":true}', () => controller.abort())
  try {
    expect(desktop.platform).toBe('macos')
    expect(await desktop.perform({ kind: 'look_at_screen' }, controller.signal)).toMatchObject({ width: 720, height: 480 })
    expect(await desktop.verify!({ focus: 'Search' }, controller.signal)).toEqual({ verified: false, outcome: 'contradicted', reason: 'password' })
    const result = await desktop.perform({ kind: 'press_keys', keys: ['cmd', 'space'] }, controller.signal).catch(error => error)
    expect(result).toBe(controller.signal.reason)
    expect(controller.signal.aborted).toBe(true)
  } finally {
    await desktop.close()
  }
}, 15_000)

test('native stroke protocol requires explicit preflight and sends only one drag per input command', async () => {
  const helper = `
    import { createInterface } from 'node:readline'
    let checked = false, delivered = 0
    createInterface({ input: process.stdin }).on('line', line => {
      const a = JSON.parse(line)
      if (a.input) return console.log('{"ready":true}')
      if (a.kind === 'preflight_strokes' && a.paths.length === 3 && !a.reportRelease) {
        console.log(JSON.stringify({preflighted:checked}))
        checked = true
      } else if (a.kind === 'pointer_path' && a.mode === 'drag' && a.paths.length === 1 &&
                 a.reportRelease && a.stroke === ['first','next','last'][delivered] &&
                 a.baseline === (delivered < 2 ? 'same' : undefined) &&
                 a.paths[0].points[0].y === ++delivered) {
        console.log('{"released":true}')
        console.log('{}')
      } else console.log('{"error":"Unexpected command"}')
    })`
  const signal = new AbortController().signal
  const desktop = await openNative('macos', process.execPath, ['-e', helper], '{"input":true}', () => {})
  try {
    const releases: string[] = []
    desktop.onDragRelease!(outcome => releases.push(outcome))
    const strokes = [1, 2, 3].map(y => planPath({
      kind: 'pointer_path', mode: 'drag', paths: [{ points: [[1, y], [5, y]] }]
    }, { width: 10, height: 10 }))
    // Await the pipe directly so Windows Bun can deliver the negative acknowledgement.
    const failure = await desktop.preflightStrokes!(strokes, signal).catch(error => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toBe('Could not confirm the drawing target.')
    await desktop.preflightStrokes!(strokes, signal)
    expect(releases).toHaveLength(0)
    for (const [i, position] of (['first', 'next', 'last'] as const).entries()) {
      await desktop.perform(strokes[i]!, signal, position === 'last' ? undefined : 'same', position)
      expect(releases).toHaveLength(i + 1)
    }
  } finally {
    await desktop.close()
  }
}, 15_000)

// Compile the shipped AX verifier against synthetic system-wide focus, window
// and process metadata. No AppKit, Accessibility or event-posting APIs are linked.
test.skipIf(!Bun.which('swift'))('AX resolves overlays, verifies exact and semantic checks and binds the input target', () => {
  const fixture = syntheticAX + `
var pid: pid_t = 1
var field = 10
var window: Int? = 20
var front = 20
var properties: Object = ["AXEnabled": true, "AXFocused": true, "AXRole": "AXTextField",
                          "AXTitle": "Private name", "AXValue": "Private text"]
var writable: Bool? = true
var reads = 0
var timedOut: String?
var unsupported: String?
var switchOnRead = false
func AXUIElementGetPid(_ element: Int, _ result: inout pid_t) -> AXError {
    result = pid
    return .success
}
struct NSRunningApplication {
    let localizedName: String?
    init?(processIdentifier: pid_t) {
        localizedName = [1: "Private editor", 2: "Private search"][Int(processIdentifier)]
    }
}
func AXUIElementCopyAttributeValue(_ node: Int, _ key: String, _ value: inout Any?) -> AXError {
    if timedOut == key { return .cannotComplete }
    if unsupported == key { return .attributeUnsupported }
    switch (node, key) {
    case (0, "AXFocusedUIElement"): value = field
    case (0, "AXFocusedApplication"): value = 1
    case (1, "AXFocusedWindow"): value = front
    case (field, "AXWindow"): value = window
    case (field, _):
        if key == "AXValue" { reads += 1 }
        if key == "AXRole" && switchOnRead { field += 1 }
        value = properties[key]
    case (_, "AXTitle"): value = "Private title"
    default: return .attributeUnsupported
    }
    return value == nil ? .noValue : .success
}
func AXUIElementIsAttributeSettable(_ node: Int, _ key: String, _ value: inout DarwinBoolean) -> AXError {
    precondition(node == field && key == "AXValue")
    guard let writable = writable else { return .attributeUnsupported }
    value = ObjCBool(writable)
    return .success
}
var typed = ""
var changeOnType = false
func checkStop(_ delay: Double) throws {}
func key(_ code: Int, _ flags: [Int], _ value: String = "") throws {
    typed += value
    if changeOnType { field += 1 }
}
${section('func typeText(', '// One serial worker')}
let verifier = Verifier()
func check(_ json: String, _ reason: String, _ outcome: String = "contradicted",
           stage: String? = nil, detail: String? = nil, baseline: (String, String)? = nil) throws {
    let expected = try JSONDecoder().decode(Expectation.self, from: Data(json.utf8))
    let result = verifier.verify(expected)["verification"] as! Object
    precondition(result["reason"] as? String == reason && result["outcome"] as? String == outcome, "Unexpected result: \\(result)")
    precondition(result["verified"] as? Bool == (outcome == "confirmed"))
    if let stage = stage {
        precondition(result["stage"] as? String == stage && result["detail"] as? String == detail)
    }
    if let baseline = baseline {
        precondition(result["baselineStage"] as? String == baseline.0 && result["baselineDetail"] as? String == baseline.1)
    }
    print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
}
let overlay = #"{"mode":"transition","application":"Private search","role":"text_field","editable":true,"focused":true}"#
let exact = #"{"focus":"Private name","value":"Private text"}"#
do {
    _ = try verifier.beforeInput(baseline: "same", stroke: "first", frameWindow: 21)
    preconditionFailure("Baseline did not match the screenshot")
} catch is Failure {}
_ = try verifier.beforeInput(baseline: "same", stroke: "first", frameWindow: 20)
try check(#"{"mode":"same","focused":true}"#, "matched", "confirmed")
_ = try verifier.beforeInput(baseline: nil, stroke: "last", frameWindow: 20)
do {
    _ = try verifier.beforeInput(baseline: nil, stroke: "last", frameWindow: 20)
    preconditionFailure("Reused a consumed drawing verification")
} catch is Failure {}
try check(overlay, "unavailable", "unknown")
window = nil
_ = try verifier.beforeInput(baseline: "same")
window = 20
try check(#"{"mode":"same","role":"text_field"}"#, "unavailable", "unknown",
          stage: "baseline_window", detail: "missing", baseline: ("focus_window", "missing"))
window = 21
_ = try verifier.beforeInput(baseline: "same")
window = 20
try check(exact, "window_changed", stage: "same_window", detail: "changed")
_ = try verifier.beforeInput(baseline: "transition")
unsupported = "AXFocusedUIElement"
try check(overlay, "unavailable", "unknown", stage: "focused_element", detail: "unsupported")
unsupported = nil
pid = 0
try check(overlay, "unavailable", "unknown", stage: "process_id", detail: "invalid")
pid = 1
timedOut = "AXWindow"
try check(overlay, "timeout", "unknown", stage: "focus_window", detail: "timeout")
timedOut = nil
unsupported = "AXWindow"
try check(exact, "unavailable", "unknown", stage: "focus_window", detail: "unsupported")
unsupported = nil
try check(#"{"mode":"transition","role":"text_field"}"#, "missing_check", "unknown")
try check(#"{"mode":"transition","application":"Private editor"}"#, "unchanged", stage: "transition", detail: "unchanged")
field = 11
try check(overlay, "application_mismatch")
pid = 3
try check(overlay, "unavailable", "unknown", stage: "application", detail: "missing")
pid = 2
window = nil
try check(#"{"mode":"transition","window":"Private title"}"#, "unavailable", "unknown", stage: "focus_window", detail: "missing")
try check(exact, "unavailable", "unknown", stage: "focus_window", detail: "missing")
properties["AXRole"] = "AXButton"
try check(overlay, "role_mismatch")
properties["AXRole"] = "AXCustom"
try check(overlay, "unavailable", "unknown", stage: "role", detail: "unsupported")
properties["AXRole"] = "AXTextField"
writable = nil
try check(overlay, "unavailable", "unknown", stage: "editable", detail: "unsupported")
writable = false
try check(overlay, "editable_mismatch")
writable = true
try check(overlay, "matched", "confirmed")
let bound = try verifier.beforeInput(baseline: "same")
precondition(bound?.field == 11 && bound?.window == nil)
try typeText("abc", window: nil, verified: bound)
properties["AXSubrole"] = "AXSecureTextField"
do {
    try typeText("unsafe", window: nil, verified: bound)
    preconditionFailure("Typed into protected input")
} catch is Failure {}
properties["AXSubrole"] = nil
changeOnType = true
do {
    try typeText("xyz", window: nil, verified: bound)
    preconditionFailure("Lost control while typing")
} catch is Failure {}
precondition(typed == "abcx")
pid = 1
window = 20
_ = try verifier.beforeInput(baseline: "same")
try check(#"{"focus":"Private nam"}"#, "focus_mismatch", stage: "focus_name", detail: "mismatch")
try check(#"{"window":"Private titl"}"#, "window_mismatch")
try check(#"{"value":"Private text"}"#, "missing_check", "unknown")
try check(#"{"enabled":false}"#, "enabled_mismatch")
try check(#"{"focused":false}"#, "focused_mismatch")
try check(#"{"selected":false}"#, "unavailable", "unknown", stage: "selected", detail: "missing")
properties["AXSelected"] = true
try check(#"{"selected":false}"#, "selected_mismatch")
try check(#"{"selected":true,"enabled":true}"#, "matched", "confirmed")
properties["AXEnabled"] = false
do {
    _ = try verifier.beforeInput(baseline: "same")
    preconditionFailure("Disabled after verification")
} catch is Failure {}
try check(exact, "disabled")
properties["AXEnabled"] = true
properties["AXFocused"] = false
try check(exact, "no_keyboard_focus")
properties["AXFocused"] = true
properties["AXSubrole"] = "AXSecureTextField"
try check(exact, "password")
properties["AXSubrole"] = 42
try check(exact, "unavailable", "unknown")
precondition(reads == 0)
properties["AXSubrole"] = nil
timedOut = "AXSubrole"
try check(exact, "timeout", "unknown", stage: "password", detail: "timeout")
properties["AXDescription"] = "Private name"
timedOut = "AXTitle"
try check(exact, "timeout", "unknown", stage: "focus_name", detail: "timeout")
timedOut = nil
properties["AXTitle"] = ""
try check(#"{"focus":"Private name","value":"Private tex"}"#, "value_mismatch")
try check(exact, "matched", "confirmed")
field += 1
do {
    _ = try verifier.beforeInput(baseline: "same")
    preconditionFailure("Changed control in same window accepted")
} catch is Failure {}
switchOnRead = true
try check(#"{"role":"text_field"}"#, "target_changed", stage: "target_identity", detail: "changed")
switchOnRead = false
_ = try verifier.beforeInput(baseline: "transition")
window = 21
try check(#"{"window":"Private title"}"#, "window_changed")
front = 21
try check(exact, "window_changed")
try check(#"{"mode":"same","window":"Private title"}"#, "window_changed")
try check(#"{"window":"Private title","enabled":true}"#, "window_changed")
try check(#"{"window":"Private title"}"#, "matched", "confirmed")
try check(#"{"mode":"transition","window":"Private title"}"#, "matched", "confirmed")
verifier.reset()
timedOut = "AXFocusedUIElement"
_ = try verifier.beforeInput(baseline: "transition")
timedOut = nil
window = nil
try check(overlay, "unavailable", "unknown", stage: "focus_window", detail: "missing",
          baseline: ("focused_element", "timeout"))
window = 22
try check(#"{"mode":"transition","window":"Private title"}"#, "unavailable", "unknown",
          stage: "foreground", detail: "mismatch", baseline: ("focused_element", "timeout"))
front = 22
try check(#"{"mode":"transition","window":"Private title"}"#, "matched", "confirmed")
`
  const output = runSwift(fixture)
  expect(output).not.toContain('Private')
  const replies = output.split('\n').map(line => JSON.parse(line))
  for (const reply of replies) {
    expect(verification.parse(reply)).toEqual(reply)
    expect(reply.stage !== undefined && reply.detail !== undefined).toBe(!reply.verified)
    if (reply.verified) expect(Object.keys(reply)).not.toContain('baselineStage')
  }
  expect(replies).toContainEqual({
    outcome: 'confirmed', verified: true, reason: 'matched', transitioned: true, application: 'match',
    role: 'match', editable: true, enabled: true, password: false, hasKeyboardFocus: true
  })
}, 95_000)
