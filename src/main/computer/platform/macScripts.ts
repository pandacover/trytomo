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
  const windowRef = (p, w) => {
    const pid = p.unixId();
    const title = titleOf(w);
    const number = attr(w, 'AXWindowNumber');
    return { pid, process:p.name(), title, id:pid + ':' + (number || title) };
  };
  const frontProcess = () => se.processes.whose({ frontmost:true })[0];
  const describe = (p,w) => {
    const info = windowRef(p,w);
    if (attr(w,'AXModal') === true || ['AXDialog','AXSystemDialog'].includes(attr(w,'AXSubrole'))) info.modal = true;
    try { if (w.sheets().length) info.modal = true } catch (_) {}
    ObjC.import('AppKit');
    const screens = $.NSScreen.screens;
    const top = screens.objectAtIndex(0).frame.size.height;
    let x=0, y=0, width=1, height=1;
    try {
      [x,y] = w.position(); [width,height] = w.size();
      info.bounds = { x, y, width, height };
    } catch (_) {}
    let best = -1;
    let display;
    for (let i=0; i<screens.count; i++) {
      const f = screens.objectAtIndex(i).frame;
      const left=f.origin.x, upper=top - f.origin.y - f.size.height;
      const area = Math.max(0, Math.min(x+width,left+f.size.width) - Math.max(x,left)) *
                   Math.max(0, Math.min(y+height,upper+f.size.height) - Math.max(y,upper));
      if (area > best) {
        best = area;
        display = screens.objectAtIndex(i);
        info.screen = { x:left, y:upper, width:f.size.width, height:f.size.height };
      }
    }
    try {
      const id = ObjC.unwrap(display.deviceDescription.objectForKey('NSScreenNumber'));
      if (id != null) info.displayId = String(id);
    } catch (_) {}
    return info;
  };
  const findWindow = ref => {
    const p = se.processes.whose({ unixId:ref.pid })[0];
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

/** Find the retained control by its original location in the accessibility tree, then
 * validate its identity. Never use its old display coordinates as a fallback. */
export const MAC_RESOLVE = `
  const {p,w} = findWindow(ref.window);
  const all = w.entireContents();
  const el = all[ref.index];
  if (!el || el.role() !== ref.role || label(el) !== ref.name ||
      (ref.identifier && attr(el,'AXIdentifier') !== ref.identifier)) return null;
  const current = readControl(el,ref.role,ref.name);
  if (!current || attr(el,'AXHidden') === true || attr(w,'AXMinimized') === true) return null;
  const cx = current.x + current.width/2, cy = current.y + current.height/2;
  const [wx,wy] = w.position(), [ww,wh] = w.size();
  if (cx<wx || cx>=wx+ww || cy<wy || cy>=wy+wh) return null;
  if (acting) {
    const front = frontProcess();
    if (windowRef(front,front.windows[0]).id !== ref.window.id || current.disabled) return null;
    const top = visibleWindows().find(v => {
      const b = v.kCGWindowBounds;
      return v.kCGWindowLayer === 0 && v.kCGWindowAlpha !== 0 &&
        cx >= b.X && cy >= b.Y && cx < b.X+b.Width && cy < b.Y+b.Height;
    });
    if (!top || top.kCGWindowOwnerPID !== ref.window.pid) return null;
  }
  // Named actions stay on the freshly resolved accessibility object. A
  // coordinate fallback could press another control or replace a new draft.
  if (named) {
    const fresh = readControl(el,el.role(),label(el));
    if (!fresh || fresh.disabled || ['type','name','x','y','width','height','checked','selected','expanded']
        .some(key => fresh[key] !== named.expected[key])) return null;
    if (named.text !== undefined) {
      if (fresh.value !== '' || fresh.valueTruncated) return null;
      el.value = named.text;
    } else el.actions.byName('AXPress').perform();
  }
  return current;
`

/** Keep form revalidation and ui_elements on exactly the same projection. The
 * deadline must already be running when System Events enumerates the window. */
export const MAC_TREE = `
  // Read the whole window first so a sibling sheet, duplicate control or
  // incomplete scan cannot disappear when we narrow to the local panel.
  const panelElements = (out, all, panelFor, deadline) => {
    const matches = out.filter(e => e.nativeId === panelFor);
    if (matches.length !== 1) return out;
    const target = matches[0];
    const parents = item => {
      let node = all[item.ref.index];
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
    const out = []; let truncated = false, modal = !!target.modal;
    const want = new Set(['AXButton','AXToggleButton','AXCheckBox','AXRadioButton','AXTextField','AXTextArea','AXPopUpButton','AXMenuItem','AXMenuButton','AXLink','AXTab','AXRow','AXCell','AXSlider','AXComboBox','AXStaticText','AXGroup','AXImage','AXToolbar','AXForm']);
    const all = w.entireContents();
    for (let index = 0; index < all.length; index++) {
      if (Date.now() >= deadline) { truncated = true; break; }
      try {
        const el = all[index];
        const role = el.role();
        if (role === 'AXSheet' || role === 'AXDialog' || role === 'AXSystemDialog') modal = true;
        if (!want.has(role)) continue;
        const name = label(el);
        if (!words.every(word => name.toLowerCase().includes(word))) continue;
        const item = readControl(el,role,name);
        if (!item) continue;
        if (out.length >= max) { truncated = true; break; }
        item.ref = { window:target, index, role, name, identifier:item.nativeId || null };
        out.push(item);
      } catch (_) { truncated = true; }
    }
    const elements = panelFor && !truncated && !modal ? panelElements(out, all, panelFor, deadline) : out;
    return { elements, truncated:truncated || Date.now() >= deadline, modal };
  };
`
