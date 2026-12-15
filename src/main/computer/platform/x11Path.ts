// Use one X11 connection for the whole stroke. xdotool can report the window at
// the current cursor but not the button mask or the window at the *next* point.
// ctypes ships with Python 3. XTest and Xlib are already required by xdotool.
export const X11_PATH = String.raw`
import ctypes as c, json, os, sys, time
x = c.CDLL('libX11.so.6')
xt = c.CDLL('libXtst.so.6')
x.XOpenDisplay.restype = c.c_void_p
d = c.c_void_p(x.XOpenDisplay(None))
if not d: sys.exit('No X display')
x.XDefaultRootWindow.restype = c.c_ulong
root = c.c_ulong(x.XDefaultRootWindow(d))
id, bounds, points, marker, cancelled = json.load(sys.stdin)
client = c.c_ulong(int(id, 16))
def ref(t=c.c_int): return c.pointer(t())
def translate(src, dst, px, py):
    dx, dy, child = ref(), ref(), ref(c.c_ulong)
    if not x.XTranslateCoordinates(d, src, dst, px, py, dx, dy, child):
        sys.exit('Different screen')
    return dx[0], dy[0], child[0]
def check(point, last=None, held=False):
    if os.path.exists(cancelled): sys.exit('Cancelled')
    rx, ry, mask = ref(), ref(), ref(c.c_uint)
    if not x.XQueryPointer(d, root, ref(c.c_ulong), ref(c.c_ulong), rx, ry, ref(), ref(), mask):
        sys.exit('Different screen')
    if bool(mask[0] & 256) != held or (last and (rx[0]-last['x'])**2 + (ry[0]-last['y'])**2 > 9):
        sys.exit('Pointer takeover')
    width, height = ref(c.c_uint), ref(c.c_uint)
    if not x.XGetGeometry(d, client, ref(c.c_ulong), ref(), ref(), width, height, ref(c.c_uint), ref(c.c_uint)):
        sys.exit('Unknown window bounds')
    ox, oy, _ = translate(client, root, 0, 0)
    if (ox, oy, width[0], height[0]) != tuple(bounds[k] for k in ('x','y','width','height')):
        sys.exit('The window moved')
    # Follow the actual stacking order down through the WM decoration.
    # A popup can steal a point without changing the focused window.
    focus = ref(c.c_ulong)
    x.XGetInputFocus(d, focus, ref())
    covered = False
    window = root
    for i in range(16):
        _, _, child = translate(root, window, point['x'], point['y'])
        if not child: break
        window = c.c_ulong(child)
        if child == client.value: covered = True
        if covered and child == focus[0]: return
    sys.exit('Another window covers the path or has focus')
def move(point):
    if not xt.XTestFakeMotionEvent(d, -1, point['x'], point['y'], 0): sys.exit('Pointer motion failed')
    x.XSync(d, 0)
first = points[0]
check(first)
move(first)
time.sleep(.03)
check(first, first)
if not xt.XTestFakeButtonEvent(d, 1, 1, 0): sys.exit('Pointer press failed')
try:
    open(marker, 'x').close()
    x.XSync(d, 0)
    start = time.monotonic()
    last = first
    for point in points[1:]:
        time.sleep(max(0, start + point['ms']/1000 - time.monotonic()))
        check(point, last, True)
        move(point)
        last = point
    check(last, last, True)
finally:
    if not xt.XTestFakeButtonEvent(d, 1, 0, 0): sys.exit('Pointer release failed')
    x.XSync(d, 0)
    if os.path.exists(marker): os.unlink(marker)
`
