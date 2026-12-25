// PC Monitor agent: samples this PC ten times a second and streams the
// samples to the tablet app over Server-Sent Events. No npm dependencies.
//
// The server listens on 127.0.0.1 only. The tablet reaches it through
// `adb reverse`, which this agent keeps set up for every connected device.

const http = require("node:http");
const net = require("node:net");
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
// the open game (see Games below). PresentMon needs admin rights or the
// "Performance Log Users" group.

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

const appName = (app) => app.name.replace(/\.exe$/i, "");

// Frames in the last second of the app's own timeline. Counting by the frame
// timestamps keeps the rate steady even when PresentMon's output arrives in bursts.
function fpsOf(app) {
  const cutoff = app.times.at(-1) - 1000;
  while (app.times[0] <= cutoff) app.times.shift();
  return app.times.length;
}

const drew = new Set(); // the games, in lowercase, that have drawn a frame since they started

// The frame rate of the open game: the one in the foreground, or else the one
// that draws the most frames. A game that draws nothing, as when it is
// minimized, shows 0. Null when no game is open. A process that never drew,
// such as a build that a game editor runs with no window, is not an open game.
function currentFps() {
  if (fpsBlocked) return { blocked: true };
  const now = Date.now();
  for (const [key, app] of apps) if (now - app.seenAt > 2000) apps.delete(key);
  let best = null;
  for (const name of games.games) {
    const key = name.toLowerCase();
    const drawing = [...apps.values()].filter((a) => appName(a).toLowerCase() === key);
    if (drawing.length) drew.add(key);
    else if (!runningApps.has(key)) drew.delete(key);
    if (!drew.has(key)) continue;
    const value = Math.max(0, ...drawing.map(fpsOf));
    const isForeground = drawing.some((a) => a.pid === foregroundPid);
    if (!best || (isForeground && !best.isForeground) || (isForeground === best.isForeground && value > best.value)) {
      best = { value, app: name, isForeground };
    }
  }
  return best && { value: best.value, app: best.app };
}

// ---- Running apps, via tasks.exe -------------------------------------------
//
// tasks.exe (Tasks.cs) reports every running app's CPU and memory once a
// second. The Top apps tile shows the busiest, and the names tell which games
// are open.

const TOP_APPS = 12;
let runningApps = new Map(); // lowercase name -> { name, cpu: smoothed %, mem: bytes }
let topApps = [];

function startTasks() {
  const child = spawn(path.join(__dirname, "tasks.exe"), ["1000"], { windowsHide: true });
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const next = new Map();
    for (const [name, cpu, mem] of JSON.parse(line)) {
      const before = runningApps.get(name.toLowerCase());
      // Smoothed over a few seconds, so the list keeps its order long enough to read.
      next.set(name.toLowerCase(), { name, cpu: before ? before.cpu * 0.6 + cpu * 0.4 : cpu, mem });
    }
    runningApps = next;
    topApps = [...next.values()].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).slice(0, TOP_APPS);
    const msg = `event: tasks\ndata: ${JSON.stringify(topApps, round)}\n\n`;
    for (const client of clients) client.write(msg);
  });
  child.on("close", () => { runningApps = new Map(); });
  return child;
}

// ---- Games -------------------------------------------------------------------
//
// An app that draws at least 30 frames a second in the foreground for 5
// seconds in a row goes on the games list by itself. The Frame rate tile shows
// only games, so it hides while no game is open. A game counts as open from its
// first frame until no process of its name runs. An app taken for a game by mistake goes on the
// "Not games" list, which starts with apps that draw fast but are not games.

const GAMES_FILE = path.join(__dirname, "games.json");
const GAME_FPS = 30;
const GAME_MS = 5000;
let games = {
  games: [],
  notGames: [
    "brave", "chrome", "Claude", "Code", "Cursor", "Discord", "EpicGamesLauncher", "explorer", "firefox", "msedge",
    "ms-teams", "obs64", "opera", "Slack", "Spotify", "steamwebhelper", "T3 Code (Beta)", "UnrealEditor", "vivaldi", "vlc",
  ],
};
try {
  games = JSON.parse(fs.readFileSync(GAMES_FILE, "utf8"));
} catch {
  // No game found yet.
}

const listed = (list, name) => list.some((n) => n.toLowerCase() === name.toLowerCase());
let candidate = null; // { name, since }: the foreground app that may be a game

function setGames(next) {
  games = next;
  fs.writeFileSync(GAMES_FILE, JSON.stringify(games, null, 2));
  const msg = `event: games\ndata: ${JSON.stringify(games)}\n\n`;
  for (const client of clients) client.write(msg);
}

// Once a second.
function detectGames() {
  const now = Date.now();
  const app = [...apps.values()].find((a) => a.pid === foregroundPid && now - a.seenAt < 1000);
  const name = app && appName(app);
  if (!app || fpsOf(app) < GAME_FPS || listed(games.games, name) || listed(games.notGames, name)) candidate = null;
  else if (candidate?.name !== name) candidate = { name, since: now };
  else if (now - candidate.since >= GAME_MS) {
    console.log(`[games] ${name} is a game`);
    setGames({ ...games, games: [...games.games, name] });
    candidate = null;
  }
}

function saveGames(req, res) {
  readJson(req, (next) => {
    const names = (a) => Array.isArray(a) && a.length <= 500 && a.every((x) => typeof x === "string" && x.length && x.length <= 260);
    if (!names(next?.games) || !names(next?.notGames)) {
      res.writeHead(400).end();
      return;
    }
    setGames({ games: next.games, notGames: next.notGames });
    res.writeHead(204).end();
  });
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

// The network and disk charts also show the time before `history`, up to an
// hour ago. It is kept in ticks of 5 seconds, each with its number and the mean
// and peak of its samples; the dashboard merges them to the size it draws. The
// 5 minutes past the hour keep the oldest point it draws whole.
const TICK_SAMPLES = 50;
const PAST_TICKS = (65 * 60) / 5;
const past = [];
let tickCount = 0;
let leaving = []; // points that left `history` and do not fill a tick yet

// Takes a point that left `history`.
function keepPast(point) {
  leaving.push(point);
  if (leaving.length < TICK_SAMPLES) return;
  const tick = { n: tickCount++ };
  for (const key of ["rx", "tx", "read", "write"]) {
    const values = leaving.map((p) => p[key]);
    tick[key] = { mean: Math.round(values.reduce((a, b) => a + b) / values.length), peak: Math.round(Math.max(...values)) };
  }
  leaving = [];
  past.push(tick);
  if (past.length > PAST_TICKS) past.shift();
  const msg = `event: past\ndata: ${JSON.stringify(tick)}\n\n`;
  for (const res of clients) res.write(msg);
}

// One decimal is plenty, and it keeps the messages small.
const round = (key, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 10) / 10 : v);

// Sends a sample to every dashboard, with the newest values of every source.
function send() {
  const s = sample();
  s.point = chartPoint(s);
  history.push(s.point);
  if (history.length > HISTORY) keepPast(history.shift());
  const msg = `event: sample\ndata: ${JSON.stringify(s, round)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---- Dashboard layouts -------------------------------------------------------

const LAYOUT_FILE = path.join(__dirname, "layout.json");
// The saved layouts by name, the one in use, and the one to use while a game
// is open (null: the one in use). In each layout, `tiles` lists the
// dashboard's tiles in order (null means the default set), and `pins` holds
// the pinned tiles' spots for each orientation. `charts` says how the network
// and disk charts show the past in every layout: how many minutes back they go,
// and the widths of their two compressed zones in %.
let layouts = { active: "My layout", game: null, charts: { minutes: 15, left: 15, middle: 25 }, layouts: { "My layout": { tiles: null, pins: {} } } };
try {
  const saved = JSON.parse(fs.readFileSync(LAYOUT_FILE, "utf8"));
  // A file from before saved layouts holds a single layout.
  layouts = { ...layouts, ...(saved.layouts ? saved : { layouts: { "My layout": { tiles: saved.tiles ?? null, pins: saved.pins ?? {} } } }) };
} catch {
  // No saved layout yet: the default tiles.
}

// Calls `handle` with the request's JSON body, or null if it is not JSON.
function readJson(req, handle) {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      json = null;
    }
    handle(json);
  });
}

function saveLayouts(req, res) {
  readJson(req, (next) => {
    const names = (a) => Array.isArray(a) && a.length < 50 && a.every((x) => typeof x === "string");
    const isMap = (o, valid) => o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every(valid);
    const isSpot = (p) => ["row", "col", "span"].every((k) => Number.isInteger(p?.[k]) && p[k] >= 0 && p[k] < 50) && p.span > 0;
    const isLayout = (l) => isMap(l, () => true) && (l.tiles === null || names(l.tiles)) && isMap(l.pins, (m) => isMap(m, isSpot));
    const isCharts = (c) => [15, 30, 60].includes(c?.minutes) && [c.left, c.middle].every((w) => Number.isInteger(w) && w >= 10) && c.left + c.middle <= 80;
    const keys = Object.keys(next?.layouts ?? {});
    if (!isCharts(next?.charts) || !isMap(next?.layouts, isLayout) || keys.length > 20 || !keys.every((k) => k.length && k.length <= 40) || !keys.includes(next.active) || !(next.game == null || keys.includes(next.game))) {
      res.writeHead(400).end();
      return;
    }
    const { minutes, left, middle } = next.charts;
    layouts = { active: next.active, game: next.game ?? null, charts: { minutes, left, middle }, layouts: Object.fromEntries(keys.map((k) => [k, { tiles: next.layouts[k].tiles, pins: next.layouts[k].pins }])) };
    fs.writeFileSync(LAYOUT_FILE, JSON.stringify(layouts, null, 2));
    const msg = `event: layout\ndata: ${JSON.stringify(layouts)}\n\n`;
    for (const client of clients) client.write(msg);
    res.writeHead(204).end();
  });
}

// ---- T3 Code sessions and AI usage ------------------------------------------
//
// While T3 Code runs, the agent reads its threads and its providers' usage
// limits every 2 seconds, read-only, and sends the dashboard what changed.
// `t3` is null while T3 Code is not running; the dashboard then hides its tiles.

const T3_DIR = path.join(os.homedir(), ".t3");
let sqlite = null;
try {
  sqlite = require("node:sqlite"); // Node.js 22.13 and later
} catch {}
let t3 = null;
let t3Db = null;
let t3Error = "";

// Each thread with its latest run, and since when it has an unanswered question.
const THREADS_SQL = `
  select t.title, t.payload_json, r.status, r.completed_at,
    (select min(created_at) from orchestration_v2_projection_runtime_requests q
      where q.thread_id = t.thread_id and q.resolved_at is null) as asked_at
  from orchestration_v2_projection_threads t
  left join orchestration_v2_projection_runs r on r.run_id = (
    select run_id from orchestration_v2_projection_runs
    where thread_id = t.thread_id order by ordinal desc limit 1)
  where t.archived_at is null and t.deleted_at is null`;
const ENDED = { completed: "Done", failed: "Failed", interrupted: "Stopped" };
const ENDED_BY_YOU = ["cancelled", "rolled_back"];

// A thread waits on you when its agent asks a question, or when its latest run
// ended after you last opened it. Settled and snoozed threads are left out, and
// so are subagent threads, whose parent thread reports them.
function readSessions(now) {
  t3Db ??= new sqlite.DatabaseSync(path.join(T3_DIR, "userdata", "statev2.sqlite"), { readOnly: true });
  const minutes = (at) => Math.max(0, Math.round((now - Date.parse(at)) / 60000));
  const waiting = [];
  const working = [];
  for (const row of t3Db.prepare(THREADS_SQL).all()) {
    const t = JSON.parse(row.payload_json);
    const ended = row.completed_at;
    const settled = t.settledOverride !== "active" && t.settledAt && !(ended > t.settledAt);
    const snoozed = t.snoozedUntil && Date.parse(t.snoozedUntil) > now;
    if (t.lineage?.relationshipToParent === "subagent" || settled || snoozed || !row.status) continue;
    if (ENDED[row.status]) {
      if (!t.lastVisitedAt || ended > t.lastVisitedAt) waiting.push({ title: row.title, state: ENDED[row.status], min: minutes(ended) });
    } else if (!ENDED_BY_YOU.includes(row.status)) {
      if (row.asked_at) waiting.push({ title: row.title, state: "Question", min: minutes(row.asked_at) });
      else working.push({ title: row.title });
    }
  }
  // Questions first, then the newest.
  waiting.sort((a, b) => (b.state === "Question") - (a.state === "Question") || a.min - b.min);
  return { waiting, working };
}

// The usage windows of each provider T3 Code has turned on, from its caches.
function readUsage(now) {
  const dir = path.join(T3_DIR, "caches");
  const usage = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    let p;
    try {
      p = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    } catch {
      continue; // T3 Code is writing it
    }
    if (!p.enabled || !p.installed) continue;
    for (const w of p.usageLimits?.windows ?? []) {
      if (!w.resetsAt && !w.usedPercent) continue; // a window not in use
      // "Session" belongs to the provider; "Gemini Models · 5-hour" names its own models.
      const group = /^(Session|Weekly)$/.test(w.label) ? p.displayName : w.label.split(" · ")[0].replace(/ models$/i, "");
      const mins = w.windowDurationMins;
      const span = !mins ? w.kind : mins % 1440 === 0 ? `${mins / 1440}d` : `${Math.round(mins / 60)}h`; // "5h", "7d"
      usage.push({
        provider: group,
        span,
        name: `${group} ${span}`,
        windowMin: mins ?? null,
        percent: Math.round(w.usedPercent),
        resetsMin: w.resetsAt ? Math.max(0, Math.round((Date.parse(w.resetsAt) - now) / 60000)) : null,
      });
    }
  }
  return usage.sort((a, b) => a.name.localeCompare(b.name));
}

const reachable = (port) => new Promise((resolve) => {
  const socket = net.connect({ port, host: "127.0.0.1", timeout: 1000 });
  const done = (up) => {
    socket.destroy();
    resolve(up);
  };
  socket.on("connect", () => done(true)).on("error", () => done(false)).on("timeout", () => done(false));
});

async function pollT3() {
  let next = null;
  let port = null;
  try {
    ({ port } = JSON.parse(fs.readFileSync(path.join(T3_DIR, "userdata", "server-runtime.json"), "utf8")));
  } catch {} // T3 Code has never run here
  if (port && (await reachable(port))) {
    const now = Date.now();
    let sessions = { waiting: null, working: [] }; // null: the threads could not be read
    let error = "";
    try {
      if (sqlite) sessions = readSessions(now);
      else error = "node:sqlite needs Node.js 22.13 or later";
    } catch (err) {
      error = err.message;
    }
    if (error && error !== t3Error) console.error(`[t3] ${error}`);
    t3Error = error;
    let usage = [];
    try {
      usage = readUsage(now);
    } catch {}
    next = { ...sessions, usage };
  } else if (t3Db) {
    t3Db.close();
    t3Db = null;
  }
  const json = JSON.stringify(next);
  if (json === JSON.stringify(t3)) return;
  t3 = next;
  for (const client of clients) client.write(`event: t3\ndata: ${json}\n\n`);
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
    saveLayouts(req, res);
    return;
  }

  if (url.pathname === "/games" && req.method === "POST") {
    saveGames(req, res);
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
    const info = { host: latest.host, cpuModel: latest.cpuModel, history, past, layouts, t3, games, tasks: topApps };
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
        // Clear the app's task first: an `am start -n` intent does not match the
        // launcher's, so Android would stack another copy on top of the open one.
        await adbRun(["-s", serial, "shell", `input keyevent KEYCODE_WAKEUP; am start --activity-clear-task -n ${APP_ACTIVITY}`]);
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
keepRunning("tasks", startTasks);
setInterval(detectGames, 1000);
syncAdb();
setInterval(syncAdb, 3000);
pollT3();
setInterval(pollT3, 2000);
