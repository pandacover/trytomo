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
        public string application, window, name, section, expected_value, token;
        public string[] keys;
        public int x, y, from_x, from_y, amount, count;
        public Expectation expect;
        public string baseline, stroke;
        public PointerPath[] paths;
        public bool reportRelease, checkClicks, passive;
    }

    public class PointerPath { public Sample[] points; }
    public class Sample { public int x, y; public long ms; }

    public class Expectation
    {
        public string mode, application, window, role, focus, value;
        public bool? editable, focused, selected, enabled;

        public bool Legacy {
            get {
                return mode == null && application == null && role == null && editable == null &&
                    focused == null && selected == null && enabled == null;
            }
        }
    }

    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int x, y, data; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public int type; public Union u; }
    [StructLayout(LayoutKind.Sequential)] struct WindowRect { public int left, top, right, bottom; }

    delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    delegate bool EnumProc(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("kernel32.dll")] static extern void SetLastError(uint error);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Hook hook, IntPtr module, int thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out WindowRect bounds);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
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
    static string shortcutTime;

    // In pill mode the first physical press can be the start of a voice hold.
    // Still cancel immediately. Only the edge time may leave this process.
    static string ShortcutTime(IntPtr data)
    {
        if ((Marshal.ReadInt32(data, 8) & 0x80) != 0) return null;
        var key = Marshal.ReadInt32(data);
        if (key != 0xA2 && key != 0xA4 && key != 0x77) return null;
        return unchecked((uint)Marshal.ReadInt32(data, 12)).ToString(System.Globalization.CultureInfo.InvariantCulture);
    }

    static Hook Watch(int flagsOffset, int injected)
    {
        return (code, message, data) => {
            if (!takeover && code >= 0 && (Marshal.ReadInt32(data, flagsOffset) & injected) == 0) {
                if (pillPid > 0 && flagsOffset == 8) shortcutTime = ShortcutTime(data);
                takeover = true;
                CancelInput();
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
        // A windowless overlay may own keyboard focus. Only check HWND
        // responsiveness when there is a foreground window to query.
        if (window != IntPtr.Zero && (!IsWindowEnabled(window) || IsHungAppWindow(window))) return true;
        var cursor = new CursorInfo { size = Marshal.SizeOf(typeof(CursorInfo)) };
        return GetCursorInfo(ref cursor) && cursor.flags == 1 &&
            (cursor.handle == Cursors.WaitCursor.Handle || cursor.handle == Cursors.AppStarting.Handle);
    }

    static void ShutdownStatus(string stage)
    {
        try { Console.WriteLine("{\"shutdown\":\"" + stage + "\"}"); }
        catch (IOException) { } // The host may already have gone away.
    }

    // Closing stdin is Stop, even during a long operation.
    static void ReadRequests()
    {
        bool eof = false;
        try {
            string line;
            while ((line = Console.ReadLine()) != null) requests.Add(line);
            eof = true;
        } catch (IOException) {
        } finally {
            CancelInput();
            ShutdownStatus(eof ? "eof" : "read_error");
        }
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
                var failure = new Failure();
                try {
                    var action = json.Deserialize<Action>(line);
                    object response = Dispatch(action, failure);
                    stop.Token.ThrowIfCancellationRequested();
                    Console.WriteLine(json.Serialize(response));
                } catch (OperationCanceledException) { break; }
                catch (Exception e) { Console.WriteLine(json.Serialize(failure.Response(e))); }
            }
        } catch (OperationCanceledException) { }
        finally {
            ShutdownStatus("cleanup_start");
            Disarm();
            ClearClickFrame();
            ShutdownStatus("cleanup_end");
        }
        if (takeover) Console.WriteLine(shortcutTime == null ? "{\"takeover\":true}" :
            json.Serialize(new { takeover = true, shortcut = shortcutTime }));
    }

    static Size screen, frameSize;
    static Bitmap ReadFrame(bool measure)
    {
        if (measure) {
            screen = new Size(GetSystemMetrics(0), GetSystemMetrics(1)); // primary display
            double scale = Math.Min(1, Math.Min(1440.0 / screen.Width, 1080.0 / screen.Height));
            frameSize = new Size((int)Math.Round(screen.Width * scale), (int)Math.Round(screen.Height * scale));
        }
        using (var full = new Bitmap(screen.Width, screen.Height)) {
            using (var g = Graphics.FromImage(full)) g.CopyFromScreen(0, 0, 0, 0, screen);
            return new Bitmap(full, frameSize);
        }
    }

    static string ApplicationName(int processId)
    {
        using (var owner = Process.GetProcessById(processId)) return owner.ProcessName;
    }

    // UI Automation may block in another app. Use one bounded MTA worker and
    // keep observed titles, control names and values inside this process.
    static Task<Verification> checking;
    static Target baseline, verifiedTarget;
    static IntPtr frameWindow;
    static WindowRect frameBounds;
    static Bitmap clickFrame;

    static void ClearClickFrame()
    {
        if (clickFrame != null) clickFrame.Dispose();
        clickFrame = null;
    }

    static object Capture(bool checkClicks)
    {
        using (var stream = new MemoryStream()) {
            var frame = ReadFrame(true);
            try {
                frame.Save(stream, ImageFormat.Jpeg);
                var data = Convert.ToBase64String(stream.ToArray());
                if (checkClicks) clickFrame = frame;
                return new { width = frameSize.Width, height = frameSize.Height, mimeType = "image/jpeg", data };
            } finally {
                if (frame != clickFrame) frame.Dispose();
            }
        }
    }

    // One record per command, owned by the serial dispatcher. Never serialize
    // Action, Target, exception text or a provider object into this record.
    class Failure
    {
        public string stage = "command", reason;
        public string baselineStage, baselineDetail, recheckStage, recheckDetail, focusRoot, release;
        public bool? activeMatchesFrame;
        public int? pathIndex, sampleIndex, moves, downs, completedPaths;

        public void Active(IntPtr window)
        {
            activeMatchesFrame = window == IntPtr.Zero || frameWindow == IntPtr.Zero
                ? (bool?)null : window == frameWindow;
        }

        public void Focus(Target target, Verification result)
        {
            // Never inspect a target that a timed-out UIA worker may still be writing.
            focusRoot = null;
            if (result.reason == "timeout") return;
            if (target.rootRead)
                focusRoot = target.window == IntPtr.Zero ? "zero" : frameWindow == IntPtr.Zero ? null :
                    target.window == frameWindow ? "same" : "conflict";
            else if (result.stage == "focused_element" && result.detail == "missing") focusRoot = "missing";
        }

        public void Record(Exception e)
        {
            if (reason == null) reason = e is CommandError ? ((CommandError)e).code :
                e is OperationCanceledException ? "cancelled" : "failed";
        }

        public object Response(Exception e)
        {
            Record(e);
            return new { error = e.Message, failure = this };
        }
    }

    class CommandError : Exception
    {
        public readonly string code;
        public CommandError(string code, string message) : base(message) { this.code = code; }
    }

    static string FrameIssue(Failure failure = null)
    {
        WindowRect bounds;
        if (frameWindow == IntPtr.Zero) return "missing";
        var active = GetForegroundWindow();
        if (failure != null) failure.Active(active);
        if (frameWindow != active) return active == IntPtr.Zero ? "unavailable" : "window_changed";
        if (!GetWindowRect(frameWindow, out bounds)) return "unavailable";
        return bounds.Equals(frameBounds) ? null : "bounds_changed";
    }

    static bool ClickMatches(int x, int y)
    {
        stop.Token.ThrowIfCancellationRequested();
        if (clickFrame == null || x < 0 || y < 0 || x >= frameSize.Width || y >= frameSize.Height ||
            !SameDisplay() || FrameIssue() != null) return false;
        // Use the original resize and pixel grid, even at fractional scales.
        // Compare just the target patch before JPEG loss. No image leaves here.
        using (var current = ReadFrame(false)) {
            for (int j = Math.Max(0, y - 4); j < Math.Min(frameSize.Height, y + 4); j++)
                for (int i = Math.Max(0, x - 4); i < Math.Min(frameSize.Width, x + 4); i++)
                    if (current.GetPixel(i, j) != clickFrame.GetPixel(i, j)) return false;
        }
        return SameDisplay() && FrameIssue() == null;
    }

    // Only the optional pill supplies this PID. Check the actual HWND here,
    // since focus can change after the host's handoff check.
    static readonly int pillPid = PillPid();
    static int PillPid()
    {
        int pid;
        return int.TryParse(Environment.GetEnvironmentVariable("TOMO_PILL_PID"), out pid) ? pid : 0;
    }
    static void ExcludePill(IntPtr window)
    {
        if (window != IntPtr.Zero && WindowOwner(GetAncestor(window, 2)) == pillPid)
            throw new CommandError("own_controls", "Tomo cannot target its own controls.");
    }

    static object Dispatch(Action action, Failure failure)
    {
        if (action.kind == "pointer_path" || action.kind == "preflight_strokes" || action.kind == "drag") {
            failure.moves = failure.downs = failure.completedPaths = 0;
            if (action.kind != "pointer_path" || action.mode == "drag") failure.release = "not_attempted";
        }
        if (action.kind == "look_at_screen" && action.passive) {
            stop.Token.ThrowIfCancellationRequested();
            if (pillPid > 0) ExcludePill(GetForegroundWindow());
            // A local read must not rebind pixels or consume a field token.
            // The serial worker owns both geometry values throughout capture.
            var originalScreen = screen;
            var originalSize = frameSize;
            failure.stage = "capture";
            try { return new { frame = Capture(false) }; }
            finally { screen = originalScreen; frameSize = originalSize; }
        }
        var binding = fieldBinding;
        fieldBinding = null;
        if (pillPid > 0) ExcludePill(GetForegroundWindow());
        if (action.kind == "waitForUpdate") {
            failure.stage = "wait";
            try { WaitForUpdate(); }
            finally { Disarm(); }
            return new { settled = true };
        }
        Disarm();
        if (action.kind == "check_click") {
            failure.stage = "validate";
            try { return new { matches = ClickMatches(action.x, action.y) }; }
            catch (ExternalException) { return new { matches = false }; } // GDI or screen read unavailable
        }
        if (action.kind == "inspect_field" || action.kind == "inspect_field_at" || action.kind == "write_field") {
            if (action.kind == "write_field") ClearClickFrame();
            verifiedTarget = baseline = null;
            failure.stage = "field";
            var report = new FieldReport();
            var status = FieldRequest(action, binding, report);
            return new { field = report.Response(status) };
        }
        if (action.kind == "verify") {
            failure.stage = "verify";
            return new { verification = Verify(action.expect) };
        }
        if (action.kind == "preflight_strokes") {
            // No hooks or input. Do not retain or enqueue any proposed paths.
            ValidatePaths(action.paths, true, true, failure);
            return new { preflighted = true };
        }
        ClearClickFrame();
        try {
            if (action.kind != "look_at_screen") Arm();
            return new { frame = Perform(action, failure) };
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
            wait = 32;
            if (index == 0 && clock.ElapsedMilliseconds < 1000) continue;
            if (!Busy()) return;
            if (clock.ElapsedMilliseconds >= 1000)
                throw new CommandError("busy", "Input sent. The foreground app is still busy. Check the screen before continuing.");
        }
    }

    // Kept only until the next input or screenshot. Never serialized.
    class Target
    {
        public Expectation expected;
        public IntPtr foreground, window;
        public int processId;
        public int[] runtimeId;
        public string failureStage, failureDetail;
        public bool rootRead;
    }

    // Only fixed comparison outcomes and UIA metadata cross the helper boundary.
    class Verification
    {
        public string reason = "unavailable", application, window, role, focus, value;
        // On timeout only this fixed stage code is safe to read from the running worker.
        public volatile string stage = "worker";
        public string detail, baselineStage, baselineDetail;
        public bool? enabled, hasKeyboardFocus, password, sameWindow, transitioned, editable, selected;
        public int? controlTypeId;
        public bool verified { get { return reason == "matched"; } }
        public string outcome {
            get {
                if (verified) return "confirmed";
                return reason == "unavailable" || reason == "timeout" || reason == "missing_check"
                    ? "unknown" : "contradicted";
            }
        }

        public Verification Result(string code, string why = "mismatch")
        {
            reason = code;
            if (verified) stage = null;
            else detail = why;
            return this;
        }

        public Verification Unavailable(string why = "missing")
        {
            return Result("unavailable", why);
        }
    }

    static string PropertyIssue(object raw)
    {
        if (raw == null) return "missing";
        return raw == AutomationElement.NotSupported ? "unsupported" : "invalid";
    }

    static string Compare(string expected, object observed)
    {
        var text = observed as string;
        if (text == null) return "unavailable";
        if (text == expected) return "match";
        return text.Length == 0 ? "empty" : "mismatch";
    }

    static readonly Dictionary<ControlType, string> roles = new Dictionary<ControlType, string> {
        { ControlType.Edit, "text_field" }, { ControlType.Button, "button" },
        { ControlType.CheckBox, "checkbox" }, { ControlType.RadioButton, "radio_button" },
        { ControlType.ComboBox, "combo_box" }, { ControlType.ListItem, "list_item" },
        { ControlType.MenuItem, "menu_item" }, { ControlType.TabItem, "tab" },
        { ControlType.Hyperlink, "link" }, { ControlType.Menu, "menu" }, { ControlType.List, "list" }
    };

    const int MaxFieldNodes = 2048, FieldTimeoutMs = 5000;

    // Hosted controls may have a different PID than their top-level window.
    // Walk the raw tree to find the nearest HWND, excluding the desktop itself.
    static IntPtr FocusWindow(AutomationElement field, Stopwatch clock = null)
    {
        int depth = 0;
        var root = AutomationElement.RootElement;
        for (var node = field; node != null && !Automation.Compare(node, root);
             node = TreeWalker.RawViewWalker.GetParent(node)) {
            if (clock != null && (++depth > MaxFieldNodes || clock.ElapsedMilliseconds >= FieldTimeoutMs)) throw new TimeoutException();
            var handle = node.Current.NativeWindowHandle;
            if (handle != 0) return GetAncestor(new IntPtr(handle), 2);
        }
        return IntPtr.Zero;
    }

    // Inspect and write are separate requests. Only this helper keeps the
    // original UIA objects, their IDs, the query and its expected prior value.
    class FieldBinding
    {
        public Action query;
        public IntPtr window;
        public int owner, process;
        public int[] rootId, fieldId;
        public string automationId;
        public AutomationElement element, hit, root;
        public bool exactPoint;
        public List<Ancestor> context;
    }

    class Ancestor
    {
        public AutomationElement element;
        public int[] id;
        public string name, automationId;
        public ControlType type;
    }

    class FieldReport
    {
        public string method, evidence;
        public object Response(string status)
        {
            if (evidence != null && status == "uncertain") return new { status, method, evidence };
            if (method != null) return new { status, method };
            return new { status };
        }
    }
    static FieldBinding fieldBinding;

    static bool TitleMatches(IntPtr window, string expected)
    {
        var text = new StringBuilder(expected.Length + 2);
        // GetWindowText returns zero for both an untitled window and a
        // failure. .NET Framework can retain the last error from prior calls.
        SetLastError(0);
        if (GetWindowText(window, text, text.Capacity) == 0 && Marshal.GetLastWin32Error() != 0)
            throw new InvalidOperationException();
        return text.ToString() == expected;
    }

    static int WindowOwner(IntPtr window)
    {
        int owner;
        if (GetWindowThreadProcessId(window, out owner) == 0 || owner <= 0)
            throw new InvalidOperationException();
        return owner;
    }

    // A screenshot point identifies a candidate without clicking. Never
    // select the first nearby field or borrow a title from behind an overlay.
    static AutomationElement HitField(Action query, Stopwatch clock, out bool unavailable)
    {
        unavailable = true;
        var move = Move(query.x, query.y);
        CheckPathWindow(move, true);
        var point = NativePoint(move);
        AutomationElement node;
        try { node = AutomationElement.FromPoint(new System.Windows.Point(point.X, point.Y)); }
        catch (ElementNotAvailableException) { return null; }
        unavailable = node == null;
        var desktop = AutomationElement.RootElement;
        for (int depth = 0; node != null && !Automation.Compare(node, desktop); depth++) {
            stop.Token.ThrowIfCancellationRequested();
            if (depth >= MaxFieldNodes || clock.ElapsedMilliseconds >= FieldTimeoutMs) throw new TimeoutException();
            var type = node.GetCurrentPropertyValue(AutomationElement.ControlTypeProperty, true) as ControlType;
            if (type == null) throw new InvalidOperationException();
            if (type == ControlType.Edit) return node;
            node = TreeWalker.RawViewWalker.GetParent(node);
        }
        return null;
    }

    static string DiscoverField(FieldBinding target, Stopwatch clock)
    {
        var query = target.query;
        if (frameWindow == IntPtr.Zero || frameWindow != GetForegroundWindow()) return "stale";
        bool unavailable;
        var hit = HitField(query, clock, out unavailable);
        target.exactPoint = query.name != null && query.window != null && query.application != null;
        if (hit == null) return target.exactPoint && unavailable ? null : "not_found";
        if (FocusWindow(hit, clock) != frameWindow) return "stale";
        var title = new StringBuilder(32768);
        int length = GetWindowText(frameWindow, title, title.Capacity);
        if (length == 0 || length == title.Capacity - 1) return "incomplete";
        string application = ApplicationName(WindowOwner(frameWindow));
        string name = hit.GetCurrentPropertyValue(AutomationElement.NameProperty, true) as string;
        if ((query.application != null && query.application != application) ||
            (query.window != null && query.window != title.ToString()) ||
            (query.name != null && query.name != name)) return "stale";
        target.query = new Action {
            kind = query.kind, token = query.token, expected_value = query.expected_value, x = query.x, y = query.y,
            application = application, window = title.ToString(), name = name, section = query.section
        };
        target.hit = hit;
        return null;
    }

    // Compare only exact visible top-level titles. A second matching
    // window is ambiguous even when just one of them has keyboard focus.
    static string FieldWindow(FieldBinding target)
    {
        var query = target.query;
        var windows = new List<IntPtr>();
        if (!EnumWindows((window, param) => { windows.Add(window); return true; }, IntPtr.Zero))
            return "incomplete";
        foreach (var window in windows) {
            stop.Token.ThrowIfCancellationRequested();
            if (!IsWindowVisible(window) || !TitleMatches(window, query.window)) continue;
            int owner = WindowOwner(window);
            if (owner == pillPid) continue;
            if (ApplicationName(owner) != query.application) continue;
            if (target.window != IntPtr.Zero) return "ambiguous";
            target.window = window;
            target.owner = owner;
        }
        if (target.window == IntPtr.Zero) return "not_found";
        if (target.window != GetForegroundWindow()) return "stale";
        return null;
    }

    // Follow the live parent chain to the original window. Snapshot document
    // boundaries and any requested section, not incidental layout containers.
    static string Context(FieldBinding target, AutomationElement field, Stopwatch clock, out List<Ancestor> path)
    {
        path = new List<Ancestor>();
        bool scoped = target.query.section == null, unknownName = false;
        var desktop = AutomationElement.RootElement;
        var node = field;
        for (int depth = 0; depth < MaxFieldNodes; depth++) {
            stop.Token.ThrowIfCancellationRequested();
            if (clock.ElapsedMilliseconds >= FieldTimeoutMs) return "incomplete";
            node = TreeWalker.RawViewWalker.GetParent(node);
            if (node == null || Automation.Compare(node, desktop)) return "stale";
            if (Automation.Compare(node, target.root)) return scoped ? null : unknownName ? "incomplete" : "not_found";
            var type = node.GetCurrentPropertyValue(AutomationElement.ControlTypeProperty, true) as ControlType;
            if (type == null) return "incomplete";
            if (type != ControlType.Document && target.query.section == null) continue;
            var name = node.GetCurrentPropertyValue(AutomationElement.NameProperty, true) as string;
            if (name == null) unknownName = true;
            if (target.query.section != null && name == target.query.section) scoped = true;
            else if (type != ControlType.Document) continue;
            var id = node.GetRuntimeId();
            if (id == null || id.Length == 0) return "incomplete";
            path.Add(new Ancestor { element = node, id = id, type = type, name = name,
                automationId = node.GetCurrentPropertyValue(AutomationElement.AutomationIdProperty, true) as string });
        }
        return "incomplete";
    }

    static string Candidate(FieldBinding target, AutomationElement node, Stopwatch clock)
    {
        var name = node.GetCurrentPropertyValue(AutomationElement.NameProperty, true) as string;
        if (name == null) return "incomplete";
        if (name != target.query.name) return null;
        List<Ancestor> context;
        var issue = Context(target, node, clock, out context);
        if (issue == "not_found") return null;
        if (issue != null) return issue;
        // Count even protected or disabled duplicates before reading a value.
        if (target.element != null) return "ambiguous";
        target.context = context;
        target.element = node;
        return null;
    }

    // A provider can implement native filtering even when raw navigation
    // fails. Require a complete, consistent result from the second query.
    static string FilteredFields(FieldBinding target, Stopwatch clock)
    {
        stop.Token.ThrowIfCancellationRequested();
        if (clock.ElapsedMilliseconds >= FieldTimeoutMs) return "incomplete";
        var partial = target.element;
        var matches = target.root.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
        if (matches.Count > MaxFieldNodes) return "incomplete";
        target.element = null;
        foreach (AutomationElement node in matches) {
            stop.Token.ThrowIfCancellationRequested();
            if (clock.ElapsedMilliseconds >= FieldTimeoutMs) return "incomplete";
            var issue = Candidate(target, node, clock);
            if (issue != null) return issue;
        }
        if (partial != null && (target.element == null || !Automation.Compare(partial, target.element))) return "stale";
        return target.element == null ? "not_found" : null;
    }

    static string FindField(FieldBinding target, Stopwatch clock)
    {
        var root = target.root = AutomationElement.FromHandle(target.window);
        if (root.Current.ProcessId != target.owner) return "stale";
        target.rootId = root.GetRuntimeId();
        if (target.rootId == null || target.rootId.Length == 0) return "incomplete";
        var walker = TreeWalker.RawViewWalker;
        var pending = new Stack<AutomationElement>();
        pending.Push(root);
        int visited = 0;
        while (pending.Count != 0) {
            stop.Token.ThrowIfCancellationRequested();
            if (clock.ElapsedMilliseconds >= FieldTimeoutMs) return "incomplete";
            if (++visited > MaxFieldNodes) return FilteredFields(target, clock);
            var node = pending.Pop();
            var type = node.GetCurrentPropertyValue(AutomationElement.ControlTypeProperty, true) as ControlType;
            if (type == null) return "incomplete";
            if (type == ControlType.Edit) {
                var issue = Candidate(target, node, clock);
                if (issue != null) return issue;
            }
            try {
                if (!Object.ReferenceEquals(node, root)) {
                    var sibling = walker.GetNextSibling(node);
                    if (sibling != null) pending.Push(sibling);
                }
                var child = walker.GetFirstChild(node);
                if (child != null) pending.Push(child);
            } catch (Exception) { return FilteredFields(target, clock); }
        }
        return target.element == null ? "not_found" : null;
    }

    static bool Focused(FieldBinding target)
    {
        var focused = AutomationElement.FocusedElement;
        return focused != null && Automation.Compare(focused, target.element) &&
            (target.element.GetCurrentPropertyValue(AutomationElement.HasKeyboardFocusProperty, true) as bool?) == true;
    }

    class FieldAccess
    {
        public AutomationElement field;
        public ValuePattern direct;
        public TextPattern text;
        public string Read()
        {
            return direct != null ? field.GetCurrentPropertyValue(ValuePattern.ValueProperty, true) as string :
                text.DocumentRange.GetText(-1);
        }

        public string CheckPrior(FieldBinding target, Stopwatch clock)
        {
            var value = Read();
            if (value == null || clock.ElapsedMilliseconds >= FieldTimeoutMs) return "incomplete";
            if (value != target.query.expected_value) return "value_mismatch";
            return target.window == GetForegroundWindow() ? null : "stale";
        }
    }

    static string CheckProtection(AutomationElement field)
    {
        bool? password = field.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true) as bool?;
        return password == null ? "incomplete" : password.Value ? "protected" : null;
    }

    static string CheckContext(FieldBinding target, Stopwatch clock)
    {
        if (!TitleMatches(target.window, target.query.window)) return "stale";
        List<Ancestor> path;
        var issue = Context(target, target.element, clock, out path);
        if (issue != null) return issue == "not_found" ? "stale" : issue;
        if (path.Count != target.context.Count) return "stale";
        for (int i = 0; i < path.Count; i++) {
            var a = path[i];
            var b = target.context[i];
            if (a.name != b.name || a.automationId != b.automationId || a.type != b.type ||
                !Automation.Compare(a.id, b.id) || !Automation.Compare(a.element, b.element)) return "stale";
        }
        return null;
    }

    // After discovery, validate only the retained object, its ancestry and
    // window. A later duplicate elsewhere cannot redirect this operation.
    static string ValidateField(FieldBinding target, Stopwatch clock, bool readback, out FieldAccess access)
    {
        var field = target.element;
        access = new FieldAccess { field = field };
        if (target.window != GetForegroundWindow() || WindowOwner(target.window) != target.owner ||
            !IsWindowVisible(target.window) || !IsWindowEnabled(target.window) || IsIconic(target.window) ||
            ApplicationName(target.owner) != target.query.application)
            return "stale";
        var root = AutomationElement.FromHandle(target.window);
        if (root.Current.ProcessId != target.owner || !Automation.Compare(root, target.root) ||
            !Automation.Compare(target.rootId, root.GetRuntimeId()) || field.Current.ProcessId != target.process ||
            !Automation.Compare(target.fieldId, field.GetRuntimeId()) || FocusWindow(field, clock) != target.window ||
            field.Current.ControlType != ControlType.Edit ||
            field.GetCurrentPropertyValue(AutomationElement.AutomationIdProperty, true) as string != target.automationId ||
            field.GetCurrentPropertyValue(AutomationElement.NameProperty, true) as string != target.query.name) return "stale";
        var issue = CheckContext(target, clock);
        if (issue != null) return issue;
        if (target.query.kind == "inspect_field_at") {
            if (target.hit != null && !Automation.Compare(target.hit, field)) return "stale";
            bool unavailable;
            var hit = HitField(target.query, clock, out unavailable);
            if (hit == null) {
                var point = NativePoint(Move(target.query.x, target.query.y));
                if (!unavailable || !target.exactPoint || !Focused(target) || !field.Current.BoundingRectangle.Contains(point.X, point.Y))
                    return "stale";
            } else if (!Automation.Compare(hit, field)) return "stale";
        }
        issue = CheckProtection(field);
        if (issue != null) return issue;
        bool? enabled = field.GetCurrentPropertyValue(AutomationElement.IsEnabledProperty, true) as bool?;
        bool? hidden = field.GetCurrentPropertyValue(AutomationElement.IsOffscreenProperty, true) as bool?;
        if (enabled == null || hidden == null) return "incomplete";
        WindowRect bounds;
        if (!GetWindowRect(target.window, out bounds)) return "incomplete";
        var visible = new System.Windows.Rect(0, 0, GetSystemMetrics(0), GetSystemMetrics(1));
        visible.Intersect(new System.Windows.Rect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top));
        visible.Intersect(field.Current.BoundingRectangle);
        if (!enabled.Value || hidden.Value || visible.IsEmpty || visible.Width <= 0 || visible.Height <= 0)
            return "not_editable";
        object raw;
        bool? readOnly;
        if (field.TryGetCurrentPattern(ValuePattern.Pattern, out raw)) {
            access.direct = (ValuePattern)raw;
            readOnly = field.GetCurrentPropertyValue(ValuePattern.IsReadOnlyProperty, true) as bool?;
        } else {
            if (!field.TryGetCurrentPattern(TextPattern.Pattern, out raw)) return "not_editable";
            access.text = (TextPattern)raw;
            readOnly = access.text.DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute) as bool?;
            if (!readback && (target.query.expected_value != "" || !Focused(target))) return "not_editable";
        }
        if (!readback && readOnly == null) return "incomplete";
        if (!readback && readOnly.Value) return "not_editable";
        return null;
    }

    // Recovery is read-only. A setter may have applied the change even if
    // it threw. Never turn a mismatch or a timeout into another delivery.
    static string Recover(FieldBinding target, string text, Stopwatch clock, FieldReport report)
    {
        for (int attempt = 0; attempt < 3; attempt++) {
            if (attempt > 0) stop.Token.WaitHandle.WaitOne(25 * attempt);
            stop.Token.ThrowIfCancellationRequested();
            report.evidence = null;
            if (clock.ElapsedMilliseconds >= FieldTimeoutMs) break;
            try {
                FieldAccess access;
                var issue = ValidateField(target, clock, true, out access);
                if (issue == "incomplete") continue;
                if (issue != null) break;
                var value = access.Read();
                if (target.window != GetForegroundWindow() || clock.ElapsedMilliseconds >= FieldTimeoutMs) break;
                if (value == null) continue;
                if (value == text) return "written";
                report.evidence = value == target.query.expected_value ? "unchanged" : "changed";
            } catch (OperationCanceledException) { throw; }
            catch (Exception) { }
        }
        return "uncertain";
    }

    // The focused, empty edit lacks ValuePattern. Use the same Unicode
    // packet size as ordinary typing. A slow/mismatched prefix or loss of
    // focus ends delivery. Reconcile the whole result without replay.
    static string TypeField(FieldBinding target, FieldAccess access, string text, Stopwatch clock, FieldReport report)
    {
        foreach (char c in text)
            if (Char.IsControl(c) || c == '\u2028' || c == '\u2029') return "not_editable";
        for (int i = 0; i < text.Length;) {
            if (i > 0) {
                stop.Token.WaitHandle.WaitOne(4);
                stop.Token.ThrowIfCancellationRequested();
                if (ValidateField(target, clock, false, out access) != null || access.direct != null) break;
            }
            int start = i;
            var events = UnicodePacket(text, ref i);
            if (start == 0) {
                var issue = CheckProtection(target.element);
                if (issue != null) return issue;
            }
            var value = access.Read();
            if (value == null || clock.ElapsedMilliseconds >= FieldTimeoutMs) return "incomplete";
            if (value.Length != start || !text.StartsWith(value, StringComparison.Ordinal)) return "value_mismatch";
            if (!Focused(target) || target.window != GetForegroundWindow()) return "stale";
            // A modifier held before monitoring began can turn text into
            // shortcuts. Only sample the down bit of these modifiers.
            if (GetAsyncKeyState((int)Keys.ControlKey) < 0 || GetAsyncKeyState((int)Keys.ShiftKey) < 0 ||
                GetAsyncKeyState((int)Keys.Menu) < 0 || GetAsyncKeyState((int)Keys.LWin) < 0 ||
                GetAsyncKeyState((int)Keys.RWin) < 0) return "not_editable";
            stop.Token.ThrowIfCancellationRequested();
            report.method = "keyboard";
            Send(events);
        }
        return null;
    }

    static string FieldRequest(Action action, FieldBinding previous, FieldReport report)
    {
        bool write = action.kind == "write_field";
        if (write && (previous == null || previous.query.token != action.token || action.text == null))
            return "stale";
        var query = write ? previous.query : action;
        if (String.IsNullOrWhiteSpace(query.token) || query.expected_value == null ||
            (checking != null && !checking.IsCompleted)) return "incomplete";

        // Do not detach a timed-out setter. Stop interrupts the wait, and
        // the transport deadline closes stdin if a provider hangs in COM.
        var current = write ? previous : new FieldBinding { query = query };
        var clock = Stopwatch.StartNew();
        var cancellation = stop.Token;
        var operation = Task.Run(() => {
            var dpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (dpi == IntPtr.Zero) return "incomplete";
            try {
                if (action.kind == "inspect_field_at") {
                    var discovery = DiscoverField(current, clock);
                    if (discovery != null) return discovery;
                    query = current.query;
                }
                if (String.IsNullOrWhiteSpace(query.application) || String.IsNullOrWhiteSpace(query.window) ||
                    String.IsNullOrWhiteSpace(query.name)) return "incomplete";
                if (!write) {
                    var issue = FieldWindow(current) ?? FindField(current, clock);
                    if (issue != null) return issue;
                    current.fieldId = current.element.GetRuntimeId();
                    current.process = current.element.Current.ProcessId;
                    current.automationId = current.element.GetCurrentPropertyValue(AutomationElement.AutomationIdProperty, true) as string;
                    if (current.process <= 0 || current.fieldId == null || current.fieldId.Length == 0) return "incomplete";
                }
                FieldAccess access;
                var failure = ValidateField(current, clock, false, out access) ?? access.CheckPrior(current, clock);
                if (failure != null) return failure;
                if (!write) return "ready";
                // A slow value read can straddle a document switch in the
                // same window. Check the bound ancestry before the last read.
                failure = CheckContext(current, clock);
                if (failure != null) return failure;
                if (query.expected_value == action.text) return "written";

                try {
                    if (access.direct == null) {
                        failure = TypeField(current, access, action.text, clock, report);
                        if (failure != null && report.method == null) return failure;
                    } else {
                        // UIA has SetValue(string), no atomic compare-and-set.
                        // A fresh read catches a stale first value snapshot.
                        failure = CheckProtection(current.element) ?? access.CheckPrior(current, clock);
                        if (failure != null) return failure;
                        cancellation.ThrowIfCancellationRequested();
                        report.method = "direct";
                        access.direct.SetValue(action.text);
                    }
                } catch (OperationCanceledException) { throw; }
                catch (Exception) {
                    if (report.method == null) return "incomplete";
                }
                return Recover(current, action.text, clock, report);
            } catch (Exception) { return report.method == null ? "incomplete" : "uncertain"; }
            finally { SetThreadDpiAwarenessContext(dpi); }
        });
        operation.Wait(cancellation);
        cancellation.ThrowIfCancellationRequested();
        if (operation.Result == "ready") fieldBinding = current;
        return operation.Result;
    }

    static Verification Inspect(Verification check, Target target, Target previous, Target before, bool typing)
    {
        var expect = target.expected;
        try {
            check.stage = "focused_element";
            var field = AutomationElement.FocusedElement;
            if (field == null) return check.Unavailable();
            check.stage = "process_id";
            target.processId = field.Current.ProcessId;
            if (target.processId <= 0) return check.Unavailable("invalid");
            check.stage = "runtime_id";
            target.runtimeId = field.GetRuntimeId();
            if (target.runtimeId == null || target.runtimeId.Length == 0) return check.Unavailable();
            check.stage = "focus_window";
            target.window = FocusWindow(field);
            target.rootRead = true;
            // The pre-input baseline needs identity only, never private control data.
            if (expect == null) return check.Result("matched");
            check.stage = "target_identity";
            if (previous != null && (target.window != previous.window || target.processId != previous.processId ||
                !Automation.Compare(target.runtimeId, previous.runtimeId))) return check.Result("target_changed", "changed");

            // App transitions can identify a focused overlay independently of
            // the foreground HWND. Never borrow its background window's title.
            if (expect.mode == "transition" && previous == null) {
                check.stage = "transition";
                if (before == null) return check.Unavailable();
                if (before.runtimeId != null) {
                    var changed = target.processId != before.processId ||
                        !Automation.Compare(target.runtimeId, before.runtimeId);
                    if (!changed) {
                        if (target.window == before.window) return check.Result("unchanged", "unchanged");
                        // Losing access to a window does not establish a change.
                        check.stage = "focus_window";
                        if (target.window == IntPtr.Zero) return check.Unavailable();
                        check.stage = "baseline_window";
                        if (before.window == IntPtr.Zero) return check.Unavailable();
                    }
                } else {
                    // Only fall back to the foreground when the original
                    // focus was unavailable and the new HWND owns focus.
                    check.stage = "baseline_window";
                    if (before.foreground == IntPtr.Zero) return check.Unavailable();
                    check.stage = "focus_window";
                    if (target.window == IntPtr.Zero) return check.Unavailable();
                    check.stage = "transition";
                    if (target.window != target.foreground) return check.Unavailable("mismatch");
                    if (before.foreground == target.foreground) return check.Unavailable("unchanged");
                }
                check.transitioned = true;
            } else if (expect.mode != "transition") {
                check.stage = "focus_window";
                if (target.window == IntPtr.Zero) return check.Unavailable();
                check.stage = "foreground";
                if (target.foreground == IntPtr.Zero) return check.Unavailable();
                if (expect.Legacy && target.window != target.foreground) return check.Result("window_changed", "changed");
                if (previous == null && !(expect.Legacy && expect.window != null)) {
                    // A disappearing overlay can reveal an unchanged foreground
                    // window. Compare the window that actually owned focus.
                    check.stage = "baseline_window";
                    if (before == null || before.window == IntPtr.Zero) return check.Unavailable();
                    check.stage = "same_window";
                    check.sameWindow = target.window == before.window;
                    if (check.sameWindow == false) return check.Result("window_changed", "changed");
                }
            }
            check.stage = "enabled";
            var raw = field.GetCurrentPropertyValue(AutomationElement.IsEnabledProperty, true);
            check.enabled = raw as bool?;
            if (check.enabled == null) return check.Unavailable(PropertyIssue(raw));
            if (check.enabled == false) return check.Result("disabled");
            if (expect.enabled == false) return check.Result("enabled_mismatch");
            check.stage = "password";
            raw = field.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true);
            check.password = raw as bool?;
            if (check.password == true) return check.Result("password");
            if (check.password == null) return check.Unavailable(PropertyIssue(raw));
            check.stage = "keyboard_focus";
            raw = field.GetCurrentPropertyValue(AutomationElement.HasKeyboardFocusProperty, true);
            check.hasKeyboardFocus = raw as bool?;
            if (check.hasKeyboardFocus == null) return check.Unavailable(PropertyIssue(raw));
            if (check.hasKeyboardFocus == false) return check.Result("no_keyboard_focus");
            if (expect.focused == false) return check.Result("focused_mismatch");

            if (expect.application != null) {
                check.stage = "application";
                check.application = Compare(expect.application, ApplicationName(target.processId));
                if (check.application == "unavailable") return check.Unavailable();
                if (check.application != "match") return check.Result("application_mismatch");
            }
            if (!typing && expect.window != null) {
                check.stage = "focus_window";
                if (target.window == IntPtr.Zero) return check.Unavailable();
                check.stage = "window_title";
                // Leave room for one extra character to reject a matching prefix.
                var title = new StringBuilder(expect.window.Length + 2);
                check.window = GetWindowText(target.window, title, title.Capacity) == 0
                    ? "unavailable" : Compare(expect.window, title.ToString());
                if (check.window == "unavailable") return check.Unavailable();
                if (check.window != "match") return check.Result("window_mismatch");
            }
            if (expect.role != null) {
                check.stage = "role";
                string role;
                if (!roles.TryGetValue(field.Current.ControlType, out role)) return check.Unavailable("unsupported");
                check.role = Compare(expect.role, role);
                if (check.role != "match") return check.Result("role_mismatch");
            }
            if (expect.editable != null) {
                check.stage = "editable";
                // Other controls may expose a writable, non-text value.
                var type = field.Current.ControlType;
                if (type != ControlType.Edit && type != ControlType.ComboBox) return check.Unavailable("unsupported");
                raw = field.GetCurrentPropertyValue(ValuePattern.IsReadOnlyProperty, true);
                check.editable = !(raw as bool?);
                if (check.editable == null) return check.Unavailable(PropertyIssue(raw));
                if (check.editable != expect.editable) return check.Result("editable_mismatch");
            }
            if (expect.selected != null) {
                check.stage = "selected";
                raw = field.GetCurrentPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
                check.selected = raw as bool?;
                if (check.selected == null) return check.Unavailable(PropertyIssue(raw));
                if (check.selected != expect.selected) return check.Result("selected_mismatch");
            }
            if (!typing && expect.focus != null) {
                check.stage = "focus_name";
                check.focus = "unavailable";
                raw = field.GetCurrentPropertyValue(AutomationElement.NameProperty, true);
                check.focus = Compare(expect.focus, raw);
                if (check.focus != "match")
                    return DescribeMismatch(check, field, raw, "focus_mismatch");
            }
            if (!typing && expect.value != null) {
                check.stage = "value";
                check.value = "unavailable";
                raw = field.GetCurrentPropertyValue(ValuePattern.ValueProperty, true);
                check.value = Compare(expect.value, raw);
                if (check.value != "match")
                    return DescribeMismatch(check, field, raw, "value_mismatch");
            }
            check.stage = "target_identity";
            var current = AutomationElement.FocusedElement;
            if (current == null) return check.Unavailable();
            return Automation.Compare(field, current) ? check.Result("matched") : check.Result("target_changed", "changed");
        } catch (Exception) { return check.Unavailable("exception"); }
    }

    static Verification DescribeMismatch(Verification check, AutomationElement field, object raw, string reason)
    {
        try { check.controlTypeId = field.Current.ControlType.Id; } catch (Exception) { }
        return raw is string ? check.Result(reason) : check.Unavailable(PropertyIssue(raw));
    }

    static Verification CheckTarget(Target target, Target previous, bool typing, Failure failure = null)
    {
        if (checking != null && !checking.IsCompleted) return new Verification().Result("timeout", "busy");
        if (previous != null && target.foreground != previous.foreground)
            return new Verification { stage = "foreground" }.Result("window_changed", "changed");
        var before = baseline;
        var check = new Verification();
        checking = Task.Run(() => Inspect(check, target, previous, before, typing));
        if (!checking.Wait(1500, stop.Token))
            return new Verification { stage = check.stage ?? "worker" }.Result("timeout", "timeout");
        if (check.verified) {
            var active = GetForegroundWindow();
            if (failure != null) failure.Active(active);
            if (target.foreground != active) {
                check.stage = "foreground";
                return check.Result("window_changed", "changed");
            }
        }
        return check;
    }

    static Verification Verify(Expectation expect)
    {
        verifiedTarget = null;
        if (expect == null || (expect.mode != null && expect.mode != "same" && expect.mode != "transition") ||
            (expect.application != null && String.IsNullOrWhiteSpace(expect.application)) ||
            expect.window == "" || expect.focus == "" ||
            (expect.mode == "transition" && expect.application == null && String.IsNullOrWhiteSpace(expect.window)) ||
            (expect.value != null && expect.focus == null && expect.role != "text_field") ||
            (expect.application == null && expect.window == null && expect.focus == null && expect.role == null &&
                expect.editable == null && expect.selected == null && expect.enabled == null && expect.focused == null))
            return new Verification { stage = "expectation" }.Result("missing_check", "invalid");
        var target = new Target { expected = expect, foreground = GetForegroundWindow() };
        var check = CheckTarget(target, null, false);
        if (check.verified) verifiedTarget = target;
        // A post-input lookup can fail before we reach the comparison. Retain
        // the pre-input issue separately unless a fallback proved the change.
        else if (baseline != null && baseline.window == IntPtr.Zero &&
                 check.sameWindow == null && check.transitioned == null) {
            check.baselineStage = baseline.failureStage ?? "focus_window";
            check.baselineDetail = baseline.failureDetail ?? "missing";
        }
        return check;
    }

    static void Recheck(Target previous, bool typing, Failure failure)
    {
        failure.stage = "recheck";
        var target = new Target { expected = previous.expected, foreground = GetForegroundWindow() };
        failure.Active(target.foreground);
        var result = CheckTarget(target, previous, typing, failure);
        failure.Focus(target, result);
        if (!result.verified) {
            failure.recheckStage = result.stage;
            failure.recheckDetail = result.detail;
            throw new CommandError(result.detail == "busy" ? "busy" : result.reason == "timeout" ? "timeout" :
                result.outcome == "unknown" ? "unavailable" : "changed",
                "Window or focused control changed after verification or became unavailable. Check for partial input.");
        }
        failure.stage = "input";
    }

    static Input Mouse(uint flags, int data = 0)
    {
        var input = new Input();
        input.u.mouse.flags = flags;
        input.u.mouse.data = data;
        return input;
    }

    static bool SameDisplay()
    {
        return screen.Width == GetSystemMetrics(0) && screen.Height == GetSystemMetrics(1);
    }

    static Input Move(int x, int y)
    {
        bool outside = x < 0 || y < 0 || x >= frameSize.Width || y >= frameSize.Height;
        if (outside || !SameDisplay())
            throw new CommandError(outside ? "outside" : "display_changed", "Point outside the current display. Look at the screen again.");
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
        if (pillPid > 0) {
            ExcludePill(GetForegroundWindow());
            var first = events[0];
            if (first.type == 0) {
                var point = (first.u.mouse.flags & 1) != 0 ? NativePoint(first) : Cursor.Position;
                ExcludePill(WindowFromPoint(point));
            }
            stop.Token.ThrowIfCancellationRequested();
        }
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
        throw new CommandError("rejected", "Windows rejected some input. Check the app before continuing.");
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
                throw new CommandError("invalid", "Unknown shortcut key.");
            ushort vk = (ushort)key;
            uint flags = (vk >= 33 && vk <= 40) || vk == 45 || vk == 46 || (vk >= 91 && vk <= 93) || vk == 44 || vk == 144 ? 1u : 0u;
            events[i] = Key(vk, 0, flags);
            events[events.Length - 1 - i] = Key(vk, 0, flags | 2);
        }
        Send(events);
    }

    static Input[] UnicodePacket(string text, ref int i)
    {
        int start = i;
        while (i < text.Length && i - start < 8 && text[i] != '\n' && text[i] != '\t')
            i += char.IsSurrogatePair(text, i) ? 2 : 1;
        var events = new Input[2 * (i - start)];
        for (int j = start; j < i; j++) {
            events[2 * (j - start)] = Key(0, text[j], 4);
            events[2 * (j - start) + 1] = Key(0, text[j], 6);
        }
        return events;
    }

    static void TypeText(string text, Target previous, IntPtr window, Failure failure)
    {
        text = text.Replace("\r\n", "\n").Replace('\r', '\n');
        for (int i = 0; i < text.Length;) {
            // The value and title may change as we type. Keep checking the
            // same control and safety properties between input packets.
            if (previous != null && i > 0) Recheck(previous, true, failure);
            if (previous == null && window == IntPtr.Zero)
                throw new CommandError("missing", "Focus changed. Check for partial text.");
            var active = GetForegroundWindow();
            failure.Active(active);
            if (active != window)
                throw new CommandError("window_changed", "Focus changed. Check for partial text.");
            char c = text[i];
            if (c == '\n' || c == '\t') {
                Shortcut(new[] { c == '\n' ? "Enter" : "Tab" });
                i++;
            } else {
                Send(UnicodePacket(text, ref i));
            }
            Thread.Sleep(4);
        }
    }

    static Point NativePoint(Input move)
    {
        return new Point(move.u.mouse.x * screen.Width / 65536, move.u.mouse.y * screen.Height / 65536);
    }

    static void CheckPathWindow(Input move, bool drag, Failure failure = null)
    {
        stop.Token.ThrowIfCancellationRequested();
        var issue = FrameIssue(failure);
        if (issue != null)
            throw new CommandError(issue, "The foreground window or its bounds changed since the screenshot.");
        if (drag) {
            var root = GetAncestor(WindowFromPoint(NativePoint(move)), 2);
            if (root != frameWindow)
                throw new CommandError(root == IntPtr.Zero ? "unavailable" : "covered", "Another window covers the drag path.");
        }
    }

    static long stoppedAt;
    static void CancelInput()
    {
        Interlocked.CompareExchange(ref stoppedAt, Stopwatch.GetTimestamp(), 0);
        stop.Cancel();
    }

    static void ReleaseDrag(Action action, Failure failure)
    {
        failure.release = "failed";
        bool released = Inject(new[] { Mouse(4) }) == 1;
        if (released) failure.release = "posted";
        if (action.reportRelease) {
            long now = Stopwatch.GetTimestamp(), start = Interlocked.Read(ref stoppedAt);
            long? ms = start > 0 && start <= now ? (long?)((now - start) * 1000 / Stopwatch.Frequency) : null;
            Console.WriteLine(new JavaScriptSerializer().Serialize(new { released = released, stopToReleaseMs = ms }));
        }
        if (!released) throw new CommandError("rejected", "Windows could not release the mouse.");
    }

    static void ValidatePaths(PointerPath[] paths, bool drag, bool checkWindow, Failure failure)
    {
        failure.stage = "validate";
        for (int i = 0; i < paths.Length; i++) {
            failure.pathIndex = i;
            var points = paths[i].points;
            for (int j = 0; j < points.Length; j++) {
                failure.sampleIndex = j;
                var sample = points[j];
                var move = Move(sample.x, sample.y);
                var p = NativePoint(move);
                if (drag && (p.X < frameBounds.left || p.X >= frameBounds.right ||
                             p.Y < frameBounds.top || p.Y >= frameBounds.bottom))
                    throw new CommandError("outside", "Drag path outside the foreground window.");
                if (checkWindow) CheckPathWindow(move, drag, failure);
            }
        }
    }

    static void FollowPaths(Action action, Failure failure)
    {
        failure.stage = "validate";
        bool drag = action.mode == "drag";
        if (!drag && action.mode != "move") throw new CommandError("invalid", "Unknown pointer path mode.");
        int completed = 0;
        try {
            // Validate the whole group before sending any input. Hover paths
            // can reach a submenu outside the original window.
            ValidatePaths(action.paths, drag, false, failure);
            foreach (var path in action.paths) {
                failure.stage = "position";
                failure.pathIndex = completed;
                failure.sampleIndex = 0;
                if (drag) failure.release = "not_attempted";
                var start = Move(path.points[0].x, path.points[0].y);
                CheckPathWindow(start, drag, failure);
                Send(start);
                failure.moves++;
                if (drag) {
                    failure.stage = "down";
                    CheckPathWindow(start, true, failure);
                    Send(Mouse(2));
                    failure.downs++;
                }
                try {
                    // Each deadline is relative to the first point. Windows
                    // timer jitter must not accumulate over a long stroke.
                    var clock = Stopwatch.StartNew();
                    for (int i = 1; i < path.points.Length; i++) {
                        failure.stage = "sample";
                        failure.sampleIndex = i;
                        var sample = path.points[i];
                        // Check the held position even between widely spaced samples.
                        long wait;
                        while ((wait = sample.ms - clock.ElapsedMilliseconds) > 0) {
                            if (stop.Token.WaitHandle.WaitOne((int)Math.Min(wait, 50)))
                                stop.Token.ThrowIfCancellationRequested();
                            if (wait > 50) {
                                var previous = path.points[i - 1];
                                failure.sampleIndex = i - 1;
                                CheckPathWindow(Move(previous.x, previous.y), drag, failure);
                                failure.sampleIndex = i;
                            }
                        }
                        var move = Move(sample.x, sample.y);
                        CheckPathWindow(move, drag, failure);
                        move.u.mouse.flags |= 0x2000; // MOUSEEVENTF_MOVE_NOCOALESCE preserves corners
                        Send(move);
                        failure.moves++;
                    }
                    failure.stage = "release";
                } catch (Exception e) {
                    // Release still runs in finally and can throw its own error.
                    failure.Record(e);
                    throw;
                } finally {
                    if (drag) ReleaseDrag(action, failure);
                }
                failure.completedPaths = ++completed;
            }
        } catch (OperationCanceledException) { throw; }
        catch (Exception e) {
            failure.Record(e);
            throw new Exception(e.Message + " Completed " + completed + " of " + action.paths.Length +
                " paths. Check for partial movement before continuing.");
        }
    }

    static string DrawingIssue(Action action, Target target)
    {
        if (action.mode != "drag" || action.paths.Length != 1) return "invalid";
        if (target == null) return "missing";
        if (target.window != frameWindow || target.foreground != frameWindow) {
            if (target.failureDetail == "busy") return "busy";
            if (target.failureDetail == "timeout") return "timeout";
            if (target.failureStage != null) return "unavailable";
            if (target.window == IntPtr.Zero || frameWindow == IntPtr.Zero) return "missing";
            return target.foreground != frameWindow ? "window_changed" : "conflict";
        }
        if (action.stroke != "first" && target.expected.mode != "same") return "invalid";
        return null;
    }

    static object Perform(Action a, Failure failure)
    {
        stop.Token.ThrowIfCancellationRequested();
        var previous = verifiedTarget;
        verifiedTarget = null;
        if (a.kind == "look_at_screen") {
            baseline = null;
            failure.stage = "capture";
            frameWindow = GetForegroundWindow();
            if (!GetWindowRect(frameWindow, out frameBounds)) frameWindow = IntPtr.Zero;
            return Capture(a.checkClicks);
        }
        if (previous != null) Recheck(previous, false, failure);
        baseline = null;
        var inputForeground = previous != null ? previous.foreground : GetForegroundWindow();
        failure.Active(inputForeground);
        if (a.baseline == "same" || a.baseline == "transition") {
            failure.stage = "baseline";
            if (previous != null) baseline = previous;
            else {
                var before = new Target { foreground = inputForeground };
                // A timed-out worker might still write to before. Keep only
                // the foreground HWND if UIA could not establish identity.
                var result = CheckTarget(before, null, false);
                failure.Focus(before, result);
                failure.baselineStage = result.stage;
                failure.baselineDetail = result.detail;
                baseline = result.verified ? before : new Target { foreground = inputForeground,
                    failureStage = result.stage, failureDetail = result.detail };
                var current = GetForegroundWindow();
                failure.Active(current);
                if (inputForeground != current)
                    throw new CommandError("window_changed", "Window changed before input. Check the screen before continuing.");
            }
        }
        failure.stage = "input";
        switch (a.kind) {
            case "press_keys": Shortcut(a.keys); break;
            case "type_text": TypeText(a.text, previous, inputForeground, failure); break;
            case "move_mouse":
                failure.stage = "position";
                Send(Move(a.x, a.y));
                break;
            case "pointer_path":
                if (a.stroke != null) {
                    // Same focused window is only useful for drawing if it is
                    // also the window that owned the original screenshot.
                    failure.stage = "drawing_target";
                    var issue = DrawingIssue(a, a.stroke == "first" ? baseline : previous);
                    if (issue != null) throw new CommandError(issue, "Cannot confirm the drawing target.");
                }
                FollowPaths(a, failure);
                break;
            case "click":
                failure.stage = "position";
                Send(Move(a.x, a.y));
                failure.stage = "input"; // Down and up share a single SendInput call.
                uint down = a.button == "right" ? 8u : a.button == "middle" ? 32u : 2u;
                for (int i = 0; i < a.count; i++) Send(Mouse(down), Mouse(down * 2));
                break;
            case "scroll":
                failure.stage = "position";
                Send(Move(a.x, a.y));
                failure.stage = "input";
                bool horizontal = a.direction == "left" || a.direction == "right";
                int sign = a.direction == "up" || a.direction == "right" ? 1 : -1;
                Send(Mouse(horizontal ? 0x1000u : 0x800u, sign * a.amount * 120));
                break;
            case "drag":
                failure.stage = "validate";
                Move(a.x, a.y); // validate both endpoints before pressing
                failure.stage = "position";
                failure.sampleIndex = 0;
                Send(Move(a.from_x, a.from_y));
                failure.moves++;
                failure.stage = "down";
                Send(Mouse(2));
                failure.downs++;
                try {
                    failure.stage = "sample";
                    for (int i = 1; i <= 24; i++) {
                        failure.sampleIndex = i;
                        Thread.Sleep(10);
                        Send(Move(a.from_x + (a.x - a.from_x) * i / 24, a.from_y + (a.y - a.from_y) * i / 24));
                        failure.moves++;
                    }
                    failure.stage = "release";
                } catch (Exception e) {
                    failure.Record(e);
                    throw;
                } finally {
                    ReleaseDrag(a, failure);
                }
                break;
            default: throw new CommandError("invalid", "Unknown action.");
        }
        return null;
    }
}
