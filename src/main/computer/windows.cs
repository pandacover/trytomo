// Compiled by Windows PowerShell (C# 5). One process per attempt.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

public static class TomoDesktop
{
    public class Action
    {
        public string kind, text, button, direction, mode;
        public string[] keys;
        public int x, y, from_x, from_y, amount, count;
        public Expectation expect;
        public PointerPath[] paths;
    }

    public class PointerPath { public Sample[] points; }
    public class Sample { public int x, y; public long ms; }

    public class Expectation
    {
        public string window, focus, value;
    }

    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int x, y, data; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public int type; public Union u; }
    [StructLayout(LayoutKind.Sequential)] struct WindowRect { public int left, top, right, bottom; }

    delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Hook hook, IntPtr module, int thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out WindowRect bounds);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern int SendInput(int count, Input[] events, int size);

    delegate void WinEvent(IntPtr hook, uint id, IntPtr window, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint from, uint to, IntPtr module, WinEvent callback,
        uint process, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
    [StructLayout(LayoutKind.Sequential)] struct CursorInfo { public int size, flags; public IntPtr handle; public Point point; }
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CursorInfo info);

    static readonly CancellationTokenSource stop = new CancellationTokenSource();
    static readonly BlockingCollection<string> requests = new BlockingCollection<string>();
    static volatile bool takeover;

    // Only inspect the injected-event flags. Never read key values or intercept user input.
    static Hook Watch(int flagsOffset, int injected)
    {
        return (code, message, data) => {
            if (code >= 0 && (Marshal.ReadInt32(data, flagsOffset) & injected) == 0) {
                takeover = true;
                stop.Cancel();
            }
            return CallNextHookEx(IntPtr.Zero, code, message, data);
        };
    }

    static void MonitorInput()
    {
        // Out-of-context WinEvents require a message loop. Install and remove
        // the temporary hooks on this thread, keeping waits on the worker.
        monitor = new Control();
        monitor.CreateControl();
        var keyboard = Watch(8, 0x10); // KBDLLHOOKSTRUCT.flags
        var mouse = Watch(12, 1);     // MSLLHOOKSTRUCT.flags
        var module = GetModuleHandle(null);
        if (SetWindowsHookEx(13, keyboard, module, 0) == IntPtr.Zero ||
            SetWindowsHookEx(14, mouse, module, 0) == IntPtr.Zero) {
            Console.WriteLine("{\"error\":\"Windows input monitoring unavailable.\"}");
            stop.Cancel();
            return;
        }
        Console.WriteLine("{\"ready\":true}");
        Application.Run();
        GC.KeepAlive(keyboard);
        GC.KeepAlive(mouse);
    }

    static Control monitor;
    static IntPtr foregroundHook, objectHook;
    static readonly AutoResetEvent changed = new AutoResetEvent(false);
    static readonly WinEvent onChange = (hook, id, window, obj, child, thread, time) => {
        if (id == 3 || (window != IntPtr.Zero && GetAncestor(window, 2) == GetForegroundWindow()))
            changed.Set();
    };
    static void Arm()
    {
        monitor.Invoke(new System.Action(() => {
            changed.Reset();
            // EVENT_SYSTEM_FOREGROUND, then object changes from SHOW through
            // CONTENTSCROLLED. Ignore our process. Only a wakeup crosses threads.
            foregroundHook = SetWinEventHook(3, 3, IntPtr.Zero, onChange, 0, 0, 2);
            objectHook = SetWinEventHook(0x8002, 0x8015, IntPtr.Zero, onChange, 0, 0, 2);
        }));
    }
    static void Disarm()
    {
        if (foregroundHook == IntPtr.Zero && objectHook == IntPtr.Zero) return;
        monitor.Invoke(new System.Action(() => {
            if (foregroundHook != IntPtr.Zero) UnhookWinEvent(foregroundHook);
            if (objectHook != IntPtr.Zero) UnhookWinEvent(objectHook);
            foregroundHook = objectHook = IntPtr.Zero;
        }));
    }
    static bool Busy()
    {
        var window = GetForegroundWindow();
        if (window == IntPtr.Zero || !IsWindowEnabled(window) || IsHungAppWindow(window)) return true;
        var cursor = new CursorInfo { size = Marshal.SizeOf(typeof(CursorInfo)) };
        return GetCursorInfo(ref cursor) && cursor.flags == 1 &&
            (cursor.handle == Cursors.WaitCursor.Handle || cursor.handle == Cursors.AppStarting.Handle);
    }

    // Closing stdin is Stop, even during a long operation.
    static void ReadRequests()
    {
        try {
            string line;
            while ((line = Console.ReadLine()) != null) requests.Add(line);
        } catch (IOException) {
        } finally { stop.Cancel(); }
    }

    public static void Run()
    {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new Exception("Per-monitor DPI awareness unavailable.");
        var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        new Thread(ReadRequests) { IsBackground = true }.Start();
        new Thread(MonitorInput) { IsBackground = true }.Start();
        try {
            foreach (string line in requests.GetConsumingEnumerable(stop.Token)) {
                try {
                    var action = json.Deserialize<Action>(line);
                    object response = Dispatch(action);
                    stop.Token.ThrowIfCancellationRequested();
                    Console.WriteLine(json.Serialize(response));
                } catch (OperationCanceledException) { break; }
                catch (Exception e) { Console.WriteLine(json.Serialize(new { error = e.Message })); }
            }
        } catch (OperationCanceledException) { }
        finally { Disarm(); }
        if (takeover) Console.WriteLine("{\"takeover\":true}");
    }

    static Size screen, frameSize;
    static object Capture()
    {
        screen = new Size(GetSystemMetrics(0), GetSystemMetrics(1)); // primary display
        double scale = Math.Min(1, Math.Min(1440.0 / screen.Width, 1080.0 / screen.Height));
        frameSize = new Size((int)Math.Round(screen.Width * scale), (int)Math.Round(screen.Height * scale));
        using (var full = new Bitmap(screen.Width, screen.Height))
        using (var stream = new MemoryStream()) {
            using (var g = Graphics.FromImage(full)) g.CopyFromScreen(0, 0, 0, 0, screen);
            using (var frame = new Bitmap(full, frameSize)) frame.Save(stream, ImageFormat.Jpeg);
            return new { width = frameSize.Width, height = frameSize.Height, mimeType = "image/jpeg",
                         data = Convert.ToBase64String(stream.ToArray()) };
        }
    }

    // UI Automation may block in another app. Use one bounded MTA worker and
    // keep observed titles, control names and values inside this process.
    static Task<Verification> checking;
    static IntPtr inputWindow, verifiedWindow;
    static IntPtr frameWindow;
    static WindowRect frameBounds;

    static object Dispatch(Action action)
    {
        if (action.kind == "waitForUpdate") {
            try { WaitForUpdate(); }
            finally { Disarm(); }
            return new { settled = true };
        }
        Disarm();
        if (action.kind == "verify") return new { verification = Verify(action.expect) };
        if (action.kind == "look_at_screen") return new { frame = Perform(action) };
        try {
            Arm();
            return new { frame = Perform(action) };
        } catch { Disarm(); throw; }
    }

    // A focus/change notification can precede painting. Wait for quiet, then
    // check readiness separately. Some apps never send accessibility events.
    static void WaitForUpdate()
    {
        var clock = Stopwatch.StartNew();
        var handles = new WaitHandle[] { changed, stop.Token.WaitHandle };
        int wait = 250;
        while (true) {
            int remaining = Math.Max(0, 1000 - (int)clock.ElapsedMilliseconds);
            int index = WaitHandle.WaitAny(handles, Math.Min(wait, remaining));
            stop.Token.ThrowIfCancellationRequested();
            if (index == 0 && clock.ElapsedMilliseconds < 1000) {
                wait = 32;
                continue;
            }
            if (!Busy()) return;
            if (clock.ElapsedMilliseconds >= 1000)
                throw new Exception("Input sent. The foreground app is still busy. Check the screen before continuing.");
            wait = 32;
        }
    }

    // Only fixed comparison outcomes and UIA metadata cross the helper boundary.
    class Verification
    {
        public string reason = "unavailable", window, focus, value;
        public bool? enabled, hasKeyboardFocus;
        public int? controlTypeId;
        public bool verified { get { return reason == "matched"; } }

        public Verification Result(string outcome)
        {
            reason = outcome;
            return this;
        }
    }

    static string Compare(string expected, object observed)
    {
        var text = observed as string;
        if (text == null) return "unavailable";
        if (text == expected) return "match";
        return text.Length == 0 ? "empty" : "mismatch";
    }

    static Verification Inspect(IntPtr window, Expectation expect)
    {
        var check = new Verification();
        try {
            if (expect.window != null) {
                // Leave room for one extra character to reject a matching prefix.
                var title = new StringBuilder(expect.window.Length + 2);
                check.window = GetWindowText(window, title, title.Capacity) == 0
                    ? "unavailable" : Compare(expect.window, title.ToString());
                if (check.window == "unavailable") return check;
                if (check.window != "match") return check.Result("window_mismatch");
            }
            var field = AutomationElement.FocusedElement;
            if (field == null) return check;
            check.enabled = field.Current.IsEnabled;
            if (check.enabled == false) return check.Result("disabled");
            var password = field.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true);
            if (true.Equals(password)) return check.Result("password");
            if (!false.Equals(password)) return check;
            if (expect.focus != null) {
                check.focus = "unavailable";
                check.focus = Compare(expect.focus, field.GetCurrentPropertyValue(AutomationElement.NameProperty, true));
                if (check.focus != "match")
                    return DescribeMismatch(check, field, check.focus == "unavailable" ? "unavailable" : "focus_mismatch");
            }
            if (expect.value != null) {
                check.value = "unavailable";
                check.value = Compare(expect.value, field.GetCurrentPropertyValue(ValuePattern.ValueProperty, true));
                if (check.value != "match")
                    return DescribeMismatch(check, field, check.value == "unavailable" ? "unavailable" : "value_mismatch");
            }
            check.hasKeyboardFocus = field.Current.HasKeyboardFocus;
            return check.Result(check.hasKeyboardFocus == true ? "matched" : "no_keyboard_focus");
        } catch (Exception) { return check; }
    }

    // A caret can be visible even when the accessible name doesn't match.
    // Read extra metadata only after a failed comparison, never to decide a match.
    static Verification DescribeMismatch(Verification check, AutomationElement field, string reason)
    {
        try { check.hasKeyboardFocus = field.Current.HasKeyboardFocus; } catch (Exception) { }
        try { check.controlTypeId = field.Current.ControlType.Id; } catch (Exception) { }
        return check.Result(reason);
    }

    static Verification Verify(Expectation expect)
    {
        var window = GetForegroundWindow();
        if (expect == null || (expect.focus == null && (expect.window == null || expect.value != null)))
            return new Verification { reason = "missing_check" };
        if (window == IntPtr.Zero) return new Verification { window = "unavailable" };
        if (checking != null && !checking.IsCompleted) return new Verification { reason = "timeout" };
        if (expect.window == null && window != inputWindow) return new Verification { reason = "window_changed" };
        checking = Task.Run(() => Inspect(window, expect));
        if (!checking.Wait(1500, stop.Token)) return new Verification { reason = "timeout" };
        var check = checking.Result;
        if (!check.verified) return check;
        if (window != GetForegroundWindow()) return check.Result("window_changed");
        verifiedWindow = window;
        return check;
    }

    static Input Mouse(uint flags, int data = 0)
    {
        var input = new Input();
        input.u.mouse.flags = flags;
        input.u.mouse.data = data;
        return input;
    }

    static Input Move(int x, int y)
    {
        if (x < 0 || y < 0 || x >= frameSize.Width || y >= frameSize.Height ||
            screen.Width != GetSystemMetrics(0) || screen.Height != GetSystemMetrics(1))
            throw new Exception("Point outside the current display. Look at the screen again.");
        // MOUSEEVENTF_ABSOLUTE maps the primary display to [0,65536).
        var input = Mouse(0x8001);
        input.u.mouse.x = (int)((x + 0.5) * 65536 / frameSize.Width);
        input.u.mouse.y = (int)((y + 0.5) * 65536 / frameSize.Height);
        return input;
    }

    static Input Key(ushort vk, ushort scan, uint flags)
    {
        var input = new Input { type = 1 };
        input.u.key = new KeyInput { vk = vk, scan = scan, flags = flags };
        return input;
    }

    static int Inject(Input[] events)
    {
        return SendInput(events.Length, events, Marshal.SizeOf(typeof(Input)));
    }

    // A chord is a single SendInput with releases in reverse order. On partial
    // delivery send only the missing releases, never repeat a press.
    static void Send(params Input[] events)
    {
        stop.Token.ThrowIfCancellationRequested();
        int sent = Inject(events);
        if (sent == events.Length) return;
        int held = Math.Min(sent, events.Length - sent);
        if (events[0].type == 1 && events[0].u.key.flags == 4) {
            // Unicode packets use adjacent down/up pairs instead of a chord.
            if (sent % 2 == 1) Inject(new[] { events[sent] });
        } else if (held > 0) {
            var releases = new Input[held];
            Array.Copy(events, events.Length - held, releases, 0, held);
            Inject(releases);
        }
        throw new Exception("Windows rejected some input. Check the app before continuing.");
    }

    static readonly Dictionary<string, Keys> aliases = new Dictionary<string, Keys>(StringComparer.OrdinalIgnoreCase) {
        {"ctrl", Keys.ControlKey}, {"control", Keys.ControlKey}, {"shift", Keys.ShiftKey}, {"alt", Keys.Menu},
        {"win", Keys.LWin}, {"windows", Keys.LWin}, {"meta", Keys.LWin}, {"esc", Keys.Escape}, {"del", Keys.Delete},
        {"backspace", Keys.Back}, {"arrowleft", Keys.Left}, {"arrowright", Keys.Right}, {"arrowup", Keys.Up},
        {"arrowdown", Keys.Down}, {"+", Keys.Oemplus}, {"=", Keys.Oemplus}, {"-", Keys.OemMinus},
        {"/", Keys.OemQuestion}, {".", Keys.OemPeriod}, {",", Keys.Oemcomma}, {"[", Keys.OemOpenBrackets},
        {"]", Keys.OemCloseBrackets}, {"\\", Keys.OemPipe}, {";", Keys.OemSemicolon}, {"'", Keys.OemQuotes},
        {"`", Keys.Oemtilde}, {"menu", Keys.Apps}
    };

    static void Shortcut(string[] keys)
    {
        var events = new Input[keys.Length * 2];
        for (int i = 0; i < keys.Length; i++) {
            string name = keys[i].Trim();
            if (name.Length == 1 && char.IsDigit(name[0])) name = "D" + name;
            Keys key;
            if (!aliases.TryGetValue(name, out key) && (name.Length == 0 || !char.IsLetter(name[0]) ||
                name.Contains(",") || !Enum.TryParse(name, true, out key) || key == Keys.None || (int)key > 255))
                throw new Exception("Unknown shortcut key.");
            ushort vk = (ushort)key;
            uint flags = (vk >= 33 && vk <= 40) || vk == 45 || vk == 46 || (vk >= 91 && vk <= 93) || vk == 44 || vk == 144 ? 1u : 0u;
            events[i] = Key(vk, 0, flags);
            events[events.Length - 1 - i] = Key(vk, 0, flags | 2);
        }
        Send(events);
    }

    static void TypeText(string text)
    {
        var window = GetForegroundWindow();
        text = text.Replace("\r\n", "\n").Replace('\r', '\n');
        for (int i = 0; i < text.Length;) {
            if (window == IntPtr.Zero || GetForegroundWindow() != window)
                throw new Exception("Focus changed. Check for partial text.");
            char c = text[i];
            if (c == '\n' || c == '\t') {
                Shortcut(new[] { c == '\n' ? "Enter" : "Tab" });
                i++;
            } else {
                int start = i;
                while (i < text.Length && i - start < 8 && text[i] != '\n' && text[i] != '\t')
                    i += char.IsSurrogatePair(text, i) ? 2 : 1;
                var events = new Input[2 * (i - start)];
                for (int j = start; j < i; j++) {
                    events[2 * (j - start)] = Key(0, text[j], 4);
                    events[2 * (j - start) + 1] = Key(0, text[j], 6);
                }
                Send(events);
            }
            Thread.Sleep(4);
        }
    }

    static Point NativePoint(Input move)
    {
        return new Point(move.u.mouse.x * screen.Width / 65536, move.u.mouse.y * screen.Height / 65536);
    }

    static void CheckPathWindow(Input move, bool drag)
    {
        stop.Token.ThrowIfCancellationRequested();
        WindowRect bounds;
        if (frameWindow == IntPtr.Zero || frameWindow != GetForegroundWindow() ||
            !GetWindowRect(frameWindow, out bounds) || !bounds.Equals(frameBounds))
            throw new Exception("The foreground window or its bounds changed since the screenshot.");
        if (drag && GetAncestor(WindowFromPoint(NativePoint(move)), 2) != frameWindow)
            throw new Exception("Another window covers the drag path.");
    }

    static void FollowPaths(Action action)
    {
        bool drag = action.mode == "drag";
        if (!drag && action.mode != "move") throw new Exception("Unknown pointer path mode.");
        int completed = 0;
        try {
            // Validate the whole group before sending any input. Hover paths
            // can reach a submenu outside the original window.
            foreach (var path in action.paths) {
                foreach (var sample in path.points) {
                    var p = NativePoint(Move(sample.x, sample.y));
                    if (drag && (p.X < frameBounds.left || p.X >= frameBounds.right ||
                                 p.Y < frameBounds.top || p.Y >= frameBounds.bottom))
                        throw new Exception("Drag path outside the foreground window.");
                }
            }
            foreach (var path in action.paths) {
                var start = Move(path.points[0].x, path.points[0].y);
                CheckPathWindow(start, drag);
                Send(start);
                if (drag) {
                    CheckPathWindow(start, true);
                    Send(Mouse(2));
                }
                try {
                    // Each deadline is relative to the first point. Windows
                    // timer jitter must not accumulate over a long stroke.
                    var clock = Stopwatch.StartNew();
                    for (int i = 1; i < path.points.Length; i++) {
                        var sample = path.points[i];
                        // Check the held position even between widely spaced samples.
                        long wait;
                        while ((wait = sample.ms - clock.ElapsedMilliseconds) > 0) {
                            if (stop.Token.WaitHandle.WaitOne((int)Math.Min(wait, 50)))
                                stop.Token.ThrowIfCancellationRequested();
                            if (wait > 50) {
                                var previous = path.points[i - 1];
                                CheckPathWindow(Move(previous.x, previous.y), drag);
                            }
                        }
                        var move = Move(sample.x, sample.y);
                        CheckPathWindow(move, drag);
                        move.u.mouse.flags |= 0x2000; // MOUSEEVENTF_MOVE_NOCOALESCE preserves corners
                        Send(move);
                    }
                } finally {
                    if (drag && Inject(new[] { Mouse(4) }) != 1)
                        throw new Exception("Windows could not release the mouse.");
                }
                completed++;
            }
        } catch (OperationCanceledException) { throw; }
        catch (Exception e) {
            throw new Exception(e.Message + " Completed " + completed + " of " + action.paths.Length +
                " paths. Check for partial movement before continuing.");
        }
    }

    static object Perform(Action a)
    {
        stop.Token.ThrowIfCancellationRequested();
        var previous = verifiedWindow;
        verifiedWindow = IntPtr.Zero;
        if (a.kind == "look_at_screen") {
            frameWindow = GetForegroundWindow();
            if (!GetWindowRect(frameWindow, out frameBounds)) frameWindow = IntPtr.Zero;
            return Capture();
        }
        inputWindow = GetForegroundWindow();
        if (previous != IntPtr.Zero && previous != inputWindow)
            throw new Exception("Window changed after verification. Check the screen before continuing.");
        switch (a.kind) {
            case "press_keys": Shortcut(a.keys); break;
            case "type_text": TypeText(a.text); break;
            case "move_mouse": Send(Move(a.x, a.y)); break;
            case "pointer_path": FollowPaths(a); break;
            case "click":
                Send(Move(a.x, a.y));
                uint down = a.button == "right" ? 8u : a.button == "middle" ? 32u : 2u;
                for (int i = 0; i < a.count; i++) Send(Mouse(down), Mouse(down * 2));
                break;
            case "scroll":
                Send(Move(a.x, a.y));
                bool horizontal = a.direction == "left" || a.direction == "right";
                int sign = a.direction == "up" || a.direction == "right" ? 1 : -1;
                Send(Mouse(horizontal ? 0x1000u : 0x800u, sign * a.amount * 120));
                break;
            case "drag":
                Move(a.x, a.y); // validate both endpoints before pressing
                Send(Move(a.from_x, a.from_y));
                Send(Mouse(2));
                try {
                    for (int i = 1; i <= 24; i++) {
                        Thread.Sleep(10);
                        Send(Move(a.from_x + (a.x - a.from_x) * i / 24, a.from_y + (a.y - a.from_y) * i / 24));
                    }
                } finally {
                    if (Inject(new[] { Mouse(4) }) != 1) throw new Exception("Windows could not release the mouse.");
                }
                break;
            default: throw new Exception("Unknown action.");
        }
        return null;
    }
}
