import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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
test.skipIf(!Bun.which('powershell.exe'))('Windows readiness, verification, shortcuts, Unicode, pointer paths and release on takeover', () => {
  const source = readFileSync(new URL('../src/main/computer/windows.cs', import.meta.url), 'utf8')
  const fixture = source.replace('using System.Windows.Automation;', '')
    .replace(/    delegate IntPtr Hook[\s\S]*?(?=    static Task<Verification> checking)/, `
    static CancellationTokenSource stop = new CancellationTokenSource();
    static readonly AutoResetEvent changed = new AutoResetEvent(false);
    static bool armed;
    static int busyChecks;
    static void Arm() { changed.Reset(); armed = true; }
    static void Disarm() { armed = false; }
    static bool Busy() { return busyChecks-- > 0; }
    static Size screen = new Size(1920, 1080), frameSize = new Size(960, 540);
    static object Capture() { return null; }
    static int GetSystemMetrics(int i) { return i == 0 ? screen.Width : screen.Height; }
    static IntPtr foreground = new IntPtr(1);
    static IntPtr GetForegroundWindow() { return foreground; }
    static WindowRect bounds = new WindowRect { right = 1500, bottom = 900 };
    static bool GetWindowRect(IntPtr window, out WindowRect rect) { rect = bounds; return true; }
    static bool covered;
    static IntPtr WindowFromPoint(Point point) { return covered ? IntPtr.Zero : foreground; }
    static IntPtr GetAncestor(IntPtr window, uint flags) { return window; }
    static int GetWindowText(IntPtr window, StringBuilder text, int size) {
        var title = "Editor";
        return text.Append(title, 0, Math.Min(title.Length, size - 1)).Length;
    }
    static string ApplicationName(int processId) {
        if (processId == 3) throw new Exception("Sensitive process message");
        return processId == 2 ? "PrivateOverlay" : "PrivateEditor";
    }
    class ValuePattern { public const int ValueProperty = 1, IsReadOnlyProperty = 4; }
    class SelectionItemPattern { public const int IsSelectedProperty = 5; }
    class ControlType {
        public int Id = 50004;
        public static ControlType Edit = new ControlType(), Button = new ControlType(), CheckBox = new ControlType(),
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
        public AutomationElement GetParent(AutomationElement node) { return node.Parent ?? AutomationElement.RootElement; }
    }
    class AutomationElement {
        public const int IsPasswordProperty = 2, NameProperty = 3, IsEnabledProperty = 6, HasKeyboardFocusProperty = 7;
        public static readonly object NotSupported = new object();
        public static AutomationElement FocusedElement = new AutomationElement(), RootElement = new AutomationElement();
        public AutomationElement Current { get { return this; } }
        public AutomationElement Parent;
        public int NativeWindowHandle = 1, ProcessId = 1;
        public int[] runtimeId = new[] { 101 };
        public int[] GetRuntimeId() { return runtimeId; }
        public object IsEnabled = true, HasKeyboardFocus = true, ReadOnly = false, Selected = false;
        public object IsPassword = false, Name = "Search", Value = "cats";
        public ControlType ControlType = ControlType.Edit;
        public int reads;
        public ManualResetEvent block;
        public object GetCurrentPropertyValue(int property, bool exact) {
            if (!exact) throw new Exception("Requested default values");
            if (property == IsPasswordProperty) return IsPassword;
            if (property == IsEnabledProperty) return IsEnabled;
            if (property == HasKeyboardFocusProperty) return HasKeyboardFocus;
            if (property == ValuePattern.IsReadOnlyProperty) return ReadOnly;
            if (property == SelectionItemPattern.IsSelectedProperty) return Selected;
            reads++;
            if (block != null) block.WaitOne();
            if (property == NameProperty) return Name;
            if (Value == null) throw new Exception("Sensitive provider message");
            return Value;
        }
    }
    static List<Input> captured;
    static System.Action<Input> onInput;
    static int SendInput(int count, Input[] events, int size) {
        if (!armed) throw new Exception("Observation started too late");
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
    static void ExpectFailure(Action action, string reason) {
        try {
            Dispatch(action);
            throw new Exception("Expected a path error");
        } catch (Exception e) { if (!e.Message.Contains(reason)) throw; }
        if (armed) throw new Exception("Hooks still active after a path failure");
    }
    static void TestPaths() {
        captured = new List<Input>();
        var look = new Action { kind = "look_at_screen" };
        Dispatch(look);
        var gesture = new JavaScriptSerializer().Deserialize<Action>(@"{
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

        onInput = e => { if (e.u.mouse.flags == start) covered = true; };
        ExpectFailure(gesture, "covers");
        ExpectEvents(start);
        covered = false;
        onInput = e => { if (e.u.mouse.flags == 4) foreground = new IntPtr(3); };
        ExpectFailure(gesture, "Completed 1 of 2");
        ExpectEvents(start, 2, step, step, 4);
        Dispatch(look);
        onInput = e => { if (e.u.mouse.flags == step) bounds.top++; };
        ExpectFailure(gesture, "Completed 0 of 2");
        ExpectEvents(start, 2, step, 4);
        Dispatch(look);
        // A gap larger than Int32.MaxValue must still notice a moved window.
        gesture.paths[0].points[1] = new JavaScriptSerializer().Deserialize<Sample>(
            @"{""x"":490,""y"":290,""ms"":4294967296}");
        onInput = e => { if (e.u.mouse.flags == 2) bounds.top++; };
        ExpectFailure(gesture, "bounds changed");
        ExpectEvents(start, 2, 4);
        Dispatch(look);
        onInput = e => { if (e.u.mouse.flags == 2) stop.Cancel(); };
        try {
            Dispatch(gesture);
            throw new Exception("Ignored takeover");
        } catch (OperationCanceledException) { }
        ExpectEvents(start, 2, 4);
        if (armed) throw new Exception("Leaked hooks on path takeover");
        stop = new CancellationTokenSource();
        captured = null;
    }
    static int checkCount;
    static Verification Check(Expectation expected, string reason) {
        checkCount++;
        var check = Verify(expected);
        if (check.reason != reason || check.verified != (reason == "matched"))
            throw new Exception("Check " + checkCount + " expected " + reason + " but got " + check.reason);
        var json = new JavaScriptSerializer().Serialize(check);
        var outcome = reason == "matched" ? "confirmed" :
            (reason == "unavailable" || reason == "timeout" || reason == "missing_check") ? "unknown" : "contradicted";
        if (check.outcome != outcome) throw new Exception("Wrong outcome for " + reason);
        if ((check.stage == null) != check.verified || (check.detail == null) != check.verified ||
            (check.baselineStage == null) != (check.baselineDetail == null) || (check.verified && check.baselineStage != null))
            throw new Exception("Wrong diagnostic status at check " + checkCount);
        foreach (var secret in new[] { "Editor", "Search", "Other", "Sensitive", "Private", "cats", "To recipients" })
            if (json.Contains(secret)) throw new Exception("Exposed a private string");
        return check;
    }
    static void Diagnostic(Verification result, string stage, string detail) {
        if (result.stage != stage || result.detail != detail)
            throw new Exception("Check " + checkCount + " expected " + stage + "/" + detail +
                                " but got " + result.stage + "/" + result.detail);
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
        if (missing.baselineStage != "focused_element" || missing.baselineDetail != "missing")
            throw new Exception("Lost pre-click failure");
        AutomationElement.FocusedElement = null;
        var both = Check(expect, "unavailable");
        Diagnostic(both, "focused_element", "missing");
        if (both.baselineStage != "focused_element" || both.baselineDetail != "missing")
            throw new Exception("Post-click lookup obscured the pre-click failure");
        AutomationElement.FocusedElement = recipient;
        recipient.runtimeId = null;
        Dispatch(click);
        recipient.runtimeId = new[] { 106 };
        missing = Check(expect, "unavailable");
        if (missing.baselineStage != "runtime_id" || missing.baselineDetail != "missing")
            throw new Exception("Lost pre-click runtime id failure");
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
        Console.WriteLine(new JavaScriptSerializer().Serialize(Dispatch(new Action { kind = "verify", expect = other })));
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
        var expected = new JavaScriptSerializer().Deserialize<Expectation>(@"{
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
        if (unknown.baselineStage != "focused_element" || unknown.baselineDetail != "missing")
            throw new Exception("Lost transition baseline failure");
        foreground = new IntPtr(2);
        Check(expected, "unavailable"); // changed HWND unrelated to focused control
        field.NativeWindowHandle = 2;
        Check(expected, "matched");
        Dispatch(type);
        captured = null;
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
        try {
            Dispatch(new Action { kind = "press_keys", keys = new[] { "Enter" } });
            throw new Exception("Entered dialog");
        } catch (Exception e) { if (!e.Message.Contains("after verification")) throw; }
        if (armed) throw new Exception("Leaked hooks on failed input");
        Dispatch(new Action { kind = "type_text", text = "🐾" });
        busyChecks = int.MaxValue;
        try {
            Dispatch(settle);
            throw new Exception("Continued through busy timeout");
        } catch (Exception e) { if (!e.Message.Contains("still busy")) throw; }
        if (armed) throw new Exception("Leaked hooks on timeout");
        busyChecks = 0;
        Arm();
        Dispatch(settle); // responsive app with no events
        if (armed || busyChecks != -1) throw new Exception("Missing readiness check");
        TestTransitions();
        TestRecipient();
        TestPaths();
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
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    # Compile the shipped helper without invoking it. Run only the fixture below.
    $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
    Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions,UIAutomationClient,UIAutomationTypes,WindowsBase
    [Fixture.TomoDesktop]::Test()
  `], {
    env, encoding: 'utf8', timeout: 15_000,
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
    'mouse 32769 32802 32828', 'mouse 2 0 0', 'mouse 4 0 0', 'stopped'
  ])
}, 20_000)
