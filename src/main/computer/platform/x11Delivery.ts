// Runs in the same short-lived Python helper as AT-SPI. Keep one connection
// through hover, final verification, input and release. No shell command can
// intervene between the last ownership check and the XTest events.
export const X11_DELIVERY = String.raw`
import ctypes as ct
pressed = moved = False
_display = None

def _ref(t=ct.c_int): return ct.pointer(t())

def _connect():
    global _display, _x, _xt, _root, _client
    if _display: return
    _x, _xt = ct.CDLL('libX11.so.6'), ct.CDLL('libXtst.so.6')
    _x.XOpenDisplay.restype = ct.c_void_p
    _display = ct.c_void_p(_x.XOpenDisplay(None))
    if not _display: fail('provider_failed')
    _x.XDefaultRootWindow.restype = _x.XInternAtom.restype = ct.c_ulong
    _x.XStringToKeysym.restype = ct.c_ulong
    _x.XKeysymToKeycode.restype = ct.c_ubyte
    _root = ct.c_ulong(_x.XDefaultRootWindow(_display))
    _client = ct.c_ulong(int(req['window']['id'], 16))

def _atom(name):
    return _x.XInternAtom(_display, name.encode('ascii'), 0)

def _property(window, name):
    kind, size, count, left, data = _ref(ct.c_ulong), _ref(), _ref(ct.c_ulong), _ref(ct.c_ulong), _ref(ct.c_void_p)
    if _x.XGetWindowProperty(_display, window, _atom(name), 0, 4096, 0, 0, kind, size, count, left, data):
        fail('target_changed')
    try:
        if not kind[0]: return None
        if left[0]: fail('target_changed')
        if size[0] == 8: return ct.string_at(data[0], count[0])
        if size[0] != 32: fail('target_changed')
        # Xlib returns format-32 properties as native longs even on 64-bit hosts.
        return ct.cast(data[0], ct.POINTER(ct.c_ulong))[:count[0]]
    finally:
        if data[0]: _x.XFree(ct.c_void_p(data[0]))

def _translate(src, dst, px, py):
    dx, dy, child = _ref(), _ref(), _ref(ct.c_ulong)
    if not _x.XTranslateCoordinates(_display, src, dst, px, py, dx, dy, child):
        fail('target_changed')
    return dx[0], dy[0], child[0]

def _focused():
    focus = _ref(ct.c_ulong)
    _x.XGetInputFocus(_display, focus, _ref())
    current = focus[0]
    # Input focus may be a widget or an invisible child of the client.
    for _ in range(32):
        if current == _client.value: return
        if current in (0, 1, _root.value): break
        parent, children = _ref(ct.c_ulong), _ref(ct.c_void_p)
        if not _x.XQueryTree(_display, ct.c_ulong(current), _ref(ct.c_ulong), parent, children, _ref(ct.c_uint)):
            break
        if children[0]: _x.XFree(ct.c_void_p(children[0]))
        current = parent[0]
    fail('target_changed')

def _pointer():
    global moved
    px, py, mask = _ref(), _ref(), _ref(ct.c_uint)
    if not _x.XQueryPointer(_display, _root, _ref(ct.c_ulong), _ref(ct.c_ulong), px, py, _ref(), _ref(), mask):
        moved = False
        fail('target_changed')
    # Mouse buttons, Shift, Control, Alt, Super and AltGr. Ignore locks.
    if mask[0] & 0x1fcd:
        moved = False
        fail('target_changed')
    return (px[0], py[0])

def xcheck(point=None, at_point=False):
    global moved
    check()
    _connect()
    if at_point and _pointer() != point:
        moved = False
        fail('target_changed')
    pid = req.get('pid')
    if ((not pid and not req.get('raw')) or pid == req['ownerPid'] or
            _property(_root, '_NET_ACTIVE_WINDOW') != [_client.value] or
            (pid and _property(_client, '_NET_WM_PID') != [pid])):
        fail('target_changed')
    title = _property(_client, '_NET_WM_NAME')
    if title is not None and title != req['window']['title'].encode('utf-8'): fail('target_changed')
    if not req.get('raw') and (_atom('_NET_WM_STATE_MODAL') in (_property(_client, '_NET_WM_STATE') or []) or
            _atom('_NET_WM_WINDOW_TYPE_DIALOG') in (_property(_client, '_NET_WM_WINDOW_TYPE') or [])):
        fail('unsafe_ancestor')
    width, height = _ref(ct.c_uint), _ref(ct.c_uint)
    if not _x.XGetGeometry(_display, _client, _ref(ct.c_ulong), _ref(), _ref(), width, height, _ref(ct.c_uint), _ref(ct.c_uint)):
        fail('target_changed')
    ox, oy, _ = _translate(_client, _root, 0, 0)
    if (ox, oy, width[0], height[0]) != tuple(req['window']['bounds'][k] for k in ('x','y','width','height')):
        fail('target_changed')
    _focused()
    if point is not None and not req.get('raw'):
        # Walk the actual stacking order through window manager decorations.
        # An overlay need not take focus to intercept a pointer event.
        current = _root
        for _ in range(16):
            _, _, child = _translate(_root, current, *point)
            if not child: fail('target_changed')
            if child == _client.value: break
            current = ct.c_ulong(child)
        else: fail('target_changed')
        cursor = _pointer()
        if at_point and cursor != point:
            moved = False
            fail('target_changed')
    check()

def point_owner(point):
    current = _root
    for _ in range(32):
        _, _, child = _translate(_root, current, *point)
        if not child: return current.value
        current = ct.c_ulong(child)
        if _property(current, '_NET_WM_PID') == [req['ownerPid']]: fail('target_changed')
    fail('target_changed')

_modifiers = {'ctrl':'Control_L', 'alt':'Alt_L', 'shift':'Shift_L', 'super':'Super_L', 'cmd':'Super_L'}

def _codes(names):
    result = []
    for name in names:
        symbol = _x.XStringToKeysym(name.encode('ascii'))
        code = _x.XKeysymToKeycode(_display, ct.c_ulong(symbol)) if symbol else 0
        if not code or code in result: fail('ambiguous')
        result.append(code)
    return result

def _send(codes, names, cursor, button=None):
    global pressed, moved
    held, down = [], False
    # Publish a complete recovery record before XTest can flush any event.
    # The private staging file alone never authorizes a recovery release.
    staged = req['marker'] + '.tmp'
    with open(staged, 'x') as marker:
        json.dump({'button':button, 'keys':list(reversed(names))}, marker)
    if names and len(names[-1]) == 1:
        # XKeysymToKeycode searches every layout. Check the active group
        # (first byte of XkbStateRec) and requested level immediately before input.
        state = (ct.c_ubyte * 32)()
        if _x.XkbGetState(_display, 0x0100, state) != 0: fail('ambiguous') # XkbUseCoreKbd
        _x.XkbKeycodeToKeysym.restype = ct.c_ulong
        shifted = 'Shift_L' in names
        expected = names[-1].upper() if shifted else names[-1]
        if _x.XkbKeycodeToKeysym(_display, codes[-1], state[0], int(shifted)) != ord(expected):
            fail('ambiguous')
    if codes:
        # A physically held shortcut key must never be released on our behalf.
        state = (ct.c_ubyte * 32)()
        if not _x.XQueryKeymap(_display, state) or any(state[k//8] & (1 << (k%8)) for k in codes):
            fail('target_changed')
    if _pointer() != cursor:
        moved = False
        fail('target_changed')
    check()
    os.replace(staged, req['marker'])
    try:
        for code in codes:
            if not _xt.XTestFakeKeyEvent(_display, code, 1, 0): fail('provider_failed')
            held.append(code)
            pressed = True
        if button:
            if not _xt.XTestFakeButtonEvent(_display, button, 1, 0): fail('provider_failed')
            down = pressed = True
        _x.XSync(_display, 0)
    finally:
        # Never check cancellation in the middle of a release sequence.
        released = not down or _xt.XTestFakeButtonEvent(_display, button, 0, 0)
        for code in reversed(held):
            if not _xt.XTestFakeKeyEvent(_display, code, 0, 0): released = False
        _x.XSync(_display, 0)
        if not released: fail('provider_failed')
        if os.path.exists(req['marker']): os.unlink(req['marker'])
    # The X server can still report the modifier/button as down for a
    # moment after flushing the release.
    time.sleep(.03)

def click(verify):
    global moved
    point = (req['x'], req['y'])
    button = {'left':1, 'middle':2, 'right':3}.get(req['button'])
    count, mods = req['count'], req.get('modifiers') or []
    if not button or count not in (1,2,3) or any(k not in _modifiers for k in mods): fail('ambiguous')
    xcheck(point)
    before = _pointer()
    raw_owner = point_owner(point) if req.get('raw') else None
    names = [_modifiers[k] for k in mods]
    codes = _codes(names)
    verify()
    xcheck(point)
    if _pointer() != before: fail('target_changed')
    if not _xt.XTestFakeMotionEvent(_display, -1, *point, 0): fail('provider_failed')
    _x.XSync(_display, 0)
    moved = True
    for n in range(count):
        time.sleep(.05 if n else .03)
        xcheck(point, True)
        if raw_owner is not None and point_owner(point) != raw_owner: fail('target_changed')
        try:
            verify()
        finally:
            xcheck(point, True)
        _send(codes, names, point, button)

def keys(chord, verify):
    parts = chord.split('+')
    if parts[-1] not in ('Return','KP_Enter','space','z','y','s','d') or any(k not in _modifiers for k in parts[:-1]):
        fail('ambiguous')
    xcheck()
    before = _pointer()
    names = [_modifiers.get(k,k) for k in parts]
    codes = _codes(names)
    verify()
    xcheck()
    if _pointer() != before: fail('target_changed')
    _send(codes, names, before)
`
