"""Break the v31 engine in specific ways and confirm a signal gate fires for each. usage: python3 mutate_engine_v31.py <reference engine>"""
import subprocess, sys, os, shutil
ENG = sys.argv[1] if len(sys.argv) > 1 else '/home/claude/v31/work/engine_p7.js'
BASE = open(ENG, encoding='utf8').read(); G = '/home/claude/v31/_gm'
shutil.rmtree(G, ignore_errors=True); os.makedirs(G)
for f in ('gates', 'gates2', 'gates3', 'gates4', 'gates5', 'gates6', 'gates7'): shutil.copy(f'/home/claude/v31/{f}.js', f'{G}/{f}.mjs')
def one(a, b):
    assert BASE.count(a) == 1, (BASE.count(a), a[:60])
    return BASE.replace(a, b)
def run(src):
    open(f'{G}/engine.mjs', 'w', encoding='utf8').write(src); out = ''
    for f in ('gates', 'gates2', 'gates3', 'gates4', 'gates5', 'gates6', 'gates7'):
        out += subprocess.run(['node', f + '.mjs'], capture_output=True, text=True, cwd=G).stdout
    return [l.strip() for l in out.split('\n') if 'FAIL' in l]
MUT = [
 ("a rhythm drawn as one line again", one('const NB_K = 16;', 'const NB_K = 1;'), 'spread across its band'),
 ("the fill between the bands removed", one('v += 20 * n6 * (st.bg ?? 1) * aS;', 'v += 0 * n6 * (st.bg ?? 1) * aS;'), 'gap between slow-delta and alpha is filled'),
 ("the fill more than doubled", one('v += 20 * n6 * (st.bg ?? 1) * aS;', 'v += 45 * n6 * (st.bg ?? 1) * aS;'), 'shares of the propofol record'),
 ("the rhythms' seed changed", BASE.replace('+ k * 3.1 + 575)', '+ k * 3.1 + 576)').replace('+ k * 7.3 + 575))', '+ k * 7.3 + 576))'), 'as it opens'),
 ("a one-band demonstration drawn as a band", one("if (c.mode === 'sustained' || c.mode === 'antiphase') {", "if (c.mode !== 'spindle' && c.mode !== 'burst') {"), 'sample for sample as in v30'),
 ("the isolated element's noise rescaled", one('* (st.bg === 0 ? 1 : NB_GAIN);', '* NB_GAIN;'), 'sample for sample as in v30'),
 ("the rhythms at full size", one('const NB_GAIN = 0.76;', 'const NB_GAIN = 1.0;'), 'around 100 microvolts'),
 ("spindles larger than the slow waves allow", one('a * NB_GAIN * 0.85 :', 'a * NB_GAIN * 1.4 :'), 'low SEF95'),
 ("bursts back at even intervals", one('const L = 0.6 + 0.8 * hash(', 'const L = 1.0 + 0.0 * hash('), 'uneven intervals'),
 ("bursts drawn at full length", one('burst -= Math.min(0.28, 0.3 * burst);', 'burst -= 0;'), 'ratio'),
 ("muscle back to nine partials", BASE.replace('for (let k = 0; k < 64; k++) { EMG_F.push(20 + (k + hash(k * 5.3 + 2)) * 38 / 64);', 'for (let k = 0; k < 64; k++) { EMG_F.push(21 + (k % 9) * 4.3);'), 'no ruled lines'),
 ("the alpha drawn too wide to stand clear", one('f < 13 ? 3.0', 'f < 13 ? 9.0'), 'alpha'),
 # part 5: spikes and seizures, and the measure of an element
 ("the envelope's reach counted in an element's length again", BASE.replace('a = lo; while (a < pi && Math.abs(sig[a]) <= thr) a++;', 'a = lo;').replace('b = hi; while (b > pi && Math.abs(sig[b]) <= thr) b--;', 'b = hi;'), 'spans what it declares'),
 ("the slow wave sized by its whole span", one('measureTransient(v, FSX, !!spec.measures)', 'measureTransient(v, FSX)'), 'spans what it declares'),
 ("the K-complex in sleep placed by its start", one('hash(idx * 2.9) * 4.5 + 0.3153;', 'hash(idx * 2.9) * 4.5 + 0.3582;'), 'epoch card'),
 ("the spike drawn wider than a spike", one('label: "Spike", dur: 0.05,', 'label: "Spike", dur: 0.09,'), 'under 70 ms'),
 ("the spike drawn past 150 microvolts", one('dur: 0.05, amp: 140,', 'dur: 0.05, amp: 180,'), 'under the 150'),
 ("repeating spikes faster than 2.5 a second", one('title: "repeating spikes", every: 0.5,', 'title: "repeating spikes", every: 0.35,'), 'slower than 2.5 a second'),
 ("repeating spikes at a ruled interval", one('(k * p + 0.04 * hash(k * 5.9 + 4))', '(k * p + 0.0 * hash(k * 5.9 + 4))'), 'not ruled'),
 ("a seizure shorter than ten seconds", one('start: 8, cycles: 56,', 'start: 8, cycles: 36,'), 'lasts 10 seconds or more'),
 ("a seizure that does not evolve", one('f0: 5.2, f1: 2.7,', 'f0: 4.0, f1: 3.9,'), 'it evolves'),
 ("a seizure slower than the definition", one('f0: 5.2, f1: 2.7,', 'f0: 2.8, f1: 2.0,'), 'more than 25 discharges'),
 ("the seizure's clock ignored", one('tau = ((((t - epiAt) % z.cycle) + z.cycle) % z.cycle) - z.start;', 'tau = (t % z.cycle) - z.start;'), 'clock'),
 ("an element left to stop with a step", one('return raw * e * e * (3 - 2 * e);', 'return raw;'), 'starts or stops with a step'),
 ("a discharge drawn when none is asked for", one('+ discharge(t, cfg, ch);', "+ discharge(t, { ...cfg, epi: cfg.epi || 'sporadic' }, ch);"), 'sample for sample what it was'),
 # part 7: measurements drawn on the trace
 ("an element's two ends reported a sample late", one('from: x0 / fs, to: x1 / fs };', 'from: (x0 + 1) / fs, to: (x1 + 1) / fs };'), 'crosses a fifth'),
 ("an element's first end reported at its peak", one('peakAt: pi / fs, from: x0 / fs,', 'peakAt: pi / fs, from: pi / fs,'), 'as far apart as the duration'),
 ("an element still being drawn given as whole", one('  if (k * period + period * 0.3 + spec.window > t) k--;\n', ''), 'whole at the time asked'),
 ("an older element given as the newest", one('let k = Math.floor(t / period);', 'let k = Math.floor(t / period) - 1;'), 'no later element is'),
 ("an element's start worked out by another rule than its drawing", one('return k * period + period * 0.3; ', 'return k * period + period * 0.35; '), 'inside'),
 ("suppression marked up to 8 microvolts", one('sig[q[xh]] - sig[q[n + nh]] >= 5) continue;', 'sig[q[xh]] - sig[q[n + nh]] >= 8) continue;'), 'checked by hand'),
 ("a quarter second counted as a suppressed stretch", one('const w = Math.round(0.5 * fs), n = sig.length;\n  if (_spanQ', 'const w = Math.round(0.25 * fs), n = sig.length;\n  if (_spanQ'), 'half a second'),
 ("suppressed half seconds not joined into stretches", one('if (count && a <= end + 1) out[2 * count - 1] = i; ', 'if (false) out[2 * count - 1] = i; '), 'do not touch'),
 ("record before the first sample asked for is counted", one('if (a < i0) continue;', 'if (a < 0) continue;'), 'from a later sample on'),
 ("stretches counted past the room given", one('else if (2 * count + 1 < out.length) {', 'else if (true) {'), 'never writes past'),
]
assert not run(BASE), 'the unbroken engine must pass first'
ok = 0
for name, src, expect in MUT:
    assert src != BASE, name
    fails = run(src); hit = [f for f in fails if expect.lower() in f.lower()]
    print(('CAUGHT ' if hit else 'MISSED ') + name + ' -> ' + (hit[0][:120] if hit else str(fails[:2])[:200])); ok += bool(hit)
print(f'{ok}/{len(MUT)} caught')
