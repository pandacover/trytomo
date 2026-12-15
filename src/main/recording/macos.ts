// Run directly under Electron with osascript -l JavaScript -e. Only the
// clicked element is inspected. Its position stays inside this process.
export const macosRecorder = String.raw`
function run() {
  ObjC.import('Cocoa');
  ObjC.import('CoreGraphics');
  ObjC.bindFunction('getppid', ['int', []]);
  ObjC.bindFunction('AXIsProcessTrusted', ['bool', []]);
  ObjC.bindFunction('AXUIElementCreateSystemWide', ['id', []]);
  ObjC.bindFunction('AXUIElementSetMessagingTimeout', ['int', ['id','float']]);
  ObjC.bindFunction('AXUIElementCopyElementAtPosition', ['int', ['id','float','float','id*']]);
  ObjC.bindFunction('AXUIElementGetPid', ['int', ['id','int*']]);
  ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id','id','id*']]);

  const owner = Number(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('TOMO_OWNER_PID')));
  if (!(owner > 1 && owner === $.getppid())) throw new Error('Missing Tomo parent process');
  const checkAccess = () => {
    if (!$.AXIsProcessTrusted()) throw new Error('Allow Tomo in System Settings > Privacy & Security > Accessibility.');
  };
  checkAccess();
  const system = $.AXUIElementCreateSystemWide();
  if ($.AXUIElementSetMessagingTimeout(system, 0.2)) throw new Error('Cannot initialize macOS Accessibility');
  const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
  const emit = step => stdout.writeData($(JSON.stringify(step) + '\n').dataUsingEncoding($.NSUTF8StringEncoding));

  const controls = ['Button','ToggleButton','RadioButton','CheckBox','Tab','MenuButton','MenuItem',
    'PopUpButton','Slider','Link','Toolbar','Switch'];
  const fields = ['TextField','TextArea','SearchField','ComboBox'];
  const attribute = (node, key) => {
    const value = Ref();
    const err = $.AXUIElementCopyAttributeValue(node, key, value);
    if (err === -25205 || err === -25212) return null; // Unsupported or absent
    if (err) throw new Error('Accessibility lookup failed');
    return value[0];
  };
  const read = (node, key) => {
    const ref = attribute(node, key);
    const text = ref == null ? null : ObjC.unwrap(ref);
    return typeof text === 'string' ? text.trim() : '';
  };
  // HID counters tell us a press happened, but don't contain its position.
  // Only hit-test a single press that's still down. A completed tap may
  // already have closed a menu or left the pointer over another app.
  const hid = 1, leftDown = 1, leftDragged = 6;
  const count = type => $.CGEventSourceCounterForEventType(hid, type);
  const held = () => $.CGEventSourceButtonState(hid, 0);
  const skipped = () => ({app: '', role: 'Unknown', label: ''});
  const inspect = (press, drag) => {
    const unknown = skipped();
    try {
      if (!held()) return unknown;
      const point = $.CGEventGetLocation($.CGEventCreate(null));
      const hit = Ref(), pid = Ref();
      if ($.AXUIElementCopyElementAtPosition(system, point.x, point.y, hit) ||
          !held() || count(leftDown) !== press || count(leftDragged) !== drag ||
          $.AXUIElementGetPid(hit[0], pid)) return unknown;
      if (pid[0] === owner) return null;
      const app = ObjC.unwrap($.NSRunningApplication.runningApplicationWithProcessIdentifier(pid[0]).localizedName);
      if (typeof app !== 'string' || !app.trim() || app.length > 120) return unknown;
      unknown.app = app;
      // Buttons can expose their text or icon as the hit. Never read the
      // child's content, and stop at any other non-control role.
      let node = hit[0];
      for (let depth = 0; node && depth < 3; depth++) {
        const role = read(node, 'AXRole').replace(/^AX/, '');
        const subrole = read(node, 'AXSubrole');
        if (/secure|password/i.test(subrole)) break;
        if (role === 'StaticText' || role === 'Image') {
          node = attribute(node, 'AXParent');
          const parentPid = Ref();
          if (!node || $.AXUIElementGetPid(node, parentPid) || parentPid[0] !== pid[0]) break;
          continue;
        }
        if (!fields.includes(role) && !controls.includes(role)) break;
        const enabled = attribute(node, 'AXEnabled');
        if (enabled != null && !ObjC.unwrap(enabled)) break;
        if (fields.includes(role)) return {app, role: subrole === 'AXSearchField' ? 'SearchField' : role, label: ''};
        const label = read(node, 'AXTitle') || read(node, 'AXDescription');
        return label && label.length <= 120 ? {app, role, label} : unknown;
      }
      return unknown;
    } catch (_) { return unknown; }
  };

  let presses = count(leftDown), drags = count(leftDragged), pending = null;
  emit({ready: true});
  while (true) {
    delay(0.016);
    if ($.getppid() !== owner) return;
    const next = count(leftDown), moved = count(leftDragged);
    if (moved !== drags) pending = null;
    else if (next !== presses) {
      checkAccess();
      pending = next - presses === 1 ? inspect(next, moved) : skipped();
    }
    presses = next;
    drags = moved;
    if (pending && !held()) {
      checkAccess();
      if (drags === count(leftDragged) && presses === count(leftDown) && $.getppid() === owner) emit(pending);
      pending = null;
    }
  }
}
`
