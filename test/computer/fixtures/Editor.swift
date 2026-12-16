// The opt-in native test reads events from this process, independently of Tomo.
import AppKit

func emit(_ value: String) {
    FileHandle.standardOutput.write(Data((value + "\n").utf8))
}

final class Timeline: NSView {
    let rows = ["Text+ 1", "Text+ 2", "Video"]
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        for (index, label) in rows.enumerated() {
            let y = CGFloat(50 + index * 40)
            NSColor.controlBackgroundColor.setFill()
            NSRect(x: 20, y: y, width: 320, height: 36).fill()
            (label as NSString).draw(at: NSPoint(x: 30, y: y + 10),
                                     withAttributes: [.foregroundColor: NSColor.labelColor])
        }
    }
    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let row = Int(floor((point.y - 50) / 40))
        emit("row \(row) \(event.clickCount)")
    }
    @objc func toggle(_ sender: NSButton) {
        emit(sender.state == .on ? "on" : "off")
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let size = NSRect(x: 0, y: 0, width: 360, height: 200)
let window = NSWindow(contentRect: size, styleMask: [.titled], backing: .buffered, defer: false)
let timeline = Timeline(frame: size)
let index = NSButton(checkboxWithTitle: "Index", target: timeline, action: #selector(Timeline.toggle))
index.frame = NSRect(x: 20, y: 10, width: 150, height: 30)
index.setAccessibilityIdentifier("fixture-index")
timeline.addSubview(index)
window.contentView = timeline
window.title = "Tomo input fixture"
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
DispatchQueue.main.async {
    let origin = window.convertPoint(toScreen: timeline.convert(.zero, to: nil))
    let y = NSScreen.screens[0].frame.height - origin.y
    emit("ready \(Int(origin.x)) \(Int(y))")
}
DispatchQueue.main.asyncAfter(deadline: .now() + 45) { app.terminate(nil) }
app.run()
