// Samples Windows performance counters every <interval> milliseconds and
// prints them as CSV in typeperf's format. typeperf itself cannot sample more
// often than once a second. Exits when its output pipe closes.
// Usage: sampler.exe <interval ms> "\Object(instance)\Counter" ...
// An instance of * means every instance. Built by tray\build.cmd.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;

static class Sampler
{
    class Column
    {
        public string Category, Instance, Counter;
        public CounterSample Last;
        public bool HasLast;
    }

    static void Main(string[] args)
    {
        int interval = int.Parse(args[0]);
        // "\Object(instance)\Counter" -> category, instance, counter
        var specs = args.Skip(1).Select(spec =>
        {
            int open = spec.IndexOf('(');
            int close = spec.IndexOf(")\\", open);
            return new[] { spec.Substring(1, open - 1), spec.Substring(open + 1, close - open - 1), spec.Substring(close + 2) };
        }).ToList();
        var categories = specs.Select(s => s[0]).Distinct().ToDictionary(c => c, c => new PerformanceCounterCategory(c));
        List<Column> columns = null;
        var clock = Stopwatch.StartNew();
        long tick = 0;

        try
        {
            while (true)
            {
                // Keep a steady rate: wait for the next tick, not a fixed time after the work.
                long wait = ++tick * interval - clock.ElapsedMilliseconds;
                if (wait > 0) Thread.Sleep((int)wait);
                // Far behind, as after the PC sleeps: skip the missed ticks, not read them all at once.
                else if (wait < -interval) tick = clock.ElapsedMilliseconds / interval;

                // One read per category per tick gives every counter and instance in it.
                var data = categories.ToDictionary(c => c.Key, c => c.Value.ReadCategory());

                if (columns == null)
                {
                    columns = new List<Column>();
                    foreach (var s in specs)
                    {
                        foreach (InstanceData inst in data[s[0]][s[2]].Values)
                        {
                            if (s[1] == "*" || string.Equals(inst.InstanceName, s[1], StringComparison.OrdinalIgnoreCase))
                            {
                                columns.Add(new Column { Category = s[0], Instance = inst.InstanceName, Counter = s[2] });
                            }
                        }
                    }
                    Console.WriteLine("\"(PDH-CSV 4.0)\"," + string.Join(",",
                        columns.Select(c => "\"\\\\.\\" + c.Category + "(" + c.Instance + ")\\" + c.Counter + "\"")));
                }

                var values = columns.Select(c =>
                {
                    var instances = data[c.Category][c.Counter];
                    float value = 0;
                    if (instances.Contains(c.Instance))
                    {
                        CounterSample sample = instances[c.Instance].Sample;
                        if (c.HasLast) value = CounterSample.Calculate(c.Last, sample);
                        c.Last = sample;
                        c.HasLast = true;
                    }
                    return "\"" + value.ToString(CultureInfo.InvariantCulture) + "\"";
                });
                Console.WriteLine("\"" + DateTime.Now.ToString("o") + "\"," + string.Join(",", values));
                Console.Out.Flush();
            }
        }
        catch (IOException)
        {
        }
    }
}
