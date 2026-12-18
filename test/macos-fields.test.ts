import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { openNative } from '../src/main/computer/native'
import { useTempDirs } from './kit'
import { fieldWorkflow } from './field-workflow'
import { macFieldProvider } from './mac-field-provider'

// Exercise the shipped traversal, binding, setter and readback with Swift on
// Linux or macOS. The synthetic provider has no desktop or keyboard APIs.
test.skipIf(!Bun.which('swift'))('AX field inspection and writes against a mutable provider', () => {
  const fixture = macFieldProvider() + `
let inspect: Object = ["kind": "inspect_field", "application": "Private app", "window": "Private title",
    "name": "Private label", "expected_value": "", "token": "private"]
let at: Object = ["kind": "inspect_field_at", "x": 10, "y": 11, "expected_value": "", "token": "private"]
let write: Object = ["kind": "write_field", "text": "Private replacement", "token": "private"]
func check(_ request: Object, _ expected: String, input: Bool = true, image: Frame? = frame, method: String? = nil, evidence: String? = nil) throws {
    let action = try JSONDecoder().decode(Action.self, from: JSONSerialization.data(withJSONObject: request))
    let result = fields.perform(action, frame: image, input: input)
    let status = result["field"] as! [String: String]
    var report = ["status": expected]
    report["method"] = method
    report["evidence"] = evidence
    precondition(result.count == 1 && status == report, "Expected \\(expected), got \\(status)")
}
try check(inspect, "ready")
try check(write, "written", method: "direct")
precondition(writes == [10] && reads == 4 && tree[10]?["AXValue"] as? String == "Private replacement")
try check(write, "stale")
try check(inspect, "value_mismatch")
tree = original
try check(at, "ready")
try check(write, "written", method: "direct")
precondition(writes == [10, 10])
tree = original
try check(at, "stale", image: nil)
for key in ["application", "window", "name"] {
    var wrong = at
    wrong[key] = "Other"
    try check(wrong, "stale")
}
try check(at, "ready")
hit = 8
try check(write, "stale")
hit = 12
try check(inspect, "ready", input: false)
try check(write, "stale")
try check(inspect, "ready")
try check(write, "stale", input: false)
try check(write, "stale")
trusted = false
try check(inspect, "incomplete")
trusted = true
try check(inspect, "ready")
fields.reset()
try check(write, "stale")

// A duplicate counts even if it is disabled. Failed branches, including
// those visited after a candidate, cannot establish uniqueness.
tree[6]?["AXChildren"] = [11]
tree[11]?["AXEnabled"] = false
try check(inspect, "ambiguous")
try check(at, "ambiguous")
tree = original
tree[3]?["AXTitle"] = "Private title"
try check(inspect, "ambiguous")
tree = original
tree[8]?["AXTitle"] = nil
try check(inspect, "incomplete")
tree = original
tree[6]?["AXChildren"] = nil
try check(inspect, "incomplete")
tree[6]?["AXChildren"] = Array(repeating: 10, count: 2049)
try check(inspect, "incomplete")
tree = original
truncated = true
try check(inspect, "incomplete")
truncated = false
delay = 1000
try check(inspect, "incomplete")
delay = 0
tree[1]?["AXFocusedWindow"] = nil
try check(inspect, "incomplete")
tree = original
tree[1]?["AXFocusedWindow"] = 3
try check(at, "stale")
tree = original

for (key, value, status) in [
    ("AXIdentifier", "replacement" as Any, "stale"),
    ("AXWindow", 3, "stale"),
    ("AXEnabled", false, "not_editable"),
    ("AXHidden", true, "stale"),
    ("AXSubrole", "AXSecureTextField", "protected"),
    ("AXProtectedContent", true, "protected")
] {
    try check(inspect, "ready")
    let before = reads
    tree[10]?[key] = value
    try check(write, status)
    precondition(reads == before)
    tree = original
}
try check(inspect, "ready")
tree[5]?["AXChildren"] = [11]
try check(write, "stale")
tree = original
try check(inspect, "ready")
tree[1]?["AXFocusedWindow"] = 3
tree[2]?["AXTitle"] = "Old window"
tree[3]?["AXTitle"] = "Private title"
tree[3]?["AXChildren"] = [5]
tree[10]?["AXWindow"] = 3
try check(write, "stale")
tree = original
try check(inspect, "ready")
tree[10]?["AXValue"] = "Manual edit"
try check(write, "value_mismatch")
tree = original
try check(inspect, "ready")
writable = false
try check(write, "not_editable")
writable = true
unsupported = true
try check(inspect, "incomplete")
tree[10]?["AXProtectedContent"] = false
try check(inspect, "ready")
unsupported = false
tree = original
switchOnRead = true
try check(write, "stale")
switchOnRead = false
tree = original
try check(inspect, "ready")
stopOnRead = true
try check(write, "incomplete")
stopOnRead = false
stopped = false
precondition(writes == [10, 10])
try check(inspect, "ready")
ignored = true
try check(write, "uncertain", method: "direct", evidence: "unchanged")
ignored = false
try check(inspect, "ready")
timeout = true
try check(write, "written", method: "direct")
try check(write, "stale")
precondition(writes.count == 4)
timeout = false
writes.removeAll()

// Recheck just the confirmed path, even if unrelated branches become
// unreadable or global labels and window titles are no longer unique.
tree = original
try check(inspect, "ready")
tree[6]?["AXChildren"] = nil
tree[3]?["AXTitle"] = "Private title"
try check(write, "written", method: "direct")
tree = original
try check(inspect, "ready")
tree[5]?["AXChildren"] = [10, 11]
try check(write, "written", method: "direct")
tree = original
tree[10]?["AXParent"] = 5
tree[5]?["AXParent"] = 2
try check(inspect, "ready")
tree[5]?["AXChildren"] = nil
tree[2]?["AXChildren"] = nil
try check(write, "written", method: "direct")
tree = original
try check(inspect, "ready")
tree[10]?["AXParent"] = 6
try check(write, "stale")
// The detached object can still claim a parent after its replacement.
tree = original
tree[10]?["AXParent"] = 5
try check(inspect, "ready")
tree[5]?["AXChildren"] = [11]
try check(write, "stale")
tree = original
tree[2]?["AXDocument"] = "A"
try check(inspect, "ready")
tree[2]?["AXDocument"] = "B"
try check(write, "stale")
try check(inspect, "ready")
beforeReadback = { tree[2]?["AXDocument"] = "C" }
try check(write, "stale")
precondition(writes.count == 3)
writes.removeAll()

tree = original
var scoped = inspect
scoped["section"] = "Billing"
try check(scoped, "not_found")
tree[6]?["AXChildren"] = [11]
tree[5]?["AXTitle"] = "Billing"
try check(scoped, "ready")
tree[5]?["AXTitle"] = "Shipping"
try check(write, "stale")
tree[5]?["AXTitle"] = "Billing"
tree[6]?["AXTitle"] = "Billing"
try check(scoped, "ambiguous")
tree[6]?["AXTitle"] = "Shipping"
try check(scoped, "ready")
try check(write, "written", method: "direct")

// Independent range enumeration must be complete too.
tree = original
ranged = true
truncated = true
try check(inspect, "incomplete")
truncated = false
try check(inspect, "ready")
try check(write, "written", method: "direct")
ranged = false

// An unsupported hit test can be replaced by independently matching
// name, window, app, bounds and keyboard recipient. A conflict cannot.
tree = original
var exactAt = at
for key in ["application", "window", "name"] { exactAt[key] = inspect[key] }
missHit = true
try check(at, "incomplete")
try check(exactAt, "stale")
tree[10]?["AXFocused"] = true
tree[0]?["AXFocusedUIElement"] = 8
try check(exactAt, "stale")
tree[0]?["AXFocusedUIElement"] = 10
try check(exactAt, "ready")
try check(write, "written", method: "direct")
missHit = false
hit = 8
try check(exactAt, "stale")
// The first hit on an identically named object cannot be silently
// replaced by a second hit on the unique field in the current tree.
tree = original
hit = 11
nextHit = 12
try check(exactAt, "stale")
precondition(writes.count == 3)
writes.removeAll()

// A second compare catches a concurrent edit made while the first read
// was in flight. A change inside the setter itself is still unobservable.
tree = original
try check(inspect, "ready")
beforeReadback = { tree[10]?["AXSubrole"] = "AXSecureTextField" }
try check(write, "protected")
precondition(writes.isEmpty)
tree = original
try check(inspect, "ready")
editAfterRead = true
try check(write, "value_mismatch")
precondition(tree[10]?["AXValue"] as? String == "Manual edit" && writes.isEmpty)
tree = original
try check(inspect, "ready")
editAtSetter = true
try check(write, "written", method: "direct")
precondition(overwrites == 1)
editAtSetter = false
writes.removeAll()

tree = original
try check(inspect, "ready")
var noop = write
noop["text"] = ""
try check(noop, "written")
precondition(writes.isEmpty)
try check(inspect, "ready")
changeAfterWrite = true
try check(write, "uncertain", method: "direct", evidence: "changed")
precondition(tree[10]?["AXValue"] as? String == "Manual edit")
changeAfterWrite = false
tree = original
try check(inspect, "ready")
delayed = true
try check(write, "written", method: "direct")
delayed = false
tree = original
try check(inspect, "ready")
missesAfterWrite = 1
try check(write, "written", method: "direct")
tree = original
try check(inspect, "ready")
missesAfterWrite = 2
try check(write, "uncertain", method: "direct")
missesAfterWrite = 0
precondition(writes.count == 4)
writes.removeAll()

// Type only into an exactly focused, positively editable empty field.
// Never replay partial input. An unsupported setter alone is insufficient.
tree = original
writable = false
tree[10]?["AXFocused"] = true
tree[0]?["AXFocusedUIElement"] = 10
try check(inspect, "not_editable")
selectionEditable = true
var nonempty = inspect
nonempty["expected_value"] = "prior"
tree[10]?["AXValue"] = "prior"
try check(nonempty, "not_editable")
tree[10]?["AXValue"] = ""
try check(inspect, "ready")
var keyWrite = write
keyWrite["text"] = "a\\nb"
try check(keyWrite, "not_editable")
try check(inspect, "ready")
tree[0]?["AXFocusedUIElement"] = 8
try check(write, "stale")
tree[0]?["AXFocusedUIElement"] = 10
try check(inspect, "ready")
tree[10]?["AXProtectedContent"] = true
try check(write, "protected")
tree[10]?["AXProtectedContent"] = false
try check(inspect, "ready")
beforeReadback = { tree[10]?["AXProtectedContent"] = true }
try check(write, "protected")
tree[10]?["AXProtectedContent"] = false
precondition(keyEvents.isEmpty)
try check(inspect, "ready")
keyWrite["text"] = "Café"
try check(keyWrite, "written", method: "keyboard")
precondition(keyEvents == "Café")
keyEvents = ""
tree[10]?["AXValue"] = ""
try check(inspect, "ready")
switchAfterKey = true
try check(keyWrite, "uncertain", method: "keyboard", evidence: "changed")
precondition(keyEvents == "C")
keyEvents = ""
switchAfterKey = false
tree[0]?["AXFocusedUIElement"] = 10
tree[10]?["AXValue"] = ""
try check(inspect, "ready")
ignoreNextKey = true
try check(keyWrite, "uncertain", method: "keyboard", evidence: "unchanged")
precondition(keyEvents == "C" && writes.isEmpty)
keyEvents = ""
ignoreNextKey = false
delayedKey = true
try check(inspect, "ready")
try check(keyWrite, "written", method: "keyboard")
precondition(keyEvents == "Café")
keyEvents = ""
delayedKey = false
tree[10]?["AXValue"] = ""
try check(inspect, "ready")
stopAfterKey = true
try check(keyWrite, "uncertain", method: "keyboard")
precondition(keyEvents == "C")
keyEvents = ""
stopped = false
stopAfterKey = false

// An empty, writable selection offers object-bound insertion even when
// system focus is elsewhere. Don't inject keys if delivery is uncertain.
tree = original
tree[10]?["AXSelectedText"] = "Inconsistent"
try check(inspect, "stale")
tree[10]?["AXSelectedText"] = ""
try check(inspect, "ready")
try check(write, "written", method: "direct")
tree[10]?["AXValue"] = ""
tree[10]?["AXFocused"] = true
tree[0]?["AXFocusedUIElement"] = 10
try check(inspect, "ready")
ignored = true
try check(write, "uncertain", method: "direct", evidence: "unchanged")
precondition(keyEvents.isEmpty && writes.count == 2)
print("OK")
`
  const result = spawnSync('swift', ['-swift-version', '5', '-'], { input: fixture, encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  expect(result.stdout.trim()).toBe('OK')
}, 95_000)

const { tempDir } = useTempDirs('tomo-mac-fields-')
test.skipIf(!Bun.which('swift'))('scripted model drives the Swift resolver on a synthetic AX tree', async () => {
  const dir = tempDir()
  const script = join(dir, 'provider.swift')
  writeFileSync(script, macFieldProvider() + `
func send(_ object: Object) throws {
    print(String(data: try JSONSerialization.data(withJSONObject: object), encoding: .utf8)!)
    fflush(stdout)
}
tree[11]?["AXWindow"] = 3
_ = readLine()
try send(["ready": true])
while let line = readLine() {
    let a = try JSONDecoder().decode(Action.self, from: Data(line.utf8))
    if a.kind == "look_at_screen" {
        fields.reset()
        try send(["frame": ["width": 1440, "height": 900, "mimeType": "image/png", "data": "YWJj"]])
    } else {
        if a.kind == "write_field" && writes.count == 1 { tree[1]?["AXFocusedWindow"] = 3 }
        let result = fields.perform(a, frame: frame, input: true)
        precondition(writes.count <= 1)
        try send(result)
    }
}
`)
  await fieldWorkflow(stop => openNative('macos', 'swift', ['-swift-version', '5', script], '{}', stop),
    dir, { x: 10, y: 11 }, { application: 'Private app', window: 'Private title', name: 'Private label' })
}, 35_000)
