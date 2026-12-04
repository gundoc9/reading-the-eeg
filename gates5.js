// v31: the drawn waves are meant to look recorded. These gates hold that, and hold the
// figures the app's text quotes from its own drawings, so neither can drift unnoticed.
// The recorded ranges cited are measured on twelve VitalDB maintenance recordings
// (Lee et al., Sci Data 2022;9:279), six propofol and six sevoflurane, with these same functions.
import { FS, BAND_DEMO, COMBOS, record, makeEngine, spectrum, bandPower, sef, measuredBSR, bsGate, fft, artefact, caseState } from './engine.mjs';

let pass = 0, fail = 0;
const g = (n, c, d) => { c ? (pass++, console.log(`  ok   ${n}  ${d ?? ''}`)) : (fail++, console.log(`  FAIL ${n}  ${d ?? ''}`)); };
const pct = (a, f) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(b.length * f))]; };
const pp = (s, a = 0, b = s.length) => { let mx = -1e9, mn = 1e9; for (let i = a; i < b; i++) { if (s[i] > mx) mx = s[i]; if (s[i] < mn) mn = s[i]; } return mx - mn; };
const run = (cfg, secs, ch = 0) => { const e = makeEngine(3), n = Math.round(secs * FS), o = new Float64Array(n); for (let i = 0; i < n; i++) o[i] = e.sample(i / FS, cfg, ch); return o; };
// mean of the display's own columns: a 3 s window every 0.25 s, 3 sine tapers
const meanSpec = (s) => { const acc = new Float64Array(256); let k = 0; for (let i = 0; i + 384 <= s.length; i += 32) { const p = spectrum(Array.from(s.subarray(i, i + 384)), 512, 3); for (let j = 0; j < 256; j++) acc[j] += p[j]; k++; } return acc.map((v) => v / k); };
const dB = (p, f) => 10 * Math.log10(p[Math.round(f * 4)]);
// the envelope of one band over 64 s, by the analytic signal
const envelope = (sig, lo, hi) => {
  const n = 8192, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = sig[i];
  fft(re, im);
  const df = FS / n;
  for (let i = 0; i < n; i++) { const f = i <= n / 2 ? i * df : (i - n) * df; if (f >= lo && f <= hi) { re[i] *= 2; im[i] *= 2; } else { re[i] = 0; im[i] = 0; } }
  for (let i = 0; i < n; i++) im[i] = -im[i];
  fft(re, im);
  const e = new Float64Array(n - 1024);
  for (let i = 0; i < e.length; i++) e[i] = Math.hypot(re[i + 512], im[i + 512]) / n;
  return e;
};
const cv = (e) => { let m = 0; for (const v of e) m += v; m /= e.length; let s = 0; for (const v of e) s += (v - m) ** 2; return Math.sqrt(s / e.length) / m; };
// the largest correlation of an envelope with itself at lags of 1.5 to 25 s: a pattern that repeats shows here
const recur = (e) => { let m = 0; for (const v of e) m += v; m /= e.length; const x = Array.from(e, (v) => v - m); let z = 0; for (const v of x) z += v * v;
  let best = 0; for (let lag = Math.round(1.5 * FS); lag <= 25 * FS; lag += 8) { let a = 0; for (let i = 0; i + lag < x.length; i++) a += x[i] * x[i + lag]; if (a / z > best) best = a / z; } return best; };

const P = run({ state: 'propofol', age: 40 }, 140), pS = meanSpec(P);
const A = run({ state: 'awake', age: 40 }, 140, 1);
const D = run({ state: 'dexmedetomidine', age: 40 }, 140);

console.log('\n== gate: a drawn rhythm is a band, not a line ==');
{
  // 32 s spectrum at 0.03 Hz: how much of the alpha band's power lies within a quarter of a hertz of its strongest line
  const n = 4096, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = P[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
  fft(re, im);
  const pw = (i) => re[i] * re[i] + im[i] * im[i], bin = (f) => Math.round(f * n / FS);
  let pk = bin(8), tot = 0; for (let i = bin(8); i <= bin(12); i++) { tot += pw(i); if (pw(i) > pw(pk)) pk = i; }
  let near = 0; for (let i = pk - bin(0.25); i <= pk + bin(0.25); i++) near += pw(i);
  g('propofol alpha is spread across its band', near / tot < 0.5, `${(100 * near / tot).toFixed(0)}% of the band's power within 0.25 Hz of its strongest line (v30: 100%)`);
}
const eA = envelope(P, 8, 12), eS = envelope(P, 0.3, 3), eW = envelope(A, 8, 12), eD = envelope(D, 0.3, 3);
g('the alpha waxes and wanes as a recorded alpha does (recorded: 0.41 to 0.50)', cv(eA) > 0.35 && cv(eA) < 0.65 && cv(eW) > 0.35 && cv(eW) < 0.65,
  `envelope variation: propofol ${cv(eA).toFixed(2)}, awake ${cv(eW).toFixed(2)} (v30: 0.05)`);
g('slow waves differ from one another as recorded ones do (recorded: 0.52 to 0.58)', cv(eS) > 0.4 && cv(eS) < 0.75 && cv(eD) > 0.4 && cv(eD) < 0.75,
  `envelope variation: propofol ${cv(eS).toFixed(2)}, dexmedetomidine ${cv(eD).toFixed(2)} (v30: 0.34)`);
g('no rhythm repeats itself (recorded: 0.09 to 0.13; v30 slow waves: 0.93)', recur(eA) < 0.4 && recur(eS) < 0.4 && recur(eW) < 0.4 && recur(eD) < 0.4,
  `largest self-correlation of the envelope at 1.5 to 25 s: alpha ${recur(eA).toFixed(2)}, slow ${recur(eS).toFixed(2)}, awake alpha ${recur(eW).toFixed(2)}, dex slow ${recur(eD).toFixed(2)}`);

console.log('\n== gate: the space between the bands ==');
{
  const fill = dB(pS, 6.5), alpha = Math.max(dB(pS, 10), dB(pS, 10.25), dB(pS, 10.5)), top = dB(pS, 30);
  g('propofol: the gap between slow-delta and alpha is filled, and the alpha still stands 8 dB clear of it',
    fill > 14 && alpha - fill > 8, `gap ${fill.toFixed(0)} dB, alpha ${alpha.toFixed(0)} dB on the display scale (v30 gap: 6; recorded, ages 50 to 77: 18 to 24)`);
  g('the fill falls away with frequency as a recorded one does', fill - dB(pS, 20) > 6 && fill - top > 12,
    `6.5 Hz ${fill.toFixed(0)}, 20 Hz ${dB(pS, 20).toFixed(0)}, 30 Hz ${top.toFixed(0)} dB`);
  const q = meanSpec(run({ state: 'dexmedetomidine', age: 40 }, 60)), w = meanSpec(run({ state: 'awake', age: 40 }, 60, 1));
  g('states with less of it keep less of it: dexmedetomidine and awake sit below propofol at 6.5 Hz',
    dB(q, 6.5) < fill - 6 && dB(w, 6.5) < fill - 4, `dex ${dB(q, 6.5).toFixed(0)}, awake ${dB(w, 6.5).toFixed(0)}, propofol ${fill.toFixed(0)} dB`);
}

console.log('\n== gate: what was not to change ==');
{
  // fingerprints of 4 s of each, taken from the v30 engine
  const V30 = { quiet: [184.330959, -5307.336093], slow: [16625.969885, 60102.577155], delta: [13467.591298, 21375.859686], theta: [6587.27475, -4437.108482],
    alpha: [4149.783708, -3539.236189], beta: [2949.659796, -7370.746769], gamma: [1874.837712, -6903.115899], kcomplex: [6446.06314, -26752.185485] };
  const fp = (cfg) => { const s = record(cfg, 4, 0); let a = 0, b = 0; for (let i = 0; i < s.length; i++) { a += Math.abs(s[i]); b += s[i] * ((i % 97) + 1); } return [a, b]; };
  const same = (k, cfg) => { const v = fp(cfg); return Math.abs(v[0] - V30[k][0]) < 1e-4 && Math.abs(v[1] - V30[k][1]) < 1e-4; };
  const bad = [];
  if (!same('quiet', { state: 'quiet', age: 40 })) bad.push('quiet');
  for (const k of Object.keys(BAND_DEMO)) if (!same(k, { custom: BAND_DEMO[k], age: 40 })) bad.push(k);
  // v31 part 5: the K-complex left this list. Its drawn length was 0.1 s short of the 900 ms it declares, and it is now
  // drawn at 900 ms (gates6.js). The background it is drawn on, and the six demonstrations, are still v30's.
  g('the quiet background and the six one-band demonstrations are drawn sample for sample as in v30', bad.length === 0, bad.join(', ') || '7 of 7 identical');
}

console.log('\n== gate: burst suppression ==');
{
  const on = []; let prev = 0;
  for (let i = 0; i < 600 * FS; i++) { const v = bsGate(i / FS, 0.5) > 0 ? 1 : 0; if (v && !prev) on.push(i / FS); prev = v; }
  const iv = on.slice(1).map((t, i) => t - on[i]); const m = iv.reduce((a, x) => a + x, 0) / iv.length;
  const sd = Math.sqrt(iv.reduce((a, x) => a + (x - m) ** 2, 0) / iv.length);
  g('bursts come at uneven intervals that still average 4 s', sd / m > 0.15 && m > 3.7 && m < 4.3,
    `mean ${m.toFixed(2)} s, variation ${(sd / m).toFixed(2)}, ${Math.min(...iv).toFixed(1)} to ${Math.max(...iv).toFixed(1)} s (v30: 0.07)`);
  let worst = 0; const rows = [];
  for (let b = 0.1; b < 0.95; b += 0.1) { const r = measuredBSR(run({ state: 'propofol', age: 40, bsr: b }, 240)); worst = Math.max(worst, Math.abs(r - b)); rows.push(`${Math.round(b * 100)}→${Math.round(r * 100)}`); }
  g('the measured ratio follows the depth control across its range', worst < 0.08, rows.join('  '));
}

console.log('\n== gate: muscle ==');
{
  const n = Math.round(40 * FS), s = new Float64Array(n); for (let i = 0; i < n; i++) s[i] = artefact(i / FS, { emg: 0.6 }, 0, {});
  const p = meanSpec(s); let lo = 1e9, hi = -1e9; for (let f = 23; f <= 55; f += 0.25) { const v = dB(p, f); if (v < lo) lo = v; if (v > hi) hi = v; }
  g('muscle fills the top of the spectrogram, with no ruled lines in it', hi - lo < 9, `22 to 55 Hz varies by ${(hi - lo).toFixed(1)} dB (v30, nine lines: 27 dB)`);
}

console.log('\n== gate: the figures the text quotes from its own drawings ==');
{
  const slide = (sig, win, fn) => { const w = Math.round(win * FS), out = []; for (let e = w; e <= sig.length; e += 32) out.push(fn(sig, e - w, e)); return out; };
  const sefCols = (s) => { const v = []; for (let e = 12 * FS; e <= s.length; e += 32) v.push(sef(spectrum(Array.from(s.subarray(e - 384, e)), 512, 3))); return v; };
  const m12 = pct(slide(P, 12, pp), 0.5);
  g('"around 100 microvolts": the propofol readout', m12 > 92 && m12 < 110, `median ${m12.toFixed(0)} µV over 12 s`);
  const K = run({ state: 'ketamine', age: 40 }, 140), sp = pct(sefCols(P), 0.5), sk = pct(sefCols(K), 0.5);
  g('"propofol near 10 Hz, ketamine near 28": the SEF95 readout', sp >= 10 && sp <= 11 && sk >= 27 && sk <= 29.5, `medians ${sp.toFixed(1)} and ${sk.toFixed(1)} Hz`);
  const tot = bandPower(pS, 0.1, 45), sd = 100 * bandPower(pS, 0.1, 4) / tot, al = 100 * bandPower(pS, 8, 12) / tot;
  g('"about 86% and 11%": slow-delta and alpha shares of the propofol record', sd > 84 && sd < 88 && al > 10 && al < 12.6, `${sd.toFixed(1)}% and ${al.toFixed(1)}%`);
  const dS = meanSpec(D), dexA = 100 * bandPower(dS, 8, 12) / bandPower(dS, 0.5, 45);
  g('"under one per cent": dexmedetomidine power inside 8 to 12 Hz', dexA < 0.9, `${dexA.toFixed(2)}%`);
  const aF = meanSpec(run({ state: 'awake', age: 40 }, 140, 0)), aO = meanSpec(A), fo = bandPower(aO, 8, 12) / bandPower(aF, 8, 12);
  g('"about one to seven": awake alpha, frontal to occipital', fo > 6.2 && fo < 7.8, `1 to ${fo.toFixed(1)}`);
  const mt = meanSpec(run({ custom: caseState(0.34), age: 40 }, 140)), inc = meanSpec(run({ custom: caseState(0.52), age: 40 }, 140));
  const ia = 100 * bandPower(inc, 8, 12) / bandPower(mt, 8, 12), is = bandPower(inc, 0.5, 4) / bandPower(mt, 0.5, 4);
  g('"about 7 per cent, two thirds": alpha and slow-delta at incision against maintenance', ia > 5 && ia < 9 && is > 0.6 && is < 0.74, `${ia.toFixed(1)}% and ${(100 * is).toFixed(0)}%`);
  let over = 0; const long = run({ state: 'propofol' }, 600); for (const v of long) if (Math.abs(v) > 70) over++;
  g('the propofol record stays inside the ±70 µV window the foundation cards draw it in', over / long.length < 0.001, `${(100 * over / long.length).toFixed(3)}% of 10 min outside`);
  // the foundation cards start their own records at zero, so what they open on is fixed
  const N = run({ state: 'nrem2' }, 16), B6 = run({ state: 'propofol', bsr: 0.6 }, 32), P8 = pp(P, 0, 8 * FS);
  g('"about 105 at four seconds and 140 at sixteen": the epoch card as it opens', Math.abs(pp(N, 0, 4 * FS) - 105) < 6 && Math.abs(pp(N, 0, 16 * FS) - 140) < 6,
    `${pp(N, 0, 4 * FS).toFixed(0)} and ${pp(N, 0, 16 * FS).toFixed(0)} µV`);
  const bsrOpen = (b) => 100 * measuredBSR(run({ state: 'propofol', bsr: b }, 32));
  g('"25 to 30", "around 55", "15 to 20": the suppression ratio cards as they open',
    bsrOpen(0.3) >= 24 && bsrOpen(0.3) <= 31 && bsrOpen(0.6) >= 52 && bsrOpen(0.6) <= 59 && bsrOpen(0.2) >= 14 && bsrOpen(0.2) <= 21,
    `${bsrOpen(0.3).toFixed(0)}, ${bsrOpen(0.6).toFixed(0)}, ${bsrOpen(0.2).toFixed(0)}`);
  const b8 = pct(slide(run({ state: 'propofol', bsr: 0.6 }, 120), 8, pp), 0.5), flat = pct(slide(run({ state: 'propofol', bsr: 1 }, 60), 8, pp), 0.5);
  g('"about 1.5 against bursts of about 75": the burst suppression card', flat > 1.2 && flat < 1.8 && b8 > 65 && b8 < 85 && Math.abs(pp(B6, 0, 8 * FS) - 75) < 8,
    `flat ${flat.toFixed(2)} µV; bursts ${b8.toFixed(0)} µV, ${pp(B6, 0, 8 * FS).toFixed(0)} as the card opens`);
  g('"around 100": the amplitude card as it opens', Math.abs(P8 - 100) < 8, `${P8.toFixed(0)} µV`);
  const c45 = []; { const p = run({ state: 'propofol' }, 46); for (let c = 0; c < 150; c++) { const e = (8 + (c + 1) * 0.25) * FS; c45.push(sef(spectrum(Array.from(p.subarray(e - 384, e)), 512, 3))); } }
  g('"about 10.5": the SEF95 card', Math.abs(pct(c45, 0.5) - 10.5) < 0.3, `median of its 150 columns ${pct(c45, 0.5).toFixed(1)} Hz, ${c45[149].toFixed(1)} as it opens`);
}

console.log(`\n${pass} recorded-look gates pass, ${fail} fail\n`);
process.exit(fail ? 1 : 0);
