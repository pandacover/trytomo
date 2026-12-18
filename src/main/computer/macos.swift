// One process per attempt. Only input requests and results cross the pipe.
import AppKit
import ApplicationServices
import ScreenCaptureKit

struct Failure: Error {
    let message: String
    let detail: String
    init(_ message: String, detail: String = "exception") {
        self.message = message
        self.detail = detail
    }
}

struct Expectation: Decodable {
    let mode, application, window, focus, role, value: String?
    let editable, focused, selected, enabled: Bool?

    var semantic: Bool {
        application != nil || role != nil || editable != nil || focused != nil || selected != nil || enabled != nil
    }
    var valid: Bool {
        guard mode == nil || mode == "same" || mode == "transition",
              semantic || window != nil || focus != nil,
              value == nil || focus != nil || role == "text_field",
              focus?.isEmpty != true, window?.isEmpty != true,
              application?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != true else { return false }
        return mode != "transition" || application != nil ||
            window?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }
}
struct Sample: Decodable { let x, y: Int; let ms: Int64 }
struct Path: Decodable { let points: [Sample] }
struct Action: Decodable {
    let kind: String
    let x, y, from_x, from_y, count, amount: Int?
    let button, direction, text, mode: String?
    let keys: [String]?
    let paths: [Path]?
    let expect: Expectation?
    let baseline: String?
}

typealias Object = [String: Any]
let outputLock = NSLock()
func reply(_ result: Object, unlessStopped: Bool = false) {
    guard var data = try? JSONSerialization.data(withJSONObject: result) else { exit(1) }
    data.append(10)
    outputLock.lock()
    defer { outputLock.unlock() }
    if unlessStopped && (try? checkStop()) == nil { return }
    FileHandle.standardOutput.write(data)
}

// Tag our own events. External input stops the entire attempt, including while
// the model is deciding. The event tap never blocks or records the user's input.
let marker = Int64.random(in: 1...Int64.max)
let stopped = DispatchSemaphore(value: 0)
let stopLock = NSCondition()
var stopping = false
func stop(takeover: Bool) {
    stopLock.lock()
    if stopping { stopLock.unlock(); return }
    stopping = true
    stopped.signal()
    stopLock.broadcast()
    stopLock.unlock()
    if takeover { reply(["takeover": true]) }
}
func checkStop(_ seconds: Double = 0) throws {
    if stopped.wait(timeout: .now() + max(0, seconds)) == .success {
        stopped.signal()
        throw Failure("Stopped.")
    }
}
func monitor() throws -> CFMachPort {
    let events: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown,
        .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel, .keyDown, .flagsChanged]
    let mask = events.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
        options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, _ in
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput ||
                event.getIntegerValueField(.eventSourceUserData) != marker {
                stop(takeover: true)
            }
            return Unmanaged.passUnretained(event)
        }, userInfo: nil) else {
        throw Failure("Allow Input Monitoring for your terminal in Privacy & Security, then restart it.")
    }
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    return tap
}

// AX failures only return fixed codes. Never serialize titles, names or field values.
func optionalAttribute(_ element: AXUIElement, _ key: String, onAbsent: (String) -> Void = { _ in }) throws -> CFTypeRef? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, key as CFString, &value)
    if status == .attributeUnsupported || status == .noValue {
        onAbsent(axDetail(status))
        return nil
    }
    guard status == .success, let result = value else {
        throw Failure(status == .cannotComplete ? "timeout" : "unavailable", detail: axDetail(status))
    }
    return result
}
func attribute(_ element: AXUIElement, _ key: String) throws -> CFTypeRef {
    var detail = "missing"
    guard let value = try optionalAttribute(element, key, onAbsent: { detail = $0 }) else {
        throw Failure("unavailable", detail: detail)
    }
    return value
}
func axDetail(_ status: AXError) -> String {
    switch status {
    case .cannotComplete: return "timeout"
    case .attributeUnsupported: return "unsupported"
    case .noValue: return "missing"
    case .success: return "invalid"
    default: return "exception"
    }
}
func element(_ parent: AXUIElement, _ key: String) throws -> AXUIElement {
    let value = try attribute(parent, key)
    guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw Failure("unavailable", detail: "invalid") }
    return value as! AXUIElement
}
func frontApp() throws -> AXUIElement {
    try element(AXUIElementCreateSystemWide(), "AXFocusedApplication")
}
func frontWindow() throws -> AXUIElement {
    try element(frontApp(), "AXFocusedWindow")
}

func milliseconds() -> Int { Int(DispatchTime.now().uptimeNanoseconds / 1_000_000) }

// As on Windows, the budget starts after input. A pending event counts even
// when it arrived during the input. Leave room for a final AX call under churn.
func waitForUpdate(now: () -> Int = milliseconds, changed: (Int) throws -> Bool,
                   responsive: (Int) throws -> Bool) throws {
    let deadline = now() + 1000
    let lastProbe = deadline - 16
    var delay = 250
    while true {
        let event = try changed(min(now() + delay, lastProbe))
        delay = 32
        let final = now() >= lastProbe
        if event && !final { continue }
        if try responsive(deadline), now() <= deadline {
            // The app can send one more change while answering the probe.
            if final || now() >= lastProbe { return }
            if try !changed(now()) { return }
            continue
        }
        if final || now() >= deadline {
            throw Failure("Input sent. The foreground app is still busy. Check the screen before continuing.")
        }
    }
}

// Callbacks only signal the desktop worker, which owns all potentially slow
// AX calls. Coalesce changes while input is still being sent.
final class UpdateMonitor {
    private var pending = false
    private var activation: NSObjectProtocol?
    private var observer: AXObserver?
    private var pid: pid_t?
    private var foreground: pid_t? { NSWorkspace.shared.frontmostApplication?.processIdentifier }

    func notify() {
        stopLock.lock()
        pending = true
        stopLock.signal()
        stopLock.unlock()
    }

    func arm() throws {
        activation = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil
        ) { _ in updates.notify() }
        try observeForeground(until: milliseconds() + 32)
    }

    private func observeForeground(until limit: Int) throws {
        let current = foreground
        guard current != pid else { return }
        detach()
        guard let current = current, milliseconds() < limit else { return }
        pid = current
        var next: AXObserver?
        guard AXObserverCreate(current, { _, _, _, _ in updates.notify() }, &next) == .success,
              let next = next else { return }
        observer = next
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(next), .commonModes)
        let app = AXUIElementCreateApplication(current)
        // Apps can support only a subset of notifications, or none at all.
        for name in ["AXFocusedWindowChanged", "AXFocusedUIElementChanged", "AXValueChanged",
                     "AXWindowCreated", "AXMainWindowChanged", "AXTitleChanged", "AXSelectedTextChanged",
                     "AXSelectedChildrenChanged", "AXLayoutChanged", "AXWindowMoved", "AXWindowResized"] {
            try checkStop()
            let remaining = limit - milliseconds()
            guard remaining > 0, AXUIElementSetMessagingTimeout(app, Float(remaining) / 1000) == .success else { break }
            if AXObserverAddNotification(next, app, name as CFString, nil) == .cannotComplete { break }
        }
    }

    private func detach() {
        if let observer = observer {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        }
        observer = nil
        pid = nil
    }

    func disarm() {
        guard let activation = activation else { return }
        NSWorkspace.shared.notificationCenter.removeObserver(activation)
        self.activation = nil
        detach()
        // Drain any in-flight callbacks before the next input.
        DispatchQueue.main.sync {
            stopLock.lock()
            self.pending = false
            stopLock.unlock()
        }
    }

    func changed(until limit: Int) throws -> Bool {
        // A switch, including one during input, wakes the worker. Rebind
        // before waiting for quiet in the newly active application.
        let now = milliseconds()
        if activation != nil && limit > now { try observeForeground(until: min(limit, now + 32)) }
        stopLock.lock()
        while !pending && !stopping {
            let remaining = limit - milliseconds()
            if remaining <= 0 { break }
            _ = stopLock.wait(until: Date(timeIntervalSinceNow: Double(remaining) / 1000))
        }
        let event = pending
        pending = false
        stopLock.unlock()
        try checkStop()
        return event
    }

    func responsive(until deadline: Int) throws -> Bool {
        try checkStop()
        guard let current = foreground else { return false }
        let app = AXUIElementCreateApplication(current)
        let remaining = min(32, deadline - milliseconds())
        guard remaining > 0, AXUIElementSetMessagingTimeout(app, Float(remaining) / 1000) == .success else { return false }
        var frontmost: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(app, "AXFrontmost" as CFString, &frontmost)
        try checkStop()
        return current == foreground && appResponded(status, frontmost as? Bool)
    }
}
let updates = UpdateMonitor()

// A reply declining AX support is still a reply. A messaging timeout or
// a switch during the call needs another check.
func appResponded(_ status: AXError, _ frontmost: Bool?) -> Bool {
    status == .attributeUnsupported || status == .notImplemented || (status == .success && frontmost == true)
}

func bounds(_ window: AXUIElement) throws -> CGRect {
    var origin = CGPoint.zero
    var size = CGSize.zero
    let pos = try attribute(window, "AXPosition")
    let dimensions = try attribute(window, "AXSize")
    guard CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(dimensions) == AXValueGetTypeID(),
          AXValueGetValue(pos as! AXValue, .cgPoint, &origin),
          AXValueGetValue(dimensions as! AXValue, .cgSize, &size) else { throw Failure("unavailable") }
    return CGRect(origin: origin, size: size)
}

struct Frame {
    let id: CGDirectDisplayID
    let screen: CGRect
    let width, height: Int
    let window: AXUIElement?
    let rect: CGRect?

    init(screen: CGRect, id: CGDirectDisplayID, window: AXUIElement?) {
        self.id = id
        self.screen = screen
        self.window = window
        rect = window.flatMap { try? bounds($0) }
        let scale = min(1, 1440 / screen.width, 1080 / screen.height)
        width = Int((screen.width * scale).rounded())
        height = Int((screen.height * scale).rounded())
    }
    func point(_ x: Int, _ y: Int) throws -> CGPoint {
        guard id == CGMainDisplayID(), screen == CGDisplayBounds(id) else { throw Failure("Display changed.") }
        return try mapPixel(x, y)
    }
    func mapPixel(_ x: Int, _ y: Int) throws -> CGPoint {
        guard x >= 0, x < width, y >= 0, y < height else { throw Failure("Coordinates outside the screenshot.") }
        return CGPoint(x: screen.minX + (CGFloat(x) + 0.5) * screen.width / CGFloat(width),
                       y: screen.minY + (CGFloat(y) + 0.5) * screen.height / CGFloat(height))
    }
    func checkWindow() throws {
        guard let window = window, let rect = rect, let current = try? frontWindow(),
              CFEqual(window, current), (try? bounds(current)) == rect else {
            throw Failure("The foreground window or its bounds changed. Check for partial input.")
        }
    }
}

// ScreenCaptureKit supplies pixels. Mouse coordinates are display points even on Retina.
@available(macOS 14.0, *)
func capture(_ frame: Frame) throws -> Object {
    let done = DispatchSemaphore(value: 0)
    var image: CGImage?
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, _ in
        guard let display = content?.displays.first(where: { $0.displayID == frame.id }) else {
            done.signal()
            return
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        config.width = frame.width
        config.height = frame.height
        config.showsCursor = false
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { result, _ in
            image = result
            done.signal()
        }
    }
    guard done.wait(timeout: .now() + 10) == .success, let shot = image,
          shot.width == frame.width, shot.height == frame.height,
          let data = NSBitmapImageRep(cgImage: shot).representation(using: .jpeg, properties: [.compressionFactor: 0.8])
    else { throw Failure("Could not capture the main display. Check Screen Recording permission.") }
    return ["width": frame.width, "height": frame.height, "mimeType": "image/jpeg", "data": data.base64EncodedString()]
}

func post(_ event: CGEvent) {
    event.setIntegerValueField(.eventSourceUserData, value: marker)
    event.post(tap: .cgSessionEventTap)
}
func mouse(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left, _ count: Int64 = 0) throws -> CGEvent {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    else { throw Failure("Could not create mouse input.") }
    if count > 0 { event.setIntegerValueField(.mouseEventClickState, value: count) }
    return event
}

func follow(_ paths: [Path], drag: Bool, frame: Frame) throws {
    let routes = try paths.map { path in
        try path.points.map { sample -> (point: CGPoint, time: Double) in
            let pos = try frame.point(sample.x, sample.y)
            if drag && frame.rect?.contains(pos) != true { throw Failure("Drag leaves the focused window.") }
            return (pos, Double(sample.ms) / 1000)
        }
    }
    var completed = 0
    do {
        for route in routes {
            guard let first = route.first else { throw Failure("Empty path.") }
            try frame.checkWindow()
            try checkStop()
            post(try mouse(.mouseMoved, first.point))
            let up = try mouse(.leftMouseUp, first.point)
            if drag {
                try frame.checkWindow()
                try checkStop()
                post(try mouse(.leftMouseDown, first.point))
            }
            defer {
                if drag {
                    // Release where the user took over, without returning to the planned path.
                    if (try? checkStop()) == nil, let cursor = CGEvent(source: nil) { up.location = cursor.location }
                    post(up)
                }
            }
            let start = ProcessInfo.processInfo.systemUptime
            var nextCheck = start
            for sample in route.dropFirst() {
                let deadline = start + sample.time
                repeat {
                    try checkStop(min(0.05, deadline - ProcessInfo.processInfo.systemUptime))
                    if ProcessInfo.processInfo.systemUptime >= nextCheck {
                        try frame.checkWindow()
                        nextCheck = ProcessInfo.processInfo.systemUptime + 0.05
                    }
                } while ProcessInfo.processInfo.systemUptime < deadline
                try checkStop()
                up.location = sample.point
                post(try mouse(drag ? .leftMouseDragged : .mouseMoved, sample.point))
            }
            completed += 1
        }
    } catch let failure as Failure {
        throw Failure("\(failure.message) Completed \(completed) of \(routes.count) paths.")
    }
}

// Virtual key codes for the ANSI keyboard. Literal text uses Unicode instead.
let keyCodes: [String: CGKeyCode] = [
    "a":0, "s":1, "d":2, "f":3, "h":4, "g":5, "z":6, "x":7, "c":8, "v":9, "b":11,
    "q":12, "w":13, "e":14, "r":15, "y":16, "t":17, "1":18, "2":19, "3":20, "4":21,
    "6":22, "5":23, "=":24, "9":25, "7":26, "-":27, "8":28, "0":29, "]":30, "o":31,
    "u":32, "[":33, "i":34, "p":35, "enter":36, "l":37, "j":38, "'":39, "k":40, ";":41,
    "\\":42, ",":43, "/":44, "n":45, "m":46, ".":47, "tab":48, "space":49, "`":50,
    "backspace":51, "escape":53, "cmd":55, "shift":56, "alt":58, "ctrl":59,
    "numpad0":82, "numpad1":83, "numpad2":84, "numpad3":85, "numpad4":86,
    "numpad5":87, "numpad6":88, "numpad7":89, "numpad8":91, "numpad9":92,
    "f1":122, "f2":120, "f3":99, "f4":118, "f5":96, "f6":97, "f7":98, "f8":100,
    "f9":101, "f10":109, "f11":103, "f12":111, "f13":105, "f14":107, "f15":113,
    "f16":106, "f17":64, "f18":79, "f19":80, "f20":90, "insert":114, "delete":117,
    "left":123, "right":124, "down":125, "up":126, "home":115, "end":119, "pageup":116, "pagedown":121
]
let modifiers: [String: CGEventFlags] = ["cmd":.maskCommand, "shift":.maskShift, "ctrl":.maskControl, "alt":.maskAlternate]

func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ text: String? = nil) throws {
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { throw Failure("Could not create keyboard input.") }
    down.flags = flags
    up.flags = flags
    if let text = text {
        let units = Array(text.utf16)
        down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        up.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    }
    try checkStop()
    post(down)
    post(up)
}
func shortcut(_ keys: [String]) throws {
    guard let last = keys.last, let code = keyCodes[last] else { throw Failure("Unsupported Mac key.") }
    var flags = CGEventFlags()
    for name in keys.dropLast() {
        guard let flag = modifiers[name] else { throw Failure("Unknown modifier.") }
        flags.insert(flag)
    }
    if ["left","right","up","down"].contains(last) { flags.formUnion([.maskSecondaryFn, .maskNumericPad]) }
    try key(code, flags)
}
func typeText(_ text: String, window: AXUIElement?, verified: FocusTarget?) throws {
    let app = try verified == nil && window == nil ? frontApp() : nil
    for character in text {
        if let target = verified {
            var info: Object = [:]
            var stage = ""
            do {
                _ = try target.checkSafety(&info, stage: &stage)
                guard try target.matches(focusedTarget(&stage)) else { throw Failure("target_changed") }
            } catch { throw Failure("Target changed or unavailable. Check for partial text.") }
        } else if let window = window {
            guard try CFEqual(window, frontWindow()) else { throw Failure("Window changed. Check for partial text.") }
        } else if let app = app {
            guard try CFEqual(app, frontApp()) else { throw Failure("Application changed. Check for partial text.") }
        }
        switch character {
        case "\n", "\r", "\r\n": try key(36, [])
        case "\t": try key(48, [])
        default: try key(0, [], String(character))
        }
        try checkStop(0.004)
    }
}

func compare(_ expected: String, _ observed: String) -> String {
    if observed == expected { return "match" }
    return observed.isEmpty ? "empty" : "mismatch"
}

// AXFocusedApplication can remain the underlying app during an overlay.
// Resolve every property, including any window, from the system's keyboard target.
struct FocusTarget {
    let pid: pid_t
    let field: AXUIElement
    let window: AXUIElement?
    let windowIssue: String?

    func requireWindow() throws -> AXUIElement {
        guard let window = window else { throw Failure("unavailable", detail: windowIssue ?? "missing") }
        return window
    }

    func matches(_ other: FocusTarget) -> Bool {
        guard pid == other.pid, CFEqual(field, other.field) else { return false }
        if let a = window, let b = other.window { return CFEqual(a, b) }
        return window == nil && other.window == nil
    }

    func checkSafety(_ info: inout Object, stage: inout String) throws -> String? {
        stage = "enabled"
        guard let enabled = try attribute(field, "AXEnabled") as? Bool else { throw Failure("unavailable", detail: "invalid") }
        info["enabled"] = enabled
        if !enabled { throw Failure("disabled", detail: "mismatch") }
        stage = "password"
        let raw = try optionalAttribute(field, "AXSubrole")
        guard raw == nil || raw is String else { throw Failure("unavailable", detail: "invalid") }
        let subrole = raw as? String
        info["password"] = subrole == "AXSecureTextField"
        if subrole == "AXSecureTextField" { throw Failure("password", detail: "mismatch") }
        stage = "keyboard_focus"
        guard let focused = try attribute(field, "AXFocused") as? Bool else { throw Failure("unavailable", detail: "invalid") }
        info["hasKeyboardFocus"] = focused
        if !focused { throw Failure("no_keyboard_focus", detail: "mismatch") }
        return subrole
    }
}

func focusedTarget(_ stage: inout String) throws -> FocusTarget {
    stage = "focused_element"
    let field = try element(AXUIElementCreateSystemWide(), "AXFocusedUIElement")
    stage = "process_id"
    var pid: pid_t = 0
    let status = AXUIElementGetPid(field, &pid)
    guard status == .success, pid > 0 else { throw Failure("unavailable", detail: axDetail(status)) }
    stage = "focus_window"
    // A windowless overlay can still be identified by application and focus.
    var window: AXUIElement?
    var windowIssue: String?
    if let value = try optionalAttribute(field, "AXWindow", onAbsent: { windowIssue = $0 }) {
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw Failure("unavailable", detail: "invalid") }
        window = (value as! AXUIElement)
    }
    return FocusTarget(pid: pid, field: field, window: window, windowIssue: windowIssue)
}

func semanticRole(_ role: String, _ subrole: String?) -> String? {
    if subrole == "AXTabButton" { return "tab" }
    switch role {
    case "AXTextField", "AXTextArea", "AXSearchField": return "text_field"
    case "AXButton": return "button"
    case "AXCheckBox": return "checkbox"
    case "AXRadioButton": return "radio_button"
    case "AXComboBox": return "combo_box"
    case "AXList": return "list"
    case "AXListItem": return "list_item"
    case "AXMenu": return "menu"
    case "AXMenuItem": return "menu_item"
    case "AXTab", "AXTabButton": return "tab"
    case "AXLink": return "link"
    default: return nil
    }
}

final class Verifier {
    private var inputTarget: FocusTarget?
    private(set) var inputWindow: AXUIElement?
    private var baselineIssue: (stage: String, detail: String)?
    private var inputWindowIssue: String?
    private var verified: (target: FocusTarget, expected: Expectation)?

    func reset() { verified = nil }

    // Consume the binding exactly once. Recheck the predicates too, since
    // the same control can become disabled or protected without losing focus.
    func beforeInput(baseline: String?) throws -> FocusTarget? {
        let previous = verified
        if let previous = previous {
            _ = verify(previous.expected, bound: previous.target)
            guard verified != nil else { throw Failure("Target changed after verification. Check the screen.") }
            reset()
        }
        baselineIssue = nil
        inputWindowIssue = nil
        inputTarget = nil
        if baseline == "same" || baseline == "transition" {
            // Keep the first failed lookup even if a foreground fallback is possible.
            var stage = "focused_element"
            do {
                inputTarget = try previous?.target ?? focusedTarget(&stage)
                if let detail = inputTarget?.windowIssue { baselineIssue = ("focus_window", detail) }
            } catch {
                baselineIssue = (stage, (error as? Failure)?.detail ?? "exception")
            }
        }
        if let previous = previous {
            inputWindow = previous.target.window
        } else {
            do { inputWindow = try frontWindow() }
            catch {
                inputWindow = nil
                inputWindowIssue = (error as? Failure)?.detail ?? "exception"
            }
        }
        return previous?.target
    }

    func verify(_ expected: Expectation, bound: FocusTarget? = nil) -> Object {
        reset()
        var info: Object = [:]
        var stage = "expectation"
        func result(_ reason: String, _ detail: String = "mismatch") -> Object {
            info["reason"] = reason
            info["verified"] = reason == "matched"
            if reason != "matched" {
                info["stage"] = stage
                info["detail"] = detail
                if let issue = baselineIssue, info["transitioned"] == nil && info["sameWindow"] == nil {
                    info["baselineStage"] = issue.stage
                    info["baselineDetail"] = issue.detail
                }
            }
            switch reason {
            case "matched": info["outcome"] = "confirmed"
            case "timeout", "unavailable", "missing_check": info["outcome"] = "unknown"
            default: info["outcome"] = "contradicted"
            }
            return ["verification": info]
        }
        guard expected.valid else { return result("missing_check", "invalid") }
        do {
            let current = try focusedTarget(&stage)
            stage = "target_identity"
            if let bound = bound, !current.matches(bound) { return result("target_changed", "changed") }
            if expected.mode == "transition" {
                stage = "transition"
                if let previous = inputTarget {
                    if previous.matches(current) { return result("unchanged", "unchanged") }
                    // Losing access to a window is not positive evidence of a change.
                    if previous.pid == current.pid && CFEqual(previous.field, current.field) {
                        stage = "focus_window"
                        _ = try current.requireWindow()
                        stage = "baseline_window"
                        _ = try previous.requireWindow()
                    }
                } else {
                    // A desktop without a focused control may still expose a foreground window.
                    stage = "baseline_window"
                    guard let previous = inputWindow else { return result("unavailable", inputWindowIssue ?? "missing") }
                    stage = "focus_window"
                    let window = try current.requireWindow()
                    stage = "transition"
                    if CFEqual(previous, window) { return result("unavailable", "unchanged") }
                    stage = "foreground"
                    guard try CFEqual(window, frontWindow()) else { return result("unavailable", "mismatch") }
                }
                info["transitioned"] = true
            } else if expected.mode == "same" || expected.semantic || expected.window == nil {
                // A disappearing overlay can reveal an unchanged foreground
                // window. Compare the window that actually owned focus.
                stage = "baseline_window"
                guard let previous = inputTarget?.window else { return result("unavailable", "missing") }
                stage = "focus_window"
                let window = try current.requireWindow()
                stage = "same_window"
                let same = CFEqual(previous, window)
                info["sameWindow"] = same
                if !same { return result("window_changed", "changed") }
            }
            if let application = expected.application {
                stage = "application"
                guard let name = NSRunningApplication(processIdentifier: current.pid)?.localizedName,
                      !name.isEmpty else { return result("unavailable", "missing") }
                info["application"] = compare(application, name)
                if application != name { return result("application_mismatch") }
            }
            if let title = expected.window {
                stage = "focus_window"
                let window = try current.requireWindow()
                stage = "window_title"
                guard let actual = try attribute(window, "AXTitle") as? String else { return result("unavailable", "invalid") }
                info["window"] = compare(title, actual)
                if title != actual { return result("window_mismatch") }
            }
            let field = current.field
            let subrole = try current.checkSafety(&info, stage: &stage)
            stage = "enabled"
            if expected.enabled == false { return result("enabled_mismatch") }
            stage = "keyboard_focus"
            if expected.focused == false { return result("focused_mismatch") }
            if expected.role != nil || expected.editable != nil {
                stage = "role"
                guard let raw = try attribute(field, "AXRole") as? String else { return result("unavailable", "invalid") }
                guard let role = semanticRole(raw, subrole) else { return result("unavailable", "unsupported") }
                if let wanted = expected.role {
                    info["role"] = compare(wanted, role)
                    if wanted != role { return result("role_mismatch") }
                }
                if let editable = expected.editable {
                    stage = "editable"
                    // A settable value on a checkbox or slider does not allow text input.
                    guard role == "text_field" || role == "combo_box" else { return result("unavailable", "unsupported") }
                    var settable: DarwinBoolean = false
                    let status = AXUIElementIsAttributeSettable(field, "AXValue" as CFString, &settable)
                    guard status == .success else { return result(status == .cannotComplete ? "timeout" : "unavailable", axDetail(status)) }
                    info["editable"] = settable.boolValue
                    if editable != settable.boolValue { return result("editable_mismatch") }
                }
            }
            if let selected = expected.selected {
                stage = "selected"
                guard let actual = try attribute(field, "AXSelected") as? Bool else { return result("unavailable", "invalid") }
                info["selected"] = actual
                if selected != actual { return result("selected_mismatch") }
            }
            if let name = expected.focus {
                stage = "focus_name"
                info["focus"] = "unavailable"
                var label = try optionalAttribute(field, "AXTitle") as? String
                if label?.isEmpty != false {
                    label = try optionalAttribute(field, "AXDescription") as? String ?? label
                }
                guard let actual = label else { return result("unavailable", "missing") }
                info["focus"] = compare(name, actual)
                if name != actual { return result("focus_mismatch") }
            }
            if let value = expected.value {
                stage = "value"
                info["value"] = "unavailable"
                guard let actual = try attribute(field, "AXValue") as? String else { return result("unavailable", "invalid") }
                info["value"] = compare(value, actual)
                if value != actual { return result("value_mismatch") }
            }
            // Legacy checks are always tied to the foreground window.
            if expected.mode == nil && !expected.semantic {
                stage = "focus_window"
                let window = try current.requireWindow()
                stage = "foreground"
                guard try CFEqual(window, frontWindow()) else { return result("window_changed", "changed") }
            }
            let latest = try focusedTarget(&stage)
            stage = "target_identity"
            guard current.matches(latest) else { return result("target_changed", "changed") }
            verified = (current, expected)
            return result("matched")
        } catch let failure as Failure { return result(failure.message, failure.detail) }
        catch { return result("unavailable", "exception") }
    }
}

// One serial worker owns the frame and verifier. The reader stays free
// to detect EOF while an action runs.
final class Desktop {
    let input: Bool
    var frame: Frame?
    let verifier = Verifier()
    init(input: Bool) { self.input = input }

    func perform(_ a: Action) throws -> Object {
        if a.kind == "waitForUpdate" && input {
            defer { updates.disarm() }
            try waitForUpdate(changed: updates.changed, responsive: updates.responsive)
            return ["settled": true]
        }
        updates.disarm()
        try checkStop()
        if a.kind == "look_at_screen" {
            verifier.reset()
            let id = CGMainDisplayID()
            let current = Frame(screen: CGDisplayBounds(id), id: id, window: input ? try? frontWindow() : nil)
            guard #available(macOS 14.0, *) else { throw Failure("Screen capture requires macOS 14 or newer.") }
            let image = try capture(current)
            frame = current
            return ["frame": image]
        }
        guard input else { throw Failure("Input permission unavailable.") }
        if a.kind == "verify", let expected = a.expect { return verifier.verify(expected) }
        try updates.arm()
        try checkStop()
        let verified = try verifier.beforeInput(baseline: a.baseline)
        try checkStop()
        switch a.kind {
        case "type_text":
            guard let text = a.text else { throw Failure("Missing text.") }
            try typeText(text, window: verifier.inputWindow, verified: verified)
        case "press_keys":
            guard let keys = a.keys else { throw Failure("Missing keys.") }
            try shortcut(keys)
        default:
            guard let f = frame else { throw Failure("Take a screenshot first.") }
            frame = nil
            if a.kind == "pointer_path" {
                guard let paths = a.paths, a.mode == "move" || a.mode == "drag" else { throw Failure("Invalid path.") }
                try follow(paths, drag: a.mode == "drag", frame: f)
                return [:]
            }
            guard let x = a.x, let y = a.y else { throw Failure("Missing target.") }
            let target = try f.point(x, y)
            if a.kind == "drag" {
                guard let startX = a.from_x, let startY = a.from_y else { throw Failure("Missing drag origin.") }
                _ = try f.point(startX, startY)
                let dx = x - startX, dy = y - startY
                var points: [Sample] = []
                for i in 0...24 {
                    let x = startX + dx * i / 24
                    let y = startY + dy * i / 24
                    points.append(Sample(x: x, y: y, ms: Int64(i * 12)))
                }
                try follow([Path(points: points)], drag: true, frame: f)
                return [:]
            }
            if a.kind == "click" {
                guard let count = a.count, (1...3).contains(count) else { throw Failure("Invalid click count.") }
                let button: CGMouseButton = a.button == "left" ? .left : a.button == "right" ? .right : .center
                let down: CGEventType = button == .left ? .leftMouseDown : button == .right ? .rightMouseDown : .otherMouseDown
                let up: CGEventType = button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp
                post(try mouse(.mouseMoved, target))
                for i in 1...count {
                    let release = try mouse(up, target, button, Int64(i))
                    try checkStop(0.015)
                    post(try mouse(down, target, button, Int64(i)))
                    post(release)
                }
            } else if a.kind == "scroll" {
                guard let amount = a.amount, let n = Int32(exactly: amount) else { throw Failure("Invalid wheel ticks.") }
                let vertical: Int32 = a.direction == "up" ? n : a.direction == "down" ? -n : 0
                let horizontal: Int32 = a.direction == "left" ? n : a.direction == "right" ? -n : 0
                guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2,
                                          wheel1: vertical, wheel2: horizontal, wheel3: 0) else {
                    throw Failure("Could not create scroll input.")
                }
                event.location = target
                post(try mouse(.mouseMoved, target))
                try checkStop()
                post(event)
            } else if a.kind == "move_mouse" {
                post(try mouse(.mouseMoved, target))
            } else { throw Failure("Unknown desktop action.") }
        }
        return [:]
    }
}

struct Start: Decodable { let input: Bool }
func run() throws {
    guard let line = readLine() else { return }
    let start = try JSONDecoder().decode(Start.self, from: Data(line.utf8))
    guard #available(macOS 14.0, *) else { throw Failure("Tomo requires macOS 14 or newer.") }
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
        throw Failure("Allow Screen Recording for your terminal in Privacy & Security, then restart it.")
    }
    if start.input {
        guard AXIsProcessTrusted() else {
            throw Failure("Allow Accessibility for your terminal in Privacy & Security, then restart it.")
        }
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.35)
    }
    guard CGPreflightListenEventAccess() || CGRequestListenEventAccess() else {
        throw Failure("Allow Input Monitoring for takeover in Privacy & Security, then restart your terminal.")
    }
    let tap = try monitor()
    let desktop = Desktop(input: start.input)
    let queue = DispatchQueue(label: "tomo.desktop")
    DispatchQueue.global().async {
        reply(["ready": true])
        while let line = readLine() {
            queue.async {
                autoreleasepool {
                    do {
                        let action = try JSONDecoder().decode(Action.self, from: Data(line.utf8))
                        reply(try desktop.perform(action), unlessStopped: true)
                    } catch let failure as Failure {
                        updates.disarm()
                        reply(["error": failure.message], unlessStopped: true)
                    } catch {
                        updates.disarm()
                        reply(["error": "Invalid desktop action."], unlessStopped: true)
                    }
                }
            }
        }
        stop(takeover: false)
        queue.async { updates.disarm(); exit(0) }
    }
    withExtendedLifetime(tap) { CFRunLoopRun() }
}

// Run the actual wait loop against a virtual clock, including changes queued
// before the first wait and while the app is answering a readiness check.
func testUpdates() throws {
    func probes(_ times: [Int], busyUntil: Int = 0, latency: Int = 0) throws -> [Int] {
        var events = times[...]
        var clock = 0
        var checks: [Int] = []
        try waitForUpdate(now: { clock }, changed: { limit in
            if let event = events.first, event <= limit {
                clock = max(clock, events.removeFirst())
                return true
            }
            clock = max(clock, limit)
            return false
        }, responsive: { deadline in
            precondition(deadline == 1000 && clock < deadline)
            checks.append(clock)
            clock = min(deadline, clock + latency)
            return clock >= busyUntil
        })
        return checks
    }
    let silent = try probes([])
    let early = try probes([0])
    let burst = try probes([240, 265, 280])
    let busy = try probes([0], busyUntil: 90)
    let duringProbe = try probes([0, 35], latency: 5)
    let churn = try probes(Array(stride(from: 0, through: 1000, by: 10)))
    precondition(silent == [250] && early == [32] && burst == [312])
    precondition(busy == [32, 64, 96] && duringProbe == [32, 69])
    precondition(churn.count == 1 && churn[0] >= 960)
    precondition(appResponded(.success, true) && !appResponded(.success, false))
    precondition(appResponded(.notImplemented, nil) && appResponded(.attributeUnsupported, nil))
    precondition(!appResponded(.cannotComplete, nil))
    do {
        _ = try probes([], busyUntil: 1001, latency: 32)
        throw Failure("Busy app accepted.")
    } catch let failure as Failure where failure.message.contains("still busy") {}

    updates.notify()
    updates.notify()
    let first = try updates.changed(until: 0)
    let second = try updates.changed(until: 0)
    precondition(first && !second)
    stop(takeover: false)
    do {
        _ = try updates.changed(until: 0)
        throw Failure("Stop ignored.")
    } catch let failure as Failure where failure.message == "Stopped." {}
}

// CI exercises the protocol without requesting OS permissions or sending input.
func selfTest() throws {
    let request = Data(#"{"kind":"pointer_path","mode":"drag","paths":[{"points":[{"x":20,"y":10,"ms":0},{"x":40,"y":20,"ms":4294967296}]}]}"#.utf8)
    let action = try JSONDecoder().decode(Action.self, from: request)
    precondition(action.paths?.first?.points.last?.ms == 4294967296)
    precondition(keyCodes["space"] == 49 && keyCodes["cmd"] == 55)
    precondition(compare("To", "Recipient") == "mismatch")
    let frame = Frame(screen: CGRect(x: 0, y: 0, width: 2560, height: 1440), id: 1, window: nil)
    precondition(frame.width == 1440 && frame.height == 810)
    let corner = try frame.mapPixel(1439, 809)
    precondition(corner.x > 2559 && corner.y > 1439 && frame.screen.contains(corner))
    precondition((try? frame.mapPixel(1440, 809)) == nil)
    do {
        _ = try Desktop(input: false).perform(action)
        throw Failure("Input permission ignored.")
    } catch let failure as Failure where failure.message == "Input permission unavailable." {}
    try testUpdates()
    reply(["verified": true])
}

signal(SIGPIPE, SIG_IGN)
do {
    if CommandLine.arguments.contains("--self-test") { try selfTest() }
    else { try run() }
} catch let failure as Failure {
    reply(["error": failure.message])
    exit(1)
} catch {
    reply(["error": "Could not initialize the macOS desktop."])
    exit(1)
}
