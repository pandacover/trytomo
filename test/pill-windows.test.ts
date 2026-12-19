import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// Compile the shipping source, then use synthetic foreground windows and
// transitions. Never start the message pump, install a hook or query input.
test.skipIf(!Bun.which('powershell.exe'))('Windows pill hold, cancel and focus handoff', () => {
  const source = readFileSync(new URL('../gui/windows.cs', import.meta.url), 'utf8')
  const desktop = readFileSync(new URL('../src/main/computer/windows.cs', import.meta.url), 'utf8')
  const timestamp = desktop.slice(desktop.indexOf('    static string ShortcutTime'), desktop.indexOf('    static Hook Watch'))
  const fixture = source.replace('class TomoPill', 'class SyntheticPill')
    .replace(/    \[DllImport[^\n]+GetAsyncKeyState[\s\S]*?(?=    static bool KeysUp)/, `
    static int foreground = 1, restores, held, newOwner;
    static IntPtr GetForegroundWindow() { return new IntPtr(foreground); }
    static uint GetWindowThreadProcessId(IntPtr window, out int process) { process = newOwner == 0 ? window.ToInt32() : newOwner; return 1; }
    static bool SetForegroundWindow(IntPtr window) { foreground = window.ToInt32(); restores++; return true; }
    static short GetAsyncKeyState(int key) { return held == key ? short.MinValue : (short)0; }
    static void Check(bool ok) { if (!ok) throw new Exception("Failed check: " + events); }
    static string events = "";
    ${timestamp}
    public static void Test() {
        const int up = 0x80;
        string stamp = null;
        Action<string, string> emit = (e, time) => { events += e + " "; if (e == "down") stamp = time; };
        var key = new Shortcut("chord", emit, () => KeysUp(true));
        key.WatchMouse = true;
        key.Mouse(1);
        Check(events == "" && key.WatchMouse);
        key.Mouse(0); key.Mouse(0);
        Check(events == "mouse " && !key.WatchMouse);
        events = "";
        // Injected Ctrl and right Alt (AltGr) cannot arm the shortcut.
        key.Key(Ctrl, 0x10); key.Key(Alt, 0); key.Key(Alt, up);
        key.Key(Ctrl, 0); key.Key(0xA5, 0); key.Key(0xA5, up); key.Key(Ctrl, up);
        Check(events == "");
        key.Key(Alt, 0, uint.MaxValue); key.Key(Ctrl, 0, 10); key.Key(Ctrl, 0, 12);
        var data = Marshal.AllocHGlobal(16);
        try {
            Marshal.WriteInt32(data, Alt);
            Marshal.WriteInt32(data, 8, 0);
            Marshal.WriteInt32(data, 12, -1);
            Check(stamp == "4294967295" && ShortcutTime(data) == stamp);
            Marshal.WriteInt32(data, 8, up);
            Check(ShortcutTime(data) == null);
            Marshal.WriteInt32(data, 8, 0);
            Marshal.WriteInt32(data, 65);
            Check(ShortcutTime(data) == null);
        } finally { Marshal.FreeHGlobal(data); }
        key.Key(Alt, up); Check(!key.Released());
        key.Key(Ctrl, up); Check(key.Released() && key.Released());
        Check(events == "down up clear ");
        Check(key.Key(Esc, 0) && key.Key(Esc, up));
        Check(events == "down up clear cancel ");
        key.Done();
        events = "";
        key.Key(Ctrl, 0, 15); key.Cancel(); key.Key(Alt, 0, 18);
        Check(stamp == null); // mouse motion before chord completion
        key.Key(65, 0); key.Cancel(); key.Done();
        key.Key(Ctrl, up); key.Key(Alt, up); key.Released();
        Check(events == "down cancel clear ");
        events = "";
        key.Key(Ctrl, 0, 19); key.Key(Alt, 0, 20);
        key.Reconcile(false, false); key.Released();
        Check(events == "down cancel clear ");
        events = "";
        // Disabling mid-chord must forget both edges before re-enabling.
        key.Key(Ctrl, 0, 20);
        key.Reset();
        key.Key(Alt, 0, 21);
        Check(!key.Pending && events == "");
        key.Reset();
        Check(!key.HasModifier && !key.Releasing);
        var f = new Shortcut("f8", emit, () => true);
        Check(f.Key(F8, 0, 20) && f.Key(F8, 0, 22) && f.Key(F8, up));
        Check(stamp == "20");
        f.Released(); f.Done();
        Check(events == "down up clear ");
        Check(Command("remember", 2, f));
        foreground = 2;
        Check(!Command("check", 2, f));
        Check(Command("restore", 2, f) && foreground == 1);
        Check(Command("check", 2, f));
        Check(Command("confirm", 2, f));
        foreground = 3;
        Check(!Command("confirm", 2, f));
        foreground = 1;
        held = Ctrl;
        Check(!Command("check", 2, f));
        foreground = 3;
        Check(!Command("restore", 2, f) && restores == 1);
        held = 0;
        events = "";
        var voice = new Shortcut("chord", emit, () => BeginVoice(2, true));
        voice.Key(Ctrl, 0, 25); voice.Key(Alt, 0, 26);
        voice.Key(Ctrl, up, 27); voice.Key(Alt, up, 27);
        Check(voice.Released() && voice.Released() && events == "down up clear ");
        Check(Command("check", 2, voice));
        // A recycled HWND no longer identifies the original foreground app.
        newOwner = 4;
        Check(!Command("check", 2, voice));
        Check(!Command("confirm", 2, voice));
        newOwner = 0;
        Check(!Command("check", 2, voice) && events == "down up clear cancel ");
        voice.Done();
        Check(!Command("confirm", 2, voice));
        events = "";
        // A rejected hold over the pill must not cancel text editing. Key
        // repeat after the editor blurs doesn't start a new physical hold.
        foreground = 2;
        voice.Key(Ctrl, 0, 30); voice.Key(Alt, 0, 31);
        foreground = 3;
        voice.Key(Alt, 0, 32); voice.Cancel();
        voice.Key(Alt, up); voice.Key(Ctrl, up); voice.Released();
        Check(events == "");
        // Review must consume exactly the released hold, keep the same
        // target through editing, and reject a switch after the check.
        voice.Key(Ctrl, 0, 40); voice.Key(Alt, 0, 41);
        voice.Key(Ctrl, up); voice.Key(Alt, up); voice.Released();
        Check(Command("check", 2, voice));
        Check(Command("review", 2, voice) && !voice.Pending);
        foreground = 2;
        Check(Command("restore", 2, voice) && foreground == 3);
        Check(Command("confirm", 2, voice) && !Command("review", 2, voice));
        voice.Key(Ctrl, 0, 50); voice.Key(Alt, 0, 51);
        voice.Key(Ctrl, up); voice.Key(Alt, up); voice.Released();
        Check(Command("check", 2, voice));
        foreground = 1;
        Check(!Command("review", 2, voice) && !voice.Pending);
        Check(!Command("restore", 2, voice));
    }
`)
  const script = `
$ErrorActionPreference = 'Stop'
$src = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms,System.Web.Extensions
[SyntheticPill]::Test()
'passed'
`
  const input = Buffer.from(source + fixture.slice(fixture.indexOf('public static class'))).toString('base64') + '\n'
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { input, encoding: 'utf8', windowsHide: true, timeout: 15000 })
  expect(result.stderr).toBe('')
  expect(result.stdout.trim()).toBe('passed')
  expect(result.status).toBe(0)
}, 20000)
