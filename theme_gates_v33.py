#!/usr/bin/env python3
# v33 against v32, line by line. v32 is the source as committed on 9 December 2026 (the back link to the site included);
# v33 adds Your turn on the real case. Three blocks are new (the four moments, the strip of Your turn, its screen); the
# rest of the change is a declared list of lines. Taking the three blocks out and putting each declared line back as it
# was must give v32 byte for byte, so nothing else can have moved. Then the new code is held to the app's own rules:
# no colour outside THEMES, no new typeface, touch targets of 44 px, prose in ink, no new hook in an old component,
# nothing stored, nothing fetched, nothing memoised.
# usage: python3 theme_gates_v33.py <v32 app2.tsx> <v33 app2.tsx>
import re, sys

OLD, NEW = sys.argv[1], sys.argv[2]
v32 = open(OLD, encoding="utf8").read()
v33 = open(NEW, encoding="utf8").read()
P = F = 0


def gate(name, ok, detail=""):
    global P, F
    if ok:
        P += 1; print("PASS  " + name + ("  [" + detail + "]" if detail else ""))
    else:
        F += 1; print("FAIL  " + name + ("  [" + detail + "]" if detail else ""))


def block(text, start, stop):
    a = text.find(start)
    b = text.find(stop, a + 1) if a >= 0 else -1
    return (a, b) if a >= 0 and b > a else (-1, -1)


# ---------------------------------------------------------------- the three new blocks
B1 = block(v33, "\n\n/* v33, Your turn on the real case. Four of the eight stretches", "\n\n/* ===================== storage")
B2 = block(v33, "/* v33, the strip of the case for Your turn.", "function Control({ which, cfg, setCfg }) {")
B3 = block(v33, "/* v33, Your turn on the real case: a stretch at a time", 'function BenchScreen({ cfg, setCfg, narrow, band = "phone", tall }) {')
gate("the three new blocks are where they are declared, once each", all(b[0] >= 0 for b in (B1, B2, B3)) and v33.count("/* v33, Your turn on the real case. Four of") == 1
     and v33.count("function drawReplayStrip(") == 1 and v33.count("function ReplayStrip(") == 1 and v33.count("function Replay(") == 1)
new_code = "".join(v33[a:b] for a, b in (B1, B2, B3))
back = v33
for a, b in sorted((B1, B2, B3), reverse=True):
    back = back[:a] + back[b:]

# ---------------------------------------------------------------- the declared lines, as v33 has them and as v32 had them
LINES = [
    ("the home screen takes the way in",
     'function Home({ prog, onOpen, onSession, onReplay, band = "phone" }) {',
     'function Home({ prog, onOpen, onSession, band = "phone" }) {'),
    ("New in opens Your turn when it names it",
     '<button onClick={() => (WHATS_NEW.open === "replay" && onReplay ? onReplay() : onOpen(MODULES.findIndex((m) => m.id === WHATS_NEW.open), 0))} style={{',
     '<button onClick={() => onOpen(MODULES.findIndex((m) => m.id === WHATS_NEW.open), 0)} style={{'),
    ("the home screen's button for Your turn",
     '        <Btn kind="ghost" full onClick={onSession}>Run as a teaching session</Btn>\n        {onReplay ? <div style={{ marginTop: 10 }}><Btn kind="ghost" full onClick={onReplay}>Your turn: the real case</Btn></div> : null}\n',
     '        <Btn kind="ghost" full onClick={onSession}>Run as a teaching session</Btn>\n'),
    ("the module screen takes the way in",
     'function ModuleScreen({ mi, pi, setPi, cfg, setCfg, onBack, onDone, onReplay, narrow, band = "phone", tall }) {',
     'function ModuleScreen({ mi, pi, setPi, cfg, setCfg, onBack, onDone, narrow, band = "phone", tall }) {'),
    ("the last point of A real case leads on",
     '  // v33: the last point of A real case leads on to Your turn, where the same record is played without its figures\n'
     '  const replayBtn = mod.id === "realcase" && last && onReplay ? (\n'
     '      <div style={{ marginBottom: 14 }}><Btn kind="ghost" full onClick={onReplay}>Your turn: replay this case</Btn></div>\n'
     '  ) : null;\n\n  const nav = (\n',
     '  const nav = (\n'),
    ("the wide module layout carries it",
     '<div>{notesEl}{dots}{text}{look}{ctrl}{chans}{refLine}{replayBtn}{nav}</div>',
     '<div>{notesEl}{dots}{text}{look}{ctrl}{chans}{refLine}{nav}</div>'),
    ("the phone module layout carries it",
     '      {refLine}\n      {replayBtn}\n      {nav}\n',
     '      {refLine}\n      {nav}\n'),
    ("the app gives the home screen the way in",
     'onSession={() => { setMi(0); setPi(0); setInSession(true); }} onReplay={() => setView("replay")} />',
     'onSession={() => { setMi(0); setPi(0); setInSession(true); }} />'),
    ("the app gives the module screen the way in",
     'onBack={() => setView("home")} onDone={finishModule} onReplay={() => setView("replay")} />',
     'onBack={() => setView("home")} onDone={finishModule} />'),
    ("the app shows Your turn as a view of the Learn tab",
     '        {tab === "learn" && view === "replay" && (\n          <Replay cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall} onExit={() => setView("home")} />\n        )}\n',
     ''),
    ("a screen reader is told it has opened",
     '\n    : view === "replay" ? "Your turn, the real case"', ''),
    ("the version", 'const VERSION = "v33";', 'const VERSION = "v32";'),
    ("the date", 'const BUILT = "9 December 2026";', 'const BUILT = "4 December 2026";'),
    ("New in",
     'const WHATS_NEW = { text: "Your turn on the real case: the record stops at four moments, and you decide on the propofol before you see the BIS.", open: "replay" };',
     'const WHATS_NEW = { text: "A real anaesthetic from start to finish, real artefacts, more drills, and it now opens without a signal.", open: "realcase" };'),
]
for name, now, was in LINES:
    k = back.count(now)
    gate("declared: " + name, k == 1, "found %d times" % k)
    if k == 1:
        back = back.replace(now, was)
same = back == v32
first = next((i for i, (x, y) in enumerate(zip(back, v32)) if x != y), min(len(back), len(v32))) if not same else -1
gate("taking out the new blocks and putting back the declared lines gives v32 byte for byte", same,
     "" if same else "first difference at character %d: %r against %r" % (first, back[first:first + 60], v32[first:first + 60]))

# ---------------------------------------------------------------- what may not have moved, named for the reader
def between(text, a, b):
    i = text.find(a); j = text.find(b, i)
    return text[i:j] if i >= 0 and j > i else None


for name, a, b in [("the engine", "const FS = 128;", "const REFS = {"), ("the sources", "const REFS = {", "const FRAMEWORK = ["),
                   ("the framework and the modules", "const FRAMEWORK = [", "const AGENTS = "), ("the drills", "const DRILLS = [", "const LOOKUP = ["),
                   ("the recordings and the case", "const REAL = {", "const B64 = "), ("the themes", "const THEMES = {", "const P = {"),
                   ("the progress kept on the device", "const KEY_STORE", "function resolveCfg"), ("the basics primer", "const PRIMER_CARDS", "function PrimerScope")]:
    x, y = between(v32, a, b), between(v33, a, b)
    gate("unchanged: " + name, x is not None and x == y)

# ---------------------------------------------------------------- the new code against the app's own rules
gate("no colour literal in the new code: every colour is a theme token", not re.search(r"#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(", new_code),
     ", ".join(sorted(set(re.findall(r"#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)", new_code))))[:200])
fams = set(re.findall(r"fontFamily: ([A-Za-z_]+)", new_code)) | set(re.findall(r'"(?:\d+ )?" ?\+ ?\w+|px " \+ (\w+)', new_code)) - {""}
gate("no new typeface: the new code sets type in UI and MN only", set(re.findall(r"fontFamily: ([A-Za-z_]+)", new_code)) <= {"UI", "MN"}
     and not re.search(r"fontFamily: [\"']", new_code), ", ".join(sorted(set(re.findall(r"fontFamily: ([A-Za-z_\"']+)", new_code)))))
# every button of the new screen: a Btn (44 px and up) or a raw button with a height or a min-height of 44 and up
# each raw <button: its style object, read from the first "style={{" after it to the "}}" that closes it
raw = []
for mt in re.finditer(r"<button\b", new_code):
    i = new_code.find("style={{", mt.end())
    j = new_code.find("}}", i)
    if i > 0 and j > i and new_code.find("<button", mt.end()) in (-1,) + tuple(range(j, len(new_code) + 1)):
        raw.append(new_code[i:j])
sizes = [int(m) for s in raw for m in re.findall(r"(?:minHeight|height): (\d+)", s)]
gate("every raw button in the new code is at least 44 px tall", len(raw) >= 2 and all(any(int(h) >= 44 for h in re.findall(r"(?:minHeight|height): (\d+)", s)) for s in raw), "heights %s" % sizes)
# prose in ink: a grey style may set only a label (uppercase or bold) or monospaced metadata
# every style object that can come out grey, whether written into a style={{ }} or kept in a named const
grey = [s for s in re.findall(r"\{([^{}]*color: [^{},]*P\.dim[^{}]*)\}", new_code)]
bad = [s for s in grey if "MN" not in s and "uppercase" not in s and "fontWeight: 700" not in s]
gate("no paragraph is set in grey: the new code's grey is labels and monospaced notes only", not bad, " | ".join(b[:80] for b in bad))
ink_prose = re.findall(r"fontSize: 15[^}]*color: P\.ink|color: P\.ink[^}]*fontSize: 15", new_code)
gate("the reveal and the summary are set in ink at 15 px", len(ink_prose) >= 2 and "const body = { fontFamily: UI, fontSize: 15, lineHeight: 1.5, color: P.ink" in new_code)
for name, pat in [("nothing stored", r"localStorage|saveProgress|persist\(|window\.storage"), ("nothing fetched and no address", r"fetch\(|XMLHttpRequest|https?:|new Image\("),
                  ("nothing memoised", r"React\.memo|useMemo|PureComponent|shouldComponentUpdate")]:
    gate("the new code: " + name, not re.search(pat, new_code))
gate("nothing memoised anywhere in the app", not re.search(r"React\.memo|useMemo|PureComponent|shouldComponentUpdate", v33))


def hooks(text, fn):
    i = text.find("function %s(" % fn)
    j = text.find("\nfunction ", i + 10)
    k = text.find("\nexport ", i + 10)
    j = min(x for x in (j, k, len(text)) if x > i)
    return re.findall(r"\buse(?:State|Effect|Ref|Callback|Viewport|Kept)\(", text[i:j])


for fn in ("App", "Home", "ModuleScreen", "Scope", "CaseStrip", "DrillScreen"):
    gate("no hook added to or taken from " + fn + ": the smoke test seeds hooks by order", hooks(v32, fn) == hooks(v33, fn), "%d hooks" % len(hooks(v33, fn)))
gate("the version is v33, built on 9 December 2026", 'const VERSION = "v33";' in v33 and 'const BUILT = "9 December 2026";' in v33)
gate("New in names Your turn and the home screen opens it", 'open: "replay" };' in v33 and 'WHATS_NEW.open === "replay" && onReplay ? onReplay()' in v33)
gate("Your turn is a view of the Learn tab, with the tab bar under it", 'tab === "learn" && view === "replay" && (' in v33 and v33.count("<Replay ") == 1)
gate("leaving Your turn lets the trace run again", 'const leave = () => { setCfg((c) => ({ ...c, paused: false })); onExit(); };' in new_code)

print("\n%d PASS, %d FAIL" % (P, F))
sys.exit(1 if F else 0)
