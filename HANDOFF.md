# Reading the EEG — handoff

**Current build: v31, 4 December 2026.** 16 modules, 128 teaching points, 60 drills, 148 minutes, and a 31-card basics primer.
The source is `app2.tsx`. `app2.jsx` is the old v29 source, kept for reference only: do not rebuild from it.

## What v31 added to v30

1. **Real records** (module 15). Nine short stretches of frontal EEG from the VitalDB open dataset (Lee 2022, CC BY 4.0), cut, centred and joined so each repeats, and carried inside `app2.tsx`. Each shows the monitor's own BIS and SR. Three drills. No recording from the picture study is in the app.
2. **Drawn waves that look recorded.** A sustained rhythm fills its band, bursts come at uneven intervals, the gap between slow-delta and alpha is filled, muscle has no ruled lines. Six figures quoted in the text were re-measured on the new drawing.
3. **Spikes and seizures** (module 16). A spike as a named element, spikes now and then, repeating spikes, and a seizure drawn from the ACNS 2021 definition and labelled as drawn. Two points on status epilepticus. Four drills, a reference card, eight sources. Bench can lay the patterns over any state.
4. **Measurements drawn on the trace.** A single element carries its width under it. Each stretch of a drawn burst suppression that stays within 5 µV for half a second carries a bracket, and the longest in view the words "under 5 µV". Real recordings, a record with no bursts, and the basics cards are not marked.
5. **Elements as long as their captions say.** The measure used to add 0.1 s, so each element was drawn that much short. Each now eases in and out.
6. **Small corrections.** Mains is found on the trace (the spectrogram stops at 40 Hz); module checks draw their questions at random; a "New in v31" line on the home screen; "adult" on the three lines that say no anaesthetised cortex passes 150 µV; basics cards 17 and 18 quote 900 and 140 ms.

## Files in the repository

| File | What it is |
|---|---|
| `index.html` | the built page; this is what the live site serves |
| `app2.tsx` | the source: engine, recordings, curriculum, drills, primer, UI |
| `engine.js` | the reference engine. The engine block inside `app2.tsx` matches it line for line, apart from `export` |
| `mini.js`, `build_html.py` | the renderer and the build script |
| `gates.js` to `gates7.js` | 166 signal gates. `gates7.js` covers the measurements drawn on the trace |
| `content_gates.cjs`, `smoke.cjs` | 36 curriculum gates and 17 runtime gates |
| `theme_gates_v31.py` | 45 gates that hold v31 against v30 line by line: every changed engine or curriculum line is declared with its reason |
| `mutate_engine_v31.py`, `mutate_v31.py` | 35 and 25 deliberate faults, each caught by a named gate |
| `run_gates.sh` | runs every suite |

Kept on the author's Mac in `Downloads/Reading the EEG v31`, not in the repository: the nine patch scripts that turn v30 into v31 (`patch/p1` to `p9`), the VitalDB extract and its builder, the browser sweeps, the wording sheet he approved, and `NOTES.md`. The paths inside the gate and mutation scripts are those of the session that wrote them.

## Changing v31 safely

Section 4 below still gives the order. In addition:

- The app's engine block must stay level with `engine.js`. Patch both with the same edit and compare them before anything else.
- `transient()` places an element by the clock alone. The scope moves its own clock on when an element screen opens, so no engine state is involved and the basics cards are unaffected. Keep it that way.
- The smoke test seeds `useState` by call order: append a hook, never insert one.
- After any change to the scope, run the browser sweep that reads the canvas (`sweep_m17.cjs` on the Mac) at phone, iPad and Mac size. It holds each drawn bracket against the pixels of the trace.
- The page is put live by committing through GitHub's web pages from a signed-in browser. A push from a Claude session is refused: the repository is not linked.

## Still open after v31

- Real recordings are adult only. No open paediatric recordings are held.
- Spikes and seizures are drawn, not recorded, and the screen says so.
- Electrode application, impedance and filters, and live artefact mitigation, are still not taught.
- There is still no validated assessment, and the coverage map is still self-assessed.
- Gibert 2012 and Miao 2022 were read as abstracts and are flagged on screen.

---

Everything below describes v14 and v30 and is kept as history.

**v30, 26 October 2026:** the paragraph repeated on five primer band cards cut (it stays on Slow), one drill option reworded (module 12, SEF95 near 28 Hz), one word in The index primer card.

**Current build: v14.** 14 modules, 104 teaching points, 46 drills, 131 minutes.
173 gates across seven suites, all green.

Opens on a first-run landing screen with a live scope as the hero; after that it
goes straight to the module list. Reachable again from More > About.

Attributed to Dr Ganesh Sivasankara on the landing, in More > About and in the
page metadata. No hospital or institution is named anywhere — this is a personal
teaching resource, not a departmental one, and a gate enforces both.

---

## 1. Re-attach these to continue

Nothing persists between sessions. To carry on building, re-upload:

| File | What it is | Without it |
|---|---|---|
| `eeg-teaching-programme-v14.jsx` | the app: engine, curriculum, framework, drills, UI | everything is rebuilt from scratch |
| `engine.mjs` | the reference signal engine; the app's copy is spliced from this | the science has to be re-derived and re-tuned |
| `gates.mjs` `gates2.mjs` `gates3.mjs` `gates4.mjs` | 85 signal gates | no way to prove a change did not break the physiology |
| `content_gates.cjs` | 27 curriculum and framework gates | cross-references and overclaims go unchecked |
| `smoke.cjs` | 16 runtime gates | undefined names and dead screens ship |
| `mini.js` `mini_test.cjs` | the hand-written renderer and its 13 tests | the standalone page cannot be rebuilt |
| `build_html.py` | regenerates `reading-the-eeg.html` from source | no distributable file |

`reading-the-eeg.html` is the deliverable. It is generated, so it does not need
re-uploading unless it is the only copy left.

---

## 2. Papers already held — do NOT re-upload

All extracted, all cited in the app, all flags removed.

- **Berger-Estilita 2026**, Eur J Anaesthesiol 43:1-12 — ESAIC Delphi consensus, 58 learning outcomes. The app's Framework tab maps against it.
- **Yoon 2025**, Pediatr Anesth 35:294-301, doi 10.1111/pan.15058 — n=50, 4-24 months. Index falsely high in 70% of children, 28% of maintenance. The false-positive vs true-emergence discriminator.
- **Markus 2026**, Pediatr Anesth 36:641-649, doi 10.1002/pan.70156 — n=147, 1 month to 8 years, Narcotrend. Delta predominant in every age group *awake*. Six-month threshold for alpha and beta.
- **Derylo 2026**, Pediatr Anesth 36:164-172, doi 10.1111/pan.70080 — 9 RCTs, 730 patients. **Under-2s excluded.**
- **Bong & Yuan 2026**, Anesth Analg 142:1155-1168, doi 10.1213/ANE.0000000000007230 — age-stratified reliability table and SEF95 targets.

Held from earlier sessions, not as PDFs but with parameters extracted and gated:
Purdon 2015 Part I; Guay 2025 Part 2; Prerau 2017; Akeju 2014 (×2) and 2016;
Akeju & Brown 2017.

---

## 3. Still open

**Two citations remain incomplete**, and both are cosmetic — they change a
reference line, not a teaching claim:

- **Long 2022** — RCT, sevoflurane requirements under EEG guidance. Probably Long MHY, Lim EHL, Balanza GA, Allen JC, Purdon PL, Bong CL, *J Clin Anesth* 2022;81:110913. **Verify before asserting.**
- **Kratzer & Davidson 2025** — no details held.

Also flagged in-app and unlikely to change:
- **Purdon PNAS 2013** — cited second-hand through Purdon 2015 and Guay 2025.
- **Display convention** — negative-up polarity, clinical convention, not in a held source.
- **Three drug combinations** — interpolated from single-agent signatures, declared as such on screen.

**Not fixed, and named honestly in the app:**
electrode application, impedance and filters; live artefact mitigation; real
clinical recordings; epileptiform activity. These need a monitor and real
records, not more synthesis.

**Not fixed, from the stress tests:**
no validated assessment; one linear path for a mixed-level group; the coverage
map is self-assessed; the renderer has never run in a real browser.

---

## 4. How to change anything safely

The order matters. Two shipped faults came from getting it wrong.

1. Edit `engine.mjs`, never the copy inside the app.
2. Run `gates.mjs` `gates2.mjs` `gates3.mjs` `gates4.mjs`.
3. **Re-splice the engine into the app** — extract from `export const FS = 128;`
   to the end, strip `export `, convert `makeEngine` to return a bare function,
   remove the `record()` helper by locating its own closing brace. Assert every
   expected symbol survives.
4. Run every suite again *against the engine as it exists inside the app file*,
   not against `engine.mjs`.
5. `tsc --noEmit --jsx preserve` and grep for **TS2304 and TS2552** — undefined
   names. Do not filter to TS1xxx.
6. `node smoke.cjs`, `node content_gates.cjs`.
7. `python3 build_html.py`, then extract the renderer and app back out of the
   built HTML and run `mini_test.cjs` against those.

**Every scripted string replace must assert `count(old) == 1` before patching.**
Four silent no-ops have happened, one of them an indentation mismatch that let a
whole feature quietly not exist.

---

## 5. Standing rules earned the hard way

- A gate that passes may have been structurally unable to see the fault. When one passes, ask what it could not look at.
- Measure a component in isolation before measuring it inside a record. A whole-record measurement nearly let a completely absent artefact through.
- A share-of-total metric silently reports on everything else in the record. Use peak-against-shoulders instead.
- Never re-declare a string a gate is checking; read it from the module that draws it.
- Cross-reference modules by **title**, never by number. Five of seven numeric references were wrong after two renumberings.
- Before claiming a topic is covered, check how many points *demonstrate* it and whether the engine can *draw* what the words name. Three separate gaps were found this way.
- Warm a benchmark before comparing. An unwarmed measurement said a 59% speed-up was a slowdown.
- The reference tab states criteria, never management instructions. A gate enforces it.

---

## 6. Positioning, if it comes up

The app is **pre-work**, not a competitor to PALNET (pedseeg.com). They have the
two things synthesis cannot give: real case recordings and hands-on teaching at
the machine. The value here is doing the vocabulary, bands, morphology and
pattern recognition beforehand, so time with real records is not spent on what
alpha is.

It cannot certify anyone against the ESAIC outcomes — that paper sets no
assessment standard.

Departmental sign-off is the sensible bar before formal teaching use, because
the modules do give management guidance. No patient data touches it; progress is
per-device in `localStorage`.

---

## 7. Live site

**https://gundoc9.github.io/reading-the-eeg/** and **https://ganeshsivasankara.com/reading-the-eeg/**

Hosted on GitHub Pages from the repository `gundoc9/reading-the-eeg`, public,
licensed CC BY-NC-ND 4.0. `index.html` in the repository root is the built page.

To update it: rebuild with `build_html.py`, then upload the new `index.html`
over the old one. Everyone with the link gets the new version.

Two notes worth keeping:

- iOS Files and Mail previews **do not run JavaScript**. A local copy of the HTML
  shows only the page background on an iPhone or iPad. This is not a fault in the
  file and cannot be fixed in the file — the URL is the only route that works on
  a phone. Do not send anyone a local copy to test.
- The page is self-diagnosing. If it ever fails to start it prints a block naming
  whether the renderer loaded, whether the app script finished, and what threw.
  That block is what to report.
