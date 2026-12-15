import { expect, test } from 'bun:test'
import { macosRecorder } from '../../src/main/recording/macos'

type Tick = {
  presses?: number
  held?: boolean
  dragged?: boolean
  owner?: boolean
  node?: Record<string, unknown>
  denied?: boolean
  releasedDuringHit?: boolean
  tappedDuringTitle?: boolean
}

// Execute the JXA with simulated HID counters and an AX provider. End the
// helper by reparenting it to launchd once the last poll is over.
const recorder = (ticks: Tick[], owner = '42') => {
  const output: unknown[] = [], reads: string[] = [], counters = new Set<string>()
  let index = -1, downs = 5, drags = 3, hits = 0, held = false
  const $ = Object.assign((s: string) => ({ dataUsingEncoding: () => s }), {
    getppid: () => index < ticks.length ? 42 : 1,
    NSProcessInfo: { processInfo: { environment: { objectForKey: (key: string) => key === 'TOMO_OWNER_PID' ? owner : null } } },
    NSFileHandle: { fileHandleWithStandardOutput: { writeData: (s: string) => {
      expect(s.endsWith('\n')).toBe(true)
      output.push(JSON.parse(s))
    } } },
    NSRunningApplication: { runningApplicationWithProcessIdentifier: (pid: number) => ({ localizedName: pid === 42 ? 'Tomo' : 'Notes' }) },
    AXIsProcessTrusted: () => !ticks[Math.max(index, 0)]?.denied,
    AXUIElementCreateSystemWide: () => ({}),
    AXUIElementSetMessagingTimeout: () => 0,
    CGEventSourceCounterForEventType: (source: number, type: number) => {
      counters.add(source + '/' + type)
      return type === 1 ? downs : drags
    },
    CGEventSourceButtonState: (source: number, button: number) => {
      expect([source, button]).toEqual([1, 0])
      return held
    },
    CGEventCreate: () => ({}),
    CGEventGetLocation: () => ({ x: -160, y: 280 }),
    AXUIElementCopyElementAtPosition: (_system: unknown, x: number, y: number, out: unknown[]) => {
      hits++
      if (ticks[index]?.releasedDuringHit) held = false
      out[0] = ticks[index]?.node
      return out[0] && x === -160 && y === 280 ? 0 : -25212
    },
    AXUIElementGetPid: (_node: unknown, out: number[]) => { out[0] = ticks[index]?.owner ? 42 : 7; return 0 },
    AXUIElementCopyAttributeValue: (node: Record<string, unknown>, key: string, out: unknown[]) => {
      reads.push(key)
      if (key === 'AXTitle' && ticks[index]?.tappedDuringTitle) {
        downs++
        held = false
      }
      out[0] = node[key]
      return key in node ? 0 : -25205
    }
  })
  const ObjC = { import: () => {}, bindFunction: () => {}, unwrap: (x: unknown) => x }
  const delay = () => {
    const tick = ticks[++index]
    held = tick?.held ?? false
    downs += tick?.presses ?? 0
    if (tick?.dragged) drags++
    if (index > ticks.length) throw new Error('Recorder survived its parent')
  }
  const run = () => new Function('ObjC', '$', 'Ref', 'delay', `${macosRecorder}; run()`)(ObjC, $, () => [], delay)
  return { run, output, reads, counters, get hits() { return hits } }
}

const click = { presses: 1, held: true, node: { AXRole: 'AXButton', AXTitle: 'New note', AXValue: 'private' } }
const clicks = (ticks: Tick[]) => recorder(ticks.flatMap(tick => [{ presses: 1, held: true, ...tick }, {}]))
const ready = { ready: true }
const unknown = { app: 'Notes', role: 'Unknown', label: '' }

test('emits a single label on release and ignores held, dragged and Tomo clicks', () => {
  const mac = recorder([
    { held: true }, {}, click, { held: true }, {},
    click, { dragged: true }, {}, { ...click, dragged: true }, {},
    { ...click, owner: true }, {}, { ...click, node: { AXRole: 'AXCheckBox', AXDescription: '  Épingler  ' } }, {},
    click
  ])
  mac.run()
  expect([...mac.counters]).toEqual(['1/1', '1/6'])
  expect(mac.output).toEqual([ready, { app: 'Notes', role: 'Button', label: 'New note' },
    { app: 'Notes', role: 'CheckBox', label: 'Épingler' }])
  expect(mac.reads.filter(key => key === 'AXRole')).toHaveLength(4)
})

test('skips completed taps and multiple presses between polls without inspecting the current target', () => {
  const mac = recorder([{ ...click, held: false }, { ...click, presses: 2 }, {}])
  mac.run()
  expect(mac.hits).toBe(0)
  expect(mac.output).toEqual([ready, { ...unknown, app: '' }, { ...unknown, app: '' }])
})

test('skips a release during an AX hit test before reading any attributes', () => {
  const mac = recorder([{ ...click, releasedDuringHit: true }])
  mac.run()
  expect(mac.hits).toBe(1)
  expect(mac.reads).toEqual([])
  expect(mac.output).toEqual([ready, { ...unknown, app: '' }])
})

test('a second tap during a slow title lookup invalidates the pending label', () => {
  const mac = recorder([{ ...click, tappedDuringTitle: true }, {}])
  mac.run()
  expect(mac.reads).toContain('AXTitle')
  expect(mac.output).toEqual([ready, { ...unknown, app: '' }])
})

test('never reads titles, descriptions or values on windows, text, fields, secure controls or Tomo', () => {
  const ticks = ['AXWindow', 'AXStaticText', 'AXTextField', 'AXComboBox', 'AXSecureTextField'].map(AXRole =>
    ({ node: { AXRole, AXTitle: 'private', AXValue: 'private' } }))
  const mac = clicks([...ticks, { node: { ...click.node, AXSubrole: 'AXSecureTextField' } }, { owner: true, node: click.node }])
  mac.run()
  expect([...new Set(mac.reads)]).toEqual(['AXRole', 'AXSubrole', 'AXParent', 'AXEnabled'])
  expect(mac.output).toEqual([ready, unknown, unknown, { app: 'Notes', role: 'TextField', label: '' },
    { app: 'Notes', role: 'ComboBox', label: '' }, unknown, unknown])
})

test('resolves button icons without reading child content and skips disabled controls', () => {
  const mac = clicks([
    { node: { AXRole: 'AXImage', AXTitle: 'private', AXParent: click.node } },
    { node: { ...click.node, AXEnabled: false } }
  ])
  mac.run()
  expect(mac.output).toEqual([ready, { app: 'Notes', role: 'Button', label: 'New note' }, unknown])
  expect(mac.reads.filter(key => key === 'AXTitle')).toHaveLength(1)
})

test('unavailable or unlabelled controls do not reuse an earlier label or expose coordinates', () => {
  const mac = clicks([click, {}, { node: { AXRole: 'AXButton' } }])
  mac.run()
  expect(mac.output).toEqual([ready, { app: 'Notes', role: 'Button', label: 'New note' }, { ...unknown, app: '' }, unknown])
})

test('requires the parent process and Accessibility before readiness and stops on revocation', () => {
  const denied = recorder([{ denied: true }])
  expect(denied.run).toThrow('Accessibility')
  expect(denied.output).toEqual([])
  expect(recorder([], '43').run).toThrow('parent')
  const revoked = recorder([{}, { ...click, denied: true }])
  expect(revoked.run).toThrow('Accessibility')
  expect(revoked.output).toEqual([ready])
  const released = recorder([click, { denied: true }])
  expect(released.run).toThrow('Accessibility')
  expect(released.output).toEqual([ready])
})
