// Prints each fan of the first NVIDIA GPU once a second as "percent,rpm"
// pairs, for example "33,614 34,659". nvidia-smi reports only one fan, and only
// as a percentage. The rpm is left empty when the driver cannot report it.
// Exits when its output pipe closes, i.e. when the agent stops, and with code 1
// when there is no NVIDIA driver. Built by tray\build.cmd.

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class GpuFans
{
    [StructLayout(LayoutKind.Sequential)]
    struct FanSpeedInfo { public uint version; public uint fan; public uint speed; }

    [DllImport("nvml.dll")] static extern int nvmlInit_v2();
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetHandleByIndex_v2(uint index, out IntPtr device);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetNumFans(IntPtr device, out uint count);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetFanSpeed_v2(IntPtr device, uint fan, out uint percent);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetFanSpeedRPM(IntPtr device, ref FanSpeedInfo info);

    static int Main()
    {
        IntPtr device;
        uint count;
        try
        {
            if (nvmlInit_v2() != 0 || nvmlDeviceGetHandleByIndex_v2(0, out device) != 0
                || nvmlDeviceGetNumFans(device, out count) != 0) return 1;
        }
        catch (DllNotFoundException)
        {
            return 1;
        }

        // NVML versions its structs: the size in the low bits, version 1 in the top byte.
        var info = new FanSpeedInfo { version = (uint)Marshal.SizeOf(typeof(FanSpeedInfo)) | (1u << 24) };
        var fans = new string[count];
        try
        {
            while (true)
            {
                for (uint i = 0; i < count; i++)
                {
                    uint percent;
                    info.fan = i;
                    bool hasPercent = nvmlDeviceGetFanSpeed_v2(device, i, out percent) == 0;
                    bool hasRpm = nvmlDeviceGetFanSpeedRPM(device, ref info) == 0;
                    fans[i] = (hasPercent ? percent.ToString() : "") + "," + (hasRpm ? info.speed.ToString() : "");
                }
                Console.WriteLine(string.Join(" ", fans));
                Console.Out.Flush();
                Thread.Sleep(1000);
            }
        }
        catch (IOException)
        {
            return 0;
        }
    }
}
