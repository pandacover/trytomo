// Stand-ins for Windows UIA, window and input APIs. The injected C# resolves
// targets, builds identities and decides whether to send the simulated press.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using Data = System.Collections.Generic.Dictionary<string, object>;

public static class ClickFixture
{
    // HOST_METHODS

    const string Private = "private fixture label";
    static AutomationElement root, hit, radio, coldHit;
    static string fault;
    static int nextId, downs, ups, scans;
    static Action hover, afterPair, onShift;
    static bool shift;
    static Data selected;
    static AutomationElement area, brush;
    static AutomationElement Element(int id, bool acting) { return id == 1 ? area : brush; }
    static IntPtr GetForegroundWindow() { return inputWindow; }
    static object ElementState(int id) { return selected; }
    static void FailAt(string stage)
    {
        if (fault == stage) throw new InvalidOperationException(Private);
    }

    class AutomationElement
    {
        public int id = ++nextId;
        public int ProcessId = 42, NativeWindowHandle = 0;
        public bool IsEnabled = true, IsOffscreen = false;
        public Rect BoundingRectangle;
        public ControlType ControlType;
        public string Name, AutomationId = "";
        public bool IsKeyboardFocusable, invoke, modal, picker, expanded, toggle, missingId;
        public AutomationElement parent;
        public List<AutomationElement> children = new List<AutomationElement>();
        public AutomationElement Current { get { FailAt("property"); return this; } }
        public AutomationElement Cached { get { return this; } }
        public AutomationElement(ControlType role, string label, Rect rect, AutomationElement container = null)
        {
            ControlType = role; Name = label; BoundingRectangle = rect;
            parent = container;
            if (parent != null) parent.children.Add(this);
        }
        public int[] GetRuntimeId()
        {
            FailAt("id");
            return missingId || fault == "missing" ? null : new[] { id };
        }
        public static AutomationElement FromPoint(Point point)
        {
            FailAt("point");
            if (fault == "stale") throw new ElementNotAvailableException(Private);
            if (coldHit != null) { var first = coldHit; coldHit = null; return first; }
            return hit;
        }
        public AutomationElement FindFirst(TreeScope scope, Condition cond)
        {
            Require(scope == TreeScope.Children && this == root, "unexpected subtree search");
            return fault == "sheet" ? root : null;
        }
        public List<AutomationElement> FindAll(TreeScope scope, Condition cond)
        {
            FailAt("children");
            return children;
        }
        public static readonly object IsInvokePatternAvailableProperty = new object(),
            IsSelectionItemPatternAvailableProperty = new object(), IsTogglePatternAvailableProperty = new object(),
            IsExpandCollapsePatternAvailableProperty = new object(), IsRangeValuePatternAvailableProperty = new object(),
            IsValuePatternAvailableProperty = new object();
        public object GetCurrentPropertyValue(object property, bool ignoreDefault = false)
        {
            if (((this == hit && fault == "missing-action") || (ControlType == ControlType.Text && fault == "unsupported-text")) &&
                property == IsValuePatternAvailableProperty)
                return ignoreDefault ? null : (object)false;
            if (this != hit && ControlType == ControlType.Document && (fault == "readonly-doc" || fault == "editable-doc"))
            {
                if (property == IsValuePatternAvailableProperty) return true;
                if (property == ValuePattern.IsReadOnlyProperty) return fault == "readonly-doc";
            }
            if (property == WindowPattern.IsModalProperty) return modal;
            if (property == IsExpandCollapsePatternAvailableProperty) return picker;
            if (property == IsTogglePatternAvailableProperty) return toggle;
            if (property == ExpandCollapsePattern.ExpandCollapseStateProperty && picker)
                return expanded ? ExpandCollapseState.Expanded : ExpandCollapseState.Collapsed;
            if (property == IsRangeValuePatternAvailableProperty) return ControlType == ControlType.Slider;
            if (ControlType == ControlType.ListItem || ControlType == ControlType.DataItem)
            {
                if (property == IsInvokePatternAvailableProperty && fault == "unknown") return null;
                if (property == IsSelectionItemPatternAvailableProperty && fault == "selectable") return true;
                if (property == IsInvokePatternAvailableProperty && fault == "actionable") return true;
            }
            if (property == IsInvokePatternAvailableProperty) return invoke || (ControlType == ControlType.Button && !toggle && !picker);
            return property == IsSelectionItemPatternAvailableProperty && ControlType == ControlType.RadioButton;
        }
    }

    class TreeWalker
    {
        public static TreeWalker RawViewWalker = new TreeWalker(), ControlViewWalker = new TreeWalker();
        public AutomationElement GetFirstChild(AutomationElement el)
        {
            return el.children.Count == 0 ? null : el.children[0];
        }
        public AutomationElement GetNextSibling(AutomationElement el)
        {
            var siblings = el.parent.children;
            int i = siblings.IndexOf(el) + 1;
            return i == siblings.Count ? null : siblings[i];
        }
        public AutomationElement GetParent(AutomationElement el)
        {
            FailAt("parent");
            if (fault == "overlay" && el == hit)
                hit = new AutomationElement(ControlType.Button, "overlay", hit.BoundingRectangle, root);
            if (fault == "reparent" && el == hit)
                hit = new AutomationElement(el.ControlType, el.Name, el.BoundingRectangle, root) { missingId = true };
            return el.parent;
        }
    }

    static JavaScriptSerializer NewJson() { return new JavaScriptSerializer(); }
    static IntPtr inputWindow = new IntPtr(1);
    struct POINT { public int X, Y; }
    struct RECT { public int Left, Top, Right, Bottom; }
    static POINT cursor;
    static void CheckTarget(bool pointer) { CheckCancel(); FailAt("foreground"); }
    static void CheckCancel() { if (fault == "cancel") throw new OperationCanceledException(); }
    static bool GetCursorPos(out POINT p) { p = cursor; return true; }
    static bool SetCursorPos(int x, int y)
    {
        cursor = new POINT { X = x, Y = y };
        if (hover != null) hover();
        return true;
    }
    static void RefuseOwnAt(int x, int y, POINT from) {}
    static readonly Dictionary<string, ushort> Vk = new Dictionary<string, ushort> { {"shift", 0x10} };
    const uint KEYEVENTF_KEYUP = 2, KEYEVENTF_EXTENDEDKEY = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 2, MOUSEEVENTF_LEFTUP = 4, MOUSEEVENTF_RIGHTDOWN = 8,
        MOUSEEVENTF_RIGHTUP = 16, MOUSEEVENTF_MIDDLEDOWN = 32, MOUSEEVENTF_MIDDLEUP = 64;
    const int UiTreeBudgetMs = 2500;
    // Legacy UIA clients cannot identify an enclosing form by its ARIA role.
    static class AutomationProperty
    {
        public static object LookupById(int id) { return null; }
    }
    static AutomationElement[] panelControls;
    static Data UiTree(int max, int first, string title, string query, bool retain, bool editor, string panelFor)
    {
        var items = new List<object>();
        foreach (var el in panelControls)
        {
            var r = el.BoundingRectangle;
            var item = Rect((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height);
            item["id"] = el.id;
            item["type"] = el.ControlType.ProgrammaticName.Replace("ControlType.", "");
            item["nativeId"] = RuntimeIdentity(el);
            item["name"] = el.Name;
            if (el.picker) item["expanded"] = el.expanded;
            items.Add(item);
        }
        if (panelFor == RuntimeIdentity(hit))
            ScopePanel(root, hit, panelFor, Condition.TrueCondition, items, Stopwatch.StartNew());
        var window = new Data();
        if (fault == "sheet") window["modal"] = true;
        return new Data { {"window", window}, {"elements", items} };
    }

    static void ComposeSplitButton()
    {
        var doc = ResetDocument();
        var compose = new AutomationElement(ControlType.Group, "Compose", doc.BoundingRectangle, doc);
        var recipient = new AutomationElement(ControlType.Edit, "Recipient", new Rect(10, 10, 300, 24), compose);
        var message = new AutomationElement(ControlType.Edit, "Message text", new Rect(10, 40, 300, 40), compose);
        var bar = new AutomationElement(ControlType.ToolBar, "Actions", new Rect(10, 90, 300, 40), compose);
        hit = new AutomationElement(ControlType.SplitButton, "Go", new Rect(95, 95, 70, 30), bar)
            { invoke = true, picker = true };
        panelControls = new[] { hit, recipient, message };
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var items = (List<object>)UiTree(400, 1, "", "", true, false, RuntimeIdentity(hit))["elements"];
        Require(items.Count == 1 && Str((Data)items[0], "panelId") == RuntimeIdentity(bar), "nested toolbar");
        Require(MatchesForm(items.ToArray()), "stable toolbar without form metadata");
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", "compose-split"}, {"hit", lookup}, {"elements", items} }));
    }

    static void Playback()
    {
        Reset();
        var bar = new AutomationElement(ControlType.ToolBar, "Playback", new Rect(10, 90, 300, 40), root);
        hit = new AutomationElement(ControlType.Button, "Play", new Rect(95, 95, 70, 30), bar);
        var inspector = new AutomationElement(ControlType.Edit, "Zoom", new Rect(400, 100, 100, 30), root);
        var timecode = new AutomationElement(ControlType.Text, "00:01", new Rect(400, 160, 100, 30), root);
        panelControls = new[] { hit, timecode, inspector };
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var expected = ((List<object>)UiTree(400, 1, "", "", true, false, RuntimeIdentity(hit))["elements"]).ToArray();
        Require(expected.Length == 1 && Str((Data)expected[0], "panelId") == RuntimeIdentity(bar), "playback scope");
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", "play"}, {"hit", lookup}, {"elements", expected} }));
        timecode.Name = "00:02";
        Require(MatchesForm(expected), "unrelated timecode");
        fault = "sheet";
        Require(!MatchesForm(expected), "sheet over player");
        fault = "";
        bar.children.Add(inspector);
        Require(!MatchesForm(expected), "new local field");
        bar.children.Remove(inspector);
        bar.id++;
        Require(!MatchesForm(expected), "replaced panel");
    }
    static short GetAsyncKeyState(int key) { return fault == "physical" || (key == 0x10 && shift) ? (short)-1 : (short)0; }
    struct INPUT { public uint flags; public ushort key; }
    static INPUT Key(ushort vk, ushort scan, uint flags) { return new INPUT { key = vk, flags = flags }; }
    static INPUT Mouse(uint flags, uint data) { return new INPUT { flags = flags }; }
    static void Send(params INPUT[] events)
    {
        foreach (var e in events)
        {
            if (e.key == 0x10)
            {
                shift = (e.flags & KEYEVENTF_KEYUP) == 0;
                if (shift && onShift != null) onShift();
                continue;
            }
            if ((e.flags & (2 | 8 | 32)) != 0) downs++;
            if ((e.flags & (4 | 16 | 64)) != 0) ups++;
        }
    }
    static uint SendInput(uint n, INPUT[] events, int size)
    {
        if (fault == "partial") { Send(events[0]); return 1; }
        Send(events);
        if (afterPair != null) afterPair();
        return n;
    }

    static IntPtr WindowFromPoint(POINT p) { return fault == "raw-covered" ? new IntPtr(2) : inputWindow; }
    static IntPtr GetAncestor(IntPtr h, int flags) { return h; }
    static uint GetWindowThreadProcessId(IntPtr h, out uint pid) { pid = 42; return 1; }
    static bool IsWindowVisible(IntPtr h) { return true; }
    static bool IsIconic(IntPtr h) { return false; }
    static bool IsOwn(IntPtr h) { return false; }
    static int GetWindowLong(IntPtr h, int index) { return 0; }
    static int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n) { v = 0; return 0; }
    static int DwmGetWindowRect(IntPtr h, int a, out RECT r, int n) { GetWindowRect(h, out r); return 0; }
    static bool GetWindowRect(IntPtr h, out RECT r) { r = new RECT { Left=0, Top=0, Right=900, Bottom=600 }; return true; }
    static void EnumWindows(Func<IntPtr, IntPtr, bool> visit, IntPtr arg) { visit(inputWindow, arg); }
    static Data Describe(IntPtr h) { return new Data { { "id", "1" } }; }

    // The highlight search could return a smaller, unrelated button below the
    // visible label or exhaust its budget. A direct click must never need it.
    static bool SnapIn(IntPtr h, int x, int y, int ms, out AutomationElement el, out Rect r, bool click = false)
    {
        scans++;
        if (fault == "slow") System.Threading.Thread.Sleep(ms + 10);
        r = new Rect(100, 100, 8, 8);
        el = new AutomationElement(ControlType.Button, "behind", r, root);
        return true;
    }

    static AutomationElement ResetDocument()
    {
        downs = ups = scans = 0; coldHit = null; fault = null; hover = afterPair = onShift = null;
        var bounds = new Rect(0, 0, 900, 600);
        root = new AutomationElement(ControlType.Window, "", bounds) { NativeWindowHandle = 1 };
        return new AutomationElement(ControlType.Document, "", bounds, root);
    }

    static void Reset(bool canvas = false, int depth = 0, ControlType wrapper = null)
    {
        var parent = ResetDocument();
        var bounds = parent.BoundingRectangle;
        for (int i = 0; i < depth; ++i) parent = new AutomationElement(ControlType.Pane, "", bounds, parent);
        if (wrapper != null) parent = new AutomationElement(wrapper, "wrapper", bounds, parent);
        if (canvas)
        {
            hit = new AutomationElement(ControlType.Image, "", new Rect(80, 80, 600, 400), parent);
            new AutomationElement(ControlType.Text, "Drawing canvas", hit.BoundingRectangle, hit);
        }
        else
        {
            hit = new AutomationElement(ControlType.Group, Private, new Rect(100, 100, 36, 36), parent);
            radio = new AutomationElement(ControlType.RadioButton, Private, new Rect(112, 112, 13, 13), hit);
        }
    }

    static void Require(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    // (102,102) lies outside the 13px radio but inside its 36px label.
    static void Exercise(string scenario, bool allow, Action onHover = null, string expected = null)
    {
        var result = (Data)PointAt(102, 102, 1500, true);
        var control = result.ContainsKey("control") ? result["control"] as Data : null;
        if (allow || onHover != null)
        {
            Require(control != null && Str(control, "hitId") != "", scenario + " missing native identity: " + Str(result, "reason"));
            Require(Str(control, "type") == (hit.ControlType == ControlType.Image ? "Canvas" : "RadioButton"), scenario + " wrong target");
            hover = onHover;
            result = (Data)Click(102, 102, "left", 1, "", Str(control, "hitId"));
            if (!allow)
            {
                Require(downs == 0, scenario + " unexpected press count " + downs);
                Require(result.ContainsKey("moved") == (cursor.X == 102 && cursor.Y == 102), scenario + " misreported cursor");
                if (result.ContainsKey("moved"))
                {
                    var pos = (Data)result["moved"];
                    Require(Int(pos, "x") == 102 && Int(pos, "y") == 102, scenario + " wrong coordinates");
                }
            }
        }
        else Require(control == null, scenario + " was resolved");
        Require(downs == (allow ? 1 : 0) && ups == downs, scenario + " unexpected press count " + downs);
        Require(scans == 0, scenario + " used highlight search");
        if (expected != null)
        {
            Require(Str(result, "reason") == expected, scenario + " expected " + expected + ", got " + Str(result, "reason"));
            Require(!NewJson().Serialize(result).Contains(Private), scenario + " leaked a label or provider error");
        }
    }

    static void EditorTarget(ControlType type, bool text = false)
    {
        Reset();
        bool button = type == ControlType.Button;
        var panel = new AutomationElement(button ? ControlType.ToolBar : ControlType.Pane, "Timeline tools", root.BoundingRectangle, root);
        var target = new AutomationElement(type, button ? "Inspector" : "Timeline", hit.BoundingRectangle, panel);
        hit = text ? new AutomationElement(ControlType.Text, target.Name, target.BoundingRectangle, target) : target;
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        Require(control != null && Str(control, "name") == target.Name && Str(control, "panel") == panel.Name, "lost editor context");
        Require(Str(control, "type") == type.ProgrammaticName.Replace("ControlType.", ""), "wrong editor role");
        Require(((List<string>)control["actions"]).Contains("invoke") == button, "wrong editor action");
        var id = Str(control, "hitId");
        Require(id.Length > 0, "missing editor identity");
        Click(102, 102, "left", 1, "", id);
        Require(downs == 1 && ups == 1, "missed verified editor control");
        hover = () => panel.id++;
        var changed = (Data)Click(102, 102, "left", 1, "", id);
        Require(downs == 1 && Str(changed, "reason") == "target_changed", "pressed after editor panel changed");
    }

    // Export the actual resolver evidence for replay through the TypeScript
    // dispatcher. The tree contains only the controls exposed by UiTree.
    static void Replay(string scenario, ControlType rowType = null, string mode = null)
    {
        Reset();
        var panel = new AutomationElement(ControlType.Pane, "Timeline", root.BoundingRectangle, root);
        var bar = new AutomationElement(ControlType.ToolBar, "Timeline tools", root.BoundingRectangle, panel);
        var tree = new List<object>();
        fault = mode;
        if (rowType != null)
        {
            var row = new AutomationElement(rowType, "Transform", root.BoundingRectangle, panel);
            hit = new AutomationElement(ControlType.Slider, "Zoom", hit.BoundingRectangle, row);
        }
        else if (scenario == "blade")
        {
            hit = new AutomationElement(ControlType.Group, "Blade", hit.BoundingRectangle, bar);
            radio = new AutomationElement(ControlType.RadioButton, "Blade", radio.BoundingRectangle, hit);
        }
        else
        {
            hit = new AutomationElement(ControlType.Custom, "Timeline", hit.BoundingRectangle, panel);
            if (scenario == "selected")
            {
                selected = new Data { {"id", 7}, {"nativeId", "7"}, {"name", "Selection"}, {"type", "RadioButton"},
                    {"x", 8}, {"y", 20}, {"width", 16}, {"height", 16}, {"selected", true}, {"disabled", false} };
                tree.Add(selected);
            }
        }
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        bool safe = mode == null;
        if (safe)
        {
            Require(control != null && !control.ContainsKey("selectedTool"), "unexpected " + scenario + " evidence");
            if (scenario == "selected")
            {
                var proof = new object[] { new Data(selected) };
                Click(102, 102, "left", 1, "", Str(control,"hitId"), null, proof);
                hover = () => selected["selected"] = false;
                var changed = (Data)Click(102, 102, "left", 1, "", Str(control,"hitId"), null, proof);
                Require(downs == 1 && Str(changed,"reason") == "target_changed", "lost selected tool after hover");
                selected["selected"] = true;
            }
        }
        else Require(control == null && Str(lookup,"reason") == "unsafe_ancestor", scenario + " unsafe row");
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", scenario}, {"hit", lookup}, {"elements", tree} }));
    }

    static void PassiveTarget(ControlType type, string change)
    {
        Reset();
        var owner = new AutomationElement(ControlType.Pane, "Viewer", root.BoundingRectangle, root);
        hit = new AutomationElement(type, type == ControlType.Text ? "Caption" : "", hit.BoundingRectangle, owner);
        switch (change)
        {
            case "nested": new AutomationElement(ControlType.Button, "Send", hit.BoundingRectangle, hit); break;
            case "disabled": hit.IsEnabled = false; break;
            case "hidden": hit.IsOffscreen = true; break;
            case "focusable": hit.IsKeyboardFocusable = true; break;
            case "toggle": hit.toggle = true; break;
            case "invoke": hit.invoke = true; break;
            case "missing-action": fault = change; break;
            case "foreign": owner.ProcessId++; break;
            case "parent-action": owner.picker = true; break;
            case "window-action": root.invoke = true; break;
            case "readonly-doc":
            case "editable-doc": owner.ControlType = ControlType.Document; fault = change; break;
            case "document-action": owner.ControlType = ControlType.Document; owner.invoke = true; break;
            case "modal": owner.modal = true; break;
            case "sheet": fault = change; break;
        }
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        var role = type.ProgrammaticName.Replace("ControlType.", "");
        if (change == "readonly-doc")
        {
            Require(control != null, "lost passive " + role + " in a read-only document");
            hover = () => fault = "editable-doc";
            Click(102, 102, "left", 1, "", Str(control, "hitId"));
            Require(downs == 0, "pressed through an editable document on hover");
            return;
        }
        if (change != "")
        {
            Require(control == null, "unsafe " + role + " " + change);
            return;
        }
        Require(control != null && Str(control, "type") == role && Str(control, "panel") == owner.Name &&
            Str(control, "nativeId") == RuntimeIdentity(hit) && Str(control, "hitId").Length > 0 &&
            ((List<string>)control["actions"]).Count == 0, "lost passive " + role);
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", role}, {"hit", lookup}, {"elements", new object[0]} }));
        Click(102, 102, "left", 1, "", Str(control, "hitId"));
        Require(downs == 1 && ups == 1 && scans == 0, "missed " + role);
        hover = () => new AutomationElement(ControlType.Button, "Send", hit.BoundingRectangle, hit);
        Click(102, 102, "left", 1, "", Str(control, "hitId"));
        Require(downs == 1 && ups == 1, "pressed newly nested control in " + role);
    }

    static void RepeatClick(string change)
    {
        Reset();
        hit = new AutomationElement(ControlType.ListItem, "Item", hit.BoundingRectangle, root);
        var control = (Data)((Data)PointAt(102, 102, 1500, true))["control"];
        afterPair = () => {
            if (change == "replacement") hit = new AutomationElement(ControlType.Button, "Other", hit.BoundingRectangle, root);
            if (change == "pointer") cursor.X++;
            fault = change;
        };
        bool uncertain = false;
        try { Click(102, 102, "left", 2, "", Str(control, "hitId")); }
        catch (Exception e) { uncertain = e.Message.Contains("Uncertain"); }
        Require(downs == (change == "stable" ? 2 : 1) && ups == downs, "double-click " + change + " sent " + downs + " presses");
        Require(uncertain == (change != "stable"), "wrong partial delivery outcome");
    }

    static void RoutinePoint(ControlType type, string scenario)
    {
        var parent = ResetDocument();
        hit = new AutomationElement(type, "", parent.BoundingRectangle, parent) { missingId = scenario == "anonymous" };
        var child = new AutomationElement(ControlType.Button, "Send", new Rect(200, 100, 20, 20), hit);
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        Require(control != null && true.Equals(control["pointOnly"]) && !control.ContainsKey("labelled") &&
            control.ContainsKey("nativeId") != hit.missingId && ((List<string>)control["actions"]).Count == 0,
            "missed " + scenario + " gap " + Str(lookup, "reason"));
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", scenario}, {"hit", lookup}, {"elements", new object[0]} }));
        var id = Str(control, "hitId");
        Require(id.Length > 0, "unverified point");
        Click(103, 102, "left", 1, "", id);
        Click(102, 103, "left", 1, "", id);
        Require(downs == 0, "hit token was reused at another pixel");
        Click(102, 102, "right", 2, "shift", id);
        Require(downs == 2 && ups == 2 && !shift && scans == 0, "missed modified double click " + scenario);
        hover = () => parent.id++;
        Click(102, 102, "left", 1, "", id);
        parent.id--;
        hover = () => parent.BoundingRectangle = new Rect(0, 0, 899, 600);
        Click(102, 102, "left", 1, "", id);
        parent.BoundingRectangle = hit.BoundingRectangle;
        hover = () => child.BoundingRectangle = hit.BoundingRectangle;
        Click(102, 102, "left", 1, "", id);
        Require(downs == 2 && ups == 2, "pressed stale gap " + scenario);
        hover = null;
        child.BoundingRectangle = new Rect(200, 100, 20, 20);
        if (scenario == "anonymous")
        {
            var original = hit;
            fault = "reparent";
            var moved = (Data)PointAt(102, 102, 1500, true);
            Require(moved["control"] == null && Str(moved, "reason") == "target_changed", "lost anonymous point owner");
            fault = null;
            hit = original;
            onShift = () => hit.invoke = true;
        }
        else afterPair = () => child.BoundingRectangle = hit.BoundingRectangle;
        bool uncertain = false;
        try { Click(102, 102, "left", 2, "shift", id); }
        catch (Exception e) { uncertain = e.Message.Contains("Uncertain"); }
        Require(uncertain && downs == (scenario == "anonymous" ? 2 : 3) && ups == downs && !shift,
            "missed change after modifier or press " + scenario);
    }

    static void Palette(string change)
    {
        Reset();
        var bounds = root.BoundingRectangle;
        var document = new AutomationElement(ControlType.Document, "", bounds, root);
        var mount = new AutomationElement(ControlType.Group, "", bounds, document) { invoke = true, AutomationId = "root" };
        var editor = new AutomationElement(ControlType.Group, "", bounds, mount);
        var panel = new AutomationElement(ControlType.Group, "Selected shape actions", bounds, editor);
        var island = new AutomationElement(ControlType.Group, "", bounds, panel);
        var row = new AutomationElement(ControlType.Window, "", new Rect(80, 96, 176, 34), island) { modal = true };
        hit = new AutomationElement(ControlType.Button, "#a5d8ff", new Rect(100, 100, 22, 22), row);
        var other = new AutomationElement(ControlType.Button, "#ffffff", new Rect(130, 100, 22, 22), row);
        var picker = new AutomationElement(ControlType.Button, "Background", new Rect(230, 98, 26, 26), row) { picker = true };
        if (change.StartsWith("strip"))
        {
            editor.IsKeyboardFocusable = true;
            var strip = new AutomationElement(ControlType.Group, "", new Rect(100, 100, 130, 22), row);
            row.children.Remove(hit);
            row.children.Remove(other);
            strip.children.Add(hit);
            strip.children.Add(other);
            hit.parent = other.parent = strip;
            if (change == "strip-action") strip.invoke = true;
            if (change == "strip-focus") strip.IsKeyboardFocusable = true;
            if (change == "strip-modal") strip.modal = true;
            if (change == "strip-label") strip.Name = "Save";
            if (change == "strip-foreign") strip.ProcessId++;
            if (change == "strip-outside") strip.BoundingRectangle = hit.BoundingRectangle;
            if (change == "strip-absent") row.children.Remove(strip);
            if (change == "strip-extra") new AutomationElement(ControlType.Button, "Send", bounds, row);
            if (change == "strip-expanded") picker.expanded = true;
            if (change == "strip-other") other.Name = "Send";
        }
        switch (change)
        {
            case "cold":
                row.children.Remove(other); // Original one-swatch provider snapshot.
                coldHit = new AutomationElement(ControlType.Image, "", bounds, editor);
                break;
            case "stroke": picker.Name = "Stroke"; hit.Name = "#1971c2"; break;
            case "fill":
                panel.ControlType = ControlType.ToolBar;
                panel.Name = "Object properties";
                mount.AutomationId = "app-container";
                picker.Name = "Fill color";
                row.children.Reverse();
                hit.Name = "transparent";
                break;
            case "plain":
                mount.invoke = false;
                mount.AutomationId = "";
                panel.Name = "Drawing tools";
                picker.Name = "Foreground";
                break;
            case "account": panel.Name = "Account"; root.Name = "Editor"; break;
            case "missing-picker": row.children.Remove(picker); break;
            case "oversize":
                for (int i = 0; i < 14; i++)
                    new AutomationElement(ControlType.Button, "#" + i.ToString("x6"), new Rect(156 + 5 * i, 100, 4, 4), row);
                break;
            case "expanded": picker.expanded = true; break;
            case "unsupported": picker.picker = false; break;
            case "unrelated": picker.Name = "Payment"; break;
            case "extra": other.Name = "Submit"; break;
            case "duplicate": other.Name = hit.Name; break;
            case "overlap": other.BoundingRectangle = hit.BoundingRectangle; break;
            case "disabled": other.IsEnabled = false; break;
            case "foreign": picker.ProcessId++; break;
            case "outside": picker.BoundingRectangle = bounds; break;
            case "hidden": picker.IsOffscreen = true; break;
            case "absent": row.children.Remove(hit); break;
            case "second-picker": other.Name = "Stroke"; other.picker = true; break;
            case "toggle": hit.toggle = true; break;
            case "native": row.NativeWindowHandle = 2; break;
            case "dialog": row.Name = "Preferences"; break;
            case "modal": island.modal = true; break;
            case "wrapper": island.invoke = true; break;
            case "toggle-wrapper": island.toggle = true; break;
            case "focusable": mount.IsKeyboardFocusable = true; break;
            case "named": mount.Name = "Apply"; break;
            case "small": mount.BoundingRectangle = editor.BoundingRectangle = new Rect(80, 96, 200, 100); break;
            case "nested": mount.parent = new AutomationElement(ControlType.Group, "", bounds, document); break;
            case "link": mount.ControlType = ControlType.Hyperlink; break;
            case "button": island.ControlType = ControlType.Button; break;
            case "action": hit.Name = "Submit"; break;
            case "panel": panel.Name = ""; break;
            case "editor": panel.parent = mount; break;
            case "document": mount.parent = root; break;
            case "sheet": fault = "sheet"; break;
        }
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        if (change != "cold" && change != "stroke" && change != "fill" && change != "plain" && change != "strip" && change != "account")
        {
            Require(control == null && Str(lookup,"reason") == "unsafe_ancestor", "unsafe palette " + change);
            return;
        }
        Require(control != null && Str(control,"name") == hit.Name, "missed palette " + change + " " + Str(lookup,"reason"));
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", change}, {"hit", lookup}, {"elements", new object[0]} }));
        if (change == "account") return;
        var id = Str(control, "hitId");
        Click(102, 102, "left", 1, "", id);
        Require(downs == 1 && ups == 1 && scans == 0, "missed swatch press");
        hover = () => row.modal = false;
        var changedRow = (Data)Click(102, 102, "left", 1, "", id);
        Require(downs == 1 && Str(changedRow, "reason") == "target_changed", "pressed after modal state changed");
        row.modal = true;
        hover = null;
        Click(102, 102, "right", 1, "", id);
        Require(downs == 2 && ups == 2, "missed swatch secondary click");
        hover = () => {
            if (change == "cold") picker.Name = "Stroke";
            if (change == "stroke") picker.id++;
            if (change == "fill") picker.expanded = true;
            if (change == "plain") mount.invoke = true;
            if (change == "strip") hit.parent.id++;
        };
        var result = (Data)Click(102, 102, "left", 1, "", id);
        Require(downs == 2 && Str(result,"reason") == (change == "fill" ? "unsafe_ancestor" : "target_changed"),
            "pressed after palette change " + change);
    }

    static void CanvasStroke(string change)
    {
        Reset();
        area = root.children[0];
        var bounds = area.BoundingRectangle;
        var mount = new AutomationElement(ControlType.Group, "", bounds, area) { invoke = true };
        var editor = new AutomationElement(ControlType.Group, "Editor", bounds, mount) { IsKeyboardFocusable = true };
        var tools = new AutomationElement(ControlType.Group, "Tools", bounds, editor);
        brush = new AutomationElement(ControlType.Button, "Draw", new Rect(100, 10, 30, 30), tools) { toggle = true };
        hit = new AutomationElement(ControlType.Image, "", new Rect(80, 80, 600, 400), editor) { invoke = true };
        var label = new AutomationElement(ControlType.Text, "Drawing canvas", new Rect(80, 80, 600, 10), hit);
        var expected = new Data { {"id", 2}, {"nativeId", RuntimeIdentity(brush)}, {"type", "Button"},
            {"name", "Draw"}, {"checked", true}, {"disabled", false} };
        selected = new Data(expected);
        switch (change)
        {
            case "tool-reset": selected["checked"] = false; break;
            case "tool-hidden": brush.IsOffscreen = true; break;
            case "tool-sheet": tools.modal = true; break;
            case "tool-replaced": selected["nativeId"] = "other"; break;
            case "different-document": tools.parent = new AutomationElement(ControlType.Document, "", bounds, root); break;
            case "covered": hit.ControlType = ControlType.Button; break;
            case "dialog": editor.modal = true; break;
            case "link": editor.ControlType = ControlType.Hyperlink; break;
            case "sheet": fault = "sheet"; break;
            case "focusable": hit.IsKeyboardFocusable = true; break;
            case "action": hit.toggle = true; break;
            case "label": label.Name = "Place order"; break;
            case "nested": new AutomationElement(ControlType.Button, "Share", bounds, hit); break;
        }
        string proof = null;
        try { proof = VerifyCanvasStroke(1, expected, 102, 102); }
        catch (Exception err) { Require(err.Message.StartsWith("Could not confirm"), err.Message); }
        Require(!string.IsNullOrEmpty(proof) == (change == ""), "canvas verification " + change);
        if (proof != null)
        {
            var control = (Data)((Data)PointAt(102, 102, 1500, true))["control"];
            Require(control != null && Str(control, "type") == "Canvas" &&
                ((List<string>)control["actions"]).Contains("invoke"), "lost canvas action evidence");
            var samples = new object[] { Pt(102, 102), Pt(679, 479), Pt(120, 102) };
            Require(proof == VerifyCanvasStroke(1, expected, 102, 102, samples), "unstable canvas");
            // The endpoints and document still fit when the middle sample leaves the canvas.
            foreach (var outside in new[] { Pt(79, 100), Pt(100, 79), Pt(680, 100), Pt(100, 480) })
            {
                samples[1] = outside;
                bool rejected = false;
                try { VerifyCanvasStroke(1, expected, 102, 102, samples); }
                catch (Exception err) { rejected = err.Message.StartsWith("Could not confirm"); }
                Require(rejected, "stroke escaped its canvas");
            }
            hit.id++;
            Require(proof != VerifyCanvasStroke(1, expected, 102, 102), "lost canvas identity");
        }
        Require(downs == 0 && ups == 0, "verification sent input");
        selected = null;
    }

    // All points share the very same UIA document and event delegation group.
    static void SharedEditor()
    {
        var document = ResetDocument();
        var bounds = document.BoundingRectangle;
        var mount = new AutomationElement(ControlType.Group, "", bounds, document) { invoke = true };
        var editor = new AutomationElement(ControlType.Group, "", bounds, mount) { IsKeyboardFocusable = true };
        var panel = new AutomationElement(ControlType.Group, "Shape properties", new Rect(0, 80, 180, 220), editor);
        var row = new AutomationElement(ControlType.Window, "", new Rect(10, 90, 150, 46), panel) { modal = true };
        var swatch = new AutomationElement(ControlType.Button, "#a5d8ff", new Rect(20, 100, 22, 22), row);
        new AutomationElement(ControlType.Button, "Background", new Rect(110, 100, 26, 26), row) { picker = true };
        var canvas = new AutomationElement(ControlType.Image, "", new Rect(200, 80, 600, 400), editor) { invoke = true };
        new AutomationElement(ControlType.Text, "Drawing canvas", new Rect(200, 470, 600, 10), canvas);
        var bar = new AutomationElement(ControlType.ToolBar, "Drawing tools", new Rect(0, 0, 400, 60), editor);
        var label = new AutomationElement(ControlType.Group, "Rectangle", new Rect(20, 10, 36, 36), bar);
        var tool = new AutomationElement(ControlType.RadioButton, label.Name, new Rect(32, 22, 13, 13), label);
        var undo = new AutomationElement(ControlType.Button, "Undo", new Rect(100, 10, 36, 36), bar);

        var commands = new AutomationElement(ControlType.Group, "Commands", new Rect(0, 500, 160, 60), editor);
        var groupedUndo = new AutomationElement(ControlType.Button, "Undo", new Rect(10, 510, 36, 36), commands) { IsKeyboardFocusable = true };

        int originalId = mount.id;
        int commandsPid = commands.ProcessId;
        var outerDocument = new AutomationElement(ControlType.Document, "", bounds);
        foreach (var item in new[] {
            new { scenario = "shared-swatch", leaf = swatch, target = swatch, type = "Button" },
            new { scenario = "shared-canvas", leaf = canvas, target = canvas, type = "Canvas" },
            new { scenario = "shared-radio", leaf = label, target = tool, type = "RadioButton" },
            new { scenario = "shared-undo", leaf = undo, target = undo, type = "Button" },
            new { scenario = "grouped-undo", leaf = groupedUndo, target = groupedUndo, type = "Button" }
        })
        {
            hit = item.leaf;
            int x = (int)hit.BoundingRectangle.X + 2, y = (int)hit.BoundingRectangle.Y + 2;
            var lookup = (Data)PointAt(x, y, 1500, true);
            var control = lookup["control"] as Data;
            Require(control != null && Str(control, "nativeId") == RuntimeIdentity(item.target) &&
                Str(control, "type") == item.type && Str(control, "hitId").Length > 0, "missed " + item.scenario);
            Console.WriteLine(NewJson().Serialize(new Data { {"scenario", item.scenario}, {"hit", lookup},
                {"point", Pt(x, y)}, {"elements", new object[0]} }));
            var id = Str(control, "hitId");
            coldHit = new AutomationElement(ControlType.Image, "", bounds, editor);
            var cold = (Data)PointAt(x, y, 1500, true);
            Require(cold["control"] != null && Str((Data)cold["control"], "hitId") == id, "cold " + item.scenario);
            int presses = downs + 1;
            Click(x, y, "left", 1, "", id);
            Require(downs == presses && ups == presses && scans == 0, "missed press " + item.scenario);

            // Each invalid path must fail both at lookup and when it appears after hover.
            var hitBounds = hit.BoundingRectangle;
            foreach (var change in new[] { "link", "button", "focusable", "inner-bounds", "document-bounds",
                "invokable-document", "nested-document", "foreign-group", "target-bounds", "replacement" })
            {
                if (change == "foreign-group" && hit != groupedUndo) continue;
                hover = () => {
                    if (change == "link") mount.ControlType = ControlType.Hyperlink;
                    if (change == "button") mount.ControlType = ControlType.Button;
                    if (change == "focusable") mount.IsKeyboardFocusable = true;
                    if (change == "inner-bounds") editor.BoundingRectangle = new Rect(0, 0, 899, 600);
                    if (change == "document-bounds") document.BoundingRectangle = new Rect(0, 0, 899, 600);
                    if (change == "invokable-document") document.invoke = true;
                    if (change == "nested-document")
                    {
                        root.children[0] = outerDocument;
                        outerDocument.parent = root;
                        outerDocument.children.Add(document);
                        document.parent = outerDocument;
                    }
                    if (change == "foreign-group") commands.ProcessId = commandsPid + 1;
                    // Keep the original point inside the hit while crossing the document's left edge.
                    if (change == "target-bounds")
                        hit.BoundingRectangle = new Rect(-1, hitBounds.Y, hitBounds.Right + 1, hitBounds.Height);
                    if (change == "replacement") mount.id = ++nextId;
                };
                var result = (Data)Click(x, y, "left", 1, "", id);
                var reason = change == "replacement" ? "target_changed" : "unsafe_ancestor";
                Require(Str(result, "reason") == reason && downs == presses && ups == presses, item.scenario + " hover " + change);
                if (change != "replacement")
                {
                    var invalid = (Data)PointAt(x, y, 1500, true);
                    Require(invalid["control"] == null && Str(invalid, "reason") == reason, item.scenario + " lookup " + change);
                }
                hover = null;
                mount.ControlType = ControlType.Group;
                mount.IsKeyboardFocusable = false;
                editor.BoundingRectangle = document.BoundingRectangle = bounds;
                document.invoke = false;
                document.parent = root;
                root.children[0] = document;
                outerDocument.parent = null;
                outerDocument.children.Clear();
                commands.ProcessId = commandsPid;
                hit.BoundingRectangle = hitBounds;
                mount.id = originalId;
            }
        }
    }

    static void WebControl(string scenario)
    {
        Reset();
        bool cold = scenario.StartsWith("cold-");
        var change = cold ? scenario.Substring(5) : scenario;
        var document = root.children[0];
        var bounds = document.BoundingRectangle;
        var mount = new AutomationElement(ControlType.Group, "", bounds, document) { invoke = true };
        // The document-wide group's name combines unrelated controls and links.
        var editor = new AutomationElement(ControlType.Group, "Shapes Share Library Blog post", bounds, mount) { IsKeyboardFocusable = true };
        var group = new AutomationElement(ControlType.Group, "Drawing tools", new Rect(80, 80, 200, 60), editor);
        hit = new AutomationElement(ControlType.Button, "Draw", hit.BoundingRectangle, group) { toggle = true };
        switch (change)
        {
            case "rectangle": hit.Name = "Rectangle"; break;
            case "group": hit.ControlType = ControlType.Group; break;
            case "image": hit.ControlType = ControlType.Image; break;
            case "custom": hit.ControlType = ControlType.Custom; break;
            case "canvas":
                hit = new AutomationElement(ControlType.Image, "", bounds, editor) { invoke = true };
                new AutomationElement(ControlType.Text, "Drawing canvas", new Rect(0, 0, 900, 10), hit);
                break;
            case "picker":
            case "grouped-picker":
            case "open-picker":
            case "lone-picker":
                var panel = new AutomationElement(ControlType.Group, "Shape properties", bounds, editor);
                var row = new AutomationElement(ControlType.Window, "", new Rect(80, 80, 200, 60), panel) { modal = true };
                hit = new AutomationElement(ControlType.Button, "Background", hit.BoundingRectangle, row) { picker = true, expanded = change == "open-picker" };
                var box = new Rect(160, 100, 20, 20);
                var strip = change == "grouped-picker" ? new AutomationElement(ControlType.Group, "", box, row) : row;
                if (change != "lone-picker") new AutomationElement(ControlType.Button, "#123456", box, strip);
                break;
            case "focusable-mount": mount.IsKeyboardFocusable = true; break;
            case "named-mount": mount.Name = "Continue"; break;
            case "small-mount": mount.BoundingRectangle = editor.BoundingRectangle = group.BoundingRectangle; break;
            case "parent-action": group.invoke = true; break;
            case "parent-toggle": group.toggle = true; break;
            case "wrong-document": mount.parent = root; break;
            case "link": editor.ControlType = ControlType.Hyperlink; break;
        }
        bool passive = change == "group" || change == "image" || change == "custom";
        if (passive) { hit.Name = ""; hit.toggle = false; }
        if (cold)
        {
            var owner = editor;
            if (change == "other-group")
                owner = new AutomationElement(ControlType.Group, editor.Name, bounds, mount) { IsKeyboardFocusable = true };
            if (change == "other-document")
            {
                var otherDocument = new AutomationElement(ControlType.Document, "", bounds, root);
                var otherMount = new AutomationElement(ControlType.Group, "", bounds, otherDocument) { invoke = true };
                owner = new AutomationElement(ControlType.Group, editor.Name, bounds, otherMount) { IsKeyboardFocusable = true };
            }
            coldHit = new AutomationElement(ControlType.Image, "", bounds, owner);
            if (change == "foreign") coldHit.ProcessId++;
            if (change == "small-image") coldHit.BoundingRectangle = hit.BoundingRectangle;
            if (change == "button") { hit.toggle = false; hit.invoke = true; }
            if (change == "draw")
            {
                coldHit.invoke = true;
                new AutomationElement(ControlType.Text, "Drawing canvas", new Rect(0, 0, 900, 10), coldHit);
            }
        }
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        bool picker = change == "picker" || change == "grouped-picker";
        if (!passive && !picker && change != "draw" && change != "rectangle" && change != "canvas")
        {
            Require(control == null && downs == 0 && ups == 0, "unsafe web control " + scenario);
            return;
        }
        Require(control != null && Str(control, "nativeId") == RuntimeIdentity(hit) && Str(control, "hitId").Length > 0,
            "missed web control " + scenario + " " + Str(lookup, "reason"));
        if (passive) Require(Str(control, "name") == "" && ((List<string>)control["actions"]).Count == 0, "invented surface label");
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", scenario}, {"hit", lookup}, {"elements", new object[0]} }));
        Click(102, 102, "left", 1, "", Str(control, "hitId"));
        Require(downs == 1 && ups == 1, "no web click " + scenario);
        hover = () => { if (picker) hit.expanded = true; else mount.id++; };
        Click(102, 102, "left", 1, "", Str(control, "hitId"));
        Require(downs == 1 && ups == 1, "stale web click " + scenario);
    }

    public static void Test()
    {
        Playback();
        ComposeSplitButton();
        foreach (var change in new[] { "", "tool-reset", "tool-hidden", "tool-sheet", "tool-replaced",
            "different-document", "covered", "dialog", "link", "sheet", "focusable", "action", "label", "nested" })
            CanvasStroke(change);
        Reset();
        var highlight = (Data)PointAt(102, 102, 200, false);
        Require(Str((Data)highlight["control"], "name") == "behind" && scans == 1, "Point lost the broader search");
        Reset(); Exercise("outer label over smaller button", true);
        Reset(); fault = "slow"; Exercise("slow unrelated branch", true);
        Reset(true); Exercise("drawing canvas", true);
        Reset(true); hit.children[0].Name = "Whiteboard"; Exercise("other canvas", true);
        Reset(true); fault = "unsupported-text"; Exercise("inert text with unsupported pattern", true);
        Reset(true); hit.children[0].invoke = true; Exercise("actionable fallback text", false);
        Reset(true); hit.children[0].IsKeyboardFocusable = true; Exercise("focusable fallback text", false);
        Reset(true); hit.children[0].IsOffscreen = true; Exercise("hidden fallback text", false);
        Reset(true); hit.children[0].ProcessId++; Exercise("foreign fallback text", false);
        Reset(true); new AutomationElement(ControlType.Button, "Send", hit.BoundingRectangle, hit.children[0]);
        Exercise("nested fallback control", false);
        Reset(true); Exercise("fallback became a control", false, () => hit.children[0].toggle = true);
        Reset(); coldHit = new AutomationElement(ControlType.Image, "", root.BoundingRectangle, root);
        Exercise("image replaced by another control", false, null, "target_changed");
        Reset(); coldHit = new AutomationElement(ControlType.Image, "", root.BoundingRectangle, root) { ProcessId = 99 };
        Exercise("foreign initial image", false, null, "target_changed");
        Reset(false, 32); Exercise("deep label", true);
        Reset(false, 80); Exercise("incomplete ancestry", false, null, "budget_exhausted");
        // Label, 61 panes, document and window fill the 64-node walk exactly.
        Reset(false, 61);
        Exercise("ancestry overflow during hover", false, () => {
            hit.parent.children.Remove(hit);
            hit.parent = new AutomationElement(ControlType.Pane, "", root.BoundingRectangle, hit.parent);
            hit.parent.children.Add(hit);
        }, "budget_exhausted");
        Reset(true, 0, ControlType.Hyperlink); Exercise("canvas in link", false, null, "unsafe_ancestor");
        Reset(true, 0, ControlType.Button); Exercise("canvas in button", false, null, "unsafe_ancestor");
        Reset(); new AutomationElement(ControlType.RadioButton, "other", radio.BoundingRectangle, hit);
        Exercise("two choices", false);
        Reset(); radio.IsEnabled = false; Exercise("disabled radio", false);
        Reset(); hit.Name = "other"; Exercise("mismatched label", false);
        Reset(); hit.missingId = true; Exercise("anonymous label", false, null, "missing_identity");
        Reset(); radio.missingId = true; Exercise("anonymous radio", false, null, "missing_identity");
        Reset();
        var label = (Data)((Data)PointAt(102, 102, 1500, true))["control"];
        Click(102, 102, "right", 2, "", Str(label, "hitId"));
        Require(downs == 2 && ups == 2 && !label.ContainsKey("pointOnly"), "compound click must keep the label bound to its choice");
        Reset(); Click(102, 102, "right", 2, "");
        Require(downs == 2 && ups == 2, "coordinate-only double click");
        Reset(); hover = () => fault = "raw-covered";
        var covered = (Data)Click(102, 102, "left", 1, "");
        Require(downs == 0 && ups == 0 && Str(covered, "reason") == "target_changed", "coordinate-only click after hover occlusion");
        Reset(); hit.ProcessId++; Exercise("different process", false, null, "target_changed");
        Reset(); root.NativeWindowHandle++; Exercise("different window", false, null, "unsafe_ancestor");
        Reset(); hit.parent = null; Exercise("missing parent", false, null, "unsafe_ancestor");
        Reset(); hit.parent.parent = new AutomationElement(ControlType.Hyperlink, "", root.BoundingRectangle, root);
        Exercise("link above document", false, null, "unsafe_ancestor");
        Reset(); hit.IsOffscreen = true; Exercise("offscreen", false, null, "unsafe_ancestor");
        Reset(); var timeout = (Data)PointAt(102, 102, 0, true);
        Require(Str(timeout, "reason") == "budget_exhausted" && timeout["control"] == null && downs == 0, "expired lookup");
        Reset(); Exercise("replacement during hover", false, () => radio.id++, "target_changed");
        Reset(); Exercise("user moved", false, () => cursor.X += 40, "target_changed");
        Reset(); Exercise("user moved with replacement", false, () => { radio.id++; cursor.X += 40; }, "target_changed");
        Reset(); Exercise("moved during hover", false, () => hit.BoundingRectangle = new Rect(101, 100, 36, 36));
        Reset(); Exercise("child moved during hover", false, () => radio.BoundingRectangle = new Rect(113, 112, 13, 13));
        Reset(); Exercise("disabled during hover", false, () => radio.IsEnabled = false);
        Reset(); Exercise("overlay during parent lookup", false, () => fault = "overlay", "target_changed");
        Reset(); Exercise("new overlay", false, () => hit = new AutomationElement(ControlType.Button, "overlay", hit.BoundingRectangle, root));
        foreach (var stage in new[] { "point", "property", "parent", "children", "id", "stale", "missing" })
        {
            var reason = stage == "stale" ? "stale_hit" : stage == "missing" ? "missing_identity" : "provider_failed";
            Reset(); fault = stage; Exercise("lookup " + stage, false, null, reason);
            Reset(); Exercise("hover " + stage, false, () => fault = stage, reason);
        }
        Reset();
        try { Exercise("partial delivery", false, () => fault = "partial"); throw new Exception("unexpected delivery acknowledgement"); }
        catch (Exception e)
        {
            Require(e.Message.Contains("Uncertain") && downs == 1 && ups == 1, "partial delivery retried or unreported");
        }
        Reset();
        try { Exercise("cancelled hover", false, () => fault = "cancel"); throw new Exception("hover cancellation suppressed"); }
        catch (OperationCanceledException) { Require(downs == 0, "pressed after cancellation"); }
        foreach (var change in new[] { "stable", "replacement", "foreground", "pointer", "physical", "property" })
            RepeatClick(change);
        Reset(); Exercise("sibling modal during hover", false, () => fault = "sheet", "unsafe_ancestor");
        Replay("data", ControlType.DataItem);
        Replay("list", ControlType.ListItem);
        Replay("actionable", ControlType.DataItem, "actionable");
        Replay("selectable", ControlType.ListItem, "selectable");
        Replay("unknown", ControlType.DataItem, "unknown");
        Replay("selected");
        Replay("missing");
        Replay("blade");
        foreach (var change in new[] { "cold", "stroke", "fill", "plain", "strip", "account", "missing-picker", "oversize", "expanded", "unsupported", "unrelated",
            "strip-action", "strip-focus", "strip-modal", "strip-label", "strip-foreign", "strip-outside", "strip-absent",
            "strip-extra", "strip-expanded", "strip-other",
            "extra", "duplicate", "overlap", "disabled", "foreign", "outside", "hidden", "absent", "second-picker",
            "toggle", "native", "dialog", "modal", "wrapper", "toggle-wrapper", "focusable", "named", "small",
            "nested", "link", "button", "action", "panel", "editor", "document", "sheet" })
            Palette(change);
        EditorTarget(ControlType.Button);
        EditorTarget(ControlType.Button, true);
        EditorTarget(ControlType.Custom);
        foreach (var type in new[] { ControlType.Document, ControlType.Pane, ControlType.Text, ControlType.Separator })
            foreach (var change in new[] { "", "nested", "disabled", "hidden", "focusable", "toggle", "invoke",
                "missing-action", "foreign", "parent-action", "window-action", "readonly-doc", "editable-doc", "document-action", "modal", "sheet" })
                PassiveTarget(type, change);
        RoutinePoint(ControlType.StatusBar, "anonymous");
        RoutinePoint(ControlType.Group, "gap");
        SharedEditor();
        foreach (var change in new[] { "draw", "rectangle", "group", "image", "custom", "canvas", "picker",
            "grouped-picker", "open-picker", "lone-picker", "focusable-mount", "named-mount", "small-mount",
            "parent-action", "parent-toggle", "wrong-document", "link",
            "cold-draw", "cold-rectangle", "cold-canvas", "cold-other-group", "cold-foreign", "cold-other-document", "cold-button", "cold-small-image" })
            WebControl(change);
        Reset(); fault = "cancel";
        try { PointAt(102, 102, 1500, true); throw new Exception("cancellation suppressed"); }
        catch (OperationCanceledException) {}
    }
}
