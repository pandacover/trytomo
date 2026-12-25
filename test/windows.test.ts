import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { PointerPath } from '../src/main/computer/paths'
import { openNative } from '../src/main/computer/native'
import { fieldWorkflow } from './field-workflow'
import { useTempDirs } from './kit'
import { armPathTimeout } from '../src/main/computer/pathTimeout'

test('helper deadlines include the final timestamp of every stroke plus response time', async () => {
  const points = [0, 5, 10].map(ms => ({ x: ms, y: 1, ms }))
  const expired = Promise.withResolvers<number>()
  const clear = armPathTimeout({ kind: 'pointer_path', mode: 'drag', paths: [{ points }, { points }] }, 10, expired.resolve)
  try { expect(await expired.promise).toBe(30) }
  finally { clear() }
})

// Exercise the actual C# event builder, replacing all native calls, hooks and
// screen access before compiling. This also works from a WSL checkout.
function windowsProvider() {
  const source = readFileSync(new URL('../src/main/computer/windows.cs', import.meta.url), 'utf8')
  const fixture = source.replace('using System.Windows.Automation;', '')
    .replace('Marshal.GetLastWin32Error()', 'titleError')
    .replace(/    delegate IntPtr Hook[\s\S]*?(?=    static Task<Verification> checking)/, `
    static CancellationTokenSource stop = new CancellationTokenSource();
    static readonly AutoResetEvent changed = new AutoResetEvent(false);
    static bool armed;
    static int busyChecks;
    static void Arm() { changed.Reset(); armed = true; }
    static void Disarm() { armed = false; }
    static bool Busy() { return busyChecks-- > 0; }
    static Size screen = new Size(1920, 1080), frameSize = new Size(960, 540);
    static Point? changedPixel;
    static int displayDelta, frameReads;
    static bool switchDuringRead, readUnavailable;
    static Bitmap ReadFrame(bool measure) {
        frameReads++;
        if (readUnavailable) throw new System.ComponentModel.Win32Exception(5);
        var frame = new Bitmap(frameSize.Width, frameSize.Height);
        using (var g = Graphics.FromImage(frame)) g.Clear(Color.Black);
        if (changedPixel.HasValue)
            frame.SetPixel(changedPixel.Value.X, changedPixel.Value.Y, Color.FromArgb(0, 0, 1));
        if (switchDuringRead) foreground = new IntPtr(2);
        return frame;
    }
    static int GetSystemMetrics(int i) { return i == 0 ? screen.Width + displayDelta : screen.Height; }
    static IntPtr foreground = new IntPtr(1);
    static IntPtr GetForegroundWindow() { return foreground; }
    static WindowRect bounds = new WindowRect { right = 1500, bottom = 900 };
    static bool GetWindowRect(IntPtr window, out WindowRect rect) { rect = bounds; return true; }
    static bool covered, hitUnavailable;
    static IntPtr WindowFromPoint(Point point) {
        return hitUnavailable ? IntPtr.Zero : covered ? new IntPtr(7) : foreground;
    }
    static IntPtr GetAncestor(IntPtr window, uint flags) { return window; }
    static int GetWindowText(IntPtr window, StringBuilder text, int size) {
        var title = titles[window.ToInt32()];
        return text.Append(title, 0, Math.Min(title.Length, size - 1)).Length;
    }
    static string ApplicationName(int processId) {
        if (processId == 3) throw new Exception("Sensitive process message");
        return processId == 2 ? "PrivateOverlay" : "PrivateEditor";
    }
    // The real dispatch, lookup and setter use these synthetic HWND/UIA
    // providers. There are no OS calls, including for foreground changes.
    delegate bool EnumProc(IntPtr window, IntPtr param);
    static IntPtr SetThreadDpiAwarenessContext(IntPtr context) { return new IntPtr(-1); }
    static bool enumerated = true;
    static Dictionary<int, string> titles = new Dictionary<int, string> { {1, "Editor"}, {2, "Editor"} };
    static bool EnumWindows(EnumProc callback, IntPtr unused) {
        foreach (var hwnd in titles.Keys) callback(new IntPtr(hwnd), unused);
        return enumerated;
    }
    static bool IsWindowVisible(IntPtr window) { return true; }
    static bool IsWindowEnabled(IntPtr window) { return true; }
    static bool IsIconic(IntPtr window) { return false; }
    static int titleError;
    static void SetLastError(uint ignored) {}
    static uint GetWindowThreadProcessId(IntPtr window, out int process) { process = 1; return 1; }
    static AutomationElement editor = new AutomationElement { ControlType = ControlType.List, runtimeId = new[] { 9 } };
    static int sets, walks;
    static bool failWalk;
    static List<AutomationElement> filtered;
    class ElementNotAvailableException : Exception {}
    enum TreeScope { Descendants }
    class PropertyCondition {
        public PropertyCondition(int property, ControlType type) {
            if (property != AutomationElement.ControlTypeProperty || type != ControlType.Edit)
                throw new Exception("Incorrect filter");
        }
    }
    class TextPattern {
        public const int Pattern = 12, IsReadOnlyAttribute = 13;
        public AutomationElement field;
        public TextPattern DocumentRange { get { return this; } }
        public object GetAttributeValue(int attribute) { return field.ReadOnly; }
        public string GetText(int length) { return (string)field.GetCurrentPropertyValue(ValuePattern.ValueProperty, true); }
    }
    static System.Action beforeSet;
    static System.Action<AutomationElement> onSet;
    class ValuePattern {
        public const int ValueProperty = 1, IsReadOnlyProperty = 4, Pattern = 8;
        public AutomationElement field;
        public void SetValue(string text) {
            sets++;
            if (beforeSet != null) beforeSet();
            field.Value = text;
            if (onSet != null) onSet(field);
        }
    }
    class SelectionItemPattern { public const int IsSelectedProperty = 5; }
    class ControlType {
        public int Id = 50004;
        public static ControlType Document = new ControlType(), Edit = new ControlType(), Button = new ControlType(), CheckBox = new ControlType(),
            RadioButton = new ControlType(), ComboBox = new ControlType(), ListItem = new ControlType(),
            MenuItem = new ControlType(), List = new ControlType(), Menu = new ControlType(),
            TabItem = new ControlType(), Hyperlink = new ControlType();
    }
    class Automation {
        public static bool Compare(int[] a, int[] b) { return a[0] == b[0]; }
        public static bool Compare(AutomationElement a, AutomationElement b) { return a == b; }
    }
    class TreeWalker {
        public static TreeWalker RawViewWalker = new TreeWalker();
        public AutomationElement GetFirstChild(AutomationElement node) {
            walks++;
            if (failWalk && node == editor) throw new Exception("Raw navigation unavailable");
            return node.child;
        }
        public AutomationElement GetNextSibling(AutomationElement node) { return node.sibling; }
        public AutomationElement GetParent(AutomationElement node) { return node.Parent ?? AutomationElement.RootElement; }
    }
    class AutomationElement {
        public const int IsPasswordProperty = 2, NameProperty = 3, IsEnabledProperty = 6, HasKeyboardFocusProperty = 7;
        public static readonly object NotSupported = new object();
        static AutomationElement focus = new AutomationElement();
        public static AutomationElement RootElement = new AutomationElement();
        public static bool switchOnFocus;
        public static int focusReads;
        public static AutomationElement FocusedElement {
            get {
                focusReads++;
                if (switchOnFocus) foreground = new IntPtr(2);
                return focus;
            }
            set { focus = value; }
        }
        public AutomationElement Current { get { return this; } }
        public const int ControlTypeProperty = 9, IsOffscreenProperty = 10, AutomationIdProperty = 11;
        public string AutomationId = "private id";
        public System.Windows.Rect BoundingRectangle = new System.Windows.Rect(910, 525, 95, 50);
        public AutomationElement Parent, child, sibling;
        public bool Offscreen, hasPattern = true, hasText;
        public List<AutomationElement> FindAll(TreeScope scope, PropertyCondition condition) {
            if (filtered == null) throw new Exception("Filtering unavailable");
            return filtered;
        }
        public int values;
        public System.Action onNextRead;
        public static AutomationElement hit;
        public static AutomationElement FromPoint(System.Windows.Point p) {
            return p.X == 960 && p.Y == 540 ? hit : null;
        }
        public static AutomationElement FromHandle(IntPtr window) { return editor; }
        public bool TryGetCurrentPattern(int pattern, out object result) {
            if (pattern == TextPattern.Pattern) {
                result = new TextPattern { field = this };
                return hasText;
            }
            result = new ValuePattern { field = this };
            return pattern == ValuePattern.Pattern && hasPattern;
        }
        public int NativeWindowHandle = 1, ProcessId = 1;
        public int[] runtimeId = new[] { 101 };
        public ManualResetEvent blockIdentity;
        public int[] GetRuntimeId() {
            if (blockIdentity != null) blockIdentity.WaitOne();
            return runtimeId;
        }
        public object IsEnabled = true, HasKeyboardFocus = true, ReadOnly = false, Selected = false;
        public object IsPassword = false, Name = "Search", Value = "cats";
        public ControlType ControlType = ControlType.Edit;
        public int reads;
        public ManualResetEvent block;
        public object GetCurrentPropertyValue(int property, bool exact) {
            if (!exact) throw new Exception("Requested default values");
            if (property == AutomationIdProperty) return AutomationId;
            if (property == ControlTypeProperty) return ControlType;
            if (property == IsOffscreenProperty) return Offscreen;
            if (property == IsPasswordProperty) return IsPassword;
            if (property == IsEnabledProperty) return IsEnabled;
            if (property == HasKeyboardFocusProperty) return HasKeyboardFocus;
            if (property == ValuePattern.IsReadOnlyProperty) return ReadOnly;
            if (property == SelectionItemPattern.IsSelectedProperty) return Selected;
            reads++;
            if (block != null) block.WaitOne();
            if (property == NameProperty) return Name;
            values++;
            var snapshot = Value;
            var callback = onNextRead;
            onNextRead = null;
            if (callback != null) callback();
            if (Value == null) throw new Exception("Sensitive provider message");
            return snapshot;
        }
    }
    static int heldModifier;
    static short GetAsyncKeyState(int key) { return key == heldModifier ? short.MinValue : (short)0; }
    static List<Input> captured;
    static System.Action<Input> onInput;
    static uint rejectMouse;
    static int SendInput(int count, Input[] events, int size) {
        if (rejectMouse != 0 && events[0].u.mouse.flags == rejectMouse) return 0;
        if (!armed && !keyboardField) throw new Exception("Observation started too late");
        changed.Set(); // synchronous notification during input
        foreach (var e in events) {
            if (captured != null) {
                captured.Add(e);
                if (onInput != null) onInput(e);
                continue;
            }
            if (e.type == 1) Console.WriteLine("key {0} {1} {2}", e.u.key.vk, e.u.key.scan, e.u.key.flags);
            else {
                Console.WriteLine("mouse {0} {1} {2}", e.u.mouse.flags, e.u.mouse.x, e.u.mouse.y);
                if (e.u.mouse.flags == 2) stop.Cancel();
            }
        }
        return count;
    }
    static void ExpectEvents(params uint[] flags) {
        if (captured.Count != flags.Length) throw new Exception("Unexpected path event count " + captured.Count);
        for (int i = 0; i < flags.Length; i++) {
            if (captured[i].u.mouse.flags != flags[i]) throw new Exception("Wrong path event at " + i);
        }
        captured.Clear();
        onInput = null;
    }
    static object Dispatch(Action action) { return Dispatch(action, new Failure()); }
    static Failure ExpectFailure(Action action, string reason, string stage = null, string code = null) {
        var failure = new Failure();
        try {
            Dispatch(action, failure);
        } catch (Exception e) {
            if (!e.Message.Contains(reason)) throw;
            if (armed) throw new Exception("Hooks still active after " + action.kind + " failure");
            var reply = json.Serialize(failure.Response(e));
            if (stage != null && (failure.stage != stage || failure.reason != code))
                throw new Exception("Wrong failure at " + action.kind + ": " + reply);
            return failure;
        }
        throw new Exception("Expected " + action.kind + " to fail with " + reason);
    }
    static void ExpectClick(int x, int y, bool matches) {
        var response = Dispatch(new Action { kind = "check_click", x = x, y = y });
        if (armed || json.Serialize(response) != json.Serialize(new { matches }))
            throw new Exception("Unexpected click check at " + x + "," + y);
        ExpectEvents();
    }
    static void TestClicks() {
        captured = new List<Input>();
        var look = json.Deserialize<Action>(@"{""kind"":""look_at_screen"",""checkClicks"":true}");
        Dispatch(new Action { kind = "look_at_screen" });
        ExpectClick(10, 20, false);
        Dispatch(look);
        ExpectClick(10, 20, true);
        ExpectClick(0, 0, true);
        ExpectClick(959, 539, true);
        changedPixel = new Point(959, 539);
        Dispatch(new Action { kind = "look_at_screen", passive = true });
        ExpectClick(10, 20, true);
        ExpectClick(959, 539, false);
        changedPixel = new Point(6, 16);
        ExpectClick(10, 20, false);
        ExpectClick(11, 20, true);
        changedPixel = new Point(13, 23);
        ExpectClick(10, 20, false);
        ExpectClick(10, 19, true);
        Dispatch(look);
        ExpectClick(10, 20, true);
        int reads = frameReads;
        ExpectClick(-1, 20, false);
        ExpectClick(960, 20, false);
        displayDelta++;
        ExpectClick(10, 20, false);
        displayDelta--;
        bounds.left++;
        ExpectClick(10, 20, false);
        bounds.left--;
        foreground = new IntPtr(2);
        ExpectClick(10, 20, false);
        foreground = new IntPtr(1);
        if (reads != frameReads) throw new Exception("Captured after geometry or foreground changed");
        readUnavailable = true;
        ExpectClick(10, 20, false);
        readUnavailable = false;
        switchDuringRead = true;
        ExpectClick(10, 20, false);
        switchDuringRead = false;
        foreground = new IntPtr(1);
        Dispatch(new Action { kind = "look_at_screen" });
        ExpectClick(10, 20, false);
        Dispatch(look);
        Dispatch(new Action { kind = "click", x = 10, y = 20, count = 1 });
        ExpectEvents(0x8001, 2, 4);
        Dispatch(new Action { kind = "waitForUpdate" });
        var click = new Action { kind = "click", x = 10, y = 20, count = 1 };
        rejectMouse = 0x8001;
        ExpectFailure(click, "rejected", "position", "rejected");
        ExpectEvents();
        rejectMouse = 2;
        ExpectFailure(click, "rejected", "input", "rejected");
        ExpectEvents(0x8001);
        rejectMouse = 0;
        ExpectClick(10, 20, false);
        changedPixel = null;
        captured = null;
    }
    static void TestStrokes() {
        captured = new List<Input>();
        var look = new Action { kind = "look_at_screen" };
        var settle = new Action { kind = "waitForUpdate" };
        var field = AutomationElement.FocusedElement = new AutomationElement();
        var same = new Expectation { mode = "same", focused = true };
        var paths = new[] {
            new PointerPath { points = new[] { new Sample { x = 1 }, new Sample { x = 2 } } },
            new PointerPath { points = new[] { new Sample { x = 3 }, new Sample { x = 4 } } },
            new PointerPath { points = new[] { new Sample { x = 5 }, new Sample { x = 800 } } }
        };
        var preflight = new Action { kind = "preflight_strokes", paths = paths };
        var first = new Action { kind = "pointer_path", mode = "drag", stroke = "first", paths = new[] { paths[0] }, baseline = "same" };
        var next = new Action { kind = "pointer_path", mode = "drag", stroke = "next", paths = new[] { paths[1] }, baseline = "same" };
        var last = new Action { kind = "pointer_path", mode = "drag", stroke = "last", paths = new[] { paths[2] } };
        Dispatch(look);
        var outside = ExpectFailure(preflight, "outside", "validate", "outside");
        if (outside.pathIndex != 2 || outside.sampleIndex != 1 || outside.moves != 0 ||
            outside.downs != 0 || outside.release != "not_attempted") throw new Exception("Lost preflight path");
        paths[2].points[1].x = 6;
        covered = true;
        ExpectFailure(preflight, "covers", "validate", "covered");
        covered = false;
        hitUnavailable = true;
        ExpectFailure(preflight, "covers", "validate", "unavailable");
        hitUnavailable = false;
        Dispatch(preflight);
        if (armed) throw new Exception("Preflight armed input");
        ExpectFailure(last, "drawing target", "drawing_target", "missing");

        AutomationElement.FocusedElement = null;
        int reads = AutomationElement.focusReads;
        var missing = ExpectFailure(first, "drawing target", "drawing_target", "unavailable");
        if (missing.focusRoot != "missing" || missing.baselineStage != "focused_element" ||
            missing.baselineDetail != "missing" || missing.activeMatchesFrame != true ||
            missing.moves != 0 || missing.downs != 0 || missing.release != "not_attempted")
            throw new Exception("Lost missing-focus evidence");
        Dispatch(new Action { kind = "pointer_path", mode = "drag", paths = first.paths });
        ExpectEvents(0x8001, 2, 0xa001, 4);
        Dispatch(settle);
        if (AutomationElement.focusReads != reads + 1) throw new Exception("Unexpected focus reads");

        AutomationElement.FocusedElement = field;
        field.runtimeId = null;
        var identity = ExpectFailure(first, "drawing target", "drawing_target", "unavailable");
        if (identity.baselineStage != "runtime_id" || identity.baselineDetail != "missing" || identity.focusRoot != null)
            throw new Exception("Claimed a root without a lookup");
        field.runtimeId = new[] { 101 };
        field.NativeWindowHandle = 0;
        var zero = ExpectFailure(first, "drawing target", "drawing_target", "missing");
        if (zero.focusRoot != "zero" || zero.baselineStage != null || zero.activeMatchesFrame != true)
            throw new Exception("Lost zero root");
        field.NativeWindowHandle = 2;
        var conflict = ExpectFailure(first, "drawing target", "drawing_target", "conflict");
        if (conflict.focusRoot != "conflict" || conflict.activeMatchesFrame != true)
            throw new Exception("Lost conflicting focus");
        foreground = new IntPtr(2);
        var switched = ExpectFailure(first, "drawing target", "drawing_target", "window_changed");
        if (switched.focusRoot != "conflict" || switched.activeMatchesFrame != false)
            throw new Exception("Lost foreground switch");
        foreground = new IntPtr(1);
        field.NativeWindowHandle = 1;
        AutomationElement.switchOnFocus = true;
        var race = ExpectFailure(first, "Window changed", "baseline", "window_changed");
        if (race.activeMatchesFrame != false || race.baselineStage != "foreground" || race.baselineDetail != "changed")
            throw new Exception("Lost switch during lookup");
        AutomationElement.switchOnFocus = false;
        foreground = new IntPtr(1);
        field.blockIdentity = new ManualResetEvent(false);
        try {
            var timeout = ExpectFailure(first, "drawing target", "drawing_target", "timeout");
            if (timeout.baselineStage != "runtime_id" || timeout.baselineDetail != "timeout" || timeout.focusRoot != null)
                throw new Exception("Wrong timeout evidence");
            var busy = ExpectFailure(first, "drawing target", "drawing_target", "busy");
            if (busy.baselineStage != "worker" || busy.baselineDetail != "busy" || busy.focusRoot != null)
                throw new Exception("Wrong busy evidence");
        } finally {
            field.blockIdentity.Set();
            checking.Wait();
            field.blockIdentity = null;
        }
        ExpectEvents();
        foreach (var stroke in new[] { first, next, last }) {
            Dispatch(stroke);
            ExpectEvents(0x8001, 2, 0xa001, 4);
            Dispatch(settle);
            if (stroke != last && Check(same, "matched").sameWindow != true)
                throw new Exception("Missing same-window proof");
        }
        // A verified target can change while the next command is in transit.
        foreach (var change in new[] { "focus", "switch", "busy", "timeout", "bounds" }) {
            Dispatch(look);
            Dispatch(preflight);
            Dispatch(first);
            ExpectEvents(0x8001, 2, 0xa001, 4);
            Dispatch(settle);
            Check(same, "matched");
            if (change == "focus") {
                field.runtimeId = new[] { 102 };
                var changed = ExpectFailure(last, "after verification", "recheck", "changed");
                if (changed.recheckStage != "target_identity" || changed.recheckDetail != "changed" ||
                    changed.focusRoot != "same" || changed.activeMatchesFrame != true)
                    throw new Exception("Lost recheck evidence");
            } else if (change == "switch") {
                AutomationElement.switchOnFocus = true;
                var raceAfter = ExpectFailure(last, "after verification", "recheck", "changed");
                if (raceAfter.recheckStage != "foreground" || raceAfter.activeMatchesFrame != false)
                    throw new Exception("Stale foreground at recheck");
                AutomationElement.switchOnFocus = false;
                foreground = new IntPtr(1);
            } else if (change == "busy") {
                var pending = new TaskCompletionSource<Verification>();
                checking = pending.Task;
                var busy = ExpectFailure(last, "after verification", "recheck", "busy");
                if (busy.recheckStage != "worker" || busy.recheckDetail != "busy" || busy.focusRoot != null)
                    throw new Exception("Stale root from a busy worker");
                pending.SetResult(new Verification());
            } else if (change == "timeout") {
                field.blockIdentity = new ManualResetEvent(false);
                try {
                    var timeout = ExpectFailure(last, "after verification", "recheck", "timeout");
                    if (timeout.recheckStage != "runtime_id" || timeout.recheckDetail != "timeout" || timeout.focusRoot != null)
                        throw new Exception("Stale root from timed out recheck");
                } finally {
                    field.blockIdentity.Set();
                    checking.Wait();
                    field.blockIdentity = null;
                }
            } else {
                bounds.top--;
                ExpectFailure(last, "bounds changed", "position", "bounds_changed");
                bounds.top++;
            }
            ExpectEvents();
        }
        captured = null;
    }
    static void TestPaths() {
        captured = new List<Input>();
        var look = new Action { kind = "look_at_screen" };
        Dispatch(look);
        var gesture = json.Deserialize<Action>(@"{
            ""kind"":""pointer_path"",""mode"":""move"",""paths"":[{""points"":[
                {""x"":480,""y"":270,""ms"":0},{""x"":490,""y"":290,""ms"":40},
                {""x"":480,""y"":270,""ms"":80}]}]}");
        const uint start = 0x8001, step = 0xa001;
        var clock = Stopwatch.StartNew();
        Dispatch(gesture);
        if (!armed || clock.ElapsedMilliseconds < 60) throw new Exception("Missed timing or disarmed early");
        if (captured[0].u.mouse.x != 32802 || captured[1].u.mouse.y <= captured[0].u.mouse.y ||
            captured[2].u.mouse.x != captured[0].u.mouse.x) throw new Exception("Lost corner or loop endpoint");
        ExpectEvents(start, step, step);

        var line = new PointerPath { points = new[] {
            new Sample { x = 10, y = 10 }, new Sample { x = 30, y = 30, ms = 80 }
        }};
        gesture.mode = "drag";
        gesture.paths = new[] { gesture.paths[0], line };
        Dispatch(look);
        Dispatch(gesture);
        ExpectEvents(start, 2, step, step, 4, start, 2, step, 4);
        Dispatch(look);
        line.points[1].x = 800; // inside the screenshot, outside the window
        ExpectFailure(gesture, "outside");
        line.points[1].x = 30;
        bounds.left++;
        ExpectFailure(gesture, "bounds changed");
        bounds.left--;
        ExpectEvents();

        displayDelta++;
        ExpectFailure(gesture, "outside", "validate", "display_changed");
        displayDelta--;
        rejectMouse = start;
        var position = ExpectFailure(gesture, "rejected", "position", "rejected");
        if (position.moves != 0 || position.downs != 0 || position.release != "not_attempted")
            throw new Exception("Wrong positioning evidence");
        ExpectEvents();
        rejectMouse = 2;
        var down = ExpectFailure(gesture, "rejected", "down", "rejected");
        if (down.moves != 1 || down.downs != 0 || down.release != "not_attempted")
            throw new Exception("Wrong down evidence");
        ExpectEvents(start);
        rejectMouse = step;
        var sample = ExpectFailure(gesture, "rejected", "sample", "rejected");
        if (sample.moves != 1 || sample.downs != 1 || sample.release != "posted" ||
            sample.pathIndex != 0 || sample.sampleIndex != 1 || sample.completedPaths != 0)
            throw new Exception("Wrong sample evidence");
        ExpectEvents(start, 2, 4);
        rejectMouse = 4;
        var release = ExpectFailure(gesture, "release", "release", "rejected");
        if (release.moves != 3 || release.downs != 1 || release.release != "failed")
            throw new Exception("Wrong release evidence");
        ExpectEvents(start, 2, step, step);
        onInput = e => { if (e.u.mouse.flags == 2) covered = true; };
        var both = ExpectFailure(gesture, "release", "sample", "covered");
        if (both.moves != 1 || both.downs != 1 || both.release != "failed")
            throw new Exception("Lost primary failure during cleanup");
        ExpectEvents(start, 2);
        rejectMouse = 0;
        covered = false;
        onInput = e => { if (e.u.mouse.flags == start) covered = true; };
        ExpectFailure(gesture, "covers", "down", "covered");
        ExpectEvents(start);
        covered = false;
        onInput = e => { if (e.u.mouse.flags == 4) foreground = new IntPtr(3); };
        var partial = ExpectFailure(gesture, "Completed 1 of 2", "position", "window_changed");
        if (partial.pathIndex != 1 || partial.sampleIndex != 0 || partial.completedPaths != 1 ||
            partial.moves != 3 || partial.downs != 1 || partial.release != "not_attempted")
            throw new Exception("Lost partial path group");
        ExpectEvents(start, 2, step, step, 4);
        Dispatch(look);
        onInput = e => { if (e.u.mouse.flags == step) bounds.top++; };
        ExpectFailure(gesture, "Completed 0 of 2");
        ExpectEvents(start, 2, step, 4);
        Dispatch(look);
        // A gap larger than Int32.MaxValue must still notice a moved window.
        gesture.paths[0].points[1] = json.Deserialize<Sample>(
            @"{""x"":490,""y"":290,""ms"":4294967296}");
        onInput = e => { if (e.u.mouse.flags == 2) bounds.top++; };
        ExpectFailure(gesture, "bounds changed");
        ExpectEvents(start, 2, 4);
        Dispatch(look);
        gesture.reportRelease = true;
        onInput = e => { if (e.u.mouse.flags == 2) CancelInput(); };
        try {
            Dispatch(gesture);
            throw new Exception("Ignored takeover");
        } catch (OperationCanceledException) { }
        ExpectEvents(start, 2, 4);
        if (armed) throw new Exception("Leaked hooks on path takeover");
        stop = new CancellationTokenSource();
        captured = null;
    }
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static int checkCount;
    static Verification Check(Expectation expected, string reason) {
        checkCount++;
        var check = Verify(expected);
        if (check.reason != reason || check.verified != (reason == "matched"))
            throw new Exception("Check " + checkCount + " expected " + reason + " but got " + check.reason);
        var reply = json.Serialize(check);
        var outcome = reason == "matched" ? "confirmed" :
            (reason == "unavailable" || reason == "timeout" || reason == "missing_check") ? "unknown" : "contradicted";
        if (check.outcome != outcome) throw new Exception("Wrong outcome for " + reason);
        if ((check.stage == null) != check.verified || (check.detail == null) != check.verified ||
            (check.baselineStage == null) != (check.baselineDetail == null) || (check.verified && check.baselineStage != null))
            throw new Exception("Wrong diagnostic status at check " + checkCount);
        foreach (var secret in new[] { "Editor", "Search", "Other", "Sensitive", "Private", "cats", "To recipients" })
            if (reply.Contains(secret)) throw new Exception("Exposed a private string");
        return check;
    }
    static void Diagnostic(Verification result, string stage, string detail) {
        if (result.stage != stage || result.detail != detail)
            throw new Exception("Check " + checkCount + " expected " + stage + "/" + detail +
                                " but got " + result.stage + "/" + result.detail);
    }
    static void MissingBaseline(Verification result, string stage) {
        if (result.baselineStage != stage || result.baselineDetail != "missing")
            throw new Exception("Check " + checkCount + " lost the pre-input failure at " + stage);
    }
    static void TestRecipient() {
        captured = new List<Input>();
        var click = new Action { kind = "click", x = 500, y = 300, count = 1, baseline = "same" };
        var expect = new Expectation { focus = "To recipients" };
        var recipient = new AutomationElement { Name = "Private recipient", runtimeId = new[] { 106 } };
        foreground = new IntPtr(1);
        AutomationElement.FocusedElement = new AutomationElement();
        onInput = e => { if (e.u.mouse.flags == 2) AutomationElement.FocusedElement = recipient; };
        Dispatch(click);
        ExpectEvents(0x8001, 2, 4);
        var mismatch = Check(expect, "focus_mismatch");
        Diagnostic(mismatch, "focus_name", "mismatch");
        if (mismatch.sameWindow != true || mismatch.hasKeyboardFocus != true ||
            mismatch.controlTypeId != 50004 || mismatch.focus != "mismatch")
            throw new Exception("Lost recipient focus evidence");
        // The same control can satisfy a role check even when its name differs.
        Check(new Expectation { mode = "same", role = "text_field", editable = true, focused = true }, "matched");
        recipient.Name = AutomationElement.NotSupported;
        Diagnostic(Check(expect, "unavailable"), "focus_name", "unsupported");
        recipient.Name = "To recipients";
        Dispatch(click);
        Check(expect, "matched");
        Dispatch(new Action { kind = "type_text", text = "A" });
        if (captured.Count != 5) throw new Exception("Expected a click then one character");
        AutomationElement.FocusedElement = null;
        Dispatch(click);
        AutomationElement.FocusedElement = recipient;
        var missing = Check(expect, "unavailable");
        Diagnostic(missing, "baseline_window", "missing");
        MissingBaseline(missing, "focused_element");
        AutomationElement.FocusedElement = null;
        var both = Check(expect, "unavailable");
        Diagnostic(both, "focused_element", "missing");
        MissingBaseline(both, "focused_element");
        AutomationElement.FocusedElement = recipient;
        recipient.runtimeId = null;
        Dispatch(click);
        recipient.runtimeId = new[] { 106 };
        MissingBaseline(Check(expect, "unavailable"), "runtime_id");
        captured = null;
    }
    static void TestVerification() {
        var field = AutomationElement.FocusedElement;
        var expected = new Expectation { focus = "Search", value = "cats" };
        Check(new Expectation(), "missing_check");
        Check(new Expectation { window = "Editor", value = "cats" }, "missing_check");
        foreground = IntPtr.Zero;
        Diagnostic(Check(expected, "unavailable"), "foreground", "missing");
        foreground = baseline.foreground;
        AutomationElement.FocusedElement = null;
        Diagnostic(Check(expected, "unavailable"), "focused_element", "missing");
        AutomationElement.FocusedElement = field;
        if (Check(new Expectation { window = "Edit" }, "window_mismatch").window != "mismatch")
            throw new Exception("Accepted a title prefix");
        field.IsPassword = true;
        Check(expected, "password");
        field.IsPassword = new object();
        Diagnostic(Check(expected, "unavailable"), "password", "invalid");
        if (field.reads != 0) throw new Exception("Read a protected field");
        field.IsPassword = false;
        field.IsEnabled = false;
        if (Check(expected, "disabled").enabled != false) throw new Exception("Missing enabled status");
        field.IsEnabled = true;
        var other = new Expectation { window = "Editor", focus = "Other", value = "cats" };
        var result = Check(other, "focus_mismatch");
        if (result.window != "match" || result.focus != "mismatch" || result.value != null ||
            result.hasKeyboardFocus != true || result.enabled != true || result.controlTypeId != 50004 ||
            field.reads != 1) throw new Exception("Wrong focus evidence");
        Console.WriteLine(json.Serialize(Dispatch(new Action { kind = "verify", expect = other })));
        field.Name = "";
        if (Check(expected, "focus_mismatch").focus != "empty") throw new Exception("Missing empty name");
        field.Name = new object();
        if (Check(expected, "unavailable").focus != "unavailable") throw new Exception("Missing name status");
        field.Name = "Search";
        var value = Check(new Expectation { focus = "Search", value = "cat" }, "value_mismatch");
        if (value.focus != "match" || value.value != "mismatch") throw new Exception("Wrong value evidence");
        field.Value = null;
        Diagnostic(Check(expected, "unavailable"), "value", "exception");
        field.Value = new object();
        Diagnostic(Check(expected, "unavailable"), "value", "invalid");
        field.Value = "";
        Check(new Expectation { focus = "Search", value = "" }, "matched");
        field.Value = "cats";
        field.HasKeyboardFocus = false;
        if (Check(expected, "no_keyboard_focus").hasKeyboardFocus != false) throw new Exception("Lost focus");
        field.HasKeyboardFocus = true;
        field.block = new ManualResetEvent(false);
        try {
            Diagnostic(Check(expected, "timeout"), "focus_name", "timeout");
            Diagnostic(Check(expected, "timeout"), "worker", "busy"); // previous UIA worker is still blocked
        } finally { field.block.Set(); }
        checking.Wait();
        field.block = null;
        Check(expected, "matched");
        Check(new Expectation { window = "Editor" }, "matched");
        foreground = new IntPtr(2);
        Check(expected, "window_changed");
        Check(new Expectation { window = "Editor" }, "window_changed"); // unrelated focused window
        field.NativeWindowHandle = 2;
        Check(new Expectation { mode = "same", window = "Editor" }, "window_changed");
        Check(new Expectation { window = "Editor", enabled = true }, "window_changed");
        Check(new Expectation { window = "Editor" }, "matched"); // legacy title allows window change
        foreground = new IntPtr(1);
    }
    static void TestTransitions() {
        captured = new List<Input>();
        var shortcut = new Action { kind = "press_keys", keys = new[] { "Enter" }, baseline = "transition" };
        var type = new Action { kind = "type_text", text = "A" };
        var field = AutomationElement.FocusedElement = new AutomationElement();
        var expected = json.Deserialize<Expectation>(@"{
            ""mode"":""transition"",""application"":""PrivateOverlay"",""role"":""text_field"",
            ""editable"":true,""focused"":true,""enabled"":true,""selected"":false}");
        Check(new Expectation { mode = "transition", role = "text_field" }, "missing_check");
        Check(new Expectation { mode = "observe" }, "missing_check");
        Check(new Expectation { mode = "same" }, "missing_check");
        Check(new Expectation { mode = "transition", application = " " }, "missing_check");
        Check(new Expectation { window = "" }, "missing_check");
        Check(new Expectation { focus = "" }, "missing_check");
        var same = new Action { kind = "press_keys", keys = new[] { "Escape" }, baseline = "same" };
        field.NativeWindowHandle = 0;
        Dispatch(same);
        field.NativeWindowHandle = 1;
        Check(new Expectation { mode = "same", role = "text_field" }, "unavailable");
        field.NativeWindowHandle = 2;
        Dispatch(same);
        field.NativeWindowHandle = 1;
        Check(new Expectation { focus = "Search" }, "window_changed");
        Dispatch(same);
        Check(new Expectation { focus = "Search" }, "matched");
        Dispatch(new Action { kind = "type_text", text = "123456789" });
        Dispatch(shortcut);
        Check(new Expectation { mode = "transition", application = "PrivateEditor" }, "unchanged");
        field.NativeWindowHandle = 0;
        Check(new Expectation { mode = "transition", application = "PrivateEditor" }, "unavailable");
        field.NativeWindowHandle = 1;
        foreground = new IntPtr(2);
        Dispatch(shortcut); // a focused overlay already owns the same control
        foreground = new IntPtr(1);
        Check(new Expectation { mode = "transition", application = "PrivateEditor" }, "unchanged");
        Dispatch(shortcut);
        field.runtimeId = new[] { 102 };
        Check(expected, "application_mismatch"); // a different field alone does not identify the app
        Check(new Expectation { mode = "transition", window = "Editor" }, "matched");
        Check(new Expectation { mode = "same", role = "text_field", value = "cats" }, "matched");
        field.ProcessId = 3;
        Diagnostic(Check(expected, "unavailable"), "application", "exception");
        field.ProcessId = 2;
        field.NativeWindowHandle = 0;
        Check(new Expectation { window = "Editor" }, "unavailable"); // no borrowing background titles
        field.Parent = new AutomationElement();
        var hosted = Check(new Expectation { mode = "same", application = "PrivateOverlay" }, "matched");
        if (hosted.sameWindow != true) throw new Exception("Hosted control lost its window");
        field.Parent = null;
        field.ControlType = ControlType.Button;
        Check(expected, "role_mismatch");
        Check(new Expectation { mode = "transition", application = "PrivateOverlay", editable = true }, "unavailable");
        field.ControlType = new ControlType();
        Check(expected, "unavailable");
        field.ControlType = ControlType.Edit;
        field.ReadOnly = true;
        Check(expected, "editable_mismatch");
        field.ReadOnly = new object();
        Diagnostic(Check(expected, "unavailable"), "editable", "invalid");
        field.ReadOnly = false;
        field.Selected = true;
        Check(expected, "selected_mismatch");
        field.Selected = new object();
        Diagnostic(Check(expected, "unavailable"), "selected", "invalid");
        field.Selected = false;
        field.HasKeyboardFocus = new object();
        Diagnostic(Check(expected, "unavailable"), "keyboard_focus", "invalid");
        field.HasKeyboardFocus = true;
        field.IsEnabled = new object();
        Diagnostic(Check(expected, "unavailable"), "enabled", "invalid");
        field.IsEnabled = true;
        var proof = Check(expected, "matched");
        if (proof.application != "match" || proof.role != "match" || proof.enabled != true ||
            proof.editable != true || proof.selected != false || proof.hasKeyboardFocus != true ||
            proof.password != false || proof.transitioned != true) throw new Exception("Incomplete overlay proof");
        captured.Clear();
        field.runtimeId = new[] { 103 };
        ExpectFailure(type, "after verification");
        Check(expected, "matched");
        field.IsPassword = true;
        ExpectFailure(shortcut, "after verification");
        field.IsPassword = false;
        Check(expected, "matched");
        field.ProcessId = 3;
        ExpectFailure(shortcut, "after verification");
        if (captured.Count != 0) throw new Exception("Sent input after a silent target change");
        field.ProcessId = 2;
        foreground = IntPtr.Zero;
        Check(expected, "matched");
        Dispatch(type);
        if (captured.Count != 2) throw new Exception("Windowless overlay did not receive text");
        field.runtimeId = new[] { 104 };
        Dispatch(shortcut);
        field.runtimeId = new[] { 105 };
        captured.Clear();
        Check(expected, "matched");
        onInput = e => { field.HasKeyboardFocus = false; };
        ExpectFailure(new Action { kind = "type_text", text = "123456789" }, "after verification");
        if (captured.Count != 16) throw new Exception("Missed focus change while typing");
        onInput = null;
        foreground = new IntPtr(1);
        AutomationElement.FocusedElement = null;
        Dispatch(shortcut);
        AutomationElement.FocusedElement = field;
        field.HasKeyboardFocus = true;
        var unknown = Check(expected, "unavailable"); // unknown pre-action identity
        Diagnostic(unknown, "focus_window", "missing");
        MissingBaseline(unknown, "focused_element");
        foreground = new IntPtr(2);
        Check(expected, "unavailable"); // changed HWND unrelated to focused control
        field.NativeWindowHandle = 2;
        Check(expected, "matched");
        Dispatch(type);
        captured = null;
    }
    static bool keyboardField;
    static void Field(Action request, string status, string method = null, string evidence = null) {
        var reply = json.Serialize(Dispatch(request));
        var body = new Dictionary<string, string> { {"status", status} };
        if (method != null) body["method"] = method;
        if (evidence != null) body["evidence"] = evidence;
        if (reply != json.Serialize(new { field = body }))
            throw new Exception("Expected " + json.Serialize(body) + ", got " + reply);
    }
    static void TestFields() {
        titles[2] = "Other";
        captured = new List<Input>();
        foreground = new IntPtr(1);
        AutomationElement.FocusedElement = null;
        var inspect = json.Deserialize<Action>(@"{
            ""kind"":""inspect_field"",""application"":""PrivateEditor"",""window"":""Editor"",
            ""name"":""Search"",""expected_value"":""cats"",""token"":""first""}");
        var write = new Action { kind = "write_field", token = "first", text = "🐾" };
        var branch = editor.child = new AutomationElement { Parent = editor, Name = "Project A", ControlType = ControlType.Document };
        var field = branch.child = new AutomationElement { Parent = branch, HasKeyboardFocus = false };
        var other = branch.sibling = new AutomationElement { Parent = editor, Name = "Other", runtimeId = new[] { 125 } };
        Field(write, "stale");
        Field(inspect, "ready");
        Field(write, "written", "direct");
        if ((string)field.Value != "🐾" || (string)other.Value != "cats" || sets != 1)
            throw new Exception("Wrong direct write");
        Field(write, "stale");
        inspect.expected_value = "🐾";
        write.text = "";
        Field(inspect, "ready");
        Field(write, "written", "direct");
        if ((string)field.Value != "") throw new Exception("Did not clear field");
        inspect.expected_value = "";
        write.text = "private content";

        // Duplicates affect fresh inspection but cannot redirect an existing binding.
        Field(inspect, "ready");
        titles[2] = "Editor";
        Field(write, "written", "direct");
        field.Value = "";
        Field(inspect, "ambiguous");
        titles[2] = "";
        Field(inspect, "ready"); // Untitled windows cannot match.
        titleError = 5;
        Field(write, "written", "direct"); // Unrelated titles need no reread.
        field.Value = "";
        titleError = 0;
        titles[2] = "Other";
        System.Action<System.Action> expectStale = change => {
            Field(inspect, "ready");
            change();
            Field(write, "stale");
        };
        expectStale(() => foreground = new IntPtr(2));
        Field(inspect, "stale");
        foreground = IntPtr.Zero;
        Field(inspect, "stale");
        foreground = new IntPtr(1);
        expectStale(() => editor.runtimeId = new[] { 10 });
        expectStale(() => field.runtimeId = new[] { 99 });
        expectStale(() => field.AutomationId = "replaced");
        expectStale(() => {
            field.Parent = null; // Detached, even with a replacement that reuses the ID.
            branch.child = new AutomationElement { Parent = branch, runtimeId = new[] { 99 }, Value = "" };
        });
        branch.child = field;
        field.Parent = branch;
        expectStale(() => branch.Name = "Project B");
        branch.Name = "Project A";
        expectStale(() => field.NativeWindowHandle = 2);
        field.NativeWindowHandle = 1;
        expectStale(() => field.Name = "Search plus suffix");
        Field(inspect, "not_found");
        field.Name = "Search";
        Field(inspect, "ready");
        field.Value = "manual edit";
        Field(write, "value_mismatch");
        Field(inspect, "value_mismatch");
        field.Value = "";
        expectStale(() => write.token = "other");
        write.token = "first";
        Field(write, "stale");
        expectStale(() => Dispatch(new Action { kind = "look_at_screen" }));

        // Keep traversing after a unique-looking hit. Include protected and
        // disabled duplicates. Reject inaccessible siblings and cutoffs.
        Field(inspect, "ready");
        Dispatch(new Action { kind = "look_at_screen", passive = true });
        other.Name = "Search";
        other.IsEnabled = false;
        other.IsPassword = true;
        Field(write, "written", "direct");
        field.Value = "";
        Field(inspect, "ambiguous");
        other.Name = AutomationElement.NotSupported;
        Field(inspect, "incomplete");
        other.Name = "Other";
        Field(inspect, "ready");
        int count = walks;
        other.sibling = other; // unrelated cycle
        Field(write, "written", "direct");
        if (walks != count) throw new Exception("Searched again on dispatch");
        field.Value = "";
        other.sibling = null;
        enumerated = false;
        Field(inspect, "incomplete");
        enumerated = true;
        Field(inspect, "ready");
        field.IsPassword = true;
        int values = field.values;
        Field(write, "protected");
        Field(inspect, "protected");
        field.IsPassword = AutomationElement.NotSupported;
        Field(inspect, "incomplete");
        if (field.values != values) throw new Exception("Read a protected value");
        field.IsPassword = false;
        Field(inspect, "ready");
        field.ReadOnly = true;
        Field(write, "not_editable");
        field.ReadOnly = false;
        field.IsEnabled = false;
        Field(inspect, "not_editable");
        field.IsEnabled = true;
        field.Offscreen = true;
        Field(inspect, "not_editable");
        field.Offscreen = false;
        var rectangle = field.BoundingRectangle;
        field.BoundingRectangle = new System.Windows.Rect(2000, 0, 20, 20);
        Field(inspect, "not_editable");
        field.BoundingRectangle = rectangle;
        field.hasPattern = false;
        Field(inspect, "not_editable");
        field.hasPattern = true;
        field.Value = null;
        Field(inspect, "incomplete"); // provider exception
        field.Value = "";
        Field(inspect, "ready");
        field.onNextRead = () => stop.Cancel();
        try {
            Field(write, "written", "direct");
            throw new Exception("Did not cancel");
        } catch (OperationCanceledException) { }
        stop = new CancellationTokenSource();
        if (sets != 6) throw new Exception("Unexpected direct write");

        var point = new Action { kind = "inspect_field_at", x = 480, y = 270, token = "first", expected_value = "" };
        var look = new Action { kind = "look_at_screen" };
        frameWindow = IntPtr.Zero;
        Field(point, "stale");
        Dispatch(look);
        Field(point, "not_found");
        AutomationElement.hit = field;
        covered = true;
        Field(point, "incomplete");
        covered = false;
        bounds.left++;
        Field(point, "incomplete");
        Dispatch(look);
        titles[2] = "Editor";
        Field(point, "ambiguous");
        titles[2] = "Other";
        other.Name = "Search";
        Field(point, "ambiguous");
        other.Name = "Other";
        field.NativeWindowHandle = 0;
        Field(point, "ready"); // Hosted field reaches window through parent
        field.Parent = null;
        Field(point, "stale");
        field.Parent = branch;
        field.NativeWindowHandle = 1;
        point.application = "Wrong";
        Field(point, "stale");
        point.application = "PrivateEditor";
        point.window = "Wrong";
        Field(point, "stale");
        point.window = "Editor";
        point.name = "Wrong";
        Field(point, "stale");
        point.name = null;
        Field(point, "ready");
        AutomationElement.hit = other;
        Field(write, "stale");
        AutomationElement.hit = field;
        Field(point, "ready");
        foreground = new IntPtr(2);
        Field(write, "stale");
        foreground = new IntPtr(1);
        AutomationElement.hit = new AutomationElement { ControlType = ControlType.ListItem, Parent = field };
        Field(point, "ready");
        Field(write, "written", "direct");
        if ((string)field.Value != write.text || sets != 7) throw new Exception("Missed hit test");
        field.Value = "";
        Field(inspect, "ready");
        onSet = f => { f.Value = "Unexpected"; };
        Field(write, "uncertain", "direct", "changed");
        Field(write, "stale");
        field.Value = "";
        Field(inspect, "ready");
        onSet = f => { throw new Exception("Sensitive error"); };
        Field(write, "written", "direct");
        field.Value = "";
        Field(inspect, "ready");
        onSet = f => { f.runtimeId = new[] { 103 }; };
        Field(write, "uncertain", "direct");
        if (sets != 10 || captured.Count != 0) throw new Exception("Unexpected retry or keyboard fallback");
        field.Value = "";
        Field(inspect, "ready");
        onSet = f => { f.Value = ""; };
        Field(write, "uncertain", "direct", "unchanged");
        Field(inspect, "ready");
        onSet = f => f.onNextRead = () => { throw new Exception("Missing readback"); };
        Field(write, "written", "direct");
        field.Value = "";
        Field(inspect, "ready");
        onSet = f => {
            f.Value = "";
            f.onNextRead = () => f.Value = write.text;
        };
        Field(write, "written", "direct");
        field.Value = "";
        onSet = null;
        Field(inspect, "ready");
        field.onNextRead = () => field.Value = "late edit";
        Field(write, "value_mismatch");
        if (sets != 13 || (string)field.Value != "late edit") throw new Exception("Lost edit before final comparison");

        field.Value = "";
        Field(inspect, "ready");
        values = field.values;
        field.onNextRead = () => field.IsPassword = true;
        Field(write, "protected");
        if (field.values != values + 1) throw new Exception("Reread a newly protected field");
        field.IsPassword = false;

        Field(inspect, "ready");
        field.onNextRead = () => branch.Name = "Project B";
        Field(write, "stale");
        branch.Name = "Project A";
        if (sets != 13) throw new Exception("Delivered to a document changed during preparation");

        // No atomic compare-and-set in UIA. A mutation inside SetValue
        // remains invisible even with successful readback.
        field.Value = "";
        Field(inspect, "ready");
        beforeSet = () => { field.Value = "edit inside setter"; };
        Field(write, "written", "direct");
        beforeSet = null;
        if ((string)field.Value != write.text) throw new Exception("Expected residual race");
        field.Value = "";
        Field(inspect, "ready");
        write.text = "";
        Field(write, "written");
        if (sets != 14) throw new Exception("Repeated a completed write");

        write.text = "Café";
        other.Name = "Search";
        Field(inspect, "ambiguous");
        inspect.section = "Project A";
        other.Parent = new AutomationElement { Parent = editor, ControlType = ControlType.Menu, Name = AutomationElement.NotSupported };
        Field(inspect, "incomplete");
        other.Parent = editor;
        expectStale(() => branch.Name = "Project B");
        branch.Name = "Project A";
        failWalk = true;
        Field(inspect, "incomplete");
        filtered = new List<AutomationElement> { field, other };
        Field(inspect, "ready");
        Field(write, "written", "direct");
        field.Value = "";
        inspect.section = null;
        Field(inspect, "ambiguous");
        failWalk = false;
        other.Name = "Other";

        AutomationElement.hit = null;
        point.name = "Search";
        Field(point, "stale"); // no independent focus evidence
        field.HasKeyboardFocus = true;
        AutomationElement.FocusedElement = field;
        AutomationElement.hit = new AutomationElement { ControlType = ControlType.Button, Parent = editor };
        Field(point, "not_found"); // positive hit on an occluding button
        AutomationElement.hit = null;
        Field(point, "ready");
        AutomationElement.hit = other;
        Field(write, "stale");
        AutomationElement.hit = null;
        Field(point, "ready");
        Field(write, "written", "direct");
        field.Value = "";

        field.hasPattern = false;
        field.hasText = true;
        field.ReadOnly = true;
        Field(inspect, "not_editable");
        field.ReadOnly = false;
        Field(inspect, "ready");
        AutomationElement.FocusedElement = other;
        Field(write, "not_editable");
        AutomationElement.FocusedElement = field;
        foreach (var unsafeText in new[] { "A\\tB", "A\\u2028B" }) {
            Field(inspect, "ready");
            write.text = unsafeText;
            Field(write, "not_editable");
        }
        write.text = "Café";
        foreach (int key in new[] { 16, 17, 18, 91, 92 }) {
            heldModifier = key;
            Field(inspect, "ready");
            Field(write, "not_editable");
        }
        heldModifier = 0;
        if (captured.Count != 0) throw new Exception("Blind keyboard delivery");
        keyboardField = true;
        System.Action<Input> append = e => {
            if (e.u.key.flags == 4) field.Value = (string)field.Value + (char)e.u.key.scan;
        };
        onInput = append;
        Field(inspect, "ready");
        Field(write, "written", "keyboard");
        if (captured.Count != 8 || (string)field.Value != write.text || sets != 16)
            throw new Exception("Unexpected delivery or retry");
        field.Value = "";
        captured.Clear();
        write.text = "123456789";
        onInput = e => { append(e); AutomationElement.FocusedElement = other; };
        Field(inspect, "ready");
        Field(write, "uncertain", "keyboard", "changed");
        if (captured.Count != 16) throw new Exception("Keyboard fallback continued after focus loss");
        AutomationElement.FocusedElement = field;
        field.Value = "";
        captured.Clear();
        onInput = append;
        Field(inspect, "ready");
        Field(write, "written", "keyboard");
        if (captured.Count != 18) throw new Exception("Keyboard fallback missed a packet");
        onInput = null;
        keyboardField = false;

        captured = null;
    }
    public static void FieldWorkflow() {
        titles[2] = "Other";
        editor.child = AutomationElement.hit = new AutomationElement { Parent = editor, Value = "", HasKeyboardFocus = false };
        Console.WriteLine(json.Serialize(new { ready = true }));
        string line;
        while ((line = Console.ReadLine()) != null) {
            var a = json.Deserialize<Action>(line);
            if (a.kind == "write_field" && sets == 1) foreground = new IntPtr(2);
            var response = Dispatch(a);
            if (sets > 1) throw new Exception("Wrong window write");
            Console.WriteLine(json.Serialize(response));
        }
    }
    public static void Test() {
        var settle = new Action { kind = "waitForUpdate" };
        Dispatch(new Action { kind = "press_keys", keys = new[] { "ctrl", "shift", "left" }, baseline = "same" });
        if (!armed) throw new Exception("Observation stopped before wait");
        captured = new List<Input>();
        Shortcut(new[] { "ctrl", "shift", "=" });
        Shortcut(new[] { "\`" });
        Shortcut(new[] { "menu" });
        Shortcut(new[] { "numpad2" });
        if (captured.Count != 12 || captured[2].u.key.vk != 187 || captured[6].u.key.vk != 192 ||
            captured[8].u.key.vk != 93 || captured[8].u.key.flags != 1 || captured[10].u.key.vk != 98)
            throw new Exception("Wrong shortcut mapping");
        captured = null;
        busyChecks = 2;
        Dispatch(settle);
        if (changed.WaitOne(0)) throw new Exception("Ignored synchronous notification");
        if (armed || busyChecks != -1) throw new Exception("Captured a busy frame");
        TestVerification();
        ExpectFailure(new Action { kind = "press_keys", keys = new[] { "Enter" } }, "after verification");
        Dispatch(new Action { kind = "type_text", text = "🐾" });
        busyChecks = int.MaxValue;
        ExpectFailure(settle, "still busy", "wait", "busy");
        busyChecks = 0;
        Arm();
        Dispatch(settle); // responsive app with no events
        if (armed || busyChecks != -1) throw new Exception("Missing readiness check");
        TestTransitions();
        TestRecipient();
        TestClicks();
        TestStrokes();
        TestPaths();
        TestFields();
        try {
            Dispatch(new Action { kind = "drag", from_x = 480, from_y = 270, x = 10, y = 10 });
        } catch (OperationCanceledException) { Console.WriteLine("stopped"); }
        if (armed) throw new Exception("Leaked hooks on takeover");
        Arm();
        try {
            Dispatch(settle);
            throw new Exception("Wait ignored takeover");
        } catch (OperationCanceledException) { }
        if (armed) throw new Exception("Leaked hooks on cancelled wait");
    }
`)
  expect(fixture).not.toMatch(/DllImport|static extern|CopyFromScreen|GetProcessById/)
  return { source, fixture }
}

const { tempDir } = useTempDirs('tomo-windows-fields-')
test.skipIf(!Bun.which('powershell.exe'))('Windows reader reports structured failures, EOF and cleanup without a monitor or OS input', async () => {
  const { source, fixture } = windowsProvider()
  const loop = source.slice(source.indexOf('    static void ShutdownStatus'), source.indexOf('    static Size screen'))
  const synthetic = fixture.replace('    public static void FieldWorkflow()', `
    static readonly BlockingCollection<string> requests = new BlockingCollection<string>();
    static bool takeover = false;
    static string shortcutTime = null;
    static void MonitorInput() {
        AutomationElement.FocusedElement = null;
        captured = new List<Input>();
        rejectMouse = 4;
        onInput = e => { if (e.u.mouse.flags == 2) covered = true; };
        Console.WriteLine(json.Serialize(new { ready = true }));
    }
    ${loop}
    public static void FieldWorkflow()`)
  expect(synthetic).not.toMatch(/DllImport|static extern|CopyFromScreen|GetProcessById/)
  const desktop = await openNative('windows', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
    Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions,WindowsBase
    [TomoDesktop]::Run()
  `], Buffer.from(synthetic).toString('base64'), () => {})
  const reports: unknown[] = []
  const failures: unknown[] = []
  const releases: string[] = []
  desktop.onNativeFailure?.((command, failure) => failures.push({ command, ...failure }))
  desktop.onDragRelease?.(status => releases.push(status))
  const signal = new AbortController().signal
  const stroke: PointerPath = {
    kind: 'pointer_path', mode: 'drag', paths: [{ points: [{ x: 1, y: 1, ms: 0 }, { x: 2, y: 2, ms: 1 }] }]
  }
  try {
    await desktop.perform({ kind: 'look_at_screen' }, signal)
    await desktop.preflightStrokes!([stroke, stroke], signal)
    await expect(desktop.perform(stroke, signal, 'same', 'first')).rejects.toThrow('Cannot confirm the drawing target.')
    await expect(desktop.perform(stroke, signal)).rejects.toThrow('Windows could not release the mouse.')
    expect(releases).toEqual(['failed'])
    expect(failures).toMatchObject([
      { command: 'pointer_path', stage: 'drawing_target', reason: 'unavailable', activeMatchesFrame: true,
        baselineStage: 'focused_element', baselineDetail: 'missing', focusRoot: 'missing',
        moves: 0, downs: 0, release: 'not_attempted' },
      { command: 'pointer_path', stage: 'sample', reason: 'covered', activeMatchesFrame: true,
        moves: 1, downs: 1, release: 'failed', completedPaths: 0, pathIndex: 0, sampleIndex: 1 }
    ])
    expect(JSON.stringify(failures[1])).not.toContain('focused_element')
  } finally {
    await desktop.close(report => reports.push(report))
  }
  expect(reports).toMatchObject([{
    eofMs: expect.any(Number), cleanupStartMs: expect.any(Number), cleanupEndMs: expect.any(Number),
    exitCode: 0, closeMs: expect.any(Number)
  }])
}, 15_000)

test.skipIf(!Bun.which('powershell.exe'))('scripted model drives the compiled Windows resolver on a synthetic UIA tree', async () => {
  const { fixture } = windowsProvider()
  const bootstrap = `
    $ErrorActionPreference = 'Stop'
    [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
    $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
    Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions,WindowsBase
    [TomoDesktop]::FieldWorkflow()
  `
  await fieldWorkflow(stop => openNative('windows', 'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', bootstrap], Buffer.from(fixture).toString('base64'), stop),
    tempDir(), { x: 480, y: 270 }, { application: 'PrivateEditor', window: 'Editor', name: 'Search' })
}, 35_000)

test.skipIf(!Bun.which('powershell.exe'))('Windows readiness, verification, field inspection and writes, shortcuts, Unicode, pointer paths and takeover', () => {
  const { source, fixture } = windowsProvider()
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    # Compile the shipped helper without invoking it. Run only the fixture below.
    $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
    Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions,UIAutomationClient,UIAutomationTypes,WindowsBase
    [Fixture.TomoDesktop]::Test()
  `], {
    env, windowsHide: true, encoding: 'utf8', timeout: 15_000,
    input: Buffer.from(`${source}\nnamespace Fixture {\n${fixture}\n}`).toString('base64') + '\n'
  })
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  const events = result.stdout.trim().split(/\r?\n/).map(line => line.startsWith('{') ? JSON.parse(line) : line)
  expect(events).toEqual([
    'key 17 0 0', 'key 16 0 0', 'key 37 0 1', 'key 37 0 3', 'key 16 0 2', 'key 17 0 2',
    { verification: {
      verified: false, outcome: 'contradicted', reason: 'focus_mismatch', window: 'match', focus: 'mismatch',
      stage: 'focus_name', detail: 'mismatch', baselineStage: null, baselineDetail: null,
      value: null, enabled: true, hasKeyboardFocus: true, password: false, controlTypeId: 50004,
      sameWindow: null, transitioned: null, application: null, role: null, editable: null, selected: null
    } },
    'key 0 55357 4', 'key 0 55357 6', 'key 0 56382 4', 'key 0 56382 6',
    { released: true, stopToReleaseMs: expect.any(Number) },
    'mouse 32769 32802 32828', 'mouse 2 0 0', 'mouse 4 0 0', 'stopped'
  ])
}, 20_000)
