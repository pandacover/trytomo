import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Effect } from 'effect'
import { centre, makeControl } from '../../src/main/computer/control'
import { linuxSupported, makeLinuxPlatform } from '../../src/main/computer/platform/linux'

// This moves the pointer and sends input. Run only on a disposable X11 display
// with a window manager, session bus, AT-SPI and GTK 3 introspection installed.
const live = process.platform === 'linux' && linuxSupported() && process.env.TOMO_TEST_X11_ATSPI === '1'
const app = String.raw`
import gi, sys
gi.require_version('Gtk','3.0')
from gi.repository import Gtk, Gdk
window = Gtk.Window(title=sys.argv[1])
window.set_default_size(460, 300)
layout = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
toolbar = Gtk.Toolbar()
toolbar.get_accessible().set_name('Drawing tools')
undo = Gtk.ToolButton.new(None,'Undo')
undo.get_accessible().set_name('Undo')
undo.connect('clicked', lambda _: print('undo', flush=True))
toolbar.insert(undo, -1)
layout.pack_start(toolbar, False, True, 0)
field = Gtk.Entry()
field.get_accessible().set_name('Find')
layout.pack_start(field, False, True, 0)
button = Gtk.Button(label='Refresh')
button.connect('clicked', lambda _: print('unexpected', flush=True))
button.connect('enter-notify-event', lambda widget, event: widget.set_label('Send'))
layout.pack_start(button, False, True, 0)
def key(widget, event):
    if event.state & Gdk.ModifierType.CONTROL_MASK and event.keyval == Gdk.KEY_z:
        print('shortcut', flush=True)
window.connect('key-press-event', key)
window.add(layout)
window.show_all()
Gtk.main()
`

test.skipIf(!live)('Linux dispatch reaches GTK and refuses a button renamed on hover', async () => {
  const title = 'Tomo isolated test ' + randomUUID()
  const child = spawn('python3', ['-I', '-c', app, title], { stdio: ['ignore', 'pipe', 'inherit'] })
  const platform = makeLinuxPlatform({ ownerPid: process.pid })
  const control = makeControl(platform)
  let events = ''
  child.stdout.on('data', chunk => { events += chunk })
  try {
    for (let n = 0; n < 50 && (await platform.foreground()).title !== title; n++)
      await Bun.sleep(50)
    expect((await platform.actualForeground!()).title).toBe(title)
    const tree = await platform.uiTree(50)
    expect(tree.window.title).toBe(title)
    const undo = tree.elements.find(e => e.type === 'Button' && e.name === 'Undo')!
    const field = tree.elements.find(e => e.type === 'Edit' && e.name === 'Find')!
    const refresh = tree.elements.find(e => e.type === 'Button' && e.name === 'Refresh')!
    expect(await platform.focused!()).toMatchObject({ id: undo.nativeId })
    await Effect.runPromise(control.keys('ctrl+z'))
    await Effect.runPromise(control.invoke(undo.id))
    await Effect.runPromise(control.setValue(field.id, 'sample'))
    await expect(platform.setValue(field.id, 'stale replacement')).rejects.toThrow('target_changed')
    expect((await platform.elementState!(field.id))?.value).toBe('sample')
    const { x, y } = centre(refresh)
    const result = await Effect.runPromise(Effect.result(control.click(x, y, 'left', 1)))
    expect(result).toMatchObject({ _tag: 'Failure', failure: { decision: { reason: 'target_changed' } } })
    expect((await platform.uiTree(50)).elements.some(e => e.name === 'Send')).toBe(true)
    expect(events.trim().split(/\r?\n/)).toEqual(['shortcut', 'undo'])
  } finally {
    platform.dispose()
    child.kill()
  }
}, 20_000)
