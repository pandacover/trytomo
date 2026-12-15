import { canvasPattern } from './editorPatterns'

// Read-only provider for the X11 helper. AT-SPI object paths are unique only
// within a bus connection. Never substitute a display label for an identity.
export const ATSPI = String.raw`
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi as A
A.set_timeout(300, 300)
S = A.StateType
SCREEN = A.CoordType.SCREEN
canvas_pattern = r'${canvasPattern.source}'
ROLES = {
    'button':'Button', 'push-button':'Button', 'push-button-menu':'SplitButton',
    'toggle-button':'ToggleButton', 'radio-button':'RadioButton', 'check-box':'CheckBox',
    'menu-item':'MenuItem', 'link':'Link', 'page-tab':'Tab', 'tool-bar':'ToolBar',
    'entry':'Edit', 'combo-box':'ComboBox', 'slider':'Slider', 'spin-button':'Spinner',
    'list-item':'ListItem', 'tree-item':'TreeItem', 'table-row':'Row', 'table-cell':'Cell',
    'panel':'Group', 'filler':'Group', 'grouping':'Group', 'section':'Group',
    'scroll-pane':'Pane', 'image':'Image', 'drawing-area':'Custom', 'canvas':'Canvas',
    'label':'Text', 'static':'Text', 'dialog':'Dialog', 'alert':'Dialog',
    'window':'Window', 'frame':'Window'
}
CHOICES = ('RadioButton', 'CheckBox')
PASSIVE = ('Group', 'Pane', 'Document', 'ToolBar', 'Text', 'Container')
SURFACES = PASSIVE + ('Image', 'Canvas', 'Custom')
# Some AT-SPI roles can activate even without an Action interface. Don't
# mistake these for an unclassified workspace or a passive ancestor.
ACTIVE_ROLES = ('invalid', 'title-bar', 'tool-tip', 'scroll-bar', 'menu', 'popup-menu',
    'check-menu-item', 'radio-menu-item', 'tearoff-menu-item', 'switch', 'calendar',
    'table-column-header', 'table-row-header', 'column-header', 'row-header')

def native(node):
    if not node or not node.app or not node.app.bus_name or not node.path:
        fail('missing_identity')
    return node.app.bus_name + node.path

def children(node, maximum):
    count = node.get_child_count()
    if count < 0 or count > maximum: fail('budget_exhausted')
    for i in range(count):
        check()
        child = node.get_child_at_index(i)
        if not child: fail('stale_hit')
        yield child

def role(node, state):
    return role_type(node.get_role().value_nick, state)

def role_type(key, state):
    if not key: fail('provider_failed')
    if key.startswith('document-'): return 'Document'
    if key == 'text': return 'Edit' if state.contains(S.EDITABLE) else 'Text'
    if key == 'password-text': return 'Password'
    return ROLES.get(key, 'Container')

def box(node):
    r = node.get_extents(SCREEN)
    return dict(x=r.x, y=r.y, width=r.width, height=r.height)

def inside(r, x, y):
    return r['x'] <= x < r['x'] + r['width'] and r['y'] <= y < r['y'] + r['height']

def encloses(outer, inner):
    if inner['width'] <= 0 or inner['height'] <= 0: return False
    return inside(outer, inner['x'], inner['y']) and inside(outer,
        inner['x'] + inner['width'] - 1, inner['y'] + inner['height'] - 1)

def shown(state):
    return state.contains(S.SHOWING) and state.contains(S.VISIBLE)

def enabled(state):
    return state.contains(S.ENABLED) and state.contains(S.SENSITIVE)

def state_of(node, palette_parent=False):
    check()
    # Refresh the actual nodes used for verification. Disabling the entire
    # application cache stalls child enumeration on some GTK providers.
    node.clear_cache()
    state = node.get_state_set()
    if state.contains(S.DEFUNCT) or state.contains(S.STALE): fail('stale_hit')
    if shown(state):
        kind = role(node, state)
        if kind == 'Dialog' or (state.contains(S.MODAL) and not (palette_parent and kind == 'Group')):
            fail('unsafe_ancestor')
    return state

def window_node():
    if not req['pid'] or req['pid'] == req['ownerPid']: fail('target_changed')
    desktop = A.get_desktop(0)
    matches = []
    for app in children(desktop, 256):
        if app.get_process_id() != req['pid']: continue
        for win in children(app, 128):
            state = state_of(win)
            if not shown(state) or not state.contains(S.ACTIVE): continue
            # On a reparenting WM the accessible frame includes its decorations.
            # X11 independently verifies the exact client geometry and stacking.
            if (role(win, state) == 'Window' and win.get_process_id() == req['pid']
                and win.get_name() == req['window']['title']
                and encloses(box(win), req['window']['bounds'])):
                matches.append(win)
    if len(matches) != 1: fail('target_changed')
    win = matches[0]
    for child in children(win, 128): state_of(child)
    return win

def project(node, history=False):
    state = state_of(node)
    kind = role(node, state)
    if not shown(state) or kind == 'Container': return None
    # The form check needs to know a password field exists even if it has
    # no label or geometry. Never read its name, contents or descendants.
    if kind == 'Password':
        return dict(nativeId=native(node), type=kind, name='', disabled=True, x=0, y=0, width=0, height=0)
    if not node.get_component_iface(): return None
    r = box(node)
    if r['width'] <= 0 or r['height'] <= 0: return None
    name = node.get_name() or ''
    if not history and not name and kind in ('Text', 'Group', 'Pane'): return None
    item = dict(r, nativeId=native(node), type=kind, name=name[:120], disabled=not enabled(state))
    if not history and kind == 'Edit' and node.get_text_iface():
        # The accessible get_text method is a deprecated interface getter.
        length = node.get_character_count()
        if length < 0: fail('provider_failed')
        value = A.Text.get_text(node, 0, min(81, length))
        if len(value) != min(81, length) or node.get_character_count() != length: fail('target_changed')
        item.update(value=value[:80], valueTruncated=length > 80)
    if kind in ('CheckBox','ToggleButton'):
        item['checked'] = 'mixed' if state.contains(S.INDETERMINATE) else state.contains(S.CHECKED)
    if (kind in ('RadioButton','Tab','ListItem','TreeItem','Row') or
        (kind == 'Button' and (state.contains(S.SELECTABLE) or state.contains(S.SELECTED)))):
        item['selected'] = state.contains(S.SELECTED) or (kind == 'RadioButton' and state.contains(S.CHECKED))
    if state.contains(S.EXPANDABLE): item['expanded'] = state.contains(S.EXPANDED)
    return item

def walk(win, panels=False):
    # Bounded even for cyclic trees, invisible panes and filtered requests.
    count = 0
    def visit(node, depth, path):
        nonlocal count
        if depth > 64: fail('budget_exhausted')
        for child in children(node, 4096):
            count += 1
            if count > 4096: fail('budget_exhausted')
            if child.app.bus_name != win.app.bus_name: fail('target_changed')
            state = state_of(child)
            if not shown(state): continue
            yield child, path
            if role(child, state) != 'Password':
                branch = path
                if panels:
                    kind = child.get_role().value_nick
                    if kind in ('form', 'tool-bar', 'panel'):
                        branch += ((kind, native(child)),)
                yield from visit(child, depth + 1, branch)
    yield from visit(win, 0, ())

def tree(win, limit, query='', panel_for=None):
    elements, paths = [], []
    words = query.casefold().split()
    for node, path in walk(win, panels=bool(panel_for)):
        item = project(node)
        if item and all(word in item['name'].casefold() for word in words):
            if len(elements) >= limit: return dict(elements=elements, truncated=True)
            elements.append(item)
            if panel_for: paths.append(path)
    if panel_for:
        matches = [i for i,e in enumerate(elements) if e['nativeId'] == panel_for]
        if len(matches) == 1:
            index = matches[0]
            path = paths[index]
            # An enclosing form includes its toolbar and all sibling fields.
            panel = next((p for p in path if p[0] == 'form'), path[-1] if path else None)
            if panel:
                elements[index]['panelId'] = panel[1]
                elements = [e for e,parents in zip(elements, paths) if panel in parents]
    return dict(elements=elements, truncated=False)

def find(win, nativeId):
    for node, _ in walk(win):
        if native(node) == nativeId: return node
    fail('stale_hit')

def history_scope(win, node, item):
    # A widget can retain focus while its document or editing container is
    # replaced. Bind the native path, without reading any editable text.
    chain, seen = [], set()
    while True:
        if len(chain) >= 65: fail('budget_exhausted')
        key = native(node)
        if key in seen or node.app.bus_name != win.app.bus_name or node.get_process_id() != req['pid']:
            fail('target_changed')
        seen.add(key)
        state = state_of(node)
        kind = role(node, state)
        if not shown(state) or not enabled(state) or kind == 'Password': fail('unsafe_ancestor')
        if not chain and (not state.contains(S.FOCUSED) or kind != item['type'] or key != item['nativeId']):
            fail('target_changed')
        chain.append((key, node.get_role().value_nick, kind))
        if key == native(win):
            if kind != 'Window' or not state.contains(S.ACTIVE): fail('target_changed')
            break
        node = node.get_parent()
    signature = [req['pid'], req['window'], chain]
    return hashlib.sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()

def focused(win, history=False):
    found = [n for n, _ in walk(win) if n.get_state_set().contains(S.FOCUSED)]
    if len(found) != 1: return None
    item = project(found[0], history)
    # Undo/Redo buttons still use the point hit and toolbar verification.
    if history and item and not item['disabled'] and item['type'] != 'Button':
        item['scopeId'] = history_scope(win, found[0], item)
    return item

def verify_focus(win, focus_id, scope_id=None):
    field = focused(win, scope_id is not None)
    if (not field or field['disabled'] or field['nativeId'] != focus_id
        or field.get('scopeId') != scope_id): fail('target_changed')

def actions(node, kind):
    result = []
    if node.get_action_iface():
        count = node.get_n_actions()
        if count < 0 or count > 16: fail('budget_exhausted')
        for i in range(count):
            name = (node.get_action_name(i) or '').lower()
            if name in ('click','press','activate','invoke'):
                name = {'RadioButton':'select','CheckBox':'toggle'}.get(kind,'invoke')
            result.append(name if name in ('invoke','select','toggle','expand') else 'other')
    if node.get_value_iface(): result.append('range')
    return sorted(result)

def evidence(node, win, palette_parent=False):
    state = state_of(node, palette_parent)
    if (node.app.bus_name != win.app.bus_name or node.get_process_id() != req['pid']
        or not shown(state) or not enabled(state)):
        fail('unsafe_ancestor')
    key = node.get_role().value_nick
    kind = role_type(key, state)
    if kind in ('Password','Dialog') or not node.get_component_iface(): fail('unsafe_ancestor')
    item = dict(box(node), nativeId=native(node), type=kind, role=key, name=node.get_name() or '',
        actions=actions(node, kind), expanded=state.contains(S.EXPANDED),
        expandable=state.contains(S.EXPANDABLE) or state.contains(S.COLLAPSED),
        focusable=state.contains(S.FOCUSABLE), focused=state.contains(S.FOCUSED),
        editable=state.contains(S.EDITABLE), modal=state.contains(S.MODAL))
    item['selectable'] = any(state.contains(s) for s in (
        S.SELECTABLE, S.SELECTED, S.CHECKABLE, S.CHECKED, S.INDETERMINATE, S.PRESSED))
    return item

def document_mount(chain, index, i):
    # Event delegation can give a document's outer group a click action.
    # Require a separate passive workspace underneath it, never the hit itself.
    if i < index + 2 or i + 1 >= len(chain): return False
    inner, wrapper, doc = chain[i-1:i+2]
    if (wrapper['type'] != 'Group' or wrapper['actions'] != ['invoke'] or wrapper['name']
        or wrapper['focusable'] or wrapper['focused'] or inner['type'] != 'Group' or inner['actions']
        or doc['type'] != 'Document' or doc['actions'] or sum(n['type'] == 'Document' for n in chain) != 1):
        return False
    if len({n['nativeId'] for n in chain}) != len(chain) or not encloses(doc, chain[index]): return False
    for node in (inner, wrapper, doc):
        if node['modal'] or node['editable'] or node['expandable'] or node['expanded']: return False
    for node in (inner, wrapper):
        if any(node[k] != doc[k] for k in ('x','y','width','height')): return False
    return True

def palette(win, row, hit, x, y, proof, strip=None):
    ids, colors, picker = set(), set(), None
    bounds = proof[2 if strip else 1]
    for child in children(row, 16):
        item = evidence(child, win)
        key, name = item['nativeId'], item['name']
        if key in ids or not encloses(bounds, item): fail('unsafe_ancestor')
        ids.add(key)
        proof.append(item)
        if strip and key == strip['nativeId']:
            if item != strip: fail('target_changed')
            continue
        if (item['type'] != 'Button' or (strip and re.fullmatch(swatch_pattern, name, re.I))
            or inside(item, x, y) != (key == hit['nativeId'])): fail('unsafe_ancestor')
        if key == hit['nativeId'] and item != hit: fail('target_changed')
        if re.fullmatch(swatch_pattern, name, re.I):
            if item['actions'] != ['invoke'] or item['expandable'] or name.lower() in colors:
                fail('unsafe_ancestor')
            colors.add(name.lower())
        else:
            if (picker or not re.fullmatch(picker_pattern, name, re.I)
                or not item['expandable'] or item['expanded']
                or set(item['actions']) - {'invoke','expand'}): fail('unsafe_ancestor')
            picker = name
    if strip:
        if strip['nativeId'] not in ids or not picker or row.get_child_count() != 2: fail('unsafe_ancestor')
    elif hit['nativeId'] not in ids: fail('unsafe_ancestor')
    return picker

def leaf_at(win, x, y):
    node = win
    for _ in range(64):
        check()
        child = node.get_accessible_at_point(x, y, SCREEN)
        if not child or native(child) == native(node): return node
        if child.app.bus_name != win.app.bus_name: fail('target_changed')
        node = child
    fail('budget_exhausted')

def resolve(win, x, y):
    if not inside(req['window']['bounds'], x, y): fail('target_changed')
    leaf = leaf_at(win, x, y)
    node = leaf
    path, proof = [], []
    while native(node) != native(win):
        if len(path) >= 64: fail('budget_exhausted')
        # An embedded group may carry a modal flag even with its picker
        # closed. Allow at most one group between the swatch and the row.
        candidate = (len(path) in (1, 2) and proof[0]['type'] == 'Button'
            and re.fullmatch(swatch_pattern, proof[0]['name'], re.I))
        item = evidence(node, win, candidate)
        if not inside(item, x, y): fail('target_changed')
        proof.append(item)
        path.append(node)
        node = node.get_parent()
    if not path: fail('ambiguous')
    index = 0
    # A passive text child can be the actual hit inside a button.
    if (len(path) > 1 and proof[0]['type'] == 'Text' and not proof[0]['actions']
        and (proof[1]['type'] not in PASSIVE or proof[1]['type'] == 'Group' or proof[1]['actions'])):
        index = 1
    hit = proof[index]
    ancestors = []
    mounted = False
    strip = None
    for i in range(index + 1, len(path)):
        item = proof[i]
        # A range control can sit directly inside a noninteractive settings
        # row. Keep the row in the hit signature for the post-hover check.
        if item['type'] in ('Row', 'ListItem'):
            if (i != 1 or hit['type'] != 'Slider' or hit['actions'] != ['range'] or not encloses(item, hit)
                or item['actions'] or item['selectable'] or item['focusable'] or item['focused']
                or item['editable'] or item['expandable'] or item['expanded']): fail('unsafe_ancestor')
        elif item['type'] not in PASSIVE or item['role'] in ACTIVE_ROLES: fail('unsafe_ancestor')
        ancestor = dict(type=item['type'], name=item['name'][:120])
        if item['actions']:
            if mounted or not document_mount(proof[:len(path)], index, i): fail('unsafe_ancestor')
            mounted = True
        elif ((i == 1 or (i == 2 and strip)) and item['type'] == 'Group' and not item['name'] and not item['focusable']
            and hit['type'] == 'Button' and re.fullmatch(swatch_pattern, hit['name'], re.I)):
            picker = palette(win, path[i], hit, x, y, proof, strip)
            # A plain nonmodal swatch strip still needs normal toolbar evidence.
            if picker:
                if strip:
                    if path[1].get_child_count() >= 16: fail('budget_exhausted')
                    ancestors.pop()
                ancestor.update(type='InlinePalette', name=picker)
            else: strip = item
        if item['modal'] and ancestor['type'] != 'InlinePalette': fail('unsafe_ancestor')
        ancestors.append(ancestor)
    result = {k: hit[k] for k in ('x','y','width','height','type','nativeId','actions')}
    result.update(name=hit['name'][:120], enabled=True, ancestors=ancestors, modal=False)
    if mounted: result['documentMount'] = True
    if hit['type'] in SURFACES:
        if hit['editable'] or hit['expandable'] or hit['expanded'] or hit['role'] in ACTIVE_ROLES: fail('ambiguous')
        nodes = list(children(path[index], 64))
        kids = [evidence(n, win) for n in nodes]
        proof.extend(kids)
        if index and proof[0] not in kids: fail('target_changed')
        if hit['type'] == 'Image' and not hit['name'] and len(kids) == 1 and kids[0]['type'] == 'Text':
            text = kids[0]
            if (text['actions'] or text['focusable'] or text['editable'] or text['expandable'] or text['expanded']
                or not encloses(hit, text) or nodes[0].get_child_count() != 0
                or not re.fullmatch(canvas_pattern, text['name'], re.I)): fail('ambiguous')
            if hit['actions']:
                if hit['actions'] != ['invoke'] or hit['focusable']: fail('ambiguous')
                if not any(a['type'] == 'Document' for a in ancestors): fail('unsafe_ancestor')
            result.update(type='Canvas', name=text['name'])
        elif hit['actions']: fail('ambiguous')
        elif hit['type'] == 'Group' and any(item['type'] in CHOICES for item in kids):
            choices = [item for item in kids if item['type'] in CHOICES]
            if len(choices) != 1 or any(item['type'] != 'Text' or item['actions'] for item in kids if item not in choices):
                fail('ambiguous')
            choice, name = choices[0], hit['name']
            if (not choice['name'] or len(name) >= 120 or not encloses(hit, choice)
                or not (name == choice['name'] or name.startswith(choice['name'] + ' — '))): fail('ambiguous')
            result.update(type=choice['type'], nativeId=choice['nativeId'], actions=choice['actions'])
        else:
            # A container can own the gap between its controls. Bind their
            # bounds to the hit so a moved or newly overlapping child stops
            # delivery. Never reinterpret an ambiguous choice as a gap.
            if any(k['width'] <= 0 or k['height'] <= 0 or inside(k, x, y) for k in kids): fail('ambiguous')
        if result['type'] not in CHOICES and not hit['actions']:
            if hit['focused'] or hit['focusable']: fail('unsafe_ancestor' if mounted else 'ambiguous')
            if any(n['selectable'] or n['editable'] or n['expandable'] or n['expanded']
                for n in proof[:len(path)]): fail('unsafe_ancestor')
            result['pointOnly'] = True
    if native(leaf_at(win, x, y)) != native(leaf): fail('target_changed')
    signature = [req['pid'], req['window'], native(win), proof, result, x, y]
    result['hitId'] = hashlib.sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()
    check()
    return result
`
