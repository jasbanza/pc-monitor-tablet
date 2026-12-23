// PC Monitor tray app: runs the agent in the background, shows the tablet's
// connection status in the system tray, and offers Reconnect and Quit.
// Build with build.cmd (uses the C# compiler that ships with Windows).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

static class Program
{
    [STAThread]
    static void Main()
    {
        bool firstInstance;
        using (new Mutex(true, "PcMonitorTray", out firstInstance))
        {
            if (!firstInstance) return;
            Application.EnableVisualStyles();
            Application.Run(new TrayApp());
        }
    }
}

class TrayApp : ApplicationContext
{
    const string AgentUrl = "http://127.0.0.1:8642/";

    readonly NotifyIcon tray = new NotifyIcon();
    readonly ToolStripMenuItem statusItem = new ToolStripMenuItem { Enabled = false };
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 2000 };
    readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
    Process agent;

    public TrayApp()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add(statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Reconnect tablet", null, delegate { Reconnect(); });
        menu.Items.Add("Edit layout", null, delegate { Process.Start(AgentUrl + "?edit"); });
        menu.Items.Add("Quit", null, delegate { Quit(); });
        tray.ContextMenuStrip = menu;

        SetStatus("starting", "Starting the agent");
        tray.Visible = true;
        timer.Tick += delegate { Poll(); };
        timer.Start();
        Poll();
    }

    void Poll()
    {
        string body = Request("status", "GET");
        if (body != null)
        {
            string[] parts = body.Split(new[] { '\n' }, 2);
            SetStatus(parts[0], parts.Length > 1 ? parts[1] : "");
            return;
        }

        // The agent is not answering: start it, or restart it if it exited.
        bool crashed = agent != null && agent.HasExited;
        if (agent == null || crashed)
        {
            if (!StartAgent())
            {
                SetStatus("stopped", "Could not start the agent (is Node.js installed?)");
                return;
            }
        }
        if (crashed) SetStatus("stopped", "The agent stopped, restarting it");
        else SetStatus("starting", "Starting the agent");
    }

    bool StartAgent()
    {
        string script = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"..\agent\server.js"));
        try
        {
            agent = Process.Start(new ProcessStartInfo("node.exe", "\"" + script + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WorkingDirectory = Path.GetDirectoryName(script),
            });
            return true;
        }
        catch (Exception)
        {
            agent = null;
            return false;
        }
    }

    void Reconnect()
    {
        Request("reconnect", "POST");
        Poll();
    }

    void Quit()
    {
        timer.Stop();
        tray.Visible = false;
        if (agent != null && !agent.HasExited)
        {
            // End the whole process tree, so the agent's typeperf and
            // nvidia-smi samplers stop too.
            var kill = Process.Start(new ProcessStartInfo("taskkill", "/PID " + agent.Id + " /T /F")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
            });
            kill.WaitForExit(5000);
        }
        ExitThread();
    }

    // Returns the response body, or null when the agent does not answer.
    static string Request(string path, string method)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(AgentUrl + path);
            req.Method = method;
            req.Timeout = 1500;
            req.Proxy = null;
            if (method == "POST") req.ContentLength = 0;
            using (var res = req.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream()))
            {
                return reader.ReadToEnd();
            }
        }
        catch (WebException)
        {
            return null;
        }
    }

    void SetStatus(string level, string text)
    {
        statusItem.Text = text;
        string tip = "PC Monitor: " + text;
        tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip; // the tray's tooltip limit

        Icon icon;
        if (!icons.TryGetValue(level, out icon))
        {
            icon = MakeIcon(ColorFor(level));
            icons[level] = icon;
        }
        tray.Icon = icon;
    }

    static Color ColorFor(string level)
    {
        switch (level)
        {
            case "live": return ColorTranslator.FromHtml("#0aac23");
            case "connected":
            case "problem": return ColorTranslator.FromHtml("#fbb315");
            case "stopped": return ColorTranslator.FromHtml("#dc3c3d");
            default: return ColorTranslator.FromHtml("#9c9c9c");
        }
    }

    // A status-colored disc with the app's pulse line.
    static Icon MakeIcon(Color color)
    {
        using (var bmp = new Bitmap(32, 32))
        using (var g = Graphics.FromImage(bmp))
        using (var fill = new SolidBrush(color))
        using (var pen = new Pen(Color.White, 3f) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round })
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.FillEllipse(fill, 1, 1, 30, 30);
            g.DrawLines(pen, new[]
            {
                new PointF(6, 17), new PointF(11, 17), new PointF(14, 9), new PointF(18, 24),
                new PointF(21, 14), new PointF(23, 17), new PointF(26, 17),
            });
            return Icon.FromHandle(bmp.GetHicon());
        }
    }
}
