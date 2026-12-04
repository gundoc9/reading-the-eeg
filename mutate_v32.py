"""Break v32 in specific ways and confirm that a check fires. A suite that has never failed has not been shown to
measure anything. usage: mutate_v32.py static | smoke | build | offline | sweep | clock   (one group at a time; the
groups static and smoke use _g and /home/claude/src, build, offline and sweep use the page builder, and clock uses
all of them, so it runs alone)."""
import subprocess, shutil, sys, os, json, re
HERE = '/home/claude/v31'
BASE = open(f'{HERE}/app2_v32.tsx', encoding='utf8').read()
SW = open(f'{HERE}/sw32/sw.js', encoding='utf8').read()
BLD = open(f'{HERE}/work/build_html_v32.py', encoding='utf8').read()
STUDY = json.load(open(f'{HERE}/data/study_cases.json'))
ENV = dict(os.environ, NODE_PATH=subprocess.run(['npm', 'root', '-g'], capture_output=True, text=True).stdout.strip())

def one(a, b, src=None):
    src = BASE if src is None else src
    assert src.count(a) == 1, (src.count(a), a[:60])
    return src.replace(a, b)

# ---------------------------------------------------------------- the detectors
def static(src):
    open('/home/claude/src/app2.jsx', 'w', encoding='utf8').write(src)
    shutil.copy(f'{HERE}/app2.tsx', '/tmp/app_before.jsx')
    open(f'{HERE}/_g/app2.jsx', 'w', encoding='utf8').write(src)
    out = subprocess.run(['python3', f'{HERE}/theme_gates_v32.py'], capture_output=True, text=True).stdout
    out += subprocess.run(['node', 'content_gates.cjs'], capture_output=True, text=True, cwd=f'{HERE}/_g').stdout
    r = subprocess.run(['node', 'gates8.mjs'], capture_output=True, text=True, cwd=f'{HERE}/_g')
    out += r.stdout + ('\n  FAIL gates8 stopped: ' + r.stderr.strip().split('\n')[-1] if r.returncode not in (0, 1) or (r.returncode == 1 and 'FAIL' not in r.stdout) else '')
    return [l.strip() for l in out.split('\n') if 'FAIL' in l]
def smoke(src):
    open(f'{HERE}/_g/app2.jsx', 'w', encoding='utf8').write(src)
    out = subprocess.run(['node', 'smoke.cjs'], capture_output=True, text=True, cwd=f'{HERE}/_g').stdout
    L = out.split('\n')
    return [(l.strip() + ' ' + L[i + 1].strip()) for i, l in enumerate(L) if 'FAIL' in l]
def build(src=None, sw=None, bld=None):
    """the page built from a changed source, worker or builder; returns (built, what the builder said)"""
    open(f'{HERE}/_mt32.tsx', 'w', encoding='utf8').write(BASE if src is None else src)
    open(f'{HERE}/_mt32_build.py', 'w', encoding='utf8').write(BLD if bld is None else bld)
    try:
        if sw is not None: open(f'{HERE}/sw32/sw.js', 'w', encoding='utf8').write(sw)
        r = subprocess.run(['python3', f'{HERE}/_mt32_build.py', '_mt32.tsx'], capture_output=True, text=True, cwd=HERE)
    finally:
        open(f'{HERE}/sw32/sw.js', 'w', encoding='utf8').write(SW)
    if r.returncode != 0: return False, (r.stderr or r.stdout).strip().split('\n')[-1]
    os.makedirs(f'{HERE}/_mt32', exist_ok=True)
    shutil.move('/mnt/user-data/outputs/reading-the-eeg-v32.html', f'{HERE}/_mt32/index.html'); shutil.move('/mnt/user-data/outputs/sw.js', f'{HERE}/_mt32/sw.js')
    return True, r.stdout.strip().split('\n')[-1][:80]
def offline():
    out = subprocess.run(['node', f'{HERE}/test_offline.cjs', f'{HERE}/_mt32'], capture_output=True, text=True, env=ENV, cwd=HERE).stdout
    return [l.strip() for l in out.split('\n') if 'FAIL' in l]
def clockb():
    """the clock in a real browser: twenty seconds at each of four rates, motion as usual"""
    r = subprocess.run(['node', f'{HERE}/clock_check.cjs', f'{HERE}/_mt32/index.html', 'quiet', '20', 'usual'], capture_output=True, text=True, env=ENV, cwd=HERE, timeout=600)
    return [l.strip() for l in r.stdout.split('\n') if 'FAIL' in l] + ([] if 'clock:' in r.stdout else ['FAIL the clock check stopped: ' + (r.stderr.strip().split('\n') or [''])[-1][:120]])
def sweep(size):
    out = subprocess.run(['node', f'{HERE}/sweep_case.cjs', f'{HERE}/_mt32/index.html'] + size.split(), capture_output=True, text=True, env=ENV, cwd=HERE).stdout
    return [l.strip() for l in out.split('\n') if 'FAIL' in l]

# ---------------------------------------------------------------- the faults
_D6 = BASE.index('    d: "', BASE.index('name: "Lightening", t0: 5101')) + 8      # where the steps of the lightening stretch begin
K5 = 'k5: { label: "Real case · an interruption", who: "Man, 38", dose: "", vcase: 4165, part: 5, name: "An interruption", t0: 3723, scale: 300, n: 7936, q: 0.5, x0: -30, w: 2, from: 17,'
STATIC = [
 # v32: the decoder and the tables of the case
 ("the two bytes of a wide step are read in the wrong order", one('const u = b[2 * i] | (b[2 * i + 1] << 8);', 'const u = b[2 * i + 1] | (b[2 * i] << 8);'), "k5: every sample"),
 ("a wide step loses its sign", one('v += (u > 32767 ? u - 65536 : u) * R.q;', 'v += u * R.q;'), "k5: every sample"),
 ("a stretch begins after its beginning", one('begin: (t, from) => { off = t - (from ?? R.from ?? 0); },', 'begin: (t, from) => { off = t + (from ?? R.from ?? 0); },'), 'seventeen seconds in'),
 ("the place within a stretch is counted with the wrong clock", one('pos: (t) => at(t) / FS,', 'pos: (t) => at(t) / (FS - 1),'), 'counts its seconds'),
 ("the second of the recording is one out", one('ce: R.ce[s], sec: R.t0 + s };', 'ce: R.ce[s], sec: R.t0 + s + 1 };'), 'counts its seconds'),
 ("the muscle figure is taken from the BIS", one('emg: R.emg[s], ce: R.ce[s], sec:', 'emg: R.bis[s], ce: R.ce[s], sec:'), 'counts its seconds'),
 ("the nearest stretch is found from the wrong middle", one('REAL[k].t0 + REAL[k].n / FS / 2 - sec); if (d < bd)', 'REAL[k].t0 + REAL[k].n / FS * 2 - sec); if (d < bd)'), 'goes to the nearer'),
 ("the strip forgets where the case begins", one('return ((sec - REAL_CASE.t0) / (REAL_CASE.cols * REAL_CASE.colSecs)) * w; }', 'return (sec / (REAL_CASE.cols * REAL_CASE.colSecs)) * w; }'), 'first second of the case'),
 ("the clock drops its nought", one('return m + " min " + (r < 10 ? "0" : "") + r + " s"; }', 'return m + " min " + r + " s"; }'), 'clock reads minutes and seconds'),
 ("one second of the monitor's BIS is changed", one('name: "Maintenance", t0: 2700, scale: 300, n: 7878, q: 0.25, x0: 17,\n    bis: [39,37,35,', 'name: "Maintenance", t0: 2700, scale: 300, n: 7878, q: 0.25, x0: 17,\n    bis: [39,38,35,'), "k4: BIS, EMG"),
 ("the strip is set ten seconds late", one('const REAL_CASE = { vcase: 4165, who: "Man, 38", t0: 120,', 'const REAL_CASE = { vcase: 4165, who: "Man, 38", t0: 130,'), "column by column"),
 ("a propofol level on the strip is misquoted", one('[190, 289, 3.5]', '[190, 289, 3.6]'), 'held within 0.05'),
 ("a stretch of the case is taken from a study case", one('k1: { label: "Real case · awake", who: "Man, 38", dose: "", vcase: 4165,', 'k1: { label: "Real case · awake", who: "Man, 38", dose: "", vcase: %d,' % STUDY[0]), 'study cases'),
 ("the interruption opens after its first jump", one(K5, K5.replace('from: 17', 'from: 27')), 'seventeen seconds in'),
 ("lightening is drawn at a larger gain than maintenance", one('name: "Lightening", t0: 5101, scale: 300,', 'name: "Lightening", t0: 5101, scale: 200,'), 'same scale'),
 ("a stretch is moved off zero", one('name: "Lightening", t0: 5101, scale: 300, n: 7923, q: 0.25, x0: 2,', 'name: "Lightening", t0: 5101, scale: 300, n: 7923, q: 0.25, x0: 22,'), "centred on zero"),
 ("one step of a stretch is changed", BASE[:_D6 + 400] + ('B' if BASE[_D6 + 400] != 'B' else 'C') + BASE[_D6 + 401:], "k6: every sample"),
 ("a point of module 17 reworded past its first hundred characters", one('The monitor reads a BIS of 92 to 98, and the trace swings by several hundred microvolts every second or two.", r: "vitaldb"', 'The monitor reads a BIS of 92 to 98, and the trace swings widely every second or two.", r: "vitaldb"'), 'curriculum'),
 ("a point of module 15 reworded without declaration", one('{ t: "This woman is 73 and her propofol is steady at 2.7 µg/ml.', '{ t: "This woman is 73 and her propofol is constant at 2.7 µg/ml.'), 'curriculum'),
 # v32: the wording against the figures
 ("the BIS of maintenance is misquoted", one('and the BIS reads 33 to 39.", r: "vitaldb"', 'and the BIS reads 33 to 49.", r: "vitaldb"'), 'point 5'),
 ("the propofol estimate at induction is misquoted", one("The pump's estimate climbs from 0.6 to 3.9 µg/ml and the BIS falls", "The pump's estimate climbs from 0.6 to 4.9 µg/ml and the BIS falls"), 'point 3'),
 ("the interruption is named as fact", one('The recording does not label the event, so its name here is a reading of that clock. ', ''), 'reading of the clock'),
 ("the interruption cites the database for the monitor's check", one('r: "harada21", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase"', 'r: "vitaldb", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase"'), 'reading of the clock'),
 ("a new drill whose answer is not an option", one('"A patient waking up"], a: "Propofol at surgical depth",', '"A patient waking up"], a: "Propofol at surgical depths",'), 'answer'),
 ("a new drill names the stretch it plays", one('q: "A real recording. What is the state?"', 'q: "A real recording from maintenance. What is the state?"'), 'names the stretch'),
 ("a point of module 17 reworded without declaration", one('{ t: "Seven minutes into the recording he is awake', '{ t: "Seven minutes into the recording he is wide awake'), 'curriculum'),
 ("module 17 cites an outcome code that does not exist", one('codes: ["CI1", "CI2", "RW7"],', 'codes: ["CI1", "CI2", "RW77"],'), 'code'),
 ("a hospital name in module 17", one('his recording comes from the same open database as Real records.', 'his recording comes from the same open database as Real records, kept at King Faisal.'), 'institution'),
 ("module 17 refers to another module by number", one('the artefact drawn in What is not the brain. They fill', 'the artefact drawn in Module 05. They fill'), 'NUMBER'),
 ("a real artefact of module 05 reworded without declaration", one('{ t: "A monitor can make artefact of its own.', '{ t: "A monitor makes artefact of its own.'), 'curriculum'),
 ("a point of module 17 cites a source key that does not exist", one('r: "harada21", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, look:', 'r: "harada2021", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, look:'), 'ref'),
 # v31's faults, on the v32 source: the suites must still catch every one
 ("v31: an engine amplitude changed without declaration", one('{ f: 10.2, amp: 17, topo: \'front\', mode: \'sustained\', band: \'alpha\' },', '{ f: 10.2, amp: 19, topo: \'front\', mode: \'sustained\', band: \'alpha\' },'), 'engine'),
 ("v31: the play hook also adds artefact", one('if (st.play) return st.play(t, ch) * (cfg.gain ?? 1);', 'if (st.play) return (st.play(t, ch) + artefact(t, cfg.art, ch, st)) * (cfg.gain ?? 1);'), 'engine'),
 ("v31: a drill inserted at the head of the bank", one('const DRILLS = [\n', 'const DRILLS = [\n  { mod: "15", cfg: { state: "propofol" }, q: "x?", opts: ["a", "b"], a: "a", why: "y" },\n'), 'drill bank'),
 ("v31: an old drill's question reworded", one('q: "Artefact or brain?", opts: ["Brain: gamma", "EMG", "Mains", "Electrode pop"]', 'q: "Artefact or the brain?", opts: ["Brain: gamma", "EMG", "Mains", "Electrode pop"]'), 'drill'),
 ("v31: an old teaching point reworded", one('Dose is an input. The EEG is an output.", r: "guay"', 'Dose is an input, and the EEG is an output.", r: "guay"'), 'curriculum'),
 ("v31: a real-record drill whose answer is not an option", one('"Propofol does not produce alpha"], a: "Alpha fades with age"', '"Propofol does not produce alpha"], a: "Alpha falls with age"'), 'answer'),
 ("v31: module 15 cites an outcome code that does not exist", one('codes: ["CI1", "CI2"],', 'codes: ["CI1", "CI9"],'), 'code'),
 ("v31: an undeclared outbound address", one('"ganeshsivasankara.com/work.html": "https://ganeshsivasankara.com/work.html",', '"ganeshsivasankara.com/work.html": "https://example.org/x",'), 'outbound'),
 ("v31: a hospital name in a reference", one('An open dataset of 6,388 surgical cases', 'An open dataset from King Faisal of 6,388 surgical cases'), 'institution'),
 ("v31: a module 15 point without a source key that exists", one('r: "vitaldb", cfg: { rec: "c2038"', 'r: "vitaldbx", cfg: { rec: "c2038"'), 'ref'),
 ("v31: module 16 cites a source key that does not exist", one('began high.", r: "miao22"', 'began high.", r: "miao2022"'), 'ref'),
 ("v31: a spike drill whose answer is not an option", one('"Sleep spindles", "Electrode pop"], a: "Repeating spikes"', '"Sleep spindles", "Electrode pop"], a: "Periodic spikes"'), 'answer'),
 ("v31: the seizure point speaks in settled-fact language", one('A seizure on the EEG has a definition with numbers in it', 'A seizure on the EEG always has a definition with numbers in it'), 'settled-fact'),
 ("v31: the reference card gives an order", one('they describe what you see and cannot settle a diagnosis.', 'they describe what you see. Reduce the sevoflurane.'), 'management instruction'),
 ("v31: an undeclared change inside the discharge generator", one('ch, 0.8 + 0.25 * hash(idx * 7.3 + 2));', 'ch, 0.9 + 0.25 * hash(idx * 7.3 + 2));'), 'engine'),
 ("v31: a module 16 point reworded without declaration", one('{ t: "Repeating spikes come at a nearly even interval', '{ t: "Repetitive spikes come at a nearly even interval'), 'curriculum'),
 ("v31: a module refers to another by number", one('the elements in Wave morphology and nomenclature', 'the elements in Module 04'), 'NUMBER'),
 ("v31: the 150 microvolt line loses its 'adult'", one('No anaesthetised adult cortex does that.', 'No anaesthetised cortex does that.'), 'curriculum'),
 ("v31: an undeclared change inside the suppressed-stretch finder", one('sig[q[xh]] - sig[q[n + nh]] >= 5) continue;', 'sig[q[xh]] - sig[q[n + nh]] >= 6) continue;'), 'engine'),
 ("v31: an undeclared change to where an element begins", one('return k * period + period * 0.3; ', 'return k * period + period * 0.31; '), 'engine'),
 ("v31: the status point cites a source key that does not exist", one('case reports.", r: "thomas20"', 'case reports.", r: "thomas2020"'), 'ref'),
 ("v31: the status point speaks in settled-fact language", one('and it takes an EEG to find it.', 'and it always takes an EEG to find it.'), 'settled-fact'),
 ("v31: the status row on the card gives an order", one('or seizures for a fifth of any hour"],', 'or seizures for a fifth of any hour. Give a benzodiazepine"],'), 'management instruction'),
 ("v31: the pop drill's explanation loses its 'adult' without declaration", one('no anaesthetised adult cortex produces that amplitude', 'no anaesthetised cortex produces that amplitude'), 'drill'),
 # v32, 4 Dec 2026: the author's other apps on the About page
 ("an app on the About page is shown at an address with no link behind it", one('  "ganeshsivasankara.com/reading-the-clot": "https://ganeshsivasankara.com/reading-the-clot/",', '  "ganeshsivasankara.com/reading-the-clot/": "https://ganeshsivasankara.com/reading-the-clot/",'), 'has a link behind it'),
 ("an app's link goes to another address than the one shown", one('  "ganeshsivasankara.com/how-the-ai-works": "https://ganeshsivasankara.com/how-the-ai-works/",', '  "ganeshsivasankara.com/how-the-ai-works": "https://ganeshsivasankara.com/reading-the-clot/",'), 'goes to the address shown'),
 ("an app on the About page is given at its github.io address again", one('"ganeshsivasankara.com/cannulation-geometry"],', '"gundoc9.github.io/cannulation-geometry"],'), 'no github.io address'),
 # v32, 4 Dec 2026: the sentences that say where the real recordings are
 ("Sources says again that the real recordings are only in Real records", one('Apart from the recordings from real patients, every waveform here is synthesised', 'Apart from the recordings in Real records, every waveform here is synthesised'), 'each place that says every waveform'),
 ("Real records says again that everything before it was drawn", one('{ t: "Apart from the three real artefacts in What is not the brain, everything before this module was drawn. ', '{ t: "Everything before this module was drawn. '), 'Real records opens by naming'),
 ("the note at the top of the source says again that no patient data is used", one('   Waveforms are SYNTHESISED from published parameters, apart from the recordings\n', '   All waveforms are SYNTHESISED from published parameters, not patient data, apart from the recordings\n'), 'note at the top of the source'),
 ("a real recording is played in a fourth module and no sentence says so", one('{ t: "Awake with eyes closed: alpha is posterior and it persists. It is the posterior dominant rhythm, and it is why eye closure changes the recording.", r: "purdon15", cfg: { state: "awake", ch: 1 }', '{ t: "Awake with eyes closed: alpha is posterior and it persists. It is the posterior dominant rhythm, and it is why eye closure changes the recording.", r: "purdon15", cfg: { rec: "c4609", real: true, state: "awake", ch: 1 }'), 'three modules play real recordings'),
]
SMOKE = [
 ("a stretch that starts again never says so", one('SCOPE.seamCols = 0; SCOPE.seamAgain = true; }', 'SCOPE.seamCols = 0; SCOPE.seamAgain = false; }'), 'starts again'),
 ("a stretch is not begun when its screen opens", one('if (rk) { c.custom.begin(SCOPE.t, c.from); SCOPE.seamN = 0;', 'if (rk) { SCOPE.seamN = 0;'), 'starts again'),
 ("the ribbon is painted on an unlabelled record", one('if (mc && rk && !blindRef.current) {', 'if (mc && rk) {'), 'unlabelled'),
 ("the arrow back goes nowhere", one('{arrow(i > 0 ? CASE_PARTS[i - 1] : null, "‹", "The stretch before this one")}', '{arrow(i > 0 ? CASE_PARTS[i] : null, "‹", "The stretch before this one")}'), 'arrows went'),
 ("a stretch chosen on the strip is left stilled", one('const go = (k) => setCfg({ ...cfg, rec: k, real: true, ch: 0, paused: false });', 'const go = (k) => setCfg({ ...cfg, rec: k, real: true, ch: 0 });'), 'not set running'),
 ("a propofol level is left off the strip", one('for (const [a, b, v] of C.levels) {\n    const txt = v.toFixed(1),', 'for (const [a, b, v] of C.levels.slice(1)) {\n    const txt = v.toFixed(1),'), 'does not write 4.0'),
 ("the line where a stretch began is never drawn", one('if (rk && SCOPE.seamN >= 0) {\n        // the middle of the line', 'if (false) {\n        // the middle of the line'), 'no line where the stretch began'),
]
BUILD = [
 ("the worker answers for other sites", dict(sw=one('if (url.origin !== HOME.origin) return;', '', SW)), 'other sites'),
 ("the worker answers requests that are not GET", dict(sw=one('if (req.method !== "GET") return;', '', SW)), 'GET'),
 ("the worker and the page disagree on the name of the copy", dict(sw=one('const CACHE = "reading-the-eeg-1";', 'const CACHE = "reading-the-eeg-2";', SW)), 'do not agree'),
 ("the worker deletes every store on the site", dict(sw=one('names.filter((n) => n.indexOf("reading-the-eeg-") === 0 && n !== CACHE)', 'names.filter((n) => n !== CACHE)', SW)), 'its own old copies'),
 ("the worker holds an address of its own", dict(sw=one('const CACHE = "reading-the-eeg-1";', 'const CACHE = "reading-the-eeg-1"; const ELSEWHERE = "https://example.org/collect";', SW)), 'holds an address'),
 ("the worker keeps every file it is asked for", dict(sw=one('if (!key) return;', 'if (!key) return fetch(req);', SW).replace('if (!key) return fetch(req);', 'const key2 = key || url.href;')), 'the page and its icon'),
 ("the page registers a second worker", dict(bld=one('navigator.serviceWorker.register("sw.js").catch(function () {});', 'navigator.serviceWorker.register("sw.js").catch(function () {}); navigator.serviceWorker.register("other.js");', BLD)), 'register sw.js, once'),
 ("the link preview names the github.io address again", dict(bld=one('SITE = "https://ganeshsivasankara.com/reading-the-eeg/"', 'SITE = "https://gundoc9.github.io/reading-the-eeg/"', BLD)), 'link preview must name the app'),
 ("a link on the About page goes to a github.io address again", dict(src=one('  "ganeshsivasankara.com/cannulation-geometry": "https://ganeshsivasankara.com/cannulation-geometry/",', '  "ganeshsivasankara.com/cannulation-geometry": "https://gundoc9.github.io/cannulation-geometry/",')), 'https://gundoc9.github.io/cannulation-geometry/'),   # the builder names the destination it refuses
 ("a module's list of points is left open, as happened while v32 was being built", dict(src=one('    ],\n    prompt: "Ask the group: at which of the eight moments', '    prompt: "Ask the group: at which of the eight moments', BASE)), 'does not parse'),
]
OFFLINE = [
 ("without a connection the worker gives up", dict(sw=one('.then((res) => res || net.catch(() => kept(key)))', '.then((res) => res || net)', SW)), 'server gone'),
 ("the worker shows its copy before asking the network", dict(sw=one('Promise.race([net.catch(() => undefined), slow])', 'kept(key)', SW)), 'newer page is shown at once'),
 ("the worker waits forty seconds for a slow connection", dict(sw=one('setTimeout(resolve, 4000)', 'setTimeout(resolve, 40000)', SW)), 'seven seconds'),
 ("a server error is passed on though a copy is held", dict(sw=one('      .then((res) => (res && res.status >= 500 ? kept(key).then((copy) => copy || res) : res))\n', '', SW)), 'answers with an error'),
 ("the copy is never renewed", dict(sw=one('caches.open(CACHE).then((store) => store.put(key, copy));', '', SW)), 'now the newer page'),
 ("the page registers its worker inside a frame", dict(bld=one(' || window.top !== window.self) return;', ') return;', BLD)), 'inside a frame'),
 ("the opening screen says the wrong sentence", dict(src=one('{kept === "no" ? "Nothing is downloaded and nothing is sent anywhere. Your progress stays on this device."', '{kept !== "no" ? "Nothing is downloaded and nothing is sent anywhere. Your progress stays on this device."')), 'opening screen'),
 ("About says a copy is held without looking", dict(src=one('.then((hit) => { clearTimeout(giveUp); say(hit ? "yes" : "no"); })', '.then((hit) => { clearTimeout(giveUp); say("no"); })')), 'About says'),
]
SWEEP = [
 ("the spectrogram is drawn across the join of two recordings", one('SCOPE.cols.push(rk && SCOPE.seamN >= 0 && SCOPE.seamN < WIN_N ? null : psd);', 'SCOPE.cols.push(psd);'), 'columns since are empty', '390 844 2'),
 ("the ribbon is shown on an unlabelled drill", one('style={{ display: part && !blind ? "block" : "none", width: "calc(100% - 26px)"', 'style={{ display: part ? "block" : "none", width: "calc(100% - 26px)"'), 'before an answer', '390 844 2'),
 ("the monitor's figures are shown twice", one('{real && !part && !blind && ro.bis >= 0 ?', '{real && !blind && ro.bis >= 0 ?'), 'not repeated as chips', '390 844 2'),
 ("a stretch is drawn at the scale of its screen", one('return REAL[cfg.rec].scale ? { ...cfg, custom: realState(cfg.rec), ch: 0, scale: REAL[cfg.rec].scale }', 'return false ? { ...cfg, custom: realState(cfg.rec), ch: 0, scale: REAL[cfg.rec].scale }'), 'drawn at that scale', '390 844 2'),
 ("a late redraw of the strip is not called off", one('return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", draw);', 'return () => { window.removeEventListener("resize", draw);'), 'the mark follows', '390 844 2'),
 ("the trace is joined across the beginning of a stretch", one('if (i === 0 || i === lift) tctx.moveTo(x, y);', 'if (i === 0) tctx.moveTo(x, y);'), 'not joined to the record before', '390 844 2'),
 ("the line on the spectrogram is six columns out", one('const x = Math.round(((NCOL - SCOPE.seamCols) / NCOL) * sc.width), lw =', 'const x = Math.round(((NCOL - SCOPE.seamCols - 6) / NCOL) * sc.width), lw ='), 'line on the spectrogram', '390 844 2'),
 ("the mark on the ribbon is ten minutes out", one('const mx = Math.round(caseX(REAL[rk].t0 + SCOPE.recPos, mW * dpr));', 'const mx = Math.round(caseX(REAL[rk].t0 + 600 + SCOPE.recPos, mW * dpr));'), 'mark on the ribbon', '390 844 2'),
 ("the clock in the caption is a minute fast", one('" · " + caseClock(ro.sec) + " into the recording"', '" · " + caseClock(ro.sec + 60) + " into the recording"'), 'clock reads the second', '390 844 2'),
 ("the line that says what is new opens the wrong module", one('more drills, and it now opens without a signal.", open: "realcase" };', 'more drills, and it now opens without a signal.", open: "real" };'), 'what is new opens', '390 844 2'),
 ("the mark on the strip is drawn at the wrong stretch", one("    if (k !== cur) { g.fillStyle = P.dim;", "    if (k !== CASE_PARTS[0]) { g.fillStyle = P.dim;"), 'its mark is at that stretch', '390 844 2'),
 ("on a wide screen the strip leaves the pane of the scope", one('pt.ctrl === "real" || (wide && pt.ctrl === "realcase") ?', 'pt.ctrl === "real" || (false && pt.ctrl === "realcase") ?'), 'under the scope', '1440 900 1'),
 # not a fault: dropping the theme from what the strip's painting depends on changes nothing, because a change of
 # theme draws every screen afresh. Tried on 4 Dec 2026 and left out as an equivalent change.
]

# v32, the clock: each fault, and the line that must fire in the gates, in the smoke test and in the browser
# (None where that detector has no way of seeing it)
P13 = open(f'{HERE}/work/app_p13.tsx', encoding='utf8').read()
CLOCK = [
 ("the scope drops the fraction of a sample, as it did before v32", one('SCOPE.owed -= nNew;', 'SCOPE.owed = 0;'), 'the scope, 60 frames a second', 'a second of clock draws a second of record', 'the clock and the record keep the same time'),
 ("the scope counts the fraction it carries twice", one('SCOPE.owed -= nNew;', 'SCOPE.owed -= nNew; SCOPE.owed *= 2;'), 'the scope, 60 frames a second', 'a second of clock draws a second of record', 'the clock and the record keep the same time'),
 ("the scope asks for 120 samples a second", one('SCOPE.owed += dt * FS;', 'SCOPE.owed += dt * 120;'), 'the scope, 60 frames a second', 'a second of clock draws a second of record', 'the clock and the record keep the same time'),
 ("the scope takes the nearest whole number of samples and lets what it owes go below nought", one('const nNew = Math.floor(SCOPE.owed);', 'const nNew = Math.round(SCOPE.owed);'), 'the scope, 60 frames a second', None, None),
 ("the spectrogram throws away what is over a column", one('SCOPE.acc -= 0.25;', 'SCOPE.acc = 0;'), 'no trace rounds the samples of a frame', None, 'four columns of spectrogram a second'),
 ("the spectrogram is moved on twice for the samples of a frame", one('SCOPE.acc += nNew / FS;', 'SCOPE.acc += 2 * nNew / FS;'), 'the scope, 60 frames a second', None, 'four columns of spectrogram a second'),
 ("the spectrogram is moved on by the frames and not by the samples drawn", one('SCOPE.acc += nNew / FS;', 'SCOPE.acc += dt;'), 'no trace rounds the samples of a frame', None, None),
 ("a basics card drops the fraction of a sample, as it did before v32", one('s.owed -= whole;', 's.owed = 0;'), 'a basics card, 60 frames a second', None, 'basics card'),
 ("a basics card forgets what it owed from the frame before", one('s.owed = (s.owed || 0) + dt * FS;', 's.owed = dt * FS;'), 'a basics card, 60 frames a second', None, 'basics card'),
 ("a basics card catches up the whole of a long gap", one('const whole = Math.floor(s.owed), n = Math.min(whole, FS);', 'const whole = Math.floor(s.owed), n = whole;'), 'handed five seconds draws one', None, None),
 ("a basics card saves the rest of a long gap for later", one('s.owed -= whole;', 's.owed -= n;'), 'does not save the rest up', None, None),
 ("the scope catches up a long gap between frames", one('      dt = Math.min(dt, 0.1);\n      const c = resolveCfg(cfgRef.current);', '      dt = Math.min(dt, 1);\n      const c = resolveCfg(cfgRef.current);'), None, None, 'a quarter of a second apart'),
 ("the whole clock patch is left out of the build", P13, 'the scope turns a frame into samples in one place', 'a second of clock draws a second of record', 'the clock and the record keep the same time'),
]

def report(name, fails, want):
    hit = [f for f in fails if want.lower() in f.lower()]
    ok = bool(hit)
    print(('CAUGHT  ' if ok else ('MISSED  ' if not fails else 'OTHER   ')) + name + '\n          ' + (hit[0][:150] if hit else (fails[0][:150] if fails else 'nothing fired')), flush=True)
    return ok

which = sys.argv[1]
good = total = 0
if which == 'static':
    assert static(BASE) == [], 'the unbroken source does not pass: ' + str(static(BASE)[:3])
    for name, src, want in STATIC: total += 1; good += report(name, static(src), want)
    static(BASE)
elif which == 'smoke':
    assert smoke(BASE) == [], 'the unbroken source does not pass its smoke tests'
    for name, src, want in SMOKE: total += 1; good += report(name, smoke(src), want)
    open(f'{HERE}/_g/app2.jsx', 'w', encoding='utf8').write(BASE)
elif which == 'build':
    ok, msg = build(); assert ok, msg
    for name, kw, want in BUILD:
        total += 1; ok, msg = build(**kw); good += report(name, [] if ok else ['FAIL ' + msg], want)
elif which == 'offline':
    ok, msg = build(); assert ok, msg
    assert offline() == [], 'the unbroken page does not pass the offline test'
    for name, kw, want in OFFLINE:
        total += 1; ok, msg = build(**kw)
        good += report(name, offline() if ok else ['FAIL build: ' + msg], want)
elif which == 'sweep':
    for name, src, want, size in SWEEP:
        total += 1; ok, msg = build(src=src)
        good += report(name, sweep(size) if ok else ['FAIL build: ' + msg], want)
elif which == 'clock':
    assert static(BASE) == [] and smoke(BASE) == [], 'the unbroken source does not pass its gates'
    ok, msg = build(); assert ok, msg
    assert clockb() == [], 'the unbroken page does not keep time: ' + str(clockb()[:2])
    for name, src, ws, wm, wb in CLOCK:
        total += 1; hits = []; miss = []
        for label, want, run in (('gates', ws, lambda: static(src)), ('smoke', wm, lambda: smoke(src)), ('browser', wb, lambda: (clockb() if build(src=src)[0] else ['FAIL build']))):
            if want is None: continue
            f = run(); h = [x for x in f if want.lower() in x.lower()]
            (hits if h else miss).append(label + (': ' + h[0][:110] if h else ': ' + (f[0][:110] if f else 'nothing fired')))
        okc = not miss
        print(('CAUGHT  ' if okc else 'MISSED  ') + name + ''.join('\n          ' + x for x in hits + ['NOT BY ' + m for m in miss]), flush=True)
        good += okc
    static(BASE); open(f'{HERE}/_g/app2.jsx', 'w', encoding='utf8').write(BASE)
assert open(f'{HERE}/sw32/sw.js', encoding='utf8').read() == SW
print(f'\n{which}: {good} of {total} deliberate faults caught', flush=True)
