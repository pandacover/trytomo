import { canvasPattern, pickerPattern, swatchPattern } from './editorPatterns'

// Use strict .NET anchors even for a trailing newline in an accessible label.
const nativePattern = (pattern: RegExp) => String.raw`(?i)\A${pattern.source.slice(1, -1)}\z`

// The Windows control host, inlined so it ships inside app.asar with no extra resources:
// windows.ts writes both files to %LOCALAPPDATA%/chat-v2/computer-host/<hash>/ and runs host.ps1 from there.
// host.ps1 compiles host.cs once and keeps the DLL beside it.
// Edit the C# here; it must stay C# 5 for the .NET Framework compiler PowerShell uses.

export const HOST_PS1 = String.raw`# Tomo's Windows control host for computer use: compiles host.cs once (cached by content
# hash), then serves JSON-line requests on stdin until stdin closes.
param([int]$ElectronPid = 0, [string]$ReleaseStroke = '')
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

$src = Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'host.cs')
$sha = [System.Security.Cryptography.SHA256]::Create()
$hash = ([BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes($src))) -replace '-', '').Substring(0, 16)
$dll = Join-Path $PSScriptRoot "ChatV2Host-$hash.dll"

if (-not (Test-Path $dll)) {
  # Compile to a private file, then move it into place: two hosts starting at
  # once (a second Tomo, parallel tests) must not write the same DLL.
  $tmp = Join-Path $PSScriptRoot "ChatV2Host-$hash-$PID.dll"
  Add-Type -TypeDefinition $src -Language CSharp -OutputAssembly $tmp -OutputType Library -ReferencedAssemblies @(
    'System.Drawing', 'System.Data', 'System.Web.Extensions', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'
  )
  try { Move-Item -LiteralPath $tmp -Destination $dll -ErrorAction Stop }
  catch { if (-not (Test-Path $dll)) { throw } }
  Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing, System.Data, System.Web.Extensions
Add-Type -Path $dll

if ($ReleaseStroke) {
  [ChatV2Host]::ReleaseStroke($ReleaseStroke)
  return
}
[ChatV2Host]::Init($ElectronPid)
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

# The request loop lives in C# so both lanes can share stdout safely.
[ChatV2Host]::Serve()
`

export const HOST_CS = String.raw`// The app's Windows control host for computer use. Compiled once by host.ps1 (C# 5 / .NET Framework,
// so no string interpolation, no ?. operator, no expression-bodied members).
// Protocol: one JSON request per stdin line {id, method, params}; one JSON
// response per stdout line {id, ok, result | error}. Responses can arrive out
// of order (see Serve), so callers match them by id.
//
// Coordinates are PHYSICAL pixels on the virtual desktop: the process opts into
// per-monitor-v2 DPI awareness before touching any window, so capture,
// SetCursorPos and UI Automation rectangles all agree at 125% / 150% scaling.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Data.OleDb;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Automation;

public static class ChatV2Host
{
    // ---------------------------------------------------------------- native
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }
    public delegate bool EnumProc(IntPtr h, IntPtr l);

    [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int idx);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr tok, int cls, out int info, int len, out int retLen);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowRect(IntPtr h, int attr, out RECT v, int size);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint affinity);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h, POINT p, uint flags);
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
    [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint ms);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, uint flags, StringBuilder name, ref int size);

    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_EXTENDEDKEY = 0x1, KEYEVENTF_KEYUP = 0x2, KEYEVENTF_UNICODE = 0x4;
    const uint MOUSEEVENTF_LEFTDOWN = 0x2, MOUSEEVENTF_LEFTUP = 0x4, MOUSEEVENTF_RIGHTDOWN = 0x8, MOUSEEVENTF_RIGHTUP = 0x10,
               MOUSEEVENTF_MIDDLEDOWN = 0x20, MOUSEEVENTF_MIDDLEUP = 0x40, MOUSEEVENTF_WHEEL = 0x800, MOUSEEVENTF_HWHEEL = 0x1000;

    static IntPtr remembered = IntPtr.Zero; // written by "remember" (immediate lane), read everywhere
    static uint ownerPid = 0; // the Electron main process; its windows are the app's own
    // ui_elements ids: never reused, so an id from an older list still means
    // the same control or is reported stale. The most recent MaxKept are kept.
    static readonly Dictionary<int, Tuple<IntPtr, AutomationElement>> elements = new Dictionary<int, Tuple<IntPtr, AutomationElement>>();
    static readonly Queue<int> elementOrder = new Queue<int>();
    static int nextElementId = 1;
    const int MaxKept = 2000;

    public static void Init(int electronPid)
    {
        ownerPid = (uint)electronPid;
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // PER_MONITOR_AWARE_V2
    }

    // ---------------------------------------------------------------- serve
    // Requests run in one of two lanes, so a slow call never delays a cheap one:
    //  - serial: input, focus, capture and UI Automation, one at a time and in
    //    order, on the thread that called Serve (the PowerShell main thread);
    //  - immediate: read-only queries (cursor, remember, window list, search)
    //    on the thread pool, answered as soon as they arrive.
    // Responses carry the request id and may come back out of order.
    // "cancel" stops the serial request in progress at its next safe point and
    // fails the ones queued before it with "Cancelled".
    static readonly object outLock = new object();
    static readonly System.Collections.Concurrent.BlockingCollection<Job> serial = new System.Collections.Concurrent.BlockingCollection<Job>();
    static int cancelGen = 0; // bumped by every cancel; read with Gen()
    [ThreadStatic] static int runningGen;
    static int observing;

    class Job
    {
        public object Id;
        public string Method;
        public Dictionary<string, object> P;
        public int Gen;
    }

    static readonly HashSet<string> Immediate = new HashSet<string>(new string[] {
        "ping", "cursor", "pressed", "remember", "foreground", "windows", "sql"
    });

    static JavaScriptSerializer NewJson() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 }; }

    static int Gen() { return System.Threading.Interlocked.CompareExchange(ref cancelGen, 0, 0); }

    /** Throw at a safe point if a cancel arrived after the current serial request was queued. */
    static void CheckCancel()
    {
        if (runningGen != Gen()) throw new OperationCanceledException("Cancelled");
    }

    /** One writer for stdout: responses from both lanes share it. */
    static void Emit(string line)
    {
        lock (outLock)
        {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
        }
    }

    public static void Serve()
    {
        var reader = new System.Threading.Thread(ReadLoop);
        reader.IsBackground = true;
        reader.Start();
        foreach (var job in serial.GetConsumingEnumerable())
        {
            if (job.Gen != Gen()) { Emit(Fail(job.Id, "Cancelled")); continue; }
            runningGen = job.Gen;
            // Thread.Sleep rounds up to the system timer tick, 15.6 ms by default, so "Sleep(4)" between
            // typed characters took four times that. At 1 ms the pauses last what they say. Only while a
            // request runs: a finer tick costs power.
            timeBeginPeriod(1);
            try { Emit(Run(job)); }
            finally { timeEndPeriod(1); }
        }
    }

    static void ReadLoop()
    {
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (line.Length == 0) continue;
                Job job;
                try { job = Parse(line); }
                catch (Exception e) { Emit(Fail(null, e.Message)); continue; }
                if (job.Method == "cancel")
                {
                    System.Threading.Interlocked.Increment(ref cancelGen);
                    Emit(Ok(job.Id, true));
                }
                // PrintWindow is synchronous and can stall in an app's
                // renderer. Allow just one passive read outside the input lane.
                else if (job.Method == "screenshot" && job.P.ContainsKey("observation"))
                {
                    if (System.Threading.Interlocked.Exchange(ref observing, 1) != 0)
                    {
                        Emit(Fail(job.Id, "Window observation busy"));
                        continue;
                    }
                    var j = job;
                    System.Threading.ThreadPool.QueueUserWorkItem(delegate (object s) {
                        runningGen = j.Gen;
                        string result;
                        try { result = Run(j); }
                        finally { System.Threading.Interlocked.Exchange(ref observing, 0); }
                        Emit(result);
                    });
                }
                else if (Immediate.Contains(job.Method))
                {
                    var j = job;
                    System.Threading.ThreadPool.QueueUserWorkItem(delegate (object s) { Emit(Run(j)); });
                }
                else serial.Add(job);
            }
        }
        catch (Exception e) { try { Console.Error.WriteLine("Reader failed: " + e.Message); } catch { } }
        finally { serial.CompleteAdding(); }
    }

    static Job Parse(string line)
    {
        var req = (Dictionary<string, object>)NewJson().DeserializeObject(line);
        var job = new Job();
        job.Id = req.ContainsKey("id") ? req["id"] : null;
        job.Method = req.ContainsKey("method") ? Convert.ToString(req["method"]) : "";
        job.P = req.ContainsKey("params") && req["params"] is Dictionary<string, object>
            ? (Dictionary<string, object>)req["params"] : new Dictionary<string, object>();
        job.Gen = Gen();
        return job;
    }

    static string Ok(object id, object result)
    {
        var ok = new Dictionary<string, object>();
        ok["id"] = id; ok["ok"] = true; ok["result"] = result;
        return NewJson().Serialize(ok);
    }

    static string Fail(object id, string message)
    {
        var err = new Dictionary<string, object>();
        err["id"] = id; err["ok"] = false; err["error"] = message;
        return NewJson().Serialize(err);
    }

    static string Run(Job job)
    {
        try { return Ok(job.Id, Dispatch(job.Method, job.P)); }
        catch (Exception e) { return Fail(job.Id, e.InnerException != null ? e.InnerException.Message : e.Message); }
    }

    // ---------------------------------------------------------------- dispatch
    static object Dispatch(string method, Dictionary<string, object> p)
    {
        switch (method)
        {
            case "ping": return "pong";
            case "sleep": // diagnostics and tests: hold the serial lane, cancellable
                {
                    var until = DateTime.UtcNow.AddMilliseconds(Math.Min(Int(p, "ms", 100), 10000));
                    while (DateTime.UtcNow < until) { CheckCancel(); System.Threading.Thread.Sleep(5); }
                    return true;
                }
            case "remember": remembered = ExternalForeground(); return Describe(remembered);
            case "restoreFocus": return RestoreFocus();
            case "foreground": return Describe(TargetWindow());
            case "actualForeground": return Describe(GetForegroundWindow());
            case "windows": return ListWindows();
            case "focusWindow": return FocusWindow(Str(p, "title"));
            case "screenshot": return Screenshot(Int(p, "maxWidth", 1280), Int(p, "maxHeight", 0), Int(p, "rx"), Int(p, "ry"), Int(p, "rw"), Int(p, "rh"), Int(p, "hideCursor") == 0, Int(p, "timing") == 1,
                p.ContainsKey("observation") ? (Dictionary<string, object>)p["observation"] : null);
            case "cursor": { POINT pt; GetCursorPos(out pt); return Pt(pt.X, pt.Y); }
            // The high bit is down now. The low bit could be an earlier click somewhere else.
            case "pressed": {
                int vk = GetSystemMetrics(23) != 0 ? 0x02 : 0x01;
                POINT pt;
                if ((GetAsyncKeyState(vk) & 0x8000) == 0 || !GetCursorPos(out pt)) return null;
                return Pt(pt.X, pt.Y);
            }
            case "move": return Move(Int(p, "x"), Int(p, "y"));
            case "click": return Click(Int(p, "x"), Int(p, "y"), Str(p, "button", "left"), Int(p, "count", 1), Str(p, "mods"), Str(p, "hitId"), p.ContainsKey("expectedForm") ? (object[])p["expectedForm"] : null, p.ContainsKey("editorEvidence") ? (object[])p["editorEvidence"] : null);
            case "focused":
                if (Str(p, "purpose") != "history") return Focused();
                try { return Focused(true); }
                catch (OperationCanceledException) { throw; }
                catch { return null; } // Never return provider errors or an incomplete history scope.
            case "verifyCanvasStroke": return VerifyCanvasStroke(Int(p, "surface"), ExpectedBrush(p), Int(p,"x"), Int(p,"y"));
            case "pointerPath": return PointerPath(p["points"] as object[], Int(p, "surface"), Int(p, "tool"), Str(p, "marker"),
                p.ContainsKey("canvas") ? (Dictionary<string, object>)p["canvas"] : null, Str(p, "hitId"));
            case "drag": return Drag(Int(p, "x1"), Int(p, "y1"), Int(p, "x2"), Int(p, "y2"));
            case "scroll": return Scroll(Int(p, "x"), Int(p, "y"), Int(p, "dy", 0), Int(p, "dx", 0));
            case "type": TypeText(Str(p, "text")); return true;
            case "keys": return Keys(Str(p, "combo"), p);
            case "parseKeys": return ParseCombo(Str(p, "combo")); // diagnostics and tests: the virtual keys, nothing pressed
            case "uiTree": return UiTree(Int(p, "max", 250), Int(p, "firstId", 1), Str(p, "title"), Str(p, "name"), true, p.ContainsKey("editorContext") && true.Equals(p["editorContext"]), Str(p, "panelFor"));
            case "ownAt": return OwnAt(Int(p, "x"), Int(p, "y")); // diagnostics and tests: nothing is sent
            case "invoke": return Invoke(Int(p, "id"), Expected(p));
            case "setValue": return SetValue(Int(p, "id"), Str(p, "text"), Expected(p));
            case "elementState": return ElementState(Int(p, "id"));
            case "elementRect": return ElementRect(Int(p, "id"));
            case "elementAt": return ElementAt(Int(p, "x"), Int(p, "y"));
            case "pointAt": return PointAt(Int(p, "x"), Int(p, "y"), Int(p, "budgetMs", 1500), Str(p, "purpose") == "click");
            case "sql": return Sql(Str(p, "query"));
            case "open":
                {
                    // Shell-execute: files, folders, URLs, ms-settings: URIs, and apps
                    // registered under App Paths ("chrome", "winword", "notepad").
                    var psi = new ProcessStartInfo(Str(p, "target"));
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                    return true;
                }
            case "reveal":
                Process.Start("explorer.exe", "/select,\"" + Str(p, "path").Replace("\"", "") + "\"");
                return true;
            default: throw new Exception("Unknown method " + method);
        }
    }

    // ---------------------------------------------------------------- windows
    static bool IsOwn(IntPtr h)
    {
        if (h == IntPtr.Zero) return false;
        uint pid; GetWindowThreadProcessId(h, out pid);
        return ownerPid != 0 && pid == ownerPid;
    }

    /**
     * The foreground window, ignoring the app's own windows. The user types requests into
     * the chat window, so it is usually in front: then the app they were in is the topmost app window
     * under it, which is where Windows keeps the window that was in front before.
     */
    static IntPtr ExternalForeground()
    {
        var fg = GetForegroundWindow();
        if (fg != IntPtr.Zero && !IsOwn(fg) && !IsShell(fg)) return fg;
        var top = TopAppWindow();
        return top != IntPtr.Zero ? top : remembered;
    }

    /** The desktop, taskbars, Start and the task switcher take the foreground but aren't the user's app. */
    static readonly HashSet<string> ShellClasses = new HashSet<string>(new string[] {
        "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "XamlExplorerHostIslandWindow",
        "MultitaskingViewFrame", "ForegroundStaging", "TaskSwitcherWnd", "Windows.UI.Core.CoreWindow", "NotifyIconOverflowWindow"
    });

    static bool IsShell(IntPtr h)
    {
        var cls = new StringBuilder(256);
        GetClassName(h, cls, 256);
        return ShellClasses.Contains(cls.ToString());
    }

    /** The first visible, titled, non-minimized app window in z-order (top first) that isn't the app's. */
    static IntPtr TopAppWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || IsIconic(h) || IsOwn(h) || IsShell(h)) return true;
            if (Title(h).Length == 0) return true;
            if ((GetWindowLong(h, -20) & 0x80) != 0) return true; // WS_EX_TOOLWINDOW
            int cloaked; // suspended UWP apps and windows on other virtual desktops
            if (DwmGetWindowAttribute(h, 14 /* DWMWA_CLOAKED */, out cloaked, 4) == 0 && cloaked != 0) return true;
            found = h;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    /**
     * The window to go back to when the app is in front: the remembered one, or the top app window
     * once that is gone (it was closed, or this is a new host). Never the app's own; zero if there
     * is no other app window.
     */
    static IntPtr Remembered()
    {
        if (remembered == IntPtr.Zero || !IsWindow(remembered) || IsOwn(remembered)) remembered = TopAppWindow();
        return remembered;
    }

    /** The window the agent is working in: the remembered one when the app is in front. Never the app's own. */
    static IntPtr TargetWindow()
    {
        var fg = GetForegroundWindow();
        if (fg != IntPtr.Zero && !IsOwn(fg)) return fg;
        return Remembered();
    }

    /**
     * The process's name as Process.ProcessName gives it (its image file without ".exe"), read from
     * the process itself: ProcessName lists every process on the machine first, about 5 ms a call.
     */
    static string ProcName(uint pid)
    {
        IntPtr proc = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (proc != IntPtr.Zero)
        {
            try
            {
                var sb = new StringBuilder(1024);
                int n = sb.Capacity;
                if (QueryFullProcessImageName(proc, 0, sb, ref n))
                {
                    var file = Path.GetFileName(sb.ToString());
                    return file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? file.Substring(0, file.Length - 4) : file;
                }
            }
            finally { CloseHandle(proc); }
        }
        try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
    }

    static string Title(IntPtr h)
    {
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, 512);
        return sb.ToString();
    }

    static object Describe(IntPtr h)
    {
        var d = new Dictionary<string, object>();
        if (h == IntPtr.Zero) { d["title"] = ""; d["process"] = ""; return d; }
        uint pid; GetWindowThreadProcessId(h, out pid);
        d["hwnd"] = h.ToInt64();
        d["pid"] = (int)pid;
        d["title"] = Title(h);
        d["process"] = ProcName(pid);
        var cls = new StringBuilder(64);
        if (GetClassName(h, cls, cls.Capacity) > 0 && cls.ToString() == "#32770") d["modal"] = true;
        d["elevated"] = IsElevated(pid);
        d["hostElevated"] = IsElevated((uint)Process.GetCurrentProcess().Id);
        d["monitor"] = MonitorRect(h, d);
        RECT r;
        if (GetWindowRect(h, out r)) d["bounds"] = Rect(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
        return d;
    }

    static bool IsElevated(uint pid)
    {
        IntPtr proc = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (proc == IntPtr.Zero) return true; // access denied: almost always an elevated process
        IntPtr tok;
        bool elevated = false;
        if (OpenProcessToken(proc, 0x8, out tok))
        {
            int val, len;
            if (GetTokenInformation(tok, 20, out val, 4, out len)) elevated = val != 0; // TokenElevation
            CloseHandle(tok);
        }
        CloseHandle(proc);
        return elevated;
    }

    static Dictionary<string, object> MonitorRect(IntPtr h, Dictionary<string, object> window = null)
    {
        var mon = MonitorFromWindow(h, 2); // MONITOR_DEFAULTTONEAREST
        if (window != null && mon != IntPtr.Zero) window["displayId"] = mon.ToInt64().ToString();
        var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        GetMonitorInfo(mon, ref mi);
        return Rect(mi.rcMonitor.Left, mi.rcMonitor.Top, mi.rcMonitor.Right - mi.rcMonitor.Left, mi.rcMonitor.Bottom - mi.rcMonitor.Top);
    }

    static object ListWindows()
    {
        var list = new List<object>();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || IsOwn(h)) return true;
            var t = Title(h);
            if (t.Length == 0) return true;
            if ((GetWindowLong(h, -20) & 0x80) != 0) return true; // WS_EX_TOOLWINDOW
            uint pid; GetWindowThreadProcessId(h, out pid);
            var d = new Dictionary<string, object>();
            d["hwnd"] = h.ToInt64(); d["pid"] = (int)pid;
            d["title"] = t; d["process"] = ProcName(pid); d["minimized"] = IsIconic(h);
            list.Add(d);
            return list.Count < 40;
        }, IntPtr.Zero);
        return list;
    }

    static bool Activate(IntPtr h)
    {
        if (h == IntPtr.Zero || !IsWindow(h)) return false;
        if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
        uint pid;
        uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        uint me = GetCurrentThreadId();
        // Any injected input makes us "the process that received the last input",
        // which lifts the foreground lock. F24 is a key no app binds; Alt would
        // open the target's menu bar.
        KeyTap(0x87);
        AttachThreadInput(me, fgThread, true);
        BringWindowToTop(h);
        bool ok = SetForegroundWindow(h);
        AttachThreadInput(me, fgThread, false);
        return ok;
    }

    /**
     * Before input: if the app has focus, hand it back to the window the agent works in. Fails
     * when focus can't leave the app (no other app window, or Windows refused the switch), so
     * keys and typing never go into the app's own window.
     */
    static object RestoreFocus()
    {
        var fg = GetForegroundWindow();
        if (fg != IntPtr.Zero && !IsOwn(fg)) return PrepareInput(fg);
        var back = Remembered();
        if (back == IntPtr.Zero) throw new Exception("No other app window is open, so there is nothing to send input to. Open the app or file first (open), or pick a window (focus_window).");
        Activate(back);
        // The switch can take a moment to show.
        for (int i = 0; i < 20 && GetForegroundWindow() != back; i++) System.Threading.Thread.Sleep(10);
        fg = GetForegroundWindow();
        if (fg != back) throw new Exception("Couldn't bring \"" + Title(back) + "\" back to the front, so nothing was sent. Pick the window with focus_window.");
        return PrepareInput(fg);
    }

    // The foreground can change between the controller's preflight and the
    // host receiving input. Recheck here, including after any hover delay.
    static IntPtr inputWindow;
    static RECT inputBounds;
    static bool haveBounds;
    static object PrepareInput(IntPtr h)
    {
        inputWindow = h;
        haveBounds = GetWindowRect(h, out inputBounds);
        return Describe(h);
    }

    static void CheckTarget(bool pointer = false)
    {
        CheckCancel();
        if (inputWindow == IntPtr.Zero) return;
        RECT r;
        if (GetForegroundWindow() != inputWindow ||
            (pointer && haveBounds && (!GetWindowRect(inputWindow, out r) || !r.Equals(inputBounds))))
            throw new Exception("The active window moved or changed. Call look_at_screen again before acting.");
    }

    /** Prefer a unique exact title, then an app name, then a partial title. Never guess between documents. */
    static IntPtr FindWindowByTitle(string title)
    {
        string needle = title.Trim();
        if (needle.Length == 0) throw new Exception("Give the window title or app name to focus.");
        var matches = new List<IntPtr>();
        int best = 0;
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || IsOwn(h)) return true;
            var t = Title(h);
            if (t.Length == 0) return true;
            uint pid; GetWindowThreadProcessId(h, out pid);
            int rank = t.Equals(needle, StringComparison.OrdinalIgnoreCase) ? 3 :
                ProcName(pid).Equals(needle, StringComparison.OrdinalIgnoreCase) ? 2 :
                t.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0 ? 1 : 0;
            if (rank == 0 || rank < best) return true;
            if (rank > best) matches.Clear();
            best = rank;
            matches.Add(h);
            return true;
        }, IntPtr.Zero);
        if (matches.Count == 0) throw new Exception("No open window matches " + title);
        if (matches.Count > 1) throw new Exception("Several windows match " + title + ". Pick a unique title from list_windows.");
        return matches[0];
    }

    static object FocusWindow(string title)
    {
        var found = FindWindowByTitle(title);
        if (GetForegroundWindow() != found) Activate(found);
        for (int i = 0; i < 30 && GetForegroundWindow() != found; i++) System.Threading.Thread.Sleep(10);
        CheckCancel();
        if (!IsWindow(found) || GetForegroundWindow() != found)
            throw new Exception("Could not bring the requested window to the front. Check list_windows before continuing.");
        remembered = found;
        return Describe(found);
    }

    // ---------------------------------------------------------------- capture
    static bool SameRect(Dictionary<string, object> a, Dictionary<string, object> b)
    {
        return Int(a,"x") == Int(b,"x") && Int(a,"y") == Int(b,"y") &&
            Int(a,"width") == Int(b,"width") && Int(a,"height") == Int(b,"height");
    }

    // A password check must not allocate or evict a model-visible element ID.
    // Check both sides of the read so that a form appearing during capture
    // cannot leave a buffered frame behind. Never fall back to screen pixels.
    static Dictionary<string, object> CheckObservation(IntPtr target, Dictionary<string, object> scope, bool status)
    {
        CheckCancel();
        uint affinity;
        if (target == IntPtr.Zero || TargetWindow() != target || IsOwn(target) || !IsWindowVisible(target) ||
            IsIconic(target) || !GetWindowDisplayAffinity(target, out affinity) || affinity != 0)
            throw new Exception("Window observation unavailable");
        var window = (Dictionary<string, object>)Describe(target);
        if (Str(scope, "id") != Str(window, "pid") + ":" + Str(window, "hwnd") ||
            (scope.ContainsKey("displayId") && Str(scope,"displayId") != Str(window,"displayId")) ||
            (true.Equals(window["elevated"]) && !true.Equals(window["hostElevated"])) ||
            !SameRect((Dictionary<string, object>)scope["bounds"], (Dictionary<string, object>)window["bounds"]) ||
            !SameRect((Dictionary<string, object>)scope["screen"], (Dictionary<string, object>)window["monitor"]))
            throw new Exception("Window observation changed");
        var root = AutomationElement.FromHandle(target);
        var password = new PropertyCondition(AutomationElement.IsPasswordProperty, true);
        if (status)
        {
            var progress = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ProgressBar),
                new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
            var modal = new PropertyCondition(WindowPattern.IsModalProperty, true);
            window["busy"] = false;
            foreach (AutomationElement item in root.FindAll(TreeScope.Subtree, new OrCondition(password, progress, modal)))
            {
                if (item.Current.IsPassword) throw new Exception("Window observation unavailable");
                if (item.Current.ControlType == ControlType.ProgressBar) window["busy"] = true;
                // Virtual descendants can advertise a modal pattern even in
                // an interactive document. Recheck the actual target on those
                // hints. Only a native modal invalidates the entire window.
                else if (!item.Current.IsOffscreen)
                    window[item.Current.NativeWindowHandle != 0 ? "modal" : "dialogHint"] = true;
            }
        }
        else if (root.FindFirst(TreeScope.Subtree, password) != null) throw new Exception("Window observation unavailable");
        CheckCancel();
        return window;
    }

    static void ObserveWindow(Graphics graphics, IntPtr target)
    {
        CheckCancel();
        var dc = graphics.GetHdc();
        try
        {
            if (!PrintWindow(target, dc, 2 /* PW_RENDERFULLCONTENT */))
                throw new Exception("Window observation unavailable");
        }
        finally { graphics.ReleaseHdc(dc); }
    }

    /**
     * The target window's monitor, or the region rx,ry,rw,rh (physical pixels) when rw and rh are
     * set, shrunk to fit maxWidth (and maxHeight, if set), never enlarged. The pointer can be omitted for region comparisons.
     */
    static object Screenshot(int maxWidth, int maxHeight, int rx, int ry, int rw, int rh, bool cursor, bool timing, Dictionary<string, object> observation)
    {
        var target = TargetWindow();
        if (observation != null)
        {
            cursor = false;
            if (rw <= 0 || rh <= 0 || (long)rw * rh > 36000000) throw new Exception("Invalid window observation bounds");
        }
        // No other app window at all: the monitor the app itself is on.
        var m = rw > 0 && rh > 0 ? Rect(rx, ry, rw, rh) : MonitorRect(target != IntPtr.Zero ? target : GetForegroundWindow());
        int x = (int)m["x"], y = (int)m["y"], w = (int)m["width"], h = (int)m["height"];
        int width = w, height = h, sx = 0, sy = 0;
        if (observation != null)
        {
            // PrintWindow ignores DC offsets. Render just this HWND in
            // GetWindowRect coordinates (including invisible resize borders),
            // then select the authorized display before encoding.
            var window = CheckObservation(target, observation, false);
            var b = (Dictionary<string, object>)window["bounds"];
            width = Int(b,"width"); height = Int(b,"height");
            sx = x - Int(b,"x"); sy = y - Int(b,"y");
            if (sx < 0 || sy < 0 || sx + w > width || sy + h > height || (long)width * height > 36000000)
                throw new Exception("Invalid window observation bounds");
        }
        using (var full = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(full))
            {
                if (observation == null) g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
                else ObserveWindow(g, target);
            }
            double scale = w > maxWidth ? (double)maxWidth / w : 1.0;
            if (maxHeight > 0 && h * scale > maxHeight) scale = (double)maxHeight / h;
            int ow = Math.Max(1, (int)Math.Round(w * scale)), oh = Math.Max(1, (int)Math.Round(h * scale));
            POINT cur = new POINT();
            if (observation == null) GetCursorPos(out cur);
            using (var outBmp = new Bitmap(ow, oh, PixelFormat.Format24bppRgb))
            {
                using (var g2 = Graphics.FromImage(outBmp))
                {
                    g2.InterpolationMode = observation == null ? InterpolationMode.HighQualityBicubic :
                        (width == w && height == h ? InterpolationMode.Bilinear : InterpolationMode.NearestNeighbor);
                    g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    if (observation == null) g2.DrawImage(full, 0, 0, ow, oh);
                    else g2.DrawImage(full, new Rectangle(0, 0, ow, oh), sx, sy, w, h, GraphicsUnit.Pixel);
                    if (cursor && cur.X >= x && cur.Y >= y && cur.X < x + w && cur.Y < y + h) DrawPointer(g2, (cur.X - x) * scale, (cur.Y - y) * scale, Math.Max(scale, 0.75));
                }
                if (observation != null)
                {
                    // Some surfaces acknowledge PrintWindow but supply no pixels.
                    bool visible = false;
                    for (int py = 0; !visible && py < oh; py += Math.Max(1, oh / 32))
                        for (int px = 0; px < ow; px += Math.Max(1, ow / 32))
                            if ((outBmp.GetPixel(px, py).ToArgb() & 0xffffff) != 0) { visible = true; break; }
                    if (!visible) throw new Exception("Window observation unavailable");
                }
                var jpeg = GetEncoder(ImageFormat.Jpeg);
                using (var ps = new EncoderParameters(1))
                using (var ms = new MemoryStream())
                {
                    ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 78L);
                    var encoding = timing ? Stopwatch.StartNew() : null;
                    outBmp.Save(ms, jpeg, ps);
                    var d = new Dictionary<string, object>();
                    d["data"] = Convert.ToBase64String(ms.ToArray());
                    if (encoding != null) d["encodingMs"] = encoding.Elapsed.TotalMilliseconds;
                    d["mime"] = "image/jpeg";
                    d["imageWidth"] = ow; d["imageHeight"] = oh;
                    d["screen"] = m;
                    d["window"] = observation == null ? Describe(target) : CheckObservation(target, observation, true);
                    if (observation == null) d["cursor"] = Pt(cur.X, cur.Y);
                    return d;
                }
            }
        }
    }

    /** An arrow pointer (white, black outline) with its tip at x,y; screen capture leaves the real one out. */
    static void DrawPointer(Graphics g, double x, double y, double k)
    {
        var pts = new PointF[] {
            new PointF(0, 0), new PointF(0, 17), new PointF(4.5f, 13), new PointF(7.5f, 19.5f),
            new PointF(10, 18.5f), new PointF(7, 12), new PointF(12, 12)
        };
        for (int i = 0; i < pts.Length; i++) pts[i] = new PointF((float)(x + pts[i].X * k), (float)(y + pts[i].Y * k));
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.FillPolygon(Brushes.White, pts);
        using (var pen = new Pen(Color.Black, (float)Math.Max(1.0, k))) g.DrawPolygon(pen, pts);
    }

    static ImageCodecInfo GetEncoder(ImageFormat f)
    {
        foreach (var c in ImageCodecInfo.GetImageDecoders()) if (c.FormatID == f.Guid) return c;
        return null;
    }

    // ---------------------------------------------------------------- input
    static void Send(params INPUT[] inputs) { SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }

    static INPUT Mouse(uint flags, uint data)
    {
        var i = new INPUT(); i.type = INPUT_MOUSE; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i;
    }

    static INPUT Key(ushort vk, ushort scan, uint flags)
    {
        var i = new INPUT(); i.type = INPUT_KEYBOARD; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i;
    }

    static void KeyTap(ushort vk) { Send(Key(vk, 0, 0), Key(vk, 0, KEYEVENTF_KEYUP)); }

    /** Move the pointer, plus a zero-length move event so hover handlers see it arrive. */
    static object Move(int x, int y)
    {
        CheckTarget(true);
        SetCursorPos(x, y);
        Send(Mouse(0x1 /* MOUSEEVENTF_MOVE */, 0));
        return Pt(x, y);
    }

    /** Whether the window under a screen point is one of the app's own (its click-through overlay doesn't count). */
    static bool OwnAt(int x, int y)
    {
        return IsOwn(GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2 /* GA_ROOT */));
    }

    /**
     * Mouse input goes to the window under the pointer, whatever has focus, and screenshots leave
     * the app's own windows out, so the model can't see that one is there. Call with the pointer
     * already moved to x,y: the app's overlay takes the mouse only while the pointer is on one of
     * its controls and lets go a moment after it leaves, so wait briefly. If one of the app's
     * windows is still under the point, put the pointer back at "from" and refuse.
     */
    static void RefuseOwnAt(int x, int y, POINT from)
    {
        for (int i = 0; i < 15; i++)
        {
            if (!OwnAt(x, y)) return;
            System.Threading.Thread.Sleep(10);
        }
        SetCursorPos(from.X, from.Y);
        throw new Exception("The chat window covers that point (screenshots leave it out), so nothing was sent there. Ask the user to move or minimize it.");
    }

    /** "mods": comma-separated modifier names (ctrl, shift, alt, cmd = ctrl), held for the clicks. */
    static object Click(int x, int y, string button, int count, string mods, string hitId = "", object[] expectedForm = null, object[] editorEvidence = null)
    {
        var held = new List<ushort>();
        foreach (var m in (mods ?? "").ToLowerInvariant().Split(','))
        {
            if (m.Length == 0) continue;
            ushort vk;
            if (!Vk.TryGetValue(m, out vk) || (vk != 0x10 && vk != 0x11 && vk != 0x12 && vk != 0x5B)) throw new Exception("Unknown modifier \"" + m + "\"");
            if (!held.Contains(vk)) held.Add(vk);
        }
        var rawPoint = IntPtr.Zero;
        if (hitId.Length == 0)
        {
            if (expectedForm != null || editorEvidence != null) throw new Exception("Missing verified target");
            bool moved = false;
            try
            {
                CheckClickWindow();
                if (PhysicalInput()) throw new ClickFailure("target_changed");
                var point = new POINT { X = x, Y = y };
                rawPoint = WindowFromPoint(point);
                if (IsOwn(GetAncestor(rawPoint, 2))) throw new ClickFailure("target_changed");
                if (!SetCursorPos(x, y)) throw new ClickFailure("provider_failed");
                moved = true;
                System.Threading.Thread.Sleep(30);
                CheckClickWindow();
                POINT at;
                if (!GetCursorPos(out at) || at.X != x || at.Y != y || PhysicalInput())
                {
                    moved = false;
                    throw new ClickFailure("target_changed");
                }
                if (WindowFromPoint(point) != rawPoint) throw new ClickFailure("target_changed");
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception error)
            {
                CheckCancel();
                var failure = new Dictionary<string, object>();
                failure["reason"] = ClickReason(error);
                if (moved) failure["moved"] = Pt(x, y);
                return failure;
            }
        }
        else
        {
            // Only this pre-press section may report a verified move without
            // delivery. After any key or button event the outcome is uncertain.
            bool moved = false;
            try
            {
                CheckClickWindow();
                if (PhysicalInput()) throw new ClickFailure("target_changed");
                if (!SetCursorPos(x, y)) throw new ClickFailure("provider_failed");
                moved = true;
                // Prime Chromium's asynchronous accessibility hit cache. This
                // first answer may describe the element under the previous hover.
                AutomationElement.FromPoint(new System.Windows.Point(x, y));
                System.Threading.Thread.Sleep(30);
                CheckClickWindow();
                if (expectedForm != null && !MatchesForm(expectedForm)) throw new ClickFailure("target_changed");
                if (editorEvidence != null) CheckEditorEvidence(editorEvidence);
                var hit = LabelledHit(inputWindow, x, y, 1500);
                if (Str(hit, "hitId") != hitId ||
                    (expectedForm != null && (button != "left" || count != 1 || held.Count != 0)))
                    throw new ClickFailure("target_changed");
                CheckClickWindow();
                POINT at;
                if (!GetCursorPos(out at) || at.X != x || at.Y != y || PhysicalInput())
                {
                    moved = false;
                    throw new ClickFailure("target_changed");
                }
                if (GetAncestor(WindowFromPoint(at), 2) != inputWindow) throw new ClickFailure("target_changed");
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception error)
            {
                CheckCancel();
                var failure = new Dictionary<string, object>();
                failure["reason"] = ClickReason(error);
                POINT at;
                if (moved && GetCursorPos(out at) && at.X == x && at.Y == y && !PhysicalInput())
                    failure["moved"] = Pt(x, y);
                return failure;
            }
        }
        uint down = MOUSEEVENTF_LEFTDOWN, up = MOUSEEVENTF_LEFTUP;
        if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
        else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
        foreach (var vk in held) Send(Key(vk, 0, vk == 0x5B ? KEYEVENTF_EXTENDEDKEY : 0));
        try
        {
            for (int i = 0; i < Math.Min(3, Math.Max(1, count)); i++)
            {
                if (i > 0 || held.Count != 0)
                {
                    // A modifier or preceding press can change the UI. A failure here is
                    // partial delivery, never a safe pre-press rejection.
                    try
                    {
                        CheckClickWindow();
                        if (hitId.Length != 0 && Str(LabelledHit(inputWindow, x, y, 1500), "hitId") != hitId)
                            throw new ClickFailure("target_changed");
                        CheckClickWindow();
                        POINT at;
                        if (!GetCursorPos(out at) || at.X != x || at.Y != y || PhysicalInput(held) ||
                            (hitId.Length == 0 ? WindowFromPoint(at) != rawPoint : GetAncestor(WindowFromPoint(at), 2) != inputWindow))
                            throw new ClickFailure("target_changed");
                        CheckCancel();
                    }
                    catch { throw new Exception("Uncertain click delivery. Do not retry."); }
                }
                else CheckCancel();
                var pair = new INPUT[] { Mouse(down, 0), Mouse(up, 0) };
                uint sent = SendInput(2, pair, Marshal.SizeOf(typeof(INPUT)));
                if (sent != 2)
                {
                    if (sent == 1) Send(Mouse(up, 0));
                    throw new Exception("Uncertain click delivery. Do not retry.");
                }
                System.Threading.Thread.Sleep(45);
            }
        }
        finally
        {
            // Never leave a modifier held.
            for (int i = held.Count - 1; i >= 0; i--) Send(Key(held[i], 0, KEYEVENTF_KEYUP | (held[i] == 0x5B ? KEYEVENTF_EXTENDEDKEY : 0)));
        }
        return Pt(x, y);
    }

    // Invoked by a fresh helper if the serial host timed out or died.
    public static void ReleaseStroke(string marker)
    {
        if (!File.Exists(marker)) return;
        if ((GetAsyncKeyState(1) & 0x8000) != 0) ReleaseButton();
        File.Delete(marker);
    }

    static void ReleaseButton()
    {
        for (int i = 0; i < 3; ++i)
        {
            if (SendInput(1, new INPUT[] { Mouse(MOUSEEVENTF_LEFTUP, 0) }, Marshal.SizeOf(typeof(INPUT))) == 1) return;
            System.Threading.Thread.Sleep(8);
        }
        throw new Exception("Windows refused the pointer release");
    }

    // Keep the press and its release in one serial request. A cancel invalidates
    // queued requests, so a separate "release" could itself be dropped.
    static object PointerPath(object[] points, int surface, int tool, string marker, Dictionary<string, object> canvas = null, string hitId = "")
    {
        if (points == null || points.Length < 2 || points.Length > 192 || inputWindow == IntPtr.Zero || !haveBounds)
            throw new Exception("No prepared path or window");
        var clock = new Stopwatch();
        bool held = false;
        POINT last = new POINT();
        try
        {
            foreach (var item in points)
            {
                var point = (Dictionary<string, object>)item;
                int ms = Int(point, "ms");
                if (ms < 0 || ms > 2000) throw new Exception("Invalid path duration");
                int wait = ms - (int)clock.ElapsedMilliseconds;
                if (wait > 0) System.Threading.Thread.Sleep(Math.Min(wait, 16));
                CheckTarget(true);
                POINT pos;
                if (held && (!GetCursorPos(out pos) || Math.Abs(pos.X - last.X) > 3 || Math.Abs(pos.Y - last.Y) > 3))
                    throw new Exception("Pointer takeover");
                var next = new POINT { X = Int(point, "x"), Y = Int(point, "y") };
                if (GetAncestor(WindowFromPoint(next), 2) != inputWindow)
                    throw new Exception("Another window covers the path");
                if (!held && (GetAsyncKeyState(1) & 0x8000) != 0) throw new Exception("Pointer takeover");
                if (!SetCursorPos(next.X, next.Y)) throw new Exception("Could not move to path");
                last = next;
                if (!held)
                {
                    System.Threading.Thread.Sleep(30);
                    if (hitId.Length > 0)
                    {
                        // A direct hit binds the canvas, its bounds, document and
                        // native owner. Recheck it after hover before pressing.
                        if (surface != 0 || tool != 0 || canvas != null ||
                            Str(LabelledHit(inputWindow, next.X, next.Y, 1500), "hitId") != hitId)
                            throw new Exception("The drawing surface changed before the press");
                    }
                    else if (canvas != null)
                    {
                        var brush = ExpectedBrush(canvas);
                        if (Int(brush, "id") != tool || Str(canvas, "hitId").Length == 0 ||
                            VerifyCanvasStroke(surface, brush, next.X, next.Y, points) != Str(canvas, "hitId"))
                            throw new Exception("The drawing canvas or tool changed before the press");
                    }
                    else if (surface != 0) CheckPathSurface(surface, tool, next.X, next.Y);
                    CheckTarget(true);
                    if (GetAncestor(WindowFromPoint(next), 2) != inputWindow)
                        throw new Exception("Another window covers the path");
                    if (!GetCursorPos(out pos) || !pos.Equals(next) || (GetAsyncKeyState(1) & 0x8000) != 0)
                        throw new Exception("Pointer takeover");
                    if (SendInput(1, new INPUT[] { Mouse(MOUSEEVENTF_LEFTDOWN, 0) }, Marshal.SizeOf(typeof(INPUT))) != 1)
                        throw new Exception("Windows refused the pointer press");
                    held = true;
                    File.WriteAllText(marker, "");

                    clock.Start();
                }
            }
        }
        finally
        {
            if (held)
            {
                ReleaseButton();
                File.Delete(marker);
            }
        }
        return true;
    }

    static object Drag(int x1, int y1, int x2, int y2)
    {
        CheckTarget(true);
        POINT from; GetCursorPos(out from);
        SetCursorPos(x1, y1); System.Threading.Thread.Sleep(40);
        RefuseOwnAt(x1, y1, from);
        CheckTarget(true);
        Send(Mouse(MOUSEEVENTF_LEFTDOWN, 0));
        try
        {
            for (int s = 1; s <= 12; s++)
            {
                CheckCancel();
                SetCursorPos(x1 + (x2 - x1) * s / 12, y1 + (y2 - y1) * s / 12);
                System.Threading.Thread.Sleep(15);
            }
        }
        finally { Send(Mouse(MOUSEEVENTF_LEFTUP, 0)); } // never leave the button held
        return Pt(x2, y2);
    }

    static object Scroll(int x, int y, int dy, int dx)
    {
        CheckTarget(true);
        POINT from; GetCursorPos(out from);
        SetCursorPos(x, y); System.Threading.Thread.Sleep(20);
        RefuseOwnAt(x, y, from);
        CheckTarget(true);
        if (dy != 0) Send(Mouse(MOUSEEVENTF_WHEEL, unchecked((uint)(-dy * 120))));
        if (dx != 0) Send(Mouse(MOUSEEVENTF_HWHEEL, unchecked((uint)(dx * 120))));
        return true;
    }

    static void CheckField(AutomationElement field, IntPtr window)
    {
        CheckCancel();
        if (GetForegroundWindow() != window || !Automation.Compare(field, AutomationElement.FocusedElement))
            throw new Exception("Focus changed during text entry. Check for partial input before continuing.");
    }

    static void TypeText(string text, AutomationElement field = null, IntPtr window = default(IntPtr))
    {
        // A short Unicode run goes into the input queue in one call. Keep
        // surrogate pairs together and check Stop and the window between runs.
        for (int i = 0; i < text.Length;)
        {
            CheckTarget();
            if (field != null) CheckField(field, window);
            char c = text[i];
            if (c == '\r') { i++; continue; }
            if (c == '\n' || c == '\t')
            {
                KeyTap((ushort)(c == '\n' ? 0x0D : 0x09));
                i++;
            }
            else
            {
                int start = i;
                while (i < text.Length && i - start < 8 && text[i] != '\r' && text[i] != '\n' && text[i] != '\t')
                    i += char.IsSurrogatePair(text, i) ? 2 : 1;
                var keys = new INPUT[2 * (i - start)];
                for (int j = start; j < i; j++)
                {
                    keys[2 * (j - start)] = Key(0, text[j], KEYEVENTF_UNICODE);
                    keys[2 * (j - start) + 1] = Key(0, text[j], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
                }
                if (SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT))) != keys.Length)
                    throw new Exception("Windows did not accept all the text. Check for partial input before continuing.");
            }
            System.Threading.Thread.Sleep(4);
        }
    }

    static readonly Dictionary<string, ushort> Vk = BuildVk();
    static readonly HashSet<ushort> Extended = new HashSet<ushort>(new ushort[] { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C });

    static Dictionary<string, ushort> BuildVk()
    {
        var m = new Dictionary<string, ushort>();
        m["ctrl"] = 0x11; m["control"] = 0x11; m["shift"] = 0x10; m["alt"] = 0x12; m["option"] = 0x12;
        m["win"] = 0x5B; m["windows"] = 0x5B; m["meta"] = 0x5B; m["super"] = 0x5B; m["cmd"] = 0x11; m["command"] = 0x11;
        m["enter"] = 0x0D; m["return"] = 0x0D; m["esc"] = 0x1B; m["escape"] = 0x1B; m["tab"] = 0x09; m["space"] = 0x20;
        m["backspace"] = 0x08; m["delete"] = 0x2E; m["del"] = 0x2E; m["insert"] = 0x2D;
        m["up"] = 0x26; m["down"] = 0x28; m["left"] = 0x25; m["right"] = 0x27;
        m["home"] = 0x24; m["end"] = 0x23; m["pageup"] = 0x21; m["pagedown"] = 0x22;
        m["arrowup"] = 0x26; m["arrowdown"] = 0x28; m["arrowleft"] = 0x25; m["arrowright"] = 0x27;
        m["pgup"] = 0x21; m["pgdn"] = 0x22; m["ins"] = 0x2D; m["pause"] = 0x13; m["numlock"] = 0x90; m["scrolllock"] = 0x91;
        m["printscreen"] = 0x2C; m["capslock"] = 0x14; m["menu"] = 0x5D; m["apps"] = 0x5D;
        // Punctuation, by name or as the character (US layout keys).
        m["plus"] = 0xBB; m["equal"] = 0xBB; m["equals"] = 0xBB; m["="] = 0xBB;
        m["minus"] = 0xBD; m["-"] = 0xBD; m["comma"] = 0xBC; m[","] = 0xBC; m["period"] = 0xBE; m["dot"] = 0xBE; m["."] = 0xBE;
        m["slash"] = 0xBF; m["/"] = 0xBF; m["semicolon"] = 0xBA; m[";"] = 0xBA; m["backslash"] = 0xDC; m["\\"] = 0xDC;
        m["bracketleft"] = 0xDB; m["["] = 0xDB; m["bracketright"] = 0xDD; m["]"] = 0xDD;
        m["quote"] = 0xDE; m["apostrophe"] = 0xDE; m["'"] = 0xDE;
        m["backquote"] = 0xC0; m["backtick"] = 0xC0; m["grave"] = 0xC0; m[((char)0x60).ToString()] = 0xC0;
        for (int i = 1; i <= 24; i++) m["f" + i] = (ushort)(0x6F + i);
        for (char c = 'a'; c <= 'z'; c++) m[c.ToString()] = (ushort)char.ToUpperInvariant(c);
        for (char c = '0'; c <= '9'; c++) m[c.ToString()] = (ushort)c;
        return m;
    }

    /** "ctrl+shift+t", "ctrl+/", "ctrl++" (the plus key) and "+" as virtual keys, in press order. */
    static List<ushort> ParseCombo(string combo)
    {
        var s = combo.ToLowerInvariant().Replace(" ", "");
        var parts = new List<string>();
        if (s == "+") parts.Add("plus");
        else
        {
            bool plusLast = s.EndsWith("++");
            if (plusLast) s = s.Substring(0, s.Length - 2);
            parts.AddRange(s.Split('+'));
            if (plusLast) parts.Add("plus");
        }
        var vks = new List<ushort>();
        foreach (var part in parts)
        {
            if (part.Length == 0) continue;
            ushort vk;
            if (!Vk.TryGetValue(part, out vk)) throw new Exception("Unknown key \"" + part + "\" in " + combo);
            vks.Add(vk);
        }
        if (vks.Count == 0) throw new Exception("No key in " + combo);
        return vks;
    }

    static object Keys(string combo, Dictionary<string, object> check = null)
    {
        if (check != null && (check.ContainsKey("focusId") || check.ContainsKey("scopeId")))
        {
            try
            {
                CheckClickWindow();
                if (check.ContainsKey("expectedForm") && !MatchesForm((object[])check["expectedForm"]))
                    throw new ClickFailure("target_changed");
                if (check.ContainsKey("editorEvidence")) CheckEditorEvidence((object[])check["editorEvidence"]);
                if (check.ContainsKey("hitId"))
                {
                    var hit = LabelledHit(inputWindow, Int(check,"x"), Int(check,"y"), 1500);
                    if (Str(hit, "hitId") != Str(check, "hitId")) throw new ClickFailure("target_changed");
                }
                if (check.ContainsKey("scopeId") || (!check.ContainsKey("hitId") && !check.ContainsKey("expectedForm")))
                {
                    if (inputWindow == IntPtr.Zero || Str(check, "scopeId").Length == 0)
                        throw new ClickFailure("missing_identity");
                    var live = Focused(true);
                    if (live == null || Str(live, "id") != Str(check, "focusId") || Str(live, "scopeId") != Str(check, "scopeId"))
                        throw new ClickFailure("target_changed");
                }
                else
                {
                    var focus = AutomationElement.FocusedElement;
                    if (focus == null || RuntimeIdentity(focus) != Str(check, "focusId") || !focus.Current.IsEnabled)
                        throw new ClickFailure("target_changed");
                }
                if (PhysicalInput()) throw new ClickFailure("target_changed");
                CheckClickWindow();
                CheckCancel();
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception error)
            {
                CheckCancel();
                return new Dictionary<string, object> { { "reason", ClickReason(error) } };
            }
        }
        else CheckTarget();
        var vks = ParseCombo(combo);
        var seq = new List<INPUT>();
        foreach (var vk in vks) seq.Add(Key(vk, 0, Extended.Contains(vk) ? KEYEVENTF_EXTENDEDKEY : 0));
        for (int i = vks.Count - 1; i >= 0; i--) seq.Add(Key(vks[i], 0, KEYEVENTF_KEYUP | (Extended.Contains(vks[i]) ? KEYEVENTF_EXTENDEDKEY : 0)));
        CheckCancel();
        var events = seq.ToArray();
        uint sent = SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(INPUT)));
        if (sent != events.Length)
        {
            // Release only keys whose down event landed without a matching up.
            // Never replay a partially delivered submission.
            int held = Math.Min((int)sent, events.Length - (int)sent);
            if (held > 0) Send(seq.GetRange(events.Length - held, held).ToArray());
            throw new Exception("Uncertain key delivery. Do not retry.");
        }
        return true;
    }

    // ---------------------------------------------------------------- UI Automation
    static readonly HashSet<ControlType> Interactive = new HashSet<ControlType>(new ControlType[] {
        ControlType.Button, ControlType.CheckBox, ControlType.ComboBox, ControlType.Edit, ControlType.Hyperlink,
        ControlType.ListItem, ControlType.MenuItem, ControlType.RadioButton, ControlType.Slider, ControlType.Spinner,
        ControlType.TabItem, ControlType.TreeItem, ControlType.SplitButton, ControlType.DataItem, ControlType.MenuBar,
        ControlType.Document
    });

    static Condition treeCondition, snapCondition; // built on first use (serial lane only)

    // These can supply editor context but are never actionable by role alone.
    static readonly ControlType[] WorkspaceTypes = { ControlType.Group, ControlType.Pane, ControlType.Image };

    /** Not offscreen AND one of the control types we report, so UI Automation filters before marshalling. */
    static Condition TypeCondition(bool withText, bool snapOnly, bool editorContext = false)
    {
        var types = new List<Condition>();
        foreach (var ct in Interactive)
        {
            if (snapOnly && (ct == ControlType.Document || ct == ControlType.MenuBar)) continue;
            types.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ct));
        }
        if (editorContext)
            foreach (var ct in WorkspaceTypes)
                types.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ct));
        if (withText)
        {
            types.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
            types.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Window));
        }
        return new AndCondition(new PropertyCondition(AutomationElement.IsOffscreenProperty, false), new OrCondition(types.ToArray()));
    }

    /**
     * Search under "root" for "cond", one top-level branch at a time: the tree
     * walker steps from branch to branch, and FindAll searches inside each
     * (a single call for native UIA providers such as Chromium, WPF and XAML,
     * where a manual walk costs 2-3x more). Stops between branches once
     * "budgetMs" has passed (the first branch is always searched) or when
     * "visit" returns false. Call with "cr" active. True when it stopped early.
     * Measured on legacy MSAA-proxied trees (WinForms, Win32), each node costs
     * ~15 ms whichever way it is read, so only a budget keeps those bounded.
     */
    static bool FindInBranches(AutomationElement root, Condition cond, CacheRequest cr, int budgetMs, Func<AutomationElement, bool> visit)
    {
        var clock = Stopwatch.StartNew();
        var walker = TreeWalker.ControlViewWalker;
        AutomationElement branch = null;
        try { branch = walker.GetFirstChild(root, cr); } catch { return true; }
        bool first = true;
        while (branch != null)
        {
            CheckCancel();
            if (!first && clock.ElapsedMilliseconds > budgetMs) return true;
            first = false;
            AutomationElementCollection found = null;
            try { found = branch.FindAll(TreeScope.Subtree, cond); } catch { return true; } // the branch went away mid-walk
            if (found != null)
                foreach (AutomationElement el in found)
                    if (!visit(el)) return true;
            try { branch = walker.GetNextSibling(branch, cr); } catch { return true; }
        }
        return false;
    }

    /**
     * Interactive controls (then short text labels) of the target window, up to
     * "max", within about UiTreeBudgetMs (see FindInBranches); the result says
     * "truncated" when either limit cut the search short. Ids continue from
     * the last list (or "firstId", which the caller keeps across host restarts).
     * Never the app's own window, so no id ever names one of its controls.
     */
    const int UiTreeBudgetMs = 2500;
    static object UiTree(int max, int firstId, string title, string nameFilter, bool retain = true, bool editorContext = false, string panelFor = "")
    {
        if (firstId > nextElementId) nextElementId = firstId;
        var target = title.Length > 0 ? FindWindowByTitle(title) : TargetWindow();
        if (target == IntPtr.Zero || IsOwn(target)) throw new Exception("No foreground window");
        if (treeCondition == null) treeCondition = TypeCondition(true, false);
        var condition = editorContext ? TypeCondition(true, false, true) : treeCondition;
        var clock = Stopwatch.StartNew();
        var root = AutomationElement.FromHandle(target);
        var cr = ControlCache();
        string[] words = nameFilter.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
        var outList = new List<object>();
        var texts = new List<object>();
        bool truncated = false;
        AutomationElement localTarget = null;
        bool modal = true.Equals(root.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true));
        using (cr.Activate())
        {
            truncated = FindInBranches(root, condition, cr, UiTreeBudgetMs, delegate (AutomationElement el)
            {
                ControlType ct;
                string name;
                System.Windows.Rect r;
                try { ct = el.Cached.ControlType; name = el.Cached.Name ?? ""; r = el.Cached.BoundingRectangle; }
                catch { return false; }
                // Check dialogs before applying the caller's label filter.
                if (ct == ControlType.Window && true.Equals(CachedProp(el, WindowPattern.IsModalProperty))) modal = true;
                if (r.IsEmpty || r.Width < 2 || r.Height < 2) return true;
                foreach (string word in words) if (name.IndexOf(word, StringComparison.OrdinalIgnoreCase) < 0) return true;
                bool interactive = Interactive.Contains(ct);
                // Full policy reads and their pre-press rechecks must see
                // form labels even when they exceed the observation quota.
                bool full = max == 400 && words.Length == 0 && title.Length == 0;
                bool label = ct == ControlType.Text && name.Length > 0 && (full || name.Length < 80);
                bool workspace = editorContext && Array.IndexOf(WorkspaceTypes, ct) >= 0 && !string.IsNullOrWhiteSpace(name);
                if (!interactive && !label && !workspace) return true;
                if (!full && words.Length == 0 && label && texts.Count > max / 3) return true;
                int id = 0;
                if (retain)
                {
                    id = nextElementId++;
                    elements[id] = Tuple.Create(target, el);
                    elementOrder.Enqueue(id);
                    while (elementOrder.Count > MaxKept) elements.Remove(elementOrder.Dequeue());
                }
                var d = new Dictionary<string, object>();
                d["id"] = id;
                var ids = CachedProp(el, AutomationElement.RuntimeIdProperty) as int[];
                if (ids != null && ids.Length > 0) d["nativeId"] = string.Join(".", ids);
                d["type"] = ct.ProgrammaticName.Replace("ControlType.", "");
                d["name"] = name.Length > 120 ? name.Substring(0, 120) : name;
                d["x"] = (int)r.X; d["y"] = (int)r.Y; d["width"] = (int)r.Width; d["height"] = (int)r.Height;
                bool enabled = true; try { enabled = el.Cached.IsEnabled; } catch { }
                if (!enabled) d["disabled"] = true;
                if (interactive || workspace) AddState(el, ct, d);
                if (panelFor.Length > 0 && Str(d, "nativeId") == panelFor) localTarget = el;
                if (interactive || workspace) outList.Add(d); else texts.Add(d);
                return outList.Count + texts.Count < max;
            });
        }
        outList.AddRange(texts);
        if (localTarget != null && !truncated && !modal)
            ScopePanel(root, localTarget, panelFor, condition, outList, clock);
        var res = new Dictionary<string, object>();
        var window = (Dictionary<string, object>)Describe(target);
        if (modal) window["modal"] = true;
        res["window"] = window;
        res["elements"] = outList;
        if (truncated) res["truncated"] = true;
        res["ms"] = clock.ElapsedMilliseconds;
        return res;
    }

    // Scope only after the full window scan, including sibling dialogs and
    // duplicate identities. Retain the window projection if no panel is proven.
    static void ScopePanel(AutomationElement root, AutomationElement target, string id, Condition condition,
        List<object> items, Stopwatch clock)
    {
        Dictionary<string, object> match = null;
        foreach (Dictionary<string, object> item in items)
            if (Str(item, "nativeId") == id)
            {
                if (match != null) return;
                match = item;
            }
        var rootId = RuntimeIdentity(root);
        var node = target;
        AutomationElement panel = null;
        // UIA_AriaRolePropertyId is not exposed by older .NET UIA clients.
        var ariaRole = AutomationProperty.LookupById(30101);
        for (int depth = 0; depth < 32; depth++)
        {
            CheckLookup(clock, UiTreeBudgetMs);
            node = TreeWalker.RawViewWalker.GetParent(node);
            if (node == null) return;
            if (RuntimeIdentity(node) == rootId) break;
            if (depth == 31) return;
            var kind = node.Current.ControlType;
            if (ariaRole != null && "form".Equals(node.GetCurrentPropertyValue(ariaRole))) panel = node;
            if (panel == null && (kind == ControlType.ToolBar ||
                ((kind == ControlType.Group || kind == ControlType.Pane) && !string.IsNullOrEmpty(node.Current.Name))))
                panel = node;
        }
        if (panel == null) return;
        var ids = new HashSet<string>();
        foreach (AutomationElement child in panel.FindAll(TreeScope.Descendants, condition))
        {
            CheckLookup(clock, UiTreeBudgetMs);
            ids.Add(RuntimeIdentity(child));
        }
        if (!ids.Contains(id)) throw new ClickFailure("target_changed");
        match["panelId"] = RuntimeIdentity(panel);
        items.RemoveAll(o => {
            var key = Str((Dictionary<string, object>)o, "nativeId");
            return key.Length > 0 && !ids.Contains(key);
        });
    }

    static CacheRequest ControlCache()
    {
        var cr = new CacheRequest();
        cr.Add(AutomationElement.RuntimeIdProperty);
        cr.Add(AutomationElement.NameProperty);
        cr.Add(AutomationElement.ControlTypeProperty);
        cr.Add(AutomationElement.BoundingRectangleProperty);
        cr.Add(AutomationElement.IsEnabledProperty);
        // Control state, fetched in the same cross-process call; unsupported patterns read as NotSupported.
        cr.Add(AutomationElement.IsPasswordProperty);
        cr.Add(WindowPattern.IsModalProperty);
        cr.Add(ValuePattern.ValueProperty);
        cr.Add(RangeValuePattern.ValueProperty);
        cr.Add(TogglePattern.ToggleStateProperty);
        cr.Add(SelectionItemPattern.IsSelectedProperty);
        cr.Add(ExpandCollapsePattern.ExpandCollapseStateProperty);
        cr.TreeScope = TreeScope.Element;
        return cr;
    }

    // Fetch current state directly from one retained element. The list snapshot
    // is stale after an action and walking the whole window can take seconds.
    static object ElementState(int id)
    {
        var current = Element(id, true).GetUpdatedCache(ControlCache());
        var c = current.Cached;
        var r = c.BoundingRectangle;
        if (r.IsEmpty || r.Width < 2 || r.Height < 2) return null;
        var d = new Dictionary<string, object>();
        d["id"] = id; d["type"] = c.ControlType.ProgrammaticName.Replace("ControlType.", "");
        d["name"] = Clip(c.Name ?? "", 120);
        d["x"] = (int)r.X; d["y"] = (int)r.Y;
        d["width"] = (int)r.Width; d["height"] = (int)r.Height;
        d["disabled"] = !c.IsEnabled;
        try { d["nativeId"] = RuntimeIdentity(current); }
        catch (OperationCanceledException) { throw; }
        catch { } // Absent identity cannot authorize a point-based invocation.
        AddState(current, c.ControlType, d);
        return d;
    }

    /** A cached property, or null where the element doesn't support it. */
    static object CachedProp(AutomationElement el, AutomationProperty prop)
    {
        try
        {
            var v = el.GetCachedPropertyValue(prop, true);
            return v == AutomationElement.NotSupported ? null : v;
        }
        catch { return null; }
    }

    /** One line of text, at most "max" characters. */
    static string Clip(string s, int max)
    {
        s = s.Replace("\r\n", " ").Replace('\n', ' ').Replace('\r', ' ').Replace('\t', ' ');
        return s.Length > max ? s.Substring(0, max) + "…" : s;
    }

    /** Controls whose value is worth showing (a link's value is its URL, a button's rarely anything). */
    static readonly HashSet<ControlType> Valued = new HashSet<ControlType>(new ControlType[] {
        ControlType.Edit, ControlType.ComboBox, ControlType.Spinner, ControlType.Slider, ControlType.Document
    });

    /** value, checked, selected, expanded from the cached pattern properties. */
    static void AddState(AutomationElement el, ControlType ct, Dictionary<string, object> d)
    {
        var pw = CachedProp(el, AutomationElement.IsPasswordProperty);
        bool password = !(pw is bool) || (bool)pw;
        if (true.Equals(pw)) d["sensitive"] = true;
        var v = Valued.Contains(ct) ? CachedProp(el, ValuePattern.ValueProperty) as string : null;
        if (!password && v != null) PutValue(d, v);
        else if (!password && Valued.Contains(ct))
        {
            var rv = CachedProp(el, RangeValuePattern.ValueProperty);
            if (rv is double) d["value"] = Math.Round((double)rv, 2).ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        var ts = CachedProp(el, TogglePattern.ToggleStateProperty);
        if (ts is ToggleState) d["checked"] = (ToggleState)ts == ToggleState.On ? (object)true : (ToggleState)ts == ToggleState.Off ? (object)false : "mixed";
        var sel = CachedProp(el, SelectionItemPattern.IsSelectedProperty);
        if (sel is bool) d["selected"] = (bool)sel;
        var ec = CachedProp(el, ExpandCollapsePattern.ExpandCollapseStateProperty);
        if (ec is ExpandCollapseState && (ExpandCollapseState)ec != ExpandCollapseState.LeafNode) d["expanded"] = (ExpandCollapseState)ec != ExpandCollapseState.Collapsed;
    }

    static void PutValue(Dictionary<string, object> d, string value)
    {
        string shown = Clip(value, 80);
        d["value"] = shown;
        if (shown != value) d["valueTruncated"] = true;
    }

    /** The control with keyboard focus, unless it is the app's own. Its value is left out for password fields. */
    static Dictionary<string, object> Focused(bool history = false)
    {
        var timer = history ? Stopwatch.StartNew() : null;
        AutomationElement el = null;
        try { el = AutomationElement.FocusedElement; } catch { }
        if (el == null) return null;
        int pid = 0; try { pid = el.Current.ProcessId; } catch { }
        if (ownerPid != 0 && pid == (int)ownerPid) return null;
        var d = new Dictionary<string, object>();
        if (history)
        {
            var focusedRole = el.Current.ControlType;
            var focusedId = RuntimeIdentity(el);
            d["id"] = focusedId;
            d["type"] = focusedRole.ProgrammaticName.Replace("ControlType.", "");
            // Undo and Redo buttons use the existing labelled hit and toolbar checks.
            if (focusedRole == ControlType.Button || focusedRole == ControlType.SplitButton || focusedRole == ControlType.MenuItem)
            {
                if (!el.Current.IsEnabled) return null;
                d["name"] = Clip(el.Current.Name ?? "", 80);
                return d;
            }
            if (el.Current.IsPassword) return null;
            d["name"] = "";
            // Native IDs can be reused in another document in the same HWND.
            // Bind the complete raw ancestry without reading field values.
            var hwnd = GetForegroundWindow();
            uint process;
            if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out process) == 0 || (int)process != pid)
                throw new ClickFailure("target_changed");
            var cls = new StringBuilder(64);
            if (GetClassName(hwnd, cls, cls.Capacity) == 0 || cls.ToString() == "#32770")
                throw new ClickFailure("unsafe_ancestor");
            var chain = new List<object>();
            var node = el;
            for (int depth = 0; ; depth++)
            {
                CheckLookup(timer, 750);
                if (depth >= 64) throw new ClickFailure("budget_exhausted");
                if (node == null || node.Current.ProcessId != pid) throw new ClickFailure("target_changed");
                var role = depth == 0 ? focusedRole : node.Current.ControlType;
                int handle = node.Current.NativeWindowHandle;
                bool root = handle == hwnd.ToInt32();
                if (!root && handle != 0 && GetAncestor(new IntPtr(handle), 2 /* GA_ROOT */) != hwnd)
                    throw new ClickFailure("target_changed");
                if (!node.Current.IsEnabled || (role == ControlType.Window && !root) ||
                    true.Equals(node.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true)))
                    throw new ClickFailure("unsafe_ancestor");
                var id = depth == 0 ? focusedId : RuntimeIdentity(node);
                chain.Add(new object[] { pid, handle, role.ProgrammaticName, id });
                if (root)
                {
                    if (id != RuntimeIdentity(AutomationElement.FromHandle(hwnd))) throw new ClickFailure("target_changed");
                    if (node.FindFirst(TreeScope.Children, new PropertyCondition(WindowPattern.IsModalProperty, true)) != null)
                        throw new ClickFailure("unsafe_ancestor");
                    break;
                }
                node = TreeWalker.RawViewWalker.GetParent(node);
            }
            using (var sha = System.Security.Cryptography.SHA256.Create())
                d["scopeId"] = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(NewJson().Serialize(chain))));
            var live = AutomationElement.FocusedElement;
            if (live == null || RuntimeIdentity(live) != focusedId || !live.Current.IsEnabled ||
                live.Current.ControlType != focusedRole || live.Current.ProcessId != pid || GetForegroundWindow() != hwnd)
                throw new ClickFailure("target_changed");
            CheckLookup(timer, 750);
            return d;
        }
        try { d["id"] = RuntimeIdentity(el); } catch { }
        try { d["type"] = el.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch { d["type"] = ""; }
        try { d["name"] = Clip(el.Current.Name ?? "", 80); } catch { d["name"] = ""; }
        bool password = true; try { password = el.Current.IsPassword; } catch { }
        object pat;
        if (!password && el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
        {
            try { var v = ((ValuePattern)pat).Current.Value; if (v != null) PutValue(d, v); } catch { }
        }
        return d;
    }

    static AutomationElement Element(int id, bool acting = false)
    {
        Tuple<IntPtr, AutomationElement> el;
        if (!elements.TryGetValue(id, out el)) throw new Exception("Element " + id + " is stale or unknown (not in a recent control list); call ui_elements again");
        if (acting && GetForegroundWindow() != el.Item1)
            throw new Exception("The control's window is no longer active. Focus it and check ui_elements again.");
        return el.Item2;
    }

    static object ElementRect(int id)
    {
        var r = Element(id).Current.BoundingRectangle;
        return Rect((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height);
    }

    // Point's heuristics skip large documents and can look behind overlays.
    // A grouped press requires the *exact* surface at this point and a
    // selected toolbar control belonging to the same foreground window.
    static void CheckPathSurface(int surface, int tool, int x, int y)
    {
        var area = Element(surface, true);
        var brush = Element(tool, true);
        var state = (Dictionary<string, object>)ElementState(tool);
        object selected, toggled;
        if (state == null || (bool)state["disabled"] ||
            (!(state.TryGetValue("selected", out selected) && true.Equals(selected)) &&
             !(state.TryGetValue("checked", out toggled) && true.Equals(toggled))))
            throw new Exception("The drawing tool is no longer selected");
        var parent = TreeWalker.ControlViewWalker.GetParent(brush);
        for (int depth = 0; parent != null && depth < 6 && parent.Current.ControlType != ControlType.ToolBar; depth++)
            parent = TreeWalker.ControlViewWalker.GetParent(parent);
        if (parent == null || parent.Current.ControlType != ControlType.ToolBar)
            throw new Exception("Could not verify a selected toolbar tool. Use one stroke at a time.");
        var hit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        if (hit == null || !Automation.Compare(area, hit) || !hit.Current.IsEnabled)
            throw new Exception("The drawing surface is covered or changed");
    }

    /** A control a highlight can snap to: interactive, not a whole document, containing the point, not huge. */
    static bool Snappable(AutomationElement el, int x, int y, double limit, out System.Windows.Rect r)
    {
        r = System.Windows.Rect.Empty;
        ControlType ct;
        try { ct = el.Cached.ControlType; r = el.Cached.BoundingRectangle; } catch { return false; }
        if (!Interactive.Contains(ct) || ct == ControlType.Document || ct == ControlType.MenuBar) return false;
        if (r.IsEmpty || r.Width < 4 || r.Height < 4 || !r.Contains(x, y) || x >= r.Right || y >= r.Bottom) return false;
        return r.Width * r.Height <= limit;
    }

    /**
     * The control under a screen point, for snapping a pixel-targeted highlight
     * onto the real control: the smallest interactive control containing it.
     * Fast path: UIA's FromPoint, then walk up to the first such control. Many
     * apps answer FromPoint with the top-level pane or a big layout group; then
     * search the window under the point the way ui_elements does, with the
     * control-type filter inside UIA. Null for nothing sensible, for big
     * containers, and for the app's own windows.
     * Leaves the ui_elements id cache untouched.
     */
    static object ElementAt(int x, int y)
    {
        var pt = new POINT { X = x, Y = y };
        var hwnd = GetAncestor(WindowFromPoint(pt), 2 /* GA_ROOT */);
        if (hwnd == IntPtr.Zero) return null;
        uint pid; GetWindowThreadProcessId(hwnd, out pid);
        if (pid == ownerPid) return null;
        AutomationElement found;
        System.Windows.Rect r;
        if (!SnapIn(hwnd, x, y, 1500, out found, out r)) return null;
        return Rect((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height);
    }

    /**
     * The smallest interactive control of window "hwnd" containing the point (see ElementAt),
     * with its name and type in the element's cache. A fallback search of the window stops
     * after about "budgetMs".
     */
    static bool SnapIn(IntPtr hwnd, int x, int y, int budgetMs, out AutomationElement found, out System.Windows.Rect rect)
    {
        found = null;
        rect = System.Windows.Rect.Empty;
        uint pid; GetWindowThreadProcessId(hwnd, out pid);
        var mon = MonitorRect(hwnd);
        double limit = Convert.ToDouble(mon["width"]) * Convert.ToDouble(mon["height"]) * 0.2;
        if (snapCondition == null) snapCondition = TypeCondition(false, true);
        var cr = new CacheRequest();
        cr.Add(AutomationElement.ControlTypeProperty);
        cr.Add(AutomationElement.BoundingRectangleProperty);
        cr.Add(AutomationElement.ProcessIdProperty);
        cr.Add(AutomationElement.NameProperty);
        cr.TreeScope = TreeScope.Element;
        System.Windows.Rect r;
        using (cr.Activate())
        {
            AutomationElement hit = null;
            try { hit = AutomationElement.FromPoint(new System.Windows.Point(x, y)); } catch { }
            if (hit != null)
            {
                // FromPoint doesn't skip click-through overlays the way WindowFromPoint
                // does (and lands in another process for UWP frames): only trust a hit
                // from the window's own process, else search that window below.
                int hitPid = 0; try { hitPid = hit.Cached.ProcessId; } catch { }
                if (hitPid != (int)pid) hit = null;
            }
            // Something else covers the point (the Point overlay takes the mouse): start from the
            // deepest child window there, which in Win32 apps is often the control itself.
            AutomationElement under = null;
            if (hit == null)
            {
                var child = DeepestChild(hwnd, x, y);
                if (child != hwnd) try { under = AutomationElement.FromHandle(child).GetUpdatedCache(cr); } catch { }
                hit = under;
            }
            if (hit != null)
            {
                var walker = TreeWalker.ControlViewWalker;
                var el = hit;
                for (int depth = 0; el != null && depth < 30; depth++)
                {
                    if (Snappable(el, x, y, limit, out r)) { found = el; rect = r; return true; }
                    ControlType ct = null; System.Windows.Rect er = System.Windows.Rect.Empty;
                    try { ct = el.Cached.ControlType; er = el.Cached.BoundingRectangle; } catch { }
                    // Ancestors only get bigger: past the window or the size limit nothing can qualify.
                    if (ct == ControlType.Window || (!er.IsEmpty && er.Width * er.Height > limit)) break;
                    try { el = walker.GetParent(el, cr); } catch { el = null; }
                }
            }
            // FromPoint stopped at something that isn't a control (Chromium can answer
            // with a big layout group that doesn't even hold the control on top):
            // search the window (or the child window under the point) with the filter inside UIA.
            System.Windows.Rect best = System.Windows.Rect.Empty;
            AutomationElement bestEl = null;
            double bestArea = double.MaxValue;
            AutomationElement root = under;
            if (root == null) root = AutomationElement.FromHandle(hwnd);
            FindInBranches(root, snapCondition, cr, budgetMs, delegate (AutomationElement el)
            {
                System.Windows.Rect er;
                if (Snappable(el, x, y, limit, out er) && er.Width * er.Height < bestArea) { best = er; bestEl = el; bestArea = er.Width * er.Height; }
                return true;
            });
            if (best.IsEmpty) return false;
            found = bestEl;
            rect = best;
            return true;
        }
    }

    /** The deepest visible child window of "hwnd" under a screen point. */
    static IntPtr DeepestChild(IntPtr hwnd, int x, int y)
    {
        var h = hwnd;
        for (int i = 0; i < 32; i++)
        {
            var pt = new POINT { X = x, Y = y };
            if (!ScreenToClient(h, ref pt)) return h;
            var c = ChildWindowFromPointEx(h, pt, 1 | 4 /* CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT */);
            if (c == IntPtr.Zero || c == h) return h;
            h = c;
        }
        return h;
    }

    // Consequential clicks must still refer to the form the user saw before
    // hover. This read cannot evict a retained id or allocate one behind the
    // adapter's back. Only list-local ids are ignored in the comparison.
    static bool MatchesForm(object[] expectedForm)
    {
        if (expectedForm.Length == 0 || expectedForm.Length >= 400) return false;
        string panelFor = "";
        foreach (Dictionary<string, object> e in expectedForm)
            if (e.ContainsKey("panelId")) panelFor = Str(e, "nativeId");
        var tree = (Dictionary<string, object>)UiTree(400, 0, "", "", false, false, panelFor);
        if (tree.ContainsKey("truncated") || ((Dictionary<string, object>)tree["window"]).ContainsKey("modal")) return false;
        var actual = (List<object>)tree["elements"];
        if (expectedForm.Length != actual.Count) return false;
        for (int i = 0; i < actual.Count; i++)
        {
            var expected = (Dictionary<string, object>)expectedForm[i];
            var current = (Dictionary<string, object>)actual[i];
            if (current.Count != expected.Count) return false;
            foreach (var field in current)
            {
                object value;
                if (!expected.TryGetValue(field.Key, out value)) return false;
                if (field.Key != "id" && !object.Equals(field.Value, value)) return false;
            }
        }
        return true;
    }

    // Chromium exposes radio labels and drawing canvases as groups and images.
    // Keep their verification separate from Point's permissive highlight search.
    class ClickFailure : Exception
    {
        public readonly string Reason;
        public ClickFailure(string reason) { Reason = reason; }
    }

    static string ClickReason(Exception error)
    {
        if (error is ClickFailure) return ((ClickFailure)error).Reason;
        // UIA_E_ELEMENTNOTAVAILABLE can arrive as a raw COM exception.
        if (error is ElementNotAvailableException || error.HResult == unchecked((int)0x80040201)) return "stale_hit";
        return "provider_failed";
    }

    static void CheckClickWindow()
    {
        try { CheckTarget(true); }
        catch (OperationCanceledException) { throw; }
        catch { throw new ClickFailure("target_changed"); }
    }

    static bool PhysicalInput(List<ushort> held = null)
    {
        // Mouse buttons and modifier keys can turn a single click into another action.
        foreach (int vk in new[] { 1, 2, 4, 0x10, 0x11, 0x12, 0x5B, 0x5C })
            if (((GetAsyncKeyState(vk) & 0x8000) != 0) != (held != null && held.Contains((ushort)vk))) return true;
        return false;
    }

    static string RuntimeIdentity(AutomationElement element, bool allowMissing = false)
    {
        int[] ids = element.GetRuntimeId();
        if (ids == null || ids.Length == 0)
        {
            if (allowMissing) return "";
            throw new ClickFailure("missing_identity");
        }
        return string.Join(".", ids);
    }

    static void CheckLookup(Stopwatch timer, int budgetMs)
    {
        CheckCancel();
        if (timer.ElapsedMilliseconds >= budgetMs) throw new ClickFailure("budget_exhausted");
    }

    static bool ContainsPoint(System.Windows.Rect r, int x, int y)
    {
        return !r.IsEmpty && r.Contains(x, y) && x < r.Right && y < r.Bottom;
    }

    static List<string> ClickActions(AutomationElement el)
    {
        var actions = new List<string>();
        if (true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty))) actions.Add("invoke");
        if (true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsSelectionItemPatternAvailableProperty))) actions.Add("select");
        if (true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty))) actions.Add("toggle");
        if (true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsExpandCollapsePatternAvailableProperty))) actions.Add("expand");
        if (true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsRangeValuePatternAvailableProperty))) actions.Add("range");
        if (true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsValuePatternAvailableProperty))) actions.Add("value");
        return actions;
    }

    // Refresh only the retained controls that proved editor context.
    static void CheckEditorEvidence(object[] evidence)
    {
        var timer = Stopwatch.StartNew();
        foreach (Dictionary<string, object> expected in evidence)
        {
            CheckLookup(timer, 750);
            var current = ElementState(Int(expected, "id")) as Dictionary<string, object>;
            if (current == null || true.Equals(current["disabled"]) || Str(expected, "nativeId").Length == 0)
                throw new ClickFailure("target_changed");
            foreach (var key in new[] { "nativeId", "type", "name", "x", "y", "width", "height", "selected", "checked" })
            {
                object a, b;
                if (current.TryGetValue(key, out a) != expected.TryGetValue(key, out b) || !object.Equals(a, b))
                    throw new ClickFailure("target_changed");
            }
            CheckLookup(timer, 750);
        }
    }

    // Unsupported or unavailable properties cannot prove that a hit is inert.
    static bool NoClickActions(AutomationElement el, bool documentAncestor = false)
    {
        foreach (var property in new[] { AutomationElement.IsInvokePatternAvailableProperty,
            AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
            AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsRangeValuePatternAvailableProperty,
            AutomationElement.IsValuePatternAvailableProperty })
        {
            var available = el.GetCurrentPropertyValue(property, true);
            if (false.Equals(available)) continue;
            // Browsers may expose the document address as a read-only value.
            if (documentAncestor && property == AutomationElement.IsValuePatternAvailableProperty &&
                true.Equals(available) && true.Equals(el.GetCurrentPropertyValue(ValuePattern.IsReadOnlyProperty, true))) continue;
            return false;
        }
        return true;
    }

    static bool PassiveSliderRow(AutomationElement row, AutomationElement target, int x, int y)
    {
        var type = row.Current.ControlType;
        return target != null && target.Current.ControlType == ControlType.Slider &&
            (type == ControlType.DataItem || type == ControlType.ListItem) &&
            ContainsPoint(row.Current.BoundingRectangle, x, y) &&
            true.Equals(target.GetCurrentPropertyValue(AutomationElement.IsRangeValuePatternAvailableProperty, true)) &&
            NoClickActions(row);
    }

    // Some embedded palettes expose a modal Window even when the picker is
    // closed. Swatches may be direct children or share one passive group
    // beside the collapsed picker. Never search through arbitrary wrappers.
    static string InlinePalette(AutomationElement row, AutomationElement strip, AutomationElement hit, int x, int y,
        List<string> chain, Stopwatch timer, int budgetMs)
    {
        var bounds = row.Current.BoundingRectangle;
        if (row.Current.NativeWindowHandle != 0 || !string.IsNullOrEmpty(row.Current.Name) ||
            row.Current.IsKeyboardFocusable || hit.Current.ControlType != ControlType.Button ||
            ClickActions(row).Count != 0) return null;
        var hitId = RuntimeIdentity(hit);
        int process = hit.Current.ProcessId;
        var ids = new HashSet<string>();
        var colors = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string picker = null;
        var walker = TreeWalker.RawViewWalker;
        var buttons = new List<AutomationElement>();
        var stripBounds = System.Windows.Rect.Empty;
        string stripId = strip == null ? null : RuntimeIdentity(strip);
        bool pickerHit = System.Text.RegularExpressions.Regex.IsMatch(hit.Current.Name ?? "", @"${nativePattern(pickerPattern)}");
        for (var child = walker.GetFirstChild(row); child != null; child = walker.GetNextSibling(child))
        {
            CheckLookup(timer, budgetMs);
            // When the picker is the hit, a swatch group is its sibling.
            if (pickerHit && strip == null && child.Current.ControlType == ControlType.Group)
            {
                strip = child;
                stripId = RuntimeIdentity(child);
            }
            if (strip != null && RuntimeIdentity(child) == stripId)
            {
                var group = child.Current.BoundingRectangle;
                if (!stripBounds.IsEmpty || child.Current.ControlType != ControlType.Group || !string.IsNullOrEmpty(child.Current.Name) ||
                    child.Current.IsKeyboardFocusable || child.Current.NativeWindowHandle != 0 ||
                    child.Current.ProcessId != process || !child.Current.IsEnabled || child.Current.IsOffscreen ||
                    true.Equals(child.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true)) ||
                    !bounds.Contains(group) || ContainsPoint(group, x, y) == pickerHit || ClickActions(child).Count != 0) return null;
                stripBounds = group;
                chain.Add("strip:" + stripId + ":" + group.ToString());
            }
            else
            {
                if (buttons.Count >= (strip == null ? 16 : 1)) return null;
                buttons.Add(child);
            }
        }
        if (strip != null)
        {
            if (stripBounds.IsEmpty || buttons.Count != 1) return null;
            for (var child = walker.GetFirstChild(strip); child != null; child = walker.GetNextSibling(child))
            {
                CheckLookup(timer, budgetMs);
                if (buttons.Count >= 16 || !stripBounds.Contains(child.Current.BoundingRectangle)) return null;
                buttons.Add(child);
            }
        }
        foreach (var child in buttons)
        {
            CheckLookup(timer, budgetMs);
            var id = RuntimeIdentity(child);
            var r = child.Current.BoundingRectangle;
            if (!ids.Add(id) || child.Current.ControlType != ControlType.Button ||
                !child.Current.IsEnabled || child.Current.IsOffscreen || child.Current.ProcessId != process ||
                child.Current.NativeWindowHandle != 0 || r.IsEmpty || r.Width <= 0 || r.Height <= 0 ||
                !bounds.Contains(r) || ContainsPoint(r, x, y) != (id == hitId) ||
                true.Equals(child.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true))) return null;
            var name = child.Current.Name ?? "";
            var actions = ClickActions(child);
            if (id == hitId && (name != hit.Current.Name || r != hit.Current.BoundingRectangle)) return null;
            // In the grouped layout the only button outside the strip is
            // the picker, which we collected before traversing the strip.
            if (System.Text.RegularExpressions.Regex.IsMatch(name, @"${nativePattern(swatchPattern)}"))
            {
                if (strip != null && child == buttons[0]) return null;
                if (!colors.Add(name) || actions.Count != 1 || actions[0] != "invoke") return null;
            }
            else
            {
                if ((strip != null && child != buttons[0]) || picker != null || (id == hitId) != pickerHit ||
                    (pickerHit && !actions.Contains("expand")) || actions.Exists(a => a != "invoke" && a != "expand") ||
                    !System.Text.RegularExpressions.Regex.IsMatch(name, @"${nativePattern(pickerPattern)}") ||
                    !ExpandCollapseState.Collapsed.Equals(child.GetCurrentPropertyValue(ExpandCollapsePattern.ExpandCollapseStateProperty, true)))
                    return null;
                picker = name;
            }
            chain.Add(id + ":" + name + ":" + r.ToString());
            CheckLookup(timer, budgetMs);
        }
        return colors.Count > 0 && ids.Contains(hitId) ? picker : null;
    }

    static Dictionary<string, object> ExpectedBrush(Dictionary<string, object> p)
    {
        return (Dictionary<string, object>)p["brush"];
    }

    // A drawing tool may live in a group of toggles rather than a ToolBar.
    // Require its current selection and the exact same document as the
    // drawing canvas. Never accept an arbitrary descendant of a document.
    static string VerifyCanvasStroke(int surface, Dictionary<string, object> brush, int x, int y, object[] points = null)
    {
        var area = Element(surface, true);
        var tool = Element(Int(brush, "id"), true);
        var hwnd = GetForegroundWindow();
        var hit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        // Native tools drawing directly on a document keep the original
        // exact-surface and toolbar check in CheckPathSurface.
        if (hit == null || hit.Current.ControlType != ControlType.Image) return null;
        try
        {
            var bounds = hit.Current.BoundingRectangle;
            if (area.Current.ControlType != ControlType.Document || tool.Current.IsOffscreen ||
                !area.Current.BoundingRectangle.Contains(bounds) ||
                !area.Current.BoundingRectangle.Contains(tool.Current.BoundingRectangle) ||
                !(true.Equals(brush.ContainsKey("checked") ? brush["checked"] : null) ||
                  true.Equals(brush.ContainsKey("selected") ? brush["selected"] : null)))
                throw new ClickFailure("target_changed");
            var node = tool;
            var timer = Stopwatch.StartNew();
            for (int i = 0; ; i++)
            {
                CheckLookup(timer, 750);
                if (node == null || i >= 32 || node.Current.ProcessId != area.Current.ProcessId ||
                    !node.Current.IsEnabled || node.Current.IsOffscreen ||
                    true.Equals(node.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true)))
                    throw new ClickFailure("unsafe_ancestor");
                var kind = node.Current.ControlType;
                if (kind == ControlType.Document)
                {
                    if (RuntimeIdentity(node) != RuntimeIdentity(area)) throw new ClickFailure("target_changed");
                    break;
                }
                if (i > 0 && kind != ControlType.Group && kind != ControlType.Pane && kind != ControlType.ToolBar)
                    throw new ClickFailure("unsafe_ancestor");
                node = TreeWalker.RawViewWalker.GetParent(node);
            }
            var canvas = LabelledHit(hwnd, x, y, 1500, false, area);
            if (Str(canvas, "nativeId") != RuntimeIdentity(hit)) throw new ClickFailure("target_changed");
            CheckEditorEvidence(new object[] { brush });
            // At delivery, check every sample against the live canvas. The
            // containing document can extend past it in any direction.
            if (points != null)
            {
                if (hit.Current.BoundingRectangle != bounds) throw new ClickFailure("target_changed");
                foreach (Dictionary<string, object> sample in points)
                    if (!ContainsPoint(bounds, Int(sample, "x"), Int(sample, "y"))) throw new ClickFailure("target_changed");
            }
            return Str(canvas, "hitId");
        }
        catch (ClickFailure) { throw new Exception("Could not confirm the drawing canvas and selected tool in the same document."); }
    }

    // Event delegation can expose one invokable group at a document's root.
    // It must cover a passive, equally sized group and the next node must
    // be the matching document. A small clickable row cannot qualify.
    static bool DocumentMount(AutomationElement wrapper, AutomationElement inner, int pid, int x, int y)
    {
        if (inner == null || wrapper.Current.ControlType != ControlType.Group || inner.Current.ControlType != ControlType.Group ||
            wrapper.Current.ProcessId != pid || inner.Current.ProcessId != pid ||
            !string.IsNullOrEmpty(wrapper.Current.Name) || wrapper.Current.IsKeyboardFocusable ||
            wrapper.Current.NativeWindowHandle != 0 || inner.Current.NativeWindowHandle != 0 ||
            wrapper.Current.BoundingRectangle != inner.Current.BoundingRectangle ||
            !ContainsPoint(wrapper.Current.BoundingRectangle, x, y) || ClickActions(inner).Count != 0) return false;
        var actions = ClickActions(wrapper);
        return actions.Count == 1 && actions[0] == "invoke";
    }

    // Even without an advertised action, window chrome and these controls
    // can respond to a press. Never use the passive point path for them.
    static bool MayActivate(ControlType type)
    {
        return (Interactive.Contains(type) && type != ControlType.Document) ||
            type == ControlType.Window || type == ControlType.TitleBar || type == ControlType.ToolTip ||
            type == ControlType.Menu || type == ControlType.HeaderItem || type == ControlType.Calendar ||
            type == ControlType.ScrollBar || type == ControlType.Thumb;
    }

    // A provider can report a document-sized backing image on the first
    // read at a new point. Only reconcile two layers of the same workspace.
    static bool SameBackdrop(AutomationElement image, AutomationElement workspace, int pid, Stopwatch timer, int budgetMs)
    {
        if (workspace == null) return false;
        var bounds = workspace.Current.BoundingRectangle;
        var id = RuntimeIdentity(workspace);
        var node = image;
        for (int depth = 0; depth < 8 && node != null; depth++)
        {
            CheckLookup(timer, budgetMs);
            if (node.Current.ProcessId != pid || !node.Current.IsEnabled || node.Current.IsOffscreen ||
                node.Current.NativeWindowHandle != 0 || node.Current.BoundingRectangle != bounds ||
                true.Equals(node.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true))) return false;
            if (RuntimeIdentity(node) == id) return true;
            if (node.Current.IsKeyboardFocusable || !string.IsNullOrEmpty(node.Current.Name)) return false;
            if (depth == 0)
            {
                if (node.Current.ControlType != ControlType.Image || ClickActions(node).Exists(a => a != "invoke")) return false;
            }
            else if (node.Current.ControlType != ControlType.Group || ClickActions(node).Count != 0) return false;
            node = TreeWalker.RawViewWalker.GetParent(node);
        }
        return false;
    }

    static Dictionary<string, object> LabelledHit(IntPtr hwnd, int x, int y, int budgetMs, bool primeImage = false,
        AutomationElement strokeDocument = null)
    {
        var timer = Stopwatch.StartNew();
        CheckLookup(timer, budgetMs);
        var nativeAt = WindowFromPoint(new POINT { X = x, Y = y });
        if (hwnd == IntPtr.Zero || IsOwn(hwnd) || GetAncestor(nativeAt, 2) != hwnd)
            throw new ClickFailure("target_changed");
        var window = (Dictionary<string, object>)Describe(hwnd);
        if (window.ContainsKey("modal")) throw new ClickFailure("unsafe_ancestor");
        uint pid; GetWindowThreadProcessId(hwnd, out pid);
        var hit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        CheckLookup(timer, budgetMs);
        // An initial image hit can be the canvas underneath a control while
        // the provider warms its cache. Hover already primes its own lookup.
        AutomationElement initialImage = null, workspace = null;
        if (primeImage && hit != null && hit.Current.ControlType == ControlType.Image &&
            string.IsNullOrEmpty(hit.Current.Name) && hit.Current.IsEnabled && !hit.Current.IsOffscreen &&
            hit.Current.ProcessId == (int)pid && ContainsPoint(hit.Current.BoundingRectangle, x, y) &&
            !hit.Current.IsKeyboardFocusable && !ClickActions(hit).Exists(a => a != "invoke"))
        {
            initialImage = hit;
            CheckLookup(timer, budgetMs);
            System.Threading.Thread.Sleep(30);
            CheckLookup(timer, budgetMs);
            if (GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2) != hwnd)
                throw new ClickFailure("target_changed");
            hit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            CheckLookup(timer, budgetMs);
        }
        if (hit == null) throw new ClickFailure(primeImage ? "missing_identity" : "stale_hit");
        if (hit.Current.ProcessId != (int)pid || !ContainsPoint(hit.Current.BoundingRectangle, x, y))
            throw new ClickFailure("target_changed");

        // The only possible targets are the topmost hit, its labelled choice,
        // or the control containing a non-interactive child such as button text.
        // Prove ownership all the way to this HWND, even beyond a document.
        var kind = hit.Current.ControlType;
        bool stroke = strokeDocument != null;
        bool canvas = stroke || (kind == ControlType.Image && ClickActions(hit).Contains("invoke"));
        if (canvas && (kind != ControlType.Image || hit.Current.IsKeyboardFocusable || hit.Current.NativeWindowHandle != 0 ||
            !string.IsNullOrEmpty(hit.Current.Name) || ClickActions(hit).Exists(a => a != "invoke")))
            throw new ClickFailure("ambiguous");
        bool surfaceOrLabel = kind == ControlType.Group || kind == ControlType.Image || kind == ControlType.Custom;
        bool passive = !canvas && !MayActivate(kind) && kind != ControlType.Tab;
        var target = surfaceOrLabel || passive ? hit : null;
        var ancestors = new List<Dictionary<string, object>>();
        var chain = new List<string>();
        string panel = null, parentId = null;
        string palette = null;
        bool inDocument = false, mount = false, sameOwner = true;
        int panelDepth = -1;
        AutomationElement previous = null;
        var el = hit;
        for (int depth = 0; ; depth++)
        {
            CheckLookup(timer, budgetMs);
            if (depth >= 64) throw new ClickFailure("budget_exhausted");
            if (el == null) throw new ClickFailure("unsafe_ancestor");
            var ct = el.Current.ControlType;
            bool root = el.Current.NativeWindowHandle == hwnd.ToInt32();
            if (!el.Current.IsEnabled || el.Current.IsOffscreen) throw new ClickFailure("unsafe_ancestor");
            if (passive && depth > 0 && (el.Current.ProcessId != (int)pid ||
                !ContainsPoint(el.Current.BoundingRectangle, x, y) ||
                (root && (Interactive.Contains(ct) || !NoClickActions(el))) ||
                (ct == ControlType.Document && !mount && !NoClickActions(el, true)) ||
                (!root && MayActivate(ct) && !Interactive.Contains(ct))))
                throw new ClickFailure("unsafe_ancestor");
            bool paletteRow = false;
            if (ct == ControlType.Window && !root && (depth == 1 || (depth == 2 && previous.Current.ControlType == ControlType.Group)))
            {
                palette = InlinePalette(el, depth == 2 ? previous : null, hit, x, y, chain, timer, budgetMs);
                paletteRow = palette != null;
                // Emit a single semantic row. The group's identity and bounds
                // remain in the signature checked again after hover.
                if (paletteRow && depth == 2) ancestors.RemoveAt(0);
            }
            var modal = el.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true);
            if (paletteRow)
            {
                if (!(modal is bool)) throw new ClickFailure("unsafe_ancestor");
                chain.Add(modal.ToString());
            }
            else if (true.Equals(modal) || (ct == ControlType.Window && !root))
                throw new ClickFailure("unsafe_ancestor");
            if (!inDocument && (el.Current.ProcessId != (int)pid || !ContainsPoint(el.Current.BoundingRectangle, x, y)))
                sameOwner = false;
            if (mount && !inDocument)
            {
                if (ct != ControlType.Document || !sameOwner || previous.Current.BoundingRectangle != el.Current.BoundingRectangle ||
                    !el.Current.BoundingRectangle.Contains(hit.Current.BoundingRectangle) ||
                    !el.Current.BoundingRectangle.Contains(target.Current.BoundingRectangle))
                    throw new ClickFailure("unsafe_ancestor");
                // A web document can expose its address through a read-only
                // ValuePattern. No command or editable value may enclose the hit.
                var docActions = ClickActions(el);
                if (docActions.Count != 0 && (docActions.Count != 1 || docActions[0] != "value" ||
                    !true.Equals(el.GetCurrentPropertyValue(ValuePattern.IsReadOnlyProperty, true))))
                    throw new ClickFailure("unsafe_ancestor");
                chain.Add("document:" + docActions.Count);
            }
            else if (mount && ct == ControlType.Document) throw new ClickFailure("unsafe_ancestor");
            if ((palette != null || canvas) && !inDocument)
            {
                if (el.Current.ProcessId != (int)pid || !ContainsPoint(el.Current.BoundingRectangle, x, y))
                    throw new ClickFailure("unsafe_ancestor");
                if (ct == ControlType.Document)
                {
                    if ((stroke && RuntimeIdentity(el) != RuntimeIdentity(strokeDocument)) ||
                        (palette != null && panel == null) || (canvas && !el.Current.BoundingRectangle.Contains(hit.Current.BoundingRectangle)))
                        throw new ClickFailure("unsafe_ancestor");
                }
                else if (!paletteRow && depth != 0)
                {
                    if (ct != ControlType.Group && ct != ControlType.Pane && ct != ControlType.ToolBar)
                        throw new ClickFailure("unsafe_ancestor");
                    var actions = ClickActions(el);
                    if (actions.Count != 0)
                    {
                        if ((palette != null && (panelDepth < 0 || depth <= panelDepth + 1)) ||
                            !DocumentMount(el, previous, (int)pid, x, y))
                            throw new ClickFailure("unsafe_ancestor");
                        mount = true;
                    }
                }
                if (depth != 0) chain.Add(el.Current.BoundingRectangle.ToString());
            }
            else if (!root && ct != ControlType.Document && (Interactive.Contains(ct) ||
                (passive ? !NoClickActions(el) : ct == ControlType.Group ? ClickActions(el).Count != 0 :
                    true.Equals(el.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty)))))
            {
                // A button's text belongs to the button. Only use the leaf
                // itself if the entire walk finds no enclosing control.
                if (passive && !surfaceOrLabel && Interactive.Contains(ct))
                {
                    passive = false;
                    target = el;
                    ancestors.Clear();
                    panel = null;
                    panelDepth = -1;
                }
                else if (target != null)
                {
                    if (depth >= 2 && !inDocument && DocumentMount(el, previous, (int)pid, x, y)) mount = true;
                    else if (!PassiveSliderRow(el, target, x, y)) throw new ClickFailure("unsafe_ancestor");
                }
                else if (Interactive.Contains(ct)) target = el;
                else throw new ClickFailure("unsafe_ancestor");
            }
            if (mount && !inDocument && ct == ControlType.Group)
            {
                workspace = previous;
                chain.Add("invoke:" + previous.Current.IsKeyboardFocusable + ":" + el.Current.BoundingRectangle);
            }
            if (ct == ControlType.Document) inDocument = true;
            // Some passive pixels have no runtime ID of their own. Their
            // enclosing native elements must still identify the location.
            var elementId = RuntimeIdentity(el, depth == 0 && passive && !root);
            if (depth == 1) parentId = elementId;
            chain.Add(elementId);
            if (passive)
            {
                if (depth == 0) chain.Add(el.Current.AutomationId);
                chain.Add(el.Current.NativeWindowHandle.ToString());
                chain.Add(el.Current.BoundingRectangle.ToString());
            }
            if (target != null && el != target)
            {
                string ancestorName = paletteRow ? palette : el.Current.Name ?? "";
                if (ancestorName.Length > 120) ancestorName = ancestorName.Substring(0, 120);
                ancestors.Add(new Dictionary<string, object> {
                    { "type", paletteRow ? "InlinePalette" : ct.ProgrammaticName.Replace("ControlType.", "") }, { "name", ancestorName }
                });
                if (panel == null && ancestorName.Length > 0 &&
                    (ct == ControlType.Pane || ct == ControlType.Group || ct == ControlType.ToolBar))
                {
                    panel = ancestorName;
                    panelDepth = depth;
                }
            }
            if (root) break;
            previous = el;
            el = TreeWalker.RawViewWalker.GetParent(el);
        }
        CheckLookup(timer, budgetMs);
        if ((palette != null || canvas || mount) && !inDocument) throw new ClickFailure("unsafe_ancestor");
        if (target == null) throw new ClickFailure("ambiguous");
        // A sibling popup need not be in the hit chain. Query only immediate
        // modal children of the owning window, never its entire subtree.
        if (el.FindFirst(TreeScope.Children, new PropertyCondition(WindowPattern.IsModalProperty, true)) != null)
            throw new ClickFailure("unsafe_ancestor");
        CheckLookup(timer, budgetMs);
        var r = target.Current.BoundingRectangle;
        if (!ContainsPoint(r, x, y)) throw new ClickFailure("target_changed");
        string name = target.Current.Name ?? "";
        string type = target.Current.ControlType.ProgrammaticName.Replace("ControlType.", "");
        if (surfaceOrLabel || passive)
        {
            var children = hit.FindAll(TreeScope.Children, Condition.TrueCondition);
            CheckLookup(timer, budgetMs);
            if (children.Count > 64) throw new ClickFailure("budget_exhausted");
            // A group can activate a labelled choice even outside the
            // choice's own bounds. Resolve that case before testing gaps.
            bool labelledChoice = false;
            if (kind == ControlType.Group)
            {
                foreach (AutomationElement child in children)
                {
                    CheckLookup(timer, budgetMs);
                    var ct = child.Current.ControlType;
                    if (ct == ControlType.RadioButton || ct == ControlType.CheckBox) labelledChoice = true;
                }
            }
            if (kind == ControlType.Image && (canvas || children.Count > 0))
            {
                if (name.Length != 0 || children.Count != 1 || children[0].Current.ControlType != ControlType.Text)
                    throw new ClickFailure("ambiguous");
                var text = children[0];
                // Static text providers may omit unsupported pattern flags.
                // Verify this leaf cannot focus, act, or hide another control.
                if (text.Current.ProcessId != (int)pid || !text.Current.IsEnabled || text.Current.IsOffscreen ||
                    true.Equals(text.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true)) ||
                    !r.Contains(text.Current.BoundingRectangle) || text.Current.IsKeyboardFocusable ||
                    ClickActions(text).Count != 0 || TreeWalker.RawViewWalker.GetFirstChild(text) != null ||
                    (!canvas && (hit.Current.IsKeyboardFocusable || !NoClickActions(hit))))
                    throw new ClickFailure("ambiguous");
                chain.Add(RuntimeIdentity(text));
                name = text.Current.Name ?? "";
                if (canvas && !System.Text.RegularExpressions.Regex.IsMatch(name, @"${nativePattern(canvasPattern)}"))
                    throw new ClickFailure("ambiguous");
                type = "Canvas"; // The shared policy checks the fallback text.
            }
            else if (labelledChoice)
            {
                AutomationElement choice = null;
                foreach (AutomationElement child in children)
                {
                    CheckLookup(timer, budgetMs);
                    var ct = child.Current.ControlType;
                    if (ct == ControlType.Text) continue;
                    if (choice != null || (ct != ControlType.RadioButton && ct != ControlType.CheckBox))
                        throw new ClickFailure("ambiguous");
                    choice = child;
                }
                if (choice == null || !choice.Current.IsEnabled || choice.Current.IsOffscreen ||
                    choice.Current.ProcessId != (int)pid || !r.Contains(choice.Current.BoundingRectangle))
                    throw new ClickFailure("ambiguous");
                var label = choice.Current.Name ?? "";
                if (label.Length == 0 || name.Length >= 120 || (name != label && !name.StartsWith(label + " — ", StringComparison.Ordinal)))
                    throw new ClickFailure("ambiguous");
                target = choice;
                passive = false;
                type = choice.Current.ControlType.ProgrammaticName.Replace("ControlType.", "");
            }
            else
            {
                if (hit.Current.IsKeyboardFocusable || !NoClickActions(hit)) throw new ClickFailure("ambiguous");
                foreach (AutomationElement child in children)
                {
                    CheckLookup(timer, budgetMs);
                    var bounds = child.Current.BoundingRectangle;
                    if (bounds.IsEmpty || bounds.Width <= 0 || bounds.Height <= 0 || ContainsPoint(bounds, x, y) ||
                        child.Current.ProcessId != (int)pid || true.Equals(child.GetCurrentPropertyValue(WindowPattern.IsModalProperty, true)))
                        throw new ClickFailure("ambiguous");
                }
            }
        }
        if (!passive && chain[0].Length == 0) throw new ClickFailure("missing_identity");
        if (initialImage != null && RuntimeIdentity(initialImage, passive) != chain[0])
        {
            // A labelled choice is known only after checking its sole control.
            // Command groups may expose a focusable button instead of a toggle.
            // This reconciles the provider's layers, never the button's effect.
            var actions = ClickActions(target);
            bool selector = (type == "Button" || type == "RadioButton" || type == "CheckBox") &&
                actions.Exists(a => a == "toggle" || a == "select");
            bool command = type == "Button" && target == hit && name.Length > 0 && name.Length < 120 &&
                actions.Count == 1 && actions[0] == "invoke" && ancestors.Count > 0 &&
                (Str(ancestors[0], "type") == "ToolBar" ||
                    (target.Current.IsKeyboardFocusable && Str(ancestors[0], "type") == "Group" && Str(ancestors[0], "name").Length > 0));
            if ((!selector && !command && !canvas && palette == null) || !SameBackdrop(initialImage, workspace, (int)pid, timer, budgetMs))
                throw new ClickFailure("target_changed");
        }
        var result = Rect((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height);
        result["name"] = name.Length > 120 ? name.Substring(0, 120) : name;
        result["type"] = type;
        result["enabled"] = true;
        result["modal"] = false;
        result["ancestors"] = ancestors;
        if (mount) result["documentMount"] = true;
        result["actions"] = ClickActions(target);
        if (passive) result["pointOnly"] = true;
        else if (surfaceOrLabel || palette != null) result["labelled"] = true;
        var nativeId = passive ? chain[0] : RuntimeIdentity(target);
        if (nativeId.Length > 0) result["nativeId"] = nativeId;
        if (panel != null) result["panel"] = panel;
        if (true.Equals(target.GetCurrentPropertyValue(SelectionItemPattern.IsSelectedProperty, true)) ||
            ToggleState.On.Equals(target.GetCurrentPropertyValue(TogglePattern.ToggleStateProperty, true)))
            result["selectedTool"] = result["name"];
        // Bind the full hit, owner, ancestors, action semantics and exact
        // unrounded bounds. Never return a concatenation of private labels.
        var hitBounds = hit.Current.BoundingRectangle;
        var evidence = new object[] { hwnd.ToInt64(), nativeAt.ToInt64(), pid, window, x, y, chain, result, name, r.ToString(),
            hitBounds.ToString(), target.Current.BoundingRectangle.ToString() };
        using (var sha = System.Security.Cryptography.SHA256.Create())
            result["hitId"] = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(NewJson().Serialize(evidence))));
        CheckLookup(timer, budgetMs);
        // An overlay can appear while a slow ancestor provider is answering.
        // Check the native owner and original leaf once more before returning.
        var finalHit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        if (finalHit == null || RuntimeIdentity(finalHit, passive) != chain[0] ||
            (passive && (finalHit.Current.ProcessId != (int)pid || finalHit.Current.ControlType != kind ||
                finalHit.Current.IsKeyboardFocusable || !NoClickActions(finalHit) ||
                finalHit.Current.AutomationId != hit.Current.AutomationId ||
                finalHit.Current.NativeWindowHandle != hit.Current.NativeWindowHandle || finalHit.Current.Name != hit.Current.Name)) ||
            finalHit.Current.BoundingRectangle != hitBounds || !finalHit.Current.IsEnabled ||
            finalHit.Current.IsOffscreen || !target.Current.IsEnabled || target.Current.IsOffscreen)
            throw new ClickFailure("target_changed");
        if (chain[0].Length == 0)
        {
            var parent = TreeWalker.RawViewWalker.GetParent(finalHit);
            if (parent == null || RuntimeIdentity(parent) != parentId) throw new ClickFailure("target_changed");
        }
        if (WindowFromPoint(new POINT { X = x, Y = y }) != nativeAt || GetAncestor(nativeAt, 2) != hwnd)
            throw new ClickFailure("target_changed");
        CheckLookup(timer, budgetMs);
        return result;
    }

    /**
     * For the user's Point: the app window under a screen point, and the control there if
     * there is a sensible one. Unlike ElementAt it looks past the app's own windows, since the
     * Point overlay covers the screen and takes the mouse while the user points. Null when no
     * window is there.
     */
    static object PointAt(int x, int y, int budgetMs, bool forClick)
    {
        // Clicks never look through an overlay or enumerate unrelated branches.
        if (forClick)
        {
            var top = GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2);
            var reply = new Dictionary<string, object>();
            reply["window"] = Describe(top);
            reply["control"] = null;
            try { reply["control"] = LabelledHit(top, x, y, budgetMs, true); }
            catch (OperationCanceledException) { throw; }
            catch (Exception error) { CheckCancel(); reply["reason"] = ClickReason(error); }
            return reply;
        }
        IntPtr hwnd = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || IsIconic(h) || IsOwn(h)) return true;
            if ((GetWindowLong(h, -20) & 0x20) != 0) return true; // WS_EX_TRANSPARENT: other apps' click-through overlays
            int cloaked; // suspended UWP apps and windows on other virtual desktops
            if (DwmGetWindowAttribute(h, 14 /* DWMWA_CLOAKED */, out cloaked, 4) == 0 && cloaked != 0) return true;
            RECT wr;
            // The visible frame, without the invisible resize borders GetWindowRect counts.
            if (DwmGetWindowRect(h, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, out wr, Marshal.SizeOf(typeof(RECT))) != 0 && !GetWindowRect(h, out wr)) return true;
            if (x < wr.Left || x >= wr.Right || y < wr.Top || y >= wr.Bottom) return true;
            hwnd = h;
            return false;
        }, IntPtr.Zero);
        if (hwnd == IntPtr.Zero) return null;
        var res = new Dictionary<string, object>();
        res["window"] = Describe(hwnd);
        AutomationElement el;
        System.Windows.Rect r;
        if (SnapIn(hwnd, x, y, budgetMs, out el, out r))
        {
            var c = Rect((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height);
            string type = "", name = "";
            try { type = el.Cached.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch { }
            try { name = el.Cached.Name ?? ""; } catch { }
            c["type"] = type;
            c["name"] = name.Length > 120 ? name.Substring(0, 120) : name;
            res["control"] = c;
        }
        else res["control"] = null;
        return res;
    }

    static Dictionary<string, object> Expected(Dictionary<string, object> p)
    {
        return p.ContainsKey("expected") ? (Dictionary<string, object>)p["expected"] : null;
    }

    // A named target could change while its request waits on the serial lane.
    // Re-read the retained control here, immediately before the UIA operation.
    static void CheckNamed(int id, Dictionary<string, object> expected, bool entry)
    {
        if (expected == null) return;
        var current = (Dictionary<string, object>)ElementState(id);
        CheckTarget(true);
        if (current == null || (bool)current["disabled"]) throw new Exception("The named control is unavailable.");
        foreach (string key in new [] { "id", "name", "type", "x", "y", "width", "height", "checked", "selected", "expanded" })
        {
            object a, b;
            expected.TryGetValue(key, out a);
            current.TryGetValue(key, out b);
            if (!object.Equals(a, b)) throw new Exception("The named control changed.");
        }
        if (entry && (!current.ContainsKey("value") || (string)current["value"] != "" || current.ContainsKey("valueTruncated")))
            throw new Exception("The field is no longer known to be empty.");
    }

    /**
     * Run a UI Automation pattern call and say how it went. For controls read through the
     * accessibility bridge (classic Win32, WinForms) the call returns only when what it started is
     * over, and a button that opens a dialog or a menu isn't over until the user closes it: that
     * held this lane until the caller's timeout ended the host. So the call runs on its own thread,
     * and after 1.5 s it is left to finish there.
     */
    static string Pattern(int id, Dictionary<string, object> expected, string done, System.Threading.ThreadStart call)
    {
        CheckTarget();
        CheckNamed(id, expected, false);
        Exception error = null;
        var t = new System.Threading.Thread(delegate () { try { call(); } catch (Exception e) { error = e; } });
        t.IsBackground = true;
        t.Start();
        if (!t.Join(1500)) throw new Exception("Action pending: the app is still handling it. Check the screen for a dialog or menu. Do not retry the action.");
        if (error != null) throw error;
        return done;
    }

    static object Invoke(int id, Dictionary<string, object> expected)
    {
        var el = Element(id, true);
        object pat;
        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) { var p = (InvokePattern)pat; return Pattern(id, expected, "invoked", delegate () { p.Invoke(); }); }
        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) { var p = (TogglePattern)pat; return Pattern(id, expected, "toggled", delegate () { p.Toggle(); }); }
        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) { var p = (SelectionItemPattern)pat; return Pattern(id, expected, "selected", delegate () { p.Select(); }); }
        if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
        {
            var ec = (ExpandCollapsePattern)pat;
            bool expand = ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed;
            return Pattern(id, expected, "expanded/collapsed", delegate () { if (expand) ec.Expand(); else ec.Collapse(); });
        }
        if (expected != null) throw new Exception("No supported native action on this named control.");
        var r = el.Current.BoundingRectangle;
        Click((int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2), "left", 1, "");
        return "clicked";
    }

    /**
     * Put text in a control: a field's text is replaced (through ValuePattern,
     * else by selecting all and typing over it); other controls get it typed at
     * the caret. "set": focus didn't move.
     */
    static object SetValue(int id, string text, Dictionary<string, object> expected)
    {
        var el = Element(id, true);
        object pat;
        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
        {
            CheckTarget();
            CheckNamed(id, expected, true);
            ((ValuePattern)pat).SetValue(text);
            CheckCancel();
            return "set";
        }
        if (expected != null) throw new Exception("No supported native value operation on this named control.");
        CheckTarget();
        var window = GetForegroundWindow();
        el.SetFocus();
        ControlType ct = null;
        try { ct = el.Current.ControlType; } catch { }
        bool field = ct == ControlType.Edit || ct == ControlType.ComboBox;
        CheckField(el, window);
        if (field) Keys("ctrl+a");
        TypeText(text, el, window);
        return field ? "replaced" : "typed";
    }

    // ---------------------------------------------------------------- Windows Search
    static object Sql(string query)
    {
        var rows = new List<object>();
        using (var conn = new OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';"))
        {
            conn.Open();
            using (var cmd = new OleDbCommand(query, conn))
            using (var rd = cmd.ExecuteReader())
            {
                while (rd.Read())
                {
                    var d = new Dictionary<string, object>();
                    for (int i = 0; i < rd.FieldCount; i++)
                    {
                        var v = rd.IsDBNull(i) ? null : rd.GetValue(i);
                        if (v is DateTime) v = ((DateTime)v).ToUniversalTime().ToString("o");
                        else if (v is decimal || v is ulong || v is long) v = Convert.ToDouble(v);
                        else if (v is string[]) v = string.Join(";", (string[])v);
                        else if (v is Array) v = null;
                        d[rd.GetName(i)] = v;
                    }
                    rows.Add(d);
                }
            }
        }
        return rows;
    }

    // ---------------------------------------------------------------- helpers
    static Dictionary<string, object> Rect(int x, int y, int w, int h)
    {
        var d = new Dictionary<string, object>(); d["x"] = x; d["y"] = y; d["width"] = w; d["height"] = h; return d;
    }
    static Dictionary<string, object> Pt(int x, int y)
    {
        var d = new Dictionary<string, object>(); d["x"] = x; d["y"] = y; return d;
    }
    static string Str(Dictionary<string, object> p, string k, string def = "")
    {
        return p.ContainsKey(k) && p[k] != null ? Convert.ToString(p[k]) : def;
    }
    static int Int(Dictionary<string, object> p, string k, int def = 0)
    {
        return p.ContainsKey(k) && p[k] != null ? (int)Math.Round(Convert.ToDouble(p[k])) : def;
    }
}
`
