// Records the pictures in docs again, from the real dashboard with made-up data.
// Usage: node tools/demo/record.js [picture]...
// It needs Microsoft Edge, and Python with Pillow for the GIFs.

const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const DOCS = path.join(__dirname, "../../docs");
const AGENT = path.join(__dirname, "../../agent");
const OUT = path.join(__dirname, "out"); // the frames, and a contact sheet for each GIF
const GIFS = ["general-work", "agent-mode", "gaming", "games-list", "layouts", "chart-settings", "layout-editor"];
const STILLS = { portrait: [600, 960], highlights: [960, 600] };
const AT_ONCE = 6;

const names = process.argv.length > 2 ? process.argv.slice(2) : [...GIFS, ...Object.keys(STILLS)];
const unknown = names.filter((name) => !GIFS.includes(name) && !STILLS[name]);
if (unknown.length) {
  console.log(`Unknown picture: ${unknown.join(", ")}. Choose from: ${[...GIFS, ...Object.keys(STILLS)].join(", ")}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The stage and its scripts come from this folder, and the dashboard from agent/public.
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const server = http.createServer((req, res) => {
  const name = req.url.split("?")[0];
  if (name === "/stage-past.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(pastCode());
  const file = name.startsWith("/stage") ? path.join(__dirname, name) : path.join(AGENT, "public", name === "/" ? "index.html" : name);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": `${TYPES[path.extname(file)]}; charset=utf-8` }).end(fs.readFileSync(file));
});

// The agent's own code for the compressed zones, so that the pictures match the real thing.
function pastCode() {
  const source = fs.readFileSync(path.join(AGENT, "server.js"), "utf8");
  const from = source.indexOf("const TICK_SAMPLES"), to = source.indexOf("// One decimal is plenty");
  if (from < 0 || to < from) throw new Error("agent/server.js has changed: update pastCode() in tools/demo/record.js");
  return `const clients = [{ write: (m) => window.agent?.send("past", JSON.parse(m.split("data: ")[1])) }];\n${source.slice(from, to)}`;
}

// Starts a separate headless Edge and connects to its page.
async function openEdge(profile) {
  const edge = spawn(EDGE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--hide-scrollbars", "--disable-lcd-text", "about:blank"]);
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(250);
    try {
      const port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
      page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((target) => target.type === "page");
    } catch {} // not ready yet
  }
  if (!page) throw new Error("Edge did not start");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  const pending = new Map(), errors = [];
  let id = 0;
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description);
    pending.get(message.id)?.(message.result);
    pending.delete(message.id);
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
    return result.value;
  };
  return { edge, socket, send, run, errors };
}

async function record(name) {
  const still = STILLS[name];
  const folder = path.join(OUT, name);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pc-monitor-demo-"));
  const { edge, socket, send, run, errors } = await openEdge(profile);
  const delays = [];
  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setLocaleOverride", { locale: "en-US" });
    const [width, height] = still ?? [960, 644];
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: still ? 4 / 3 : 1, mobile: false });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: fs.readFileSync(path.join(__dirname, "inject.js"), "utf8") });
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/stage.html${still ? "?still" : ""}` });
    for (let i = 0; !(await run("!!(window.agent && window.begin)").catch(() => false)); i++) {
      if (i === 200) throw new Error("the dashboard did not load");
      await sleep(100);
    }
    await sleep(500); // for the fonts and the first layout
    await run(`begin(${JSON.stringify(name)})`);
    for (;;) {
      const frame = await run("(async () => { const f = step(); if (f) await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return f; })()");
      if (!frame) break;
      if (!delays.length) await sleep(600); // the dashboard fades in when it connects
      for (const [type, x, y] of frame.mouse ?? []) {
        await send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
      }
      const shot = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(folder, `${String(delays.length).padStart(4, "0")}.png`), Buffer.from(shot.data, "base64"));
      delays.push(frame.ms);
    }
  } finally {
    socket.close();
    edge.kill();
    await sleep(800);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} // Edge can hold a file a little longer
  }
  if (errors.length) throw new Error(errors.join("; "));

  const target = path.join(DOCS, `${name}.${still ? "png" : "gif"}`);
  if (still) {
    fs.copyFileSync(path.join(folder, "0000.png"), target);
  } else {
    fs.writeFileSync(path.join(folder, "delays.json"), JSON.stringify(delays));
    await new Promise((resolve, reject) => execFile("python", [path.join(__dirname, "gif.py"), folder, target], (error) => (error ? reject(error) : resolve())));
  }
  const seconds = delays.reduce((a, b) => a + b) / 1000;
  console.log(`docs/${path.basename(target)}: ${still ? "" : `${seconds} s, `}${(fs.statSync(target).size / 1e6).toFixed(1)} MB`);
}

server.listen(0, "127.0.0.1", async () => {
  const queue = [...names];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let name; (name = queue.shift()); ) {
      try {
        await record(name);
      } catch (error) {
        console.log(`${name} FAILED: ${error.message}`);
        process.exitCode = 1;
      }
    }
  }));
  server.close();
});
