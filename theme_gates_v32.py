#!/usr/bin/env python3
"""Static gates for the two-theme build of Reading the EEG.

v31 edition. The comparisons that used to run against the v14 source as received
now run against v30, the version that was live when v31 was built, because five
of them had gone stale against v14 and were failing on the live page itself.
Every line of engine, curriculum and drill bank that v31 adds or changes is
declared below with its reason, and nothing undeclared may differ."""
import re, sys, hashlib

src    = open('/home/claude/src/app2.jsx').read()
before = open('/tmp/app_before.jsx').read()          # v30, the version live before this build
bld    = open('/home/claude/src/build_html.py').read()

fails = []
def gate(ok, name, detail=""):
    print(f"  {'PASS' if ok else 'FAIL'}  {name}{('  — ' + detail) if detail else ''}")
    if not ok: fails.append(name)

a = src.index('const THEMES = {')
b = src.index('const P = { name: "dark"', a)
def tokens(n):
    i = src.index(f'  {n}: {{', a)
    return dict(re.findall(r'(\w+): "(#[0-9A-Fa-f]{6})"', src[i:src.index('  },', i)]))

COL = re.compile(r'#[0-9A-Fa-f]{6}\b|rgba?\([0-9]')
loose = []
for i, line in enumerate(src.split('\n'), 1):
    off = sum(len(l) + 1 for l in src.split('\n')[:i - 1])
    if a <= off <= b: continue
    if COL.search(line): loose.append((i, line.strip()[:70]))
gate(not loose, "no colour literal outside the THEMES table", str(loose) if loose else "")

tk = {n: set(re.findall(r'^\s{4}(\w+):', src[src.index(f'  {n}: {{', a):src.index('  },', src.index(f'  {n}: {{', a))], re.M)) for n in ('dark','paper')}
gate(tk['dark'] == tk['paper'], "dark and paper declare identical token sets", str(tk['dark'] ^ tk['paper']) or "")
unused = [t for t in tk['dark'] - {'label','note','gridA'} if not re.search(r'P\.' + t + r'\b', src)]
gate(not unused, "every colour token is read somewhere", str(unused))

gate(not re.findall(r'^\s*P\s*=', src, re.M), "P is never reassigned")
gate('for (const k in THEMES[t]) P[k] = THEMES[t][k];' in src, "applyTheme mutates P in place")

eff = src[src.index('function Scope('): src.index('const rc = resolveCfg(cfg);')]
dep = re.search(r'\}, \[([^\]]*)\]\);\s*$', eff.strip())
gate(dep is not None and 'P' not in dep.group(1) and 'theme' not in dep.group(1),
     "Scope's animation effect does not depend on the theme (no remount, no lost spectrogram)",
     f"deps=[{dep.group(1) if dep else '?'}]")
gate('const se = rgbOf(P.specBg);' in eff and 'tint(P.accent, P.gridA)' in eff,
     "Scope reads the theme inside the draw loop, not at mount")
gate('theme: "dark"' in src and 'KEY_STORE = "eeg-programme:v9"' in src,
     "theme defaults to dark and the storage key is unchanged (no migration)")
gate(src.count('KEY_STORE') == before.count('KEY_STORE'),
     "KEY_STORE is referenced exactly as often as in v30")

seg = lambda t: t[t.index('const FS = 128;'): t.index('/* ---- analysis constants')]
# Every line of the engine that differs from the v14 received must be one of
# these, each with a reason. A gate that just counts differences drifts upward
# one change at a time; this one has to be edited deliberately.
import difflib
def _delta(a, b):
    """lines removed from a and lines added in b, by longest matching blocks"""
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    gone, new = [], []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag in ('replace', 'delete'): gone += a[i1:i2]
        if tag in ('replace', 'insert'): new += b[j1:j2]
    return [l for l in gone if l.strip()], [l for l in new if l.strip()]
DELIBERATE = [
    # (marker that the added or changed line must contain, why it is there)
    ('a state may carry a recorded signal in place of components', "the play hook's comment"),
    ('if (st.play) return st.play(t, ch) * (cfg.gain ?? 1);', 'a recording is played as it is, with no components, gate or artefact added'),
    ('// ---- a rhythm is a band, not a line ----------------------------------------', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// Each rhythm of a state is drawn as NB_K partials spread across its band, each', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// with a fixed frequency and phase of its own. Their sum waxes, wanes and wanders', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// as a recorded rhythm does; a single sine drew a ruled line. NB_GAIN sets the', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// size: the larger cycles reach the amplitude the state declares, as the sine', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ("// did on every cycle, so a state's peak-to-peak stays close to what it was.", 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('function partials(f, bw) {', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('const key = f * 1000 + bw;', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('const fk = [], ph = [], wk = [];', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('for (let k = 0; k < NB_K; k++) {', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// one partial in each slice of the band, placed at random inside its slice', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('const u = (k + hash(f * 31 + k * 7.3 + 575)) / NB_K * 2 - 1;', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('fk.push(Math.max(0.12, f + u * bw / 2));', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('ph.push(hash(f * 17 + k * 3.1 + 575) * 6.2832);', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('const v = Math.exp(-0.8 * u * u);', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('p = { fk, ph, wk: wk.map((v) => NB_GAIN * v / Math.sqrt(s)) };', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// how wide each band is drawn, in Hz', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('function bandWidth(f) { return f < 1.5 ? 1.1 : f < 4 ? 1.4 : f < 8 ? 2.2 : f < 13 ? 3.0 : f < 25 ? 5.0 : 5.0; }', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('function rhythm(f, t, shape, bw) {', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('const p = partials(f, bw);', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('for (let k = 0; k < NB_K; k++) {', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('const th = 2 * Math.PI * p.fk[k] * t + p.ph[k];', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ('// slow waves are not sinusoidal: second harmonic sharpens the down state', 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ("v += p.wk[k] * (shape === 'slow' ? Math.sin(th) + 0.3 * Math.sin(2 * th + 1.2) : Math.sin(th));", 'natural waves: a rhythm is drawn as a band of partials, so that it waxes and wanes as a recorded one does'),
    ("if (c.mode === 'sustained' || c.mode === 'antiphase') {", 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// a rhythm that stays fills its band', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('v += a * rhythm(c.f, t, c.shape, c.bw ?? bandWidth(c.f));', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// A run that comes and goes (a spindle, a gamma burst) stays one oscillator,', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// being too short to wander, and is scaled as the rhythms are. A spindle is', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// scaled a little further: the typical cycle of a slow wave is smaller than', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// the amplitude its power implies, and a spindle keeps its proportion to the', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// wave it rides on. The one-band demonstrations stay as they were: their', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// captions say one oscillator.', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ("const g = c.mode === 'waxing' ? a : c.mode === 'spindle' ? a * NB_GAIN * 0.85 : a * NB_GAIN;", 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ("v += c.shape === 'slow' ? g * (Math.sin(th) + 0.3 * Math.sin(2 * th + 1.2)) : g * Math.sin(th + c.f);", 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('let n1 = 0, n2 = 0, n3 = 0, n4 = 0, n5 = 0, n6 = 0; // background filter state', 'natural waves: three more filter stages hold the new background'),
    ('// the noise is scaled with the rhythms, so each state keeps the proportions it had;', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('// the isolated element and the one-band demonstrations (bg 0) are drawn as before', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('v += (n1 + n2 + n3) * st.noise * 2.3 * (st.bg === 0 ? 1 : NB_GAIN);', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('// The broadband activity that fills a recorded spectrogram between its bands:', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('// white noise through three one-pole stages, level to about 8 Hz and falling', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('// above, which is the shape measured on the VitalDB recordings from 3 to 40 Hz.', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('// A state sets how much of it there is (bg, 1 under a general anaesthetic) and', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('// it shrinks with age as the slow waves do.', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('n4 = 0.5 * n4 + (1 - 0.5) * w;', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('n5 = 0.5 * n5 + (1 - 0.5) * n4;', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('n6 = 0.5 * n6 + (1 - 0.5) * n5;', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('v += 20 * n6 * (st.bg ?? 1) * aS;', 'natural waves: the broadband fill between the bands, shaped and sized from the VitalDB recordings; the noise is scaled with the rhythms'),
    ('b.noise = 0.45; b.bg = 0;', 'natural waves: the one-band demonstrations keep their v30 background (bg 0)'),
    ('noise: 1.9, bg: 0.15, ageAlpha: false, ageSlow: false,', 'natural waves: how much fill the awake state carries'),
    ('noise: 2.2, bg: 0.08, kcomplex: true,', 'natural waves: how much fill stage 2 sleep carries'),
    ('noise: 2.0, bg: 0.08, ageAlpha: true, ageSlow: true,', 'natural waves: how much fill dexmedetomidine carries'),
    ('bg: 0.15 + (1 - 0.15) * m("slow") / 32,', 'natural waves: along the case the fill grows with the slow waves, from the awake level to the anaesthetised one'),
    ('// Burst timing. Time is cut into 64 s blocks of 16 cycles whose lengths differ, as', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('// the intervals between recorded bursts do, and which still average 4 s.', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('const _bsBlock = new Map();', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('let c = _bsBlock.get(b);', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('for (let k = 0; k < 16; k++) { const L = 0.6 + 0.8 * hash(b * 16.7 + k * 3.3 + 187); len.push(L); sum += L; }', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('c = { t0: [], len: len.map((L) => L * 64 / sum) };', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('for (let k = 0; k < 16; k++) { c.t0.push(t); t += c.len[k]; }', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('if (_bsBlock.size > 64) _bsBlock.clear();', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('// Each cycle holds one burst, placed anywhere in it. The suppressed share of a', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('// cycle varies evenly about bsr, so over many cycles it is bsr.', 'natural waves: bursts at uneven intervals: the cycle lengths of one 64 s block'),
    ('const b = Math.floor(t / 64), c = bsCycles(b), tb = t - b * 64;', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('while (k < 15 && tb >= c.t0[k + 1]) k++;', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('let burst = L * (1 - bsr - Math.min(bsr, 1 - bsr) * 0.25 * (2 * hash(b * 5.1 + k * 9.7 + 187) - 1));', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('// The readout counts half-second pieces, and a piece that straddles the edge of a', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('// burst counts as burst. Each burst is drawn that much short, so the measured', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('// ratio lands close to the ratio set, as it did before.', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('burst -= Math.min(0.28, 0.3 * burst);', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('const u = tb - (c.t0[k] + (L - burst) * 0.25 * hash(b * 2.3 + k * 4.1 + 187));', "natural waves: each cycle's burst is placed and sized unevenly, and drawn short by what the half-second readout loses at its edges"),
    ('// Muscle is broadband. 64 partials at uneven spacings from 20 to 58 Hz fill the', 'natural waves: muscle is drawn as 64 unevenly spaced partials, which fill the top of the spectrogram where nine drew ruled lines'),
    ('// top of the spectrogram; nine at even spacings drew nine ruled lines across it.', 'natural waves: muscle is drawn as 64 unevenly spaced partials, which fill the top of the spectrogram where nine drew ruled lines'),
    ('for (let k = 0; k < 64; k++) {', 'natural waves: muscle is drawn as 64 unevenly spaced partials, which fill the top of the spectrogram where nine drew ruled lines'),
    ('e += Math.sin(2 * Math.PI * EMG_F[k] * t + EMG_P[k]) / Math.sqrt(64);', 'natural waves: muscle is drawn as 64 unevenly spaced partials, which fill the top of the spectrogram where nine drew ruled lines'),
    ('const EMG_F = [], EMG_P = [];', 'natural waves: the frequencies and phases of the muscle partials, computed once'),
    ('for (let k = 0; k < 64; k++) { EMG_F.push(20 + (k + hash(k * 5.3 + 2)) * 38 / 64); EMG_P.push(hash(k * 17) * 6.283); }', 'natural waves: the frequencies and phases of the muscle partials, computed once'),
    ('// scaled with the rhythms, so muscle keeps the share of the record it had', 'natural waves: muscle is scaled with the rhythms, so it keeps the share of the record it had'),
    ('v += e * 46 * NB_GAIN * art.emg * burst * front;', 'natural waves: muscle is scaled with the rhythms, so it keeps the share of the record it had'),
    ('{ f: 10.2, amp: 13, topo: "front", mode: "sustained", band: "alpha", bw: 2.0 },', 'natural waves: propofol with dexmedetomidine: a narrower alpha and less fill, so the broken stripe is not lost beside the solid one'),
    ('noise: 2.0, bg: 0.35, ageAlpha: true, ageSlow: true,', 'natural waves: propofol with dexmedetomidine: a narrower alpha and less fill, so the broken stripe is not lost beside the solid one'),
    ('const th = 2 * Math.PI * c.f * t;', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('// slow waves are not sinusoidal: second harmonic sharpens the down state', 'natural waves: a sustained rhythm fills its band; a short run and the one-band demonstrations stay single oscillators'),
    ('label: "Spike", dur: 0.05, amp: 140, topo: "flat", sourced: true, measures: "width", epi: true,', 'spikes and seizures: a spike as a named element: one pointed wave under 70 ms at its base with a slower wave after it (ACNS 2021); width and size as measured on the published forehead traces'),
    ('note: "One pointed wave that stands out from the record around it and lasts under 70 ms at its base. A slower wave often follows it. Width is the criterion: from 70 to 200 ms the same shape is called a sharp wave (ACNS 2021).",', 'spikes and seizures: a spike as a named element: one pointed wave under 70 ms at its base with a slower wave after it (ACNS 2021); width and size as measured on the published forehead traces'),
    ('f: (u) => -peak(u, 0.18, 0.048, 0.072) + 0.15 * gauss(u, 0.33, 0.05) - 0.38 * gauss(u, 0.62, 0.165),', 'spikes and seizures: a spike as a named element: one pointed wave under 70 ms at its base with a slower wave after it (ACNS 2021); width and size as measured on the published forehead traces'),
    ('// a pointed peak, steeper on the way up than on the way down', 'spikes and seizures: a spike as a named element: one pointed wave under 70 ms at its base with a slower wave after it (ACNS 2021); width and size as measured on the published forehead traces'),
    ('const peak = (u, c, wl, wr) => Math.exp(-Math.pow(Math.abs(u - c) / (u < c ? wl : wr), 1.4));', 'spikes and seizures: a spike as a named element: one pointed wave under 70 ms at its base with a slower wave after it (ACNS 2021); width and size as measured on the published forehead traces'),
    ('const m = measureTransient(v, FSX, !!spec.measures);', "spikes and seizures: an element whose caption gives one excursion (a slow wave's down-state, a spike's width) is sized by that excursion"),
    ('// v31: the span is read on the signal itself. The envelope only joins the phases of', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('// one element (a K-complex goes down and then up); it reaches 0.05 s past each end,', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('// and counting that reach made every element 0.1 s shorter on screen than it declared.', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ("// With `lobe` set, only the largest single excursion is measured: a slow wave's", 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('// down-state, or a spike without the slower wave that follows it.', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('function measureTransient(sig, fs = FS, lobe = false) {', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('for (let i = 0; i < n; i++) { const m = Math.abs(sig[i]); if (m > pk) { pk = m; pi = i; } }', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('const sg = Math.sign(sig[pi]);', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('while (a > 0 && sig[a - 1] * sg > thr) a--;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('while (b < n - 1 && sig[b + 1] * sg > thr) b++;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('while (lo > 0 && env[lo] > thr) lo--;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('while (hi < n - 1 && env[hi] > thr) hi++;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('a = lo; while (a < pi && Math.abs(sig[a]) <= thr) a++;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('b = hi; while (b > pi && Math.abs(sig[b]) <= thr) b--;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('// the two ends, placed between samples where the signal crosses the threshold', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('const cross = (i, j) => { const x = Math.abs(sig[i]), y = Math.abs(sig[j]); return x === y ? 0 : (x - thr) / (x - y); };', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('const x0 = a > 0 ? a - cross(a, a - 1) : a;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('const x1 = b < n - 1 ? b + cross(b, b + 1) : b;', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('return { amp: pk, dur: (x1 - x0) / fs, peakAt: pi / fs };', 'spikes and seizures: an element is measured on the signal itself; the envelope only joins its phases. Before, the envelope added 0.1 s, so every element was drawn that much shorter than it declared'),
    ('/* ==========================================================================', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('v31: epileptiform discharges on a running record (cfg.epi).', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('Three patterns, after the grouping of Chao 2023 (Br J Anaesth 130:e18):', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('single discharges, repeating discharges, and a seizure. The spike is the', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('element above. Its width and size, and the half-second interval of the', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('repeating pattern, were measured on published forehead traces (Schultz 2012,', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('Kreuzer 2014, Gibert 2012). The seizure is drawn to the ACNS 2021 definition', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('(Hirsch 2021): discharges faster than 2.5 a second for at least 10 s, here', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('also slowing by more than two steps of 0.5 Hz. No recording was copied.', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('========================================================================== */', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('sporadic: { label: "Now and then", title: "spikes now and then", every: 4.6, sourced: true,', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('note: "Single spikes at no fixed interval, a few seconds apart, on a sevoflurane record." },', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('periodic: { label: "Repeating", title: "repeating spikes", every: 0.5, sourced: true,', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('note: "The same spike at a nearly even interval, about two a second, with a gap of plain record between one and the next." },', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('seizure: { label: "Seizure", title: "seizure", cycle: 36, start: 8, cycles: 56, f0: 5.2, f1: 2.7, sourced: false,', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('note: "Spikes that start fast and small, then slow and grow over about 14 seconds, and stop. Drawn from the published definition of a seizure on the EEG. No recording was copied." },', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('EPI.seizure.secs = EPI.seizure.cycles / ((EPI.seizure.f0 + EPI.seizure.f1) / 2);', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// The seizure comes round every 36 s. Its clock starts when the pattern is chosen (the', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// app sets it), so a learner who arrives sees it begin eight seconds later. 0 elsewhere.', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('function setEpiAt(t) { epiAt = t; }', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('function discharge(t, cfg, ch) {', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('if (!kind || !EPI[kind]) return 0;', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const S = TRANSIENTS.spike;', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ("if (kind === 'sporadic') {", 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// one spike in each stretch of 4.6 s, placed anywhere inside it', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const p = EPI.sporadic.every, idx = Math.floor(t / p);', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('return transientAt(S, t - (idx * p + hash(idx * 3.7 + 11) * (p - 0.6)), ch, 0.8 + 0.25 * hash(idx * 7.3 + 2));', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ("if (kind === 'periodic') {", 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// nearly regular: each one up to 40 ms late, and a little larger or smaller than the last', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const p = EPI.periodic.every, idx = Math.floor(t / p);', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('for (const k of [idx - 1, idx]) v += transientAt(S, t - (k * p + 0.04 * hash(k * 5.9 + 4)), ch, 0.8 + 0.25 * hash(k * 2.3 + 8));', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// seizure: one every 36 s from its clock. Frequency falls evenly from f0 to f1, so the count of', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// discharges is the area under that line; each discharge fills its own cycle, with', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('// no gap before the next, and the first five seconds grow.', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const z = EPI.seizure, tau = ((((t - epiAt) % z.cycle) + z.cycle) % z.cycle) - z.start;', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('if (tau < 0 || tau >= z.secs) return 0;', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const ph = z.f0 * tau + (z.f1 - z.f0) * tau * tau / (2 * z.secs);', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const k = Math.floor(ph), u = ph - k;', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('const grow = 0.35 + 0.65 * Math.min(1, tau / 5);', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('return S.f(u) * S.amp * grow * (0.9 + 0.15 * hash(k * 4.3 + 6)) * chGain(S.topo, ch);', 'spikes and seizures: spikes on a running record: now and then, repeating at an even interval, and as a seizure drawn to the ACNS 2021 definition'),
    ('v += transient(t, cfg, ch) + stateTransient(t, st, ch) + discharge(t, cfg, ch);', 'spikes and seizures: the discharges are added to the record with the other named elements'),
    ('// placed by its sharp phase, 0.3153 s into the slot as it was when the element was 0.1 s shorter', 'spikes and seizures: a K-complex in stage 2 sleep is placed by its sharp phase, which falls where it did before the element was lengthened, so the figures quoted from that record hold'),
    ('const at = idx * 7.0 + hash(idx * 2.9) * 4.5 + 0.3153;', 'spikes and seizures: a K-complex in stage 2 sleep is placed by its sharp phase, which falls where it did before the element was lengthened, so the figures quoted from that record hold'),
    ('return transientAt(K, t - (at - 0.26 * K.window), ch, 0.60);', 'spikes and seizures: a K-complex in stage 2 sleep is placed by its sharp phase, which falls where it did before the element was lengthened, so the figures quoted from that record hold'),
    ('v[i] = elementShape(spec, i / FSX - pad) * spec.amp;', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('return elementShape(spec, dt) * spec.amp * scale * chGain(spec.topo, ch);', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('// The shape of an element at time dt into its window. Its two ends are eased to zero over', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('// the first and last twentieth of the window, so no element starts or stops with a step.', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('function elementShape(spec, dt) {', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('const u = dt / spec.window;', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('if (u < 0 || u > 1) return 0;', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('const e = Math.min(1, u / 0.05, (1 - u) / 0.05);', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('const raw = spec.osc ? Math.sin(2 * Math.PI * spec.osc * dt) * spec.env(u) : spec.f(u);', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('return raw * e * e * (3 - 2 * e);', "spikes and seizures: an element's two ends are eased to zero, so none starts or stops with a step (the slow wave stopped with one of 7 uV, the K-complex 4, the spindle 2)"),
    ('if (pk < 8) return { amp: 0, dur: 0, peakAt: 0, from: 0, to: 0 };', 'measurements on the trace: measuring an element also reports where its two ends lie, so that the width can be drawn on the trace under the element it was read from'),
    ('// `from` and `to` are the two ends in seconds from the first sample', 'measurements on the trace: measuring an element also reports where its two ends lie, so that the width can be drawn on the trace under the element it was read from'),
    ('return { amp: pk, dur: (x1 - x0) / fs, peakAt: pi / fs, from: x0 / fs, to: x1 / fs };', 'measurements on the trace: measuring an element also reports where its two ends lie, so that the width can be drawn on the trace under the element it was read from'),
    ('// When the newest element that is whole at time t began. An element is measured once,', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('// when all of it is on the record, and its width is drawn on the trace from here.', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('// It holds for an element shorter than 0.7 of its period, as every one here is.', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('function elementStart(t, cfg) {', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('const spec = cfg.transient && TRANSIENTS[cfg.transient.kind];', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('const period = cfg.transient.period ?? 3.0;', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('let k = Math.floor(t / period);', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('if (k * period + period * 0.3 + spec.window > t) k--;', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('return k * period + period * 0.3;            // worked out the same way each time, so one element has one answer', 'measurements on the trace: when the newest whole element began: an element is measured once, when all of it is on the record'),
    ('// v31: the stretches a reader would call suppressed. A sample belongs to one when some half', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('// second holding it stays within 5 uV, the criterion the ratio above counts in pieces. The', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('// stretches are written to `out` as pairs of sample numbers, first and last, from sample i0', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('// on, and the count is returned. Nothing is allocated once the scratch is long enough.', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('let _spanQ = new Int32Array(0);', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('function suppressedSpans(sig, out, i0 = 0, fs = FS) {', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('const w = Math.round(0.5 * fs), n = sig.length;', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('if (_spanQ.length < 2 * n) _spanQ = new Int32Array(2 * n);', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('const q = _spanQ;                          // the running maximum in q[0..n), the minimum in q[n..2n)', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('let xh = 0, xt = 0, nh = 0, nt = 0, count = 0, end = -2;', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('for (let i = i0; i < n; i++) {', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('while (xt > xh && sig[q[xt - 1]] <= sig[i]) xt--;', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('while (nt > nh && sig[q[n + nt - 1]] >= sig[i]) nt--;', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('const a = i - w + 1;                     // the half second that ends at sample i begins here', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('while (q[n + nh] < a) nh++;', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('if (sig[q[xh]] - sig[q[n + nh]] >= 5) continue;', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('if (count && a <= end + 1) out[2 * count - 1] = i;          // it joins the stretch before it', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('else if (2 * count + 1 < out.length) { out[2 * count] = a; out[2 * count + 1] = i; count++; }', 'measurements on the trace: the stretches of a record that stay within 5 uV for half a second or more, the criterion the suppression ratio counts in pieces, so that each can be marked on the trace'),
    ('const env = envelope(sig, fs);', 'spikes and seizures: the envelope is taken only where an element has several phases to join'),
]
ENGINE_REMOVED = 40
_gone, _new = _delta(seg(before).split('\n'), seg(src).split('\n'))
ENGINE_EXACT = ['_bsBlock.set(b, c);', '_nb.set(key, p);', 'const EPI = {', 'const L = c.len[k];', 'const NB_GAIN = 0.76;', 'const NB_K = 16;', 'const _nb = new Map();', 'const kind = cfg.epi;', 'const len = [];', 'const n = sig.length;', 'else break;', 'end = i;', 'function bsCycles(b) {', 'if (!spec) return NaN;', 'if (a < i0) continue;', 'if (c) return c;', 'if (lobe) {', 'if (p) return p;', 'let epiAt = 0;', 'let k = 0;', 'let lo = pi, hi = pi;', 'let p = _nb.get(key);', 'let s = 0;', 'let sum = 0;', 'let t = 0;', 'let v = 0;', 'noise: 0.35, bg: 0,', 'noise: 5.2, bg: 0.1,', 'q[n + nt++] = i;', 'q[xt++] = i;', 'return c;', 'return count;', 'return p;', 'return v;', 'spike: {', 'while (q[xh] < a) xh++;', 'wk.push(v); s += v * v;', '}', '} else {', '},', '};']
_un = [l.strip()[:70] for l in _new if l.strip() not in ENGINE_EXACT and not any(m in l for m, _ in DELIBERATE)]
gate(not _un, f"all {len(_new)} engine lines added or changed since v30 are declared", str(_un[:3]) if _un else "")
gate(len(_gone) == ENGINE_REMOVED, f"exactly {ENGINE_REMOVED} engine line(s) of v30 were replaced or removed", f"{len(_gone)} gone: {[l.strip()[:50] for l in _gone[:3]]}")
# Until engine.mjs was uploaded this could only be asserted indirectly, by
# hashing the app's engine block before and after. Now it can be checked against
# the reference it is supposed to be extracted from.
try:
    eng = open('/home/claude/src/engine.mjs').read()
    def _blk(t):
        return t[t.index('const FS = 128;'): t.index('for (const k of Object.keys(BAND_DEMO))')]
    def _norm(t):
        t = t.replace('export ', '')
        t = t.replace("  return {\n    // returns uV sample at time t (s) for channel ch (0 frontal, 1 occipital)\n    sample(t, cfg, ch) {",
                      "  // returns uV sample at time t (s) for channel ch (0 frontal, 1 occipital)\n  return function sample(t, cfg, ch) {")
        t = t.replace("      return v * (cfg.gain ?? 1);\n    },\n  };\n}", "      return v * (cfg.gain ?? 1);\n  };\n}")
        t = t.replace('function sef(', 'function sefBand(')
        k = t.find('function record(cfg, secs, ch = 0, seed = 3) {')
        if k >= 0: t = t[:k] + t[t.index('\n}\n', k) + 3:]
        return [l.rstrip() for l in t.split('\n') if l.strip()]
    _a, _b = _norm(_blk(eng)), _norm(_blk(src))
    gate(_a == _b, "app engine block matches engine.mjs line for line",
         "identical" if _a == _b else f"{sum(1 for x, y in zip(_a, _b) if x != y)} line(s) differ")
except FileNotFoundError:
    gate(False, "engine.mjs present for comparison", "not in the container")

# The curriculum proper must not move. The drill bank is allowed to GROW, but
# only by appending — prog.drill.box is keyed by index, so inserting would shift
# every stored box for every existing reader.
# Same discipline as the engine block: the curriculum may change, but every
# changed line must be declared with a reason, and the count is fixed. A plain
# hash would have to be re-baselined on every edit, which teaches nobody
# anything; a bare count drifts upward one change at a time.
CURRICULUM_DELTAS = [
    ('Mains shows on the trace as a fast, even ripple', 'module 05 point 4: mains is found on the trace, because the spectrogram stops at 40 Hz'),
    ('Alpha at about 7 per cent of maintenance', "the case, incision: the figure is measured off the drawing, and the new drawing measures 7 per cent where v30's measured 3"),
    ('n: "15", id: "real"', 'module 15, Real records: header'),
    ('codes: ["CI1", "CI2"]', 'module 15: the two clinical-immersion outcomes'),
    ('aim: "See the signatures you have learned in recordings from real patients', 'module 15: aim'),
    ('prompt: "Ask the group: which of these recordings would you have', 'module 15: teaching prompt'),
    ('n: "16", id: "spikes", title: "Spikes and seizures", mins: 9,', 'module 16, Spikes and seizures: n'),
    ('codes: ["RW11", "AC7"],', 'module 16, Spikes and seizures: codes'),
    ('aim: "Recognise a spike, repeating spikes and a seizure on a drawn record, and know what a foreh', 'module 16, Spikes and seizures: aim'),
    ('{ t: "A spike is one pointed wave that stands out from the record around it. It lasts under 70 m', 'module 16, Spikes and seizures: point 1'),
    ('{ t: "Width separates a spike from the elements in Wave morphology and nomenclature. The vertex ', 'module 16, Spikes and seizures: point 2'),
    ('{ t: "The published examples come from children breathing sevoflurane for induction, recorded fr', 'module 16, Spikes and seizures: point 3'),
    ('{ t: "Repeating spikes come at a nearly even interval, with plain record between one and the nex', 'module 16, Spikes and seizures: point 4'),
    ('{ t: "A spike holds every frequency at once. Repeating spikes therefore brighten the whole spect', 'module 16, Spikes and seizures: point 5'),
    ('{ t: "A seizure on the EEG has a definition with numbers in it: discharges averaging more than 2', 'module 16, Spikes and seizures: point 6'),
    ('{ t: "Evolving means a steady change in rate, shape or place. This seizure evolves in rate: its ', 'module 16, Spikes and seizures: point 7'),
    ('{ t: "These patterns are common in children under sevoflurane and seizures are rare. A review of', 'module 16, Spikes and seizures: point 8'),
    ('{ t: "They are seen more often at high concentrations. In a meta-analysis of 11 studies and 448 ', 'module 16, Spikes and seizures: point 9'),
    ('{ t: "Usually nothing shows on the child. In one study of 70 children induced with 8 per cent se', 'module 16, Spikes and seizures: point 10'),
    ('{ t: "Burst suppression also comes and goes on a quieter record, so it can be taken for repeatin', 'module 16, Spikes and seizures: point 11'),
    ('{ t: "With one or two channels, electrode artefact is hard to separate from true spikes. A pop j', 'module 16, Spikes and seizures: point 12'),
    ('{ t: "A forehead strip samples a small part of the head, so it can miss spikes elsewhere and can', 'module 16, Spikes and seizures: point 13'),
    ('prompt: "Ask the group: thin points appear on the trace, two a second, during a sevoflurane indu', 'module 16, Spikes and seizures: prompt'),
    ('{ t: "Status epilepticus on the EEG is seizure activity that carries on. The definition asks for', 'module 16, Spikes and seizures: status epilepticus, point 1 of 2'),
    ('{ t: "With no convulsion to see, a seizure or status epilepticus is called non-convulsive, and i', 'module 16, Spikes and seizures: status epilepticus, point 2 of 2'),
    ('n: "16", id: "spikes", title: "Spikes and seizures", mins: 10,', 'module 16: two more points, so ten minutes'),
    ('No anaesthetised adult cortex does that.', 'module 05 point 6: the 150 uV line now says adult cortex, because children under sevoflurane exceed it'),
    ('{ t: "Apart from the three real artefacts in What is not the brain, everything before this module was drawn. These are recordings from real patients in an open research database, and each one is a short stretch that repeats.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "This is a woman of 20 on propofol. BIS and SR under the picture are the monitor\'s own figures, recorded with the trace, and the switch shows the drawn version of the same state." },', 'module 15, Real records: point 1'),
    ('{ t: "Her propofol is steady at 3.0 µg/ml at the effect site. The slow waves along the bottom and the alpha band near 11 Hz are the two things the drawings taught you to find, and both are here.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "Watch the alpha band thicken and thin from second to second. Then use the switch: the drawn band does the same, with less activity around it." },', 'module 15, Real records: point 2'),
    ('{ t: "This woman is 73 and her propofol is steady at 2.7 µg/ml. Her monitor reads a BIS near 42, close to the last patient, yet her alpha band is faint and her whole record is smaller.", r: "vitaldb", cfg: { rec: "c2038", real: true, state: "propofol", age: 73, scale: 300 }, ctrl: "real", look: "The slow waves are still there, and the alpha band that was clear at 20 is hard to find at 73. Age changes the picture covered this with drawings." },', 'module 15, Real records: point 3'),
    ('{ t: "This man of 40 is on sevoflurane at an end-tidal 1.8 per cent. The slow waves and the alpha band are here again, and the space between them holds more activity than it did on propofol.", r: "vitaldb", cfg: { rec: "c5918", real: true, state: "sevoflurane", age: 40, scale: 300 }, ctrl: "real", look: "Look between 4 and 8 Hz. This is the theta that the drawn sevoflurane shows as a stripe, and on a real record it is a faint fill." },', 'module 15, Real records: point 4'),
    ('{ t: "This woman of 29 is also on sevoflurane, at an end-tidal 2.0 per cent. Her picture is close to the propofol recordings, because the two drugs share the slow waves and the alpha band.", r: "vitaldb", cfg: { rec: "c2182", real: true, state: "sevoflurane", age: 29, scale: 300 }, ctrl: "real", look: "Read the depth from the picture and take the name of the drug from the anaesthetic machine. On these recordings the two drugs are hard to tell apart." },', 'module 15, Real records: point 5'),
    ('{ t: "This man of 76 is in burst suppression on propofol at 3.0 µg/ml. Bursts of activity alternate with flat stretches, and the monitor\'s suppression ratio, SR, stays near 57, so more than half of the last minute was flat.", r: "vitaldb", cfg: { rec: "c2949", real: true, state: "propofol", age: 76, bsr: 0.55 }, ctrl: "real", look: "On the spectrogram each flat stretch is a dark gap between columns of colour. The drawn version has shorter bursts and shorter gaps, so its gaps show less." },', 'module 15, Real records: point 6'),
    ('{ t: "This man of 68 is in burst suppression with his propofol near 1.7 µg/ml. That is about half the level the first patient had, and she showed no suppression at all.", r: "vitaldb", cfg: { rec: "c818", real: true, state: "propofol", age: 68, bsr: 0.4 }, ctrl: "real", look: "His monitor reads SR near 39 and BIS near 26. A low figure on the pump does not rule out a deep picture." },', 'module 15, Real records: point 7'),
    ('{ t: "Burst suppression happens on sevoflurane too. This man of 71 has an end-tidal of 2.9 per cent, and his suppression ratio moves between 33 and 64 over this stretch.", r: "vitaldb", cfg: { rec: "c2601", real: true, state: "sevoflurane", age: 71, bsr: 0.5 }, ctrl: "real", look: "The pattern matches the propofol recordings. Burst suppression does not tell you which drug caused it." },', 'module 15, Real records: point 8'),
    ('{ t: "Real records are less tidy than drawings: amplitude differs from patient to patient and more activity fills the space between the bands. The slow waves, the alpha band and the flat stretches are still the things you learned to find.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "This module has no awake or induction recording. A real case, start to finish has both." },', 'module 15, Real records: point 9'),
    ('n: "17", id: "realcase", title: "A real case, start to finish", mins: 9,', 'module 17, A real case, start to finish: n'),
    ('codes: ["CI1", "CI2", "RW7"],', 'module 17, A real case, start to finish: codes'),
    ('aim: "Follow one real patient from before induction to after waking, with the monitor\'s BIS and ', 'module 17, A real case, start to finish: aim'),
    ('{ t: "This module follows one man of 38 through one anaesthetic, from the minutes before induction to the minutes after he wakes. He had an operation on his chest under propofol and remifentanil, and his recording comes from the same open database as Real records.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The ribbon over the trace is his whole recording, from minute 2 on the left to minute 93 on the right, and the white mark shows where the stretch on screen comes from. The larger strip adds the monitor\'s BIS, with 40 to 60 shaded, and the pump\'s estimate of propofol at the effect site. Its two arrows step through eight moments of the case." },', 'module 17, A real case, start to finish: point 1'),
    ('{ t: "Seven minutes into the recording he is awake and no propofol has been given. The monitor reads a BIS of 92 to 98, and the trace swings by several hundred microvolts every second or two.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The swings have the size and shape of blinks and eye movement, the artefact drawn in What is not the brain. They fill the bottom of the spectrogram with a strong slow band, which in this awake man comes from his eyes. They also pull the spectral edge under the picture down to about 5 Hz." },', 'module 17, A real case, start to finish: point 2'),
    ('{ t: "Propofol starts at about nine and a half minutes, and this stretch is the 74 seconds that follow. The pump\'s estimate climbs from 0.6 to 3.9 µg/ml and the BIS falls from 97 to 45.", r: "vitaldb", cfg: { rec: "k2", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "For about the first 15 seconds little changes. Then activity grows between 4 and 25 Hz, and the slow waves build along the bottom after it. When the stretch ends it starts again, and a line across the trace and the spectrogram marks the place." },', 'module 17, A real case, start to finish: point 3'),
    ('{ t: "At 13 minutes the pump\'s estimate is steady at 4.0 µg/ml, and the monitor still reads a BIS between 61 and 80. A broad band of activity runs from alpha up into beta, and the slow waves are small.", r: "vitaldb", cfg: { rec: "k3", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The effect-site figure is a calculation from a model of an average patient. The picture is this patient\'s own, and his BIS first reaches the 30s at 30 minutes, some twenty minutes after the propofol was started." },', 'module 17, A real case, start to finish: point 4'),
    ('{ t: "At 45 minutes surgery is under way and the propofol estimate is steady at 3.5 µg/ml. Large slow waves run along the bottom with an alpha band near 11 Hz above them, and the BIS reads 33 to 39.", r: "vitaldb", cfg: { rec: "k4", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "This is the propofol picture from the drawn modules and from Real records. The monitor\'s muscle figure, EMG, is near 27, and it stays there through maintenance." },', 'module 17, A real case, start to finish: point 5'),
    ('{ t: "At 62 minutes the trace jumps, lies flat for about eight seconds and jumps again. The same event returns every ten minutes through the whole case, and this make of monitor checks its sensor on a ten-minute clock.", r: "harada21", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The recording does not label the event, so its name here is a reading of that clock. The monitor\'s suppression ratio, SR, stays at 0 through the flat stretch, and the evenly spaced vertical lines on the ribbon are the same event at each of its returns." },', 'module 17, A real case, start to finish: point 6'),
    ('{ t: "At 85 minutes the propofol estimate has come down to 1.8 µg/ml and the BIS is climbing from 48 to 62. The slow waves have shrunk to about a quarter of their power in maintenance, and the alpha band is still there.", r: "vitaldb", cfg: { rec: "k6", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The whole trace is smaller than it was at 45 minutes. Step back two places on the strip to maintenance and compare the two, which are drawn at the same scale." },', 'module 17, A real case, start to finish: point 7'),
    ('{ t: "Two minutes later he is waking, and this stretch runs for 74 seconds. The alpha band fades, the trace becomes small and fast, and the BIS rises from 58 to the mid 80s.", r: "vitaldb", cfg: { rec: "k7", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The monitor\'s EMG climbs to nearly 50 in the middle of the stretch as muscle activity returns, and muscle can fill the top of the spectrogram as well as the brain can. The pump\'s estimate hardly moves through all of this, from 1.6 to 1.4 µg/ml." },', 'module 17, A real case, start to finish: point 8'),
    ('{ t: "At 91 minutes his BIS is back at 86 to 95. The pump still estimates 1.2 µg/ml of propofol at the effect site.", r: "vitaldb", cfg: { rec: "k8", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "Slow swings are back on the trace and the alpha band of anaesthesia has gone. The EMG is near 52, against 27 in maintenance, and fast activity fills the top of the spectrogram." },', 'module 17, A real case, start to finish: point 9'),
    ('{ t: "This was one man\'s anaesthetic, and another patient on the same doses would draw a different record. The order of events is what carries over: fast activity at induction, slow waves with alpha in maintenance, a smaller record as the drug comes down, and muscle at the end.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "Step through the eight moments once more, and read the trace and the spectrogram before you read the BIS." },', 'module 17, A real case, start to finish: point 10'),
    ('prompt: "Ask the group: at which of the eight moments would you have wanted to change something,', 'module 17, A real case, start to finish: prompt'),
    ('{ t: "This is a real patient, a man of 38 waking from a propofol anaesthetic, with a BIS of 86 to 95. His monitor\'s muscle figure, EMG, is near 52, and it was near 27 while he was anaesthetised.", r: "vitaldb", cfg: { rec: "k8", real: true, state: "awake", age: 38, art: { emg: 0.55 }, scale: 300 }, ctrl: "real", look: "Fast activity fills the top of the spectrogram, as the drawn EMG did. The switch shows that drawn version, and A real case, start to finish follows this man through his whole anaesthetic." },', 'module 05, What is not the brain: real artefact 1 of 3'),
    ('{ t: "This is the same man before induction, awake. His trace swings by several hundred microvolts every second or two, and the swings have the size and shape of blinks and eye movement.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "awake", age: 38, art: { eye: 0.7 }, scale: 300 }, ctrl: "real", look: "The recording does not label them, so this is a reading of their shape: large, slow and repeating. Anyone reading amplitude alone could take them for slow waves." },', 'module 05, What is not the brain: real artefact 2 of 3'),
    ('{ t: "A monitor can make artefact of its own. Every ten minutes in this man\'s case the trace jumps, lies flat for about eight seconds and jumps again, and this make of monitor checks its sensor on a ten-minute clock.", r: "harada21", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, look: "The record is the same before and after the flat stretch, and the monitor\'s own measure of flat record, its suppression ratio, stays at 0 through it. The jump at each end passes 150 µV, the size the drawn electrode pop taught you to distrust." },', 'module 05, What is not the brain: real artefact 3 of 3'),
    ('n: "05", id: "artefact", title: "What is not the brain", mins: 11,', 'module 05: three more points, so eleven minutes'),
]
CURRICULUM_REMOVED = 4
DRILL_REWORDED = ['A fast, even ripple thickens the whole trace while the spectrogram stays as it was', 'Alpha collapses to about 7 per cent of maintenance while slow-delta holds at two thirds', 'no anaesthetised adult cortex produces that amplitude']
_STRUCT = {'{', 'points: [', '],', '},'}
ma = lambda t: t[t.index('const MODULES = ['): t.index('/* ===================== drill bank')].split('\n')
_cgone, _cnew = _delta(ma(before), ma(src))
_cnew = [l for l in _cnew if l.strip() not in _STRUCT]; _cgone = [l for l in _cgone if l.strip() not in _STRUCT]
_cun = [l.strip()[:70] for l in _cnew if not any(m in l for m, _ in CURRICULUM_DELTAS)]
gate(not _cun, f"all {len(_cnew)} curriculum lines added or changed since v30 are declared", str(_cun[:3]) if _cun else "")
gate(len(_cgone) == CURRICULUM_REMOVED, f"exactly {CURRICULUM_REMOVED} curriculum line(s) of v30 were reworded", f"{len(_cgone)} gone: {[l.strip()[:60] for l in _cgone[:3]]}")
dr = lambda t: t[t.index('const DRILLS = ['): t.index('\n];', t.index('const DRILLS = ['))]
ob = re.split(r'\n  \{ mod: ', dr(before))[1:]
nb = re.split(r'\n  \{ mod: ', dr(src))[1:]
# rstrip because the previously-last item gains a trailing newline once it stops
# being last. That is layout, not content — the item itself must be untouched.
_o = [x.rstrip() for x in ob]; _n = [x.rstrip() for x in nb]
_moved = [k for k in range(min(len(_o), len(_n))) if _o[k] != _n[k]]
_okmoved = all(_o[k].split('why:')[0] == _n[k].split('why:')[0] and any(m in _n[k] for m in DRILL_REWORDED) for k in _moved)
gate(len(_n) >= len(_o) and _okmoved and len(_moved) == len(DRILL_REWORDED),
     "drill bank grew by appending only — no stored Leitner box is displaced, and only declared explanations were reworded",
     f"{len(_o)} -> {len(_n)} items, {len(_moved)} reworded")

# Every answer must be one of its own options, or the item is unanswerable.
# AGENTS is a shared constant, so resolve identifiers rather than skipping them.
_agents = re.findall(r'"([^"]+)"', src[src.index('const AGENTS = ['):src.index(']', src.index('const AGENTS = ['))])
_bad = []
for _p in nb:
    _o = re.search(r'opts: \[(.*?)\]', _p, re.S)
    _lst = re.findall(r'"((?:[^"\\]|\\.)*)"', _o.group(1)) if _o else (_agents if re.search(r'opts: AGENTS', _p) else None)
    _a = re.search(r'a: ("(?:[^"\\]|\\.)*")', _p)
    if _lst is None or not _a: _bad.append(_p[:40]); continue
    if _a.group(1)[1:-1] not in _lst: _bad.append(_a.group(1))
gate(not _bad, f"all {len(nb)} drill answers appear in their own options", str(_bad[:3]))

_mods = {}
for _p in nb: _mods[_p[1:3]] = _mods.get(_p[1:3], 0) + 1
_thin = sorted(k for k, v in _mods.items() if v < 3)
gate(not _thin, "every module has at least three drill items", f"thin: {_thin}")
# AMENDED for v23. This gate existed because three web fonts were being FETCHED
# while the app said three times that nothing is downloaded. That is still banned.
# But it also banned every doi and every site name, which is why the references
# and the video channel were unreachable text for 22 items. A destination the
# reader TAPS is not a fetch: nothing loads unless they act, and the page still
# needs no network to run. So: no fetched resource at all, and every tappable
# destination must appear on a declared list.
_FETCH = re.compile("@import|<script[^>]+\\bsrc\\s*=|\\bfetch\\(\\s*[\"']https?:"
                    "|XMLHttpRequest|new\\s+Image\\(|navigator\\.sendBeacon", re.I)
_f = _FETCH.search(src)
gate(not _f, "app source fetches nothing over the network", _f.group(0) if _f else "")
TAPPABLE = {"https://doi.org/", "https://pedseeg.com",
            "https://youtube.com/@eegforanesthesia3954",
            "https://ganeshsivasankara.com/reading-the-clot/", "https://ganeshsivasankara.com/cannulation-geometry/",
            "https://ganeshsivasankara.com/how-the-ai-works/", "https://ganeshsivasankara.com/work.html"}
urls = sorted(set(re.findall(r'https?://[^"\')> ]+', src))
              - {"http://www.w3.org/2000/svg"} - TAPPABLE)
gate(not urls, "every outbound destination is a declared tappable link", str(urls))
gate('target="_blank"' in src and 'rel="noopener noreferrer"' in src,
     "outbound links open in a new tab and cannot reach back into the page")
gate("Links open in a new tab" in src and "only when you tap them" in src,
     "the privacy wording names links as the one exception")

# The previous version of this section carried a hand-written list of 12 pairs
# and missed five, one of which FAILED AA. The class it forgot was text on a
# TINTED ground, so those are now computed from the tokens, not remembered.
def lin(c):
    c /= 255
    return c/12.92 if c <= 0.04045 else ((c+0.055)/1.055)**2.4
def lum(h):
    r,g,bb = [int(h.lstrip('#')[i:i+2],16) for i in (0,2,4)]
    return .2126*lin(r)+.7152*lin(g)+.0722*lin(bb)
def cr(x,y):
    p,q = lum(x),lum(y); hi,lo = max(p,q),min(p,q); return (hi+.05)/(lo+.05)
def over(fg,al,bg):
    f=[int(fg.lstrip('#')[i:i+2],16) for i in (0,2,4)]
    g=[int(bg.lstrip('#')[i:i+2],16) for i in (0,2,4)]
    return '#%02X%02X%02X' % tuple(round(f[i]*al+g[i]*(1-al)) for i in range(3))

FLAT=[("ink","bg"),("dim","bg"),("accent","bg"),("warn","bg"),
      ("ink","surface"),("dim","surface"),("accent","surface"),("ok","surface"),("warn","surface"),
      ("ink","surface2"),("dim","surface2"),("accent","surface2"),("ok","surface2"),("warn","surface2"),
      ("bg","accent")]
WASH=[("ok",0.14,"bg"),("warn",0.14,"bg")]
IND =[("ok","surface"),("accent","surface"),("dim","surface")]
for n in ('dark','paper'):
    T=tokens(n)
    w1=min(cr(T[f],T[g]) for f,g in FLAT)
    w2=min(cr(T[t],over(T[t],al,T[g])) for t,al,g in WASH)
    w3=min(cr(T[f],T[g]) for f,g in IND)
    gate(w1>=4.5, f"{n}: all {len(FLAT)} flat text pairs pass WCAG AA", f"lowest {w1:.2f}")
    gate(w2>=4.5, f"{n}: text on its own tint passes WCAG AA",         f"lowest {w2:.2f}")
    gate(w3>=3.0, f"{n}: every status indicator clears 3:1",           f"lowest {w3:.2f}")
i=src.index('const dotStyle = (s)')
gate('P.line' not in src[i:i+400], "no status marker uses the rule colour")
gate('borderRadius: 1' in src[i:i+400] and 'border: `2px solid' in src[i:i+400],
     "status coded by shape (disc / square / ring), not by hue alone")

# The theme works by mutating P in place and letting App's re-render repaint the
# tree. Safe ONLY while nothing is memoised — a React.memo or a memoised style
# object would keep the old palette with nothing failing. Guard it.
risky = [t for t in ("React.memo","useMemo","PureComponent","shouldComponentUpdate") if t in src]
gate(not risky, "nothing is memoised, so the in-place theme mutation stays sound", str(risky))

gate('primeScope(cfgRef.current);' in src and 'if (SCOPE.cols.length) return;' in src,
     "the scope primes its history before the first frame")
gate('aria-live="polite"' in src, "screen changes are announced to a screen reader")
gate('const VERSION =' in src and '{VERSION} · built {BUILT}' in src,
     "the build identifies itself in About")

D=tokens('dark')
B=dict(re.findall(r'"(\w+)": "(#[0-9A-Fa-f]{6})"', bld[bld.index('BOOT = {'):bld.index('ICON = (')]))
badb={k:(v,D.get(k)) for k,v in B.items() if D.get(k)!=v}
gate(not badb, "boot-page colours match the dark theme tokens", str(badb))

chunks=re.split(r'\n(?=(?:export )?(?:function|class) )', src)
def body(n):
    for c in chunks:
        if re.match(r'(?:export )?function '+n+r'\(', c): return c
    return ""
SCREENS=["Landing","Home","ModuleScreen","DrillScreen","BenchScreen","RefScreen","MoreScreen","Session"]
missing=[s for s in SCREENS if "<ThemeButton" not in body(s)]
gate(not missing, f"theme control present on all {len(SCREENS)} screens", str(missing) if missing else "")
gate(src.count("let setThemeFromAnywhere")==1 and src.count("setThemeFromAnywhere = chooseTheme;")==1,
     "exactly one module-level setter, installed by App")
tb=body("ThemeButton")
gate("<ThemeButton" not in tb, "the control does not render itself")
gate("aria-label" in tb and "title=" in tb, "the control is labelled for screen readers and on hover")
gate("width: 44, height: 44" in tb, "the control meets Apple's 44pt target")

# Was: an assertion that the new control matched the other header buttons "at
# 40px", which gated consistency with a shortfall and would have frozen it.
# Measure every interactive element instead.
tsz = []
for _m in re.finditer(r'(minHeight|height): (\d+)', src):
    _ln = src[:_m.start()].count('\n')
    _line = src.split('\n')[_ln]
    if 'button' in _line.lower() or 'Btn' in _line or 'minHeight' in _m.group(0) or 'width: 44' in _line:
        _v = int(_m.group(2))
        if _v <= 60: tsz.append(_v)
gate(tsz and min(tsz) >= 44, "every touch target meets Apple's 44pt / WCAG AAA",
     f"smallest {min(tsz) if tsz else '?'} px")

# What a reader is meant to READ is at full strength; only labels and metadata
# sit in the secondary grey. Counted app-wide, not screen by screen — the first
# pass fixed two components and left eleven.
def _styles(t):
    out = []
    for _m in re.finditer(r'style=\{\{', t):
        i = _m.end(); d = 2; j = i
        while j < len(t) and d > 0:
            if t[j] == '{': d += 1
            elif t[j] == '}': d -= 1
            j += 1
        out.append(t[i:j-2])
    return out
_grey = 0
for _st in _styles(src):
    _fs = re.search(r'fontSize: ([\d.]+)', _st); _c = re.search(r'color: ([^,\n]+)', _st)
    if not _fs or not _c or 'P.dim' not in _c.group(1): continue
    if float(_fs.group(1)) < 13 or 'fontWeight: 700' in _st or 'textTransform' in _st or 'MN' in _st: continue
    _grey += 1
# 12 remain and every one is a label: the credentials line, the module minute
# counts, the author/journal lines, the version stamp, the flagged-source
# marker, the keyboard hint, the slider labels, the theme note, and the label
# column of a table whose value column is now the strong one.
# v31: 16. The four added since are the small print under Written by on the
# About page: how it was built, the licence, the licence of the recordings, and
# where to report an error.
gate(_grey <= 16, "paragraph text in the secondary grey is only metadata", f"{_grey} elements")

# "Show the opening screen again" wrote seenIntro:false and nothing else, so it
# deferred to the next launch and read as a dead control. Whatever handles it
# must set the showIntro STATE and leave the More tab.
_h = src[src.index('const showOpening'):src.index('const showOpening') + 320] if 'const showOpening' in src else ''
gate(all(x in _h for x in ('setShowIntro(true)', 'setTab("learn")', 'setView("home")')),
     "the reopen-landing control sets state and navigates, not just storage")
gate('onClick={onShowIntro}' in src, "and the button calls it")

# viewport-fit=cover is set, so the top and side insets must be honoured or the
# header row lands under the status bar where iOS eats the taps.
_vf = 'viewport-fit=cover' in bld
_ins = all(x in bld for x in ('env(safe-area-inset-top)', 'env(safe-area-inset-left)', 'env(safe-area-inset-right)'))
gate(not _vf or _ins, "viewport-fit=cover is matched by top and side safe-area insets")
gate('env(safe-area-inset-bottom)' in src, "and the fixed nav still honours the bottom inset")

print()
sys.exit(1 if fails else 0)
