// Small JXA routines shared by reads, focus restoration and input. All UI coordinates
// are in top-left, desktop-relative points, including displays left of or above the main one.
export const MAC_WINDOWS = `
  const se = Application('System Events');
  const titleOf = w => { try { return w.name() || '' } catch (e) { return '' } };
  const attr = (e, key) => { try { return e.attributes.byName(key).value() } catch (_) { return null } };
  const visibleWindows = () => {
    ObjC.import('CoreGraphics');
    return ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
  };
  const windowRef = (p, w, details) => {
    const pid = p.unixId();
    const title = titleOf(w);
    const number = attr(w, 'AXWindowNumber');
    if (details) details.number = number;
    return { pid, process:p.name(), title, id:pid + ':' + (number || title) };
  };
  // Resolve the process once per check. Replaying a lazy System Events query
  // for every attribute can exhaust the double-click interval.
  const frontProcess = () => se.processes.whose({ frontmost:true })()[0];
  const describe = (p,w,details) => {
    const info = windowRef(p,w,details);
    const modal = attr(w,'AXModal'), subrole = attr(w,'AXSubrole');
    if (modal === true || ['AXDialog','AXSystemDialog'].includes(subrole)) info.modal = true;
    if (details) details.modal = [modal,subrole];
    try {
      const sheets = w.sheets();
      if (details) details.sheets = sheets;
      if (sheets.length) info.modal = true;
    } catch (_) {}
    try {
      const [x,y] = w.position(), [width,height] = w.size();
      info.bounds = { x, y, width, height };
    } catch (_) {}
    return withScreen(info);
  };
  const withScreen = info => {
    ObjC.import('AppKit');
    const screens = $.NSScreen.screens;
    const top = screens.objectAtIndex(0).frame.size.height;
    const {x,y,width,height} = info.bounds || {x:0,y:0,width:1,height:1};
    let best = -1;
    for (let i=0; i<screens.count; i++) {
      const f = screens.objectAtIndex(i).frame;
      const left=f.origin.x, upper=top - f.origin.y - f.size.height;
      const area = Math.max(0, Math.min(x+width,left+f.size.width) - Math.max(x,left)) *
                   Math.max(0, Math.min(y+height,upper+f.size.height) - Math.max(y,upper));
      if (area > best) {
        best = area;
        info.screen = { x:left, y:upper, width:f.size.width, height:f.size.height };
      }
    }
    return info;
  };
  const findWindow = ref => {
    const p = se.processes.whose({ unixId:ref.pid })()[0];
    const matches = p.windows().filter(w => windowRef(p,w).id === ref.id);
    if (matches.length !== 1) throw new Error('Window is closed or ambiguous. Check list_windows.');
    return {p, w:matches[0]};
  };
`

export const MAC_CONTROLS = `
  const valued = new Set(['AXCheckBox','AXRadioButton','AXTab','AXTextField','AXTextArea','AXComboBox','AXSlider','AXPopUpButton']);
  const label = el => String(el.name() || el.description() || el.title() || '').slice(0,120);
  const readControl = (el, role, name) => {
    const [x,y] = el.position(), [width,height] = el.size();
    if (width < 2 || height < 2) return null;
    const e = { type:role.replace('AX',''), name, x, y, width, height };
    const nativeId = attr(el,'AXIdentifier');
    if (nativeId && typeof nativeId === 'string') e.nativeId = nativeId;
    if (role !== 'AXStaticText') {
      try { e.disabled = el.enabled() === false } catch (_) {}
      try {
        if (valued.has(role) && el.subrole() === 'AXSecureTextField') e.sensitive = true;
        else if (valued.has(role)) {
          const v = el.value();
          if (role === 'AXCheckBox' && v != null) e.checked = v === 2 ? 'mixed' : !!v;
          else if (role === 'AXRadioButton' || role === 'AXTab') { if (v != null) e.selected = !!v }
          else if (v != null) {
            e.value = String(v).slice(0,80);
            if (e.value !== String(v)) e.valueTruncated = true;
          }
        }
      } catch (_) {}
      if (role === 'AXButton' || role === 'AXToggleButton') {
        const selected = attr(el,'AXSelected');
        if (typeof selected === 'boolean') e.selected = selected;
      }
      if (role === 'AXRow') { try { e.selected = !!el.selected() } catch (_) {} }
      if (role === 'AXRow' || role === 'AXPopUpButton' || role === 'AXButton' || role === 'AXToggleButton') {
        const expanded = attr(el,'AXExpanded');
        if (typeof expanded === 'boolean') e.expanded = expanded;
      }
    }
    return e;
  };
  const readFocus = (p, includeValue = true, requireNative = false) => {
    const el = attr(p,'AXFocusedUIElement');
    if (!el) return null;
    const e = includeValue ? readControl(el,el.role(),label(el)) : (() => {
      const [x,y] = el.position();
      return { x, y, name:label(el), type:el.role().replace('AX','') };
    })();
    if (!e) return null;
    const identifier = attr(el,'AXIdentifier');
    if (requireNative && (typeof identifier !== 'string' || !identifier.trim() || !el.enabled())) return null;
    e.id = typeof identifier === 'string' && identifier ? identifier :
      JSON.stringify([p.unixId(),e.type,e.name,e.x,e.y]);
    return e;
  };
`

// System Events can reuse the same AXIdentifier after switching tabs.
// Follow only the focused branch, without reading field names or contents.
export const MAC_HISTORY = `
  const historyFocus = p => {
    const el = attr(p,'AXFocusedUIElement');
    const id = el && attr(el,'AXIdentifier');
    const identified = value => typeof value === 'string' && !!value.trim();
    if (!identified(id) || !el.enabled()) return null;
    const role = el.role();
    if (role === 'AXButton' || role === 'AXToggleButton') {
      const button = readControl(el,role,label(el));
      return button && { ...button, id };
    }
    const win = p.windows[0], number = attr(win,'AXWindowNumber'), title = titleOf(win);
    const unsafe = node => attr(node,'AXModal') === true || attr(node,'AXEnabled') === false ||
      attr(node,'AXHidden') === true || ['AXDialog','AXSystemDialog','AXSheet','AXSecureTextField'].includes(attr(node,'AXSubrole'));
    if (unsafe(win) || win.sheets().length) return null;
    // Some providers omit AXWindowNumber. Only a unique, nonempty title
    // can resolve the front window in that case.
    if (!number && (!identified(title) || p.windows().filter(w => titleOf(w) === title).length !== 1)) return null;
    const document = attr(win,'AXDocument');
    const context = [p.unixId(), number, title, document];
    let node = el;
    for (let depth = 0; node && depth < 16; depth++) {
      if (unsafe(node)) return null;
      const kind = depth ? node.role() : role;
      if (!identified(kind) || ['AXSheet','AXDialog','AXSystemDialog'].includes(kind)) return null;
      if (kind === 'AXWindow') {
        if (!depth || attr(node,'AXWindowNumber') !== number || titleOf(node) !== title ||
            attr(node,'AXDocument') !== document) return null;
        return { id, type:role.replace(/^AX/,''), name:'', scope:JSON.stringify(context) };
      }
      const identifier = depth ? attr(node,'AXIdentifier') : id, doc = attr(node,'AXDocument');
      if (!identified(identifier) && !identified(doc)) return null;
      context.push([kind, identifier, doc]);
      node = attr(node,'AXParent');
    }
    return null;
  };
`

// System Events' entireContents() materializes every descendant before giving
// the caller a single result. Walk one level at a time instead. Keep a path of
// child offsets so a later state read can go straight back to this control.
const MAC_SEARCH = `
  const walkControls = (root, deadline, visit) => {
    const queue = [{node:root,path:[]}];
    let complete = true;
    for (let head = 0; head < queue.length; head++) {
      if (Date.now() >= deadline) return false;
      const {node,path} = queue[head];
      let children;
      try { children = node.uiElements(); }
      catch (_) { complete = false; continue; }
      if (!Array.isArray(children)) { complete = false; continue; }
      if (!children.length) continue;
      if (path.length >= 64 || queue.length + children.length > 20000) return false;
      // Read sibling roles together where supported. Some providers expose
      // only per-object reads, which are still subject to the same deadline.
      let roles, names;
      if (children.length > 2) {
        try { roles = node.uiElements.role(); } catch (_) {}
        try { names = node.uiElements.name(); } catch (_) {}
      }
      for (let i = 0; i < children.length; i++) {
        if (Date.now() >= deadline) return false;
        const el = children[i], childPath = path.concat(i);
        queue.push({node:el,path:childPath});
        try {
          const role = roles && roles.length === children.length && roles[i] || el.role();
          const name = names && names.length === children.length && names[i];
          if (!role) complete = false;
          else if (visit(el,role,childPath,name) === false) return false;
        } catch (_) { complete = false; }
      }
    }
    return complete && Date.now() < deadline;
  };
  const atPath = (root,path) => {
    let el = root;
    for (const index of path) el = el.uiElements[index] || el.uiElements()[index];
    return el;
  };
  // System Events can take several Apple events per node. For named queries
  // read the AX tree in one call per node, then resolve only candidate paths
  // through the same System Events window used for input and verification.
  const searchControls = (root,target,deadline,words,visit) => {
    const fallback = () => walkControls(root,deadline,visit);
    if (!words.length || !target.title || typeof Ref !== 'function') return fallback();
    const readAX = (node,key) => {
      const out = Ref(), err = $.AXUIElementCopyAttributeValue(node,key,out);
      if (err === -25205 || err === -25212) return null;
      if (err) throw new Error('Incomplete AX read');
      return out[0];
    };
    const string = value => value && value.isKindOfClass($.NSString.class) ? ObjC.unwrap(value) : '';
    let windowAX;
    try {
      ObjC.import('Cocoa');
      ObjC.bindFunction('AXUIElementCreateApplication',['id',['int']]);
      ObjC.bindFunction('AXUIElementCopyAttributeValue',['int',['id','id','id*']]);
      ObjC.bindFunction('AXUIElementCopyMultipleAttributeValues',['int',['id','id','long','id*']]);
      const windows = readAX($.AXUIElementCreateApplication(target.pid),'AXWindows');
      for (let i = 0; i < windows.count; i++) {
        const candidate = windows.objectAtIndex(i);
        if (string(readAX(candidate,'AXTitle')) !== target.title) continue;
        if (windowAX) return fallback();
        windowAX = candidate;
      }
    } catch (_) { return fallback(); }
    if (!windowAX) return fallback();
    const keys = $(['AXRole','AXTitle','AXDescription','AXChildren']);
    const queue = [{node:windowAX,path:[]}];
    let complete = true;
    for (let head = 0; head < queue.length; head++) {
      if (Date.now() >= deadline) return false;
      const {node,path} = queue[head];
      try {
        const out = Ref();
        if ($.AXUIElementCopyMultipleAttributeValues(node,keys,0,out)) {
          if (!head) return fallback();
          complete = false;
          continue;
        }
        const row = out[0], role = string(row.objectAtIndex(0));
        if (!role) complete = false;
        // The bulk API can return a per-attribute error. Distinguish a leaf
        // from a failed branch before inferring that a match is unique.
        let children = row.objectAtIndex(3);
        if (!children.isKindOfClass($.NSArray.class)) children = readAX(node,'AXChildren');
        // JXA can expose NSUInteger as a decimal string.
        const count = children ? Number(children.count) : 0;
        if (count) {
          if (path.length >= 64 || queue.length + count > 20000) return false;
          for (let i = 0; i < count; i++)
            queue.push({node:children.objectAtIndex(i),path:path.concat(i)});
        }
        if (!head || !role) continue;
        const labels = [string(row.objectAtIndex(1)),string(row.objectAtIndex(2))];
        if (role === 'AXStaticText') labels.push(string(readAX(node,'AXValue')));
        const modal = ['AXSheet','AXDialog','AXSystemDialog'].includes(role);
        const candidates = labels.map(name => name.slice(0,120))
          .filter(name => words.every(word => name.toLowerCase().includes(word)));
        if (!modal && !candidates.length) continue;
        const el = atPath(root,path);
        if (el.role() !== role) { complete = false; continue; }
        // A same-role sibling can now occupy this path, even one that also
        // matches the query. A changed label invalidates uniqueness.
        const name = modal ? undefined : label(el);
        if (!modal && !candidates.includes(name)) { complete = false; continue; }
        if (visit(el,role,path,name) === false) return false;
      } catch (_) { complete = false; }
    }
    return complete && Date.now() < deadline;
  };
  const identityKey = (role,name,identifier) => JSON.stringify([role,name,identifier || null]);
`

/** A retained path is a hint. Verify its identity, and after a reflow accept
 * only one matching role, label and identifier in a complete window scan. */
export const MAC_RESOLVE = MAC_SEARCH + `
  const {w} = findWindow(ref.window);
  const matches = (el,role) => role === ref.role && label(el) === ref.name &&
    (attr(el,'AXIdentifier') || null) === ref.identifier;
  let el, current, newPath;
  try {
    el = atPath(w,ref.path);
    if (el && matches(el,el.role())) current = readControl(el,ref.role,ref.name);
  } catch (_) {}
  const moved = !current || ['x','y','width','height'].some(key => current[key] !== ref.bounds[key]);
  // The retained path, bounds and role/label/id agree on the fast path.
  // Never infer uniqueness from a truncated scan, even for a named operation.
  if (named && !ref.unique) return null;
  if (moved) {
    if (!ref.unique) return null;
    let match, duplicate = false;
    const complete = searchControls(w,ref.window,deadline,ref.name ? [ref.name.toLowerCase()] : [],(candidate,role,path) => {
      if (!matches(candidate,role)) return;
      if (match) { duplicate = true; return false; }
      match = candidate;
      newPath = path;
    });
    if (Date.now() >= deadline) return {timeout:true};
    if (duplicate) return null;
    if (!complete) return {unavailable:true};
    if (!match) return null;
    el = match;
    current = readControl(el,ref.role,ref.name);
  }
  if (!current || attr(el,'AXHidden') === true || attr(w,'AXMinimized') === true) return null;
  const cx = current.x + current.width/2, cy = current.y + current.height/2;
  const [wx,wy] = w.position(), [ww,wh] = w.size();
  if (cx<wx || cx>=wx+ww || cy<wy || cy>=wy+wh) return null;
  if (acting) {
    const front = frontProcess();
    if (windowRef(front,front.windows[0]).id !== ref.window.id || current.disabled ||
        (!ref.window.modal && (w.sheets().length || attr(w,'AXModal') === true))) return null;
    const top = visibleWindows().find(v => {
      const b = v.kCGWindowBounds;
      return v.kCGWindowLayer === 0 && v.kCGWindowAlpha !== 0 &&
        cx >= b.X && cy >= b.Y && cx < b.X+b.Width && cy < b.Y+b.Height;
    });
    const number = attr(w,'AXWindowNumber');
    if (!top || top.kCGWindowOwnerPID !== ref.window.pid ||
        (number != null && top.kCGWindowNumber !== number)) return null;
  }
  if (acting && ref.unique && !current.disabled &&
      ['AXButton','AXCheckBox','AXToggleButton','AXRadioButton','AXTab','AXPopUpButton','AXMenuButton'].includes(ref.role)) {
    try { if (el.actions.byName('AXPress').exists()) current.canPress = true; } catch (_) {}
  }
  // Recheck before a native operation. An exception from perform() does not
  // prove that the press failed, so it must never trigger a fallback click.
  if (named) {
    const fresh = readControl(el,el.role(),label(el));
    if (!fresh || fresh.disabled || !matches(el,el.role()) ||
        ['type','name','x','y','width','height','checked','selected','expanded']
        .some(key => fresh[key] !== named.expected[key])) return null;
    if (Date.now() >= deadline) return {timeout:true};
    if (named.text !== undefined) {
      if (fresh.value !== '' || fresh.valueTruncated) return null;
      el.value = named.text;
    } else {
      if (named.expected.canPress && !current.canPress) return null;
      el.actions.byName('AXPress').perform();
    }
  }
  return {current,newPath};
`

/** Keep form revalidation and ui_elements on exactly the same projection. The
 * deadline must already be running when System Events enumerates the window. */
export const MAC_TREE = MAC_SEARCH + `
  // Read the whole window first so a sibling sheet, duplicate control or
  // incomplete scan cannot disappear when we narrow to the local panel.
  const panelElements = (out, all, panelFor, deadline) => {
    const matches = out.filter(e => e.nativeId === panelFor);
    if (matches.length !== 1) return out;
    const target = matches[0];
    const parents = item => {
      let node = all.get(item);
      const path = [];
      for (let depth = 0; depth < 32 && Date.now() < deadline; depth++) {
        node = attr(node,'AXParent');
        if (!node) return null;
        const role = node.role();
        if (role === 'AXWindow') return path;
        if (role === 'AXGroup' || role === 'AXToolbar' || role === 'AXForm') {
          const id = attr(node,'AXIdentifier');
          const form = role === 'AXForm' || attr(node,'AXSubrole') === 'AXLandmarkForm';
          if (form && !id) return null;
          if (typeof id === 'string' && id) path.push({id,form});
        }
      }
      return null;
    };
    const path = parents(target);
    if (!path || !path.length) return out;
    const panel = path.find(p => p.form) || path[0];
    if (out.filter(e => e.nativeId === panel.id).length !== 1) return out;
    const local = [];
    for (const item of out) {
      const chain = item === target ? path : parents(item);
      if (!chain) return out;
      if (chain.some(p => p.id === panel.id)) local.push(item);
    }
    target.panelId = panel.id;
    return local;
  };
  const enumerate = (w, target, words, max, deadline, panelFor) => {
    const out = [], all = new Map(), counts = new Map(); let modal = !!target.modal;
    const want = new Set(['AXButton','AXToggleButton','AXCheckBox','AXRadioButton','AXTextField','AXTextArea','AXPopUpButton','AXMenuItem','AXMenuButton','AXLink','AXTab','AXRow','AXCell','AXSlider','AXComboBox','AXStaticText','AXGroup','AXImage','AXToolbar','AXForm']);
    const complete = searchControls(w,target,deadline,words,(el,role,path,bulkName) => {
      if (role === 'AXSheet' || role === 'AXDialog' || role === 'AXSystemDialog') modal = true;
      if (!want.has(role)) return;
      const name = typeof bulkName === 'string' && bulkName ? bulkName.slice(0,120) : label(el);
      if (!words.every(word => name.toLowerCase().includes(word))) return;
      const item = readControl(el,role,name);
      if (!item) return;
      if (out.length >= max) return false;
      const identifier = item.nativeId || null;
      const key = identityKey(role,name,identifier);
      counts.set(key,(counts.get(key) || 0) + 1);
      const {x,y,width,height} = item;
      item.ref = {window:target,path,role,name,identifier,bounds:{x,y,width,height}};
      all.set(item,el);
      out.push(item);
    });
    const truncated = !complete;
    for (const {ref} of out) {
      ref.unique = complete && !!(ref.identifier || (ref.name && ref.name.length < 120)) &&
        counts.get(identityKey(ref.role,ref.name,ref.identifier)) === 1;
    }
    const elements = panelFor && !truncated && !modal ? panelElements(out, all, panelFor, deadline) : out;
    return { elements, truncated:truncated || Date.now() >= deadline, modal };
  };
`
