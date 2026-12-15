import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOST_CS } from '../../src/main/computer/platform/hostSource'

// Compile only the real stroke methods with fake input primitives. No native
// input functions are available to this process, even on a Windows desktop.
test.skipIf(process.platform !== 'win32')('Windows rejects user drags and recovers failed releases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tomo-mock-stroke-'))
  try {
    const methods = HOST_CS.slice(HOST_CS.indexOf('    public static void ReleaseStroke'), HOST_CS.indexOf('    static object Drag('))
    expect(methods).not.toContain('DllImport')
    const script = join(dir, 'test.ps1')
    writeFileSync(script, `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StrokeTest {
    struct POINT { public int X, Y; }
    struct INPUT { public int flag; }
    const int MOUSEEVENTF_LEFTDOWN = 2, MOUSEEVENTF_LEFTUP = 4;
    static IntPtr inputWindow = new IntPtr(1);
    static bool haveBounds = true, held = true, refusePress = false;
    static POINT pos;
    static int moves, releases, failures;
    static void CheckTarget(bool pointer) {}
    static void CheckPathSurface(int s, int t, int x, int y) {}
    static Dictionary<string,object> ExpectedBrush(Dictionary<string,object> canvas) { return canvas; }
    static string Str(Dictionary<string,object> p, string key) { return "canvas"; }
    static int rechecks;
    static Dictionary<string,object> LabelledHit(IntPtr win, int x, int y, int budget) {
        rechecks++;
        return new Dictionary<string,object>();
    }
    static object[] verified;
    static string VerifyCanvasStroke(int s, Dictionary<string,object> brush, int x, int y, object[] points) {
        verified = points;
        return "changed";
    }
    static int Int(Dictionary<string,object> p, string key) { return 0; }
    static IntPtr WindowFromPoint(POINT pt) { return inputWindow; }
    static IntPtr GetAncestor(IntPtr h, int n) { return h; }
    static int GetAsyncKeyState(int i) { return held ? 0x8000 : 0; }
    static bool GetCursorPos(out POINT point) { point = pos; return true; }
    static bool SetCursorPos(int x, int y) { pos = new POINT { X=x, Y=y }; moves++; return true; }
    static INPUT Mouse(int flag, int data) { return new INPUT { flag = flag }; }
    static int SendInput(int count, INPUT[] inputs, int size) {
        if (inputs[0].flag == MOUSEEVENTF_LEFTUP) {
            releases++;
            if (failures-- > 0) return 0;
            held = false;
        } else if (refusePress) return 0;
        else held = true;
        return 1;
    }
${methods}
    public static void Test(string marker) {
        var points = new object[] {new Dictionary<string,object>(), new Dictionary<string,object>()};
        try { PointerPath(points, 0, 0, marker); } catch (Exception) {}
        if (moves != 0 || releases != 0 || !held) throw new Exception("moved a user drag");
        held = false;
        try { PointerPath(points, 1, 0, marker, new Dictionary<string,object>()); } catch (Exception) {}
        if (verified != points) throw new Exception("lost path during canvas verification");
        if (releases != 0 || held || File.Exists(marker)) throw new Exception("pressed a changed canvas");
        try { PointerPath(points, 0, 0, marker, null, "stale"); } catch (Exception) {}
        if (rechecks != 1 || releases != 0 || held || File.Exists(marker)) throw new Exception("pressed a replaced surface");
        PointerPath(points, 0, 0, marker, null, "canvas");
        if (rechecks != 2 || held || releases != 1 || File.Exists(marker)) throw new Exception("direct surface was not released");
        releases = 0;
        refusePress = true;
        try { PointerPath(points, 0, 0, marker); } catch (Exception) {}
        if (releases != 0 || File.Exists(marker)) throw new Exception("released without ownership");
        refusePress = false; failures = 3;
        try { PointerPath(points, 0, 0, marker); } catch (Exception) {}
        if (!File.Exists(marker) || !held || releases != 3) throw new Exception("lost release marker");
        ReleaseStroke(marker);
        ReleaseStroke(marker);
        if (held || File.Exists(marker) || releases != 4) throw new Exception("emergency release");
    }
}
'@
[StrokeTest]::Test((Join-Path $PSScriptRoot 'held'))
`)
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { timeout: 10000 })
    expect(r.stderr.toString()).toBe('')
    expect(r.status).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)
