// v31, part 5: spikes and seizures, and elements drawn as long as they say.
// Definitions are ACNS 2021 (Hirsch LJ et al. J Clin Neurophysiol 2021;38:1-29); sizes and the
// half-second interval were measured on the published forehead traces (Schultz 2012, Kreuzer 2014, Gibert 2012).
import { FS, STATES, COMBOS, TRANSIENTS, EPI, elementShape, makeEngine, measureTransient, discharge, setEpiAt, record, spectrum, caseState, sef } from './engine.mjs';

let pass = 0, fail = 0;
const g = (n, c, d) => { c ? (pass++, console.log(`  ok   ${n}  ${d ?? ''}`)) : (fail++, console.log(`  FAIL ${n}  ${d ?? ''}`)); };
const FX = 4096;
// one element as the engine draws it, at 4096 Hz, with no background
const shape = (k) => { const s = TRANSIENTS[k], n = Math.round(s.window * FX) + 1, v = new Float64Array(n);
  for (let i = 0; i < n; i++) v[i] = elementShape(s, i / FX) * s.amp; return v; };
// its span at 20% of peak, read straight off the samples: the whole element, or its largest excursion alone
const span = (v, lobe) => { let pk = 0, pi = 0; for (let i = 0; i < v.length; i++) if (Math.abs(v[i]) > pk) { pk = Math.abs(v[i]); pi = i; }
  const thr = 0.2 * pk; if (lobe) { const sg = Math.sign(v[pi]); let a = pi, b = pi; while (a > 0 && v[a - 1] * sg > thr) a--; while (b < v.length - 1 && v[b + 1] * sg > thr) b++; return (b - a) / FX; }
  let first = -1, last = -1; for (let i = 0; i < v.length; i++) if (Math.abs(v[i]) > thr) { if (first < 0) first = i; last = i; } return (last - first) / FX; };
const asApp = (k) => record({ state: 'quiet', age: 40, transient: { kind: k, period: 3.0 } }, 12, 0).subarray(8 * FS);   // the module's own setting: one every 3 s, 4 s on screen

console.log('\n== gate: an element is drawn as long as it declares ==');
{
  let worst = 0, worstApp = 0; const rows = [];
  for (const k of Object.keys(TRANSIENTS)) {
    const s = TRANSIENTS[k], lobe = !!s.measures;
    const drawn = span(shape(k), lobe), read = measureTransient(asApp(k), FS, lobe).dur;
    worst = Math.max(worst, Math.abs(drawn - s.dur) / s.dur); worstApp = Math.max(worstApp, Math.abs(read - s.dur) / Math.max(0.05 * s.dur, 0.004));
    rows.push(`${k} ${(drawn * 1000).toFixed(0)}/${(read * 1000).toFixed(0)}/${(s.dur * 1000).toFixed(0)}`);
  }
  g('every element spans what it declares, measured on the shape itself with no envelope (v30: 37 ms for a declared 140)', worst < 0.02, `drawn/read/declared ms: ${rows.join(', ')}`);
  g('and the readout beside the trace, at the app\'s 128 samples a second, gives the same figure to within 5% or half a sample', worstApp < 1, `worst ${(worstApp * 100).toFixed(0)}% of that allowance`);
  let step = 0; for (const k of Object.keys(TRANSIENTS)) { const v = shape(k); step = Math.max(step, Math.abs(v[0]), Math.abs(v[v.length - 1])); for (let i = 1; i < v.length; i++) step = Math.max(step, Math.abs(v[i] - v[i - 1]) - TRANSIENTS[k].amp * 0.02); }
  g('no element starts or stops with a step (v30: 7 uV at the end of the slow wave, 4 at the end of the K-complex)', step < 0.5, `largest jump at an end ${step.toFixed(2)} uV`);
  const sw = shape('slowWave'), kc = shape('kcomplex');
  g('the slow wave\'s figure is its down-state alone, and the whole wave is longer', span(sw, true) < 0.6 * span(sw, false), `down-state ${(span(sw, true) * 1000).toFixed(0)} ms of ${(span(sw, false) * 1000).toFixed(0)} ms`);
  g('the K-complex\'s figure is the whole of it, down and up', span(kc, false) > 2 * span(kc, true), `${(span(kc, false) * 1000).toFixed(0)} ms whole, ${(span(kc, true) * 1000).toFixed(0)} ms its first phase`);
}

console.log('\n== gate: the spike ==');
{
  const S = TRANSIENTS.spike, v = shape('spike'), w = span(v, true), m = measureTransient(asApp('spike'), FS, true);
  g('a spike lasts 20 to under 70 ms at its base (ACNS 2021)', w >= 0.02 && w < 0.07, `${(w * 1000).toFixed(0)} ms`);
  g('its size is within the 100 to 300 uV measured on the published traces, as the app samples it', m.amp >= 100 && m.amp <= 300, `${m.amp.toFixed(0)} uV at 128 Hz, ${S.amp} uV declared`);
  g('and stays under the 150 uV that the artefact module gives as past what cortex produces', S.amp < 150, `${S.amp} uV`);
  let pi = 0; for (let i = 0; i < v.length; i++) if (Math.abs(v[i]) > Math.abs(v[pi])) pi = i;
  const pk = Math.abs(v[pi]); let a = pi, b = pi; while (a > 0 && Math.abs(v[a]) > 0.5 * pk) a--; while (b < v.length - 1 && Math.abs(v[b]) > 0.5 * pk) b++;
  g('it is pointed and rises faster than it falls', (pi - a) < 0.8 * (b - pi), `half-height rise ${((pi - a) / FX * 1000).toFixed(0)} ms, fall ${((b - pi) / FX * 1000).toFixed(0)} ms`);
  // the slower wave after it: the largest excursion later than the spike
  let qi = -1; for (let i = pi + Math.round(w * FX); i < v.length; i++) if (Math.sign(v[i]) === Math.sign(v[pi]) && (qi < 0 || Math.abs(v[i]) > Math.abs(v[qi]))) qi = i;
  let c = qi, d = qi; while (c > 0 && Math.abs(v[c]) > 0.5 * Math.abs(v[qi]) && Math.sign(v[c]) === Math.sign(v[qi])) c--; while (d < v.length - 1 && Math.abs(v[d]) > 0.5 * Math.abs(v[qi])) d++;
  g('a slower, smaller wave follows it', (d - c) > 2 * (b - a) && Math.abs(v[qi]) > 0.2 * pk && Math.abs(v[qi]) < 0.6 * pk, `${((d - c) / FX * 1000).toFixed(0)} ms at half height, ${(Math.abs(v[qi]) / pk * 100).toFixed(0)}% of the spike`);
  const vx = span(shape('vertex'), false), kc = span(shape('kcomplex'), false);
  g('width tells the three apart: spike, vertex sharp wave (a sharp wave, 70 to 200 ms), K-complex', vx >= 0.07 && vx <= 0.2 && vx > 2 * w && kc > 5 * vx, `${(w * 1000).toFixed(0)}, ${(vx * 1000).toFixed(0)}, ${(kc * 1000).toFixed(0)} ms`);
}

// where the spikes are: peaks of the discharge alone, at 1024 Hz. A spike is told from the slower wave
// after it by its steep rise: at its peak it is at least 2.5 times what it was 25 ms earlier.
const peaks = (kind, t0, t1) => { const fx = 1024, out = [], d = (i) => -discharge(i / fx, { epi: kind }, 0), back = Math.round(0.025 * fx);
  for (let i = Math.round(t0 * fx) + 1; i < Math.round(t1 * fx) - 1; i++) { const x = d(i);
    if (x > 20 && x >= d(i - 1) && x > d(i + 1) && x >= 2.5 * Math.max(0, d(i - back))) out.push([i / fx, x]); }
  return out; };
const gaps = (p) => p.slice(1).map((x, i) => x[0] - p[i][0]);
const nearly = (gp) => gp.slice(1).filter((x, i) => Math.abs(x - gp[i]) / gp[i] < 0.5).length / (gp.length - 1);

console.log('\n== gate: spikes now and then ==');
{
  const p = peaks('sporadic', 0, 120), gp = gaps(p), mean = gp.reduce((a, b) => a + b, 0) / gp.length, sd = Math.sqrt(gp.reduce((a, b) => a + (b - mean) ** 2, 0) / gp.length);
  g('a few seconds apart', p.length >= 20 && p.length <= 32 && Math.min(...gp) > 0.5, `${p.length} in two minutes, closest ${Math.min(...gp).toFixed(1)} s`);
  g('at no fixed interval', sd / mean > 0.3, `intervals ${Math.min(...gp).toFixed(1)} to ${Math.max(...gp).toFixed(1)} s, sd/mean ${(sd / mean).toFixed(2)}`);
}

console.log('\n== gate: repeating spikes ==');
{
  const p = peaks('periodic', 0, 60), gp = gaps(p), mean = gp.reduce((a, b) => a + b, 0) / gp.length, sd = Math.sqrt(gp.reduce((a, b) => a + (b - mean) ** 2, 0) / gp.length);
  g('about every half second, as on the published forehead traces', Math.abs(mean - 0.5) < 0.02 && p.length >= 118, `${p.length} in a minute, mean interval ${(mean * 1000).toFixed(0)} ms`);
  g('nearly regular by the ACNS rule: most cycles within 50% of the one before, for six cycles and more', nearly(gp) > 0.5 && p.length >= 6, `${(nearly(gp) * 100).toFixed(0)}% of cycle pairs`);
  g('and not ruled: the interval and the size both vary', sd > 0.005 && Math.max(...p.map((x) => x[1])) / Math.min(...p.map((x) => x[1])) > 1.1, `interval sd ${(sd * 1000).toFixed(0)} ms, size ${Math.min(...p.map((x) => x[1])).toFixed(0)} to ${Math.max(...p.map((x) => x[1])).toFixed(0)} uV`);
  g('slower than 2.5 a second, so the count alone does not make it a seizure', p.length / 60 < 2.5, `${(p.length / 60).toFixed(2)} a second`);
  // a clear interval of plain record between one discharge and the next
  let quiet = 1e9; for (let k = 5; k < 25; k++) { let run = 0, best = 0; for (let i = Math.round(p[k][0] * 1024); i < Math.round(p[k + 1][0] * 1024); i++) { if (Math.abs(discharge(i / 1024, { epi: 'periodic' }, 0)) < 0.1 * TRANSIENTS.spike.amp) { run++; best = Math.max(best, run); } else run = 0; } quiet = Math.min(quiet, best / 1024); }
  g('with a clear gap between one and the next', quiet > 0.12, `at least ${(quiet * 1000).toFixed(0)} ms under a tenth of the spike`);
}

console.log('\n== gate: the seizure, drawn to the definition ==');
{
  const Z = EPI.seizure, t0 = Z.start, t1 = Z.start + Z.secs, p = peaks('seizure', 0, Z.cycle);
  g('it lasts 10 seconds or more', Z.secs >= 10 && p.length === Z.cycles, `${Z.secs.toFixed(1)} s, ${p.length} discharges`);
  let least = 1e9; for (let s = t0; s + 10 <= t1 + 1e-9; s += 0.25) least = Math.min(least, p.filter((x) => x[0] >= s && x[0] < s + 10).length);
  g('with more than 25 discharges in every 10 seconds of it: faster than 2.5 a second', least > 25, `fewest in any 10 s: ${least}`);
  const rate = (a, b) => p.filter((x) => x[0] >= a && x[0] < b).length / (b - a);
  const r = [rate(t0, t0 + 3), rate(t0 + (Z.secs - 3) / 2, t0 + (Z.secs + 3) / 2), rate(t1 - 3, t1)];
  g('and it evolves: the rate falls twice by 0.5 a second or more, each rate held for three cycles or more', r[0] - r[1] >= 0.5 && r[1] - r[2] >= 0.5 && r[2] * 3 >= 3, `${r.map((x) => x.toFixed(1)).join(' -> ')} a second`);
  // every discharge in it is still a spike by its width
  let wmin = 1e9, wmax = 0; for (const [tp, pk] of p) { let a = tp, b = tp; const thr = 0.2 * pk; while (-discharge(a - 1 / FX, { epi: 'seizure' }, 0) > thr) a -= 1 / FX; while (-discharge(b + 1 / FX, { epi: 'seizure' }, 0) > thr) b += 1 / FX; wmin = Math.min(wmin, b - a); wmax = Math.max(wmax, b - a); }
  g('every discharge in it is a spike by its width', wmin >= 0.02 && wmax < 0.07, `${(wmin * 1000).toFixed(0)} to ${(wmax * 1000).toFixed(0)} ms`);
  g('it starts small and grows', p[0][1] < 0.5 * Math.max(...p.map((x) => x[1])), `first ${p[0][1].toFixed(0)} uV, largest ${Math.max(...p.map((x) => x[1])).toFixed(0)} uV`);
  const a = record({ state: 'sevoflurane', age: 5, epi: 'seizure' }, Z.cycle, 0), b = record({ state: 'sevoflurane', age: 5 }, Z.cycle, 0);
  let off = 0; for (let i = 0; i < a.length; i++) { const t = i / FS; if ((t < t0 || t > t1 + 0.01) && a[i] !== b[i]) off++; }
  g('before and after it the record is the plain record, sample for sample', off === 0, `${off} samples differ outside it`);
  // on the spectrogram it is a ladder of bands (the rate and its multiples) that slides down together.
  // The spacing of the ladder is the rate: the spacing whose first four rungs carry the most power, in a 3 s column as the app draws it.
  const rung = (tc) => { const psd = spectrum(a.subarray(Math.round((tc - 1.5) * FS), Math.round((tc - 1.5) * FS) + 384)), at = (f) => { const x = f / (FS / 512), i = Math.floor(x); return psd[i] + (psd[i + 1] - psd[i]) * (x - i); };
    let bf = 0, bv = -1e9; for (let f0 = 2.2; f0 <= 6.0; f0 += 0.05) { let sc = 0; for (let k = 1; k <= 4; k++) sc += Math.log(at(k * f0)); if (sc > bv) { bv = sc; bf = f0; } } return bf; };
  const f = [rung(t0 + 2.5), rung(t0 + Z.secs / 2), rung(t1 - 2.5)];
  g('on the spectrogram its ladder of bands slides downward', f[0] - f[1] >= 0.5 && f[1] - f[2] >= 0.5, `spacing ${f.map((x) => x.toFixed(1)).join(' -> ')} Hz`);
  // its clock: the app starts it when the pattern is chosen, so the seizure begins eight seconds after the learner arrives
  setEpiAt(100.3); const late = peaks('seizure', 100.3, 100.3 + Z.cycle); setEpiAt(0);
  g('its clock can be started, and the seizure then begins eight seconds later', late.length === Z.cycles && Math.abs(late[0][0] - (100.3 + Z.start)) < 0.2 && peaks('seizure', 0, Z.cycle).length === Z.cycles, `first discharge ${(late[0][0] - 100.3).toFixed(1)} s after the clock starts`);
  g('it is labelled as drawn from the definition, and the two measured patterns as sourced', EPI.seizure.sourced === false && /definition/.test(EPI.seizure.note) && EPI.sporadic.sourced && EPI.periodic.sourced && Object.values(EPI).every((e) => e.note.length > 60 && e.title && e.label), '');
}

console.log('\n== gate: what the patterns do to the readouts ==');
{
  const cols = (cfg) => { const x = record(cfg, 72, 0), out = []; for (let e = 12 * FS; e <= x.length; e += FS / 4) out.push(sef(spectrum(x.subarray(e - 384, e)))); out.sort((p, q) => p - q); return out[out.length >> 1]; };
  const plain = cols({ state: 'sevoflurane', age: 5 }), per = cols({ state: 'sevoflurane', age: 5, epi: 'periodic' });
  g('repeating spikes lift SEF95 with the anaesthetic unchanged: about 14 against about 10 Hz, as the caption says', Math.abs(plain - 10) <= 0.7 && Math.abs(per - 14) <= 0.7, `${plain.toFixed(1)} -> ${per.toFixed(1)} Hz`);
}

console.log('\n== gate: nothing else moved ==');
{
  // fingerprints of 6 s of every state, combination and case keyframe, taken from the engine before this part
  const BEFORE = {"state:quiet":[250.0648,-7304.1771],"state:awake":[1998.7426,-34462.3976],"state:nrem2":[10381.7342,84106.5616],"state:rem":[3704.9981,-87928.0481],"state:propofol":[11298.5986,25865.4359],"state:sevoflurane":[10921.1161,12514.8906],"state:ketamine":[9890.2567,21838.5271],"state:dexmedetomidine":[6952.9404,-67061.4726],"combo:propofol+remifentanil":[11298.5986,25865.4359],"combo:propofol+ketamine":[9123.5303,4286.6024],"combo:propofol+dexmedetomidine":[7780.2689,-72881.3385],"combo:sevoflurane+n2o":[7834.2331,-27651.934],"case:0.05":[3198.2511,-32189.1125],"case:0.3":[12628.9812,31387.454],"case:0.6":[12651.8732,32698.653],"case:0.9":[4174.601,-22274.8664],"bsr":[5304.7478,15866.4966],"child":[13692.8619,27952.2837],"occipital":[3451.8139,-37014.4811],"art":[16989.0773,171161.3679]};
  const fp = (cfg, ch = 0) => { const s = record(cfg, 6, ch); let a = 0, b = 0; for (let i = 0; i < s.length; i++) { a += Math.abs(s[i]); b += s[i] * ((i % 97) + 1); } return [+a.toFixed(4), +b.toFixed(4)]; };
  const now = {};
  for (const k of Object.keys(STATES)) if (!STATES[k].play) now['state:' + k] = fp({ state: k, age: 40 });
  for (const k of Object.keys(COMBOS)) now['combo:' + k] = fp({ custom: COMBOS[k], age: 40 });
  for (const q of [0.05, 0.3, 0.6, 0.9]) now['case:' + q] = fp({ custom: caseState(q), age: 40 });
  now['bsr'] = fp({ state: 'propofol', age: 40, bsr: 0.5 }); now['child'] = fp({ state: 'sevoflurane', age: 5 }); now['occipital'] = fp({ state: 'awake', age: 40 }, 1);
  now['art'] = fp({ state: 'propofol', age: 40, art: { emg: 0.4, eye: 0.5, pop: 0.5, mains: 0.3 } });
  const moved = Object.keys(BEFORE).filter((k) => !now[k] || now[k][0] !== BEFORE[k][0] || now[k][1] !== BEFORE[k][1]);
  g('with no discharge asked for, every state, combination and case keyframe is sample for sample what it was; stage 2 sleep alone moved, because its K-complexes are now their declared length',
    moved.length === 1 && moved[0] === 'state:nrem2', `moved: ${moved.join(', ')} of ${Object.keys(BEFORE).length}`);
}

console.log(`\n${pass} spike and seizure gates pass, ${fail} fail\n`);
process.exit(fail ? 1 : 0);
