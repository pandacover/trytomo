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
  const actionsOf = node => {
    checkBudget();
    const names = Ref(), error = $.AXUIElementCopyActionNames(node,names);
    // Passive AX nodes can explicitly report kAXErrorActionUnsupported.
    if (error === -25206 && ['AXGroup','AXImage','AXCustom','AXRow','AXStaticText','AXWebArea','AXToolbar',
        'AXSplitGroup','AXScrollArea','AXTabGroup'].includes(scalar(node,'AXRole'))) return [];
    if (error) failure(error);
    return ObjC.deepUnwrap(names[0]).map(a => a.replace(/^AX/, '')).sort();
  };
  const identity = node => {
    const id = scalar(node,'AXIdentifier');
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
  const labelled = (node,control,children,inspect,x,y) => {
    if (children.count > 64 || (control.actions.length &&
        !(control.type === 'Image' && control.actions.length === 1 && control.actions[0] === 'Press'))) throw 'ambiguous';
    if (control.type === 'Image' && (control.name || children.count !== 1)) throw 'ambiguous';
    let target = null, hasClips = false;
    for (let i = 0; i < children.count; i++) {
      const child = children.objectAtIndex(i), item = inspect(child,node);
      if (!encloses(control,item)) throw 'ambiguous';
      if (item.type === 'StaticText' && !item.actions.length) {
        const descendants = read(child,'AXChildren');
        if (descendants && descendants.count) throw 'ambiguous';
        if (control.type === 'Image') {
          control.name = item.name || String(scalar(child,'AXValue') || '').slice(0,120);
          if (!canvas.test(control.name)) throw 'ambiguous';
          control.type = 'Canvas';
          return node;
        }
        continue;
      }
      // A work surface can expose inert clip thumbnails away from the hit.
      if (control.type === 'Group' && ['Image','Group'].includes(item.type) && !item.actions.length &&
          !contains(item,x,y) && !scalar(child,'AXFocused')) {
        const descendants = read(child,'AXChildren');
        if (descendants ? descendants.count !== 0 : item.type === 'Group') throw 'ambiguous';
        hasClips = true;
        continue;
      }
      if (target || hasClips || control.type !== 'Group' || !['RadioButton','CheckBox'].includes(item.type) ||
          !item.name || control.name.length >= 120 ||
          (item.name !== control.name && !control.name.startsWith(item.name + ' — ')) ||
          !item.enabled || item.actions.length !== 1 || item.actions[0] !== 'Press')
        throw 'ambiguous';
      target = child;
      control.type = item.type;
      control.nativeId = identity(child);
      control.actions = item.actions;
    }
    if (!target && control.type === 'Group' && control.name) return node;
    if (!target) throw 'ambiguous';
    return target;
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
  const requireNonfocusable = node => {
    const focusable = Ref();
    const error = $.AXUIElementIsAttributeSettable(node,'AXFocused',focusable);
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
    const control = Object.assign(summary(node),r,{
      nativeId:identity(node),modal:false,enabled:scalar(node,'AXEnabled') === true,actions:actionsOf(node),ancestors
    });
    const path = [];
    let current = node, target = node, special = false, strip = null, mount = -1;
    if (['Image','Group','Custom'].includes(control.type)) {
      const children = read(node,'AXChildren');
      if (children && children.count) {
        if (control.type === 'Custom') throw 'ambiguous';
        evidence.push([control.nativeId,control.type,control.name]);
        target = labelled(node,control,children,inspect,x,y);
        special = true;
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
            const leaf = !special && ['Group','Image','Custom'].includes(control.type) &&
              !control.actions.length && !scalar(node,'AXFocused') && scalar(node,'AXExpanded') == null;
            const direct = ['Button','ToggleButton','Tab','RadioButton','CheckBox'].includes(control.type) &&
              control.actions.length === 1 && control.actions[0] === 'Press';
            if (!leaf && !direct && !(special && control.type === 'Canvas')) throw 'unsafe_ancestor';
            if (mount !== -1 || item.type !== 'Group' || item.name || actions.length !== 1 || actions[0] !== 'Press' ||
                !path.length || path[path.length-1].type !== 'Group')
              throw 'unsafe_ancestor';
            if (leaf) requireNonfocusable(node);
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
    if (special) {
      for (let i = 0; i < path.length; i++) {
        const parent = path[i];
        if (!['Group','Toolbar','InlinePalette','Document','SplitGroup','ScrollArea','TabGroup'].includes(parent.type))
          throw 'unsafe_ancestor';
        const actions = parent.actions || actionsOf(parent.node);
        if (i !== mount && actions.length) throw 'unsafe_ancestor';
        if (mount !== -1 && i <= mount+1) {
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
    if (window.modal) return {window,control:null,reason:'unsafe_ancestor'};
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
    const signature = JSON.stringify([window,top.kCGWindowNumber,control,x,y,evidence]);
    // The provider may have yielded while reading attributes. Re-hit as
    // the final native check, including for the first read-only observation.
    const last = Ref();
    if (win.sheets().length || $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== window.pid ||
        $.AXUIElementCopyElementAtPosition(system,x,y,last) || !$.CFEqual(last[0],node)) throw 'target_changed';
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
    if (before.special && (button !== 0 || flags || count !== 1)) throw 'ambiguous';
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
          now.refs.length !== before.refs.length || now.refs.some((item,i) => !$.CFEqual(item,before.refs[i])) ||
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
