# Reading the EEG — handoff

**Current build: v33, 9 December 2026.** 17 modules, 141 teaching points, 71 drills, 159 minutes, a 31-card basics primer, and Your turn on the real case.
The source is `app2.tsx`. `app2.jsx` is the old v29 source, kept for reference only: do not rebuild from it.

## What v33 added to v32

**Your turn on the real case.** Four of the eight stretches of A real case (k3, k4, k5 and k6: minutes 13, 45, 62 and 85) are played again with the scope blind (no name, no ribbon, no monitor figures) and under a strip of the case that runs only as far as the minute on screen, with the BIS and the pump's estimate kept back. Each asks "What would you do with the propofol now?" (Lower it, Leave it, Raise it). A choice is not scored: it is set beside what was done, the monitor's figures for that minute, and what followed, and the strip then runs on to the end of what followed (`to`, in seconds of the recording). A summary sets the four calls beside what was done, and says that the record shows what was done, not what should have been done, and not why. Nothing is stored.

- `REPLAY`, `REPLAY_Q` and `REPLAY_CHOICES` sit after the case's helpers, before storage. `drawReplayStrip` and `ReplayStrip` sit after `CaseStrip`, and `Replay` before `BenchScreen`. The strip uses the case strip's sizes, rows, picture and colours; the mark goes down before the levels are written, so it passes behind them, as on the case strip.
- It is a view of the Learn tab (`view === "replay"`), so no hook was added to `App`. Three ways in: New in (`WHATS_NEW.open === "replay"`), a button under Run as a teaching session on the home screen, and a button on the last point of A real case only (`onReplay`).
- On a phone the strip comes under the three answers, where what followed is drawn once a choice is made; on a wide screen it stands under the scope.
- The remifentanil is quoted only as a direction and a minute, never as a figure, and its track is not in the app. The case's extract carries it per second (`rf40` in `case4165.npz`).

**Its gates.** `gates9.js` (37 gates) holds every figure the four moments quote to the app's own tables and to `data3/reference_v33.json`: the per-second BIS and the pump's estimates of propofol and remifentanil, written from `case4165.npz` by `data3/mk_reference33.py`, which shares no code with the app. It also holds that nothing said before a choice gives a figure of the monitor or the pump or names the stretch, that the scope is blind and the strip kept back in the screen itself, and that each `to` stops before the next moment begins. `mutate_v33.py` puts 20 faults into copies of the source and each is caught by the gate named for it. `theme_gates_v33.py` (43) takes the three new blocks out of v33, puts the 14 declared lines back as they were, and must get v32 byte for byte; it then holds the new code to colours from THEMES only, the UI and MN faces, buttons of 44 px and more, prose in ink, no hook added to an old component, and nothing stored, fetched or memoised. `mutate_theme_v33.py`: 8 faults, 8 caught.

**Results on the v33 build.** Signal 166, case 123, Your turn 37, content 36, smoke 21, theme 43. In Chromium: `sweep_replay.cjs` 105 of 105 at 440 x 800, 390 x 844, 360 x 640, 820 x 1180 and 1728 x 1000, and in the paper theme; the v32 browser checks with the version moved on by one (`sweep_case33.cjs` 196 at 390 x 844, 440 x 956 and 197 at 820 x 1180, `about_check33.cjs` 23, `test_offline33.cjs` 23) and unchanged (`sweep_m17.cjs` 29, `statements_check.cjs` 11, `realtime_check.cjs` 9). Two results are the checks', not the page's: `sweep_case.cjs` at 1728 x 1000 fails the same eight empty-column probes on v32 and on v33, and `clock_check.cjs` run for 20 s a rate fails the same one line on both (it is meant to be run for 60).

## Changing v33 safely

- A sentence of `REPLAY` that quotes a figure is tied to that figure by `gates9.js`. Change the two together, and run `mutate_v33.py` after changing a gate.
- `to` must stop before the next moment's stretch begins, or at the end of the case, so that a reveal never shows the next moment's own minute.
- `say`, the words before a choice, gives no figure of the monitor or the pump and does not name the stretch.
- The scope in Your turn is always `blind`, and the strip is given `to` only once a choice has been made.
- `run_gates33.sh <folder with these files> <folder holding data3 and data>` runs every suite; `data3` and `data` are kept on the author's Mac with the working files.

Kept on the author's Mac in `Downloads/Reading the EEG v33`, not in the repository: `patch_v33.py` (v32 to v33), `data3/mk_reference33.py` and `data3/reference_v33.json`, the browser checks (`sweep_replay.cjs`, `sweep_case33.cjs`, `about_check33.cjs`, `test_offline33.cjs`), the pictures of the checks, and `NOTES.md`.

---

**v32, 4 December 2026, and the back link of 9 December 2026** are described below.

**11 December 2026:** the “‹ ganeshsivasankara.com” link that headed the two opening screens from 9 December (`SiteBack`) was taken out again at Dr Sivasankara's word. The Before you start line reads “Links open in a new tab” as it did before, and `theme_gates_v32.py` checks for those words. With the link gone, `theme_gates_v33.py` is run against the v32 source of 4 December (commit bd2aed0), the one without the link, and passes 43 of 43; every other suite passes as on the v33 build (signal 166, case 123, Your turn 37, content 36, smoke 21), and a fresh build from `app2.tsx` gives `index.html` byte for byte.

## What v32 added to v31

1. **A real case, start to finish** (module 17). VitalDB case 4165, a man of 38 on propofol and remifentanil (no volatile, no nitrous oxide), followed in eight stretches of 62 or 74 seconds: awake, induction, after induction, maintenance, an interruption, lightening, emergence, awake again. Carried inside `app2.tsx` with the monitor's BIS, EMG and SR and the pump's propofol estimate for every second, and the spectrogram of his whole recording in columns of ten seconds.
2. **A strip of the whole case.** Spectrogram, BIS (40 to 60 shaded) and propofol estimate on one clock, with two arrows that step through the eight stretches. A ribbon over the trace shows the same recording with a mark at the stretch on screen.
3. **A stretch plays from its beginning.** A line marks the place on the trace and the spectrogram, the three seconds of spectrogram after it are left empty, and "starts again" is written where a stretch runs over its end. Each stretch has its own fixed vertical scale.
4. **Three real artefacts** at the end of What is not the brain: muscle after waking, eye movement before induction, and the event that returns every 610 seconds. The database does not label that event; the wording gives it as a reading of its ten-minute clock, with Harada 2021 as the source for the monitor's ten-minute impedance check.
5. **Eleven drills** appended: eight on the case, three on the recordings of Real records.
6. **Use without a signal.** `sw.js`, beside `index.html`, keeps a copy of the page and its icon. Network first, the copy after four seconds or on failure. It is registered only at the page's own address: not from a file, not in a frame. About says whether this device holds a copy.
7. **Counts that cannot go stale.** The number of modules on the opening screen and in the link-preview description is counted from the list.
8. **The build stops on a syntax error.** The compiler emits a page even from a source it cannot parse.
9. **A second of clock draws a second of record.** The scope and the basics cards each worked out the samples a frame owed and dropped the fraction, so a trace ran at 120 samples a second against a record's 128, in every version up to v31. The fraction is now carried to the next frame (`SCOPE.owed`, and `owed` on a basics card's state). The scope's spectrogram is moved on by the samples drawn, so a column is 32 samples of record on every screen, as it already was in the opening history and on the basics cards. The engine is untouched: this is how fast its samples are asked for.
10. **The link preview names the site.** `SITE` in `build_html.py` is `https://ganeshsivasankara.com/reading-the-eeg/`, so the card of a shared link gives that address and takes its picture from it. It was the github.io address, which redirects. This went live in a second commit on 4 December 2026 and changes three tags in the head of the page and nothing else: the version is still v32. The build fails if the three tags disagree or name the github.io address for this app.
11. **About gives the author's other apps at his site.** The three addresses under More from the same author are `ganeshsivasankara.com/reading-the-clot`, `/cannulation-geometry` and `/how-the-ai-works` (`SAME_AUTHOR` and `OUTBOUND` in `app2.tsx`). The address shown is also the key of its link, and an address with no link behind it is drawn as plain text, so `gates8.js` holds the two lists to each other. The page as built names no github.io address, and the build fails if it does. This went live in a third commit on 4 December 2026 and changes six lines of the source: the version is still v32.
12. **Two sentences say where the real recordings now are.** More, Sources opened with "Apart from the recordings in Real records", and Real records (module 15) opened with "Everything before this module was drawn". Both dated from v31 and were missed when v32 put recordings into modules 05 and 17; he found the gap by asking where VitalDB had been used. Sources now excepts "the recordings from real patients", as About and the opening screen do, and Real records names the three real artefacts of What is not the brain. The note at the top of `app2.tsx` no longer says that no patient data is used. This went live in a fourth commit on 4 December 2026: the version is still v32.

## Files in the repository (v32)

As for v31 below, with these changes: `sw.js` (new, served beside the page, and the worker's source: `build_html.py` reads it from beside itself), `gates8.js` (new: 123 gates that hold the case to the database's own numbers, the wording to the case, the clock to a clock, the links in About to the addresses shown, and what the app says about its real recordings to where they are), `smoke.cjs` (21 runtime gates), `theme_gates_v32.py`, `mutate_v32.py` (112 deliberate faults in six rounds, each caught by a named check), and `run_gates.sh`, which now runs `gates8.js` and the v32 theme gates: 370 gates and the 21 runtime ones. `gates8.js` reads `data3/reference_v32.json`, which is kept on the author's Mac with the rest of the working files.

Kept on the author's Mac in `Downloads/Reading the EEG v32`, not in the repository: the six patch scripts that turn v31 into v32 (`patch/p11` to `p16`), the extract of the case and its builders, the browser checks (`sweep_case.cjs`, `clock_check.cjs`, `realtime_check.cjs`, `test_offline.cjs`, `about_check.cjs`, `statements_check.cjs`), the wording sheet he approved, and `NOTES.md`.

## Changing v32 safely

- The engine is untouched since v31: `engine.js` and the engine block of `app2.tsx` still match line for line.
- The tables of the case are generated: `data3/build_case.py` makes them from the extract, and `patch/p11_realcase.py` writes them into the source. Do not edit them by hand. `data3/mk_reference.py` makes the independent reference that `gates8.js` checks them against.
- A sentence in module 17 that quotes a figure is tied to that figure by a gate. Change the two together.
- The name of the worker's store, `reading-the-eeg-1`, is in `sw.js` and in `app2.tsx`. The build fails if they differ. Change it only to throw away every kept copy.
- GitHub Pages lets a browser reuse a page for ten minutes, so a new version can take that long to show, with or without the worker.
- Real recordings are played in three modules: 05, 15 and 17. `gates8.js` counts them from the points themselves. If a recording is put into another module, the first point of Real records, the coverage map's row CI2 and that gate must change with it, and every sentence that says the waveforms are synthesised must go on excepting "the recordings from real patients" and naming no one module.
- After any change to the scope or the strip, run `sweep_case.cjs` at phone, iPad and Mac size, and `test_offline.cjs` after any change to `sw.js`.
- After any change to a frame loop (the scope's `step`, the basics cards' `pAdvance`), run `clock_check.cjs`, which hands out frames at 12, 30, 60 and 120 a second with motion as usual and at 30, 60, 90 and 120 with motion reduced, and `realtime_check.cjs`, which reads a wall clock. A minute of frames must draw a minute of record and 240 columns.
- Two limits of the scope are older than v32 and were left alone. It does not catch up a gap of more than a tenth of a second between frames, so that a tab coming back from the background does not race. With motion reduced it draws at most twelve times a second. Together they mean that a screen giving fewer than about twelve frames a second falls behind the clock.
- The browser checks read the caption of a stretch in the frame in which the scope works out a column, because the caption is refreshed with each column, four times a second.

## Still open after v32

- The case is one adult. No open paediatric recordings are held.
- Diathermy is not in the app: the database does not mark it, and nothing in the recordings could honestly be called it.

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
