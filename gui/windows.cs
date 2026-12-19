// Windows PowerShell / C# 5. The hook sees physical transitions only.
// Never transmit key values, window identities or other app contents.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public static class TomoPill
{
    const int Ctrl = 0xA2, Alt = 0xA4, F8 = 0x77, Esc = 0x1B;
    public sealed class Shortcut
    {
        readonly bool chord;
        readonly Action<string, string> emit;
        readonly Func<bool> available;
        bool ctrl, alt, f8, escape, recording, pending, releasing, canceled;
        string first;

        public Shortcut(string mode, Action<string, string> emit, Func<bool> available)
        {
            chord = mode == "chord";
            this.emit = emit;
            this.available = available;
        }

        // Bridge the gap between queued speech and desktop helper startup.
        public bool WatchMouse;
        public void Mouse(int flags) {
            if ((flags & 1) != 0) return; // LLMHF_INJECTED
            if (WatchMouse) {
                WatchMouse = false;
                emit("mouse", null);
            }
            Cancel();
        }

        public void Reset() {
            WatchMouse = false;
            Done();
            first = null;
            ctrl = alt = escape = f8 = releasing = false;
        }
        public void Done() { canceled = pending = recording = false; }
        public void Cancel()
        {
            first = null;
            if (!pending || canceled) return;
            canceled = true;
            recording = false;
            emit("cancel", null);
        }

        // Acknowledgement and physical release can arrive in either order.
        public bool Pending { get { return pending; } }
        public bool Canceled { get { return canceled; } }
        public bool Releasing { get { return releasing; } }
        public bool HasModifier { get { return ctrl || alt; } }
        public void Reconcile(bool leftCtrl, bool leftAlt)
        {
            // Losing a modifier-up event must never complete or re-arm a
            // recording. This check only works for unsuppressed modifiers.
            if ((ctrl && !leftCtrl) || (alt && !leftAlt)) {
                ctrl &= leftCtrl;
                alt &= leftAlt;
                Cancel();
            }
        }
        public bool Released()
        {
            if (ctrl || alt || f8 || escape) return false;
            if (releasing) {
                releasing = false;
                emit("clear", null);
            }
            return true;
        }

        public bool Key(int key, int flags, uint time = 0)
        {
            if ((flags & 0x10) != 0) return false; // LLKHF_INJECTED
            bool down = (flags & 0x80) == 0;
            // A repeat cannot turn a rejected chord into a new hold.
            if (down && chord && ((key == Ctrl && ctrl) || (key == Alt && alt))) return false;
            var candidate = first;
            first = null;
            if (key == Esc && (escape || (down && pending))) {
                escape = down;
                Cancel();
                return true;
            }
            if (key == F8 && f8) {
                if (!down) f8 = false;
            } else if (chord && key == Ctrl) {
                ctrl = down;
            } else if (chord && key == Alt) {
                alt = down;
            } else if (!chord && key == F8 && down && !pending && !releasing && available()) {
                f8 = true;
            } else {
                if (down) Cancel();
                return false;
            }

            bool held = chord ? ctrl && alt : f8;
            // Only consecutive physical edges can explain a takeover.
            if (chord && down && !held && !pending && !releasing)
                first = time.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (held && !pending && !releasing && (f8 || available())) {
                pending = releasing = recording = true;
                emit("down", f8 ? time.ToString(System.Globalization.CultureInfo.InvariantCulture) : candidate);
            } else if (!held && recording) {
                recording = false;
                emit("up", null);
            } else if (down && pending && !recording) {
                Cancel();
            }
            // Pass both edges of each modifier through. Suppress the dedicated
            // F8 shortcut (including repeats and key up), never a stray key up.
            return key == F8;
        }
    }

    delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Hook hook, IntPtr module, int thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);

    static bool KeysUp(bool exceptChord)
    {
        // No key history. Only ask whether some other input is held now.
        for (int key = 1; key < 255; key++) {
            if (exceptChord && (key == Ctrl || key == Alt || key == 0x11 || key == 0x12)) continue;
            if (GetAsyncKeyState(key) < 0) return false;
        }
        return true;
    }

    static int Owner(IntPtr window)
    {
        int process;
        return window == IntPtr.Zero || GetWindowThreadProcessId(window, out process) == 0 ? 0 : process;
    }

    static IntPtr prior, voiceTarget, authorized;
    static int priorOwner, voiceOwner, authorizedOwner;
    static bool BeginVoice(int pill, bool chord)
    {
        if (!KeysUp(chord)) return false;
        voiceTarget = GetForegroundWindow();
        voiceOwner = Owner(voiceTarget);
        return voiceOwner != 0 && voiceOwner != pill;
    }

    static void CheckVoiceTarget(Shortcut shortcut, IntPtr window, int owner)
    {
        // The host can retry a check while keys settle. A changed target
        // must invalidate this hold even if focus returns on a later retry.
        if (window == voiceTarget && owner == voiceOwner) return;
        authorized = IntPtr.Zero;
        shortcut.Cancel();
    }

    static bool Command(string command, int pill, Shortcut shortcut)
    {
        if (command == "done") { shortcut.Done(); return true; }
        var current = GetForegroundWindow();
        var owner = Owner(current);
        if (command == "review") {
            // Transfer this released gesture to the editor only while the
            // window checked before review is still the foreground target.
            bool ok = shortcut.Pending && !shortcut.Canceled && shortcut.Released() &&
                current == voiceTarget && owner == voiceOwner && current == authorized &&
                owner == authorizedOwner && owner != 0 && owner != pill && KeysUp(false);
            shortcut.Done();
            prior = ok ? current : IntPtr.Zero;
            priorOwner = owner;
            return ok;
        }
        if (command == "remember") {
            prior = owner != pill && owner != 0 ? current : IntPtr.Zero;
            priorOwner = owner;
            return prior != IntPtr.Zero;
        }
        if (command == "restore") {
            if (prior == IntPtr.Zero || Owner(prior) != priorOwner) return false;
            if (current == prior) return true;
            // Never override a newly selected foreground app.
            return owner == pill && SetForegroundWindow(prior) && GetForegroundWindow() == prior;
        }
        if (shortcut.Pending) CheckVoiceTarget(shortcut, current, owner);
        if (owner == 0 || owner == pill || !KeysUp(false) || !shortcut.Released()) return false;
        if (command == "confirm") return current == authorized && owner == authorizedOwner;
        if (command != "check" || shortcut.Canceled) return false;
        authorized = current;
        authorizedOwner = owner;
        return true;
    }

    public class Request { public int id; public string command; }
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static void Reply(object response)
    {
        try { Console.WriteLine(json.Serialize(response)); }
        catch (IOException) { Application.ExitThread(); }
    }

    public static void Run(int pill, string mode)
    {
        using (var dispatcher = new Control())
        using (var timer = new System.Windows.Forms.Timer { Interval = 25 }) {
            dispatcher.CreateControl();
            // Keep pipe I/O out of both low-level callbacks.
            var shortcut = new Shortcut(mode, (name, stamp) => {
                dispatcher.BeginInvoke(new Action(() => {
                    if (stamp == null) Reply(new { @event = name });
                    else Reply(new { @event = name, shortcut = stamp });
                }));
            }, () => BeginVoice(pill, mode == "chord"));
            Hook keyboard = (code, message, data) => {
                if (code >= 0 && shortcut.Key(Marshal.ReadInt32(data), Marshal.ReadInt32(data, 8),
                    unchecked((uint)Marshal.ReadInt32(data, 12)))) return new IntPtr(1);
                return CallNextHookEx(IntPtr.Zero, code, message, data);
            };
            Hook mouse = (code, message, data) => {
                if (code >= 0) shortcut.Mouse(Marshal.ReadInt32(data, 12));
                return CallNextHookEx(IntPtr.Zero, code, message, data);
            };
            IntPtr keys = IntPtr.Zero, clicks = IntPtr.Zero;
            timer.Tick += (sender, args) => {
                if (shortcut.Pending) {
                    var window = GetForegroundWindow();
                    CheckVoiceTarget(shortcut, window, Owner(window));
                }
                if (shortcut.HasModifier) shortcut.Reconcile(GetAsyncKeyState(Ctrl) < 0, GetAsyncKeyState(Alt) < 0);
                if (shortcut.Releasing && KeysUp(false)) shortcut.Released();
            };
            // Install only after opt-in. Both hooks and their timer live on
            // this dispatcher, so no event can race a partial installation.
            Action disable = () => {
                timer.Stop();
                if (keys != IntPtr.Zero) UnhookWindowsHookEx(keys);
                if (clicks != IntPtr.Zero) UnhookWindowsHookEx(clicks);
                keys = clicks = IntPtr.Zero;
                shortcut.Reset();
            };
            Func<string, bool> dispatch = command => {
                if (command == "watch-mouse" || command == "unwatch-mouse") {
                    shortcut.WatchMouse = command == "watch-mouse" && clicks != IntPtr.Zero;
                    return command == "unwatch-mouse" || shortcut.WatchMouse;
                }
                if (command == "voice-off") { disable(); return true; }
                if (command != "voice-on") return Command(command, pill, shortcut);
                if (mode == "off") return false;
                if (keys != IntPtr.Zero) return true;
                var module = GetModuleHandle(null);
                keys = SetWindowsHookEx(13, keyboard, module, 0);
                clicks = SetWindowsHookEx(14, mouse, module, 0);
                if (keys == IntPtr.Zero || clicks == IntPtr.Zero) { disable(); return false; }
                timer.Start();
                return true;
            };
            try {
                var reader = new Thread(() => {
                    try {
                        string line;
                        while ((line = Console.ReadLine()) != null) {
                            var request = new JavaScriptSerializer().Deserialize<Request>(line);
                            dispatcher.BeginInvoke(new Action(() => Reply(new {
                                request.id, ok = dispatch(request.command)
                            })));
                        }
                    } catch (IOException) {
                    } finally { dispatcher.BeginInvoke(new Action(Application.ExitThread)); }
                }) { IsBackground = true };
                reader.Start();
                Reply(new { @event = "ready", inset = 0 });
                Application.Run();
            } finally {
                disable();
                GC.KeepAlive(keyboard);
                GC.KeepAlive(mouse);
            }
        }
    }
}
