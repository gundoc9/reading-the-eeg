// v33: Your turn on the real case. The four moments are lifted out of the app source with the case tables they
// stand on, and every figure their sentences quote is held to two things: the app's own tables, and the database's
// own numbers (data3/reference_v33.json, made by mk_reference33.py from case4165.npz, sharing no code with the app).
// The remifentanil is in the reference only: the app quotes its direction and the minute it moved, never a figure.
import fs from 'fs';
import vm from 'vm';

let pass = 0, fail = 0;
const g = (n, c, d) => { c ? (pass++, console.log(`  ok   ${n}  ${d ?? ''}`)) : (fail++, console.log(`  FAIL ${n}  ${d ?? ''}`)); };
const FS = 128;
const src = fs.readFileSync('./app2.jsx', 'utf8');
const a = src.indexOf('const REAL = {'), b = src.indexOf('const KEY_STORE');
const ctx = { Float32Array, Uint8Array, Math, Object, Infinity };
vm.createContext(ctx);
vm.runInContext('const FS = 128;\n' + src.slice(a, b) + '\n;this.X = { REAL, REAL_CASE, caseTracks, REPLAY, REPLAY_Q, REPLAY_CHOICES };', ctx);
const { REAL, REAL_CASE, caseTracks, REPLAY, REPLAY_Q, REPLAY_CHOICES } = ctx.X;
const REF = JSON.parse(fs.readFileSync(process.env.REF33 || '/home/claude/v31/data3/reference_v33.json', 'utf8'));
const C = REAL_CASE, T = caseTracks();
const n = (v) => (v === 255 ? NaN : v);
const ce = (s) => n(REF.ce40[s]) / 40, rf = (s) => n(REF.rf40[s]) / 40, bis = (s) => n(REF.bis[s]);
const range = (v) => [Math.min(...v), Math.max(...v)];
const share = (s0, s1, lo, hi) => { let k = 0, m = 0; for (let s = s0; s < s1; s++) { const v = bis(s); if (Number.isNaN(v)) continue; m++; if (v >= lo && v < hi) k++; } return m ? k / m : 0; };
// the first second at or after s0 when a track has left the level it held at s0 by 0.05 or more
const moves = (f, s0, base = f(s0)) => { for (let s = s0; s < REF.ce40.length; s++) { const v = f(s); if (!Number.isNaN(v) && Math.abs(v - base) >= 0.05) return s; } return -1; };
// the first second at or after s0 from which a track stays within 0.03 of a level for two minutes
const settles = (f, s0, lvl) => { for (let s = s0; s < REF.ce40.length - 120; s++) { let k = 0; for (; k < 120; k++) if (!(Math.abs(f(s + k) - lvl) <= 0.03)) break; if (k === 120) return s; } return -1; };
// the case strip, in decibels, for a row band over a run of columns
const dB = (c0, c1, r0, r1) => { let t = 0, m = 0; for (let c = c0; c <= c1; c++) for (let r = r0; r < r1; r++) { t += T.dsa[c * C.bins + r] / 255 * 52 - 8; m++; } return t / m; };
const col = (sec) => Math.floor((sec - C.t0) / C.colSecs);
const has = (txt, re) => re.test(txt);
const M = Object.fromEntries(REPLAY.map((m) => [m.rec, m]));
const end = (k) => REAL[k].t0 + REAL[k].n / FS;

// ---------------------------------------------------------------- the shape of it
g('four moments, on four stretches of the case, in the order of the clock', REPLAY.map((m) => m.rec).join() === 'k3,k4,k5,k6' && REPLAY.every((m) => REAL[m.rec].part && REAL[m.rec].vcase === 4165));
g('one question, and three answers to it: lower, leave and raise', REPLAY_Q === 'What would you do with the propofol now?' && REPLAY_CHOICES.map((c) => c[0]).join() === 'lower,leave,raise' && REPLAY.every((m) => REPLAY_CHOICES.some((c) => c[0] === m.done)));
g('each moment gives the minute its stretch begins', REPLAY.every((m) => m.min === Math.floor(REAL[m.rec].t0 / 60)), REPLAY.map((m) => m.min).join());
g('what followed runs past the minute on screen and stops before the next moment begins, or at the end of the case',
  REPLAY.every((m, i) => m.to > end(m.rec) + 60 && m.to <= (i < 3 ? REAL[REPLAY[i + 1].rec].t0 : C.t0 + C.cols * C.colSecs)), REPLAY.map((m) => m.to).join());
g('nothing said before a choice gives a figure of the monitor or the pump', REPLAY.every((m) => !/\bBIS\b|µg\/ml|\bSR\b|\bEMG\b|\d\.\d/.test(m.say)));
g('nothing said before a choice names the stretch', REPLAY.every((m) => !m.say.toLowerCase().includes(REAL[m.rec].name.toLowerCase())));
g('no sentence uses settled-fact language, and none says what should be done', REPLAY.every((m) => [m.say, m.did, m.mon, m.after, m.tag, m.short].every((t) => !/diagnostic test|proves|always|never fails|guarantees|\bshould\b|\bmust\b/i.test(t))));
g('the tag and the summary line agree with what was done',
  REPLAY.every((m) => (m.done === 'leave') === /^Nothing\./.test(m.did) && (m.done === 'lower') === /lowered|turned down|coming down/i.test(m.did + ' ' + m.short))
  && /as the minute ended/.test(M.k3.tag + M.k3.short) && /as this minute ended/.test(M.k3.did)
  && /four minutes later/.test(M.k4.tag + M.k4.short) && /four more minutes/.test(M.k4.did)
  && /Already/i.test(M.k6.tag + M.k6.short) && /already coming down/.test(M.k6.did));
g('the app\'s tables are the database\'s for the seconds the four moments quote',
  REPLAY.every((m) => { const R = REAL[m.rec]; return R.bis.every((v, i) => v === REF.bis[R.t0 + i]); }), 'BIS, second by second');
g('the scope is blind and the strip kept back until a choice, in the screen itself',
  /<Scope cfg=\{cfg\} trace=\{sh\} spec=\{sh\} blind onPause=/.test(src) && /<ReplayStrip at=\{at\} to=\{picked \? m\.to : 0\}/.test(src) && /if \(to > at\) \{/.test(src));

// ---------------------------------------------------------------- 1. at 13 minutes
{
  const m = M.k3, R = REAL.k3, e = end('k3'), s0 = Math.floor(e);
  const started = REF.ce40.findIndex((v) => v !== 255 && v > 0);
  g('13: about four minutes after the propofol was started, before surgery', has(m.say, /at 13 minutes, about four minutes after the propofol was started\. Surgery has not begun\./) && Math.abs((R.t0 - started) / 60 - 4) <= 0.25 && e < REF.opstart, `${((R.t0 - started) / 60).toFixed(2)} min`);
  const cMove = moves(ce, s0 - 5, 4.0), rMove = moves(rf, s0 - 5, rf(s0 - 5));
  g('13: both drugs were turned down as the minute ended', has(m.did, /Both drugs were turned down as this minute ended\./) && cMove >= e - 2 && cMove <= e + 20 && rMove >= e - 2 && rMove <= e + 20 && ce(cMove) < 4.0 && rf(rMove) < rf(s0 - 5), `propofol at ${cMove - e} s, remifentanil at ${rMove - e} s`);
  const at3 = settles(ce, cMove, 3.0);
  g('13: within four minutes the propofol estimate had come down from 4.0 to 3.0, and the remifentanil with it', has(m.did, /Within four minutes the pump's propofol estimate had come down from 4\.0 to 3\.0 µg\/ml, and the remifentanil came down with it\./) && Math.abs(ce(s0 - 5) - 4.0) < 0.03 && at3 > 0 && at3 - e <= 240 && rf(at3) < rf(s0 - 5) - 0.5, `3.0 from ${((at3 - e) / 60).toFixed(1)} min after, remifentanil ${rf(s0 - 5)} to ${rf(at3)}`);
  g('13: during the minute, BIS 61 to 80 and propofol 4.0', has(m.mon, /^BIS 61 to 80, with the propofol estimate at 4\.0 µg\/ml\.$/) && range(R.bis).join() === '61,80' && R.ce.every((v) => v === 4.0));
  const next = Math.min(moves(ce, at3, 3.0), moves(rf, at3, rf(at3)));
  g('13: neither drug was changed again until 33 minutes', has(m.after, /Neither drug was changed again until 33 minutes/) && Math.floor(next / 60) === 33, `${Math.floor(next / 60)} min ${next % 60} s`);
  const beta0 = dB(col(R.t0), col(e) - 1, 13, 25), beta1 = dB(col(28 * 60), col(31 * 60), 13, 25), g0 = dB(col(R.t0), col(e) - 1, 25, 40), g1 = dB(col(28 * 60), col(31 * 60), 25, 40);
  g('13: the fast activity faded, with no further change in either drug', has(m.after, /the fast activity faded/) && beta0 - beta1 >= 4 && g0 - g1 >= 3 && next > 31 * 60, `13 to 25 Hz ${beta0.toFixed(1)} to ${beta1.toFixed(1)} dB, 25 to 40 Hz ${g0.toFixed(1)} to ${g1.toFixed(1)} dB`);
  const in60s = share(s0, s0 + 600, 60, 70);
  let first30s = -1; for (let s = s0; s < REF.bis.length; s++) if (bis(s) < 40) { first30s = s; break; }
  g('13: BIS mostly in the 60s for the first ten minutes, and in the 30s at 30 minutes', has(m.after, /his BIS, mostly in the 60s for the first ten minutes, reached the 30s at 30 minutes\./) && in60s > 0.5 && Math.round(first30s / 60) === 30 && bis(first30s) >= 30, `${(in60s * 100).toFixed(0)} per cent in the 60s; ${Math.floor(first30s / 60)} min ${first30s % 60} s`);
  g('13: the strip of what followed reaches past 30 minutes and stops before 33', m.to > first30s + 60 && m.to < 33 * 60);
}
// ---------------------------------------------------------------- 2. at 45 minutes
{
  const m = M.k4, R = REAL.k4, e = end('k4'), s0 = Math.floor(e);
  g('45: in surgery, which started at 31 minutes', has(m.say, /^A minute at 45 minutes\. Surgery started at 31 minutes\.$/) && Math.floor(REF.opstart / 60) === 31 && R.t0 > REF.opstart);
  const cMove = moves(ce, s0, 3.5), at3 = settles(ce, cMove, 3.0);
  g('45: nothing for four more minutes, then the propofol came down from 3.5 to 3.0 within two minutes', has(m.did, /^Nothing for four more minutes\. Then the propofol was lowered, its estimate coming down from 3\.5 to 3\.0 µg\/ml within two minutes/) && Math.abs(ce(s0) - 3.5) < 0.03 && Math.round((cMove - e) / 60) === 4 && at3 > 0 && at3 - cMove <= 120, `moved ${((cMove - e) / 60).toFixed(2)} min after, at 3.0 ${((at3 - cMove) / 60).toFixed(2)} min later`);
  const rStill = moves(rf, s0, rf(s0));
  g('45: the remifentanil was left as it was', has(m.did, /and the remifentanil was left as it was\./) && (rStill < 0 || rStill > m.to), `it next moved at ${Math.floor(rStill / 60)} min`);
  g('45: during the minute, BIS 33 to 39 and propofol 3.5', has(m.mon, /^BIS 33 to 39, with the propofol estimate at 3\.5 µg\/ml\.$/) && range(R.bis).join() === '33,39' && R.ce.every((v) => v === 3.5));
  const a0 = dB(col(R.t0), col(e) - 1, 8, 13), a1 = dB(col(cMove + 300), col(cMove + 600) - 1, 8, 13), d0 = dB(col(R.t0), col(e) - 1, 0, 4), d1 = dB(col(cMove + 300), col(cMove + 600) - 1, 0, 4);
  g('45: the slow waves and the alpha band stayed', has(m.after, /^The slow waves and the alpha band stayed/) && Math.abs(a0 - a1) <= 3 && Math.abs(d0 - d1) <= 3, `alpha ${a0.toFixed(1)} and ${a1.toFixed(1)} dB, 0 to 4 Hz ${d0.toFixed(1)} and ${d1.toFixed(1)} dB`);
  const before = share(s0, cMove, 30, 40), after = share(cMove + 300, cMove + 600, 40, 50);
  g('45: the BIS mostly in the 30s before the change, mostly in the 40s by ten minutes after it', has(m.after, /the BIS rose slowly: mostly in the 30s before the change, mostly in the 40s by ten minutes after it\./) && before > 0.5 && after > 0.5, `${(before * 100).toFixed(0)} and ${(after * 100).toFixed(0)} per cent`);
  g('45: the strip of what followed runs ten minutes past the change', m.to >= cMove + 600);
}
// ---------------------------------------------------------------- 3. at 62 minutes
{
  const m = M.k5, R = REAL.k5, e = end('k5'), s0 = Math.ceil(e);
  g('62: half an hour into surgery', has(m.say, /^A minute at 62 minutes, half an hour into surgery\.$/) && Math.abs((R.t0 - REF.opstart) / 60 - 30) <= 1);
  const next = Math.min(moves(ce, s0, ce(s0)), moves(rf, s0, rf(s0)));
  g('62: neither drug was changed for the next nine minutes', has(m.did, /^Nothing\. Neither drug was changed for the next nine minutes\.$/) && Math.floor((next - e) / 60) === 9, `${((next - e) / 60).toFixed(2)} min`);
  g('62: during the minute, BIS 41 to 50, propofol 3.0 and SR 0 throughout', has(m.mon, /^BIS 41 to 50, with the propofol estimate at 3\.0 µg\/ml and the monitor's SR at 0 throughout\.$/) && range(R.bis).join() === '41,50' && R.ce.every((v) => v === 3.0) && R.sr.every((v) => v === 0));
  // the event: a column far above its neighbours from 30 to 40 Hz, as gates8 finds it
  const top = (c) => { let s = 0; for (let y = 30; y < 40; y++) s += T.dsa[c * 40 + y]; return s / 10; };
  const stands = (c) => { const peak = Math.max(top(c - 1), top(c), top(c + 1)); const near = []; for (let d = 4; d <= 9; d++) near.push(top(c - d), top(Math.min(C.cols - 1, c + d))); near.sort((p, q) => p - q); return peak - near[6]; };
  // the event's own column is the brightest from 30 to 40 Hz within the minute; it spreads into the one before it
  let ev = -1, best = -1; for (let c = col(R.t0); c <= col(e); c++) if (stands(c) > 40 && top(c) > best) { best = top(c); ev = c; }
  // its return: the brightest column ten minutes on, give or take a minute, and it must stand out as the first did
  let back = -1, bb = -1; for (let c = ev + 55; c <= Math.min(C.cols - 2, ev + 67); c++) if (top(c) > bb) { bb = top(c); back = c; }
  if (back >= 0 && stands(back) <= 40) back = -1;
  const bands = [[0, 4], [8, 13], [13, 25]].map(([r0, r1]) => Math.abs(dB(ev - 6, ev - 2, r0, r1) - dB(ev + 1, ev + 5, r0, r1)));
  g('62: the event is in this minute, and the record either side of it is much the same', has(m.after, /the record before it and after it is much the same/) && ev >= 0 && bands.every((v) => v <= 3), `column ${ev}; differences ${bands.map((v) => v.toFixed(1)).join(', ')} dB`);
  g('62: the event returns every ten minutes, and came back at 72 minutes', has(m.after, /The jump and the flat stretch are the event that returns every ten minutes, most likely the monitor checking its sensor/) && has(m.after, /The event came back at 72 minutes\.$/) && Math.abs((back - ev) * C.colSecs - 610) <= 10 && Math.floor((C.t0 + back * C.colSecs) / 60) === 72, `back at column ${back}`);
  g('62: the strip of what followed takes in the event\'s return', m.to >= C.t0 + (back + 1) * C.colSecs);
}
// ---------------------------------------------------------------- 4. at 85 minutes
{
  const m = M.k6, R = REAL.k6, e = end('k6'), s0 = Math.floor(e);
  g('85: the last of the four', has(m.say, /^A minute at 85 minutes, the last of the four\.$/) && REPLAY[REPLAY.length - 1] === m);
  // minute by minute: the record carries one- and two-second drops of the estimate that are not the pump's
  const byMin = [0, 1, 2, 3, 4, 5].map((k) => ce(s0 + 60 * k)); const falls = byMin.every((v, k) => k === 0 || v < byMin[k - 1]);
  g('85: the propofol was already coming down, from 1.8 to 1.7 in this minute, and went on falling', has(m.did, /^The propofol was already coming down: its estimate fell from 1\.8 to 1\.7 µg\/ml during this minute and went on falling\./) && R.ce[0] === 1.8 && R.ce[R.ce.length - 1] === 1.7 && falls && ce(s0 + 300) < ce(s0) - 0.2, byMin.join(' > ') + ' µg/ml, a minute apart');
  const rMove = moves(rf, s0, rf(s0));
  g('85: the remifentanil followed at 87 minutes', has(m.did, /The remifentanil followed at 87 minutes\.$/) && Math.floor(rMove / 60) === 87 && rf(rMove) < rf(s0), `${Math.floor(rMove / 60)} min ${rMove % 60} s`);
  g('85: during the minute, BIS 48 to 62 as the estimate fell from 1.8 to 1.7', has(m.mon, /^BIS 48 to 62, as the propofol estimate fell from 1\.8 to 1\.7 µg\/ml\.$/) && range(R.bis).join() === '48,62');
  let up = -1; for (let s = s0; s < s0 + 600; s++) if (bis(s) >= 80) { up = s; break; }
  // the waking stretch is A real case's next one, two minutes on: its BIS, second by second, from the database
  const R7 = REAL.k7; let hi = 0; for (let s = R7.t0; s < R7.t0 + R7.n / FS; s++) if (bis(s) > hi) hi = bis(s);
  g('85: two minutes later he was waking, with the BIS in the mid 80s', has(m.after, /^Two minutes later he was waking: the alpha band faded, the trace became small and fast, and the BIS rose to the mid 80s\.$/) && Math.round((up - e) / 60) === 2 && hi >= 83 && hi <= 87 && Math.abs((REAL.k7.t0 - REAL.k6.t0) / 60 - 2) <= 0.25, `BIS 80 at ${((up - e) / 60).toFixed(2)} min after, highest ${hi}`);
  g('85: the strip of what followed runs to the end of the case', m.to === C.t0 + C.cols * C.colSecs);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
