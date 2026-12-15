// Windows PowerShell compiles C# 5. Keep the hook fast. A single background
// thread does UI Automation hit testing, which can block on other applications.
export const windowsRecorder = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Web.Extensions
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

public static class TomoRecorder
{
    const int WH_MOUSE_LL = 14, Move = 0x200, LeftDown = 0x201, LeftUp = 0x202;
    const int Injected = 1, LowerIntegrityInjected = 2;
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public Point pt; public int data, flags; public uint time; public IntPtr extra; }
    delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int type, Hook hook, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point pt);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    class Click
    {
        public Point pt;
        public IntPtr window;
        public int pid;
        public int start = Environment.TickCount;
        public TaskCompletionSource<bool> released = new TaskCompletionSource<bool>();
    }

    static readonly Hook callback = OnMouse;
    static readonly BlockingCollection<Click> clicks = new BlockingCollection<Click>(16);
    static Click pending;
    static int owner, dragX, dragY;
    static volatile bool stopping, failed;

    static int OwnerAt(Point pt, out IntPtr window)
    {
        int pid;
        window = GetAncestor(WindowFromPoint(pt), 2 /* GA_ROOT */);
        return GetWindowThreadProcessId(window, out pid) == 0 ? 0 : pid;
    }

    // A UI Automation call can block while another window takes the point.
    static bool CurrentTarget(Click click)
    {
        IntPtr window;
        return !stopping && OwnerAt(click.pt, out window) == click.pid && window == click.window &&
            unchecked((uint)(Environment.TickCount - click.start)) < 250;
    }

    static IntPtr OnMouse(int code, IntPtr message, IntPtr data)
    {
        int id = message.ToInt32();
        if (!stopping && code == 0 && (id == LeftDown || (pending != null && (id == Move || id == LeftUp))))
        {
            Track(id, (Mouse)Marshal.PtrToStructure(data, typeof(Mouse)));
        }
        return CallNextHookEx(IntPtr.Zero, code, message, data);
    }

    static void Track(int id, Mouse mouse)
    {
        if ((mouse.flags & (Injected | LowerIntegrityInjected)) != 0) return;
        var pt = mouse.pt;
        if (pending != null)
        {
            bool dragged = Math.Abs(pt.x - pending.pt.x) >= dragX || Math.Abs(pt.y - pending.pt.y) >= dragY;
            if (!dragged && id == Move) return;
            pending.released.SetResult(!dragged && id == LeftUp);
            pending = null;
        }
        if (id != LeftDown) return;
        IntPtr window;
        int pid = OwnerAt(pt, out window);
        if (pid == owner) return;
        pending = new Click { pt = pt, window = window, pid = pid };
        if (!clicks.TryAdd(pending)) failed = true;
    }

    // Read Name only for labelled actions. Edit names and selection items
    // can contain user data. A hit on a button's text or icon is common.
    static object Describe(Click click)
    {
        string app = "";
        try
        {
            if (click.pid <= 0) return new { app, role = "Unknown", label = "" };
            using (var process = Process.GetProcessById(click.pid)) app = process.ProcessName;
            if (CurrentTarget(click))
            {
                var hit = AutomationElement.FromPoint(new System.Windows.Point(click.pt.x, click.pt.y));
                for (int depth = 0; hit != null && depth < 3; depth++)
                {
                    var info = hit.Current;
                    int pid = info.ProcessId;
                    if (pid == owner) return null;
                    if (pid != click.pid || info.IsPassword || !info.IsEnabled) break;
                    var type = info.ControlType;
                    if (!CurrentTarget(click)) break;
                    if (type == ControlType.Edit) return new { app, role = "Edit", label = "" };
                    if (type == ControlType.Button || type == ControlType.MenuItem || type == ControlType.CheckBox ||
                        type == ControlType.RadioButton || type == ControlType.Hyperlink || type == ControlType.SplitButton)
                    {
                        var label = info.Name;
                        if (!String.IsNullOrWhiteSpace(label) && label.Length <= 120 && CurrentTarget(click))
                            return new { app, role = type.ProgrammaticName.Substring("ControlType.".Length), label };
                        break;
                    }
                    if (type != ControlType.Text && type != ControlType.Image) break;
                    hit = TreeWalker.ControlViewWalker.GetParent(hit);
                }
            }
        }
        catch { } // A control or its process can disappear while resolving a click.
        return new { app, role = "Unknown", label = "" };
    }

    static void Record()
    {
        var json = new JavaScriptSerializer();
        try
        {
            foreach (var click in clicks.GetConsumingEnumerable())
            {
                // Resolve on press before a menu closes. Emit only on release.
                var step = Describe(click);
                if (click.released.Task.Result && !stopping && step != null)
                    Console.WriteLine(json.Serialize(step));
            }
        }
        catch { failed = true; }
    }

    static void Listen()
    {
        try
        {
            string line;
            while ((line = Console.ReadLine()) != null && line != "stop") { }
        }
        catch (System.IO.IOException) { } // The owning process closed its pipe.
        finally { stopping = true; }
    }

    public static void Run(int pid)
    {
        if (pid <= 0) throw new Exception("Missing Tomo process ID.");
        owner = pid;
        SetProcessDpiAwarenessContext(new IntPtr(-4)); // Per-monitor v2
        dragX = GetSystemMetrics(68); // SM_CXDRAG
        dragY = GetSystemMetrics(69); // SM_CYDRAG
        using (var parent = Process.GetProcessById(pid))
        using (var timer = new System.Windows.Forms.Timer { Interval = 50 })
        {
            if (parent.HasExited || AutomationElement.RootElement == null)
                throw new Exception("Windows UI Automation is unavailable.");
            timer.Tick += delegate {
                if (stopping || failed || parent.HasExited) Application.ExitThread();
            };
            var hook = SetWindowsHookEx(WH_MOUSE_LL, callback, GetModuleHandle(null), 0);
            if (hook == IntPtr.Zero) throw new Exception("Windows could not observe mouse clicks.");
            try
            {
                new Thread(Record) { IsBackground = true }.Start();
                new Thread(Listen) { IsBackground = true }.Start();
                timer.Start();
                Console.WriteLine(@"{""ready"":true}");
                Application.Run();
            }
            finally
            {
                stopping = true;
                UnhookWindowsHookEx(hook);
            }
            if (failed) throw new Exception("Windows could not process the demonstration.");
        }
    }
}
'@
[TomoRecorder]::Run([int]$env:TOMO_OWNER_PID)
`
