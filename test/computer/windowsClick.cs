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
    static Action hover, afterPair;
    static Data selected;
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
        public string Name, ClassName = "", AutomationId = "";
        public bool IsKeyboardFocusable, invoke, modal, expanded;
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
            return fault == "missing" ? null : new[] { id };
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
            if (property == WindowPattern.IsModalProperty) return modal;
            if (property == ExpandCollapsePattern.ExpandCollapseStateProperty)
                return expanded ? ExpandCollapseState.Expanded : ExpandCollapseState.Collapsed;
            if (property == IsRangeValuePatternAvailableProperty) return ControlType == ControlType.Slider;
            if (ControlType == ControlType.ListItem || ControlType == ControlType.DataItem)
            {
                if (property == IsInvokePatternAvailableProperty && fault == "unknown") return null;
                if (property == IsSelectionItemPatternAvailableProperty && fault == "selectable") return true;
                if (property == IsInvokePatternAvailableProperty && fault == "actionable") return true;
            }
            if (property == IsInvokePatternAvailableProperty) return invoke || ControlType == ControlType.Button;
            return property == IsSelectionItemPatternAvailableProperty && ControlType == ControlType.RadioButton;
        }
    }

    class TreeWalker
    {
        public static TreeWalker RawViewWalker = new TreeWalker(), ControlViewWalker = new TreeWalker();
        public AutomationElement GetParent(AutomationElement el)
        {
            FailAt("parent");
            if (fault == "overlay" && el == hit)
                hit = new AutomationElement(ControlType.Button, "overlay", hit.BoundingRectangle, root);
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
    static readonly Dictionary<string, ushort> Vk = new Dictionary<string, ushort>();
    const uint KEYEVENTF_KEYUP = 2, KEYEVENTF_EXTENDEDKEY = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 2, MOUSEEVENTF_LEFTUP = 4, MOUSEEVENTF_RIGHTDOWN = 8,
        MOUSEEVENTF_RIGHTUP = 16, MOUSEEVENTF_MIDDLEDOWN = 32, MOUSEEVENTF_MIDDLEUP = 64;
    static bool MatchesForm(object[] expectedForm) { return true; }
    static short GetAsyncKeyState(int key) { return fault == "physical" ? (short)-1 : (short)0; }
    struct INPUT { public uint flags; }
    static INPUT Key(ushort vk, ushort scan, uint flags) { throw new Exception("unexpected key"); }
    static INPUT Mouse(uint flags, uint data) { return new INPUT { flags = flags }; }
    static void Send(params INPUT[] events)
    {
        foreach (var e in events)
        {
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

    static IntPtr WindowFromPoint(POINT p) { return inputWindow; }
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

    static void Reset(bool canvas = false, int depth = 0, ControlType wrapper = null)
    {
        downs = ups = scans = 0; fault = null; hover = afterPair = null;
        var bounds = new Rect(0, 0, 900, 600);
        root = new AutomationElement(ControlType.Window, "", bounds) { NativeWindowHandle = 1 };
        var parent = new AutomationElement(ControlType.Document, "", bounds, root);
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

    static void Palette(string change)
    {
        Reset();
        var bounds = root.BoundingRectangle;
        var document = new AutomationElement(ControlType.Document, "", bounds, root);
        var mount = new AutomationElement(ControlType.Group, "", bounds, document) { invoke = true, AutomationId = "root" };
        var editor = new AutomationElement(ControlType.Group, "", bounds, mount) { ClassName = "excalidraw excalidraw-container" };
        var panel = new AutomationElement(ControlType.Group, "Selected shape actions", bounds, editor) { ClassName = "selected-shape-actions zen-mode-transition" };
        var island = new AutomationElement(ControlType.Group, "", bounds, panel);
        var row = new AutomationElement(ControlType.Window, "", new Rect(80, 96, 176, 34), island) { ClassName = "color-picker-container", modal = true };
        hit = new AutomationElement(ControlType.Button, "#a5d8ff", new Rect(100, 100, 22, 22), row) { ClassName = "color-picker__button" };
        var picker = new AutomationElement(ControlType.Button, "Background", new Rect(230, 98, 26, 26), row) { ClassName = "color-picker__button active-color properties-trigger" };
        switch (change)
        {
            case "cold":
                coldHit = new AutomationElement(ControlType.Image, "", bounds, editor) { ClassName = "excalidraw__canvas static" };
                break;
            case "stroke": picker.Name = "Stroke"; hit.Name = "#1971c2"; break;
            case "expanded": picker.expanded = true; break;
            case "unrelated": picker.Name = "Payment"; break;
            case "native": row.NativeWindowHandle = 2; break;
            case "dialog": row.ClassName = "dialog"; break;
            case "modal": island.modal = true; break;
            case "wrapper": island.invoke = true; break;
            case "focusable": mount.IsKeyboardFocusable = true; break;
            case "other-mount": mount.AutomationId = "action"; break;
            case "link": mount.ControlType = ControlType.Hyperlink; break;
            case "button": island.ControlType = ControlType.Button; break;
            case "action": hit.Name = "Submit"; break;
            case "panel": panel.ClassName = ""; break;
            case "editor": editor.ClassName = ""; break;
            case "sheet": fault = "sheet"; break;
        }
        var lookup = (Data)PointAt(102, 102, 1500, true);
        var control = lookup["control"] as Data;
        if (change != "cold" && change != "stroke")
        {
            Require(control == null && Str(lookup,"reason") == "unsafe_ancestor", "unsafe palette " + change);
            return;
        }
        Require(control != null && Str(control,"name") == hit.Name, "missed palette " + change + " " + Str(lookup,"reason"));
        Console.WriteLine(NewJson().Serialize(new Data { {"scenario", change}, {"hit", lookup}, {"elements", new object[0]} }));
        var id = Str(control, "hitId");
        Click(102, 102, "left", 1, "", id);
        Require(downs == 1 && ups == 1 && scans == 0, "missed swatch press");
        Click(102, 102, "right", 1, "", id);
        hover = () => { if (change == "cold") picker.Name = "Stroke"; else picker.id++; };
        var result = (Data)Click(102, 102, "left", 1, "", id);
        Require(downs == 1 && Str(result,"reason") == "target_changed", "pressed after palette change");
    }

    public static void Test()
    {
        Reset();
        var highlight = (Data)PointAt(102, 102, 200, false);
        Require(Str((Data)highlight["control"], "name") == "behind" && scans == 1, "Point lost the broader search");
        Reset(); Exercise("outer label over smaller button", true);
        Reset(); fault = "slow"; Exercise("slow unrelated branch", true);
        Reset(true); Exercise("drawing canvas", true);
        Reset(false, 32); Exercise("deep label", true);
        Reset(false, 80); Exercise("incomplete ancestry", false, null, "budget_exhausted");
        Reset(true, 0, ControlType.Hyperlink); Exercise("canvas in link", false, null, "unsafe_ancestor");
        Reset(true, 0, ControlType.Button); Exercise("canvas in button", false, null, "unsafe_ancestor");
        Reset(); new AutomationElement(ControlType.RadioButton, "other", radio.BoundingRectangle, hit);
        Exercise("two choices", false);
        Reset(); radio.IsEnabled = false; Exercise("disabled radio", false);
        Reset(); hit.Name = "other"; Exercise("mismatched label", false);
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
        foreach (var change in new[] { "cold", "stroke", "expanded", "unrelated", "native", "dialog",
            "modal", "wrapper", "focusable", "other-mount", "link", "button", "action", "panel", "editor", "sheet" })
            Palette(change);
        EditorTarget(ControlType.Button);
        EditorTarget(ControlType.Button, true);
        EditorTarget(ControlType.Custom);
        Reset(); fault = "cancel";
        try { PointAt(102, 102, 1500, true); throw new Exception("cancellation suppressed"); }
        catch (OperationCanceledException) {}
    }
}
