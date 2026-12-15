import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { linuxRecorder } from '../../src/main/recording/linux'

const python = spawnSync('python3', ['-I', '--version']).status === 0

test.skipIf(!python)('Wayland fails before loading desktop providers, even with XWayland', () => {
  const run = spawnSync('python3', ['-I', '-u', '-c', linuxRecorder], {
    env: { ...process.env, DISPLAY: ':1', XDG_SESSION_TYPE: 'wayland' }, encoding: 'utf8', timeout: 3000
  })
  expect(run.status).toBe(1)
  expect(run.stdout).toBe('')
  expect(run.stderr).toContain('X11')
})

test.skipIf(!python)('Linux records only manual left clicks and reads only approved control labels', () => {
  // Exercise the provider without ever opening a display.
  const fixture = String.raw`
__name__ = 'fixture'
${linuxRecorder}
from types import SimpleNamespace as Obj
S = Obj(SHOWING=1, VISIBLE=2, EDITABLE=3, DEFUNCT=4, STALE=5, ENABLED=6)
A = Obj(CoordType=Obj(SCREEN=0))
reads = []
class Node:
    app = Obj(bus_name='demo')
    def __init__(self, kind, parent=None, name='', editable=False, enabled=True):
        self.kind, self.parent, self.name, self.editable = kind, parent, name, editable
        self.enabled = enabled
    def get_accessible_at_point(self, *args): return leaf
    def get_parent(self): return self.parent
    def get_role(self): return Obj(value_nick=self.kind)
    def get_state_set(self): return self
    def clear_cache(self): pass
    def contains(self, state):
        return (state in (S.VISIBLE, S.SHOWING) or (state == S.EDITABLE and self.editable)
                or (state == S.ENABLED and self.enabled))
    def get_name(self):
        reads.append(self.kind)
        return self.name

window = Node('frame', name='private title')
leaf = Node('label', Node('push-button', window, 'Continue'))
assert control(window, 1, 2) == ('Button', 'Continue')
leaf = Node('text', window, 'private value', True)
assert control(window, 1, 2) == ('Edit', '')
leaf = Node('push-button', Node('password-text', window), 'private')
assert control(window, 1, 2) == UNKNOWN
leaf = Node('push-button', Node('combo-box', window), 'private selection')
assert control(window, 1, 2) == ('ComboBox', '')
leaf = Node('push-button', Node('spin-button', window), 'private value')
assert control(window, 1, 2) == ('Edit', '')
leaf = Node('push-button', window, 'disabled', enabled=False)
assert control(window, 1, 2) == UNKNOWN
leaf = Node('push-button', window, 'foreign')
leaf.app = Obj(bus_name='other')
assert control(window, 1, 2) == UNKNOWN
leaf = Node('label', window, 'private content')
assert control(window, 1, 2) == UNKNOWN
assert reads == ['push-button']
owner = 10
assert step(owner, 1, 2) is None
assert step(None, 1, 2) == dict(app='unknown', role='Unknown', label='')

display = None
device = Device(4, b'Virtual core XTEST pointer', 3)
xi = Obj(XIQueryDevice=lambda *_: C.pointer(device), XIFreeDeviceInfo=lambda *_: None)
assert not manual(Obj(source=4, detail=1))
device.name = b'Mouse'
assert not manual(Obj(source=4, detail=3))
assert manual(Obj(source=4, detail=1))
xi.XIQueryDevice = lambda *_: None
assert not manual(Obj(source=4, detail=1))
`
  const run = spawnSync('python3', ['-I', '-c', fixture], { encoding: 'utf8', timeout: 3000 })
  if (run.status !== 0) throw run.error ?? new Error(run.stderr)
  expect(run.stdout).toBe('')
})

test.skipIf(!python)('XInput pairs manual clicks within a window and drops holds, drags and mismatched releases', () => {
  const fixture = String.raw`
__name__ = 'fixture'
${linuxRecorder}
from types import SimpleNamespace as Obj

display, root, pid_atom, opcode, owner = None, Long(1), Long(2), Int(130), 42
GLib = Obj(MainContext=Obj(default=lambda: Obj(pending=lambda:False)))
device = Device(4, b'Mouse', 3)
step = lambda *_: dict(app='Notes', role='Button', label='Save')
point = (7, 8, 100, 120)

def event(tag, time=10, source=4, position=point, delta=None):
    raw = Raw(time=time, source=source, detail=1)
    if delta:
        mask = (C.c_ubyte * 1)(delta[0])
        values = (C.c_double * 1)(delta[1])
        raw.axes = Axes(1, mask, values)
    return tag, raw, position

press, release = event(PRESS), event(RELEASE, 80)
sequence = [
    release, event(PRESS, position=(owner, 8, 100, 120)), release,
    press, event(RELEASE, source=5),
    press, event(RELEASE, 1500),
    press, event(RELEASE, position=(owner, 8, 100, 120)),
    press, event(RELEASE, position=(7, 9, 100, 120)),
    press, event(RELEASE, position=(7, 8, 107, 120)),
    press, event(MOTION, 20, delta=(2, -12)), event(MOTION, 40, delta=(2, 12)), release,
    press, event(MOTION, 20, delta=(1, 3)), event(MOTION, 40, delta=(1, 4)), release,
    event(PRESS, 0xfffffff0), event(MOTION, 20, delta=(1, 1)), release,
    press  # lost release on a disconnected mouse
]
queue = iter(sequence)
class FakeX:
    freed = 0
    held = False
    def XNextEvent(self, display, events):
        tag, raw, self.pos = next(queue)
        cookie = Cookie.from_buffer(events)
        cookie.type, cookie.extension, cookie.event, cookie.data = 35, opcode.value, tag, C.pointer(raw)
    def XGetEventData(self, *_): return True
    def XFreeEventData(self, *_): self.freed += 1
    def XPending(self, *_): return self.freed < len(sequence)
    def XConnectionNumber(self, *_): return 100
    def XFlush(self, *_): pass
    def XQueryPointer(self, display, window, root, child, x, y, *_):
        child._obj.value, x._obj.value, y._obj.value = self.pos[1:]
        return True
    def XGetWindowProperty(self, display, window, atom, start, end, delete, kind, actual, fmt, count, remaining, data):
        self.value = Long(self.pos[0])
        actual._obj.value, fmt._obj.value, count._obj.value = 6, 32, 1
        data._obj.value = C.addressof(self.value)
        return 0
    def XFree(self, *_): pass
    def XISelectEvents(self, display, root, mask, count):
        bits = int.from_bytes(C.string_at(mask._obj.bits, mask._obj.length), 'little')
        assert bits == (1 << PRESS) | (1 << RELEASE) | (0 if self.held else 1 << MOTION)
        self.held = not self.held
        return 0
X = FakeX()
select = Obj(select=lambda *_: ([], [], []))
xi = Obj(XIQueryDevice=lambda *_: C.pointer(device), XIFreeDeviceInfo=lambda *_: None,
         XISelectEvents=X.XISelectEvents)
try: listen()
except StopIteration: pass
assert X.freed == len(sequence) and not X.held
`
  const run = spawnSync('python3', ['-I', '-c', fixture], { encoding: 'utf8', timeout: 3000 })
  if (run.status !== 0) throw run.error ?? new Error(run.stderr)
  expect(JSON.parse(run.stdout)).toEqual({ app: 'Notes', role: 'Button', label: 'Save' })
})
