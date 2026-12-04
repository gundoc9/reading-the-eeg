// v32: a real case from start to finish. The app's own decoder and its tables are lifted out of the app source
// and held to three things: the database's own numbers (data3/reference_v32.json, made by a script that shares
// no code with the one that built the tables), the behaviour the scope relies on, and the figures the wording quotes.
import fs from 'fs';
import vm from 'vm';
import { spectrum, suppressedSpans } from './engine.mjs';

let pass = 0, fail = 0;
const g = (n, c, d) => { c ? (pass++, console.log(`  ok   ${n}  ${d ?? ''}`)) : (fail++, console.log(`  FAIL ${n}  ${d ?? ''}`)); };
const FS = 128;
const src = fs.readFileSync('./app2.jsx', 'utf8');
const a = src.indexOf('const REAL = {'), b = src.indexOf('const KEY_STORE');
const ctx = { Float32Array, Uint8Array, Math, Object, Infinity };
vm.createContext(ctx);
vm.runInContext('const FS = 128;\n' + src.slice(a, b) + '\n;this.X = { REAL, REAL_CASE, realState, CASE_PARTS, caseTracks, caseX, casePartAt, caseClock, b64bytes };', ctx);
const { REAL, REAL_CASE, realState, CASE_PARTS, caseTracks, caseX, casePartAt, caseClock, b64bytes } = ctx.X;
const REF = JSON.parse(fs.readFileSync('/home/claude/v31/data3/reference_v32.json', 'utf8'));
const STUDY = new Set(JSON.parse(fs.readFileSync('/home/claude/v31/data/study_cases.json', 'utf8')));
const KS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8'];
const decode = (k) => { const s = realState(k); s.begin(0, 0); const n = REAL[k].n, x = new Float64Array(n); for (let i = 0; i < n; i++) x[i] = s.play(i / FS); return x; };
const X = Object.fromEntries(KS.map((k) => [k, decode(k)]));
const range = (v) => [Math.min(...v), Math.max(...v)];
const mean = (v) => v.reduce((p, q) => p + q, 0) / v.length;

// ---------------------------------------------------------------- which recordings the app carries
{
  const cases = [...new Set(Object.values(REAL).map((r) => r.vcase))].sort((p, q) => p - q);
  g('ten cases of the database are carried, and 4165 is the tenth', cases.join(',') === '17,818,2038,2182,2601,2949,4165,4609,4889,5918', cases.join(','));
  g('none of them is one of the hundred study cases', cases.every((c) => !STUDY.has(c)) && STUDY.size === 100, `${STUDY.size} study cases`);
  g('the case has eight stretches, in the order of the clock', CASE_PARTS.join(',') === KS.join(',') && KS.every((k, i) => REAL[k].part === i + 1 && (i === 0 || REAL[k].t0 > REAL[KS[i - 1]].t0 + REAL[KS[i - 1]].n / FS)));
  g('the nine recordings of v31 are not stretches of the case', Object.keys(REAL).filter((k) => !REAL[k].part).length === 9 && Object.keys(REAL).filter((k) => !REAL[k].part).every((k) => REAL[k].sr && !REAL[k].emg && !REAL[k].scale));
  g('each stretch names itself and the man it comes from', KS.every((k) => REAL[k].label === 'Real case · ' + REAL[k].name.toLowerCase() && REAL[k].who === 'Man, 38' && REAL[k].vcase === 4165 && REAL[k].scale >= 200));
  g('the database gives him as a man of 38', REF.age === 38 && REF.sex === 'M');
}

// ---------------------------------------------------------------- the samples are the database's
for (const k of KS) {
  const R = REAL[k], x = X[k], raw = REF.raw[k], a0 = REF.moments.find((m) => m[0] === k)[1];
  // the stretch began R.t0 - a0 whole seconds into the raw window, and some samples more: find them
  let best = null;
  for (let s0 = (R.t0 - a0) * FS; s0 < (R.t0 - a0 + 1) * FS; s0++) {
    if (s0 + R.n > raw.length) break;
    const d = []; for (let i = 0; i < 400; i++) d.push(x[i] - raw[s0 + i] / 10);
    const c = [...d].sort((p, q) => p - q)[200];
    let e = 0; for (let i = 0; i < 400; i++) e = Math.max(e, Math.abs(d[i] - c));
    if (!best || e < best.e) best = { e, s0, c };
  }
  let worst = 0;
  for (let i = 0; i < R.n - 16; i++) worst = Math.max(worst, Math.abs(x[i] - best.c - raw[best.s0 + i] / 10));
  g(`${k}: every sample is the database's, to within half a step of ${R.q} µV`, worst <= R.q / 2 + 0.051, `worst ${worst.toFixed(3)} µV, ${best.s0} samples into the window, ${best.c.toFixed(1)} µV taken off`);
  const med = [...x].sort((p, q) => p - q)[x.length >> 1];
  g(`${k}: the stretch is centred on zero`, Math.abs(med) <= R.q, `median ${med.toFixed(2)} µV`);
  // the last sixteen samples are led back to the sample before the first, so that a stretch can repeat
  const before = raw[best.s0 - 1] / 10 + best.c;
  g(`${k}: its last sample meets the one before its first`, Math.abs(x[R.n - 1] - before) <= 2.5, `${x[R.n - 1].toFixed(1)} against ${before.toFixed(1)} µV`);
}
{
  const R = REAL.k5, bytes = b64bytes(R.d);
  g('the one stretch with steps too large for a byte is stored in two', R.w === 2 && bytes.length >= 2 * R.n && KS.filter((k) => REAL[k].w === 2).join() === 'k5');
  let big = 0; for (let i = 1; i < R.n; i++) big = Math.max(big, Math.abs(X.k5[i] - X.k5[i - 1]));
  g('and it needs them: its largest step would not fit in one byte', big / R.q > 127, `${big.toFixed(0)} µV in one sample`);
}

// ---------------------------------------------------------------- the monitor's figures a second
for (const k of KS) {
  const R = REAL[k], S = REF.sec[k], a0 = REF.moments.find((m) => m[0] === k)[1], off = R.t0 - a0, secs = Math.ceil(R.n / FS);
  const same = (arr, nm, f = (v) => v, tol = 1e-9) => arr.length >= secs && arr.slice(0, secs).every((v, i) => Math.abs(v - f(S[nm][off + i])) < tol);
  g(`${k}: BIS, EMG and the propofol estimate are the database's, second by second`, same(R.bis, 'bis') && same(R.emg, 'emg') && same(R.ce, 'ce40', (v) => v / 40, 0.0501) && R.ce.every((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9), `${secs} s from second ${R.t0}`);
  if (R.sr) g(`${k}: so is its suppression ratio`, same(R.sr, 'sr'));
  else g(`${k}: its suppression ratio is not carried, and was 0 throughout`, S.sr.slice(off, off + secs).every((v) => v === 0));
}

// ---------------------------------------------------------------- what the scope relies on
{
  const s = realState('k4'), R = REAL.k4;
  s.begin(100);
  g('a stretch begun at a scope time plays its first sample there', s.play(100) === X.k4[0] && s.play(100 + 1 / FS) === X.k4[1] && s.pos(100) === 0);
  g('and counts its seconds from there', Math.abs(s.pos(107.5) - 7.5) < 1e-9 && s.mon(107.5).sec === R.t0 + 7 && s.mon(107.5).bis === R.bis[7] && s.mon(107.5).emg === R.emg[7] && s.mon(107.5).ce === R.ce[7]);
  g('at its end it starts again', s.play(100 + R.n / FS) === X.k4[0] && s.pos(100 + (R.n + 64) / FS) === 0.5);
  g('a stretch with no suppression ratio reports none', s.mon(101).sr === -1 && realState('k5').mon(0).sr === 0);
  s.begin(200);
  g('begun again, it plays from its first sample again', s.play(200) === X.k4[0] && s.pos(203) === 3);
  const s5 = realState('k5'); s5.begin(50);
  g('the interruption opens seventeen seconds in, eight seconds before its first jump', REAL.k5.from === 17 && s5.pos(50) === 17 && s5.play(50) === X.k5[17 * FS]);
  s5.begin(50, 3);
  g('a screen may open a stretch somewhere else', s5.pos(50) === 3 && s5.play(50) === X.k5[3 * FS]);
  s5.begin(50, 0);
  g('and nought is a place like any other', s5.pos(50) === 0);
  const v = realState('c4609'), Rv = REAL.c4609;
  g('a recording of v31 is played as before: by the clock alone, with no beginning of its own', !v.begin && !v.pos && v.play(3.5) === v.play(3.5 + Rv.n / FS) && v.mon(0).emg === undefined && v.mon(0).sr === Rv.sr[0]);
}
{
  const W = 300, C = REAL_CASE, end = C.t0 + C.cols * C.colSecs;
  g('the strip runs from the first second of the case to its last', caseX(C.t0, W) === 0 && Math.abs(caseX(end, W) - W) < 1e-9 && Math.abs(caseX((C.t0 + end) / 2, W) - W / 2) < 1e-9);
  g('each stretch is the nearest stretch to its own middle', KS.every((k) => casePartAt(REAL[k].t0 + REAL[k].n / FS / 2) === k));
  g('a place between two stretches goes to the nearer', casePartAt(2000) === 'k4' && casePartAt(3300) === 'k5' && casePartAt(0) === 'k1' && casePartAt(99999) === 'k8' && casePartAt((REAL.k1.t0 + 31 + REAL.k2.t0 + 37) / 2 - 1) === 'k1');
  g('the clock reads minutes and seconds', caseClock(581) === '9 min 41 s' && caseClock(545) === '9 min 05 s' && caseClock(3600) === '60 min 00 s' && caseClock(59) === '0 min 59 s');
}

// ---------------------------------------------------------------- the whole case
{
  const C = REAL_CASE, T = caseTracks();
  g('the strip holds a column every ten seconds and a row every hertz to 40', C.colSecs === 10 && C.bins === 40 && T.dsa.length === C.cols * C.bins && T.bis.length === C.cols && T.ce.length === C.cols, `${C.cols} columns`);
  let bad = 0, worst = 0;
  for (let c = 0; c < C.cols; c++) {
    if (T.bis[c] !== REF.bis_cols[c] || T.ce[c] !== REF.ce40_cols[c]) bad++;
    for (let y = 0; y < C.bins; y++) worst = Math.max(worst, Math.abs(T.dsa[c * C.bins + y] - REF.dsa_cols[c][y]));
  }
  g('its BIS and its propofol estimate are the database\'s, column by column', bad === 0 && C.t0 === 120, `${bad} columns differ`);
  g('its spectrogram is the one worked out from the whole recording', worst <= 1, `worst difference ${worst} of 255`);
  // two independent paths to the same seconds: a column of the strip, and the stretch that the app plays from there
  for (const k of ['k3', 'k4', 'k6', 'k8']) {
    const R = REAL[k], x = X[k], c0 = Math.ceil((R.t0 - C.t0) / C.colSecs), s0 = (C.t0 + c0 * C.colSecs - R.t0) * FS;
    const acc = new Float64Array(40); let m = 0;
    for (let c = 0; c < 4; c++) for (const off of [0, 299, 598, 896]) {
      const i0 = s0 + c * 1280 + off; if (i0 + 384 > x.length) continue;
      const p = spectrum(x.subarray(i0, i0 + 384), 512, 3); m++;
      for (let y = 0; y < 40; y++) for (let q = 0; q < 4; q++) acc[y] += p[4 * y + q] / 4;
    }
    const mine = [], theirs = [];
    for (let y = 1; y < 40; y++) { mine.push(10 * Math.log10(acc[y] / m)); let t = 0; for (let c = 0; c < 4; c++) t += T.dsa[(c0 + c) * 40 + y] / 255 * 52 - 8; theirs.push(t / 4); }
    const ma = mean(mine), mb = mean(theirs); let sab = 0, saa = 0, sbb = 0, dif = 0;
    for (let i = 0; i < mine.length; i++) { sab += (mine[i] - ma) * (theirs[i] - mb); saa += (mine[i] - ma) ** 2; sbb += (theirs[i] - mb) ** 2; dif += Math.abs(mine[i] - theirs[i]); }
    const r = sab / Math.sqrt(saa * sbb);
    g(`${k}: the strip, at the place of its mark, shows the spectrum of the stretch it marks`, r > 0.9 && dif / mine.length < 4, `r ${r.toFixed(3)}, mean difference ${(dif / mine.length).toFixed(1)} dB`);
  }
  g('each propofol level written on the strip held within 0.05 for three minutes or more', C.levels.length === 5 && C.levels.every(([p, q, v]) => q - p + 1 >= 18 && [...T.ce.slice(p, q + 1)].every((u) => Math.abs(u - T.ce[p]) <= 2 && Math.abs(u / 40 - v) <= 0.1001)), JSON.stringify(C.levels.map((l) => l[2])));
  g('the times of surgery are the database\'s and lie inside the strip', C.op[0] === REF.opstart && C.op[1] === REF.opend && C.op[0] > C.t0 && C.op[1] < C.t0 + C.cols * C.colSecs);
  // the event that returns every ten minutes: a column far above its neighbours from 30 to 40 Hz, every 61 columns
  const top = (c) => { let s = 0; for (let y = 30; y < 40; y++) s += T.dsa[c * 40 + y]; return s / 10; };
  const comb = [58, 119, 180, 241, 302, 363, 424, 485];       // a ninth, at column 546, falls where the top of the picture is full anyway
  const stands = comb.map((c) => { const peak = Math.max(top(c - 1), top(c), top(c + 1)); const near = []; for (let d = 4; d <= 9; d++) near.push(top(c - d), top(Math.min(C.cols - 1, c + d))); near.sort((p, q) => p - q); return peak - near[6]; });
  g('an event crosses every frequency every 610 seconds, eight times under anaesthesia, and the interruption is the sixth', stands.every((v) => v > 40) && Math.abs(REAL.k5.t0 + 25 - (C.t0 + 363 * 10)) <= 10, stands.map((v) => v.toFixed(0)).join(' '));
}

// ---------------------------------------------------------------- the figures the wording quotes
const mod = (n) => { const i = src.indexOf(`n: "${n}", id: "`); return src.slice(i, src.indexOf('\n  },\n', i)); };
const points = (n) => [...mod(n).matchAll(/\{ t: "([^"]*)", r: "(\w+)", cfg: \{ rec: "(\w+)".*?\}(?:, ctrl: "(\w+)")?, look: "([^"]*)" \}/g)].map((m) => ({ t: m[1], r: m[2], rec: m[3], ctrl: m[4], look: m[5], all: m[1] + ' ' + m[5] }));
const P17 = points('17'), P05 = points('05');
g('module 17 has ten points, on the eight stretches in order, with the first at its two ends', P17.map((p) => p.rec).join() === 'k1,k1,k2,k3,k4,k5,k6,k7,k8,k1' && P17.every((p) => p.ctrl === 'realcase'));
g('module 05 ends on three real artefacts: muscle, eyes, and the monitor\'s own check', P05.map((p) => p.rec).join() === 'k8,k1,k5' && P05[0].ctrl === 'real' && P05[1].ctrl === 'real' && !P05[2].ctrl);
const has = (p, re) => re.test(p.all);
const slow = (x) => { let s = 0, m = 0; for (let i = 0; i + 384 <= x.length; i += 128) { const p = spectrum(x.subarray(i, i + 384), 512, 3); for (let b = 2; b < 16; b++) s += p[b]; m++; } return s / m; };       // 0.5 to 4 Hz
const alpha = (x) => { let s = 0, m = 0; for (let i = 0; i + 384 <= x.length; i += 128) { const p = spectrum(x.subarray(i, i + 384), 512, 3); for (let b = 32; b < 52; b++) s += p[b]; m++; } return s / m; };   // 8 to 13 Hz
{
  const C = REAL_CASE, T = caseTracks(), end = C.t0 + C.cols * C.colSecs, K = (k) => REAL[k];
  g('point 1: the strip runs from minute 2 to minute 93', has(P17[0], /from minute 2 on the left to minute 93 on the right/) && C.t0 / 60 === 2 && Math.floor(end / 60) === 93);
  g('point 2: awake, BIS 92 to 98, no propofol, at seven minutes', has(P17[1], /Seven minutes into the recording/) && has(P17[1], /BIS of 92 to 98/) && range(K('k1').bis).join() === '92,98' && K('k1').ce.every((v) => v === 0) && Math.floor(K('k1').t0 / 60) === 7);
  let swings = 0, was = false; for (let i = 0; i + 64 <= X.k1.length; i += 8) { const r = range(X.k1.subarray(i, i + 64)); const big = r[1] - r[0] > 100; if (big && !was) swings++; was = big; }
  g('point 2: the trace swings by several hundred microvolts every second or two', has(P17[1], /several hundred microvolts every second or two/) && swings >= 31 && swings <= 62 && range(X.k1)[1] - range(X.k1)[0] > 400, `${swings} swings of over 100 µV in ${(X.k1.length / FS).toFixed(0)} s`);
  const firstDrug = T.ce.findIndex((v) => v !== 255 && v > 0);
  g('point 3: propofol starts at about nine and a half minutes', has(P17[2], /Propofol starts at about nine and a half minutes/) && Math.abs((C.t0 + firstDrug * 10) / 60 - 9.5) < 0.3, `first column with propofol at ${((C.t0 + firstDrug * 10) / 60).toFixed(1)} min`);
  g('point 3: 74 seconds, the estimate from 0.6 to 3.9, the BIS from 97 to 45', has(P17[2], /74 seconds/) && has(P17[2], /from 0\.6 to 3\.9 µg\/ml/) && has(P17[2], /from 97 to 45/) && Math.ceil(K('k2').n / FS) === 74 && K('k2').ce[0] === 0.6 && K('k2').ce[73] === 3.9 && K('k2').bis[0] === 97 && K('k2').bis[73] === 45);
  g('point 4: at 13 minutes, steady at 4.0, BIS between 61 and 80', has(P17[3], /At 13 minutes/) && has(P17[3], /steady at 4\.0 µg\/ml/) && has(P17[3], /between 61 and 80/) && Math.floor(K('k3').t0 / 60) === 13 && K('k3').ce.every((v) => v === 4) && range(K('k3').bis).join() === '61,80');
  const c3 = Math.round((K('k3').t0 - C.t0) / 10), to30s = T.bis.findIndex((v, c) => c > c3 && v < 40), at30 = (C.t0 + to30s * 10) / 60;
  g('point 4: his BIS first reaches the 30s at 30 minutes, some twenty minutes after the propofol was started', has(P17[3], /first reaches the 30s at 30 minutes, some twenty minutes after the propofol was started/) && Math.abs(at30 - 30) < 0.5 && Math.abs(at30 - (C.t0 + firstDrug * 10) / 60 - 20) < 1.5, `first under 40 at ${at30.toFixed(1)} min`);
  g('point 5: at 45 minutes, in surgery, steady at 3.5, BIS 33 to 39, EMG near 27', has(P17[4], /At 45 minutes surgery is under way/) && has(P17[4], /steady at 3\.5 µg\/ml/) && has(P17[4], /33 to 39/) && has(P17[4], /EMG, is near 27/) && Math.floor(K('k4').t0 / 60) === 45 && C.op[0] < K('k4').t0 && K('k4').t0 < C.op[1] && K('k4').ce.every((v) => v === 3.5) && range(K('k4').bis).join() === '33,39' && Math.abs(mean(K('k4').emg) - 27) < 1);
  const spans = new Int32Array(64), nsp = suppressedSpans(X.k5, spans); let flat = 0; for (let i = 0; i < nsp; i++) flat = Math.max(flat, (spans[2 * i + 1] - spans[2 * i]) / FS);
  g('point 6: at 62 minutes the trace lies flat for about eight seconds, and the monitor\'s SR stays at 0', has(P17[5], /At 62 minutes/) && has(P17[5], /flat for about eight seconds/) && has(P17[5], /SR, stays at 0/) && Math.floor(K('k5').t0 / 60) === 62 && flat > 7 && flat < 9 && K('k5').sr.every((v) => v === 0), `flat for ${flat.toFixed(1)} s`);
  g('point 6: the name of the event is given as a reading of the clock, with its source', P17[5].r === 'harada21' && has(P17[5], /does not label the event/) && has(P17[5], /every ten minutes/));
  const rs = slow(X.k6) / slow(X.k4), ra = alpha(X.k6) / alpha(X.k4);
  g('point 7: at 85 minutes, 1.8, BIS 48 to 62, slow waves a quarter, alpha still there', has(P17[6], /At 85 minutes/) && has(P17[6], /come down to 1\.8 µg\/ml/) && has(P17[6], /from 48 to 62/) && has(P17[6], /about a quarter of their power/) && Math.floor(K('k6').t0 / 60) === 85 && K('k6').ce[0] === 1.8 && range(K('k6').bis).join() === '48,62' && rs > 0.17 && rs < 0.33 && ra > 0.7 && ra < 1.4, `slow ${rs.toFixed(2)}, alpha ${ra.toFixed(2)} of maintenance`);
  g('point 7: the two stretches are drawn at the same scale', has(P17[6], /at the same scale/) && K('k6').scale === K('k4').scale);
  g('point 8: two minutes later, 74 seconds, BIS from 58 to the mid 80s, EMG nearly 50, 1.6 to 1.4', has(P17[7], /Two minutes later/) && has(P17[7], /74 seconds/) && has(P17[7], /from 58 to the mid 80s/) && has(P17[7], /nearly 50/) && has(P17[7], /from 1\.6 to 1\.4 µg\/ml/) && Math.abs((K('k7').t0 - K('k6').t0) / 60 - 2) < 0.2 && Math.ceil(K('k7').n / FS) === 74 && K('k7').bis[0] === 58 && Math.max(...K('k7').bis) >= 84 && Math.max(...K('k7').bis) <= 86 && Math.max(...K('k7').emg) === 49 && K('k7').ce[0] === 1.6 && K('k7').ce[73] === 1.4);
  const a7 = [alpha(X.k7.subarray(0, 3072)), alpha(X.k7.subarray(6144))], sd = (x) => { const m = mean([...x]); return Math.sqrt(mean([...x].map((v) => (v - m) ** 2))); };
  g('point 8: the alpha band fades and the trace becomes small', has(P17[7], /alpha band fades, the trace becomes small and fast/) && a7[1] < 0.3 * a7[0] && sd(X.k7.subarray(6144)) < 0.7 * sd(X.k7.subarray(0, 3072)), `alpha to ${(a7[1] / a7[0]).toFixed(2)}, size to ${(sd(X.k7.subarray(6144)) / sd(X.k7.subarray(0, 3072))).toFixed(2)}`);
  g('point 9: at 91 minutes, BIS 86 to 95, 1.2, EMG near 52 against 27', has(P17[8], /At 91 minutes/) && has(P17[8], /86 to 95/) && has(P17[8], /1\.2 µg\/ml/) && has(P17[8], /near 52, against 27/) && Math.round(K('k8').t0 / 60) === 91 && range(K('k8').bis).join() === '86,95' && K('k8').ce.every((v) => v === 1.2) && Math.abs(mean(K('k8').emg) - 52) < 1);
  g('the three real artefacts quote the same figures', has(P05[0], /BIS of 86 to 95/) && has(P05[0], /near 52, and it was near 27/) && has(P05[1], /several hundred microvolts every second or two/) && has(P05[2], /flat for about eight seconds/) && has(P05[2], /stays at 0/) && P05[2].r === 'harada21');
  const j1 = range(X.k5.subarray(25 * FS, 26 * FS)), j2 = range(X.k5.subarray(33 * FS, 34 * FS));
  g('the jump at each end of the flat stretch passes 150 µV', has(P05[2], /passes 150 µV/) && j1[1] - j1[0] > 300 && j2[1] - j2[0] > 300, `${(j1[1] - j1[0]).toFixed(0)} and ${(j2[1] - j2[0]).toFixed(0)} µV peak to peak`);
}

// ---------------------------------------------------------------- the drills on the case
{
  const i = src.indexOf('const DRILLS = ['), body = src.slice(i, src.indexOf('\n];', i));
  const total = (body.match(/\n  \{ mod: "\d+"/g) || []).length, last11 = body.split(/\n  (?=\{ mod: ")/).slice(-11);
  const D = [...body.matchAll(/\n  \{ mod: "(\d+)", cfg: (\{[^\n]*?\}), q: "([^"]*)", opts: \[([^\]]*)\], a: "([^"]*)",\n    why: "([^"]*)" \},/g)].map((m) => ({ mod: m[1], cfg: m[2], q: m[3], opts: [...m[4].matchAll(/"([^"]*)"/g)].map((o) => o[1]), a: m[5], why: m[6] }));
  const mine = D.filter((d) => /rec: "k\d"/.test(d.cfg));
  g('eight drills play a stretch of the case, six for module 17 and two for module 05', mine.length === 8 && mine.filter((d) => d.mod === '17').length === 6 && mine.filter((d) => d.mod === '05').length === 2);
  g('each has four options, one of them the answer, none of them twice', mine.every((d) => d.opts.length === 4 && d.opts.includes(d.a) && new Set(d.opts).size === 4));
  g('no question names the stretch it plays', mine.every((d) => !new RegExp(REAL[/rec: "(k\d)"/.exec(d.cfg)[1]].name, 'i').test(d.q.replace(/propofol maintenance|propofol anaesthetic/gi, ''))), mine.filter((d) => new RegExp(REAL[/rec: "(k\d)"/.exec(d.cfg)[1]].name, 'i').test(d.q.replace(/propofol maintenance|propofol anaesthetic/gi, ''))).map((d) => d.q.slice(0, 40)).join(' | '));
  const dk = (k) => mine.find((d) => d.cfg.includes(`rec: "${k}"`));
  g('the two that change with time open part of the way in, and say to watch', /from: 12/.test(dk('k2').cfg) && /from: 20/.test(dk('k7').cfg) && /half a minute/.test(dk('k2').q) && /half a minute/.test(dk('k7').q));
  g('their explanations quote the figures of the stretch', /33 to 39/.test(dk('k4').why) && /92 to 98/.test(dk('k1').why) && /from 97 to 45/.test(dk('k2').why) && /from 58 to the mid 80s/.test(dk('k7').why) && /from 3\.0 to 1\.8/.test(dk('k6').why) && /stayed at 0/.test(dk('k5').why) && /near 52/.test(dk('k8').why) && /61 to 80/.test(dk('k3').q));
  g('the last eleven drills are the new ones, each on a real recording, and the bank is 71 long', total === 71 && last11.every((d) => /real: true/.test(d)) && last11.filter((d) => /rec: "k\d"/.test(d)).length === 8, `${total} drills`);
  g('their explanations quote the figures of the stretch (after induction)', /some twenty minutes after the propofol was started/.test(dk('k3').why));
}

// ---------------------------------------------------------------- v32: a second of clock draws a second of record
// The statements that turn a frame's time into samples are lifted out of the app and run here on their own, at
// the rates at which a screen asks for frames. Before v32 each dropped the fraction of a sample a frame owed.
{
  const RATES = [12, 30, 60, 120], MIN = 60 * FS;
  // the scope: its three statements, and the two that move its spectrogram on
  const i0 = src.indexOf('      SCOPE.owed += dt * FS;\n'), i1 = src.indexOf('      const buf = SCOPE.buf;\n', i0);
  const colAdd = /\n      (SCOPE\.acc \+= [^\n]*;)\n/.exec(src), colIf = /\n      if \((SCOPE\.acc >= [0-9.]+)\) \{\n        (SCOPE\.acc [^\n]*;)\n/.exec(src);
  g('the scope turns a frame into samples in one place, and moves its spectrogram on in one', i0 > 0 && i1 > i0 && i1 - i0 < 200 && src.split('SCOPE.owed +=').length === 2 && !!colAdd && !!colIf && src.split('SCOPE.acc +=').length === 2, colAdd && colIf ? colAdd[1] + ' … ' + colIf[1] + ' ' + colIf[2] : '');
  // without those statements there is nothing to run: each gate below then fails by name, and the file goes on
  const lifted = i0 > 0 && i1 > i0 && !!colAdd && !!colIf;
  const frame = lifted ? new Function('SCOPE', 'dt', 'FS', src.slice(i0, i1) + '\n' + colAdd[1] + '\nif (' + colIf[1] + ') { ' + colIf[2] + ' SCOPE.n++; }\nreturn nNew;') : () => NaN;
  const scope = (dts) => { const S = { owed: 0, acc: 0, n: 0 }; let drawn = 0, worst = 0; for (const dt of dts) { const k = frame(S, dt, FS); drawn += k; worst = Math.max(worst, S.owed, S.acc / 0.25); if (k < 0 || S.owed < 0 || S.acc < 0) worst = 9; } return { drawn, cols: S.n, worst }; };
  const even = (fps, secs) => Array.from({ length: Math.round(fps * secs) }, () => 1 / fps);
  for (const fps of RATES) {
    const r = scope(even(fps, 60));
    g(`the scope, ${fps} frames a second: a minute of clock draws a minute of record and 240 columns`, Math.abs(r.drawn - MIN) <= 1 && Math.abs(r.cols - 240) <= 1 && r.worst < 1, `${r.drawn} samples of ${MIN}, ${r.cols} columns`);
  }
  // a real screen is never even: frames between 4 and 40 ms apart, adding up to a minute
  { let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const dts = []; let sum = 0; while (sum < 60) { const d = Math.min(0.004 + 0.036 * rnd(), 60 - sum); dts.push(d); sum += d; }
    const r = scope(dts);
    g('the scope, frames of uneven length: a minute of clock still draws a minute of record', Math.abs(r.drawn - MIN) <= 1 && Math.abs(r.cols - 240) <= 1 && r.worst < 1, `${r.drawn} samples and ${r.cols} columns in ${dts.length} frames`); }
  g('no trace rounds the samples of a frame and forgets the rest', !/Math\.(round|floor)\(dt \* FS\)/.test(src) && !/SCOPE\.acc = 0;/.test(src) && !/SCOPE\.acc \+= dt;/.test(src));

  // the basics cards: the whole of the function that moves their trace on
  const m = /\nfunction pAdvance\(s, dt\) \{\n[\s\S]*?\n\}\n/.exec(src);
  const consts = ['PCOL_S', 'PNCOL'].map((k) => new RegExp('\\nconst ' + k + ' = ([0-9.]+);').exec(src));
  g('the basics cards move their trace on in one function', !!m && src.split('function pAdvance(').length === 2 && consts.every(Boolean) && +consts[0][1] === 0.25);
  const c2 = { Math, Float64Array }; vm.createContext(c2);
  vm.runInContext(`const FS = 128, PCOL_S = ${consts[0][1]}, PNCOL = ${consts[1][1]}, WIN_N = 384, NFFT = 512; const spectrum = () => 1, pOrdered = (s) => s.buf;` + m[0] + ';this.pAdvance = pAdvance;', c2);
  const card = (dsa) => { const s = { buf: new Float64Array(1024), i: 0, t: 0, acc: 0, cols: [], dsa, cfg: {}, ch: 0, drawn: 0, made: 0 }; s.eng = () => { s.drawn++; return 0; }; const push = s.cols.push; s.cols.push = function () { s.made++; return push.apply(this, arguments); }; return s; };
  for (const fps of RATES) {
    const s = card(true); for (const dt of even(fps, 60)) c2.pAdvance(s, dt);
    g(`a basics card, ${fps} frames a second: a minute of clock draws a minute of record and 240 columns`, Math.abs(s.drawn - MIN) <= 1 && Math.abs(s.t - 60) <= 1.5 / FS && Math.abs(s.made - 240) <= 1 && s.owed >= 0 && s.owed < 1 && s.cols.length <= +consts[1][1], `${s.drawn} samples of ${MIN}, ${s.made} columns`);
  }
  { const s = card(false); for (let k = 0; k < 10; k++) c2.pAdvance(s, 0.5);
    g('a basics card draws the whole of a gap of half a second, which is the longest its loop hands it', s.drawn === 640 && s.made === 0, `${s.drawn} samples in ten gaps`); }
  { const s = card(true); c2.pAdvance(s, 5); const first = s.drawn; for (let k = 0; k < 60; k++) c2.pAdvance(s, 1 / 60);
    g('a basics card handed five seconds draws one, and does not save the rest up', first === FS && s.drawn - first <= FS + 1 && s.drawn - first >= FS - 1, `${first} samples, then ${s.drawn - first} in the next second`); }
  { const s = card(true); c2.pAdvance(s, 0); g('and a frame of no length draws nothing', s.drawn === 0 && s.made === 0 && s.t === 0); }
}

// ---------------------------------------------------------------- v32: About gives the author's other apps at his own site
// The address shown is also the key of its link, and an address with no link behind it is drawn as plain text and
// cannot be tapped. So the two lists are lifted out and held to each other.
{
  const ms = /\nconst SAME_AUTHOR = \{[\s\S]*?\n\};\n/.exec(src), mo = /\nconst OUTBOUND = \{[\s\S]*?\n\};\n/.exec(src);
  const c3 = {}; vm.createContext(c3);
  if (ms && mo) vm.runInContext(ms[0] + mo[0] + ';this.X = { SAME_AUTHOR, OUTBOUND };', c3);
  const A = c3.X ? c3.X.SAME_AUTHOR.items : [], O = c3.X ? c3.X.OUTBOUND : {};
  g('About lists four things by the same author', A.length === 4 && A.every((l) => l.length === 3 && l.every((x) => typeof x === 'string' && x)), A.map((l) => l[0]).join(' | '));
  g('each address shown has a link behind it, so it can be tapped', A.length > 0 && A.every((l) => typeof O[l[2]] === 'string'), A.filter((l) => !O[l[2]]).map((l) => l[2]).join());
  g('each link goes to the address shown', A.length > 0 && A.every((l) => O[l[2]] === 'https://' + l[2] + (/\.html$/.test(l[2]) ? '' : '/')), A.map((l) => O[l[2]]).join(' '));
  g('all four are at ganeshsivasankara.com, and the source names no github.io address', A.length > 0 && A.every((l) => l[2].startsWith('ganeshsivasankara.com/')) && !/github\.io/.test(src));
  g('the three apps are the three they were', ['reading-the-clot', 'cannulation-geometry', 'how-the-ai-works'].every((n, i) => A[i] && A[i][2] === 'ganeshsivasankara.com/' + n) && A[3] && A[3][2] === 'ganeshsivasankara.com/work.html');
}

// ---------------------------------------------------------------- v32: what the app says about where its real recordings are
// v32 put real recordings into two more modules, and two sentences went on speaking as v31 did until he asked where
// VitalDB had been used (4 Dec 2026). The modules that play a recording are counted here from the points themselves,
// and each sentence that speaks of them is held to that count.
{
  const heads = [...src.matchAll(/\n    n: "(\d\d)", id: "(\w+)", title: "([^"]+)"/g)].map((m) => ({ n: m[1], title: m[3], at: m.index }));
  const end = src.indexOf('\nconst DRILLS');
  const real = heads.filter((h, i) => /real: true/.test(src.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : end)));
  g('three modules play real recordings: What is not the brain, Real records, A real case', real.map((h) => h.n).join() === '05,15,17', real.map((h) => h.n + ' ' + h.title).join(' | '));
  const m15 = heads.find((h) => h.n === '15'), first15 = /\{ t: "([^"]*)"/.exec(src.slice(m15.at))[1];
  const before = real.filter((h) => h.n < '15');
  g('Real records opens by naming the real recordings a learner has already met', before.length === 1 && first15.startsWith('Apart from the three real artefacts in ' + before[0].title + ', everything before this module was drawn.') && !/"Everything before this module was drawn\./.test(src), first15.slice(0, 110));
  const pts05 = [...src.slice(heads.find((h) => h.n === '05').at, heads.find((h) => h.n === '06').at).matchAll(/\n      \{ t: "[^\n]*/g)].map((m) => m[0]);
  g('and they are three: the last three points of What is not the brain', pts05.filter((l) => /real: true/.test(l)).length === 3 && pts05.slice(-3).every((l) => /real: true/.test(l)) && pts05.slice(0, -3).every((l) => !/real: true/.test(l)), `${pts05.length} points`);
  const said = [...src.matchAll(/[^\n]*every waveform[^\n]*/gi)].map((m) => m[0].trim()).filter((l) => !l.startsWith('//'));
  g('each place that says every waveform is synthesised excepts the recordings from real patients, not one module', said.length === 4 && said.every((l) => /(apart from|Apart from) the recordings from real patients/.test(l)) && !/recordings in Real records, every waveform/.test(src), `${said.length} places`);
  g('the coverage map names the same three modules', src.includes('"05, 15, 17: real recordings with the monitor\'s own figures"'));
  g('the note at the top of the source no longer says that no patient data is used', !/not patient data/.test(src) && /apart from the recordings\n   from real patients \(the REAL table below\)/.test(src));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
