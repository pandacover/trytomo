import { expect, test } from 'bun:test'
import { nativeFailure } from '../src/main/computer/native-failure'
import { macFieldProvider, runSwift, section } from './mac-field-provider'

// Run the actual dispatcher, frame checks, verifier, event sequencing and
// error serialization on Linux or macOS. Only synthetic events can be posted.
test.skipIf(!Bun.which('swift'))('macOS reports native failure boundaries without exposing AX data', () => {
  const fixture = macFieldProvider() + `
typealias CGImage = Int
enum CGEventType {
    case mouseMoved, leftMouseDown, rightMouseDown, otherMouseDown
    case leftMouseUp, rightMouseUp, otherMouseUp, leftMouseDragged
}
enum CGMouseButton { case left, right, center }
enum Unit { case line }
enum Property { case mouseEventClickState }
var reject: CGEventType?
var posted: [CGEventType] = []
var reports = 0
class CGEvent {
    var location = CGPoint.zero
    var type = CGEventType.mouseMoved
    init?(source: Int?) { return nil }
    init?(mouseEventSource: Int?, mouseType: CGEventType, mouseCursorPosition: CGPoint, mouseButton: CGMouseButton) {
        if mouseType == reject { return nil }
        type = mouseType
    }
    init?(scrollWheelEvent2Source: Int?, units: Unit, wheelCount: Int, wheel1: Int32, wheel2: Int32, wheel3: Int) { return nil }
    func setIntegerValueField(_ key: Property, value: Int64) {}
}
func post(_ event: CGEvent) { posted.append(event.type) }
func checkPill(_ point: CGPoint? = nil) throws {}
let stopLock = NSLock()
let stoppedAt: Double? = nil
func reply(_ message: Object) {
    precondition(message["released"] as? Bool == true)
    reports += 1
}
struct Updates {
    let changed = 0, responsive = 0
    func disarm() {}
    func arm() throws {}
}
let updates = Updates()
func waitForUpdate(changed: Int, responsive: Int) throws {}
func checkClick(_ frame: Frame, _ original: CGImage, x: Int, y: Int) throws -> Bool { false }
func shortcut(_ keys: [String]) throws {}
func typeText(_ text: String, window: AXUIElement?, verified: FocusTarget?, trace: CommandTrace) throws {}
${section('func mouse(', '// Virtual key codes')}
${section('func compare(', 'private func screenshot(')}
    private func screenshot(_ a: Action) throws -> Object { fatalError() }
${section('func perform(_ a: Action, trace:', 'struct Start:')}

let desktop = Desktop(input: true)
let points = [["x": 10, "y": 11, "ms": 0], ["x": 20, "y": 22, "ms": 0]]
let path = ["points": points]
let single: Object = ["kind": "pointer_path", "paths": [path], "mode": "drag", "reportRelease": true]
let first = single.merging(["baseline": "same", "stroke": "first"]) { _, new in new }
let group: Object = ["kind": "preflight_strokes", "paths": [path, path]]
func run(_ request: Object, ok: Bool = false) throws {
    desktop.frame = frame
    let action = try JSONDecoder().decode(Action.self, from: JSONSerialization.data(withJSONObject: request))
    let trace = CommandTrace()
    do {
        let response = try desktop.perform(action, trace: trace)
        precondition(ok && response["failure"] == nil)
    } catch {
        precondition(!ok)
        print(String(decoding: try JSONSerialization.data(withJSONObject: trace.response(error)), as: UTF8.self))
    }
}

hit = 2
try run(group, ok: true)
try run(first)
tree[0]?["AXFocusedUIElement"] = 8
tree[8]?["AXWindow"] = 3
try run(first)
tree[1]?["AXFocusedWindow"] = 3
try run(first)
try run(single)
tree[1]?["AXFocusedWindow"] = 2
tree[8]?["AXWindow"] = 2
geometry.size.width -= 1
try run(group)
geometry = CGDisplayBounds(1)
tree[11]?["AXWindow"] = 3
nextHit = 11
try run(group)
precondition(posted.isEmpty)
try run(first)
precondition(posted == [.mouseMoved])
hit = 2
for type in [CGEventType.mouseMoved, .leftMouseUp, .leftMouseDown, .leftMouseDragged] {
    reject = type
    try run(single)
}
precondition(posted == [.mouseMoved, .mouseMoved, .mouseMoved, .mouseMoved, .leftMouseDown, .leftMouseUp])
precondition(reports == 1 && focusReads == 4)
reject = nil
tree[8]?["AXEnabled"] = true
try run(first, ok: true)
try run(["kind": "verify", "expect": ["mode": "same", "focused": true]], ok: true)
tree[8]?["AXEnabled"] = false
try run(single.merging(["stroke": "last"]) { _, new in new })
precondition(reports == 2 && reads == 0)
tree[8]?["AXEnabled"] = true
try run(first, ok: true)
try run(["kind": "verify", "expect": ["mode": "same", "focused": true]], ok: true)
tree[0]?["AXFocusedUIElement"] = nil
try run(single.merging(["stroke": "last"]) { _, new in new })
tree[0]?["AXFocusedUIElement"] = 8
tree[8]?["AXWindow"] = nil
try run(first)
hit = 8
try run(group)
missHit = true
try run(group)
try run(single, ok: true)
precondition(reports == 4)
`
  const output = runSwift(fixture)
  expect(output).not.toContain('Private')
  const responses = output.split('\n').map(line => JSON.parse(line))
  const failures = responses.map(({ failure }) => {
    expect(nativeFailure.parse(failure)).toEqual(failure)
    return failure
  })
  expect(failures).toMatchObject([
    { stage: 'drawing_target', baselineStage: 'focused_element', baselineDetail: 'missing',
      activeMatchesFrame: true, focusRoot: 'missing', moves: 0, downs: 0, release: 'not_attempted' },
    { stage: 'drawing_target', reason: 'conflict', activeMatchesFrame: true, focusRoot: 'conflict' },
    { stage: 'drawing_target', reason: 'conflict', activeMatchesFrame: false, focusRoot: 'conflict' },
    { stage: 'position', reason: 'window_changed', activeMatchesFrame: false, moves: 0 },
    { stage: 'validate', reason: 'bounds_changed', activeMatchesFrame: true, moves: 0 },
    { stage: 'validate', reason: 'covered', pathIndex: 1, sampleIndex: 0, moves: 0 },
    { stage: 'down', reason: 'covered', focusRoot: 'same', moves: 1, downs: 0 },
    { stage: 'position', reason: 'event_creation', moves: 0 },
    { stage: 'release', reason: 'event_creation', moves: 1, downs: 0, release: 'not_attempted' },
    { stage: 'down', reason: 'event_creation', moves: 1, downs: 0, release: 'not_attempted' },
    { stage: 'sample', reason: 'event_creation', pathIndex: 0, sampleIndex: 1,
      moves: 1, downs: 1, release: 'posted', completedPaths: 0 },
    { stage: 'recheck', reason: 'changed', recheckStage: 'enabled', recheckDetail: 'mismatch', moves: 0 },
    { stage: 'recheck', reason: 'unavailable', recheckStage: 'focused_element', recheckDetail: 'missing' },
    { stage: 'drawing_target', reason: 'missing', baselineStage: 'focus_window', baselineDetail: 'missing' },
    { stage: 'validate', reason: 'unavailable', pathIndex: 0, sampleIndex: 0 },
    { stage: 'validate', reason: 'timeout', moves: 0 }
  ])
  expect(responses[10].error).toBe('Could not create mouse input. Completed 0 of 1 paths.')
}, 95_000)
