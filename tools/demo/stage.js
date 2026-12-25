// Plays the scenes for the README pictures. All the data here is made up.

// ---- A made-up PC -----------------------------------------------------------
const GB = 1024 ** 3, MB = 1024 ** 2, MIN = 60000;
let seed = 7;
// Seeded, so that each run draws the same pictures (mulberry32)
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const noise = (a) => (rnd() + rnd() - 1) * a;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
window.now = new Date(2026, 0, 15, 10, 24, 5).getTime();
const booted = now - (3 * 60 + 12) * MIN;

const MODES = {
  work: { cpu: 7, gpu: 6, temp: 42, power: 41, vram: 2.7, clock: 780, fan: 0, mem: 13.6 },
  build: { cpu: 46, gpu: 8, temp: 43, power: 46, vram: 2.7, clock: 1120, fan: 0, mem: 15.4 },
  agents: { cpu: 19, gpu: 5, temp: 42, power: 40, vram: 2.6, clock: 760, fan: 0, mem: 17.2 },
  full: { cpu: 200, gpu: 5, temp: 43, power: 44, vram: 2.6, clock: 790, fan: 0, mem: 19.1 }, // over 100, so that nearly every thread is full
  video: { cpu: 6, gpu: 22, temp: 45, power: 62, vram: 3.1, clock: 1290, fan: 31, mem: 13.9 },
  game: { cpu: 31, gpu: 83, temp: 61, power: 236, vram: 9.4, clock: 2745, fan: 52, mem: 19.8 },
};
let over = false, overFrom = Infinity; // for the highlights picture
const pc = { mode: "work", fps: null, ...structuredClone(MODES.work), cores: Array(16).fill(5), spike: Array(16).fill(0), rx: 0, tx: 0, read: 0, write: 0, gpuShown: 6, n: 0 };
const WEIGHT = [1.7, .7, 1.5, .8, 1.35, .6, 1.2, .6, 1.3, .5, 1.1, .6, 1.2, .5, .9, .45];

// How busy the disk and the network are: a new level every 20 to 60 seconds.
const levels = {};
const level = (k) => {
  const l = (levels[k] ??= { until: 0 });
  if (now > l.until) Object.assign(l, { v: 0.12 + 0.88 * rnd() ** 1.6, until: now + 20000 + rnd() * 40000 });
  return l.v;
};
let download = false;

function sample() {
  const m = MODES[pc.mode];
  const ease = (k, rate) => (pc[k] += (m[k] - pc[k]) * rate);
  ease("cpu", 0.09); ease("gpu", 0.1); ease("temp", 0.02); ease("power", 0.09); ease("vram", 0.06); ease("clock", 0.15); ease("fan", 0.05); ease("mem", 0.03);
  pc.n++;
  pc.cores = pc.cores.map((v, i) => {
    pc.spike[i] = rnd() < 0.012 ? 25 + rnd() * 45 : pc.spike[i] * 0.72;
    return clamp(v * 0.35 + 0.65 * (pc.cpu * WEIGHT[i] + noise(5 + pc.cpu * 0.45)) + pc.spike[i], 0, 100);
  });
  const util = pc.cores.reduce((a, b) => a + b) / 16;
  if (pc.n % 3 === 0) pc.gpuShown = clamp(pc.gpu + noise(4 + pc.gpu * 0.09), 0, 100);
  const burst = (k, base, odds, size, decay) => (pc[k] = Math.max(base * (0.6 + rnd() * 0.8), rnd() < odds ? size * level(k) * (0.15 + 0.85 * rnd() ** 2) : pc[k] * decay));
  const heavy = pc.mode === "build" ? 4 : pc.mode === "agents" ? 2 : 1;
  burst("rx", download ? 8.6e6 : 22e3, 0.03 * heavy, 2.1e6, 0.6); burst("tx", 7e3, 0.025 * heavy, 0.6e6, 0.5);
  burst("read", 30e3, 0.03 * heavy, 46e6, 0.35); burst("write", 250e3, 0.06 * heavy, 28e6, 0.4);
  const fans = pc.fan < 5 ? 0 : pc.fan;
  const s = {
    t: now, uptime: (now - booted) / 1000,
    cpu: { util, mhz: 4850 + Math.min(pc.cpu, 60) * 5 + noise(130) }, cores: pc.cores,
    mem: { used: (pc.mem + noise(0.04)) * GB, total: 31.1 * GB },
    gpu: { name: "NVIDIA GeForce RTX 5070 Ti", vendor: "ASUS", util: pc.gpuShown, temp: pc.temp, power: pc.power + noise(6), powerLimit: 320, memUsed: pc.vram * GB, memTotal: 15.9 * GB,
      clock: Math.round((pc.clock + noise(24)) / 15) * 15, memClock: 14001,
      fans: [{ percent: Math.round(fans), rpm: Math.round(fans * 19.1 + (fans ? noise(9) : 0)) }, { percent: Math.round(fans), rpm: Math.round(fans * 20.4 + (fans ? noise(9) : 0)) }] },
    fps: pc.fps && { app: pc.fps.app, value: Math.round(pc.fps.rate + noise(pc.fps.wobble)) },
    disk: { read: pc.read, write: pc.write, active: clamp((pc.read + pc.write) / 1.1e6 + rnd() * 3, 0, 80) },
    net: { rx: pc.rx, tx: pc.tx },
    drives: [{ name: "C:", used: 1187 * GB, total: 1862 * GB }, { name: "D:", used: 2410 * GB, total: 3726 * GB }],
  };
  if (over) { s.cores = s.cores.map((v, i) => (i === 4 ? 99 : v)); s.drives[0].used = 1769 * GB; s.gpu.power = Math.min(s.gpu.power, 318); s.net.rx = pc.rx = 22e6 + noise(5e6); }
  s.point = { cpu: util, gpu: pc.gpuShown, mem: (s.mem.used / s.mem.total) * 100, fps: s.fps?.value ?? 0, rx: pc.rx, tx: pc.tx, read: pc.read, write: pc.write };
  return s;
}

// Made-up apps: [name, CPU %, memory in MB]
const APPS = [["chrome", 1.9, 1840], ["Code", 1.4, 1260], ["dwm", 0.9, 210], ["Spotify", 0.7, 340], ["Discord", 0.6, 480], ["explorer", 0.5, 190], ["node", 0.4, 310], ["Slack", 0.4, 520], ["WindowsTerminal", 0.3, 96], ["OneDrive", 0.2, 130], ["SearchHost", 0.15, 175], ["audiodg", 0.12, 28], ["Notepad", 0.05, 42]];
const apps = new Map(APPS.map(([name, cpu, mem]) => [name, { name, cpu, base: cpu, mem: mem * MB }]));
function topApps() {
  for (const a of apps.values()) a.cpu = a.cpu * 0.5 + 0.5 * Math.max(0, a.base * (0.75 + rnd() * 0.5));
  return [...apps.values()].sort((a, b) => b.cpu - a.cpu).slice(0, 12).map(({ name, cpu, mem }) => ({ name, cpu, mem }));
}

// Made-up coding-agent threads and usage limits
const usage = (provider, span, percent, resetsMin) => ({ provider, span, name: `${provider} ${span}`, percent, resetsMin, windowMin: span === "5h" ? 300 : 10080 });
const T3 = {
  waiting: [{ title: "Add dark mode", state: "Question", min: 2 }, { title: "Fix login redirect", state: "Done", min: 6 }],
  working: [{ title: "Write API tests" }, { title: "Speed up image loading" }, { title: "Tidy the checkout form" }],
  usage: [usage("Claude", "5h", 41, 158), usage("Claude", "7d", 47, 4620), usage("Codex", "5h", 68, 96), usage("Codex", "7d", 29, 7330), usage("Gemini", "5h", 12, 231), usage("Gemini", "7d", 8, 8890)],
};

const LAYOUTS = {
  active: "Everyday", game: "Gaming", charts: { minutes: 15, left: 15, middle: 25 },
  layouts: {
    Everyday: { tiles: ["gpu", "memory", "t3-usage-tall", "tasks-tall", "cpu-threads", "disk-drives", "network"], pins: {} },
    Gaming: { tiles: ["gpu-card", "fps", "memory", "cpu-threads", "disk-drives", "t3-usage", "tasks", "network"], pins: { landscape: { "gpu-card": { row: 0, col: 0, span: 6 } } } },
    "Tall tiles": { tiles: ["gpu-tall", "memory", "cpu", "cpu-tall", "disk-drives", "network"], pins: { landscape: { "cpu-tall": { row: 0, col: 9, span: 3 } } } },
    "Big charts": { tiles: ["cpu", "gpu", "network", "disk"], pins: {} },
  },
};
const games = { games: [], notGames: ["chrome", "Discord", "Spotify", "vlc"] };

// ---- The stage --------------------------------------------------------------
const el = (id) => document.getElementById(id);
const page = () => document.querySelector("iframe").contentDocument;
const q = (selector, text) => [...page().querySelectorAll(selector)].find((e) => !text || e.textContent.includes(text));
const caption = (text) => { el("caption").textContent = text; };

window.onPost = (url, body) => {
  if (url === "/games") {
    Object.assign(games, body);
    if (pc.fps && !games.games.includes(pc.fps.app)) pc.fps = null;
    agent.send("games", games);
  }
};

const history = [];
let frame = 0;
function tick() {
  now += 100;
  if (++frame % 10 === 0) agent.send("tasks", topApps());
  const s = sample();
  history.push(s.point); keepPast(history.shift());
  agent.send("sample", s);
}

// Each `yield` is one frame of the GIF: its time in ms, and mouse input to send first in the next one.
function* card(title, text) {
  el("card").style.display = "grid";
  el("card").children[0].textContent = title;
  el("card").children[1].textContent = text;
  yield { ms: 2200 };
  el("card").style.display = "none";
}
function* play(seconds, each) {
  for (let i = 0; i < seconds * 10; i++) { tick(); each?.(i); yield { ms: 100 }; }
}
const center = (target) => { const r = target.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
const dot = (x, y, opacity, scale = 1) => { el("dot").style.cssText = `left:${x}px;top:${y}px;opacity:${opacity};transform:scale(${scale})`; };
function* tap(target) {
  const [x, y] = center(target);
  for (const [o, s] of [[.35, 1.5], [.7, 1.2], [1, 1], [1, .75]]) { tick(); dot(x, y, o, s); yield { ms: 100 }; }
  tick(); dot(x, y, 1, .75);
  yield { ms: 100, mouse: [["mousePressed", x, y], ["mouseReleased", x, y]] };
  tick(); dot(x, y, .5, 1.2); yield { ms: 100 };
  dot(x, y, 0);
}
function* drag(from, to) { yield* dragTo(...center(from), ...center(to)); }
function* dragTo(x1, y1, x2, y2) {
  for (const o of [.4, 1]) { tick(); dot(x1, y1, o, 1.2); yield { ms: 100 }; }
  tick(); dot(x1, y1, 1, .8); yield { ms: 100, mouse: [["mousePressed", x1, y1]] };
  for (let i = 1; i <= 12; i++) {
    const k = i / 12, e = k * k * (3 - 2 * k), x = x1 + (x2 - x1) * e, y = y1 + (y2 - y1) * e;
    tick(); dot(x, y, 1, .8); yield { ms: 100, mouse: [["mouseMoved", x, y]] };
  }
  tick(); yield { ms: 100 }; tick(); yield { ms: 100, mouse: [["mouseReleased", x2, y2]] };
  tick(); dot(x2, y2, 0); yield { ms: 100 };
}

function hello({ t3 = null, layouts = LAYOUTS, samples = 18300 } = {}) {
  for (let i = 0; i < samples; i++) {
    now += 100;
    const left = samples - i;
    download = (left > 2100 && left < 3000) || (left > 20000 && left < 21500);
    over = i > overFrom;
    history.push(sample().point);
    if (history.length > 300) keepPast(history.shift());
  }
  for (let i = 0; i < 6; i++) topApps();
  agent.send("hello", { host: "My-PC", cpuModel: "AMD Ryzen 7 9800X3D 8-Core Processor", history: [...history], past: [...past], layouts: structuredClone(layouts), t3, games: structuredClone(games), tasks: topApps() });
  tick();
}
const setMode = (mode) => { pc.mode = mode; };
const startAs = (mode) => { Object.assign(pc, structuredClone(MODES[mode]), { mode }); };
const load = (name, base, mem) => { const a = apps.get(name) ?? { name, cpu: 0, mem: 0 }; a.base = base; if (mem) a.mem = mem * MB; apps.set(name, a); };

const dragHandle = (from, to) => {
  const r = q(".zone-slider").getBoundingClientRect(), y = r.y + r.height / 2;
  return dragTo(r.x + (r.width * from) / 100, y, r.x + (r.width * to) / 100, y);
};

// Each scene is named after its picture in docs.
const SCENES = {
  *"general-work"() {
    hello();
    yield* card("General work", "Featuring a mini task manager");
    caption("CPU, memory, GPU, disk and network, ten times a second");
    yield* play(2.8);
    caption("A build starts, and node climbs to the top of Top apps");
    setMode("build"); load("node", 38, 1420); load("Code", 3.1);
    yield* play(4.2);
    caption("Disk and Network also keep the last 15 minutes, compressed on the left");
    setMode("work"); load("node", 0.4, 310); load("Code", 1.4);
    yield* play(3.2);
  },
  *"agent-mode"() {
    startAs("agents"); load("node", 9, 1150); load("Code", 4);
    hello();
    yield* card("Agent mode", "Featuring T3 Code threads and AI usage limits");
    caption("T3 Code is closed, so Top apps has the space");
    yield* play(1.6);
    const t3 = structuredClone(T3);
    agent.send("t3", t3);
    caption("T3 Code opens, and its tile takes over");
    yield* play(3);
    t3.waiting.splice(1, 0, { title: t3.working.shift().title, state: "Done", min: 0 });
    t3.usage[0].percent += 2; t3.usage[1].percent += 1;
    agent.send("t3", t3);
    caption("An agent finishes: 3 threads now wait on you");
    yield* play(3);
    caption("White marks show the pace: a bar past its mark will last");
    yield* play(2.6);
    caption("The agents start a big build, and the CPU fills up");
    setMode("full"); load("node", 71, 2900); load("Code", 9);
    yield* play(2.9);
    caption("Over 80%, Top apps opens below T3 Code to show what is busy");
    yield* play(4);
  },
  *gaming() {
    hello();
    yield* card("Gaming", "The layout switches by itself when it detects a high frame rate");
    caption("A game starts");
    setMode("game"); load("MyGame", 24, 5900);
    yield* play(1);
    yield* play(5, (i) => caption(`MyGame draws 118 fps: ${Math.floor(i / 10) + 1} s`));
    pc.fps = { app: "MyGame", rate: 118, wobble: 5 };
    games.games.push("MyGame"); agent.send("games", games);
    caption("After 5 seconds it counts as a game, and the Gaming layout opens");
    yield* play(4.5);
    caption("The game closes, and the everyday layout comes back");
    pc.fps = null; setMode("work"); apps.delete("MyGame");
    yield* play(2.2);
  },
  *"games-list"() {
    games.games.push("MyGame", "VideoPlayer");
    startAs("video"); load("VideoPlayer", 3.4, 420);
    pc.fps = { app: "VideoPlayer", rate: 60, wobble: 1.2 };
    hello();
    yield* card("Games list", "Games are added by themselves, and one tap fixes a wrong guess");
    caption("A video player draws 60 fps, so it was taken for a game");
    yield* play(2.2);
    caption("Tap Games to see every app on the list");
    yield* tap(q("#games-btn"));
    yield* play(1.8);
    caption("Tap Not a game");
    yield* tap(q(".game-row", "VideoPlayer").querySelector("button"));
    setMode("work");
    yield* play(1);
    caption("It moves to Not games, and is never added again");
    yield* tap(q(".not-games summary"));
    yield* play(2.4);
    caption("The everyday layout is back");
    yield* tap(q("#games-close"));
    yield* play(1.6);
  },
  *layouts() {
    hello();
    yield* card("Layouts", "Save as many as you like, and switch with a tap");
    caption("Tap Layouts");
    yield* play(0.6);
    yield* tap(q("#layouts-btn"));
    yield* play(1.2);
    caption("Pick another layout");
    yield* tap(q(".layout-row .use", "Tall tiles"));
    yield* play(0.5);
    yield* tap(q("#layouts-close"));
    caption("Tall tiles");
    yield* play(2.2);
    caption("And another");
    yield* tap(q("#layouts-btn"));
    yield* play(0.4);
    yield* tap(q(".layout-row .use", "Big charts"));
    yield* play(0.4);
    yield* tap(q("#layouts-close"));
    caption("Big charts");
    yield* play(2.2);
  },
  *"chart-settings"() {
    hello({ samples: 41000 });
    yield* card("Chart settings", "Choose how far back Network and Disk go");
    caption("Network and Disk show the last 30 seconds, and 15 minutes compressed on the left");
    yield* play(1.6);
    yield* tap(q("#charts-btn"));
    yield* play(1);
    caption("Go back 30 minutes, or a whole hour");
    yield* tap(q("#charts-span button", "30 min"));
    yield* play(1);
    yield* tap(q("#charts-span button", "1 hour"));
    yield* play(1.2);
    caption("Drag the handles to size the zones: a wider zone shows more detail");
    yield* dragHandle(40, 65);
    yield* play(0.7);
    yield* dragHandle(15, 40);
    yield* play(1.3);
    yield* tap(q("#charts-close"));
    caption("Both charts change with it, on every open dashboard");
    yield* play(2.2);
  },
  *"layout-editor"() {
    const layouts = structuredClone(LAYOUTS);
    layouts.layouts.Everyday.tiles = ["cpu", "gpu", "memory", "threads", "network", "disk"];
    hello({ layouts });
    yield* card("Layout editor", "Drag, remove and add tiles");
    caption("Tap Edit");
    yield* play(0.6);
    yield* tap(q("#edit-btn"));
    caption("Drag a tile to move it");
    yield* play(0.4);
    yield* drag(q('[data-tile="memory"]'), q('[data-tile="cpu"]'));
    yield* play(0.5);
    caption("Remove one");
    yield* tap(q('[data-tile="disk"] .remove'));
    yield* play(0.6);
    caption("Add a tile, from live previews");
    yield* tap(q("#add-btn"));
    yield* play(2);
    yield* tap(q("#add-list .btn", "GPU with graphics card"));
    yield* play(0.6);
    caption("Done. Every open dashboard changes with it");
    yield* tap(q("#edit-btn"));
    yield* play(1.8);
  },
};
// Still pictures: the last frame is the picture.
SCENES.portrait = function* () {
  startAs("agents"); hello({ t3: structuredClone(T3) });
  for (let i = 0; i < 40; i++) tick();
  yield { ms: 100 };
};
SCENES.highlights = function* () {
  startAs("game"); load("MyGame", 24, 5900); games.games.push("MyGame");
  pc.fps = { app: "MyGame", rate: 138, wobble: 6 }; overFrom = 17700;
  hello();
  const hot = { gpu: 97, temp: 72, power: 312, vram: 14.8, fan: 68 };
  Object.assign(MODES.game, hot); Object.assign(pc, hot);
  for (let i = 0; i < 150; i++) tick();
  yield { ms: 100 };
};

let scene;
window.begin = (name) => { scene = SCENES[name](); };
window.step = () => { const { value, done } = scene.next(); return done ? null : value; };
