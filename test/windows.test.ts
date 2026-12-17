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
    class ValuePattern { public const int ValueProperty = 1; }
    class ControlType { public int Id = 50004; }
    class AutomationElement {
        public const int IsPasswordProperty = 2, NameProperty = 3;
        public static AutomationElement FocusedElement = new AutomationElement();
        public AutomationElement Current { get { return this; } }
        public bool IsEnabled = true, HasKeyboardFocus = true;
        public object IsPassword = false, Name = "Search", Value = "cats";
        public ControlType ControlType = new ControlType();
        public int reads;
        public ManualResetEvent block;
        public object GetCurrentPropertyValue(int property, bool exact) {
            if (property == IsPasswordProperty) return IsPassword;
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
    static Verification Check(Expectation expected, string reason) {
        var check = Verify(expected);
        if (check.reason != reason || check.verified != (reason == "matched"))
            throw new Exception("Expected " + reason + " but got " + check.reason);
        var json = new JavaScriptSerializer().Serialize(check);
        foreach (var secret in new[] { "Editor", "Search", "Other", "cat", "Sensitive" })
            if (json.Contains(secret)) throw new Exception("Exposed a private string");
        return check;
    }
    static void TestVerification() {
        var field = AutomationElement.FocusedElement;
        var expected = new Expectation { focus = "Search", value = "cats" };
        Check(new Expectation(), "missing_check");
        Check(new Expectation { window = "Editor", value = "cats" }, "missing_check");
        foreground = IntPtr.Zero;
        Check(expected, "unavailable");
        foreground = inputWindow;
        AutomationElement.FocusedElement = null;
        Check(expected, "unavailable");
        AutomationElement.FocusedElement = field;
        if (Check(new Expectation { window = "Edit" }, "window_mismatch").window != "mismatch")
            throw new Exception("Accepted a title prefix");
        field.IsPassword = true;
        Check(expected, "password");
        field.IsPassword = new object();
        Check(expected, "unavailable");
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
        Check(expected, "unavailable");
        field.Value = new object();
        Check(expected, "unavailable");
        field.Value = "";
        Check(new Expectation { focus = "Search", value = "" }, "matched");
        field.Value = "cats";
        field.HasKeyboardFocus = false;
        if (Check(expected, "no_keyboard_focus").hasKeyboardFocus != false) throw new Exception("Lost focus");
        field.HasKeyboardFocus = true;
        field.block = new ManualResetEvent(false);
        try {
            Check(expected, "timeout");
            Check(expected, "timeout"); // previous UIA worker is still blocked
        } finally { field.block.Set(); }
        checking.Wait();
        field.block = null;
        Check(expected, "matched");
        Check(new Expectation { window = "Editor" }, "matched");
        foreground = new IntPtr(2);
        Check(expected, "window_changed");
    }
    public static void Test() {
        var settle = new Action { kind = "waitForUpdate" };
        Dispatch(new Action { kind = "press_keys", keys = new[] { "ctrl", "shift", "left" } });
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
        } catch (Exception e) { if (!e.Message.StartsWith("Window changed")) throw; }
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
  expect(fixture).not.toMatch(/DllImport|static extern|CopyFromScreen/)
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
      verified: false, reason: 'focus_mismatch', window: 'match', focus: 'mismatch',
      value: null, enabled: true, hasKeyboardFocus: true, controlTypeId: 50004
    } },
    'key 0 55357 4', 'key 0 55357 6', 'key 0 56382 4', 'key 0 56382 6',
    'mouse 32769 32802 32828', 'mouse 2 0 0', 'mouse 4 0 0', 'stopped'
  ])
}, 20_000)
