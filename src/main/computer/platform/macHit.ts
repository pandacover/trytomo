import { canvasPattern, pickerPattern, swatchPattern } from './editorPatterns'

// Walk the native hit's parents, plus the immediate children needed to verify
// a palette, choice label or canvas. Hold AX references across hover in JXA.
export const MAC_HIT = `
  ObjC.import('Cocoa');
  ObjC.import('CoreGraphics');
  ObjC.bindFunction('AXUIElementCreateSystemWide', ['id', []]);
  ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
  ObjC.bindFunction('AXUIElementCopyElementAtPosition', ['int', ['id','float','float','id*']]);
  ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id','id','id*']]);
  ObjC.bindFunction('AXUIElementIsAttributeSettable', ['int', ['id','id','bool*']]);
  ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['id','id*']]);
  ObjC.bindFunction('AXUIElementGetPid', ['int', ['id','int*']]);
  ObjC.bindFunction('AXValueGetValue', ['bool', ['id','int','void*']]);
  const system = $.AXUIElementCreateSystemWide();
  let hitCause, windowMs = 0;
  const refuse = (cause, reason = 'target_changed') => { hitCause = cause; throw reason; };
  let captureRepeat = false, repeatWindow;
  const readWindow = () => {
    const start = Date.now(), details = {};
    try {
      if (repeatWindow) return repeatWindow();
      const front = frontProcess(), win = front.windows[0];
      const window = describe(front,win,details);
      if (captureRepeat) {
        // Providers without a usable focused window keep the full check.
        try { repeatWindow = retainWindow(window,details); } catch (_) { checkBudget(); }
      }
      return {window,details,hasSheet:() => win.sheets().length > 0};
    } finally { windowMs += Math.max(0,Date.now()-start); }
  };
  const checkBudget = () => {
    if (cancelled && $.NSFileManager.defaultManager.fileExistsAtPath(cancelled)) refuse('cancelled');
    if (Date.now() >= deadline) refuse('timeout','budget_exhausted');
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
  // Between presses a fresh System Events query can exceed the user's
  // double-click interval. Retain the focused AX window only if both APIs
  // agree. Re-read its identity, geometry and sheets on every subsequent hit.
  const retainWindow = (window,details) => {
    if (!window.title || window.modal || !window.bounds || !details.sheets || details.sheets.length) return;
    const app = $.AXUIElementCreateApplication(window.pid);
    const focused = read(app,'AXFocusedWindow');
    if (!focused) return;
    const hasSheet = () => {
      const children = read(focused,'AXChildren');
      if (!children || !(Number(children.count) <= 256)) return true;
      for (let i=0; i<children.count; i++) {
        const role = scalar(children.objectAtIndex(i),'AXRole');
        if (!role || ['AXSheet','AXDialog','AXSystemDialog'].includes(role)) return true;
      }
      return false;
    };
    const same = () => {
      const active = read(app,'AXFocusedWindow');
      return active && $.CFEqual(active,focused) &&
        $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier === window.pid &&
        scalar(active,'AXTitle') === window.title &&
        (scalar(active,'AXWindowNumber') ?? null) === (details.number ?? null) &&
        scalar(active,'AXModal') === false && scalar(active,'AXSubrole') === 'AXStandardWindow' &&
        JSON.stringify(rect(active)) === JSON.stringify(window.bounds);
    };
    if (!same() || hasSheet()) return;
    return () => {
      if (!same()) refuse('replacement');
      if (hasSheet()) refuse('modal');
      return {window:withScreen({...window}),details,hasSheet};
    };
  };
  const summary = node => {
    const role = scalar(node,'AXRole');
    if (!role) throw 'ambiguous';
    const name = scalar(node,'AXTitle') || scalar(node,'AXDescription') ||
      (role === 'AXStaticText' && scalar(node,'AXValue')) || '';
    return { type:role.replace(/^AX/,''), name:String(name).slice(0,120) };
  };
  // These roles can expose a custom drawing surface or a container's
  // background. A button with no reported actions is still a button.
  const surface = ['Group','Image','Custom','Unknown','StaticText','WebArea','Document',
    'Toolbar','SplitGroup','ScrollArea','TabGroup','LayoutArea','Canvas','Pane'];
  const actionsOf = node => {
    checkBudget();
    const names = Ref(), error = $.AXUIElementCopyActionNames(node,names);
    // Passive AX nodes can explicitly report kAXErrorActionUnsupported.
    if (error === -25206 && [...surface,'Row'].includes(scalar(node,'AXRole').replace(/^AX/,''))) return [];
    if (error) failure(error);
    return ObjC.deepUnwrap(names[0]).map(a => a.replace(/^AX/, '')).sort();
  };
  const identity = (node,optional = false) => {
    const id = scalar(node,'AXIdentifier');
    if (optional && (id == null || (typeof id === 'string' && !id.trim()))) return undefined;
    if (typeof id !== 'string' || !id.trim()) throw 'missing_identity';
    return id;
  };
  const contains = (r,x,y) => x >= r.x && y >= r.y && x < r.x+r.width && y < r.y+r.height;
  const encloses = (outer,r) => r.x >= outer.x && r.y >= outer.y &&
    r.x+r.width <= outer.x+outer.width && r.y+r.height <= outer.y+outer.height;
  const dialog = type => ['AXDialog','AXSheet','AXSystemDialog','AXWindow'].includes(type);
  const swatch = ${swatchPattern}, picker = ${pickerPattern}, canvas = ${canvasPattern};
  // A group can label a smaller radio or checkbox. An unnamed image can
  // expose a canvas through one inert static-text child. Keep the outer
  // bounds for hit testing, even when the choice itself is much smaller.
  // For an ordinary gap, each child must be away from the point. Keep its
  // evidence and reference so a moved or replaced child invalidates the hit.
  const resolveChildren = (node,control,children,inspect,x,y) => {
    if (children.count > 64 || (control.actions.length &&
        !(control.type === 'Image' && control.actions.length === 1 && control.actions[0] === 'Press'))) throw 'ambiguous';
    if (control.type === 'Image' && (control.name || children.count !== 1)) throw 'ambiguous';
    let target = null, gap = false, onText = false;
    for (let i = 0; i < children.count; i++) {
      const child = children.objectAtIndex(i), item = inspect(child,node);
      if (!encloses(control,item) || dialog('AX'+item.type)) throw 'ambiguous';
      if (item.type === 'StaticText' && !item.actions.length) {
        const descendants = read(child,'AXChildren');
        if (descendants && descendants.count) throw 'ambiguous';
        if (control.type === 'Image') {
          control.name = item.name;
          if (!canvas.test(control.name)) throw 'ambiguous';
          control.type = 'Canvas';
          return node;
        }
        if (contains(item,x,y)) onText = true;
        continue;
      }
      if (!['RadioButton','CheckBox'].includes(item.type)) {
        if (target || control.type === 'Image' || contains(item,x,y) || scalar(child,'AXFocused') ||
            (item.name && (control.name === item.name || control.name.startsWith(item.name + ' — '))))
          throw 'ambiguous';
        if (surface.includes(item.type)) {
          const descendants = read(child,'AXChildren');
          if (item.actions.length || (descendants && descendants.count)) throw 'ambiguous';
        }
        gap = true;
        continue;
      }
      if (target || gap || control.type !== 'Group' || !control.nativeId ||
          !item.name || control.name.length >= 120 ||
          (item.name !== control.name && !control.name.startsWith(item.name + ' — ')) ||
          !item.enabled || item.actions.length !== 1 || item.actions[0] !== 'Press')
        throw 'ambiguous';
      target = child;
      control.type = item.type;
      control.nativeId = identity(child);
      control.actions = item.actions;
    }
    if (!target && onText) throw 'ambiguous';
    return target || node;
  };
  const inlinePalette = (row,node,x,y,inspect,control,modal,strip) => {
    const r = rect(row), children = read(row,'AXChildren');
    if (!children || children.count < 1 || children.count > 16 || actionsOf(row).length) throw 'unsafe_ancestor';
    if (strip && (children.count !== 2 || !encloses(r,rect(strip)) || scalar(strip,'AXFocused') ||
        read(strip,'AXChildren').count >= 16)) throw 'unsafe_ancestor';
    const ids = new Set(), colors = new Set();
    let found = false, name;
    for (let i = 0; i < children.count; i++) {
      const child = children.objectAtIndex(i), item = inspect(child,row), id = identity(child);
      if (strip && $.CFEqual(child,strip)) {
        if (found || item.type !== 'Group' || item.name || item.actions.length || ids.has(id)) throw 'unsafe_ancestor';
        ids.add(id);
        found = true;
        continue;
      }
      const hit = $.CFEqual(child,node);
      if (hit && (id !== control.nativeId || item.name !== control.name || item.x !== control.x ||
          item.y !== control.y || item.width !== control.width || item.height !== control.height)) throw 'target_changed';
      if (ids.has(id) || item.type !== 'Button' || !item.enabled || !encloses(r,item) ||
          contains(item,x,y) !== hit || item.actions.length !== 1 || item.actions[0] !== 'Press') throw 'unsafe_ancestor';
      ids.add(id);
      if (swatch.test(item.name)) {
        const color = item.name.toLowerCase();
        if (strip || colors.has(color) || item.expanded != null) throw 'unsafe_ancestor';
        colors.add(color);
        if (hit) found = true;
      } else {
        if (name || hit || !picker.test(item.name) || item.expanded !== false) throw 'unsafe_ancestor';
        name = item.name;
      }
    }
    if (!found || (!name && (modal || strip))) throw 'unsafe_ancestor';
    if (!name) return {type:'Group',name:''}; // Ordinary toolbar evidence still required.
    return {type:'InlinePalette',name};
  };
  // Event delegation can expose AXPress on the group directly under a
  // document. Only the full-size group inside it may take focus.
  // AXFocused alone only tells us about current focus.
  const requireNonfocusable = (node,allowAbsent = false) => {
    checkBudget();
    const focusable = Ref();
    const error = $.AXUIElementIsAttributeSettable(node,'AXFocused',focusable);
    // Static surfaces can lack AXFocused entirely. A pressable document
    // wrapper still needs an explicit negative answer.
    if (allowAbsent && error === -25205) return;
    if (error) failure(error);
    if (focusable[0] !== false && focusable[0] !== 0) throw 'unsafe_ancestor';
  };
  const documentMount = (path,index,control) => {
    const inner = path[index-1], wrapper = path[index], doc = path[index+1];
    if (!doc || doc.type !== 'Document' || !encloses(doc.bounds,control) ||
        path.some((item,i) => i !== index+1 && item.type === 'Document') ||
        scalar(wrapper.node,'AXFocused') || scalar(wrapper.node,'AXExpanded') != null)
      throw 'unsafe_ancestor';
    for (const {bounds} of [inner,wrapper]) {
      if (bounds.x !== doc.bounds.x || bounds.y !== doc.bounds.y ||
          bounds.width !== doc.bounds.width || bounds.height !== doc.bounds.height) throw 'unsafe_ancestor';
    }
    requireNonfocusable(wrapper.node);
  };
  const topmostAt = (x,y) => visibleWindows().find(v => {
    const b = v.kCGWindowBounds;
    // Tomo's screen-saver-level drawing overlay is click-through.
    if (v.kCGWindowOwnerPID === ownerPid && v.kCGWindowLayer !== 0) return false;
    return v.kCGWindowAlpha !== 0 && x >= b.X && y >= b.Y && x < b.X+b.Width && y < b.Y+b.Height;
  });
  const resolve = (x,y) => {
    checkBudget();
    const found = Ref(), pid = Ref();
    const err = $.AXUIElementCopyElementAtPosition(system,x,y,found);
    if (err) failure(err);
    const node = found[0];
    if (!node || $.AXUIElementGetPid(node,pid)) throw 'provider_failed';
    const {window,details,hasSheet} = readWindow();
    if (window.pid !== pid[0] || window.pid === ownerPid) refuse('owner');
    const owner = read(node,'AXWindow'), app = $.AXUIElementCreateApplication(window.pid);
    const focused = read(app,'AXFocusedWindow');
    // A missing AX relationship is common on custom drawing surfaces. Only
    // contradictory evidence rules out a separately checked pixel click.
    if (owner && focused && !$.CFEqual(owner,focused)) refuse('owner');
    const candidate = owner || focused, winRect = window.bounds;
    if (!candidate || !winRect) refuse('missing_window','missing_identity');
    const pos = read(candidate,'AXPosition'), size = read(candidate,'AXSize');
    const origin = pos && pair(pos,1), extent = size && pair(size,2);
    if ((origin && (origin[0] !== winRect.x || origin[1] !== winRect.y)) ||
        (extent && (extent[0] !== winRect.width || extent[1] !== winRect.height))) refuse('geometry');
    if (!owner || !focused || !origin || !extent) refuse('missing_window','missing_identity');
    // An attached sheet may be a sibling of the target. Check it even when
    // the hit itself is a toolbar control outside the sheet's rectangle.
    if (scalar(owner,'AXModal') ||
        ['AXDialog','AXSystemDialog','AXSheet'].includes(scalar(owner,'AXSubrole'))) window.modal = true;
    const ancestors = [], refs = [], evidence = [];
    const inspect = (child,parent) => {
      const childPid = Ref(), childOwner = read(child,'AXWindow'), actual = read(child,'AXParent');
      if ($.AXUIElementGetPid(child,childPid) || childPid[0] !== window.pid || !childOwner ||
          !$.CFEqual(childOwner,owner) || !actual || !$.CFEqual(actual,parent) ||
          scalar(child,'AXHidden') || scalar(child,'AXEnabled') === false || scalar(child,'AXModal') ||
          dialog(scalar(child,'AXSubrole'))) throw 'unsafe_ancestor';
      const item = Object.assign(summary(child),rect(child),{
        id:scalar(child,'AXIdentifier'),enabled:scalar(child,'AXEnabled') === true,
        actions:actionsOf(child),expanded:scalar(child,'AXExpanded')
      });
      refs.push(child);
      evidence.push(item);
      return item;
    };
    const r = rect(node);
    if (!contains(r,x,y)) throw 'stale_hit';
    const hit = summary(node), hitActions = actionsOf(node);
    const enabled = scalar(node,'AXEnabled');
    if (enabled === false) throw 'stale_hit';
    const passive = surface.includes(hit.type) && !hitActions.length;
    const control = Object.assign(hit,r,{
      nativeId:identity(node,passive),modal:false,enabled,actions:hitActions,ancestors
    });
    const path = [];
    let current = node, target = node, special = false, strip = null, mount = -1;
    if (surface.includes(control.type)) {
      const children = read(node,'AXChildren');
      if (children && (!Number.isSafeInteger(children.count) || children.count < 0)) throw 'provider_failed';
      if (children && children.count) {
        evidence.push([control.nativeId,control.type,control.name]);
        target = resolveChildren(node,control,children,inspect,x,y);
        special = true;
      }
      if (passive && target === node) {
        // A separate label can activate a control outside the label's bounds.
        const labelled = read(node,'AXServesAsTitleForUIElements');
        if ((labelled && labelled.count !== 0) || !control.enabled || scalar(node,'AXFocused') ||
            scalar(node,'AXExpanded') != null || scalar(node,'AXSelected') != null)
          throw 'ambiguous';
        control.pointOnly = true;
      }
    }
    while (!$.CFEqual(current,owner)) {
      if (ancestors.length >= 32) throw 'budget_exhausted';
      if (scalar(current,'AXHidden') || scalar(current,'AXEnabled') === false ||
          dialog(scalar(current,'AXSubrole'))) throw 'unsafe_ancestor';
      let item = summary(current);
      const modal = scalar(current,'AXModal');
      if (dialog('AX'+item.type)) throw 'unsafe_ancestor';
      if (current !== node) {
        refs.push(current);
        let actions;
        if (item.type === 'WebArea') item.type = 'Document';
        // Only an embedded group can represent an inline picker. A sheet,
        // native dialog or enclosing action always blocks the gesture.
        if ((!ancestors.length || (ancestors.length === 1 && strip)) && item.type === 'Group' && !item.name &&
            control.type === 'Button' && swatch.test(control.name)) {
          item = inlinePalette(current,node,x,y,inspect,control,modal,strip);
          if (strip) { ancestors.pop(); strip = null; }
          else if (item.type === 'Group') strip = current;
          special = true;
          actions = []; // inlinePalette already checked the group.
        } else {
          if (modal || ['Link','Button','MenuItem','RadioButton','CheckBox'].includes(item.type)) throw 'unsafe_ancestor';
          if (['Group','Custom','Image','Row'].includes(item.type)) actions = actionsOf(current);
          if (actions && actions.length) {
            // A passive point must be a leaf, independently of the wrapper.
            const leaf = !special && control.pointOnly && ['Group','Image','Custom'].includes(control.type);
            const direct = ['Button','ToggleButton','Tab','RadioButton','CheckBox'].includes(control.type) &&
              control.actions.length === 1 && control.actions[0] === 'Press';
            if (!leaf && !direct && !(special && control.type === 'Canvas')) throw 'unsafe_ancestor';
            if (mount !== -1 || item.type !== 'Group' || item.name || actions.length !== 1 || actions[0] !== 'Press' ||
                !path.length || path[path.length-1].type !== 'Group')
              throw 'unsafe_ancestor';
            mount = path.length;
            special = true;
          }
        }
        path.push({node:current,type:item.type,actions,modal});
        ancestors.push(item);
        if (!control.panel && item.name && ['Group','SplitGroup','ScrollArea','TabGroup'].includes(item.type))
          control.panel = item.name;
      } else if (modal) throw 'unsafe_ancestor';
      if (item.type === 'Toolbar') {
        const selected = read(current,'AXSelectedChildren');
        if (selected && selected.count === 1) control.selectedTool = summary(selected.objectAtIndex(0)).name;
      }
      current = read(current,'AXParent');
      if (!current) throw 'unsafe_ancestor';
    }
    if (control.pointOnly) requireNonfocusable(node,mount === -1);
    if (special || control.pointOnly) {
      for (let i = 0; i < path.length; i++) {
        const parent = path[i];
        const passiveParent = control.pointOnly && ['Custom','LayoutArea','Pane','Row'].includes(parent.type);
        if (!passiveParent && !['Group','Toolbar','InlinePalette','Document','SplitGroup','ScrollArea','TabGroup'].includes(parent.type))
          throw 'unsafe_ancestor';
        if (control.pointOnly && (scalar(parent.node,'AXExpanded') != null ||
            scalar(parent.node,'AXSelected') != null || (parent.type === 'Row' && scalar(parent.node,'AXFocused'))))
          throw 'unsafe_ancestor';
        const actions = parent.actions || actionsOf(parent.node);
        if (i !== mount && actions.length) throw 'unsafe_ancestor';
        if (control.pointOnly || (mount !== -1 && i <= mount+1)) {
          const process = Ref(), win = read(parent.node,'AXWindow');
          if ($.AXUIElementGetPid(parent.node,process) || process[0] !== window.pid ||
              !win || !$.CFEqual(win,owner)) throw 'unsafe_ancestor';
        }
        parent.bounds = rect(parent.node);
        if (!contains(parent.bounds,x,y)) throw 'unsafe_ancestor';
        const id = mount !== -1 && Math.abs(i-mount) <= 1 ? identity(parent.node) : scalar(parent.node,'AXIdentifier');
        evidence.push([id,parent.modal,parent.bounds,actions]);
      }
      if (mount !== -1) { documentMount(path,mount,control); control.documentMount = true; }
    }
    // A canvas can receive clicks itself. Its fallback text never authorizes
    // a press on an arbitrary interactive image outside a document.
    if (control.type === 'Canvas' && control.actions.length &&
        (!special || !ancestors.some(a => a.type === 'Document'))) throw 'unsafe_ancestor';
    if (window.modal) { hitCause = 'modal'; return {window,control:null,reason:'unsafe_ancestor'}; }
    const top = topmostAt(x,y);
    const number = details.number;
    if (!top || top.kCGWindowOwnerPID !== window.pid || !top.kCGWindowNumber ||
        (number != null && number !== top.kCGWindowNumber)) refuse('obscured');
    const bounds = top.kCGWindowBounds;
    if (bounds.X !== winRect.x || bounds.Y !== winRect.y || bounds.Width !== winRect.width || bounds.Height !== winRect.height)
      refuse('geometry');
    const signature = JSON.stringify([window,top.kCGWindowNumber,control,x,y,evidence]);
    // The provider may have yielded while reading attributes. Re-hit as
    // the final native check, including for the first read-only observation.
    const last = Ref();
    if (hasSheet()) refuse('modal');
    if ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== window.pid) refuse('owner');
    const lastError = $.AXUIElementCopyElementAtPosition(system,x,y,last);
    if (lastError) failure(lastError);
    if (!$.CFEqual(last[0],node)) refuse('replacement');
    checkBudget();
    return {window,control,signature,node,owner,refs,target,special};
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
        // Recheck the same attribute used by readControl for this role.
        const button = item.type === 'Button' || item.type === 'ToggleButton';
        const value = scalar(hit.target, button ? 'AXSelected' : 'AXValue');
        if (value !== true && value !== 1) throw 'target_changed';
      }
      if (Date.now() >= until) throw 'budget_exhausted';
    }
  };
  const reasonOf = error => ['budget_exhausted','provider_failed','stale_hit','unsafe_ancestor',
    'target_changed','ambiguous','missing_identity'].includes(error) ? error : 'provider_failed';
`

// JXA bridges JavaScript null to NSNull here. Foundation expects NSData
// and NSDictionary and can throw before the first mouse event is posted.
export const MAC_MARKER = `
  const files = $.NSFileManager.defaultManager;
  const mark = path => files.createFileAtPathContentsAttributes(path,$.NSData.data,$.NSDictionary.dictionary);
`

// No native references or provider messages leave the process. After the
// first press any error is uncertain delivery, even for a multi-click.
export const MAC_HIT_CLICK = `
  ${MAC_MARKER}
  const position = () => $.CGEventGetLocation($.CGEventCreate(null));
  const held = () => [0,1,2].some(b => $.CGEventSourceButtonState(0,b));
  const atPoint = () => { const p = position(); return p.x === x && p.y === y; };
  const post = (type,n) => {
    const e = $.CGEventCreateMouseEvent(null,type,$.CGPointMake(x,y),button);
    if (n) $.CGEventSetIntegerValueField(e,1,n);
    if (flags) $.CGEventSetFlags(e,flags);
    $.CGEventPost(0,e);
  };
  const checkTarget = owner => {
    if (!expected) return;
    if (owner.id !== expected.id) refuse('owner');
    if (!!owner.modal !== !!expected.modal) refuse('modal');
    if (JSON.stringify(owner.bounds) !== JSON.stringify(expected.bounds) ||
        JSON.stringify(owner.screen) !== JSON.stringify(expected.screen)) refuse('geometry');
  };
  const rawTarget = () => {
    const {window:owner,details} = readWindow();
    checkTarget(owner);
    // Do not infer an unobscured destination from a missing AX hit. Check
    // the foreground independently against Quartz and the prepared frame.
    if (!expected || !owner.bounds || !owner.screen || !details.sheets) refuse('missing_window','missing_identity');
    const sheets = details.sheets.map(sheet => {
      let bounds = null;
      try { bounds = [sheet.position(), sheet.size()]; } catch (_) {}
      return [attr(sheet,'AXWindowNumber'), attr(sheet,'AXIdentifier'), bounds];
    });
    const top = topmostAt(x,y);
    if (owner.pid === ownerPid || $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== owner.pid)
      refuse('owner');
    if (contains(owner.bounds,x,y)) {
      if (!top || !top.kCGWindowNumber || top.kCGWindowOwnerPID !== owner.pid) refuse('obscured');
      const b = top.kCGWindowBounds, r = owner.bounds;
      const expectedWindow = details.number != null ? top.kCGWindowNumber === details.number :
        b.X === r.x && b.Y === r.y && b.Width === r.width && b.Height === r.height;
      if (!expectedWindow && !sheets.some(([id]) => id === top.kCGWindowNumber)) refuse('obscured');
    }
    // Outside the app, preserve the observed destination for native UI such as the menu bar.
    return {top:top && top.kCGWindowNumber, pid:top && top.kCGWindowOwnerPID,
      modal:JSON.stringify([details.modal,sheets])};
  };
  // Keep a receipt for every phase until Node has read the acknowledgement.
  // The held-button marker alone disappears on release. A down receipt is
  // written BEFORE posting, so helper death after that is always uncertain.
  const steps = [], path = signature ? 'ax' : 'pixel';
  let phase = 'helper', ordinal, since = started;
  const finish = cause => {
    const now = Date.now();
    if (windowMs) steps.push({phase:'window',path,ordinal,elapsedMs:windowMs});
    steps.push({phase,path,ordinal,elapsedMs:Math.max(0,now-since-windowMs),cause});
    since = now;
    windowMs = 0;
  };
  const begin = (name,n) => {
    if (!mark(marker+'.'+n+'.'+name)) throw 'provider_failed';
    finish();
    phase = name;
    ordinal = n || undefined;
  };
  let moved = false, pressed = false, lastDown;
  try {
    begin('check',0);
    checkBudget();
    const before = signature && resolve(x,y);
    if (before && before.reason) throw before.reason;
    if (before) checkTarget(before.window);
    const rawWindow = before ? null : rawTarget();
    if (held()) refuse('held');
    if (before && (before.control.enabled === false || signature !== before.signature)) refuse('replacement');
    const interval = count > 1 ? $.NSEvent.doubleClickInterval * 1000 : 0;
    begin('hover',1);
    checkBudget();
    post(5,0);
    moved = true;
    delay(0.03);
    for (let n = 1; n <= count; n++) {
      begin('check',n);
      checkBudget();
      if (form) {
        const {w} = findWindow(before.window);
        const local = JSON.parse(form).find(e => e.panelId);
        const tree = enumerate(w,before.window,[],400,deadline,local && local.nativeId);
        if (tree.truncated || tree.modal || JSON.stringify(tree.elements.map(({ref,...item}) => item)) !== form)
          refuse('replacement');
      }
      checkEditor(editorEvidence);
      captureRepeat = n === 1 && count > 1;
      if (before) {
        const now = resolve(x,y);
        if (now.reason) throw now.reason;
        checkTarget(now.window);
        if (!$.CFEqual(now.node,before.node) || !$.CFEqual(now.owner,before.owner) ||
            now.refs.length !== before.refs.length || now.refs.some((item,i) => !$.CFEqual(item,before.refs[i])) ||
            signature !== now.signature) refuse('replacement');
      } else {
        const now = rawTarget();
        if (now.modal !== rawWindow.modal) refuse('modal');
        if (now.top !== rawWindow.top || now.pid !== rawWindow.pid) refuse('obscured');
      }
      if (held()) refuse('held');
      if (!atPoint()) refuse('pointer');
      if (n > 1 && !(Date.now()-lastDown < interval)) refuse('interval');
      checkBudget();
      begin('down',n);
      if (!mark(marker)) throw 'provider_failed';
      // File I/O can yield. Recheck takeover and timing immediately before
      // posting, and never clean up a button we haven't claimed.
      try {
        if (held()) refuse('held');
        if (!atPoint()) refuse('pointer');
        if (n > 1 && !(Date.now()-lastDown < interval)) refuse('interval');
        checkBudget();
      } catch (e) {
        files.removeItemAtPathError(marker,null);
        throw e;
      }
      lastDown = Date.now();
      pressed = true;
      try {
        post(down,n);
      } finally {
        try { begin('up',n); } finally { post(up,n); }
        delay(0.03);
        if ($.CGEventSourceButtonState(0,button)) throw 'provider_failed';
        files.removeItemAtPathError(marker,null);
      }
    }
    finish();
    return {complete:true,steps};
  } catch (e) {
    const reason = reasonOf(e);
    finish(hitCause || reason);
    // Both pointer checks passed before the first down. A subsequent
    // pointer change belongs to the user, even on a partial double-click.
    if (pressed) return {uncertain:true,steps,moved:{x,y}};
    return {reason,steps,moved:moved && atPoint() && !held() ? {x,y} : undefined};
  }
`
