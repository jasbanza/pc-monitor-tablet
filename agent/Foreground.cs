// Prints the process ID of the foreground window once a second, so the agent
// can show the FPS of the app you are looking at. Exits when its output pipe
// closes, i.e. when the agent stops. Built by tray\build.cmd.

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class Foreground
{
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    static void Main()
    {
        try
        {
            while (true)
            {
                uint pid;
                GetWindowThreadProcessId(GetForegroundWindow(), out pid);
                Console.WriteLine(pid);
                Console.Out.Flush();
                Thread.Sleep(1000);
            }
        }
        catch (IOException)
        {
        }
    }
}
