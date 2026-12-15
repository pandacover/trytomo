import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowsRecorder } from '../../src/main/recording/windows'

test('Windows recorder stays within the command line limit and reads no keyboard, window text or values', () => {
  expect(Buffer.from(windowsRecorder, 'utf16le').toString('base64').length).toBeLessThan(32_000)
  expect(windowsRecorder).not.toMatch(/GetWindowText|MainWindowTitle|Keyboard|KeyState|ValuePattern|TextPattern|Clipboard|CopyFromScreen/i)
  expect(windowsRecorder).toContain('SetWindowsHookEx(WH_MOUSE_LL,')
  expect(windowsRecorder).toContain('UnhookWindowsHookEx(hook)')
})

// Compile the real helper without invoking Run, then exercise its click and
// privacy decisions with synthetic UI Automation hits. Never install a hook.
const fixture = String.raw`
    static readonly int appPid = Process.GetCurrentProcess().Id;
    static IntPtr currentWindow = new IntPtr(1);
    static Action onHit = delegate {}, onName = delegate {};
    static int OwnerAt(Point pt, out IntPtr window)
    {
        window = currentWindow;
        return pt.x == owner ? owner : appPid;
    }
    class AutomationElement
    {
        public static AutomationElement RootElement = new AutomationElement();
        public static AutomationElement FromPoint(System.Windows.Point pt) { onHit(); return RootElement; }
        public AutomationElement Current { get { return this; } }
        public int ProcessId = appPid;
        public bool IsPassword;
        public bool IsEnabled = true;
        public ControlType ControlType;
        public AutomationElement parent;
        public string Name { get { names++; onName(); return "Next"; } }
    }
    class TreeWalker
    {
        public static TreeWalker ControlViewWalker = new TreeWalker();
        public AutomationElement GetParent(AutomationElement hit) { return hit.parent; }
    }
    static int names;
    public static void Test()
    {
        owner = 42;
        dragX = dragY = 4;
        var down = new Mouse();
        Track(LeftDown, new Mouse { flags = Injected });
        Track(LeftDown, new Mouse { flags = LowerIntegrityInjected });
        Track(LeftDown, new Mouse { pt = new Point { x = owner } });
        if (clicks.Count != 0) throw new Exception("Injected or own click");
        Track(LeftDown, down);
        Track(Move, new Mouse { pt = new Point { x = 12 } });
        Track(LeftUp, down);
        if (clicks.Take().released.Task.Result) throw new Exception("Drag");
        Track(LeftDown, down);
        Track(LeftUp, new Mouse { flags = Injected });
        if (pending == null) throw new Exception("Injected release");
        Track(LeftUp, down);
        var click = clicks.Take();
        if (!click.released.Task.Result) throw new Exception("Click lost");
        var json = new JavaScriptSerializer();
        var button = new AutomationElement { ControlType = ControlType.Button };
        var foreign = new AutomationElement { ControlType = ControlType.Button, ProcessId = appPid + 1 };
        foreach (var element in new [] {
            new AutomationElement { ControlType = ControlType.Text, parent = button },
            new AutomationElement { ControlType = ControlType.Edit },
            new AutomationElement { ControlType = ControlType.Edit, IsPassword = true },
            new AutomationElement { ControlType = ControlType.Button, IsPassword = true },
            new AutomationElement { ControlType = ControlType.Window },
            new AutomationElement { ControlType = ControlType.ListItem },
            new AutomationElement { ControlType = ControlType.Button, ProcessId = 0 },
            foreign,
            new AutomationElement { ControlType = ControlType.Image, parent = foreign },
            new AutomationElement { ControlType = ControlType.Button, ProcessId = owner }
        })
        {
            AutomationElement.RootElement = element;
            click.start = Environment.TickCount;
            Console.WriteLine(json.Serialize(Describe(click)));
        }

        // Simulate a blocked UIA provider without sleeping or opening windows.
        AutomationElement.RootElement = button;
        onHit = delegate { currentWindow = new IntPtr(2); };
        click.start = Environment.TickCount;
        Console.WriteLine(json.Serialize(Describe(click)));
        currentWindow = click.window;
        onHit = delegate { click.start = unchecked(Environment.TickCount - 251); };
        click.start = Environment.TickCount;
        Console.WriteLine(json.Serialize(Describe(click)));
        if (names != 1) throw new Exception("Unexpected label access");
        onHit = delegate {};
        onName = delegate { currentWindow = new IntPtr(2); };
        click.start = Environment.TickCount;
        Console.WriteLine(json.Serialize(Describe(click)));
        if (names != 2) throw new Exception("Missing label lookup");
    }
`

test.skipIf(process.platform !== 'win32')('manual clicks expose only allowed Windows labels', () => {
  const entry = windowsRecorder.indexOf('[TomoRecorder]::Run')
  expect(entry).toBeGreaterThan(0)
  const compile = windowsRecorder.slice(0, entry)
  const simulated = compile.replace('class TomoRecorder', 'class SimulatedRecorder')
    .replace(/static int OwnerAt\(Point pt, out IntPtr window\)[^]*?\n    }/, '')
    .replace("\n}\n'@", fixture + "\n}\n'@")
  const dir = mkdtempSync(join(tmpdir(), 'tomo-windows-recording-'))
  try {
    const script = join(dir, 'test.ps1')
    // PowerShell tracks even compiler-generated anonymous type names across
    // Add-Type calls. Compile the real helper in a fresh process first.
    const compiled = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(compile, 'utf16le').toString('base64')], { timeout: 20_000, encoding: 'utf8' })
    expect(compiled.status).toBe(0)
    writeFileSync(script, `\uFEFF${simulated}\n[SimulatedRecorder]::Test()\n`)
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      timeout: 20_000, encoding: 'utf8'
    })
    if (run.error) throw run.error
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    const app = expect.stringMatching(/^powershell$/i)
    const unknown = { app, role: 'Unknown', label: '' }
    expect(run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))).toEqual([
      { app, role: 'Button', label: 'Next' }, { app, role: 'Edit', label: '' },
      unknown, unknown, unknown, unknown, // Password, window or list item
      unknown, unknown, unknown, null, // Missing, mismatched or own PID
      unknown, unknown, unknown // Window or age changed during lookup
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 25_000)
