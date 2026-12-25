// One process per attempt. Only input requests and results cross the pipe.
import AppKit
import ApplicationServices
import ScreenCaptureKit

struct Failure: Error {
    let message: String
    let detail: String
    let reason: String
    init(_ message: String, detail: String = "exception", reason: String = "failed") {
        self.message = message
        self.detail = detail
        self.reason = reason
    }
}

// One command on the serial worker. Keep posted event counts separate from
// app receipt (CGEvent.post has no success result). Never include AX values.
final class CommandTrace {
    var stage = "command"
    var baselineStage, baselineDetail, recheckStage, recheckDetail, focusRoot: String?
    var activeMatchesFrame: Bool?
    var pathCommand = false
    var pathIndex, sampleIndex: Int?
    var moves = 0, downs = 0, completedPaths = 0
    var release: String?

    func recheckFailure(_ message: String, stage: String?, detail: String?, contradicted: Bool) -> Failure {
        self.stage = "recheck"
        recheckStage = stage
        recheckDetail = detail
        let reason = contradicted ? "changed" : detail == "timeout" ? "timeout" : "unavailable"
        return Failure(message, reason: reason)
    }

    func response(_ error: Error) -> Object {
        let failure = error as? Failure
        var info: Object = ["stage": stage, "reason": failure?.reason ?? "invalid"]
        info["baselineStage"] = baselineStage
        info["baselineDetail"] = baselineDetail
        info["recheckStage"] = recheckStage
        info["recheckDetail"] = recheckDetail
        info["focusRoot"] = focusRoot
        info["activeMatchesFrame"] = activeMatchesFrame
        info["pathIndex"] = pathIndex
        info["sampleIndex"] = sampleIndex
        if pathCommand {
            info["moves"] = moves
            info["downs"] = downs
            info["completedPaths"] = completedPaths
            info["release"] = release
        }
        return ["error": failure?.message ?? "Invalid desktop action.", "failure": info]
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
    let baseline, stroke: String?
    let application, window, name, section, expected_value, token: String?
    let for_field, reportRelease, checkClicks, passive: Bool?
}

typealias Object = [String: Any]
let outputLock = NSLock()
func reply(_ result: Object, unlessStopped: Bool = false) {
    guard var data = try? JSONSerialization.data(withJSONObject: result) else { exit(1) }
    data.append(10)
    outputLock.lock()
    defer { outputLock.unlock() }
    if unlessStopped && (try? checkStop()) == nil { return }
    if result["shutdown"] != nil, #available(macOS 10.15.4, *) {
        // The host may have gone away while a drag still needs release.
        try? FileHandle.standardOutput.write(contentsOf: data)
    } else {
        FileHandle.standardOutput.write(data)
    }
}

// Tag our own events. External input stops the entire attempt, including while
// the model is deciding. The event tap never blocks or records the user's input.
let marker = Int64.random(in: 1...Int64.max)
let stopped = DispatchSemaphore(value: 0)
let stopLock = NSCondition()
var stopping = false
var stoppedAt: TimeInterval?
func stop(takeover: Bool, shortcut: String? = nil) {
    stopLock.lock()
    if stopping { stopLock.unlock(); return }
    stoppedAt = ProcessInfo.processInfo.systemUptime
    stopping = true
    stopped.signal()
    stopLock.broadcast()
    stopLock.unlock()
    if takeover {
        var message: Object = ["takeover": true]
        if let shortcut = shortcut { message["shortcut"] = shortcut }
        reply(message)
    }
}
func checkStop(_ seconds: Double = 0) throws {
    if stopped.wait(timeout: .now() + max(0, seconds)) == .success {
        stopped.signal()
        throw Failure("Stopped.", reason: "cancelled")
    }
}
// A modifier still stops the desktop immediately. Only the companion can
// confirm it was the first edge of an uninterrupted push-to-talk gesture.
func shortcutEdge(_ type: CGEventType, _ event: CGEvent) -> String? {
    guard pillPID != nil, type == .keyDown || type == .flagsChanged,
          event.getIntegerValueField(.eventSourceUnixProcessID) == 0,
          event.getIntegerValueField(.eventSourceUserData) == 0 else { return nil }
    let key = event.getIntegerValueField(.keyboardEventKeycode)
    if type == .keyDown {
        guard key == 100, event.getIntegerValueField(.keyboardEventAutorepeat) == 0 else { return nil }
    } else {
        guard (key == 59 && event.flags.contains(.maskControl)) ||
              (key == 58 && event.flags.contains(.maskAlternate)) else { return nil }
    }
    return String(event.timestamp)
}

func monitor() throws -> CFMachPort {
    let events: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown,
        .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel, .keyDown, .flagsChanged]
    let mask = events.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
        options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, _ in
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput ||
                event.getIntegerValueField(.eventSourceUserData) != marker {
                stop(takeover: true, shortcut: shortcutEdge(type, event))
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
        let reason = status == .cannotComplete ? "timeout" : "unavailable"
        throw Failure(reason, detail: axDetail(status), reason: reason)
    }
    return result
}
func attribute(_ element: AXUIElement, _ key: String) throws -> CFTypeRef {
    var detail = "missing"
    guard let value = try optionalAttribute(element, key, onAbsent: { detail = $0 }) else {
        throw Failure("unavailable", detail: detail, reason: "unavailable")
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
    guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw Failure("unavailable", detail: "invalid", reason: "unavailable") }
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
            throw Failure("Input sent. The foreground app is still busy. Check the screen before continuing.", reason: "busy")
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
        guard id == CGMainDisplayID(), screen == CGDisplayBounds(id) else { throw Failure("Display changed.", reason: "display_changed") }
        return try mapPixel(x, y)
    }
    func mapPixel(_ x: Int, _ y: Int) throws -> CGPoint {
        guard x >= 0, x < width, y >= 0, y < height else { throw Failure("Coordinates outside the screenshot.", reason: "outside") }
        return CGPoint(x: screen.minX + (CGFloat(x) + 0.5) * screen.width / CGFloat(width),
                       y: screen.minY + (CGFloat(y) + 0.5) * screen.height / CGFloat(height))
    }
    func checkWindow(_ trace: CommandTrace? = nil) throws {
        let message = "The foreground window or its bounds changed. Check for partial input."
        trace?.activeMatchesFrame = nil
        guard let window = window, let rect = rect, let current = try? frontWindow() else {
            throw Failure(message, reason: "unavailable")
        }
        let matches = CFEqual(window, current)
        trace?.activeMatchesFrame = matches
        guard matches else { throw Failure(message, reason: "window_changed") }
        guard let currentRect = try? bounds(current) else { throw Failure(message, reason: "unavailable") }
        guard currentRect == rect else { throw Failure(message, reason: "bounds_changed") }
    }
}

// ScreenCaptureKit supplies pixels. Mouse coordinates are display points even on Retina.
@available(macOS 14.0, *)
func capture(_ frame: Frame) throws -> CGImage {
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
          shot.width == frame.width, shot.height == frame.height
    else { throw Failure("Could not capture the main display. Check Screen Recording permission.") }
    return shot
}

// Compare the same screenshot pixels before JPEG encoding. A cropped CGImage
// may share storage with the full image, so render just the clipped patch.
func clickPatch(_ image: CGImage, x: Int, y: Int) -> Data? {
    let area = CGRect(x: x - 4, y: y - 4, width: 8, height: 8)
        .intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard let patch = image.cropping(to: area),
          let context = CGContext(data: nil, width: patch.width, height: patch.height, bitsPerComponent: 8,
                                  bytesPerRow: patch.width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    context.setBlendMode(.copy)
    context.draw(patch, in: CGRect(origin: .zero, size: area.size))
    return withExtendedLifetime(context) {
        context.data.map { Data(bytes: $0, count: patch.width * patch.height * 4) }
    }
}

@available(macOS 14.0, *)
func checkClick(_ frame: Frame, _ original: CGImage, x: Int, y: Int) throws -> Bool {
    _ = try frame.point(x, y)
    try frame.checkWindow()
    try checkStop()
    let current = try capture(frame)
    try checkStop()
    _ = try frame.point(x, y)
    try frame.checkWindow()
    guard let expected = clickPatch(original, x: x, y: y) else { return false }
    return clickPatch(current, x: x, y: y) == expected
}

// Field queries never export the strings they resolve, including hit-tested
// labels. Keep one live binding per helper and consume it on the next request.
struct FieldQuery {
    let application, window, name, expected, token: String
    let section: String?
    let hit: (Frame, CGPoint)?
    let allowFocusFallback: Bool
}

// Present only in the optional GUI host. The CLI has no companion windows.
let pillPID = ProcessInfo.processInfo.environment["TOMO_PILL_PID"].flatMap { pid_t($0) }

struct FieldBinding {
    let query: FieldQuery
    let pid: pid_t
    let window, field: AXUIElement
    let role: String
    let identifier, document: String?
    // From the immediate parent through the inspected window.
    let parents: [AXUIElement]
    let section: AXUIElement?
}

// Swift String equality accepts canonically equivalent spellings. Field
// identifiers, prior text and readback must match the supplied bytes.
private extension String {
    func exactlyMatches<S: StringProtocol>(_ other: S) -> Bool {
        utf8.elementsEqual(other.utf8)
    }
}

final class FieldResolver {
    private var binding: FieldBinding?
    func reset() { binding = nil }

    private enum Issue: String, Error {
        case not_found, ambiguous, incomplete, protected, not_editable, value_mismatch, stale
    }
    private enum HitError: Error {
        case unavailable
    }
    private var deadline = 0
    private func check() throws {
        try checkStop()
        guard milliseconds() < deadline else { throw Issue.incomplete }
    }

    private func pid(_ node: AXUIElement) throws -> pid_t {
        var process: pid_t = 0
        guard AXUIElementGetPid(node, &process) == .success, process > 0 else { throw Issue.incomplete }
        return process
    }

    private func string(_ node: AXUIElement, _ key: String) throws -> String? {
        guard let raw = try optionalAttribute(node, key) else { return nil }
        guard let value = raw as? String else { throw Issue.incomplete }
        return value
    }

    private func name(_ node: AXUIElement) throws -> String? {
        if let title = try string(node, "AXTitle"), !title.isEmpty { return title }
        return try string(node, "AXDescription")
    }

    private func role(_ node: AXUIElement) throws -> String {
        guard let role = try string(node, "AXRole"), !role.isEmpty else { throw Issue.incomplete }
        return role
    }
    private func textRole(_ role: String) -> Bool {
        ["AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField"].contains(role)
    }

    // Check the count before materializing an array and reject partial reads.
    // A missing branch on a container is not evidence that it has no children.
    private func nodes(_ node: AXUIElement, _ key: String, limit: Int, leaf: Bool = false) throws -> [AXUIElement] {
        try check()
        var count = 0
        let status = AXUIElementGetAttributeValueCount(node, key as CFString, &count)
        if leaf && (status == .attributeUnsupported || status == .noValue) { return [] }
        guard status == .success, count >= 0, count <= limit else { throw Issue.incomplete }
        if count == 0 { return [] }
        let items: [CFTypeRef]
        if let raw = try? attribute(node, key), let all = raw as? [CFTypeRef], all.count == count {
            items = all
        } else {
            // Some providers truncate whole-array reads. Request the exact
            // range separately, keeping the original budget and count check.
            try check()
            var range: CFArray?
            var current = 0
            guard AXUIElementCopyAttributeValues(node, key as CFString, 0, count, &range) == .success,
                  let all = range as? [CFTypeRef], all.count == count,
                  AXUIElementGetAttributeValueCount(node, key as CFString, &current) == .success,
                  current == count else { throw Issue.incomplete }
            items = all
        }
        return try items.map {
            guard CFGetTypeID($0) == AXUIElementGetTypeID() else { throw Issue.incomplete }
            return $0 as! AXUIElement
        }
    }

    private func window(_ query: FieldQuery) throws -> (pid_t, AXUIElement) {
        let app = try frontApp()
        let process = try pid(app)
        guard process != pillPID else { throw Issue.stale }
        guard let running = NSRunningApplication(processIdentifier: process),
              running.localizedName?.exactlyMatches(query.application) == true else { throw Issue.not_found }
        let front = try element(app, "AXFocusedWindow")
        guard try role(front) == "AXWindow" else { throw Issue.incomplete }
        var match: AXUIElement?
        for candidate in NSWorkspace.shared.runningApplications where
            candidate.localizedName?.exactlyMatches(query.application) == true {
            let application = AXUIElementCreateApplication(candidate.processIdentifier)
            for item in try nodes(application, "AXWindows", limit: 128) {
                try check()
                guard let title = try string(item, "AXTitle") else { throw Issue.incomplete }
                if title.exactlyMatches(query.window) {
                    guard match == nil else { throw Issue.ambiguous }
                    match = item
                }
            }
        }
        guard let result = match else { throw Issue.not_found }
        guard CFEqual(result, front), try pid(result) == process else { throw Issue.stale }
        return (process, result)
    }

    private func find(_ query: FieldQuery) throws -> FieldBinding {
        let (process, window) = try window(query)
        var match: FieldBinding?
        var queue: [(node: AXUIElement, parent: Int?)] = [(window, nil)]
        var head = 0
        while head < queue.count {
            try check()
            let (node, parent) = queue[head]
            let kind = try role(node)
            if textRole(kind) {
                guard let label = try name(node) else { throw Issue.incomplete }
                if label.exactlyMatches(query.name) {
                    var index = parent
                    var parents: [AXUIElement] = []
                    var section: AXUIElement?
                    while let i = index {
                        try check()
                        let ancestor = queue[i].node
                        parents.append(ancestor)
                        if let wanted = query.section, i != 0, section == nil,
                           try name(ancestor)?.exactlyMatches(wanted) == true { section = ancestor }
                        index = queue[i].parent
                    }
                    if query.section == nil || section != nil {
                        guard match == nil else { throw Issue.ambiguous }
                        match = try FieldBinding(query: query, pid: process, window: window, field: node, role: kind,
                            identifier: string(node, "AXIdentifier"), document: string(window, "AXDocument"),
                            parents: parents, section: section)
                    }
                }
            }
            let leaf = textRole(kind) || ["AXStaticText", "AXImage", "AXButton", "AXCheckBox",
                "AXRadioButton", "AXSlider", "AXLink", "AXScrollBar", "AXSplitter"].contains(kind)
            queue += try nodes(node, "AXChildren", limit: 2048 - queue.count, leaf: leaf).map { ($0, head) }
            head += 1
        }
        guard let match = match else { throw Issue.not_found }
        return match
    }

    // Follow just the inspected path. A newer same-name sibling cannot
    // substitute for this object, even when it reuses the identifier.
    private func checkPath(_ target: FieldBinding) throws {
        var child = target.field
        for parent in target.parents {
            try check()
            if let raw = try optionalAttribute(child, "AXParent") {
                guard CFGetTypeID(raw) == AXUIElementGetTypeID(),
                      CFEqual(raw as! AXUIElement, parent) else { throw Issue.stale }
                // A detached object can still claim its former parent.
                // Honor contradictory evidence from that immediate parent
                // without depending on a second complete tree traversal.
                if CFEqual(child, target.field),
                   let siblings = try? nodes(parent, "AXChildren", limit: 2048),
                   !siblings.contains(where: { CFEqual($0, child) }) { throw Issue.stale }
                try check()
            } else {
                guard try nodes(parent, "AXChildren", limit: 2048).contains(where: { CFEqual($0, child) })
                else { throw Issue.stale }
            }
            child = parent
        }
        if let section = target.section, let label = target.query.section,
           try name(section)?.exactlyMatches(label) != true { throw Issue.stale }
    }

    private func checkFocus(_ field: AXUIElement) throws {
        guard try attribute(field, "AXFocused") as? Bool == true,
              try CFEqual(element(AXUIElementCreateSystemWide(), "AXFocusedUIElement"), field)
        else { throw Issue.stale }
    }

    private enum Method { case direct, selection, keyboard }
    private func checkProtection(_ field: AXUIElement, _ expectedRole: String) throws {
        let kind = try role(field)
        var absent = ""
        let subrole = try optionalAttribute(field, "AXSubrole", onAbsent: { absent = $0 })
        let protected = try optionalAttribute(field, "AXProtectedContent")
        guard subrole == nil || subrole is String, protected == nil || protected is Bool else { throw Issue.incomplete }
        if kind == "AXSecureTextField" || subrole as? String == "AXSecureTextField" || protected as? Bool == true {
            throw Issue.protected
        }
        guard kind == expectedRole else { throw Issue.stale }
        // AXNoValue means the provider supports subroles but reports none.
        // AXAttributeUnsupported alone cannot rule out a secure text field.
        guard absent == "missing" || protected as? Bool == false ||
              ["AXSearchField", "AXTextField", "AXTextArea"].contains(subrole as? String ?? "") else {
            throw Issue.incomplete
        }
    }

    private func checkEnabled(_ field: AXUIElement) throws {
        guard let enabled = try attribute(field, "AXEnabled") as? Bool else { throw Issue.incomplete }
        guard enabled else { throw Issue.not_editable }
    }

    private func inputMethod(_ target: FieldBinding) throws -> Method {
        let field = target.field
        try checkEnabled(field)
        var settable: DarwinBoolean = false
        let status = AXUIElementIsAttributeSettable(field, "AXValue" as CFString, &settable)
        guard status == .success || status == .attributeUnsupported else { throw Issue.incomplete }
        if status == .success && settable.boolValue { return .direct }
        // An enabled, focused text role can also be read-only. Require
        // positive evidence of editing support before considering key events.
        guard target.query.expected.isEmpty,
              AXUIElementIsAttributeSettable(field, "AXSelectedText" as CFString, &settable) == .success,
              settable.boolValue else { throw Issue.not_editable }
        // With an empty field and empty selection we can insert directly
        // on the object. If selection text isn't exposed, require focus.
        if let selection = try string(field, "AXSelectedText") {
            guard selection.isEmpty else { throw Issue.stale }
            return .selection
        }
        try checkFocus(field)
        return .keyboard
    }

    private func validate(_ target: FieldBinding) throws {
        try check()
        let query = target.query, process = target.pid, field = target.field, window = target.window
        guard try pid(window) == process, try CFEqual(frontWindow(), window),
              NSRunningApplication(processIdentifier: process)?.localizedName?.exactlyMatches(query.application) == true,
              try role(window) == "AXWindow", try string(window, "AXTitle")?.exactlyMatches(query.window) == true,
              try string(window, "AXDocument") == target.document,
              try pid(field) == process, try CFEqual(element(field, "AXWindow"), window),
              try name(field)?.exactlyMatches(query.name) == true,
              try string(field, "AXIdentifier") == target.identifier,
              try (optionalAttribute(field, "AXHidden") as? Bool) != true,
              try (optionalAttribute(window, "AXMinimized") as? Bool) != true,
              try bounds(field).intersects(bounds(window).intersection(CGDisplayBounds(CGMainDisplayID()))) else {
            throw Issue.stale
        }
        try checkPath(target)
        if let (frame, point) = query.hit {
            do {
                guard try CFEqual(hitTest(frame, point), field) else { throw Issue.stale }
            } catch HitError.unavailable where query.allowFocusFallback {
                guard try bounds(field).contains(point) else { throw Issue.stale }
                try checkFocus(field)
            }
        }
        try checkProtection(field, target.role)
    }

    private func value(_ target: FieldBinding) throws -> String {
        try check()
        guard let value = try string(target.field, "AXValue") else { throw Issue.incomplete }
        try check()
        return value
    }

    private func current(_ target: FieldBinding) throws -> String {
        let observed = try value(target)
        guard try CFEqual(frontWindow(), target.window),
              try string(target.window, "AXDocument") == target.document else { throw Issue.stale }
        try check()
        return observed
    }

    private func result(_ status: String, _ method: Method? = nil, _ evidence: String? = nil) -> Object {
        var report = ["status": status]
        if let method = method { report["method"] = method == .keyboard ? "keyboard" : "direct" }
        report["evidence"] = evidence
        return ["field": report]
    }

    private func reconcile(_ target: FieldBinding, _ text: String, _ method: Method) -> Object {
        // A setter timeout does not establish failure. Re-read the same
        // object, once more after a short delay only if still unresolved.
        for attempt in 0...1 {
            do {
                if attempt == 1 { try checkStop(0.05) }
                try validate(target)
                let observed = try current(target)
                if observed.exactlyMatches(text) { return result("written", method) }
                if attempt == 1 {
                    return result("uncertain", method, observed.exactlyMatches(target.query.expected) ? "unchanged" : "changed")
                }
            } catch let issue as Issue where issue != .incomplete {
                break
            } catch { continue }
        }
        return result("uncertain", method)
    }

    private func write(_ target: FieldBinding, _ text: String) throws -> Object {
        try validate(target)
        try checkEnabled(target.field)
        let observed = try current(target)
        // The provider may change role or protection while reading text.
        try checkProtection(target.field, target.role)
        let method = try inputMethod(target)
        guard observed.exactlyMatches(target.query.expected) else { throw Issue.value_mismatch }
        if observed.exactlyMatches(text) { return result("written") }
        switch method {
        case .direct, .selection:
            let attribute = method == .direct ? "AXValue" : "AXSelectedText"
            // AX has no atomic compare-and-set. Catch edits during the
            // foreground check, with no AX calls between the final read
            // and the object-bound setter. A later change can still race.
            guard try value(target).exactlyMatches(observed) else { throw Issue.value_mismatch }
            try check()
            _ = AXUIElementSetAttributeValue(target.field, attribute as CFString, text as CFString)
        case .keyboard:
            // Never invoke Return or Tab as a side effect of typing.
            guard text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil else { throw Issue.not_editable }
            var prefix = ""
            do {
                for character in text {
                    if !prefix.isEmpty {
                        try validate(target)
                        _ = try inputMethod(target)
                    }
                    let observed = try value(target)
                    if !observed.exactlyMatches(prefix) {
                        // The last event may still be queued. Only wait for
                        // that event, never resend a character or erase text.
                        guard !prefix.isEmpty, observed.exactlyMatches(prefix.dropLast())
                        else { throw Issue.value_mismatch }
                        try checkStop(0.05)
                        try validate(target)
                        _ = try inputMethod(target)
                        guard try value(target).exactlyMatches(prefix) else { throw Issue.value_mismatch }
                    }
                    try checkProtection(target.field, target.role)
                    try checkFocus(target.field)
                    try check()
                    try key(0, [], String(character))
                    prefix.append(character)
                    try checkStop(0.004)
                }
            } catch {
                if prefix.isEmpty { throw error }
                // A prefix may have landed. Never send it again.
            }
        }
        return reconcile(target, text, method)
    }

    private func hitTest(_ frame: Frame, _ point: CGPoint) throws -> AXUIElement {
        guard let window = frame.window, (try? frame.checkWindow()) != nil else { throw Issue.stale }
        guard frame.rect?.contains(point) == true else { throw Issue.not_found }
        var hit: AXUIElement?
        let status = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit)
        if status == .noValue { throw Issue.not_found }
        guard status == .success, var node = hit else { throw HitError.unavailable }
        for _ in 0..<64 {
            try check()
            if CFEqual(node, window) { throw Issue.not_found }
            if try textRole(role(node)) {
                guard try CFEqual(element(node, "AXWindow"), window),
                      try bounds(node).contains(point) else { throw Issue.stale }
                return node
            }
            node = try element(node, "AXParent")
        }
        throw Issue.incomplete
    }

    func perform(_ a: Action, frame: Frame?, input: Bool) -> Object {
        let previous = binding
        reset()
        guard AXIsProcessTrusted(), let token = a.token, !token.isEmpty else { return result("incomplete") }
        deadline = milliseconds() + 5000
        do {
            try check()
            if a.kind == "write_field" {
                guard input, let previous = previous, previous.query.token == token, let text = a.text else {
                    return result("stale")
                }
                return try write(previous, text)
            }
            var application = a.application, title = a.window, label = a.name
            let exact = application != nil && title != nil && label != nil
            var location: (Frame, CGPoint)?
            var hit: AXUIElement?
            if a.kind == "inspect_field_at" {
                guard let frame = frame, let window = frame.window, let x = a.x, let y = a.y else { throw Issue.stale }
                let point = try frame.point(x, y)
                do {
                    let node = try hitTest(frame, point)
                    hit = node
                    guard let app = try NSRunningApplication(processIdentifier: pid(window))?.localizedName,
                          let current = try string(window, "AXTitle"), let field = try name(node) else { throw Issue.not_found }
                    guard a.application?.exactlyMatches(app) != false,
                          a.window?.exactlyMatches(current) != false,
                          a.name?.exactlyMatches(field) != false else { throw Issue.stale }
                    (application, title, label) = (app, current, field)
                } catch HitError.unavailable {
                    guard exact else { throw Issue.incomplete }
                }
                location = (frame, point)
            }
            guard let application, let title, let label, let expected = a.expected_value,
                  [application, title, label, a.section].compactMap({ $0 }).allSatisfy({
                      !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                  }) else { throw Issue.incomplete }
            let query = FieldQuery(application: application, window: title, name: label, expected: expected, token: token,
                                   section: a.section, hit: location, allowFocusFallback: exact)
            let target = try find(query)
            if let hit = hit, !CFEqual(hit, target.field) { throw Issue.stale }
            try validate(target)
            _ = try inputMethod(target)
            let observed = try current(target)
            guard observed.exactlyMatches(expected) else { throw Issue.value_mismatch }
            if input { binding = target }
            return result("ready")
        } catch let issue as Issue {
            return result(issue == .not_found && a.kind == "write_field" ? "stale" : issue.rawValue)
        } catch { return result("incomplete") }
    }
}

func post(_ event: CGEvent) {
    event.setIntegerValueField(.eventSourceUserData, value: marker)
    event.post(tap: .cgSessionEventTap)
}

// An always-on-top, nonactivating button can receive a click even though
// another app owns keyboard focus. Check the point before pressing too.
func checkPill(_ point: CGPoint? = nil) throws {
    guard let pill = pillPID else { return }
    guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != pill
    else { throw Failure("Focus the target app outside Tomo.", reason: "own_controls") }
    if let p = point {
        var hit: AXUIElement?
        var owner: pid_t = 0
        if AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success,
           let hit = hit, AXUIElementGetPid(hit, &owner) == .success, owner == pill {
            throw Failure("Pointer targets Tomo.", reason: "own_controls")
        }
    }
    try checkStop()
}

func mouse(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left, _ count: Int64 = 0) throws -> CGEvent {
    switch type {
    case .leftMouseDown, .rightMouseDown, .otherMouseDown: try checkPill(point)
    case .leftMouseUp, .rightMouseUp, .otherMouseUp: break // always allow release
    default: try checkPill()
    }
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    else { throw Failure("Could not create mouse input.", reason: "event_creation") }
    if count > 0 { event.setIntegerValueField(.mouseEventClickState, value: count) }
    return event
}

func routesFor(_ paths: [Path], drag: Bool, frame: Frame, trace: CommandTrace) throws -> [[(point: CGPoint, time: Double)]] {
    trace.stage = "validate"
    return try paths.enumerated().map { index, path in
        trace.pathIndex = index
        return try path.points.enumerated().map { i, sample -> (point: CGPoint, time: Double) in
            trace.sampleIndex = i
            let pos = try frame.point(sample.x, sample.y)
            if drag && frame.rect?.contains(pos) != true {
                throw Failure("Drag leaves the focused window.", reason: frame.rect == nil ? "unavailable" : "outside")
            }
            return (pos, Double(sample.ms) / 1000)
        }
    }
}

// An overlay can cover the starting point without changing the front window.
func checkStrokeStart(_ point: CGPoint, frame: Frame) throws {
    try checkStop()
    var hit: AXUIElement?
    let message = "Cannot confirm the drawing target."
    guard let window = frame.window else { throw Failure(message, reason: "missing") }
    let status = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit)
    guard status == .success, let node = hit else {
        throw Failure(message, reason: status == .cannotComplete ? "timeout" : "unavailable")
    }
    if !CFEqual(node, window) {
        guard try CFEqual(element(node, "AXWindow"), window) else { throw Failure("Another window covers the stroke.", reason: "covered") }
    }
}

func preflight(_ paths: [Path], frame: Frame, trace: CommandTrace) throws {
    trace.stage = "validate"
    try frame.checkWindow(trace)
    let routes = try routesFor(paths, drag: true, frame: frame, trace: trace)
    for (index, route) in routes.enumerated() {
        trace.pathIndex = index
        trace.sampleIndex = 0
        guard let first = route.first else { throw Failure("Empty path.", reason: "invalid") }
        try checkStrokeStart(first.point, frame: frame)
        try checkPill(first.point)
    }
}

func follow(_ paths: [Path], drag: Bool, frame: Frame, reportRelease: Bool, stroke: Bool = false, trace: CommandTrace) throws {
    let routes = try routesFor(paths, drag: drag, frame: frame, trace: trace)
    do {
        for route in routes {
            trace.pathIndex = trace.completedPaths
            trace.sampleIndex = 0
            if drag { trace.release = "not_attempted" }
            trace.stage = "position"
            guard let first = route.first else { throw Failure("Empty path.", reason: "invalid") }
            try frame.checkWindow(trace)
            try checkStop()
            post(try mouse(.mouseMoved, first.point))
            trace.moves += 1
            trace.stage = "release"
            let up = try mouse(.leftMouseUp, first.point)
            if drag {
                trace.stage = "down"
                if stroke { try checkStrokeStart(first.point, frame: frame) }
                try frame.checkWindow(trace)
                try checkStop()
                post(try mouse(.leftMouseDown, first.point))
                trace.downs += 1
            }
            defer {
                if drag {
                    // Release where the user took over, without returning to the planned path.
                    if (try? checkStop()) == nil, let cursor = CGEvent(source: nil) { up.location = cursor.location }
                    post(up)
                    trace.release = "posted"
                    if reportRelease {
                        let now = ProcessInfo.processInfo.systemUptime
                        stopLock.lock()
                        let start = stoppedAt
                        stopLock.unlock()
                        var message: Object = ["released": true]
                        if let start = start, start <= now { message["stopToReleaseMs"] = Int((now - start) * 1000) }
                        reply(message)
                    }
                }
            }
            let start = ProcessInfo.processInfo.systemUptime
            var nextCheck = start
            trace.stage = "sample"
            for (index, sample) in route.enumerated().dropFirst() {
                trace.sampleIndex = index
                let deadline = start + sample.time
                repeat {
                    try checkStop(min(0.05, deadline - ProcessInfo.processInfo.systemUptime))
                    if ProcessInfo.processInfo.systemUptime >= nextCheck {
                        try frame.checkWindow(trace)
                        nextCheck = ProcessInfo.processInfo.systemUptime + 0.05
                    }
                } while ProcessInfo.processInfo.systemUptime < deadline
                try checkStop()
                up.location = sample.point
                post(try mouse(drag ? .leftMouseDragged : .mouseMoved, sample.point))
                trace.moves += 1
            }
            trace.completedPaths += 1
        }
    } catch let failure as Failure {
        throw Failure("\(failure.message) Completed \(trace.completedPaths) of \(routes.count) paths.", reason: failure.reason)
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
    else { throw Failure("Could not create keyboard input.", reason: "event_creation") }
    down.flags = flags
    up.flags = flags
    if let text = text {
        let units = Array(text.utf16)
        down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        up.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    }
    try checkStop()
    try checkPill()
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
func typeText(_ text: String, window: AXUIElement?, verified: FocusTarget?, trace: CommandTrace = CommandTrace()) throws {
    let app = try verified == nil && window == nil ? frontApp() : nil
    for character in text {
        if let target = verified {
            var info: Object = [:]
            var stage = ""
            do {
                _ = try target.checkSafety(&info, stage: &stage)
                let current = try focusedTarget(&stage)
                stage = "target_identity"
                guard target.matches(current) else { throw Failure("target_changed", detail: "changed") }
            } catch {
                let detail = (error as? Failure)?.detail ?? "exception"
                throw trace.recheckFailure("Target changed or unavailable. Check for partial text.",
                    stage: stage, detail: detail, contradicted: detail == "changed" || detail == "mismatch")
            }
        } else if let window = window {
            guard try CFEqual(window, frontWindow()) else { throw Failure("Window changed. Check for partial text.", reason: "window_changed") }
        } else if let app = app {
            guard try CFEqual(app, frontApp()) else { throw Failure("Application changed. Check for partial text.", reason: "changed") }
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
    func beforeInput(baseline: String?, stroke: String? = nil, frameWindow: AXUIElement? = nil,
                     trace: CommandTrace = CommandTrace()) throws -> FocusTarget? {
        let previous = verified
        if let previous = previous {
            let result = verify(previous.expected, bound: previous.target)
            guard verified != nil else {
                let info = result["verification"] as? Object
                throw trace.recheckFailure("Target changed after verification. Check the screen.",
                    stage: info?["stage"] as? String, detail: info?["detail"] as? String,
                    contradicted: info?["outcome"] as? String == "contradicted")
            }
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
            trace.baselineStage = baselineIssue?.stage
            trace.baselineDetail = baselineIssue?.detail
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
        if let stroke = stroke {
            let target = stroke == "first" ? inputTarget : previous?.target
            let matches = frameWindow.flatMap { original in target?.window.map { CFEqual(original, $0) } }
            if let matches = matches { trace.focusRoot = matches ? "same" : "conflict" }
            else if baselineIssue?.detail == "missing" { trace.focusRoot = "missing" }
            guard matches == true, stroke == "first" || previous?.expected.mode == "same" else {
                trace.stage = "drawing_target"
                // A reused binding supplies a focus window, not a new foreground observation.
                if previous == nil, let original = frameWindow, let active = inputWindow {
                    trace.activeMatchesFrame = CFEqual(original, active)
                }
                let reason: String
                if let matches = matches { reason = matches ? "invalid" : "conflict" }
                else if let detail = baselineIssue?.detail, detail != "missing" {
                    reason = detail == "timeout" ? "timeout" : "unavailable"
                } else { reason = "missing" }
                throw Failure("Cannot confirm the drawing target.", reason: reason)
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
    private var clickReference: CGImage?
    // Keep the original geometry only for the next verified stroke.
    private var strokeFrame: Frame?
    let verifier = Verifier()
    let fields = FieldResolver()
    init(input: Bool) { self.input = input }

    private func screenshot(_ a: Action) throws -> Object {
        let passive = a.passive == true
        let id = CGMainDisplayID()
        // A passive sample never binds a window or changes a click reference.
        let trackWindow = !passive && (input || (a.for_field == true && AXIsProcessTrusted()))
        let current = Frame(screen: CGDisplayBounds(id), id: id, window: trackWindow ? try? frontWindow() : nil)
        guard #available(macOS 14.0, *) else { throw Failure("Screen capture requires macOS 14 or newer.") }
        let shot = try capture(current)
        guard let data = NSBitmapImageRep(cgImage: shot).representation(using: .jpeg, properties: [.compressionFactor: 0.8])
        else { throw Failure("Could not encode the screenshot.") }
        if !passive {
            if input && a.checkClicks == true { clickReference = shot }
            frame = current
        }
        let image: Object = ["width": current.width, "height": current.height,
                             "mimeType": "image/jpeg", "data": data.base64EncodedString()]
        return ["frame": image]
    }

    func perform(_ a: Action, trace: CommandTrace = CommandTrace()) throws -> Object {
        if a.kind == "pointer_path" || a.kind == "preflight_strokes" || a.kind == "drag" {
            trace.pathCommand = true
            if a.kind != "pointer_path" || a.mode == "drag" { trace.release = "not_attempted" }
        }
        if a.kind == "look_at_screen" { trace.stage = "capture" }
        if a.kind == "look_at_screen" && a.passive == true {
            try checkStop()
            return try screenshot(a)
        }
        let previousFrame = strokeFrame
        if a.kind != "waitForUpdate" && a.kind != "verify" { strokeFrame = nil }
        if a.kind == "inspect_field" || a.kind == "inspect_field_at" || a.kind == "write_field" {
            updates.disarm()
            verifier.reset()
            if a.kind == "write_field" { frame = nil; clickReference = nil }
            return fields.perform(a, frame: frame, input: input)
        }
        fields.reset()
        if a.kind == "waitForUpdate" && input {
            trace.stage = "wait"
            defer { updates.disarm() }
            try waitForUpdate(changed: updates.changed, responsive: updates.responsive)
            return ["settled": true]
        }
        updates.disarm()
        try checkStop()
        if a.kind == "look_at_screen" {
            clickReference = nil
            verifier.reset()
            return try screenshot(a)
        }
        guard input else { throw Failure("Input permission unavailable.", reason: "permission") }
        if a.kind == "check_click" {
            guard #available(macOS 14.0, *), let f = frame, let original = clickReference,
                  let x = a.x, let y = a.y else { return ["matches": false] }
            return ["matches": (try? checkClick(f, original, x: x, y: y)) ?? false]
        }
        if a.kind == "verify", let expected = a.expect { return verifier.verify(expected) }
        if a.kind == "preflight_strokes" {
            trace.stage = "validate"
            guard let f = frame, let paths = a.paths else { throw Failure("Missing drawing target.", reason: "missing") }
            try preflight(paths, frame: f, trace: trace)
            return ["preflighted": true]
        }
        clickReference = nil
        trace.stage = "validate"
        let actionFrame: Frame?
        if let stroke = a.stroke {
            guard a.kind == "pointer_path", a.mode == "drag", a.paths?.count == 1 else { throw Failure("Invalid stroke.", reason: "invalid") }
            actionFrame = stroke == "first" ? frame : previousFrame
        } else { actionFrame = frame }
        try updates.arm()
        try checkStop()
        let verified = try verifier.beforeInput(baseline: a.baseline, stroke: a.stroke, frameWindow: actionFrame?.window, trace: trace)
        try checkStop()
        trace.stage = "input"
        switch a.kind {
        case "type_text":
            guard let text = a.text else { throw Failure("Missing text.") }
            try typeText(text, window: verifier.inputWindow, verified: verified, trace: trace)
        case "press_keys":
            guard let keys = a.keys else { throw Failure("Missing keys.") }
            try shortcut(keys)
        default:
            trace.stage = "validate"
            guard let f = actionFrame else { throw Failure("Take a screenshot first.", reason: "missing") }
            frame = nil
            if a.kind == "pointer_path" {
                guard let paths = a.paths, a.mode == "move" || a.mode == "drag" else { throw Failure("Invalid path.", reason: "invalid") }
                try follow(paths, drag: a.mode == "drag", frame: f, reportRelease: a.reportRelease == true,
                           stroke: a.stroke != nil, trace: trace)
                if a.stroke == "first" || a.stroke == "next" { strokeFrame = f }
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
                try follow([Path(points: points)], drag: true, frame: f, reportRelease: a.reportRelease == true, trace: trace)
                return [:]
            }
            if a.kind == "click" {
                guard let count = a.count, (1...3).contains(count) else { throw Failure("Invalid click count.") }
                let button: CGMouseButton = a.button == "left" ? .left : a.button == "right" ? .right : .center
                let down: CGEventType = button == .left ? .leftMouseDown : button == .right ? .rightMouseDown : .otherMouseDown
                let up: CGEventType = button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp
                trace.stage = "position"
                post(try mouse(.mouseMoved, target))
                for i in 1...count {
                    trace.stage = "release"
                    let release = try mouse(up, target, button, Int64(i))
                    trace.stage = "down"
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
                    throw Failure("Could not create scroll input.", reason: "event_creation")
                }
                event.location = target
                trace.stage = "position"
                post(try mouse(.mouseMoved, target))
                trace.stage = "input"
                try checkStop()
                try checkPill(target)
                post(event)
            } else if a.kind == "move_mouse" {
                trace.stage = "position"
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
    if AXIsProcessTrusted() {
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.35)
    } else if start.input {
        throw Failure("Allow Accessibility for your terminal in Privacy & Security, then restart it.")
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
                    let trace = CommandTrace()
                    do {
                        let action = try JSONDecoder().decode(Action.self, from: Data(line.utf8))
                        reply(try desktop.perform(action, trace: trace), unlessStopped: true)
                    } catch {
                        updates.disarm()
                        reply(trace.response(error), unlessStopped: true)
                    }
                }
            }
        }
        stop(takeover: false)
        reply(["shutdown": "eof"])
        queue.async {
            reply(["shutdown": "cleanup_start"])
            updates.disarm()
            reply(["shutdown": "cleanup_end"])
            exit(0)
        }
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
