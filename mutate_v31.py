"""Break v31 in specific ways and confirm the right gate fires. A suite that has never failed has not been shown to measure anything."""
import subprocess, shutil, sys, re
BASE = open('/home/claude/v31/app2_v31.tsx', encoding='utf8').read()
def run(src):
    open('/home/claude/src/app2.jsx', 'w', encoding='utf8').write(src)
    shutil.copy('/home/claude/v31/app2.tsx', '/tmp/app_before.jsx')
    t = subprocess.run(['python3', '/home/claude/v31/theme_gates_v31.py'], capture_output=True, text=True).stdout
    open('/home/claude/v31/_g/app2.jsx', 'w', encoding='utf8').write(src)
    c = subprocess.run(['node', 'content_gates.cjs'], capture_output=True, text=True, cwd='/home/claude/v31/_g').stdout
    return [l.strip() for l in (t + c).split('\n') if 'FAIL' in l]
def one(a, b):
    assert BASE.count(a) == 1, a[:50]
    return BASE.replace(a, b)
MUT = [
 ("an engine amplitude changed without declaration", one('{ f: 10.2, amp: 17, topo: \'front\', mode: \'sustained\', band: \'alpha\' },', '{ f: 10.2, amp: 19, topo: \'front\', mode: \'sustained\', band: \'alpha\' },'), 'engine line'),
 ("the play hook also adds artefact", one('if (st.play) return st.play(t, ch) * (cfg.gain ?? 1);', 'if (st.play) return (st.play(t, ch) + artefact(t, cfg.art, ch, st)) * (cfg.gain ?? 1);'), 'engine'),
 ("a drill inserted at the head of the bank", one('const DRILLS = [\n', 'const DRILLS = [\n  { mod: "15", cfg: { state: "propofol" }, q: "x?", opts: ["a", "b"], a: "a", why: "y" },\n'), 'drill bank grew by appending only'),
 ("an old drill's question reworded", one('q: "Artefact or brain?", opts: ["Brain: gamma", "EMG", "Mains", "Electrode pop"]', 'q: "Artefact or the brain?", opts: ["Brain: gamma", "EMG", "Mains", "Electrode pop"]'), 'drill bank'),
 ("an old teaching point reworded", one('Dose is an input. The EEG is an output.", r: "guay"', 'Dose is an input, and the EEG is an output.", r: "guay"'), 'curriculum'),
 ("a real-record drill whose answer is not an option", one('"Propofol does not produce alpha"], a: "Alpha fades with age"', '"Propofol does not produce alpha"], a: "Alpha falls with age"'), 'answer'),
 ("module 15 cites an outcome code that does not exist", one('codes: ["CI1", "CI2"],', 'codes: ["CI1", "CI9"],'), 'code'),
 ("an undeclared outbound address", one('"ganeshsivasankara.com/work.html": "https://ganeshsivasankara.com/work.html",', '"ganeshsivasankara.com/work.html": "https://example.org/x",'), 'outbound'),
 ("a hospital name in the new reference", one('An open dataset of 6,388 surgical cases', 'An open dataset from King Faisal of 6,388 surgical cases'), 'institution'),
 ("module 15 point without a source key that exists", one('r: "vitaldb", cfg: { rec: "c2038"', 'r: "vitaldbx", cfg: { rec: "c2038"'), 'ref'),
 # part 6: the Spikes and seizures module
 ("module 16 cites a source key that does not exist", one('began high.", r: "miao22"', 'began high.", r: "miao2022"'), 'ref'),
 ("a spike drill whose answer is not an option", one('"Sleep spindles", "Electrode pop"], a: "Repeating spikes"', '"Sleep spindles", "Electrode pop"], a: "Periodic spikes"'), 'answer'),
 ("the seizure point speaks in settled-fact language", one('A seizure on the EEG has a definition with numbers in it', 'A seizure on the EEG always has a definition with numbers in it'), 'settled-fact'),
 ("the new reference card gives an order", one('they describe what you see and cannot settle a diagnosis.', 'they describe what you see. Reduce the sevoflurane.'), 'management instruction'),
 ("an undeclared change inside the discharge generator", one('ch, 0.8 + 0.25 * hash(idx * 7.3 + 2));', 'ch, 0.9 + 0.25 * hash(idx * 7.3 + 2));'), 'engine line'),
 ("a module 16 point reworded without declaration", one('{ t: "Repeating spikes come at a nearly even interval', '{ t: "Repetitive spikes come at a nearly even interval'), 'curriculum'),
 ("the new module refers to another by number", one('the elements in Wave morphology and nomenclature', 'the elements in Module 04'), 'NUMBER'),
 # parts 7 and 8: the measurements drawn on the trace, the agreed corrections, and status epilepticus
 ("the 150 microvolt line loses its 'adult'", one('No anaesthetised adult cortex does that.', 'No anaesthetised cortex does that.'), 'curriculum'),
 ("an undeclared change inside the suppressed-stretch finder", one('sig[q[xh]] - sig[q[n + nh]] >= 5) continue;', 'sig[q[xh]] - sig[q[n + nh]] >= 6) continue;'), 'engine line'),
 ("an undeclared change to where an element begins", one('return k * period + period * 0.3; ', 'return k * period + period * 0.31; '), 'engine line'),
 ("the status point cites a source key that does not exist", one('case reports.", r: "thomas20"', 'case reports.", r: "thomas2020"'), 'ref'),
 ("the status point speaks in settled-fact language", one('and it takes an EEG to find it.', 'and it always takes an EEG to find it.'), 'settled-fact'),
 ("the status row on the card gives an order", one('or seizures for a fifth of any hour"],', 'or seizures for a fifth of any hour. Give a benzodiazepine"],'), 'management instruction'),
 ("the pop drill's explanation loses its 'adult' without declaration", one('no anaesthetised adult cortex produces that amplitude', 'no anaesthetised cortex produces that amplitude'), 'drill bank'),
 ("a status point reworded without declaration", one('{ t: "Status epilepticus on the EEG is seizure activity that carries on.', '{ t: "Status epilepticus on the EEG is seizure activity that continues.'), 'curriculum'),
]
ok = 0
for name, src, expect in MUT:
    fails = run(src)
    hit = [f for f in fails if expect.lower() in f.lower()]
    print(('CAUGHT ' if hit else 'MISSED ') + name + ' -> ' + (hit[0][:110] if hit else str(fails[:2])[:160]))
    ok += bool(hit)
print(f'{ok}/{len(MUT)} caught')
run(BASE)
