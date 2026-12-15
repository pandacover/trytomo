// System Events' entireContents has neither z-order nor a stable hit. Use a
// system-wide AX hit and walk *only* its parents. Keep the native references
// inside osascript so a second hit can be compared with CFEqual after hover.
export const MAC_HIT = `
  ObjC.import('Cocoa');
  ObjC.import('CoreGraphics');
  ObjC.bindFunction('AXUIElementCreateSystemWide', ['id', []]);
  ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
  ObjC.bindFunction('AXUIElementCopyElementAtPosition', ['int', ['id','float','float','id*']]);
  ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id','id','id*']]);
  ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['id','id*']]);
  ObjC.bindFunction('AXUIElementGetPid', ['int', ['id','int*']]);
  ObjC.bindFunction('AXValueGetValue', ['bool', ['id','int','void*']]);
  const system = $.AXUIElementCreateSystemWide();
  const checkBudget = () => {
    if (Date.now() >= deadline) throw 'budget_exhausted';
    if (cancelled && $.NSFileManager.defaultManager.fileExistsAtPath(cancelled)) throw 'target_changed';
  };
  const failure = error => {
    if (error === -25202) throw 'stale_hit'; // kAXErrorInvalidUIElement
    if (error === -25212) throw 'ambiguous'; // kAXErrorNoValue
    throw 'provider_failed';
  };
  const read = (node,key) => {
    checkBudget();
    const ref = Ref();
    const err = $.AXUIElementCopyAttributeValue(node, key, ref);
    if (err === -25205 || err === -25212) return null; // unsupported or absent
    if (err) failure(err);
    return ref[0];
  };
  const scalar = (node,key) => {
    const value = read(node,key);
    return value == null ? null : ObjC.unwrap(value);
  };
  // AXValueGetValue takes void*, not an Objective-C object reference.
  // On 64-bit macOS CGPoint and CGSize are pairs of native CGFloat doubles.
  const pair = (value,type) => {
    const buffer = $.NSMutableData.dataWithLength(16);
    const bytes = buffer.mutableBytes;
    if (!value || !$.AXValueGetValue(value,type,bytes)) throw 'ambiguous';
    const raw = new Uint8Array(16);
    for (let i = 0; i < raw.length; i++) raw[i] = bytes[i];
    return new Float64Array(raw.buffer);
  };
  const rect = node => {
    const pos = pair(read(node,'AXPosition'),1), size = pair(read(node,'AXSize'),2);
    const r = {x:pos[0], y:pos[1], width:size[0], height:size[1]};
    if (![r.x,r.y,r.width,r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0) throw 'ambiguous';
    return r;
  };
  const summary = node => {
    const role = scalar(node,'AXRole');
    if (!role) throw 'ambiguous';
    const name = scalar(node,'AXTitle') || scalar(node,'AXDescription') || '';
    return { type:role.replace(/^AX/,''), name:String(name).slice(0,120) };
  };
  const resolve = (x,y) => {
    checkBudget();
    const found = Ref(), pid = Ref();
    const err = $.AXUIElementCopyElementAtPosition(system,x,y,found);
    if (err) failure(err);
    const node = found[0];
    if (!node || $.AXUIElementGetPid(node,pid)) throw 'provider_failed';
    const front = frontProcess(), win = front.windows[0], window = describe(front,win);
    if (window.pid !== pid[0] || window.pid === ownerPid || !window.bounds) throw 'target_changed';
    const owner = read(node,'AXWindow'), app = $.AXUIElementCreateApplication(window.pid);
    const focused = read(app,'AXFocusedWindow');
    if (!owner || !focused || !$.CFEqual(owner,focused)) throw 'target_changed';
    const winRect = rect(owner);
    if (JSON.stringify(winRect) !== JSON.stringify(window.bounds)) throw 'target_changed';
    // An attached sheet may be a sibling of the target. Check it even when
    // the hit itself is a toolbar control outside the sheet's rectangle.
    if (win.sheets().length || scalar(owner,'AXModal') ||
        ['AXDialog','AXSystemDialog','AXSheet'].includes(scalar(owner,'AXSubrole'))) window.modal = true;
    const ancestors = [];
    let panel, selectedTool;
    let current = node;
    while (!$.CFEqual(current,owner)) {
      if (ancestors.length >= 32) throw 'budget_exhausted';
      if (scalar(current,'AXHidden') || scalar(current,'AXEnabled') === false) throw 'unsafe_ancestor';
      const item = summary(current);
      if (['Sheet','Dialog','SystemDialog'].includes(item.type) || scalar(current,'AXModal')) window.modal = true;
      if (current !== node) {
        ancestors.push(item);
        if (!panel && item.name && ['Group','SplitGroup','ScrollArea','TabGroup'].includes(item.type)) panel = item.name;
      }
      if (item.type === 'Toolbar') {
        const selected = read(current,'AXSelectedChildren');
        if (selected && selected.count === 1) selectedTool = summary(selected.objectAtIndex(0)).name;
      }
      current = read(current,'AXParent');
      if (!current) throw 'unsafe_ancestor';
    }
    if (window.modal) return {window,control:null,reason:'unsafe_ancestor'};
    const nativeId = scalar(node,'AXIdentifier');
    if (typeof nativeId !== 'string' || !nativeId.trim()) return {window,control:null,reason:'missing_identity'};
    const r = rect(node);
    if (x < r.x || y < r.y || x >= r.x+r.width || y >= r.y+r.height) throw 'stale_hit';
    const names = Ref();
    const actionError = $.AXUIElementCopyActionNames(node,names);
    if (actionError && actionError !== -25206) failure(actionError);
    const actions = actionError ? [] : ObjC.deepUnwrap(names[0]).map(a => a.replace(/^AX/, '')).sort();
    const control = Object.assign(summary(node),r,{
      nativeId,modal:false,enabled:scalar(node,'AXEnabled') === true,actions,ancestors,panel,selectedTool
    });
    const top = visibleWindows().find(v => {
      const b = v.kCGWindowBounds;
      // Tomo's screen-saver-level drawing overlay is click-through. AX
      // must still identify the external app and its focused window.
      if (v.kCGWindowOwnerPID === ownerPid && v.kCGWindowLayer !== 0) return false;
      return v.kCGWindowAlpha !== 0 && x >= b.X && y >= b.Y && x < b.X+b.Width && y < b.Y+b.Height;
    });
    if (!top || top.kCGWindowOwnerPID !== window.pid || !top.kCGWindowNumber) throw 'target_changed';
    const bounds = top.kCGWindowBounds;
    if (bounds.X !== winRect.x || bounds.Y !== winRect.y || bounds.Width !== winRect.width || bounds.Height !== winRect.height)
      throw 'target_changed';
    const signature = JSON.stringify([window,top.kCGWindowNumber,control,x,y]);
    // The provider may have yielded while reading attributes. Re-hit as
    // the final native check, including for the first read-only observation.
    const last = Ref();
    if (win.sheets().length || $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== window.pid ||
        $.AXUIElementCopyElementAtPosition(system,x,y,last) || !$.CFEqual(last[0],node)) throw 'target_changed';
    checkBudget();
    return {window,control,signature,node,owner};
  };
  // An inspection may have relied on a selected tool or editor surface.
  // Re-hit those exact controls without enumerating unrelated status text.
  const checkEditor = items => {
    if (!items) return;
    const until = Date.now() + 750;
    for (const item of items) {
      const hit = resolve(item.x + item.width / 2, item.y + item.height / 2);
      const t = hit.control;
      if (!t || !t.enabled || !item.nativeId ||
          ['nativeId','type','name','x','y','width','height'].some(key => t[key] !== item[key])) throw 'target_changed';
      if (item.checked || item.selected) {
        const v = scalar(hit.node,'AXValue');
        if (v !== true && v !== 1 && scalar(hit.node,'AXSelected') !== true) throw 'target_changed';
      }
      if (Date.now() >= until) throw 'budget_exhausted';
    }
  };
  const reasonOf = error => ['budget_exhausted','provider_failed','stale_hit','unsafe_ancestor',
    'target_changed','ambiguous','missing_identity'].includes(error) ? error : 'provider_failed';
`

// No native references or provider messages leave the process. After the
// first press any error is uncertain delivery, even for a multi-click.
export const MAC_HIT_CLICK = `
  const files = $.NSFileManager.defaultManager;
  const position = () => $.CGEventGetLocation($.CGEventCreate(null));
  const held = () => [0,1,2].some(b => $.CGEventSourceButtonState(0,b));
  const atPoint = () => { const p = position(); return p.x === x && p.y === y; };
  const post = (type,n) => {
    const e = $.CGEventCreateMouseEvent(null,type,$.CGPointMake(x,y),button);
    if (n) $.CGEventSetIntegerValueField(e,1,n);
    if (flags) $.CGEventSetFlags(e,flags);
    $.CGEventPost(0,e);
  };
  let moved = false, pressed = false;
  try {
    const before = resolve(x,y);
    if (before.reason) throw before.reason;
    if (held() || !before.control.enabled || signature !== before.signature) throw 'target_changed';
    post(5,0);
    moved = true;
    delay(0.03);
    for (let n = 1; n <= count; n++) {
      if (form) {
        const {w} = findWindow(before.window);
        const tree = enumerate(w,before.window,[],400,deadline);
        if (tree.truncated || tree.modal || JSON.stringify(tree.elements.map(({ref,...item}) => item)) !== form)
          throw 'target_changed';
      }
      checkEditor(editorEvidence);
      const now = resolve(x,y);
      if (now.reason) throw now.reason;
      if (!$.CFEqual(now.node,before.node) || !$.CFEqual(now.owner,before.owner) ||
          signature !== now.signature || held() || !atPoint()) throw 'target_changed';
      checkBudget();
      pressed = true;
      post(down,n);
      try {
        if (!files.createFileAtPathContentsAttributes(marker,null,null)) throw 'provider_failed';
      } finally {
        post(up,n);
        delay(0.03);
        if ($.CGEventSourceButtonState(0,button)) throw 'provider_failed';
        files.removeItemAtPathError(marker,null);
      }
    }
    return null;
  } catch (e) {
    if (pressed) return {uncertain:true};
    return {reason:reasonOf(e),moved:moved && atPoint() && !held() ? {x,y} : undefined};
  }
`
