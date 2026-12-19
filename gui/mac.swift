// The tap and command handler share the main run loop. Only gesture edges,
// safe inset and command success leave this process. EOF removes the tap.
import Foundation

// A matching first timestamp lets the desktop host distinguish this gesture
// from a prior takeover. Do not carry it across unrelated physical input.
struct FirstEdge {
    private var first: (key: Int, time: UInt64)?
    mutating func reset() { first = nil }
    mutating func press(_ key: Int, time: UInt64, f8: Bool) -> String? {
        let prior = first
        reset()
        if f8 { return key == 100 ? String(time) : nil }
        guard key == 58 || key == 59 else { return nil }
        if let start = prior, start.key != key { return String(start.time) }
        first = (key, time)
        return nil
    }
}

struct Shortcut {
    let f8: Bool
    private(set) var pending = false
    private(set) var recording = false
    private(set) var awaitRelease = false
    private var cancelled = false
    var canSubmit: Bool { !cancelled && !awaitRelease }

    init(f8: Bool) { self.f8 = f8 }
    var keys: Set<Int> { f8 ? [100] : [58, 59] } // F8 or left Option + left Control
    func matches(_ held: Set<Int>) -> Bool {
        held == keys || (f8 && held == [63, 100]) // Fn on a media-key keyboard
    }

    mutating func key(_ code: Int, down: Bool, held: Set<Int>) -> String? {
        if !pending {
            guard down, !awaitRelease, keys.contains(code), matches(held) else { return nil }
            pending = true
            recording = true
            awaitRelease = true
            return "down"
        }
        if recording && !down && keys.contains(code) {
            recording = false
            return "up"
        }
        if down && (!recording || !keys.contains(code)) { return cancel() }
        return nil
    }

    mutating func cancel() -> String? {
        guard pending && !cancelled else { return nil }
        recording = false
        cancelled = true
        return "cancel"
    }

    mutating func clear() -> String? {
        guard awaitRelease && !recording else { return nil }
        awaitRelease = false
        return "clear"
    }

    mutating func done() {
        recording = false
        pending = false
        cancelled = false
    }
}

func selfTest() {
    var edge = FirstEdge()
    precondition(edge.press(59, time: 1000, f8: false) == nil)
    precondition(edge.press(58, time: 1020, f8: false) == "1000")
    precondition(edge.press(58, time: 2000, f8: false) == nil)
    edge.reset() // unrelated motion, release, scroll
    precondition(edge.press(59, time: 2020, f8: false) == nil)
    precondition(edge.press(24, time: 2030, f8: false) == nil)
    precondition(edge.press(58, time: 2040, f8: false) == nil)
    precondition(edge.press(100, time: UInt64.max, f8: true) == String(UInt64.max))
    var s = Shortcut(f8: false)
    precondition(s.key(59, down: true, held: [59]) == nil)
    precondition(s.key(61, down: true, held: [59, 61]) == nil)
    precondition(s.key(58, down: true, held: [59, 58, 55]) == nil)
    precondition(s.key(58, down: true, held: [59, 58]) == "down")
    precondition(s.key(59, down: false, held: [58]) == "up")
    precondition(s.key(58, down: false, held: []) == nil)
    precondition(s.clear() == "clear")
    precondition(s.key(53, down: true, held: [53]) == "cancel")
    precondition(!s.canSubmit && s.pending)
    precondition(s.cancel() == nil)
    s.done()
    precondition(s.canSubmit && !s.pending)
    precondition(s.key(59, down: true, held: [58, 59]) == "down")
    precondition(s.key(1, down: true, held: [58, 59, 1]) == "cancel")
    s.done()
    precondition(s.key(59, down: true, held: [58, 59]) == nil)
    precondition(s.clear() == "clear")
    var f = Shortcut(f8: true)
    precondition(f.key(100, down: true, held: [100, 63]) == "down")
    precondition(f.key(100, down: true, held: [100, 63]) == nil)
    precondition(f.key(100, down: false, held: [63]) == "up")
    precondition(f.cancel() == "cancel")
    precondition(f.key(100, down: false, held: []) == nil)
    precondition(f.clear() == "clear")
    precondition(f.clear() == nil)
    print("verified")
}

#if os(macOS)
import AppKit
import ApplicationServices

func send(_ message: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { exit(1) }
    data.append(10)
    FileHandle.standardOutput.write(data)
}
func emit(_ event: String?) {
    if let event = event { send(["event": event]) }
}
func fail(_ message: String) -> Never {
    send(["event": "error", "message": message])
    exit(1)
}

// Sample physical state at a candidate shortcut or safety check only. No
// keyboard history. Caps Lock's latched value isn't a held modifier.
func heldKeys() -> Set<Int> {
    Set((0..<128).filter { $0 != 57 && CGEventSource.keyState(.hidSystemState, key: CGKeyCode($0)) })
}
func mouseDown() -> Bool {
    CGEventSource.buttonState(.hidSystemState, button: .left) ||
    CGEventSource.buttonState(.hidSystemState, button: .right) ||
    CGEventSource.buttonState(.hidSystemState, button: .center)
}

var gesture = Shortcut(f8: CommandLine.arguments.last == "f8")
var firstEdge = FirstEdge()
var consumed: Set<Int> = []
var watchMouse = false
var missedRelease = false
func handle(_ type: CGEventType, _ event: CGEvent) -> Bool {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        emit(gesture.cancel())
        fail("Shortcut disabled by macOS. Restart Tomo or disable voice.")
    }
    // Never start from a posted CGEvent, including the desktop helper's own input.
    guard event.getIntegerValueField(.eventSourceUnixProcessID) == 0,
          event.getIntegerValueField(.eventSourceUserData) == 0 else { return false }
    if type != .flagsChanged && type != .keyDown && type != .keyUp {
        if watchMouse {
            watchMouse = false
            emit("mouse")
        }
        firstEdge.reset()
        if gesture.pending { emit(gesture.cancel()) }
        return false
    }
    let code = Int(event.getIntegerValueField(.keyboardEventKeycode))
    let repeating = type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) != 0
    let down = type == .flagsChanged
        ? CGEventSource.keyState(.hidSystemState, key: CGKeyCode(code))
        : type == .keyDown
    var shortcut: String?
    if !gesture.pending && !gesture.awaitRelease && down && !repeating {
        shortcut = firstEdge.press(code, time: event.timestamp, f8: gesture.f8)
    } else { firstEdge.reset() }
    if consumed.contains(code) {
        if type == .keyUp {
            consumed.remove(code)
            emit(gesture.key(code, down: false, held: []))
        }
        return true
    }
    if !gesture.pending && !gesture.keys.contains(code) { return false }
    if repeating { return false }
    if !gesture.pending && (!down || mouseDown()) { return false }
    if !gesture.pending && !gesture.f8 && !event.flags.contains([.maskControl, .maskAlternate]) { return false }
    let held = gesture.pending ? [] : heldKeys()
    let edge = gesture.key(code, down: down, held: held)
    if edge == "down" {
        firstEdge.reset()
        if let shortcut = shortcut { send(["event": "down", "shortcut": shortcut]) }
        else { emit(edge) }
    } else { emit(edge) }
    // Let both modifier transitions pass. Consume Escape and F8 in matched
    // down/up pairs so neither types into the application underneath.
    if (code == 53 && edge == "cancel") || (code == 100 && edge == "down") {
        consumed.insert(code)
        return true
    }
    return false
}

var tap: CFMachPort?
var releaseTimer: Timer?
func disableVoice() {
    watchMouse = false
    releaseTimer?.invalidate()
    releaseTimer = nil
    if let tap = tap { CFMachPortInvalidate(tap) }
    tap = nil
    gesture = Shortcut(f8: CommandLine.arguments.last == "f8")
    firstEdge.reset()
    consumed.removeAll()
    missedRelease = false
}

func installTap() -> CFMachPort? {
    let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown,
                                 .otherMouseDown, .leftMouseUp, .rightMouseUp, .otherMouseUp,
                                 .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
    let mask = events.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    guard AXIsProcessTrusted(), CGPreflightListenEventAccess(),
          let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
            options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, _ in
                handle(type, event) ? nil : Unmanaged.passUnretained(event)
            }, userInfo: nil) else {
        return nil
    }
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    // Fail closed if a release was missed, e.g. Secure Keyboard Entry started.
    releaseTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
        guard gesture.awaitRelease else { return }
        let held = heldKeys()
        // HID state can change just before the release reaches the tap.
        if gesture.recording && !gesture.matches(held) {
            if !missedRelease { missedRelease = true; return }
            consumed.removeAll()
            emit(gesture.cancel())
        }
        missedRelease = false
        if held.isEmpty && !mouseDown() { emit(gesture.clear()) }
    }
    return tap
}

struct Request: Decodable { let id: Int; let command: String }
var remembered: NSRunningApplication?
var authorized: NSRunningApplication?
func command(_ request: Request, pill: pid_t) {
    func reply(_ ok: Bool) { send(["id": request.id, "ok": ok]) }
    let app = NSWorkspace.shared.frontmostApplication
    let external = app.map { !$0.isTerminated && $0.processIdentifier != pill } ?? false
    switch request.command {
    case "voice-on":
        if tap == nil && CommandLine.arguments.last != "off" { tap = installTap() }
        reply(tap != nil)
    case "watch-mouse", "unwatch-mouse":
        watchMouse = request.command == "watch-mouse" && tap != nil
        reply(request.command == "unwatch-mouse" || watchMouse)
    case "voice-off":
        disableVoice()
        reply(true)
    case "review":
        let ok = gesture.pending && gesture.canSubmit && external && app == authorized &&
            heldKeys().isEmpty && !mouseDown()
        gesture.done()
        remembered = ok ? app : nil
        reply(ok)
    case "remember":
        remembered = external ? app : nil
        reply(external)
    case "restore":
        defer { remembered = nil }
        guard let target = remembered, !target.isTerminated else { return reply(false) }
        if app == target { return reply(true) }
        guard app?.processIdentifier == pill else { return reply(false) }
        // Activation is asynchronous. A user switch wins over our request.
        _ = target.activate(options: [])
        func verify(_ remaining: Int) {
            let current = NSWorkspace.shared.frontmostApplication
            if remaining == 0 || current?.processIdentifier != pill { return reply(current == target) }
            // Sonoma can decline a background activation request. Only
            // retry while Tomo is still active, using existing AX access.
            if remaining == 12 && !target.isTerminated && AXIsProcessTrusted() {
                let remote = AXUIElementCreateApplication(target.processIdentifier)
                AXUIElementSetMessagingTimeout(remote, 0.25)
                _ = AXUIElementSetAttributeValue(remote, "AXFrontmost" as CFString, kCFBooleanTrue)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(25)) { verify(remaining - 1) }
        }
        verify(20)
    case "check", "confirm":
        guard external && gesture.canSubmit && heldKeys().isEmpty && !mouseDown() else { return reply(false) }
        if request.command == "check" { authorized = app }
        reply(app == authorized)
    case "done":
        gesture.done()
        reply(true)
    default: reply(false)
    }
}

func inset() -> Int {
    // screens.first is the primary display. main follows the key window.
    if #available(macOS 12.0, *), let screen = NSScreen.screens.first {
        return Int(ceil(screen.safeAreaInsets.top))
    }
    return 0
}

func run() {
    let args = CommandLine.arguments
    guard args.count == 3, let pid = pid_t(args[1]), pid > 0,
          ["off", "f8", "chord"].contains(args[2]) else { fail("Invalid macOS shortcut configuration.") }
    let application = NSApplication.shared
    application.setActivationPolicy(.prohibited)
    _ = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                              object: nil, queue: .main) { _ in
        send(["event": "inset", "inset": inset()])
    }
    for name in [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification,
                 NSWorkspace.didActivateApplicationNotification] {
        _ = NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { _ in
            firstEdge.reset()
            emit(gesture.cancel())
        }
    }
    send(["event": "ready", "inset": inset()])
    DispatchQueue.global().async {
        while let line = readLine() {
            guard let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else { exit(1) }
            DispatchQueue.main.async { command(request, pill: pid) }
        }
        DispatchQueue.main.async {
            disableVoice()
            exit(0)
        }
    }
    application.run()
}
if CommandLine.arguments.contains("--self-test") { selfTest() } else { run() }
#else
selfTest()
#endif
