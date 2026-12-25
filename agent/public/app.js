const N = 300; // points shown in each chart: 30 seconds at ten samples a second
const GB = 1024 ** 3;
const $ = (id) => document.getElementById(id);
// Writing text costs a layout on the tablet even when it is unchanged, ten times a second.
const writeText = (el, text) => { if (el.textContent !== String(text)) el.textContent = text; };
const setText = (id, text) => writeText($(id), text);

let latest = null; // the newest sample
let t3 = null; // T3 Code's sessions and the AI usage limits; null while T3 Code is not running
let tasks = []; // the apps that use the most CPU: [{ name, cpu, mem }]
let games = { games: [], notGames: [] }; // apps found to be games, and apps that are not
let points = []; // chart values of the latest samples
let past = []; // the network and disk values before `points`, in ticks of 5 seconds: { n, rx: { mean, peak }, ... }
let lastSampleAt = Date.now();
let source = null;
let connectedBefore = false;

// ---- Formatting -------------------------------------------------------------

const pct = (v) => (v == null ? "–" : Math.round(v));

function bits(bytesPerSec) {
  const b = bytesPerSec * 8;
  if (b < 1e3) return `${Math.round(b)} bps`;
  if (b < 1e6) return `${Math.round(b / 1e3)} Kbps`;
  if (b < 1e9) return `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} Mbps`;
  return `${(b / 1e9).toFixed(2)} Gbps`;
}

function bytes(bytesPerSec) {
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 ** 2) return `${Math.round(bytesPerSec / 1024)} KB/s`;
  if (bytesPerSec < GB) return `${(bytesPerSec / 1024 ** 2).toFixed(bytesPerSec < 10 * 1024 ** 2 ? 1 : 0)} MB/s`;
  return `${(bytesPerSec / GB).toFixed(2)} GB/s`;
}

function uptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `up ${d}d ${h}h` : `up ${h}h ${m}m`;
}

const pctLabel = (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;

// Minutes as "5m", "3h" or "2d" ago, and as "3h 20m" or "2d 4h" to go.
const ago = (min) => (min < 1 ? "now" : min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`);
const until = (min) => (min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${Math.floor(min / 1440)}d ${Math.floor((min % 1440) / 60)}h`);

// ---- Charts -----------------------------------------------------------------

const SVG = "http://www.w3.org/2000/svg";

const AVERAGE = 30; // points in each moving average: 3 seconds

// The mean of each value and the ones before it, up to AVERAGE of them.
function movingAverage(values) {
  let sum = 0;
  return values.map((v, i) => {
    sum += v - (i >= AVERAGE ? values[i - AVERAGE] : 0);
    return sum / Math.min(i + 1, AVERAGE);
  });
}

// Each chart scales so the highest value in view touches the top, unless it
// has a fixed max, and labels the top line with that value. The baseline is
// always zero. Each series' moving average is drawn solid over its samples,
// which are fainter.
//
// A chart with a past shows the last 30 seconds on the right. Left of them the
// time is compressed, in two zones set in the charts panel. A point's peak is
// drawn like the samples and its mean like their average. The past has a scale
// of its own, so that an old burst does not flatten the last 30 seconds.
const LIVE = 30; // seconds
const TICK = 5; // seconds in each tick from the agent
const PAST_TICKS = (65 * 60) / TICK; // as many as the agent keeps
const POINT_SIZES = [5, 10, 15, 20, 30, 60, 120, 300]; // seconds a point can stand for

// The compressed zones, oldest first: `from` and `to` in seconds ago, `width`
// in % of the chart, and `size`, the seconds in each point. That is the finest
// size that gives a point at least 0.6% of the chart, so a wider zone shows
// more detail.
function pastZones() {
  const { minutes, left, middle } = saved.charts;
  const near = minutes === 60 ? 600 : 300;
  return [[minutes * 60, near, left], [near, LIVE, middle]].map(([from, to, width]) => ({
    from, to, width, size: POINT_SIZES.find((size) => (from - to) / size <= (width * 5) / 3),
  }));
}

// The agent's ticks merged to the points of each zone, with `x` in % of the
// chart. A point starts at a multiple of its size, not at the newest tick, so
// that it keeps its shape while it moves left.
let merged = {};
function pastPoints() {
  if (merged.past === past && merged.charts === saved.charts) return merged.points; // it changes only every 5 seconds
  const [old, recent] = pastZones();
  const last = past.at(-1)?.n;
  const age = (n) => LIVE + (last - n) * TICK;
  const endIn = (zone, n) => Math.min(n - (n % (zone.size / TICK)) + zone.size / TICK - 1, last);
  const x = (a) => (a >= old.to
    ? (old.width * (old.from - a)) / (old.from - old.to)
    : old.width + (recent.width * (recent.from - a)) / (recent.from - recent.to));
  const groups = new Map(); // the ticks of each point, by the number of its last tick
  for (const tick of past) {
    let end = endIn(old, tick.n);
    if (age(end) < old.to) end = endIn(recent, tick.n); // only whole points move to the old zone
    if (age(end) > old.from) continue;
    if (!groups.has(end)) groups.set(end, []);
    groups.get(end).push(tick);
  }
  const points = [...groups].map(([end, ticks]) => ({
    x: x(age(end)),
    mean: (key) => ticks.reduce((sum, t) => sum + t[key].mean, 0) / ticks.length,
    peak: (key) => Math.max(...ticks.map((t) => t[key].peak)),
  }));
  merged = { past, charts: saved.charts, points };
  return points;
}

function makeChart(el, { keys, label, area = false, max: fixedMax, average = true, hasPast = false }) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${N - 1} 100`);
  svg.setAttribute("preserveAspectRatio", "none");
  for (const y of [0, 50, 100]) {
    const line = document.createElementNS(SVG, "line");
    line.setAttribute("x1", 0);
    line.setAttribute("x2", N - 1);
    line.setAttribute("y1", y);
    line.setAttribute("y2", y);
    line.setAttribute("class", y === 100 ? "gridline baseline" : "gridline");
    svg.append(line);
  }
  const fill = area ? svg.appendChild(document.createElementNS(SVG, "path")) : null;
  fill?.setAttribute("class", "area");
  const addLine = (className) => {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("class", className);
    return svg.appendChild(p);
  };
  const lines = keys.map((_, i) => addLine(`line s${i + 1}${average ? " raw" : ""}`));
  const averages = average ? keys.map((_, i) => addLine(`line avg s${i + 1}`)) : [];
  el.append(svg);

  const addLabel = (className) => {
    const span = document.createElement("span");
    span.className = className;
    return el.appendChild(span);
  };
  const ymax = addLabel("ymax");

  const y = (v, max) => (100 - (v / max) * 100).toFixed(2);
  let nowFrom = 0; // where the last 30 seconds start, in % of the width
  const x = (i) => (nowFrom ? ((nowFrom / 100) * (N - 1) + i * (1 - nowFrom / 100)).toFixed(1) : i);
  // Newest sample at the right edge; a short history leaves the left empty.
  const path = (values, max) => {
    const off = N - values.length;
    return values.map((v, i) => `${i ? "L" : "M"}${x(off + i)},${y(v, max)}`).join("");
  };

  let drawPast = () => {};
  if (hasPast) {
    const pastLines = keys.map((_, i) => [["peak", addLine(`line s${i + 1} raw`)], ["mean", addLine(`line avg s${i + 1}`)]]);
    const pastMax = addLabel("ymax past");
    const starts = [0, 1, 2].map(() => ({ ago: addLabel("ago"), line: addLine("gridline baseline") })); // of each zone
    let drawn = null;
    drawPast = () => {
      const points = pastPoints();
      if (points === drawn) return;
      drawn = points;
      const zones = pastZones();
      nowFrom = zones[0].width + zones[1].width;
      [[zones[0].from, 0], [zones[1].from, zones[0].width], [LIVE, nowFrom]].forEach(([seconds, at], i) => {
        starts[i].ago.textContent = seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${seconds / 60}m` : `${seconds / 3600}h`;
        starts[i].ago.style.left = `${at}%`;
        starts[i].line.setAttribute("d", at ? `M${(at / 100) * (N - 1)},0V100` : "");
      });
      pastMax.style.right = `${100 - nowFrom}%`;
      const max = Math.max(0, ...points.flatMap((p) => keys.map(p.peak))) || 1;
      keys.forEach((key, k) => {
        for (const [value, line] of pastLines[k]) {
          line.setAttribute("d", points.map((p, i) => `${i ? "L" : "M"}${((p.x / 100) * (N - 1)).toFixed(1)},${y(p[value](key), max)}`).join(""));
        }
      });
      writeText(pastMax, points.length ? label(max) : "");
    };
  }

  return (valueSets) => {
    drawPast();
    const max = fixedMax ?? (Math.max(0, ...valueSets.flat()) || 1); // all zero: any scale works
    valueSets.forEach((values, i) => {
      lines[i].setAttribute("d", path(values, max));
      averages[i]?.setAttribute("d", path(movingAverage(values), max));
    });
    if (fill) {
      const v = valueSets[0];
      fill.setAttribute("d", v.length ? `${path(v, max)}L${N - 1},100L${N - v.length},100Z` : "");
    }
    writeText(ymax, label(max));
  };
}

// What each data-chart shows: its series are keys of the chart points.
const CHARTS = {
  cpu: { keys: ["cpu"], area: true, label: pctLabel },
  gpu: { keys: ["gpu"], area: true, label: pctLabel },
  mem: { keys: ["mem"], area: true, label: pctLabel, max: 100, average: false },
  fps: { keys: ["fps"], area: true, label: (v) => `${Math.round(v)} fps` },
  net: { keys: ["rx", "tx"], label: bits, hasPast: true },
  disk: { keys: ["read", "write"], label: bytes, hasPast: true },
};

// ---- Rendering --------------------------------------------------------------

const main = document.querySelector("main");
// The dashboard's tiles and, while the add panel is open, its previews.
const all = (selector) => document.querySelectorAll(selector);
const show = (key, text) => { for (const el of all(`[data-bind="${key}"]`)) writeText(el, text); };
const meter = (key, fraction) => {
  for (const el of all(`[data-meter="${key}"]`)) el.style.width = `${fraction * 100}%`;
};

// Peak hold: the highest value lately. A new value replaces the held one when
// it is higher, or when the held one is `ms` old.
function peakHold(ms) {
  let value = -Infinity;
  let at = 0;
  return (v) => {
    const now = Date.now();
    if (v >= value || now - at >= ms) [value, at] = [v, now];
    return value;
  };
}

const PEAK_HOLD = 5000; // each thread's peak dot
const TEXT_HOLD = 300; // numbers that change too fast to read at ten samples a second
const threadPeaks = [];
const held = Object.fromEntries(["busiest", "mhz", "rx", "tx", "read", "write", "active"].map((k) => [k, peakHold(TEXT_HOLD)]));

function renderThreads(cores) {
  const peaks = cores.map((v, i) => (threadPeaks[i] ??= peakHold(PEAK_HOLD))(v));
  for (const cols of all("[data-threads]")) {
    if (cols.children.length !== cores.length) {
      cols.replaceChildren(...cores.map(() => {
        const col = document.createElement("div");
        col.className = "col";
        const peak = document.createElement("span");
        peak.className = "peak";
        col.append(document.createElement("i"), peak);
        return col;
      }));
    }
    cores.forEach((v, i) => {
      cols.children[i].firstChild.style.height = `${v}%`;
      cols.children[i].lastChild.style.bottom = `${peaks[i]}%`;
    });
  }
  show("threads-n", cores.length);
  show("threads-busiest", cores.length ? `${Math.round(held.busiest(Math.max(...cores)))}%` : "–");
}

const FAN_ICON = `<svg viewBox="-50 -50 100 100"><circle class="ring" r="46"/>${[0, 72, 144, 216, 288]
  .map((a) => `<path class="blade" transform="rotate(${a})" d="M0-7C-12-18-10-38 6-42C16-32 12-16 0-7Z"/>`).join("")
}<circle class="blade" r="8"/></svg>`;

// Degrees a second a fan icon turns at 100%, in proportion below that. The
// icons turn in steps with the samples, because the tablet cannot run a smooth
// animation beside them: each sample stalls its frames for about 66 ms. A step
// of at most a third of the 72° between blades keeps the direction clear.
const FAN_SPEED = 240;

function spin(icon, percent) {
  const now = Date.now();
  const elapsed = Math.min(now - (icon.at ?? now), 100) / 1000;
  icon.at = now;
  icon.angle = ((icon.angle ?? 0) + (FAN_SPEED * percent * elapsed) / 100) % 360;
  icon.style.transform = `rotate(${icon.angle}deg)`;
}

// One row and one icon per GPU fan. Without the fan helper, nvidia-smi's single fan speed.
function renderFans(g) {
  const fans = g?.fans?.length ? g.fans : g?.fan != null ? [{ percent: g.fan, rpm: null }] : [];
  for (const box of all("[data-fans]")) {
    if (box.children.length !== fans.length) {
      box.replaceChildren(...fans.map((_, i) => {
        const row = document.createElement("div");
        row.className = "row";
        row.innerHTML = "<span></span><b></b>";
        row.firstChild.textContent = fans.length > 1 ? `Fan ${i + 1}` : "Fan";
        return row;
      }));
    }
    fans.forEach((f, i) => {
      const parts = [f.percent == null ? null : `${f.percent}%`, f.rpm == null ? null : `${f.rpm.toLocaleString()} RPM`];
      writeText(box.children[i].lastChild, parts.filter(Boolean).join(" · ") || "–");
    });
  }
  for (const box of all("[data-spinners]")) {
    if (box.children.length !== fans.length) box.innerHTML = FAN_ICON.repeat(fans.length);
    fans.forEach((f, i) => spin(box.children[i], f.percent ?? 0));
  }
}

function renderDrives(drives) {
  for (const box of all("[data-drives]")) {
    if (box.children.length !== drives.length) {
      box.replaceChildren(...drives.map(() => {
        const row = document.createElement("div");
        row.className = "row";
        row.innerHTML = '<span></span><b></b><div class="meter"><i></i></div>';
        return row;
      }));
    }
    drives.forEach((d, i) => {
      const [name, value, bar] = box.children[i].children;
      writeText(name, d.name);
      writeText(value, `${Math.round(d.used / GB)} / ${Math.round(d.total / GB)} GB`);
      bar.firstChild.style.width = `${(d.used / d.total) * 100}%`;
      box.children[i].classList.toggle("alert", d.used / d.total > 0.9);
    });
  }
}

// List rows, added or removed to match the number of items.
function rowsFor(box, n, html, className = "row") {
  while (box.children.length < n) {
    const row = document.createElement("div");
    row.className = className;
    row.innerHTML = html;
    box.append(row);
  }
  while (box.children.length > n) box.lastChild.remove();
  return [...box.children];
}

// Providers with a logo in index.html; others show their name.
const LOGOS = { Claude: "claude", Codex: "openai", Gemini: "gemini" };

// A provider's logo, or its name, and then `suffix`. Written only when it changes.
function setProvider(el, provider, suffix = "") {
  if (el.dataset.key === provider + suffix) return;
  el.dataset.key = provider + suffix;
  const logo = LOGOS[provider];
  if (logo) el.innerHTML = `<svg class="logo" role="img" aria-label="${provider}"><use href="#logo-${logo}"/></svg>${suffix}`;
  else el.textContent = provider + suffix;
}

// The threads waiting on you, then the ones working, and each usage window.
function renderT3() {
  if (!t3) return;
  const { waiting, working, usage } = t3;
  show("t3-waiting", waiting ? waiting.length : "–");
  show("t3-working", working.length ? `${working.length} working` : "");
  const items = waiting
    ? [...waiting.map((w) => [w.title, `${w.state} · ${ago(w.min)}`, false]), ...working.map((w) => [w.title, "Working", true])]
    : [["Cannot read T3 Code's threads", "", true]];
  for (const box of all("[data-sessions]")) {
    rowsFor(box, items.length, "<span></span><b></b>").forEach((row, i) => {
      const [title, state, quiet] = items[i];
      writeText(row.firstChild, title);
      writeText(row.lastChild, state);
      row.classList.toggle("quiet", quiet);
    });
  }
  // Each usage bar shows what is left of its limit, so it runs down as it is used.
  // Its white pace mark shows what is left of the window's time: a bar that ends
  // to the right of the mark is being used more slowly than the window passes.
  const left = (u) => Math.max(0, 100 - u.percent);
  const pace = (mark, u) => {
    mark.hidden = u.resetsMin == null || !u.windowMin;
    mark.style.left = `${Math.min(100, (u.resetsMin / u.windowMin) * 100)}%`;
  };
  for (const box of all("[data-usage]")) {
    rowsFor(box, usage.length, '<span></span><b></b><div class="meter"><i></i><span class="pace"></span></div>').forEach((row, i) => {
      const u = usage[i];
      const [name, value, bar] = row.children;
      setProvider(name, u.provider, ` ${u.span}`);
      writeText(value, u.resetsMin == null ? `${left(u)}%` : `${left(u)}% · ${until(u.resetsMin)}`);
      bar.firstChild.style.width = `${left(u)}%`;
      pace(bar.lastChild, u);
      value.classList.toggle("over", u.percent > 90);
      bar.firstChild.classList.toggle("over", u.percent > 90);
    });
  }
  // One line per provider, its windows side by side, for a tile with less height.
  const providers = new Map();
  for (const u of usage) providers.set(u.provider, [...(providers.get(u.provider) ?? []), u]);
  for (const box of all("[data-usage-compact]")) {
    rowsFor(box, providers.size, '<span></span><div class="windows"></div>').forEach((row, i) => {
      const [provider, windows] = [...providers][i];
      setProvider(row.firstChild, provider);
      rowsFor(row.lastChild, windows.length, '<em></em><div class="meter"><i></i><span class="pace"></span></div><b></b>', "window").forEach((el, j) => {
        const u = windows[j];
        const [span, bar, value] = el.children;
        writeText(span, u.span);
        writeText(value, `${left(u)}%`);
        bar.firstChild.style.width = `${left(u)}%`;
        pace(bar.lastChild, u);
        value.classList.toggle("over", u.percent > 90);
        bar.firstChild.classList.toggle("over", u.percent > 90);
      });
    });
  }
}

// The busiest apps, with their CPU and memory.
function renderTasks() {
  for (const box of all("[data-tasks]")) {
    rowsFor(box, tasks.length, "<span></span><b></b><b></b>").forEach((row, i) => {
      const { name, cpu, mem } = tasks[i];
      const [label, cpuText, memText] = row.children;
      writeText(label, name);
      writeText(cpuText, pctLabel(cpu));
      writeText(memText, mem < GB ? `${Math.round(mem / 2 ** 20)} MB` : `${(mem / GB).toFixed(1)} GB`);
    });
  }
}

function render() {
  const s = latest;
  if (!s) return;

  setText("uptime", uptime(s.uptime));

  show("cpu-v", pct(s.cpu.util));
  show("cpu-d", `${(held.mhz(s.cpu.mhz) / 1000).toFixed(2)} GHz`);
  renderThreads(s.cores);

  const memPct = (s.mem.used / s.mem.total) * 100;
  show("mem-v", pct(memPct));
  show("mem-d", `${((s.mem.total - s.mem.used) / GB).toFixed(1)} of ${(s.mem.total / GB).toFixed(1)} GB free`);

  const f = s.fps;
  show("fps-v", f?.value ?? "–");
  show("fps-d", f?.blocked ? "Sign out and in to enable" : f?.app ?? "No game is open");

  const g = s.gpu;
  if (g) {
    show("gpu-v", pct(g.util));
    const name = g.name.replace(/^NVIDIA (GeForce )?/, "");
    show("gpu-name", name);
    show("gpu-temp", g.temp == null ? "" : `${Math.round(g.temp)} °C`);
    show("gpu-power", g.power == null ? "" : `${Math.round(g.power)} W`);
    show("card-name", [g.vendor, name].filter(Boolean).join(" "));
    show("vram-v", `${(g.memUsed / GB).toFixed(1)} / ${(g.memTotal / GB).toFixed(1)} GB`);
    meter("vram", g.memUsed / g.memTotal);
    show("power-v", g.power == null ? "–" : `${Math.round(g.power)} / ${Math.round(g.powerLimit)} W`);
    meter("power", g.power == null ? 0 : Math.min(g.power / g.powerLimit, 1));
    show("clock-v", g.clock == null ? "–" : `${g.clock.toLocaleString()} MHz`);
    show("memclock-v", g.memClock == null ? "–" : `${g.memClock.toLocaleString()} MHz`);
  } else {
    show("gpu-name", "No NVIDIA GPU found");
  }

  show("net-rx", bits(held.rx(s.net.rx)));
  show("net-tx", bits(held.tx(s.net.tx)));

  show("disk-r", bytes(held.read(s.disk.read)));
  show("disk-w", bytes(held.write(s.disk.write)));
  show("disk-a", `${Math.round(held.active(s.disk.active))}%`);

  renderFans(g);
  renderDrives(s.drives);
  renderT3();
  renderTasks();

  for (const el of all("[data-chart]")) {
    el.draw(CHARTS[el.dataset.chart].keys.map((key) => points.map((p) => p[key])));
  }
  for (const tile of all("section.card")) {
    for (const { alert, marks } of tile.alerts) for (const el of marks) el.classList.toggle("over", alert.on);
    tile.classList.toggle("alert", tile.alerts.some(({ alert }) => alert.on && alert.border !== false));
  }
}

// ---- Alerts -----------------------------------------------------------------
//
// A tile gets an orange border while a value it shows is over its limit: when
// the value's last 3 seconds average above it, as the charts' solid line does,
// so one spike does not flash the border. It stays orange until the average has
// been under the limit for 10 seconds, so a load that moves around the limit
// does not flash it either. `shows` finds the elements that show the value;
// they turn orange too. The network and disk charts keep their colors, because
// their second series is already orange.

const ALERTS = [
  { shows: '[data-bind="cpu-v"], [data-chart="cpu"]', limit: 80, value: (s) => s.cpu.util },
  // Each thread has its own average. The highest thread of each moment would be over
  // the limit much of the time, because short bursts jump from thread to thread.
  // One full thread is common in a build, so it does not turn the border orange.
  { shows: '[data-bind="threads-busiest"]', limit: 90, value: (s) => s.cores, border: false },
  { shows: '[data-bind="mem-v"], [data-chart="mem"]', limit: 90, value: (s) => (s.mem.used / s.mem.total) * 100 },
  { shows: '[data-bind="gpu-v"], [data-chart="gpu"]', limit: 90, value: (s) => s.gpu?.util },
  { shows: '[data-bind="gpu-temp"]', limit: 65, value: (s) => s.gpu?.temp }, // °C
  { shows: '[data-bind="vram-v"], [data-meter="vram"]', limit: 90, value: (s) => s.gpu && (s.gpu.memUsed / s.gpu.memTotal) * 100 },
  { shows: '[data-bind="power-v"], [data-meter="power"], [data-bind="gpu-power"]', limit: 90, value: (s) => (s.gpu?.power == null ? null : (s.gpu.power / s.gpu.powerLimit) * 100) },
  { shows: "[data-fans], [data-spinners]", limit: 90, value: (s) => (s.gpu?.fans?.length ? Math.max(...s.gpu.fans.map((f) => f.percent ?? 0)) : s.gpu?.fan) },
  { shows: '[data-bind="net-rx"]', limit: 100e6, value: (s) => s.net.rx * 8 }, // bits a second
  { shows: '[data-bind="net-tx"]', limit: 100e6, value: (s) => s.net.tx * 8 },
  { shows: '[data-bind="disk-a"]', limit: 90, value: (s) => s.disk.active },
  { shows: "[data-usage], [data-usage-compact]", limit: 90, value: () => (t3?.usage.length ? Math.max(...t3.usage.map((u) => u.percent)) : null) },
];
const ALERT_HOLD = 10000; // ms
for (const a of ALERTS) Object.assign(a, { recent: [], until: 0, on: false });
const cpuAlert = ALERTS[0]; // also opens Top apps, see arrange()

// Once per sample.
function checkAlerts(s) {
  for (const a of ALERTS) {
    const values = [a.value(s) ?? 0].flat();
    a.recent.push(values);
    if (a.recent.length > AVERAGE) a.recent.shift();
    const over = values.some((_, i) => a.recent.reduce((sum, v) => sum + (v[i] ?? 0), 0) / AVERAGE > a.limit);
    if (over) a.until = Date.now() + ALERT_HOLD;
    a.on = Date.now() < a.until;
  }
}

// ---- Layout -----------------------------------------------------------------
//
// The agent keeps the saved layouts ({ active, game, charts, layouts: { name:
// layout } }) and sends them to every open dashboard, so edits on the PC show on
// the tablet live. `game` names the layout to show while a game is open, if any.
// `charts` holds the settings of the charts panel, for every layout.
// In a layout ({ tiles, pins }), `tiles` lists the tiles shown, in order; null
// means the default set. `pins` holds the pinned tiles' spots for each
// orientation: { landscape: { cpu: { row, col, span } } }.

const TEMPLATES = new Map([...$("tiles").content.children].map((t) => [t.dataset.tile, t]));
const DEFAULT_TILES = ["cpu", "gpu", "memory", "fps", "threads", "graphics", "drives", "network", "disk"];
const sections = () => [...main.querySelectorAll("section.card")];
const portrait = matchMedia("(orientation: portrait)");
const orientation = () => (portrait.matches ? "portrait" : "landscape");
let layout = { tiles: null, pins: {} }; // the layout on screen
let saved = { active: "My layout", game: null, charts: { minutes: 15, left: 15, middle: 25 }, layouts: { "My layout": layout } };
let editing = false;
let saving = 0; // saves on their way to the agent

// Tiles that show only at some times. They stay in the layout while hidden,
// and show dimmed while editing, so that they can still be moved or removed.
const NEEDS = {
  t3: { met: () => !!t3, when: "while T3 Code runs" },
  "no-t3": { met: () => !t3, when: "while T3 Code is closed, or below its tall tile while the CPU is busy" },
  game: { met: () => !!latest?.fps, when: "while a game is open" },
};
const dormant = (s) => !!s.dataset.needs && !NEEDS[s.dataset.needs].met();

// A copy of a tile's template, with its charts and the alerts for its values.
function cloneTile(name) {
  const tile = TEMPLATES.get(name).cloneNode(true);
  for (const el of tile.querySelectorAll("[data-chart]")) el.draw = makeChart(el, CHARTS[el.dataset.chart]);
  tile.alerts = ALERTS.map((alert) => ({ alert, marks: [...tile.querySelectorAll(alert.shows)] })).filter((a) => a.marks.length);
  return tile;
}

function makeTile(name) {
  const tile = cloneTile(name);
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.innerHTML = '<button class="btn pin">Pin</button><button class="btn remove">Remove</button>';
  if (tile.dataset.needs) tile.dataset.when = `Shows ${NEEDS[tile.dataset.needs].when}`;
  actions.firstChild.addEventListener("click", () => {
    const pins = (layout.pins[orientation()] ??= {});
    if (tile.classList.contains("pinned")) delete pins[name];
    else pins[name] = tile.spot; // where it is now
    arrange();
    saveLayout();
  });
  actions.lastChild.addEventListener("click", () => {
    tile.remove();
    for (const pins of Object.values(layout.pins)) delete pins[name];
    arrange();
    saveLayout();
  });
  tile.append(actions);
  return tile;
}

// Show the layout's tiles, keeping the ones already on screen.
function applyLayout() {
  const shown = new Map(sections().map((s) => [s.dataset.tile, s]));
  const names = (layout.tiles ?? DEFAULT_TILES).filter((n) => TEMPLATES.has(n));
  main.replaceChildren(...names.map((n) => shown.get(n) ?? makeTile(n)));
  arrange();
  render();
}

// Place the pinned tiles at their spots. Then flow the other tiles, in order,
// into the free runs of columns between them, and widen the tiles in each run
// in proportion so it is full, whatever is added, removed or moved. A tall
// tile takes its columns in the row below too.
function arrange() {
  for (const s of sections()) {
    s.classList.toggle("dormant", dormant(s));
    s.hidden = dormant(s) && !editing;
  }
  const tiles = sections().filter((s) => !s.hidden);
  const total = portrait.matches ? 6 : 12;
  const pins = layout.pins[orientation()] ?? {};
  const rows = []; // { taken: a flag per column, weight }
  const row = (r) => {
    while (rows.length <= r) rows.push({ taken: Array(total).fill(false), weight: 0 });
    return rows[r];
  };
  const width = (s) => Math.min(Number(s.dataset.w), total);
  const height = (s) => Number(s.dataset.rows ?? 1);
  // Whether the columns are free in every row the tile would span.
  const clear = (s, r, col, span) => {
    for (let i = r; i < r + height(s); i++) if (row(i).taken.slice(col, col + span).some(Boolean)) return false;
    return true;
  };
  const place = (s, r, col, span) => {
    for (let i = r; i < r + height(s); i++) {
      row(i).taken.fill(true, col, col + span);
      row(i).weight = Math.max(row(i).weight, Number(s.dataset.h ?? 1));
    }
    s.spot = { row: r, col, span };
  };

  const flowing = [];
  for (const s of tiles) {
    const p = pins[s.dataset.tile];
    // A pin that no longer fits (another pin took its place) is ignored.
    const pinned = !!p && p.col + p.span <= total && clear(s, p.row, p.col, p.span);
    if (pinned) place(s, p.row, p.col, p.span);
    else flowing.push(s);
    s.classList.toggle("pinned", pinned);
    s.querySelector(".pin").textContent = pinned ? "Unpin" : "Pin";
  }

  // The free runs of columns, row by row, without end.
  function* runs() {
    for (let r = 0; ; r++) {
      const taken = row(r).taken;
      for (let c = 0; c < total; c++) {
        if (taken[c]) continue;
        const start = c;
        while (c < total && !taken[c]) c++;
        yield { r, col: start, width: c - start, items: [] };
      }
    }
  }
  // Place a run's tiles before the next run is taken, so that the next row
  // sees the columns its tall tiles take.
  const fill = (run) => {
    const want = run.items.reduce((sum, s) => sum + width(s), 0);
    let col = run.col;
    run.items.forEach((s, i) => {
      const span = i === run.items.length - 1 ? run.col + run.width - col : Math.round((width(s) * run.width) / want);
      place(s, run.r, col, span);
      col += span;
    });
  };
  const free = runs();
  let run = null;
  let used = 0;
  for (const s of flowing) {
    const w = width(s);
    // An empty run narrower than the tile still takes it if it is at least half as wide.
    // A tall tile also needs the run free in the row below.
    while (!run || (used + w > run.width && !(used === 0 && run.width * 2 >= w)) || !clear(s, run.r, run.col, run.width)) {
      if (run) fill(run);
      run = free.next().value;
      used = 0;
    }
    run.items.push(s);
    used += w;
  }
  if (run) fill(run);

  // Rows with no tiles in them take no space.
  let n = 0;
  const gridRow = rows.map((r) => (r.weight ? ++n : 0));
  for (const s of tiles) {
    s.style.gridRow = `${gridRow[s.spot.row]} / span ${height(s)}`;
    s.style.gridColumn = `${s.spot.col + 1} / span ${s.spot.span}`;
  }
  // While the CPU is busy and no game is open, the tall T3 Code tile keeps the
  // upper half of its place and Top apps gets the lower half. No other tile moves.
  const upper = tiles.find((s) => s.dataset.tile === "t3-usage-tall");
  const lower = sections().find((s) => s.querySelector("[data-tasks]"));
  const split = !!upper && !!lower && cpuAlert.on && !latest?.fps && !editing;
  for (const s of [upper, lower]) s?.classList.toggle("short", split);
  if (split) {
    upper.style.gridRow = gridRow[upper.spot.row];
    lower.style.gridRow = gridRow[upper.spot.row + 1];
    lower.style.gridColumn = upper.style.gridColumn;
    lower.hidden = false;
  }
  main.style.gridTemplateColumns = `repeat(${total}, 1fr)`;
  // A row never shrinks below its content; spare height is shared by weight.
  main.style.gridTemplateRows = rows.filter((r) => r.weight).map((r) => `minmax(min-content, ${r.weight}fr)`).join(" ");
}

function saveLayout() {
  layout.tiles = sections().map((s) => s.dataset.tile);
  save();
}

function save() {
  saving++;
  fetch("/layout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(saved),
  }).finally(() => saving--);
}

// The layout to show: the one for games while a game is open, if one is set.
const shownName = () => (latest?.fps && saved.layouts[saved.game] ? saved.game : saved.active);

function showLayout() {
  layout = saved.layouts[shownName()];
  applyLayout();
}

function useLayout(name) {
  saved.active = name;
  showLayout();
}

// The layouts panel: tap a layout to use it, or save a copy of the one in use.
function openLayoutsPanel() {
  const names = Object.keys(saved.layouts);
  const game = saved.layouts[saved.game] ? saved.game : null;
  $("layouts-list").replaceChildren(...names.map((name) => {
    const row = document.createElement("div");
    row.className = "layout-row";
    row.innerHTML = '<button class="btn use"><span></span><small></small></button><button class="btn delete">Delete</button>';
    const [use, del] = row.children;
    use.classList.toggle("active", name === shownName());
    use.firstChild.textContent = name;
    const tiles = (saved.layouts[name].tiles ?? DEFAULT_TILES).filter((n) => TEMPLATES.has(n));
    const role = name === saved.active ? (game && game !== name ? "In use while no game is open · " : "In use · ")
      : name === game ? "In use while a game is open · " : "";
    use.lastChild.textContent = role + tiles.map((n) => TEMPLATES.get(n).dataset.name).join(", ");
    use.addEventListener("click", () => {
      useLayout(name);
      saveLayout();
      openLayoutsPanel();
    });
    del.disabled = names.length === 1;
    del.addEventListener("click", () => {
      delete saved.layouts[name];
      if (name === saved.game) saved.game = null;
      if (name === saved.active) saved.active = Object.keys(saved.layouts)[0];
      showLayout();
      saveLayout();
      openLayoutsPanel();
    });
    return row;
  }));
  const select = $("layouts-game");
  select.replaceChildren(new Option("The layout in use", ""), ...names.map((name) => new Option(name, name)));
  select.value = game ?? "";
  let n = names.length + 1;
  while (saved.layouts[`Layout ${n}`]) n++;
  $("layouts-name").value = `Layout ${n}`;
  $("layouts-panel").hidden = false;
}

$("layouts-new").addEventListener("submit", (e) => {
  e.preventDefault();
  let name = $("layouts-name").value.trim().slice(0, 40) || "Layout";
  for (let i = 2; saved.layouts[name]; i++) name = `${$("layouts-name").value.trim().slice(0, 36)} ${i}`;
  saved.layouts[name] = structuredClone({ tiles: sections().map((s) => s.dataset.tile), pins: layout.pins });
  useLayout(name);
  saveLayout();
  openLayoutsPanel();
});
$("layouts-game").addEventListener("change", (e) => {
  saved.game = e.target.value || null;
  showLayout();
  saveLayout();
  openLayoutsPanel();
});
$("layouts-btn").addEventListener("click", openLayoutsPanel);
$("layouts-close").addEventListener("click", () => ($("layouts-panel").hidden = true));

// The charts panel: how far back the network and disk charts go, and how much
// of their width each zone takes, with a live preview above the two handles.
const MIN_ZONE = 10; // the least width of a compressed zone, in %
const MAX_PAST = 80; // the most the two take together

const duration = (seconds) => (seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${seconds / 60} min` : `${seconds / 3600} hour`);

function renderZones() {
  const { minutes, left, middle } = saved.charts;
  for (const b of $("charts-span").children) b.classList.toggle("active", Number(b.value) === minutes);
  $("zone-left").value = left;
  $("zone-now").value = left + middle;
  const rows = pastZones().map(({ from, to, width, size }) => [width, `${duration(to)} to ${duration(from)} ago`, `1 point = ${duration(size)}`]);
  rows.push([100 - left - middle, `Last ${duration(LIVE)}`, "1 point = 0.1 s"]);
  rows.forEach(([width, span, point], i) => {
    const [b, spanText, pointText] = $("charts-zones").children[i].children;
    writeText(b, `${width}%`);
    writeText(spanText, span);
    writeText(pointText, point);
  });
}

function setCharts(change) {
  saved.charts = { ...saved.charts, ...change };
  renderZones();
}

$("charts-btn").addEventListener("click", () => {
  $("charts-preview").replaceChildren(cloneTile("network"));
  renderZones();
  $("charts-panel").hidden = false;
  render();
});
$("charts-close").addEventListener("click", () => {
  $("charts-panel").hidden = true;
  $("charts-preview").replaceChildren(); // stops render() from drawing it
});
$("charts-span").addEventListener("click", (e) => {
  if (!e.target.value) return;
  setCharts({ minutes: Number(e.target.value) });
  save();
});
$("zone-left").addEventListener("input", (e) => {
  const now = saved.charts.left + saved.charts.middle;
  const left = Math.min(Math.max(Number(e.target.value), MIN_ZONE), now - MIN_ZONE);
  setCharts({ left, middle: now - left });
});
$("zone-now").addEventListener("input", (e) => {
  const { left } = saved.charts;
  setCharts({ middle: Math.min(Math.max(Number(e.target.value), left + MIN_ZONE), MAX_PAST) - left });
});
for (const id of ["zone-left", "zone-now"]) $(id).addEventListener("change", save);

function saveGames() {
  fetch("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(games),
  });
}

// The games panel: the games found, each with a button for an app taken for a
// game by mistake. Folded away below them, the apps that are not games.
function openGamesPanel() {
  const byName = (list) => [...list].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const row = (name, label, from, to) => {
    const el = document.createElement("div");
    el.className = "game-row";
    el.innerHTML = '<span></span><button class="btn"></button>';
    el.firstChild.textContent = name;
    el.lastChild.textContent = label;
    el.lastChild.addEventListener("click", () => {
      games = { ...games, [from]: games[from].filter((n) => n !== name), [to]: [...games[to], name] };
      saveGames();
      openGamesPanel();
    });
    return el;
  };
  $("games-list").replaceChildren(...byName(games.games).map((n) => row(n, "Not a game", "games", "notGames")));
  if (!games.games.length) $("games-list").textContent = "No games yet. Play one for 5 seconds and it shows up here.";
  $("not-games-list").replaceChildren(...byName(games.notGames).map((n) => row(n, "Is a game", "notGames", "games")));
  setText("not-games-count", games.notGames.length);
  $("games-panel").hidden = false;
}

$("games-btn").addEventListener("click", openGamesPanel);
$("games-close").addEventListener("click", () => ($("games-panel").hidden = true));

function setEditing(on) {
  editing = on;
  document.body.classList.toggle("editing", on);
  setText("edit-btn", on ? "Done" : "Edit");
  if (!on) closeAddPanel();
  arrange();
  render();
}

// The add panel lists the tiles that are not on the dashboard, each with a
// live preview: the tile at its size on this screen, scaled down.
function openAddPanel() {
  const shown = new Set(sections().map((s) => s.dataset.tile));
  const free = [...TEMPLATES.values()].filter((t) => !shown.has(t.dataset.tile));
  const total = portrait.matches ? 6 : 12;
  const gap = parseFloat(getComputedStyle(main).columnGap);
  const col = (main.clientWidth - gap * (total - 1)) / total;
  const heights = getComputedStyle(main).gridTemplateRows.split(" ").map(parseFloat).filter((h) => h > 0);
  const row = heights.length ? heights.reduce((a, b) => a + b) / heights.length : main.clientHeight / 3;
  const size = (n, unit) => `${n * unit + (n - 1) * gap}px`;
  $("add-list").replaceChildren(...free.map((t) => {
    const b = document.createElement("button");
    b.className = "btn";
    b.innerHTML = '<div class="preview"></div><span></span><small></small>';
    const tile = cloneTile(t.dataset.tile);
    tile.style.width = size(Math.min(Number(t.dataset.w), total), col);
    tile.style.minHeight = size(Number(t.dataset.rows ?? 1), row); // rows grow to fit, as on the dashboard
    b.children[0].append(tile);
    b.children[1].textContent = t.dataset.name;
    b.children[2].textContent = (t.dataset.rows ? (t.dataset.w === "6" ? "Wide and tall" : "Tall") : t.dataset.w === "6" ? "Wide" : "Small") + (t.dataset.needs ? `, ${NEEDS[t.dataset.needs].when}` : "");
    b.addEventListener("click", () => {
      main.append(makeTile(t.dataset.tile));
      closeAddPanel();
      arrange();
      render();
      saveLayout();
    });
    return b;
  }));
  if (!free.length) $("add-list").textContent = "Every tile is on the dashboard.";
  $("add-panel").hidden = false;
  render();
}

// Emptying the panel stops render() from drawing its previews.
function closeAddPanel() {
  $("add-panel").hidden = true;
  $("add-list").replaceChildren();
}

$("edit-btn").addEventListener("click", () => setEditing(!editing));
$("add-btn").addEventListener("click", openAddPanel);
$("add-close").addEventListener("click", closeAddPanel);
$("reset-btn").addEventListener("click", () => {
  layout.tiles = null;
  layout.pins = {};
  applyLayout();
  saveLayout();
});
portrait.addEventListener("change", arrange);

// Drag to reorder (pointer events, so it works with touch and mouse). The
// dragged section swaps places with whichever section is under the pointer.
// Pinned tiles stay where they are: unpin one to move it.
let dragging = null;
let lastSwap = null;

main.addEventListener("pointerdown", (e) => {
  const s = e.target.closest("section.card");
  if (!editing || !s || s.classList.contains("pinned") || e.target.closest(".actions")) return;
  dragging = s;
  s.classList.add("dragging");
  s.setPointerCapture(e.pointerId);
});

main.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const target = document.elementFromPoint(e.clientX, e.clientY)?.closest("section.card");
  if (!target || target === dragging || target.classList.contains("pinned")) {
    lastSwap = null;
    return;
  }
  if (target === lastSwap) return; // sections of different sizes would swap back and forth
  const list = sections();
  if (list.indexOf(dragging) < list.indexOf(target)) target.after(dragging);
  else target.before(dragging);
  lastSwap = target;
  arrange();
});

const endDrag = () => {
  if (!dragging) return;
  dragging.classList.remove("dragging");
  dragging = null;
  lastSwap = null;
  saveLayout();
};
main.addEventListener("pointerup", endDrag);
main.addEventListener("pointercancel", endDrag);

applyLayout();
if (new URLSearchParams(location.search).has("edit")) setEditing(true);

// ---- Connection -------------------------------------------------------------

function setLive(live) {
  document.body.classList.toggle("offline", !live);
  $("status").classList.toggle("live", live);
  setText("status-text", live ? "Live" : "Reconnecting");
}

function connect() {
  source?.close();
  source = new EventSource("/events");
  source.addEventListener("hello", (e) => {
    // On a reconnect, reload so any change to the dashboard on the PC applies.
    if (connectedBefore) {
      location.reload();
      return;
    }
    connectedBefore = true;
    const info = JSON.parse(e.data);
    saved = info.layouts;
    t3 = info.t3;
    games = info.games;
    tasks = info.tasks;
    showLayout();
    setText("host", info.host);
    setText("cpu-model", info.cpuModel.replace(/\s+\d+-Core Processor$/, ""));
    points = info.history.slice(-N);
    past = info.past;
    lastSampleAt = Date.now();
    setLive(true);
    render();
  });
  source.addEventListener("layout", (e) => {
    // Keep this screen's drag, and skip an echo of an older save of its own.
    if (dragging || saving) return;
    saved = JSON.parse(e.data);
    showLayout();
    renderZones();
    if (!$("layouts-panel").hidden) openLayoutsPanel();
  });
  source.addEventListener("t3", (e) => {
    const wasRunning = !!t3;
    t3 = JSON.parse(e.data);
    if (!!t3 !== wasRunning) arrange();
    render();
  });
  source.addEventListener("past", (e) => {
    past = [...past, JSON.parse(e.data)].slice(-PAST_TICKS);
  });
  source.addEventListener("tasks", (e) => {
    tasks = JSON.parse(e.data);
  });
  source.addEventListener("games", (e) => {
    games = JSON.parse(e.data);
    if (!$("games-panel").hidden) openGamesPanel();
  });
  source.addEventListener("sample", (e) => {
    const hadGame = !!latest?.fps;
    latest = JSON.parse(e.data);
    if (layout !== saved.layouts[shownName()] && !dragging) showLayout(); // a game opened or closed
    else if (!!latest.fps !== hadGame) arrange();
    points.push(latest.point);
    const wasBusy = cpuAlert.on;
    checkAlerts(latest);
    if (cpuAlert.on !== wasBusy) arrange();
    if (points.length > N) points.shift();
    lastSampleAt = Date.now();
    setLive(true);
    render();
  });
}

// EventSource retries on its own, but a USB unplug can leave a dead socket
// open, so also reconnect whenever the samples stop arriving.
function tick() {
  const quiet = Date.now() - lastSampleAt;
  if (quiet > 4000) setLive(false);
  if (quiet > 10000) {
    lastSampleAt = Date.now();
    connect();
  }
  setText("clock", new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
}

connect();
tick();
setInterval(tick, 1000);
