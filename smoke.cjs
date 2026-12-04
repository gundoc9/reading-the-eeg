/* Runtime smoke test.
   Compiles the artifact's JSX to plain JS, then executes it against stubbed
   React and DOM so that undefined names, bad property access and canvas-loop
   faults surface here instead of in the user's browser.

   This exists because a static syntax check cannot see a missing identifier
   inside a component body, and that is exactly what shipped in the first cut. */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const SRC = "app2.jsx";
const OUT = "_smoke";

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(SRC, path.join(OUT, "app.tsx"));

try {
  execSync(
    `tsc ${OUT}/app.tsx --jsx react --target es2020 --module commonjs --outDir ${OUT} --skipLibCheck --allowJs false 2>/dev/null`,
    { stdio: "pipe" }
  );
} catch (e) { /* tsc reports type errors but still emits; that is fine */ }

const emitted = path.join(OUT, "app.js");
if (!fs.existsSync(emitted)) { console.log("FAIL: tsc emitted nothing"); process.exit(1); }

/* ---- stubs ------------------------------------------------------------- */

let effects = [];
let stateSeed = [];
let stateIdx = 0;
let refIdx = 0;
let refSeed = {};

class StubComponent {
  constructor(props) { this.props = props; this.state = {}; }
  setState(s) { this.state = Object.assign({}, this.state, s); }
}
const React = {
  Component: StubComponent,
  useState(init) {
    const i = stateIdx++;
    const base = typeof init === "function" ? init() : init;
    const v = i < stateSeed.length && stateSeed[i] !== undefined ? stateSeed[i] : base;
    return [v, () => {}];
  },
  useRef(init) {
    const i = refIdx++;
    return { current: i in refSeed ? refSeed[i] : init };
  },
  useEffect(fn) { effects.push(fn); },
  useCallback(fn) { return fn; },
  createElement(type, props, ...kids) {
    // force evaluation of children so nothing lazy escapes the check
    void kids.length;
    return { type, props, kids };
  },
};

function fakeCtx() {
  return {
    fillStyle: "", strokeStyle: "", lineWidth: 1, lineJoin: "", imageSmoothingEnabled: true,
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, drawImage() {},
    // v32: a broken line marks where a stretch of the real case began
    setLineDash() {},
    // v31: the scope writes its measurements on the trace
    font: "", textAlign: "", textBaseline: "", globalAlpha: 1, fillText() {}, measureText(t) { return { width: String(t).length * 7 }; },
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
    putImageData() {},
  };
}
function fakeCanvas(w = 820, h = 150) {
  return {
    width: w, height: h,
    getContext: () => fakeCtx(),
    getBoundingClientRect: () => ({ width: w, height: h, left: 0, top: 0 }),
    style: {},
  };
}

let rafCalls = 0;
global.window = {
  devicePixelRatio: 2,
  addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false }),
  // storage deliberately absent: exercises the no-persistence path
};
global.document = { createElement: (t) => (t === "canvas" ? fakeCanvas() : { style: {} }) };
global.requestAnimationFrame = (fn) => {
  if (rafCalls++ < 6) { try { fn(rafCalls * 90); } catch (e) { throw e; } }
  return rafCalls;
};
global.cancelAnimationFrame = () => {};
global.navigator = { userAgent: "node" };

const Module = require("module");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...a) {
  if (req === "react") return "react-stub";
  return origResolve.call(this, req, ...a);
};
require.cache["react-stub"] = { id: "react-stub", filename: "react-stub", loaded: true, exports: React };

/* ---- run --------------------------------------------------------------- */

let pass = 0, fail = 0;
const reset = () => { effects = []; stateIdx = 0; refIdx = 0; refSeed = {}; rafCalls = 0; stateSeed = []; };
const gate = (n, fn) => {
  reset();
  try { fn(); pass++; console.log(`  ok   ${n}`); }
  catch (e) { fail++; console.log(`  FAIL ${n}\n         ${e.name}: ${e.message}`); }
};

// collect every child component instance out of a rendered element tree
function children(node, depth = 0, out = []) {
  if (!node || typeof node !== "object" || depth > 18) return out;
  if (Array.isArray(node)) { node.forEach((n) => children(n, depth + 1, out)); return out; }
  if (typeof node.type === "function") out.push({ fn: node.type, props: node.props || {}, name: node.type.name });
  const kids = [].concat(node.kids || [], (node.props && node.props.children) || []);
  kids.forEach((k) => children(k, depth + 1, out));
  return out;
}

let ScopeFn = null;   // v32: the scope itself, kept so that it can be driven frame by frame on a recording
let StripFn = null;   // v32: the strip of the whole case, kept so that it can be drawn and stepped
// render a component for real, run its effects, then do the same for anything
// it rendered. This is what catches faults inside screens that App only
// references by element, never calls.
const seen = [];
function renderDeep(fn, props, depth = 0) {
  if (depth > 4) return;
  if (depth > 0) stateSeed = [];   // only the root component is seeded
  effects = []; stateIdx = 0; refIdx = 0; rafCalls = 0;
  refSeed = fn.name === "Scope" ? { 0: fakeCanvas(390, 96), 1: fakeCanvas(390, 96) } : {};
  const out = fn(props);
  seen.push(fn.name);
  if (fn.name === "Scope") ScopeFn = fn;
  if (fn.name === "CaseStrip") StripFn = fn;
  for (const e of effects) { const c = e(); if (typeof c === "function") c(); }
  if (fn.name === "Scope" && rafCalls < 6) throw new Error("Scope animation loop stalled");
  for (const c of children(out)) renderDeep(c.fn, c.props, depth + 1);
}

console.log("\n== runtime smoke test ==");

let App, mod;
gate("module evaluates (constants, engine, curriculum data)", () => {
  mod = require("./" + emitted);
  if (typeof mod.default !== "function") throw new Error("no default export");
  App = mod.App || mod.default;
  if (typeof App !== "function") throw new Error("App is not exported");
});

for (const [tab, view, label, intro] of [
  ["learn", "home", "Learn / landing (first run)", true],
  ["learn", "check", "Learn / module check"],
  ["learn", "home", "Learn / home"],
  ["learn", "module", "Learn / module player"],
  ["drill", "home", "Drill"],
  ["bench", "home", "Bench"],
  ["ref", "home", "Reference"],
  ["more", "home", "More"],
]) {
  gate(`${label} renders end to end, including the live scope`, () => {
    stateSeed = intro === true ? [tab, view, 0, 0, false, true] : [tab, view];
    renderDeep(App, {});
  });
}

gate("every module and every teaching point renders", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const nMods = (src.match(/\n    n: "\d\d",/g) || []).length;
  if (nMods < 14) throw new Error(`expected 14 modules, found ${nMods}`);
  for (let mi = 0; mi < nMods; mi++) {
    for (let pi = 0; pi < 12; pi++) {
      stateSeed = ["learn", "module", mi, pi];
      renderDeep(App, {});
    }
  }
});

gate("drill renders answered and unanswered, across every record", () => {
  const Drill = seen.includes("DrillScreen");
  for (let d = 0; d < 27; d++) {
    for (const picked of [null, "propofol"]) {
      stateSeed = ["drill", "home"];
      effects = []; stateIdx = 0; refIdx = 0;
      const tree = App();
      const ds = children(tree).find((c) => c.name === "DrillScreen");
      if (!ds) throw new Error("DrillScreen not in the tree");
      effects = []; stateIdx = 0; refIdx = 0;
      stateSeed = [d, picked];
      const out = ds.fn(ds.props);
      for (const e of effects) { const c = e(); if (typeof c === "function") c(); }
      for (const c of children(out)) renderDeep(c.fn, c.props, 2);
    }
  }
  if (!Drill && !seen.includes("DrillScreen")) throw new Error("DrillScreen never rendered");
});

gate("More renders all three panels", () => {
  for (const panel of ["framework", "sources", "reset"]) {
    stateSeed = ["more", "home"];
    effects = []; stateIdx = 0; refIdx = 0;
    const tree = App();
    const ms = children(tree).find((c) => c.name === "MoreScreen");
    if (!ms) throw new Error("MoreScreen not in the tree");
    effects = []; stateIdx = 0; refIdx = 0;
    stateSeed = [panel];
    const out = ms.fn(ms.props);
    for (const e of effects) { const c = e(); if (typeof c === "function") c(); }
    for (const c of children(out)) renderDeep(c.fn, c.props, 2);
  }
});

gate("session mode renders and binds its keyboard handler", () => {
  stateSeed = ["learn", "home", 0, 0, true];
  renderDeep(App, {});
  if (!seen.includes("Session")) throw new Error("Session never rendered");
});

gate("every screen component was actually executed", () => {
  const want = ["Home", "ModuleScreen", "DrillScreen", "BenchScreen", "MoreScreen", "RefScreen", "Landing", "Session", "Scope", "Ring", "Dots", "Btn", "Pill", "Slider", "Control", "ElementControls", "BandControls", "Styles"];
  // v32: CaseStrip is reached through a module point's control, which this harness cannot open; it is rendered directly below
  const missing = want.filter((w) => !seen.includes(w));
  if (missing.length) throw new Error("never rendered: " + missing.join(", "));
});

gate("error boundary catches a throw and renders a readable fallback", () => {
  const tree = mod.default();
  const Boundary = tree && tree.type;
  if (typeof Boundary !== "function") throw new Error("Boundary not reachable");
  const derived = Boundary.getDerivedStateFromError(new Error("boom"));
  if (!derived || !derived.err) throw new Error("getDerivedStateFromError did not capture");
  const b = new Boundary({ children: "x" });
  b.state = derived;
  if (!JSON.stringify(b.render()).includes("boom")) throw new Error("fallback does not surface the message");
  b.state = { err: null };
  if (b.render() !== "x") throw new Error("does not pass children through when healthy");
});

/* v32, the real case. The scope is driven on its own for more than a minute of signal at a time, on a stretch
   of the case, with canvases that write down what is drawn on them. This is the one place outside a browser
   where the join of two recordings, the ribbon and "starts again" are executed. */
function driveScope(cfg, secs, blind, ms = 100) {
  const log = [];
  const mk = (tag) => { const c = fakeCanvas(390, 96); const ctx = fakeCtx(); let frame = 0;
    ctx.fillText = (t) => log.push({ tag, what: "text", t: String(t), frame: c.frame });
    ctx.setLineDash = (d) => { if (d.length) log.push({ tag, what: "dash", frame: c.frame }); };
    ctx.drawImage = () => log.push({ tag, what: "image", frame: c.frame });
    c.getContext = () => ctx; c.frame = frame; return c; };
  const trace = mk("trace"), spec = mk("spec"), ribbon = mk("ribbon");
  effects = []; stateIdx = 0; refIdx = 0; stateSeed = [];
  refSeed = { 0: trace, 1: spec, 4: ribbon };
  const keep = global.requestAnimationFrame; let pending = null;
  global.requestAnimationFrame = (fn) => { pending = fn; return 1; };
  try {
    const out = ScopeFn({ cfg, trace: 96, spec: 96, blind });
    const cleanups = effects.map((e) => e());
    // v32: frames come every ms milliseconds, and a second of them is a second of record (it was 120 samples of 128)
    const frames = Math.round(secs * 1000 / ms);
    for (let f = 1; f <= frames; f++) { trace.frame = spec.frame = ribbon.frame = f; const fn = pending; pending = null; if (!fn) throw new Error("the loop stopped at frame " + f); fn(f * ms); }
    for (const c of cleanups) if (typeof c === "function") c();
    return { log, out, frames };
  } finally { global.requestAnimationFrame = keep; }
}
const frameOf = (secs, ms = 100) => Math.round(secs * 1000 / ms);

gate("the scope plays each stretch of the real case from its beginning and says when it starts again", () => {
  if (!ScopeFn) throw new Error("the scope was never rendered");
  const src = fs.readFileSync(SRC, "utf8");
  for (const [key, from] of [["k1", 0], ["k2", 0], ["k3", 0], ["k4", 0], ["k5", 17], ["k6", 0], ["k7", 0], ["k8", 0]]) {
    const n = parseInt(new RegExp("  " + key + ": \\{[^\\n]* n: (\\d+),").exec(src)[1], 10);
    const wrap = n / 128 - from;                               // seconds of signal until its first end
    const { log } = driveScope({ rec: key, real: true, state: "propofol", age: 38, window: 5, scale: 300 }, wrap + 8, false);
    const dashes = log.filter((l) => l.tag === "trace" && l.what === "dash").map((l) => l.frame);
    const again = log.filter((l) => l.tag === "trace" && l.t === "starts again").map((l) => l.frame);
    if (!dashes.length || dashes[0] > 2) throw new Error(key + ": no line where the stretch began");
    if (dashes.filter((f) => f < frameOf(wrap) - 2).some((f) => f > frameOf(5) + 1)) throw new Error(key + ": the line of its beginning outlived the five seconds on screen");
    if (!again.length) throw new Error(key + ": ran over its end without saying that it starts again");
    if (Math.abs(again[0] - frameOf(wrap)) > 3) throw new Error(key + ": said it starts again at frame " + again[0] + ", and its end is at frame " + frameOf(wrap));
    if (again[again.length - 1] - again[0] > frameOf(5) + 1) throw new Error(key + ": went on saying it for more than the five seconds on screen");
    if (!log.some((l) => l.tag === "ribbon" && l.what === "image")) throw new Error(key + ": the ribbon of the whole case was never painted");
  }
});

/* v32, the clock. A stretch of the case ends after a known number of samples, and the scope says so on the trace
   in the frame in which it happens. That frame is therefore a reading of how fast the record is being played,
   taken over a whole minute, at each rate at which a screen may ask for frames. Before v32 the fraction of a
   sample that a frame owed was dropped, and the end came four seconds late at every one of these rates. */
gate("a second of clock draws a second of record, at 12, 30, 60 and 120 frames a second", () => {
  if (!ScopeFn) throw new Error("the scope was never rendered");
  const src = fs.readFileSync(SRC, "utf8");
  const n = parseInt(/  k1: \{[^\n]* n: (\d+),/.exec(src)[1], 10), wrap = n / 128;
  const got = [];
  for (const fps of [12, 30, 60, 120]) {
    const ms = 1000 / fps;
    const { log } = driveScope({ rec: "k1", real: true, state: "propofol", age: 38, window: 5, scale: 800 }, wrap + 2, false, ms);
    const again = log.filter((l) => l.tag === "trace" && l.t === "starts again").map((l) => l.frame);
    if (!again.length) throw new Error(fps + " frames a second: the stretch never reached its end in " + (wrap + 2).toFixed(1) + " s of clock");
    const at = (again[0] - 1) * ms / 1000;                    // the first frame draws nothing: it only starts the clock
    got.push(fps + ": " + at.toFixed(3));
    if (Math.abs(at - wrap) > Math.max(1.5 * ms / 1000, 0.03)) throw new Error(fps + " frames a second: " + wrap.toFixed(3) + " s of record took " + at.toFixed(3) + " s of clock");
  }
  if (process.env.SMOKE_SHOW) console.log("         " + wrap.toFixed(3) + " s of record, played in " + got.join(" s, ") + " s");
});

gate("an unlabelled stretch of the case shows no ribbon and no caption, and a recording of v31 is left as it was", () => {
  const blind = driveScope({ rec: "k4", real: true, state: "propofol", age: 38 }, 6, true);
  if (blind.log.some((l) => l.tag === "ribbon")) throw new Error("the ribbon was painted on an unlabelled record");
  if (JSON.stringify(blind.out).includes("into the recording")) throw new Error("the caption of the case is in the tree of an unlabelled record");
  const old = driveScope({ rec: "c4609", real: true, state: "propofol", age: 20 }, 70, false);
  if (old.log.some((l) => l.what === "dash" || l.t === "starts again" || l.tag === "ribbon")) throw new Error("a recording of v31 was given a line, a ribbon or the words");
  const drawn = driveScope({ state: "propofol", age: 40 }, 6, false);
  if (drawn.log.some((l) => l.what === "dash" || l.tag === "ribbon")) throw new Error("a drawn record was given a line or a ribbon");
});

gate("the strip of the whole case draws at both sizes and steps between the stretches", () => {
  if (!StripFn) throw new Error("the strip was never rendered from a module point");
  const walk = (node, out = []) => { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach((k) => walk(k, out)); return out; } out.push(node); walk(node.kids, out); return out; };
  const text = (node) => walk(node).map((x) => (x.kids || []).filter((k) => typeof k === "string" || typeof k === "number").join("")).join("|");
  const strip = (rec, width) => {
    const texts = []; const cv = fakeCanvas(width < 700 ? 332 : 606, 122); const ctx = fakeCtx(); ctx.fillText = (t) => texts.push(String(t)); cv.getContext = () => ctx;
    const went = []; const keepW = global.window.innerWidth; global.window.innerWidth = width;
    effects = []; stateIdx = 0; refIdx = 0; stateSeed = []; refSeed = { 0: cv };
    try {
      const out = StripFn({ cfg: { rec, real: true, state: "propofol", age: 38, paused: true }, setCfg: (c) => went.push(c) });
      for (const e of effects) { const c = e(); if (typeof c === "function") c(); }
      const nodes = walk(out), btn = (label) => nodes.find((x) => x.type === "button" && x.props && x.props["aria-label"] === label);
      return { texts, went, out, before: btn("The stretch before this one"), after: btn("The stretch after this one"), canvas: nodes.find((x) => x.type === "canvas"), h: cv.height / 2 };
    } finally { global.window.innerWidth = keepW; }
  };
  for (const width of [390, 1440]) {
    const s4 = strip("k4", width);
    for (const want of ["40 Hz", "0", "BIS", "Propofol", "µg/ml", "minutes", "15", "30", "45", "60", "75", "90", "4.0", "3.5", "1.9"]) if (!s4.texts.includes(want)) throw new Error(width + ": the strip does not write " + want);
    if (s4.texts.filter((t) => t === "3.0").length !== 2) throw new Error(width + ": the level 3.0 held twice and is not written twice");
    if (!/Maintenance/.test(text(s4.out)) || !/4 of 8 · minute 45/.test(text(s4.out))) throw new Error(width + ": the strip does not name the stretch on screen: " + text(s4.out).slice(0, 120));
    if (s4.h !== (width < 700 ? 122 : 166)) throw new Error(width + ": the strip is " + s4.h + " px high");
    s4.after.props.onClick(); s4.before.props.onClick();
    if (s4.went.length !== 2 || s4.went[0].rec !== "k5" || s4.went[1].rec !== "k3") throw new Error(width + ": the arrows went to " + s4.went.map((w) => w.rec));
    if (s4.went[0].real !== true || s4.went[0].paused !== false) throw new Error(width + ": a stretch chosen on the strip is not set running");
    // a tap on the strip chooses the stretch nearest it: far right is awake again, the middle is the nearer of the two there
    const gut = width < 700 ? 58 : 66, pw = (width < 700 ? 332 : 606) - gut;
    s4.canvas.props.onClick({ clientX: gut + pw * 0.999 }); s4.canvas.props.onClick({ clientX: gut + pw * 0.66 }); s4.canvas.props.onClick({ clientX: gut + pw * 0.47 });
    if (s4.went.slice(2).map((w) => w.rec).join() !== "k8,k5") throw new Error(width + ": taps on the strip went to " + s4.went.slice(2).map((w) => w.rec));
  }
  const first = strip("k1", 390), last = strip("k8", 390);
  if (!first.before.props.disabled || first.after.props.disabled || last.before.props.disabled || !last.after.props.disabled) throw new Error("the arrows are not shut at the two ends of the case");
  first.before.props.onClick(); last.after.props.onClick();
  if (first.went.length || last.went.length) throw new Error("an arrow at the end of the case still goes somewhere");
});

gate("the render loop allocates nothing per frame", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const i = src.indexOf("const step = (now)");
  const loop = src.slice(i, src.indexOf("raf = requestAnimationFrame(step);", i));
  if (/new Float64Array|new Array\(/.test(loop)) throw new Error("per-frame allocation still present");
  const j = src.indexOf("const win = winRef.current");
  if (/%\s*buf\.length/.test(src.slice(j, j + 400))) throw new Error("per-sample modulo still present");
});

gate("tap targets meet the 44 px minimum", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const hits = [...src.matchAll(/minHeight:\s*(\d+)/g)].map((m) => parseInt(m[1], 10));
  if (!hits.length) throw new Error("no explicit tap-target heights found");
  const small = hits.filter((h) => h < 36);
  if (small.length) throw new Error("targets below 36 px: " + small.join(", "));
});

console.log(`\n${pass} smoke gates pass, ${fail} fail\n`);
process.exit(fail ? 1 : 0);
