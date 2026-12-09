# v33: the theme gates are shown to bite. Each fault goes into a copy of the v33 source and must turn a named gate red.
# usage: python3 mutate_theme_v33.py <v32 app2.tsx> <v33 app2.tsx> <theme_gates_v33.py>
import subprocess, sys, tempfile, os
V32, V33, TG = sys.argv[1:4]
src = open(V33, encoding="utf8").read()
FAULTS = [
    ("a colour written into the new screen", "background: P.surface, color: P.ink,\n              border:", "background: \"#1a1d22\", color: P.ink,\n              border:", "no colour literal"),
    ("a new typeface", "const ask = <p style={{ fontFamily: UI,", "const ask = <p style={{ fontFamily: \"Georgia\",", "no new typeface"),
    ("an option below 44 px", "minHeight: 52, padding: \"12px 16px\"", "minHeight: 40, padding: \"12px 16px\"", "every raw button"),
    ("a paragraph in grey", "const body = { fontFamily: UI, fontSize: 15, lineHeight: 1.5, color: P.ink", "const body = { fontFamily: UI, fontSize: 15, lineHeight: 1.5, color: P.dim", "no paragraph is set in grey"),
    ("a hook inserted into App", "  const [inPrimer, setInPrimer] = useState(false);\n", "  const [inPrimer, setInPrimer] = useState(false);\n  const [inReplay, setInReplay] = useState(false);\n", "no hook added to or taken from App"),
    ("a teaching point changed", "At 45 minutes surgery is under way", "At 45 minutes the surgery is under way", "unchanged: the framework and the modules"),
    ("an undeclared line changed", "Run as a teaching session</Btn>", "Run it as a teaching session</Btn>", "gives v32 byte for byte"),
    ("the calls stored", "const choose = (k) => { if (picked || over) return;", "const choose = (k) => { localStorage.setItem(\"calls\", k); if (picked || over) return;", "nothing stored"),
]
caught = 0
for name, old, new, want in FAULTS:
    assert src.count(old) == 1, (name, src.count(old))
    d = tempfile.mkdtemp(); f = os.path.join(d, "app2.tsx"); open(f, "w", encoding="utf8").write(src.replace(old, new))
    out = subprocess.run(["python3", TG, V32, f], capture_output=True, text=True).stdout
    fails = [l for l in out.split("\n") if l.startswith("FAIL")]
    hit = any(want in l for l in fails); caught += hit
    print(("  caught " if hit else "  MISSED ") + name + " -> " + (want if hit else "; ".join(fails)[:160]))
print("%d of %d faults caught by the gate named for them" % (caught, len(FAULTS)))
sys.exit(0 if caught == len(FAULTS) else 1)
