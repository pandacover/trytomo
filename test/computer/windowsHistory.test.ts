import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOST_CS } from '../../src/main/computer/platform/hostSource'

function section(start: string, end: string) {
  const from = HOST_CS.indexOf(start)
  const to = HOST_CS.indexOf(end, from)
  if (from < 0 || to <= from) throw new Error(`Missing Windows host section starting at ${start}`)
  return HOST_CS.slice(from, to)
}

// Compile the host's actual input guards against a simulated UIA tree. There
// are no native input functions in the fixture, even on a desktop runner.
const fixture = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Data = System.Collections.Generic.Dictionary<string, object>;

public static class HistoryTest {
    ${section('    static object Keys(', '    // ---------------------------------------------------------------- UI Automation')}
    ${section('    static void PutValue(', '    static AutomationElement Element(')}
    ${section('    class ClickFailure', '    static bool ContainsPoint(')}
    ${section('    static string Str(', '\n}')}
    ${section('    static void CheckNamed(', '    /**')}
    ${section('    static object SetValue(', '    // ---------------------------------------------------------------- Windows Search')}
    static object Read(Data p) {
        switch ("focused") {
            ${section('            case "focused":', '            case "verifyCanvasStroke":')}
        }
    }
    class ControlType {
        public string ProgrammaticName;
        ControlType(string name) { ProgrammaticName = "ControlType." + name; }
        public static ControlType Window = new ControlType("Window"), Button = new ControlType("Button"),
            SplitButton = new ControlType("SplitButton"), MenuItem = new ControlType("MenuItem"),
            Edit = new ControlType("Edit"), Document = new ControlType("Document"), ComboBox = new ControlType("ComboBox");
    }
    class AutomationElement {
        public int id, NativeWindowHandle, ProcessId = 42;
        public ControlType ControlType;
        public bool IsEnabled = true, modal = false, IsPassword = false;
        public string Name = "private field";
        public AutomationElement parent;
        public AutomationElement Current { get { return this; } }
        public int[] GetRuntimeId() { return id == 0 ? null : new[] { id }; }
        public static AutomationElement FromHandle(IntPtr h) { return root; }
        public static AutomationElement FocusedElement { get { return field; } }
        public object GetCurrentPropertyValue(int key, bool raw) { return modal; }
        public AutomationElement FindFirst(int scope, PropertyCondition c) { return sheet ? root : null; }
        public bool TryGetCurrentPattern(int key, out object result) { result = new ValuePattern(); return supportsValue; }
        public void SetFocus() { throw new Exception("unexpected focus fallback"); }
    }
    class TreeWalker {
        public static TreeWalker RawViewWalker = new TreeWalker();
        public AutomationElement GetParent(AutomationElement el) { return el.parent; }
    }
    class ValuePattern {
        public const int Pattern = 1;
        public ValuePattern Current { get { return this; } }
        public string Value { get { return value; } }
        public void SetValue(string text) { writes++; value = text; }
    }
    static string value = "private value";
    static int writes;
    static bool supportsValue = true;
    static Data state;
    static AutomationElement Element(int id, bool active) { return field; }
    static object ElementState(int id) { return state; }
    static void CheckField(AutomationElement el, IntPtr window) { throw new Exception("unexpected focus check"); }
    static void TypeText(string text, AutomationElement el, IntPtr window) { throw new Exception("unexpected typing"); }
    class WindowPattern { public const int IsModalProperty = 1; }
    class TreeScope { public const int Children = 1; }
    class PropertyCondition { public PropertyCondition(int key, bool value) {} }
    class ElementNotAvailableException : Exception {}
    static JavaScriptSerializer NewJson() { return new JavaScriptSerializer(); }
    static string Clip(string s, int max) { return s; }
    static int ownerPid = 123;
    static IntPtr inputWindow = new IntPtr(1);
    static IntPtr GetForegroundWindow() { return inputWindow; }
    static IntPtr GetAncestor(IntPtr h, int mode) { return inputWindow; }
    static int GetWindowThreadProcessId(IntPtr h, out uint pid) { pid = 42; return 1; }
    static int GetClassName(IntPtr h, StringBuilder cls, int max) { cls.Append(dialog ? "#32770" : "Editor"); return cls.Length; }
    static void CheckTarget(bool pointer = false) {}
    static void CheckCancel() {}
    static int GetAsyncKeyState(int key) { return 0; }
    static bool MatchesForm(object[] form) { return true; }
    static void CheckEditorEvidence(object[] controls) {}
    static Data LabelledHit(IntPtr h, int x, int y, int ms) { return new Data {{"hitId", "button"}}; }
    const uint KEYEVENTF_KEYUP = 2, KEYEVENTF_EXTENDEDKEY = 1;
    struct INPUT { public ushort vk; }
    static INPUT Key(ushort vk, ushort scan, uint flags) { return new INPUT {vk = vk}; }
    static HashSet<ushort> Extended = new HashSet<ushort>();
    static List<ushort> ParseCombo(string combo) { return new List<ushort> {17, 90}; }
    static void Send(INPUT[] events) { throw new Exception("unexpected retry"); }
    static uint SendInput(uint n, INPUT[] events, int size) { presses++; return n; }

    static int presses;
    static bool sheet, dialog;
    static AutomationElement root, doc, field;
    static Data request = new Data {{"purpose","history"}};
    static void Require(bool ok, string label) { if (!ok) throw new Exception(label); }
    static void Reset() {
        sheet = dialog = false;
        inputWindow = new IntPtr(1);
        root = new AutomationElement { id = 100, NativeWindowHandle = 1, ControlType = ControlType.Window };
        doc = new AutomationElement { id = 222, ControlType = ControlType.Document, parent = root };
        field = new AutomationElement { id = 7, ControlType = ControlType.Edit, parent = doc };
    }
    public static void Main() {
        Reset();
        var read = (Data)Read(request);
        Require(Str(read,"name") == "" && !read.ContainsKey("value") && Convert.FromBase64String(Str(read,"scopeId")).Length == 32, "privacy");
        Require(Str((Data)Read(new Data()),"value") == "private value", "ordinary focus");
        var check = new Data {{"focusId",read["id"]},{"scopeId",read["scopeId"]}};
        Require(true.Equals(Keys("ctrl+z", check)) && presses == 1, "stable history");
        foreach (Action change in new Action[] {
            () => doc.id++, () => root.id++, () => field.id++, () => field.ControlType = ControlType.Document,
            () => doc.ProcessId++, () => field.IsEnabled = false, () => doc.IsEnabled = false, () => field.IsPassword = true,
            () => doc.modal = true, () => sheet = true, () => dialog = true, () => doc.id = 0,
            () => doc.parent = doc, () => doc.parent = null,
            () => { inputWindow = new IntPtr(2); root.NativeWindowHandle = 2; }
        }) {
            Reset();
            change();
            Require(Keys("ctrl+z", check) is Data && presses == 1, "changed history");
        }
        Reset();
        sheet = true;
        Require(Read(request) == null, "modal during lookup");
        Reset();
        check.Remove("scopeId");
        Require(Keys("ctrl+z", check) is Data && presses == 1, "missing scope");
        field.ControlType = ControlType.Button;
        field.Name = "Undo";
        var button = (Data)Read(request);
        Require(Str(button,"name") == "Undo" && !button.ContainsKey("scopeId"), "verified command");
        check["hitId"] = "button";
        Require(true.Equals(Keys("ctrl+z", check)) && presses == 2, "verified button");

        Reset();
        value = "Paris";
        var observed = new Data {{"id",7},{"nativeId","field-1"},{"name","City"},{"type","Edit"},
            {"disabled",false},{"value",value}};
        foreach (Action change in new Action[] {
            () => state["nativeId"] = "field-2", () => state.Remove("nativeId"),
            () => state["value"] = "Human edit", () => state.Remove("value"),
            () => state["sensitive"] = true, () => state["valueTruncated"] = true,
            () => state["disabled"] = true, () => state = null,
            () => value = "Edit after cache refresh", () => supportsValue = false
        }) {
            state = new Data(observed);
            value = "Paris";
            change();
            Require(SetValue(7, "Lyon", observed) is Data && writes == 0, "unobserved replacement");
        }
        supportsValue = true;
        state = new Data(observed);
        Require("set".Equals(SetValue(7, "Lyon", observed)) && writes == 1 && value == "Lyon", "verified replacement");
    }
}
`

test.skipIf(process.platform !== 'win32')('Windows checks history scope and guarded field replacements against live UIA state', () => {
  expect(fixture).not.toMatch(/DllImport|static extern/)
  const dir = mkdtempSync(join(tmpdir(), 'tomo-history-'))
  try {
    const script = join(dir, 'test.ps1')
    writeFileSync(script, `$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition @'
${fixture}
'@
[HistoryTest]::Main()
`)
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      timeout: 10000, encoding: 'utf8'
    })
    if (result.error) throw result.error
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)
