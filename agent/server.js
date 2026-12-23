// PC Monitor agent: samples this PC ten times a second and streams the
// samples to the tablet app over Server-Sent Events. No npm dependencies.
//
// The server listens on 127.0.0.1 only. The tablet reaches it through
// `adb reverse`, which this agent keeps set up for every connected device.

const http = require("node:http");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { spawn, execFile } = require("node:child_process");

const PORT = Number(process.env.PC_MONITOR_PORT) || 8642;
const INTERVAL_MS = 100; // ten samples a second
const HISTORY = 300; // chart points kept for a newly connected client: 30 s at 10 Hz
const PUBLIC_DIR = path.join(__dirname, "public");

const latest = {
  host: os.hostname(),
  cpuModel: os.cpus()[0].model.trim(),
  cpu: null,
  cores: [],
  disk: null,
  net: null,
  drives: [],
  gpu: null,
};

// Restart a long-running sampler process whenever it exits, unless the
// program is not installed (for example nvidia-smi on a PC without NVIDIA).
function keepRunning(name, start, retryDelay = () => 3000) {
  const run = () => {
    const child = start();
    let missing = false;
    child.on("error", (err) => {
      missing = err.code === "ENOENT";
      console.error(`[${name}] ${err.message}`);
    });
    child.on("close", (code) => {
      if (!missing) setTimeout(run, retryDelay(code));
    });
  };
  run();
}

// ---- Windows performance counters, via sampler.exe -------------------------
//
// sampler.exe (Sampler.cs) prints the counters in typeperf's CSV format, but
// ten times a second: typeperf cannot sample more often than once a second.

const COUNTERS = [
  "\\Processor Information(*)\\% Processor Utility",
  "\\Processor Information(_Total)\\% Processor Performance",
  "\\Processor Information(_Total)\\Processor Frequency",
  "\\PhysicalDisk(_Total)\\Disk Read Bytes/sec",
  "\\PhysicalDisk(_Total)\\Disk Write Bytes/sec",
  "\\PhysicalDisk(_Total)\\% Idle Time",
  "\\Network Interface(*)\\Bytes Received/sec",
  "\\Network Interface(*)\\Bytes Sent/sec",
  "\\LogicalDisk(*)\\% Free Space",
  "\\LogicalDisk(*)\\Free Megabytes",
];

// "\\HOST\Object(instance)\Counter" -> { object, instance, counter }
function parseCounterPath(p) {
  const cut = p.lastIndexOf("\\");
  const counter = p.slice(cut + 1);
  const m = /\\([^\\]+?)(?:\((.*)\))?$/.exec(p.slice(0, cut));
  return { object: m[1], instance: m[2] ?? "", counter };
}

function startSampler() {
  const child = spawn(path.join(__dirname, "sampler.exe"), [String(INTERVAL_MS), ...COUNTERS], { windowsHide: true });
  let columns = null;
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith('"')) return;
    const cells = line.slice(1, -1).split('","');
    if (!columns) {
      columns = cells.slice(1).map(parseCounterPath);
      return;
    }
    const values = cells.slice(1).map((v) => Number.parseFloat(v) || 0);
    applyCounters(columns, values);
    send(); // each reading goes out as it arrives, so none is skipped or sent twice
  });
  return child;
}

function applyCounters(columns, values) {
  const cores = [];
  const drives = new Map();
  let cpu = 0, perf = 0, baseMhz = 0, read = 0, write = 0, idle = 100, rx = 0, tx = 0;

  columns.forEach(({ object, instance, counter }, i) => {
    const v = values[i];
    if (object === "Processor Information") {
      if (counter === "% Processor Utility") {
        // Per-thread instances look like "0,7"; the totals end in "_Total".
        const m = /^\d+,(\d+)$/.exec(instance);
        if (m) cores[Number(m[1])] = Math.min(v, 100);
        else if (instance === "_Total") cpu = Math.min(v, 100);
      } else if (counter === "% Processor Performance") perf = v;
      else if (counter === "Processor Frequency") baseMhz = v;
    } else if (object === "PhysicalDisk") {
      if (counter === "Disk Read Bytes/sec") read = v;
      else if (counter === "Disk Write Bytes/sec") write = v;
      else if (counter === "% Idle Time") idle = v;
    } else if (object === "Network Interface") {
      if (counter === "Bytes Received/sec") rx += v;
      else tx += v;
    } else if (object === "LogicalDisk" && /^[A-Z]:$/.test(instance)) {
      const d = drives.get(instance) ?? { name: instance };
      if (counter === "% Free Space") d.freePct = v;
      else d.freeMB = v;
      drives.set(instance, d);
    }
  });

  latest.cpu = { util: cpu, mhz: Math.round((baseMhz * perf) / 100) };
  latest.cores = cores.filter((c) => c !== undefined);
  latest.disk = { read, write, active: Math.max(0, Math.min(100, 100 - idle)) };
  latest.net = { rx, tx };
  latest.drives = [...drives.values()]
    .filter((d) => d.freePct > 0)
    .map((d) => {
      const total = ((d.freeMB / d.freePct) * 100) * 1024 * 1024;
      return { name: d.name, total, used: total - d.freeMB * 1024 * 1024 };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---- NVIDIA GPU, via one long-running nvidia-smi -------------------------

const GPU_FIELDS = [
  "name", "utilization.gpu", "memory.used", "memory.total", "temperature.gpu",
  "power.draw.instant", "enforced.power.limit", "clocks.gr", "fan.speed", "clocks.mem",
];

// The card's maker, from the low four hex digits of its PCI subsystem ID.
const BOARD_VENDORS = {
  "1043": "ASUS", "1462": "MSI", "1458": "Gigabyte", "3842": "EVGA", "19DA": "Zotac", "1569": "Palit",
  "10B0": "Gainward", "196E": "PNY", "1B4C": "Galax", "7377": "Colorful", "10DE": "NVIDIA",
  "17AA": "Lenovo", "1028": "Dell", "103C": "HP", "1025": "Acer",
};
let gpuVendor = null;
execFile("nvidia-smi", ["--query-gpu=pci.sub_device_id", "--format=csv,noheader"], { windowsHide: true }, (err, out) => {
  if (err) return;
  gpuVendor = BOARD_VENDORS[out.split("\n")[0].trim().slice(-4).toUpperCase()] ?? null;
});

function startNvidiaSmi() {
  const child = spawn(
    "nvidia-smi",
    [`--query-gpu=${GPU_FIELDS.join(",")}`, "--format=csv,noheader,nounits", "-lms", String(INTERVAL_MS)],
    { windowsHide: true },
  );
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    // Only the first GPU is shown.
    const [name, ...rest] = line.split(",").map((s) => s.trim());
    if (!name || latest.gpu?.name && latest.gpu.name !== name) return;
    const [util, memUsed, memTotal, temp, power, powerLimit, clock, fan, memClock] = rest.map((v) => {
      const n = Number.parseFloat(v);
      return Number.isFinite(n) ? n : null;
    });
    latest.gpu = {
      name, util, temp, power, powerLimit, clock, fan, memClock,
      memUsed: memUsed * 1024 * 1024,
      memTotal: memTotal * 1024 * 1024,
    };
  });
  return child;
}

// ---- Frame rate, via PresentMon and the foreground window ------------------
//
// PresentMon reports every frame each app presents. The FPS shown is that of
// the foreground app, or of the busiest app when the foreground app draws
// nothing. PresentMon needs admin rights or the "Performance Log Users" group.

const PRESENTMON = path.join(__dirname, "..", "tools", "presentmon", "PresentMon.exe");
const ACCESS_DENIED = 6; // PresentMon's exit code when it may not start a trace
const apps = new Map(); // "pid|name" -> { pid, name, times: frame times in ms, seenAt }
let fpsBlocked = false;
let foregroundPid = 0;

function startPresentMon() {
  const child = spawn(PRESENTMON, [
    "--output_stdout", "--no_console_stats", "--session_name", "PcMonitor", "--stop_existing_session",
    "--no_track_display", "--no_track_input", "--no_track_gpu", "--exclude", "dwm.exe",
  ], { windowsHide: true });
  let cols = null;
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const cells = line.split(",");
    if (!cols) {
      cols = { name: cells.indexOf("Application"), pid: cells.indexOf("ProcessID"), time: cells.indexOf("TimeInMs") };
      return;
    }
    fpsBlocked = false;
    const key = `${cells[cols.pid]}|${cells[cols.name]}`;
    let app = apps.get(key);
    if (!app) apps.set(key, (app = { pid: Number(cells[cols.pid]), name: cells[cols.name], times: [] }));
    app.times.push(Number(cells[cols.time]));
    app.seenAt = Date.now();
  });
  child.on("close", (code) => { fpsBlocked = code === ACCESS_DENIED; });
  return child;
}

// gpufans.exe (GpuFans.cs) reports each GPU fan as a percentage and in RPM.
function startGpuFans() {
  const child = spawn(path.join(__dirname, "gpufans.exe"), [], { windowsHide: true });
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    latest.fans = line.split(" ").map((pair) => {
      const [percent, rpm] = pair.split(",").map((v) => (v === "" ? null : Number(v)));
      return { percent, rpm };
    });
  });
  return child;
}

function startForegroundWatch() {
  const child = spawn(path.join(__dirname, "foreground.exe"), [], { windowsHide: true });
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    foregroundPid = Number(line) || 0;
  });
  return child;
}

// Frames in the last second of each app's own timeline. Counting by the frame
// timestamps keeps the rate steady even when PresentMon's output arrives in bursts.
function currentFps() {
  if (fpsBlocked) return { blocked: true };
  let best = null;
  for (const [key, app] of apps) {
    if (Date.now() - app.seenAt > 2000) {
      apps.delete(key);
      continue;
    }
    const cutoff = app.times.at(-1) - 1000;
    while (app.times[0] <= cutoff) app.times.shift();
    const fps = app.times.length;
    const isForeground = app.pid === foregroundPid;
    if (!best || (isForeground && !best.isForeground) || (isForeground === best.isForeground && fps > best.value)) {
      best = { value: fps, app: app.name.replace(/\.exe$/i, ""), isForeground };
    }
  }
  return best && { value: best.value, app: best.app };
}

// ---- Sampling loop and history -------------------------------------------

// `history` holds the chart values of the latest samples, one point per sample.
const history = [];
const clients = new Set();

function sample() {
  const total = os.totalmem();
  return {
    t: Date.now(),
    uptime: os.uptime(),
    cpu: latest.cpu,
    cores: latest.cores,
    mem: { used: total - os.freemem(), total },
    gpu: latest.gpu && { ...latest.gpu, vendor: gpuVendor, fans: latest.fans },
    fps: currentFps(),
    disk: latest.disk,
    net: latest.net,
    drives: latest.drives,
  };
}

function chartPoint(s) {
  return {
    cpu: s.cpu.util,
    gpu: s.gpu?.util ?? 0,
    mem: (s.mem.used / s.mem.total) * 100,
    fps: s.fps?.value ?? 0,
    rx: s.net.rx,
    tx: s.net.tx,
    read: s.disk.read,
    write: s.disk.write,
  };
}

// One decimal is plenty, and it keeps the messages small.
const round = (key, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 10) / 10 : v);

// Sends a sample to every dashboard, with the newest values of every source.
function send() {
  const s = sample();
  s.point = chartPoint(s);
  history.push(s.point);
  if (history.length > HISTORY) history.shift();
  const msg = `event: sample\ndata: ${JSON.stringify(s, round)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---- Dashboard layout --------------------------------------------------------

const LAYOUT_FILE = path.join(__dirname, "layout.json");
// `tiles` lists the dashboard's tiles in order; null means the default set.
// `pins` holds the pinned tiles' spots for each orientation.
let layout = { tiles: null, pins: {} };
try {
  const saved = JSON.parse(fs.readFileSync(LAYOUT_FILE, "utf8"));
  layout = { tiles: saved.tiles ?? null, pins: saved.pins ?? {} }; // a sample rate saved before it was fixed is dropped
} catch {
  // No saved layout yet: the default tiles.
}

function saveLayout(req, res) {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    let next;
    try {
      next = JSON.parse(body);
    } catch {
      next = null;
    }
    const names = (a) => Array.isArray(a) && a.length < 50 && a.every((x) => typeof x === "string");
    const pins = next?.pins ?? {};
    const isMap = (o, valid) => o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every(valid);
    const isSpot = (p) => ["row", "col", "span"].every((k) => Number.isInteger(p?.[k]) && p[k] >= 0 && p[k] < 50) && p.span > 0;
    if (!next || !(next.tiles === null || names(next.tiles)) || !isMap(pins, (m) => isMap(m, isSpot))) {
      res.writeHead(400).end();
      return;
    }
    layout = { tiles: next.tiles, pins };
    fs.writeFileSync(LAYOUT_FILE, JSON.stringify(layout, null, 2));
    const msg = `event: layout\ndata: ${JSON.stringify(layout)}\n\n`;
    for (const client of clients) client.write(msg);
    res.writeHead(204).end();
  });
}

// ---- HTTP server ----------------------------------------------------------

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/status") {
    res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end(status().join("\n"));
    return;
  }

  if (url.pathname === "/layout" && req.method === "POST") {
    saveLayout(req, res);
    return;
  }

  if (url.pathname === "/reconnect" && req.method === "POST") {
    reconnect();
    res.writeHead(204).end();
    return;
  }

  if (url.pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    const info = { host: latest.host, cpuModel: latest.cpuModel, history, layout };
    res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify(info, round)}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  const file = path.join(PUBLIC_DIR, url.pathname === "/" ? "index.html" : url.pathname);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(404).end();
    return;
  }
  fs.readFile(file, (err, body) => {
    if (err) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(body);
  });
});

server.on("error", (err) => {
  console.error(err.code === "EADDRINUSE" ? `Port ${PORT} is in use: is the agent already running?` : err.message);
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`PC Monitor agent on http://127.0.0.1:${PORT}`);
});

// ---- Tablet connection over adb -------------------------------------------
//
// Every few seconds: keep `adb reverse` set up for each connected tablet, and
// open the app on a tablet when it connects.

const APP_ACTIVITY = "dev.pcmonitor/.MainActivity";
const ADB_CANDIDATES = [
  "adb",
  path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk", "platform-tools", "adb.exe"),
];
let adb = ADB_CANDIDATES[0];
let adbMissing = false;
let devices = []; // [{ serial, state }] from the last `adb devices`
let stalled = false; // Windows sees a debugging interface that adb gets no answer from
const known = new Set(); // connected tablets that were already set up
let syncing = false;

const adbRun = (args) =>
  new Promise((resolve, reject) => {
    execFile(adb, args, { windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

// True when Windows has an active Android debugging (ADB) USB interface.
const ADB_INTERFACE_GUID = "{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}";
const adbInterfaceEnabled = () =>
  new Promise((resolve) => {
    execFile("pnputil", ["/enum-interfaces", "/class", ADB_INTERFACE_GUID, "/enabled"], { windowsHide: true },
      (err, stdout) => resolve(!err && stdout.includes("Device Instance ID")));
  });

async function syncAdb() {
  if (syncing) return;
  syncing = true;
  try {
    const out = await adbRun(["devices"]);
    adbMissing = false;
    devices = out.split(/\r?\n/).slice(1)
      .map((l) => l.split("\t"))
      .filter((p) => p.length === 2)
      .map(([serial, state]) => ({ serial, state }));
    // The tablet's debugging link can stall while its cable stays connected.
    // Only a change of USB mode on the tablet has been seen to clear it.
    stalled = devices.length === 0 && (await adbInterfaceEnabled());
    const online = devices.filter((d) => d.state === "device").map((d) => d.serial);
    for (const serial of known) if (!online.includes(serial)) known.delete(serial);

    for (const serial of online) {
      const isNew = !known.has(serial);
      // An adb server restart drops the forwarding, so check it on every pass.
      if (isNew || !(await adbRun(["-s", serial, "reverse", "--list"])).includes(`tcp:${PORT}`)) {
        await adbRun(["-s", serial, "reverse", `tcp:${PORT}`, `tcp:${PORT}`]);
        console.log(`Tablet ${serial}: forwarding port ${PORT}`);
      }
      if (isNew) {
        known.add(serial);
        await adbRun(["-s", serial, "shell", `input keyevent KEYCODE_WAKEUP; am start -n ${APP_ACTIVITY}`]);
        console.log(`Tablet ${serial}: opened PC Monitor`);
      }
    }
  } catch (err) {
    if (err.code === "ENOENT") {
      if (adb === ADB_CANDIDATES[1]) adbMissing = true;
      else adb = ADB_CANDIDATES[1];
    }
  } finally {
    syncing = false;
  }
}

// Forget the connected tablets, so the next pass forwards the port again and
// reopens the app.
function reconnect() {
  known.clear();
  syncAdb();
}

// One status level and one line of text, for the tray app.
function status() {
  const online = devices.some((d) => d.state === "device");
  if (adbMissing) return ["problem", "adb not found"];
  if (online && clients.size) return ["live", "Tablet is showing the dashboard"];
  if (online) return ["connected", "Tablet connected, dashboard not open"];
  if (devices.some((d) => d.state === "unauthorized")) return ["problem", "Allow USB debugging on the tablet"];
  if (devices.length || stalled) return ["problem", "Tablet not responding: change its USB mode"];
  return ["waiting", "Waiting for the tablet"];
}

keepRunning("sampler", startSampler);
keepRunning("nvidia-smi", startNvidiaSmi);
keepRunning("PresentMon", startPresentMon, (code) => (code === ACCESS_DENIED ? 60000 : 3000));
keepRunning("foreground", startForegroundWatch);
keepRunning("gpufans", startGpuFans, (code) => (code === 1 ? 60000 : 3000)); // 1: no NVIDIA driver
syncAdb();
setInterval(syncAdb, 3000);
