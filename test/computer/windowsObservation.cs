// Compiled inside ChatV2Host solely for the isolated Windows capture replay.
// There is no desktop switch, real input, or user-window selection.
[DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr sa);
[DllImport("user32.dll")] static extern bool SetThreadDesktop(IntPtr desktop);
[DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
[DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint value);
static IntPtr fixture;

public static void TestObservation(int interval)
{
    var d = CreateDesktop("tomo-test-" + Guid.NewGuid(), IntPtr.Zero, IntPtr.Zero, 0, 0x1ff, IntPtr.Zero);
    if (d == IntPtr.Zero) throw new Exception("Test desktop unavailable");
    Exception error = null;
    var t = new System.Threading.Thread(delegate() {
        try {
            if (!SetThreadDesktop(d)) throw new Exception("Cannot isolate the fixture");
            RunFixture(interval);
        } catch (Exception e) { error = e; }
    });
    t.SetApartmentState(System.Threading.ApartmentState.STA);
    try { t.Start(); t.Join(); }
    finally { CloseDesktop(d); }
    if (error != null) throw error;
}

static void Refused(Action capture, string reason)
{
    try { capture(); }
    catch (Exception e) { if (e.Message == reason) return; throw; }
    throw new Exception("Observation should have been refused");
}

static void RunFixture(int interval)
{
    using (var f = new System.Windows.Forms.Form())
    {
        f.FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
        f.StartPosition = System.Windows.Forms.FormStartPosition.Manual;
        f.SetBounds(100,100,640,480);
        f.Paint += (sender,e) => {
            e.Graphics.FillRectangle(Brushes.Purple,0,0,320,480);
            e.Graphics.FillRectangle(Brushes.Lime,320,0,320,480);
            e.Graphics.FillRectangle(Brushes.Red,0,240,640,240);
        };
        f.Show(); f.Refresh(); System.Windows.Forms.Application.DoEvents();
        fixture = f.Handle;
        var win = (Dictionary<string,object>)Describe(fixture);
        var bounds = (Dictionary<string,object>)win["bounds"];
        var request = new Dictionary<string,object> {
            {"id", Str(win,"pid")+":"+Str(win,"hwnd")}, {"screen", win["monitor"]}, {"bounds",bounds}
        };
        int x = Int(bounds,"x"), y = Int(bounds,"y");
        Func<Dictionary<string,object>> read = () =>
            (Dictionary<string,object>)Screenshot(640,480,x,y,640,480,false,false,request);
        // Synthetic intersection with a monitor. Test nonzero offsets on both axes.
        var shot = (Dictionary<string,object>)Screenshot(320,240,x+160,y+120,320,240,false,false,request);
        using (var data = new MemoryStream(Convert.FromBase64String(Str(shot,"data"))))
        using (var bmp = new Bitmap(data))
        {
            if (bmp.GetPixel(30,30).B < 100 || bmp.GetPixel(260,30).G < 240 || bmp.GetPixel(30,210).R < 240)
                throw new Exception("Wrong clipped pixels");
        }
        request["screen"] = Rect(-1920,0,1920,1080);
        Refused(() => read(), "Window observation changed");
        request["screen"] = win["monitor"];
        using (var bar = new System.Windows.Forms.ProgressBar())
        {
            f.Controls.Add(bar);
            f.Refresh(); System.Windows.Forms.Application.DoEvents();
            if (!true.Equals(((Dictionary<string,object>)read()["window"])["busy"])) throw new Exception("Missing progress indicator");
        }
        if (!false.Equals(((Dictionary<string,object>)read()["window"])["busy"])) throw new Exception("Progress stuck");
        using (var field = new System.Windows.Forms.TextBox())
        {
            field.UseSystemPasswordChar = true;
            f.Controls.Add(field);
            f.Refresh(); System.Windows.Forms.Application.DoEvents();
            Refused(() => read(), "Window observation unavailable");
        }
        if (!SetWindowDisplayAffinity(fixture,1)) throw new Exception("Cannot set display protection");
        Refused(() => read(), "Window observation unavailable");
        if (!SetWindowDisplayAffinity(fixture,0)) throw new Exception("Cannot clear display protection");
        read();
        var ms = new List<double>();
        var process = Process.GetCurrentProcess();
        var cpu = process.TotalProcessorTime;
        long rss = process.WorkingSet64, peak = rss;
        var clock = Stopwatch.StartNew();
        // Equal-duration arms. On demand requests a single fresh read every
        // 800 ms. Both use the same native window capture and no application I/O.
        for (int next = 0; next < 8000; next += interval)
        {
            int wait = next - (int)clock.ElapsedMilliseconds;
            if (wait > 0) System.Threading.Thread.Sleep(wait);
            var start = clock.Elapsed.TotalMilliseconds;
            read();
            ms.Add(clock.Elapsed.TotalMilliseconds - start);
            process.Refresh();
            peak = Math.Max(peak, process.WorkingSet64);
        }
        System.Threading.Thread.Sleep(Math.Max(0,8000 - (int)clock.ElapsedMilliseconds));
        Console.WriteLine(NewJson().Serialize(new {
            interval, elapsedMs = clock.Elapsed.TotalMilliseconds, cpuMs = (process.TotalProcessorTime - cpu).TotalMilliseconds,
            startRss = rss, peakRss = peak, captureMs = ms
        }));
    }
}
