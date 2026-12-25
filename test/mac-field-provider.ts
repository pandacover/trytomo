import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

export function runSwift(input: string) {
  const result = spawnSync('swift', ['-swift-version', '5', '-'], { input, encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout.trim()
}

const source = readFileSync(new URL('../src/main/computer/macos.swift', import.meta.url), 'utf8')
export const section = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end))

export const syntheticAX = `
import Foundation
#if canImport(CoreGraphics)
// Darwin supplies geometry conveniences here. Import only the types so
// the fixture's synthetic display and event functions remain unambiguous.
import struct CoreGraphics.CGPoint
import struct CoreGraphics.CGRect
#endif
${section('struct Failure', 'let outputLock')}
typealias AXUIElement = Int
typealias CFString = String
typealias CFTypeRef = Any
typealias CFArray = NSArray
typealias DarwinBoolean = ObjCBool
typealias CGDirectDisplayID = Int
enum AXError { case success, attributeUnsupported, noValue, cannotComplete, failure }

func CFGetTypeID(_ v: Any) -> Int { v is Int ? 1 : 0 }
func AXUIElementGetTypeID() -> Int { 1 }
func CFEqual(_ a: Int, _ b: Int) -> Bool { a == b }
func AXUIElementCreateSystemWide() -> Int { 0 }
${section('func optionalAttribute(', 'func milliseconds(')}
`

export function macFieldProvider() {
  return syntheticAX + `
func AXUIElementCreateApplication(_ pid: pid_t) -> Int { Int(pid) }
func CGMainDisplayID() -> Int { 1 }
func CGDisplayBounds(_ id: Int) -> CGRect { CGRect(x: 0, y: 0, width: 2880, height: 1800) }

var trusted = true, stopped = false, writable = true, ignored = false, timeout = false
var unsupported = false, truncated = false
var hit = 12, reads = 0, clock = 0, delay = 0
var writes: [Int] = []
var nextHit: Int?
var ranged = false, missHit = false, selectionEditable = false, delayed = false
var unreadable = 0, missesAfterWrite = 0, changeAfterWrite = false, editAtSetter = false, overwrites = 0
enum KeyDelivery { case normal, switchFocus, ignored, delayed, stop }
var delivery = KeyDelivery.normal
var keyEvents = ""
var beforeReadback: (() -> Void)?
func key(_ code: Int, _ flags: [Int], _ value: String) throws {
    precondition(!stopped && tree[0]?["AXFocusedUIElement"] as? Int == 10)
    keyEvents += value
    let prior = tree[10]?["AXValue"] as! String
    if delivery == .delayed { beforeReadback = { tree[10]?["AXValue"] = prior + value } }
    else if delivery != .ignored { tree[10]?["AXValue"] = prior + value }
    if delivery == .stop { stopped = true }
    if delivery == .switchFocus { tree[0]?["AXFocusedUIElement"] = 8 }
}
var target: Object = ["AXRole": "AXTextField", "AXDescription": "Private label", "AXWindow": 2,
    "AXValue": "", "AXEnabled": true, "AXFocused": false, "AXIdentifier": "A"]
var tree: [Int: Object] = [
    0: ["AXFocusedApplication": 1],
    1: ["AXWindows": [2, 3], "AXFocusedWindow": 2],
    2: ["AXRole": "AXWindow", "AXTitle": "Private title", "AXChildren": [5, 6]],
    3: ["AXRole": "AXWindow", "AXTitle": "Other title", "AXChildren": [11]],
    5: ["AXRole": "AXGroup", "AXChildren": [10, 8]],
    6: ["AXRole": "AXGroup", "AXChildren": [Int]()],
    8: ["AXRole": "AXTextArea", "AXTitle": "Other label", "AXWindow": 2, "AXFocused": true],
    10: target, 11: target, 12: ["AXRole": "AXStaticText", "AXParent": 10]
]
let original = tree
func AXIsProcessTrusted() -> Bool { trusted }
func milliseconds() -> Int { clock += delay; return clock }
func checkStop(_ seconds: Double = 0) throws { if stopped { throw Failure("Stopped.") } }
var geometry = CGDisplayBounds(1)
func bounds(_ node: Int) throws -> CGRect { geometry }
func AXUIElementGetPid(_ node: Int, _ pid: inout pid_t) -> AXError { pid = 1; return .success }
struct NSRunningApplication {
    let processIdentifier: pid_t
    let localizedName: String? = "Private app"
    init?(processIdentifier: pid_t) { self.processIdentifier = processIdentifier }
}
struct NSWorkspace {
    static let shared = NSWorkspace()
    var runningApplications: [NSRunningApplication] { [NSRunningApplication(processIdentifier: 1)!] }
}
func AXUIElementGetAttributeValueCount(_ node: Int, _ key: String, _ count: inout Int) -> AXError {
    guard let list = tree[node]?[key] as? [Int] else { return .attributeUnsupported }
    count = list.count + (node == 5 && truncated ? 1 : 0)
    return .success
}
func AXUIElementCopyAttributeValues(_ node: Int, _ key: String, _ start: Int, _ count: Int, _ out: inout CFArray?) -> AXError {
    guard ranged, let list = tree[node]?[key] as? [Int], list.count == count else { return .failure }
    out = list as NSArray
    return .success
}
func AXUIElementCopyElementAtPosition(_ node: Int, _ x: Float, _ y: Float, _ child: inout Int?) -> AXError {
    precondition(x == 21 && y == 23)
    if missHit { return .cannotComplete }
    child = hit
    if let next = nextHit { hit = next; nextHit = nil }
    return .success
}
var focusReads = 0
func AXUIElementCopyAttributeValue(_ node: Int, _ key: String, _ out: inout Any?) -> AXError {
    if key == "AXFocusedUIElement" { focusReads += 1 }
    if key == "AXValue" {
        precondition(node == 10)
        reads += 1
        if unreadable > 0 { unreadable -= 1; return .cannotComplete }
    }
    if unsupported && key == "AXSubrole" { return .attributeUnsupported }
    if node == 5 && key == "AXChildren" && ranged { return .cannotComplete }
    out = tree[node]?[key]
    if key == "AXValue" {
        beforeReadback?()
        beforeReadback = nil
    }
    return out == nil ? .noValue : .success
}
func AXUIElementIsAttributeSettable(_ node: Int, _ key: String, _ flag: inout DarwinBoolean) -> AXError {
    flag = ObjCBool(key == "AXValue" ? writable : selectionEditable)
    return .success
}
func AXUIElementSetAttributeValue(_ node: Int, _ key: String, _ value: String) -> AXError {
    precondition(node == 10 && !stopped)
    if key == "AXSelectedText" {
        precondition(!writable && selectionEditable && tree[node]?["AXValue"] as? String == "")
        writes.append(node)
        if !ignored { tree[node]?["AXValue"] = value }
        return .success
    }
    precondition(key == "AXValue" && writable)
    writes.append(node)
    if editAtSetter { tree[node]?[key] = "Manual edit" }
    if tree[node]?[key] as? String == "Manual edit" { overwrites += 1 }
    unreadable = missesAfterWrite
    if changeAfterWrite { tree[node]?[key] = "Manual edit" }
    else if delayed { beforeReadback = { tree[node]?[key] = value } }
    else if !ignored { tree[node]?[key] = value }
    return timeout ? .cannotComplete : .success
}
${section('struct Frame {', '// ScreenCaptureKit')}
${section('struct FieldQuery {', 'func post(')}

let frame = Frame(screen: CGDisplayBounds(1), id: 1, window: 2)
let fields = FieldResolver()
`
}
