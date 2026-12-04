// v31, part 7: measurements drawn on the trace.
// The width drawn under an element and the bracket under a suppressed stretch are placed from three
// engine functions. These gates hold those functions to what the trace then shows a reader.
import { FS, TRANSIENTS, record, measureTransient, elementStart, suppressedSpans, measuredBSR, transient } from './engine.mjs';

let pass = 0, fail = 0;
const g = (n, c, d) => { c ? (pass++, console.log(`  ok   ${n}  ${d ?? ''}`)) : (fail++, console.log(`  FAIL ${n}  ${d ?? ''}`)); };
const KINDS = Object.keys(TRANSIENTS);
const cfgOf = (k) => ({ state: 'quiet', age: 40, transient: { kind: k, period: 3.0 } });
// a seeded generator, so a failure can be run again
let _s = 20261204; const rnd = () => { _s = (_s * 1664525 + 1013904223) >>> 0; return _s / 4294967296; };
const PAD = 0.15;                                         // the scope measures an element 0.15 s after it ends
// what the scope does when an element becomes whole at time t: its own stretch of the record, measured once
const asScope = (sig, k, t) => {
  const spec = TRANSIENTS[k], s = elementStart(t - PAD, cfgOf(k));
  const i0 = Math.round((s - PAD) * FS), sub = sig.subarray(i0, i0 + Math.round((spec.window + 2 * PAD) * FS) + 1);
  const m = measureTransient(sub, FS, !!spec.measures);
  return { s, i0, m, from: i0 / FS + m.from, to: i0 / FS + m.to };
};

console.log('\n== gate: measuring an element also says where its two ends are ==');
{
  let okSpan = true, okOrder = true, okCross = true, worstShift = 0; const rows = [];
  for (const k of KINDS) {
    const spec = TRANSIENTS[k], lobe = !!spec.measures, sig = record(cfgOf(k), 14, 0);
    const win = sig.subarray(8 * FS, 12 * FS), m = measureTransient(win, FS, lobe);
    if (Math.abs((m.to - m.from) - m.dur) > 1e-12) okSpan = false;
    if (!(m.from < m.peakAt && m.peakAt < m.to)) okOrder = false;
    // the ends lie where the record crosses a fifth of the peak: just inside is above it, just outside is not
    const thr = 0.2 * m.amp, a = Math.ceil(m.from * FS - 1e-9), b = Math.floor(m.to * FS + 1e-9);
    if (!(Math.abs(win[a]) > thr && Math.abs(win[a - 1]) <= thr && Math.abs(win[b]) > thr && Math.abs(win[b + 1]) <= thr)) okCross = false;
    // the same element met 37 samples later in its window gives the same ends, 37 samples earlier
    const m2 = measureTransient(sig.subarray(8 * FS + 37, 12 * FS), FS, lobe);
    worstShift = Math.max(worstShift, Math.abs((m.from - m2.from) - 37 / FS), Math.abs((m.to - m2.to) - 37 / FS));
    rows.push(`${k} ${(m.from * 1000).toFixed(0)}-${(m.to * 1000).toFixed(0)}`);
  }
  g('the two ends are as far apart as the duration read', okSpan, `ms into a 4 s window: ${rows.join(', ')}`);
  g('the peak lies between them', okOrder);
  g('each end is where the record crosses a fifth of its peak', okCross);
  g('and they move with the element, sample for sample', worstShift < 1e-9, `worst slip ${(worstShift * 1000).toExponential(1)} ms`);
  const z = measureTransient(new Float64Array(256), FS, false);
  g('a record with no element gives no ends', z.amp === 0 && z.from === 0 && z.to === 0 && z.dur === 0);
}

console.log('\n== gate: the newest whole element ==');
{
  let okWhole = true, okNewest = true, okThere = true, okQuiet = true, n = 0;
  for (const k of KINDS) {
    const spec = TRANSIENTS[k], cfg = cfgOf(k), sig = record(cfg, 64, 0);
    for (let r = 0; r < 60; r++) {
      const t = 8 + rnd() * 50, s = elementStart(t, cfg); n++;
      if (!(s + spec.window <= t + 1e-9)) okWhole = false;                       // all of it is on the record
      if (!(s + 3.0 + spec.window > t)) okNewest = false;                        // and the next one is not yet whole
      // the element really is there: its peak falls inside its window, and the record just before it is quiet
      let pk = 0, before = 0;
      for (let i = Math.round(s * FS); i <= Math.round((s + spec.window) * FS); i++) pk = Math.max(pk, Math.abs(sig[i]));
      for (let i = Math.round((s - 0.3) * FS); i < Math.floor(s * FS); i++) before = Math.max(before, Math.abs(sig[i]));
      if (!(pk > 0.9 * spec.amp)) okThere = false;
      if (!(before < 8)) okQuiet = false;
    }
  }
  g('it is whole at the time asked', okWhole, `${n} random moments over the five elements`);
  g('and no later element is', okNewest);
  g('the element is drawn where the answer says: its peak is inside that window', okThere);
  g('and the record before the answer is quiet', okQuiet);
  g('with no element running there is no answer', Number.isNaN(elementStart(12, { state: 'propofol' })) && Number.isNaN(elementStart(12, { state: 'quiet', transient: { kind: 'nosuch', period: 3 } })));
  // the answer agrees with the function that draws the element, at a period other than the module's
  const cfg5 = { state: 'quiet', transient: { kind: 'vertex', period: 5.0 } }; let ok5 = true;
  for (let r = 0; r < 40; r++) { const t = 10 + rnd() * 40, s = elementStart(t, cfg5), w = TRANSIENTS.vertex.window;
    let pk = 0; for (let x = 0; x <= w; x += 1 / 1024) pk = Math.max(pk, Math.abs(transient(s + x, cfg5, 0)));
    if (!(pk > 0.9 * TRANSIENTS.vertex.amp && transient(s - 0.05, cfg5, 0) === 0 && s + w <= t && s + 5 + w > t)) ok5 = false; }
  g('and it follows the period set', ok5, 'vertex sharp wave every 5 s');
}

console.log('\n== gate: the width drawn under an element is the width it declares ==');
{
  let worst = 0, okInside = true, okOnce = true; const rows = [];
  for (const k of KINDS) {
    const spec = TRANSIENTS[k], sig = record(cfgOf(k), 64, 0); let lo = 1e9, hi = 0;
    for (let r = 0; r < 40; r++) {
      const t = 8 + rnd() * 50, q = asScope(sig, k, t);
      // a run of waves ends at its last wave to clear a fifth of the peak, so each end may fall half a wave either way
      worst = Math.max(worst, Math.abs(q.m.dur - spec.dur) / (spec.osc ? 1 / spec.osc : Math.max(0.05 * spec.dur, 0.004)));
      lo = Math.min(lo, q.m.dur); hi = Math.max(hi, q.m.dur);
      if (!(q.from >= q.s - 1e-9 && q.to <= q.s + spec.window + 1e-9)) okInside = false;   // the bracket is on the element, not beside it
      // any moment from the one it becomes whole until the next one does gives the same element
      if (asScope(sig, k, q.s + spec.window + PAD + 0.01).s !== q.s) okOnce = false;
    }
    rows.push(`${k} ${(lo * 1000).toFixed(0)}-${(hi * 1000).toFixed(0)}/${(spec.dur * 1000).toFixed(0)}`);
  }
  g('read on its own stretch of the record, every element gives its declared width to within 5% or half a sample (a run of waves: to within one wave)', worst < 1, `read lowest-highest/declared ms: ${rows.join(', ')}`);
  g('both ends of the bracket fall inside the element', okInside);
  g('and an element is the same one from the moment it is whole until the next one is', okOnce);
  const sp = asScope(record(cfgOf('spike'), 30, 0), 'spike', 20).m;
  g('the spike reads under 70 ms, so the figure under it says spike and not sharp wave (ACNS 2021)', sp.dur >= 0.02 && sp.dur < 0.07, `${(sp.dur * 1000).toFixed(0)} ms, ${sp.amp.toFixed(0)} uV`);
}

console.log('\n== gate: the stretches marked as suppressed ==');
{
  const out = new Int32Array(256), W = Math.round(0.5 * FS);
  // by hand: a sample is suppressed when some half second holding it stays within 5 uV
  const brute = (sig) => { const c = new Uint8Array(sig.length);
    for (let a = 0; a + W <= sig.length; a++) { let mx = -1e9, mn = 1e9; for (let j = a; j < a + W; j++) { if (sig[j] > mx) mx = sig[j]; if (sig[j] < mn) mn = sig[j]; }
      if (mx - mn < 5) for (let j = a; j < a + W; j++) c[j] = 1; } return c; };
  const cover = (sig, n) => { const c = new Uint8Array(sig.length); for (let k = 0; k < n; k++) for (let j = out[2 * k]; j <= out[2 * k + 1]; j++) c[j] = 1; return c; };
  let same = true, okLen = true, okOrder = true; const rows = [];
  for (const [name, cfg] of [['propofol 0.5', { state: 'propofol', age: 40, bsr: 0.5 }], ['propofol 0.2', { state: 'propofol', age: 40, bsr: 0.2 }], ['propofol 0.8', { state: 'propofol', age: 40, bsr: 0.8 }], ['sevoflurane child 0.5', { state: 'sevoflurane', age: 5, bsr: 0.5 }]]) {
    const sig = record(cfg, 64, 0), n = suppressedSpans(sig, out), c = cover(sig, n), b = brute(sig);
    let covered = 0; for (let j = 0; j < sig.length; j++) { if (c[j] !== b[j]) same = false; covered += c[j]; }
    for (let k = 0; k < n; k++) { if (out[2 * k + 1] - out[2 * k] + 1 < W) okLen = false; if (k && out[2 * k] <= out[2 * k - 1] + 1) okOrder = false; }
    const frac = covered / sig.length, bsr = measuredBSR(sig);
    rows.push(`${name}: ${n} stretches, ${(frac * 100).toFixed(0)}% of the record against a ratio of ${(bsr * 100).toFixed(0)}%`);
    g(`${name}: the marked share is no less than the ratio read, and within 12 points of it`, frac >= bsr - 1e-9 && frac <= bsr + 0.12, rows[rows.length - 1]);
  }
  g('every sample marked is one a reader would call suppressed, and none is missed (checked by hand on four records)', same);
  g('no stretch is shorter than half a second', okLen);
  g('stretches come in order and do not touch', okOrder);
  let none = 0; for (const st of ['propofol', 'sevoflurane', 'awake', 'nrem2', 'rem', 'ketamine', 'dex']) none += suppressedSpans(record({ state: st, age: 40 }, 30, 0), out);
  g('a record with no suppression has none marked', none === 0, `seven states, ${none} stretches`);
  const flat = record({ state: 'propofol', age: 40, bsr: 1 }, 20, 0), nf = suppressedSpans(flat, out);
  g('a record with no bursts is one stretch from end to end', nf === 1 && out[0] === 0 && out[1] === flat.length - 1);
  // from sample i0 on: the same stretches as that part of the record gives alone
  const sig = record({ state: 'propofol', age: 40, bsr: 0.5 }, 40, 0), o2 = new Int32Array(256);
  const n1 = suppressedSpans(sig, out, 700), n2 = suppressedSpans(sig.subarray(700), o2); let okFrom = n1 === n2 && n1 > 0;
  for (let k = 0; k < 2 * n1; k++) if (out[k] !== o2[k] + 700) okFrom = false;
  g('asked from a later sample on, it gives the stretches of that part of the record', okFrom, `${n1} stretches from sample 700`);
  const small = new Int32Array(4).fill(-7), ns = suppressedSpans(sig, small);
  g('it never writes past the room it is given', ns === 2 && small[0] >= 0 && small[3] > small[2], `${ns} of ${n1 + 0} kept`);
  const dc = new Float64Array(400).fill(40);
  g('the criterion is how far the record moves, wherever it lies: a flat line at 40 uV is one stretch', suppressedSpans(dc, out) === 1 && out[0] === 0 && out[1] === 399);
  const short = new Float64Array(40);
  g('under half a second of record gives none', suppressedSpans(short, out) === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
