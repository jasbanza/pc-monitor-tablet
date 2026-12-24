// Prints every running app once every <interval> milliseconds, as one JSON
// line: [["name", cpu %, private working set in bytes], ...]. Processes with
// the same name are added together, as Task Manager groups them. The CPU % is
// of the whole processor, and the memory is what Task Manager shows. Exits
// when its output pipe closes. Built by tray\build.cmd.
// Usage: tasks.exe <interval ms>

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Tasks
{
    static void Main(string[] args)
    {
        int interval = int.Parse(args[0]);
        var category = new PerformanceCounterCategory("Process");
        var last = new Dictionary<long, CounterSample>(); // by process ID
        var copy = new Regex("#\\d+$"); // "chrome#3" is the fourth process named chrome

        try
        {
            while (true)
            {
                var data = category.ReadCategory();
                var time = data["% Processor Time"];
                var ids = data["ID Process"];
                var memory = data["Working Set - Private"];
                var seen = new Dictionary<long, CounterSample>();
                var apps = new Dictionary<string, double[]>(StringComparer.OrdinalIgnoreCase);

                foreach (InstanceData inst in time.Values)
                {
                    if (inst.InstanceName == "_Total" || !ids.Contains(inst.InstanceName)) continue;
                    long id = ids[inst.InstanceName].RawValue;
                    if (id == 0) continue; // the Idle process
                    CounterSample sample = inst.Sample;
                    CounterSample before;
                    double cpu = last.TryGetValue(id, out before) ? CounterSample.Calculate(before, sample) / Environment.ProcessorCount : 0;
                    seen[id] = sample;
                    string name = copy.Replace(inst.InstanceName, "");
                    double[] app;
                    if (!apps.TryGetValue(name, out app)) apps[name] = app = new double[2];
                    app[0] += cpu;
                    if (memory.Contains(inst.InstanceName)) app[1] += memory[inst.InstanceName].RawValue;
                }
                last = seen;

                var line = new StringBuilder("[");
                foreach (var app in apps)
                {
                    if (line.Length > 1) line.Append(',');
                    line.Append("[\"").Append(app.Key.Replace("\\", "\\\\").Replace("\"", "\\\"")).Append("\",")
                        .Append(Math.Round(app.Value[0], 1).ToString(CultureInfo.InvariantCulture)).Append(',')
                        .Append(app.Value[1].ToString(CultureInfo.InvariantCulture)).Append(']');
                }
                Console.WriteLine(line.Append(']'));
                Console.Out.Flush();
                Thread.Sleep(interval);
            }
        }
        catch (IOException)
        {
        }
    }
}
