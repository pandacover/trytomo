import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { verification } from '../src/main/computer/desktop'
import { openNative } from '../src/main/computer/native'

test.skipIf(process.platform !== 'darwin')('native macOS helper self-test requires no desktop permissions', () => {
  const script = fileURLToPath(new URL('../src/main/computer/macos.swift', import.meta.url))
  const result = spawnSync('/usr/bin/swift', ['-swift-version', '5', script, '--self-test'],
    { encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  expect(JSON.parse(result.stdout)).toEqual({ verified: true })
}, 95_000)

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

// Compile the shipped AX verifier against synthetic system-wide focus, window
// and process metadata. No AppKit, Accessibility or event-posting APIs are linked.
test.skipIf(!Bun.which('swift'))('AX resolves overlays, verifies exact and semantic checks and binds the input target', () => {
  const source = readFileSync(new URL('../src/main/computer/macos.swift', import.meta.url), 'utf8')
  const section = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end))
  const fixture = `
import Foundation
${section('struct Failure', 'let outputLock')}
typealias AXUIElement = Int
typealias CFString = String
typealias CFTypeRef = Any
typealias DarwinBoolean = ObjCBool
func CFGetTypeID(_ v: Any) -> Int { v is Int ? 1 : 0 }
func AXUIElementGetTypeID() -> Int { 1 }
func CFEqual(_ a: Int, _ b: Int) -> Bool { a == b }
enum AXError { case success, attributeUnsupported, noValue, cannotComplete, failure }
func AXUIElementCreateSystemWide() -> Int { 0 }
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
${section('func optionalAttribute(', 'func milliseconds(')}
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
  const result = spawnSync('swift', ['-swift-version', '5', '-'], { input: fixture, encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  expect(result.stdout).not.toContain('Private')
  const replies = result.stdout.trim().split('\n').map(line => JSON.parse(line))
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
