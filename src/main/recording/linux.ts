// Read-only XInput2 listener. Keep the recorder separate from the desktop
// driver, which can read field values, inspect window titles and send input.
export const linuxRecorder = String.raw`
import ctypes as C
import json, os, select, signal, sys, time

ROLES = {
    'button': 'Button', 'push-button': 'Button', 'push-button-menu': 'MenuButton',
    'toggle-button': 'ToggleButton', 'check-box': 'CheckBox', 'radio-button': 'RadioButton',
    'switch': 'Switch', 'page-tab': 'Tab', 'link': 'Link', 'slider': 'Slider',
    'menu-item': 'MenuItem', 'check-menu-item': 'MenuItem', 'radio-menu-item': 'MenuItem'
}
UNKNOWN = ('Unknown', '')

def control(window, x, y):
    # Providers may hit a text child inside a button, or jump straight to
    # a leaf. Check its entire ancestry before reading any accessible name.
    node = window
    for _ in range(64):
        child = node.get_accessible_at_point(x, y, A.CoordType.SCREEN)
        if not child or child == node: break
        node = child
    else: return UNKNOWN
    target = None
    for _ in range(64):
        if node == window: break
        if not node or node.app.bus_name != window.app.bus_name: return UNKNOWN
        node.clear_cache()
        state = node.get_state_set()
        kind = node.get_role().value_nick
        if (kind == 'password-text' or state.contains(S.DEFUNCT) or state.contains(S.STALE)
            or not state.contains(S.SHOWING) or not state.contains(S.VISIBLE)): return UNKNOWN
        # A combo box can put its current value in a child button's name.
        # An enclosing field always overrides a descendant control.
        field = kind in ('entry', 'combo-box', 'spin-button') or state.contains(S.EDITABLE)
        if field or (not target and kind in ROLES):
            if not state.contains(S.ENABLED): return UNKNOWN
            if field:
                target = ('ComboBox' if kind == 'combo-box' else 'Edit', None)
            else:
                target = (ROLES[kind], node)
        node = node.get_parent()
    else: return UNKNOWN
    if not target: return UNKNOWN
    role, widget = target
    if not widget: return role, ''
    label = (widget.get_name() or '').strip()
    return (role, label) if 0 < len(label) <= 120 and label.isprintable() else UNKNOWN

def children(node):
    count = node.get_child_count()
    if 0 < count <= 256:
        for i in range(count):
            child = node.get_child_at_index(i)
            if child: yield child

def hit(pid, x, y):
    for app in children(desktop):
        if app.get_process_id() != pid: continue
        matches = [w for w in children(app) if w.get_state_set().contains(S.SHOWING)
                   and w.contains(x, y, A.CoordType.SCREEN)]
        if len(matches) == 1: return control(matches[0], x, y)
    return UNKNOWN

def step(pid, x, y):
    if pid == owner: return
    app, (role, label) = 'unknown', UNKNOWN
    if pid:
        try:
            app = os.path.basename(os.readlink('/proc/%d/exe' % pid))
            role, label = hit(pid, x, y)
        except Exception:
            pass  # Vanished windows or inaccessible providers are unusable steps.
    return dict(app=app, role=role, label=label)

# Xlib and libXi structures, through the last field we read.
Int, Long, Ptr, ref = C.c_int, C.c_ulong, C.c_void_p, C.byref
class Mask(C.Structure):
    _fields_ = [('device', Int), ('length', Int), ('bits', C.POINTER(C.c_ubyte))]
class Axes(C.Structure):
    _fields_ = [('length', Int), ('mask', C.POINTER(C.c_ubyte)), ('values', C.POINTER(C.c_double))]
header = [('type', Int), ('serial', Long), ('sent', Int), ('display', Ptr),
          ('extension', Int), ('event', Int)]
class Raw(C.Structure):
    _fields_ = header + [('time', Long), ('device', Int), ('source', Int), ('detail', Int),
                         ('flags', Int), ('axes', Axes)]
class Cookie(C.Structure):
    _fields_ = header + [('cookie', C.c_uint), ('data', C.POINTER(Raw))]
class Device(C.Structure):
    _fields_ = [('id', Int), ('name', C.c_char_p), ('use', Int)]

@C.CFUNCTYPE(Int, Ptr, Ptr)
def x_error(display, event):
    # A window or device can vanish between queries. Let the caller check
    # the failed request instead of letting Xlib terminate the recorder.
    return 0

def manual(button):
    if button.detail != 1 or button.source <= 1: return False
    device = xi.XIQueryDevice(display, button.source, ref(Int()))
    if not device: return False
    try:
        # XISlavePointer. Exclude XTest input, including Tomo's own automation.
        return (device.contents.use == 3 and device.contents.name is not None
                and b'XTEST' not in device.contents.name.upper())
    finally:
        xi.XIFreeDeviceInfo(device)

def pointer():
    # Follow the actual window under the pointer through any WM decorations.
    x, y, child = Int(), Int(), Long()
    window = root
    for _ in range(16):
        if not X.XQueryPointer(display, window, ref(Long()), ref(child), ref(x), ref(y),
                               ref(Int()), ref(Int()), ref(Int())) or not child.value: break
        window = Long(child.value)
        data, count, fmt, kind = Ptr(), Long(), Int(), Long()
        remaining = Long()
        if X.XGetWindowProperty(display, window, pid_atom, 0, 1, False, 6,
                                ref(kind), ref(fmt), ref(count), ref(remaining), ref(data)): break
        if data:
            try:
                if kind.value == 6 and fmt.value == 32 and count.value == 1 and not remaining.value:
                    return C.cast(data, C.POINTER(Long))[0], window.value, x.value, y.value
            finally: X.XFree(data)
    return None, None, x.value, y.value

PRESS, RELEASE, MOTION = 15, 16, 17  # XI_RawButtonPress, XI_RawButtonRelease, XI_RawMotion
MAX_CLICK_MS = 1000
def subscribe(held=False):
    # Only request motion while checking a manual press for a drag.
    events = (1 << PRESS) | (1 << RELEASE)
    if held: events |= 1 << MOTION
    bits = (C.c_ubyte * 3).from_buffer_copy(events.to_bytes(3, 'little'))
    mask = Mask(1, len(bits), bits)  # XIAllMasterDevices
    if xi.XISelectEvents(display, root, ref(mask), 1): raise RuntimeError()
    X.XFlush(display)

def listen():
    pending = None
    events = (Long * 24)()  # XEvent union
    cookie = Cookie.from_buffer(events)
    context = GLib.MainContext.default()
    while True:
        # A disconnected mouse may never send a release. Stop requesting
        # motion even if the X connection stays completely idle.
        if pending and not X.XPending(display):
            timeout = max(0, deadline - time.monotonic())
            if not select.select([X.XConnectionNumber(display)], [], [], timeout)[0]:
                pending = None
                subscribe()
                continue
        X.XNextEvent(display, events)
        if (cookie.type != 35 or cookie.sent or cookie.extension != opcode.value
            or cookie.event not in (PRESS, RELEASE, MOTION) or not X.XGetEventData(display, ref(cookie))): continue
        try:
            button = cookie.data.contents
            if pending:
                source, started, pid, window, x, y, item = pending
                # X server timestamps wrap at 32 bits. A missed release
                # must not let a later gesture complete the old click.
                same = source == button.source and (button.time - started) % (1 << 32) <= MAX_CLICK_MS
                if same and cookie.event == MOTION:
                    # XI packs only the axes present in the mask. Accumulate
                    # relative movement even if AT-SPI delayed event delivery.
                    axes = button.axes
                    if axes.length and axes.mask and axes.values:
                        bits = axes.mask[0]
                        if bits & 1: dx += axes.values[0]
                        if bits & 2: dy += axes.values[bits & 1]
                        if abs(dx) <= 5 and abs(dy) <= 5: continue
                pending = None
                subscribe()
                if same and cookie.event == RELEASE and manual(button):
                    end_pid, end_window, end_x, end_y = pointer()
                    if (pid == end_pid and window == end_window
                        and abs(end_x-x) <= 5 and abs(end_y-y) <= 5):
                        print(json.dumps(item), flush=True)
                continue
            if cookie.event != PRESS or not manual(button): continue
            pid, window, x, y = pointer()
            if pid == owner: continue
            subscribe(held=True)
            deadline = time.monotonic() + MAX_CLICK_MS / 1000
            dx = dy = 0
            while context.pending(): context.iteration(False)
            pending = (button.source, button.time, pid, window, x, y, step(pid, x, y))
        finally: X.XFreeEventData(display, ref(cookie))

if __name__ == '__main__':
    session = os.getenv('XDG_SESSION_TYPE')
    if not os.getenv('DISPLAY') or session == 'wayland' or (os.getenv('WAYLAND_DISPLAY') and session != 'x11'):
        sys.exit('Recording requires an X11 desktop session. Wayland is unsupported.')
    # Linux PR_SET_PDEATHSIG also covers a parent crash while blocked in XNextEvent.
    owner = int(os.getenv('TOMO_OWNER_PID') or 0)
    if C.CDLL(None).prctl(1, signal.SIGTERM, 0, 0, 0) or os.getppid() != owner:
        sys.exit('Recording requires a running Tomo parent.')
    try:
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi as A, GLib
        A.set_timeout(300, 300)
        S = A.StateType
        desktop = A.get_desktop(0)
        if not desktop or desktop.get_child_count() < 1: raise RuntimeError()
    except Exception:
        sys.exit('Enable AT-SPI accessibility and install python3-gi and gir1.2-atspi-2.0.')
    try:
        X, xi = C.CDLL('libX11.so.6'), C.CDLL('libXi.so.6')
        X.XOpenDisplay.restype = Ptr
        X.XDefaultRootWindow.restype = X.XInternAtom.restype = Long
        xi.XIQueryDevice.restype = C.POINTER(Device)
        display = Ptr(X.XOpenDisplay(None))
        if not display: raise RuntimeError()
        root = Long(X.XDefaultRootWindow(display))
        pid_atom = Long(X.XInternAtom(display, b'_NET_WM_PID', False))
        opcode, major, minor = Int(), Int(2), Int(1)
        if not X.XQueryExtension(display, b'XInputExtension', ref(opcode), ref(Int()), ref(Int())):
            raise RuntimeError()
        if xi.XIQueryVersion(display, ref(major), ref(minor)) or (major.value, minor.value) < (2, 1):
            raise RuntimeError()
        subscribe()
        X.XSync(display, False)
        X.XSetErrorHandler.restype = Ptr
        X.XSetErrorHandler(x_error)
    except Exception:
        sys.exit('Allow X11 display access and install libXi with XInput 2.1 support.')
    print(json.dumps(dict(ready=True)), flush=True)
    listen()
`
