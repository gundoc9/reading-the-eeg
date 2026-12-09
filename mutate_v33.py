# v33: the gates for Your turn are shown to bite. Each fault below is put into a copy of the v33 source, gates9.js is
# run on it, and the fault must be caught by the gate named beside it. A gate that passes a fault it was written for
# is a gate that could not see it.
# usage: python3 mutate_v33.py <v33 app2.tsx> <gates9.js> [reference_v33.json]
import os, re, shutil, subprocess, sys, tempfile

SRC, GATES = sys.argv[1], sys.argv[2]
REF = sys.argv[3] if len(sys.argv) > 3 else "/home/claude/v31/data3/reference_v33.json"
src = open(SRC, encoding="utf8").read()
FAULTS = [
    ("13: a BIS figure misquoted", "BIS 61 to 80, with", "BIS 61 to 81, with", "13: during the minute"),
    ("13: the next change misdated", "Neither drug was changed again until 33 minutes", "Neither drug was changed again until 35 minutes", "13: neither drug was changed again"),
    ("13: the time since induction wrong", "about four minutes after the propofol", "about six minutes after the propofol", "13: about four minutes"),
    ("13: the BIS put in the wrong decade", "mostly in the 60s for the first ten minutes", "mostly in the 50s for the first ten minutes", "13: BIS mostly in the 60s"),
    ("45: what followed runs into the next moment", "to: 3615,", "to: 3800,", "what followed runs past the minute on screen"),
    ("45: the delay misquoted", "Nothing for four more minutes.", "Nothing for six more minutes.", "45: nothing for four more minutes"),
    ("45: the BIS after the change misquoted", "mostly in the 40s by ten minutes after it", "mostly in the 50s by ten minutes after it", "45: the BIS mostly in the 30s"),
    ("45: the remifentanil said to move", "and the remifentanil was left as it was.", "and the remifentanil was lowered with it.", "45: the remifentanil was left as it was"),
    ("62: what was done marked wrong", 'done: "leave", tag: "What was done"', 'done: "lower", tag: "What was done"', "the tag and the summary line agree"),
    ("62: the quiet spell misquoted", "Neither drug was changed for the next nine minutes.", "Neither drug was changed for the next twelve minutes.", "62: neither drug was changed"),
    ("62: the event's return misdated", "The event came back at 72 minutes.", "The event came back at 74 minutes.", "62: the event returns every ten minutes"),
    ("85: the remifentanil misdated", "The remifentanil followed at 87 minutes.", "The remifentanil followed at 86 minutes.", "85: the remifentanil followed"),
    ("85: the fall misquoted", "fell from 1.8 to 1.7 µg/ml during this minute and went on", "fell from 1.8 to 1.5 µg/ml during this minute and went on", "85: the propofol was already coming down"),
    ("85: the waking BIS misquoted", "and the BIS rose to the mid 80s.", "and the BIS rose to the low 90s.", "85: two minutes later he was waking"),
    ("a figure before a choice", 'say: "A minute at 45 minutes. Surgery started at 31 minutes."', 'say: "A minute at 45 minutes. Surgery started at 31 minutes, BIS 35."', "nothing said before a choice gives a figure"),
    ("a name before a choice", 'say: "A minute at 85 minutes, the last of the four."', 'say: "A minute at 85 minutes, the last of the four, lightening."', "nothing said before a choice names the stretch"),
    ("settled-fact language", "and the BIS rose slowly:", "and the BIS always rose slowly:", "no sentence uses settled-fact language"),
    ("the scope not blind", "<Scope cfg={cfg} trace={sh} spec={sh} blind onPause=", "<Scope cfg={cfg} trace={sh} spec={sh} onPause=", "the scope is blind"),
    ("the strip shown before a choice", "<ReplayStrip at={at} to={picked ? m.to : 0}", "<ReplayStrip at={at} to={m.to}", "the scope is blind and the strip kept back"),
    ("a moment on the wrong stretch", '{ rec: "k6", min: 85,', '{ rec: "k7", min: 85,', "four moments, on four stretches"),
]
work = tempfile.mkdtemp(prefix="mut33-")
shutil.copy(GATES, os.path.join(work, "gates9.mjs"))
env = dict(os.environ, REF33=REF)


def run(text):
    open(os.path.join(work, "app2.jsx"), "w", encoding="utf8").write(text)
    r = subprocess.run(["node", "gates9.mjs"], cwd=work, capture_output=True, text=True, env=env)
    return [l for l in r.stdout.split("\n") if l.startswith("  FAIL")], r.stdout


fails, out = run(src)
assert not fails, "the unchanged v33 source must pass first:\n" + "\n".join(fails)
print("unchanged v33: all gates pass (%s)" % out.strip().split("\n")[-1])
caught = 0
for name, old, new, want in FAULTS:
    assert src.count(old) == 1, "%s: the text to change is found %d times" % (name, src.count(old))
    fails, _ = run(src.replace(old, new))
    hit = any(want in f for f in fails)
    caught += hit
    print(("  caught " if hit else "  MISSED ") + name + " -> " + (want if hit else "fired: " + "; ".join(f.strip()[:70] for f in fails[:3]) or "nothing"))
print("%d of %d faults caught by the gate named for them" % (caught, len(FAULTS)))
sys.exit(0 if caught == len(FAULTS) else 1)
