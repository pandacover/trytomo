# A small GI model for the production read-only provider. No X11 or input APIs.
import hashlib, json, re, sys
from itertools import count
from types import SimpleNamespace as Obj

provider, swatch_pattern, picker_pattern = json.load(sys.stdin)
states = 'VISIBLE SHOWING ACTIVE ENABLED SENSITIVE FOCUSABLE FOCUSED MODAL STALE DEFUNCT EXPANDABLE EXPANDED COLLAPSED SELECTABLE SELECTED CHECKABLE CHECKED INDETERMINATE EDITABLE PRESSED'
spi = Obj(StateType=Obj(**{s:s for s in states.split()}), CoordType=Obj(SCREEN=0), Cache=Obj(NONE=0),
          get_desktop=lambda _: desktop, set_timeout=lambda *_: None)
sys.modules['gi'] = Obj(require_version=lambda *_: None)
sys.modules['gi.repository'] = Obj(Atspi=spi)
req = dict(pid=17, ownerPid=11, window=dict(id='0x44', title='Demo', bounds=dict(x=0,y=0,width=500,height=400)))

def check(): pass
def fail(reason): raise ValueError(reason)

exec(provider)

class Node:
    ids = count()
    def __init__(self, parent, kind, name='', x=0, width=500, actions=()):
        self.parent, self.kind, self.name, self.actions = parent, kind, name, actions
        self.app, self.path = Obj(bus_name=':1.2'), '/' + str(next(self.ids))
        self.bounds = Obj(x=x, y=0, width=width, height=400)
        self.states = {S.VISIBLE, S.SHOWING, S.ENABLED, S.SENSITIVE}
        self.children = []
        if parent: parent.children.append(self)

    def get_state_set(self): return Obj(contains=self.states.__contains__)
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, i): return self.children[i]
    def get_role(self): return Obj(value_nick=self.kind)
    def get_name(self): return self.name
    def get_component_iface(self): return self
    def get_extents(self, coord): return self.bounds
    def get_parent(self): return self.parent
    def get_accessible_at_point(self, x, y, coord): return hit if self is win else None
    def get_action_iface(self): return self
    def get_n_actions(self): return len(self.actions)
    def get_action_name(self, i): return self.actions[i]
    def get_value_iface(self): return None
    def get_process_id(self): return 17
    def clear_cache(self): pass

desktop = Node(None, 'desktop')
app = Node(desktop, 'application')
win = Node(app, 'frame', 'Demo')
win.states.add(S.ACTIVE)
doc = Node(win, 'document-web')
bar = Node(doc, 'tool-bar', 'Drawing tools')

def lookup(): return resolve(window_node(), 12, 12)

def refuse(reason, operation=lookup):
    try: operation()
    except ValueError as e: assert str(e) == reason, (e, reason)
    else: raise AssertionError('unexpected hit instead of ' + reason)

# Even a password field without a component interface must mark the form.
# Fail if a projection, filter or traversal attempts to inspect its contents.
class Password(Node):
    def get_component_iface(self): return None
    def private(self): raise AssertionError('read a password field')
    get_name = get_text_iface = get_child_count = private

password = Password(doc, 'password-text')
password.states.add(S.FOCUSED)
marker = dict(nativeId=native(password), type='Password', name='', disabled=True, x=0, y=0, width=0, height=0)
assert tree(win, 20)['elements'][-1] == marker
assert focused(win) == marker
assert focused(win, True) == marker
assert tree(win, 20, 'secret')['elements'] == []
hit = password
refuse('unsafe_ancestor')
doc.children.remove(password)

# The same widget may be reused in a different document, pane or window.
# No draft text is needed to bind or recheck history shortcuts.
pane = Node(doc, 'scroll-pane')
field = Node(pane, 'entry', 'Draft')
field.states.add(S.FOCUSED)
def private(): raise AssertionError('read field text for history')
field.get_text_iface = private
observed = focused(window_node(), True)
assert re.fullmatch('[0-9a-f]{64}', observed['scopeId']) and 'value' not in observed
def verify_history(): verify_focus(window_node(), observed['nativeId'], observed['scopeId'])
verify_history()
for node, attr, value in [
    (field, 'kind', 'canvas'), (field, 'path', '/new'), (pane, 'path', '/new'),
    (doc, 'path', '/new'), (doc, 'kind', 'document-frame'), (win, 'path', '/new'),
    (field, 'parent', doc), (pane, 'parent', field)
]:
    old = getattr(node, attr)
    setattr(node, attr, value)
    refuse('target_changed', verify_history)
    setattr(node, attr, old)
req['window']['id'] = '0x45'
refuse('target_changed', verify_history)
req['window']['id'] = '0x44'
for node in (field, pane, doc, win):
    node.get_process_id = lambda: 99
    refuse('target_changed', verify_history)
    del node.get_process_id
    node.states.remove(S.SENSITIVE)
    refuse('target_changed' if node is field else 'unsafe_ancestor', verify_history)
    node.states.add(S.SENSITIVE)
    node.states.add(S.MODAL)
    refuse('unsafe_ancestor', verify_history)
    node.states.remove(S.MODAL)
Node(app, 'dialog')
refuse('unsafe_ancestor', verify_history)
app.children.pop()
pane.states.add(S.FOCUSED)
refuse('target_changed', verify_history)
field.states.remove(S.FOCUSED)
refuse('target_changed', verify_history)
assert focused(win, True)['type'] == 'Pane'
assert focused(win) is None
doc.children.remove(pane)

# A plain button doesn't have a selection state. Its point check still
# uses the same label and geometry even when read for Ctrl+Z.
button = Node(bar, 'button', 'Undo')
button.states.add(S.FOCUSED)
assert focused(win, True) == focused(win) and 'selected' not in project(button)
button.states.add(S.SELECTABLE)
assert project(button)['selected'] is False
button.states.remove(S.SELECTABLE)
button.states.add(S.SELECTED)
assert project(button)['selected'] is True
bar.children.remove(button)

# Only a direct, range-only slider can use a passive settings row.
for kind, role_name in [('table-row', 'Row'), ('list-item', 'ListItem')]:
    row = Node(doc, kind, 'Transform')
    hit = Node(row, 'slider', 'Zoom', 10, 100)
    hit.get_value_iface = lambda: hit
    slider = lookup()
    assert slider == lookup() and slider['nativeId'] == native(hit) and slider['actions'] == ['range']
    assert slider['ancestors'][0] == dict(type=role_name, name='Transform')
    for node, attr, value in [(row, 'path', '/new'), (row, 'name', 'Crop'), (row.bounds, 'width', 450)]:
        old = getattr(node, attr)
        setattr(node, attr, value)
        assert lookup()['hitId'] != slider['hitId']
        setattr(node, attr, old)
    for state in (S.FOCUSABLE, S.FOCUSED, S.SELECTABLE, S.SELECTED, S.CHECKABLE, S.CHECKED, S.PRESSED,
                  S.INDETERMINATE, S.EDITABLE, S.EXPANDABLE, S.EXPANDED, S.COLLAPSED, S.MODAL):
        row.states.add(state)
        refuse('unsafe_ancestor')
        row.states.remove(state)
    outer = Node(doc, kind)
    wrapper = Node(row, 'panel')
    for node, attr, value in [
        (row, 'actions', ['press']), (row, 'get_value_iface', lambda: row), (row.bounds, 'width', 90),
        (hit, 'actions', ['click']), (hit, 'get_value_iface', lambda: None), (hit, 'kind', 'button'),
        (row, 'parent', outer), (hit, 'parent', wrapper)
    ]:
        old = getattr(node, attr)
        setattr(node, attr, value)
        refuse('unsafe_ancestor')
        setattr(node, attr, old)
    assert lookup() == slider
    doc.children.remove(outer)
    doc.children.remove(row)

# Picker first, one swatch. Supporting evidence must survive the hover.
row = Node(bar, 'grouping')
picker = Node(row, 'button', 'Fill colour', 50, 30, ['click'])
picker.states.add(S.COLLAPSED)
hit = Node(row, 'button', '#a5d8ff', 10, 30, ['click'])
targets = [lookup()]
assert targets[0]['ancestors'][:3] == [
    dict(type='InlinePalette', name='Fill colour'),
    dict(type='ToolBar', name='Drawing tools'), dict(type='Document', name='')]
assert lookup() == targets[0]
for prop, value in [('path', '/replacement'), ('name', 'Stroke')]:
    old = getattr(picker, prop)
    setattr(picker, prop, value)
    assert lookup()['hitId'] != targets[0]['hitId']
    setattr(picker, prop, old)
for node, state, reason in [(picker,S.EXPANDED,'unsafe_ancestor'), (bar,S.MODAL,'unsafe_ancestor'),
                            (hit,S.STALE,'stale_hit'), (hit,S.DEFUNCT,'stale_hit')]:
    node.states.add(state)
    refuse(reason)
    node.states.remove(state)
row.states.add(S.MODAL)
assert lookup()['hitId'] != targets[0]['hitId']
row.kind = 'dialog'
refuse('unsafe_ancestor')
row.kind = 'grouping'
row.children.remove(picker)
refuse('unsafe_ancestor')
row.states.remove(S.MODAL)
assert lookup()['ancestors'][0]['type'] == 'Group'
row.children.insert(0, picker)
picker.states.remove(S.COLLAPSED)
refuse('unsafe_ancestor')
picker.states.add(S.COLLAPSED)
picker.bounds.x = 12
refuse('unsafe_ancestor')
picker.bounds.x = 50
Node(app, 'dialog')
refuse('unsafe_ancestor')
app.children.pop()
Node(row, 'button', 'Submit', 100, 20, ['click'])
refuse('unsafe_ancestor')
row.children.pop()
row.children.remove(hit)
strip = Node(row, 'grouping', '', 10, 40)
strip.children.append(hit)
hit.parent = strip
row.states.add(S.MODAL)
grouped = lookup()
assert grouped['ancestors'] == targets[0]['ancestors']
assert grouped['hitId'] != targets[0]['hitId']
for node, state in [(strip,S.FOCUSABLE), (strip,S.MODAL), (picker,S.EXPANDED)]:
    node.states.add(state)
    refuse('unsafe_ancestor')
    node.states.remove(state)
strip.actions = ['click']
refuse('unsafe_ancestor')
strip.actions = []
strip.path += '-replaced'
assert lookup()['hitId'] != grouped['hitId']
row.children.remove(strip)
refuse('unsafe_ancestor')
hit.path = ''
refuse('missing_identity')
bar.children.clear()

# The point lies outside the actual choice and inside its wider label.
for kind in ['radio-button', 'check-box']:
    hit = Node(bar, 'panel', 'Blade', 10, 60)
    choice = Node(hit, kind, 'Blade', 25, 15, ['click'])
    targets.append(lookup())
    assert targets[-1]['nativeId'] == native(choice) and targets[-1]['width'] == 60
    assert 'pointOnly' not in targets[-1]
    choice.bounds.x += 1
    assert lookup()['hitId'] != targets[-1]['hitId']
    Node(hit, kind, 'Blade', 45, 15, ['click'])
    refuse('ambiguous')

for kind, expected in [('image', 'Image'), ('panel', 'Group'), ('drawing-area', 'Custom'), ('canvas', 'Canvas')]:
    hit = Node(doc, kind)
    surface = lookup()
    assert surface['type'] == expected and surface['name'] == '' and surface['actions'] == []
    assert surface['pointOnly'] is True
    hit.actions = ['click']
    refuse('ambiguous')
    hit.actions = []
    hit.states.add(S.EDITABLE)
    refuse('ambiguous')
    hit.states.remove(S.EDITABLE)
    Node(hit, 'button', 'Submit', actions=['click'])
    refuse('ambiguous')

# An unnamed surface can own the gap between controls. Rechecking after
# hover binds the raw AT-SPI role, window, point, path and nearby controls.
for kind in ['unknown', 'panel', 'scroll-pane', 'tool-bar', 'document-frame', 'label']:
    hit = Node(doc, kind)
    Node(hit, 'button', 'Open', 0, 12, ['click'])
    right = Node(hit, 'button', 'Send', 13, 30, ['press'])
    gap = lookup()
    assert gap == lookup() and gap['pointOnly'] and gap['actions'] == []
    assert gap['enabled'] and not gap['modal'] and gap['nativeId'] == native(hit)
    assert resolve(win, 12, 13)['hitId'] != gap['hitId']
    for node, attr, value in [(right.bounds, 'x', 14), (right, 'path', '/changed'), (right, 'actions', []),
                              (hit, 'kind', 'unfamiliar'), (doc, 'path', '/other'), (win, 'path', '/replacement')]:
        old = getattr(node, attr)
        setattr(node, attr, value)
        assert lookup()['hitId'] != gap['hitId']
        setattr(node, attr, old)
    right.bounds.x = 12
    refuse('ambiguous')
    right.bounds.x = 13
    right.bounds.width = 0
    refuse('ambiguous')
    right.bounds.width = 30
    right.states.add(S.STALE)
    refuse('stale_hit')
    right.states.remove(S.STALE)
    hit.actions = ['press']
    refuse('ambiguous')
    hit.actions = []
    hit.get_value_iface = lambda: hit
    refuse('ambiguous')
    doc.children.remove(hit)

hit = Node(doc, 'unknown')
for state in (S.FOCUSABLE, S.FOCUSED, S.EDITABLE, S.EXPANDED, S.COLLAPSED):
    hit.states.add(state)
    refuse('ambiguous')
    hit.states.remove(state)
for node in (hit, doc):
    for state in (S.MODAL, S.SELECTABLE, S.CHECKABLE, S.PRESSED):
        node.states.add(state)
        refuse('unsafe_ancestor')
        node.states.remove(state)
    node.states.remove(S.SENSITIVE)
    refuse('unsafe_ancestor')
    node.states.add(S.SENSITIVE)
for kind in ['switch', 'check-menu-item', 'title-bar', 'invalid']:
    hit.kind = kind
    refuse('ambiguous')
hit.kind = ''
refuse('provider_failed')
hit.kind = 'unknown'
req['window']['bounds']['width'] = 12
refuse('target_changed')
req['window']['bounds']['width'] = 500
win.get_accessible_at_point = lambda *_: None
refuse('ambiguous')
changed = iter([hit, Node(doc, 'button', 'Submit', actions=['click'])])
win.get_accessible_at_point = lambda *_: next(changed)
refuse('target_changed')
del win.get_accessible_at_point

for parent in [Node(doc, 'link'), Node(doc, 'panel', actions=['press']), Node(doc, 'dialog')]:
    hit = Node(parent, 'image')
    refuse('unsafe_ancestor')

hit = Node(doc, 'image')
text = Node(hit, 'label', 'Drawing canvas')
targets.append(lookup())
hit.actions = ['click']
canvas = lookup()
assert canvas['type'] == 'Canvas' and canvas['actions'] == ['invoke']
assert 'pointOnly' not in canvas
assert canvas['hitId'] != targets[-1]['hitId']
for actions_seen in [['click', 'press'], ['click', 'toggle'], ['expand']]:
    hit.actions = actions_seen
    refuse('ambiguous')
hit.actions = ['click']
for node, state in [(hit, S.FOCUSABLE), (text, S.FOCUSABLE), (text, S.EDITABLE), (text, S.EXPANDABLE)]:
    node.states.add(state)
    refuse('ambiguous')
    node.states.remove(state)
doc.kind = 'panel'
refuse('unsafe_ancestor')
doc.kind = 'document-web'
text.name = 'Submit'
refuse('ambiguous')
text.name = 'Whiteboard'
assert lookup()['hitId'] != canvas['hitId']
Node(text, 'link', 'Open', actions=['click'])
refuse('ambiguous')
text.children.clear()
text.bounds.x = 1
refuse('ambiguous')
text.bounds.x = 0
text.bounds.width = 0
refuse('ambiguous')
text.bounds.width = 500
text.actions = ['click']
refuse('ambiguous')

# A single root group can receive delegated events for a whole document.
# Check the same path with and without palette evidence.
doc.children.clear()
mount = Node(doc, 'grouping', actions=['click'])
workspace = Node(mount, 'panel', 'Workspace')
workspace.states.add(S.FOCUSABLE)
bar = Node(workspace, 'tool-bar', 'Drawing tools')
row = Node(bar, 'grouping')
row.states.add(S.MODAL)
picker = Node(row, 'button', 'Stroke', 50, 30, ['click'])
picker.states.add(S.COLLAPSED)
swatch = Node(row, 'button', '#a5d8ff', 10, 30, ['click'])
image = Node(workspace, 'image', actions=['click'])
Node(image, 'label', 'Drawing canvas')
label = Node(bar, 'panel', 'Blade', 10, 60)
radio = Node(label, 'radio-button', 'Blade', 25, 15, ['click'])
undo = Node(bar, 'button', 'Undo', 10, 60, ['click'])
hit = Node(workspace, 'panel', 'Timeline')
assert lookup()['documentMount'] is True
hit.states.add(S.FOCUSABLE)
refuse('unsafe_ancestor')
for hit, expected, kind in [(swatch, swatch, 'Button'), (image, image, 'Canvas'),
                            (label, radio, 'RadioButton'), (undo, undo, 'Button')]:
    target = lookup()
    assert target == lookup() and target['nativeId'] == native(expected) and target['type'] == kind
    assert target['ancestors'][-3:] == [dict(type='Group', name='Workspace'),
        dict(type='Group', name=''), dict(type='Document', name='')]
    assert (target['ancestors'][0]['type'] == 'InlinePalette') == (hit is swatch)
    for part in (mount, workspace, doc):
        original = part.path
        part.path += '-replaced'
        assert lookup()['hitId'] != target['hitId']
        part.path = original
    mount.actions = []
    assert lookup()['hitId'] != target['hitId']
    mount.actions = ['click']
    mount.states.add(S.FOCUSABLE)
    refuse('unsafe_ancestor')
    mount.states.remove(S.FOCUSABLE)

assert target['name'] == 'Undo' and target['ancestors'][0]['type'] == 'ToolBar'
for node in (mount, workspace, doc): node.bounds.width -= 1
assert lookup()['hitId'] != target['hitId']
for node in (mount, workspace, doc): node.bounds.width += 1
win.get_process_id = lambda: 99
refuse('target_changed')
del win.get_process_id
hit = Node(undo, 'label', 'Undo', 10, 60)
assert lookup()['nativeId'] == native(undo)
for node, attr, value in [
    (mount, 'name', 'Apply'), (mount, 'kind', 'link'), (mount, 'actions', ['toggle']),
    (mount, 'actions', ['click','press']), (mount, 'actions', ['click','expand']),
    (workspace, 'actions', ['click']), (workspace, 'kind', 'scroll-pane'),
    (bar, 'actions', ['click']), (doc, 'actions', ['click']), (doc, 'kind', 'panel'),
    (mount, 'parent', win), (bar, 'parent', mount), (workspace, 'path', mount.path),
    (mount.app, 'bus_name', ':1.3'), (undo.bounds, 'width', 510)
]:
    old = getattr(node, attr)
    setattr(node, attr, value)
    refuse('unsafe_ancestor')
    setattr(node, attr, old)
for node in (mount, workspace, doc):
    node.bounds.width -= 1
    refuse('unsafe_ancestor')
    node.bounds.width += 1
    node.get_process_id = lambda: 99
    refuse('unsafe_ancestor')
    del node.get_process_id
    for state in (S.EDITABLE, S.EXPANDABLE, S.EXPANDED, S.MODAL):
        node.states.add(state)
        refuse('unsafe_ancestor')
        node.states.remove(state)
mount.parent = Node(doc, 'panel')
refuse('unsafe_ancestor')
mount.parent = Node(doc, 'document-web')
refuse('unsafe_ancestor')
# Exercise native scoping after a complete window scan, independently of
# the point lookup. A timecode in the inspector must not enter the proof.
player = Node(None, 'frame')
controls = Node(player, 'tool-bar', 'Playback')
play = Node(controls, 'push-button', 'Play')
inspector = Node(player, 'panel', 'Inspector')
timecode = Node(inspector, 'label', '00:01')
Node(inspector, 'push-button', 'Share')
def playback(): return tree(player, 400, panel_for=native(play))['elements']
proof = playback()
assert len(proof) == 1 and proof[0]['panelId'] == native(controls)
timecode.name = '00:02'
assert playback() == proof
assert tree(player, 2, panel_for=native(play))['truncated']
sheet = Node(inspector, 'dialog')
refuse('unsafe_ancestor', playback)
inspector.children.remove(sheet)
play.path += '/new'
assert playback() != proof
form = Node(player, 'form')
recipient = Node(form, 'label', 'Email address')
submit = Node(Node(form, 'tool-bar'), 'push-button', 'Go')
fields = tree(player, 400, panel_for=native(submit))['elements']
assert fields[-1]['panelId'] == native(form)
assert native(recipient) in [e['nativeId'] for e in fields]
assert native(timecode) not in [e['nativeId'] for e in fields]

print(json.dumps(targets))
