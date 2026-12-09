import React, { useState, useEffect, useRef, useCallback } from "react";

/* ==========================================================================
   Reading the EEG — a teaching instrument for anaesthesia residents.

   Modules are mapped to the learning outcomes in Berger-Estilita et al.,
   Eur J Anaesthesiol 2026;43:1-12 (ESAIC Delphi consensus). Codes shown
   on each module are that paper's item codes.

   Waveforms are SYNTHESISED from published parameters, apart from the recordings
   from real patients (the REAL table below). Those are cut from the VitalDB open
   dataset (Lee 2022, CC BY 4.0) and are labelled as real wherever they are shown.
   ========================================================================== */

/* The v1 palette and its three font constants used to live here. Nothing has
   referenced them since the phone-first rebuild — measured at 0 uses — and a
   second dead palette beside a live theme table is a trap for the next edit. */

/* ===================== signal engine ======================================
   Verified byte-identical to engine.mjs, the reference that passes the
   55-gate suite (gates.mjs + gates2.mjs). Do not edit here — edit the
   reference, re-run the gates, and re-extract.
   ========================================================================= */

const FS = 128;

const BANDS = {
  slow:  [0.1, 1],
  delta: [1, 4],
  theta: [4, 8],
  alpha: [8, 12],
  beta:  [13, 25],
  gamma: [25, 45],
};

// ---- deterministic smooth noise -------------------------------------------
function hash(n) {
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function vnoise(seed, x) {
  const i = Math.floor(x), f = x - i;
  const a = hash(i + seed * 1000), b = hash(i + 1 + seed * 1000);
  const u = f * f * (3 - 2 * f);
  return a * (1 - u) + b * u;
}
// pulse train with jittered period; returns 0..1 envelope with soft edges
function pulses(seed, t, period, dur, edge = 0.12) {
  const idx = Math.floor(t / period);
  const jit = (hash(idx + seed * 7717) - 0.5) * period * 0.5;
  const start = idx * period + jit;
  const dj = dur * (0.75 + 0.5 * hash(idx + seed * 331));
  const u = t - start;
  if (u < 0 || u > dj) return 0;
  const r = Math.min(u, dj - u) / edge;
  return Math.max(0, Math.min(1, r));
}

// ---- a rhythm is a band, not a line ----------------------------------------
// Each rhythm of a state is drawn as NB_K partials spread across its band, each
// with a fixed frequency and phase of its own. Their sum waxes, wanes and wanders
// as a recorded rhythm does; a single sine drew a ruled line. NB_GAIN sets the
// size: the larger cycles reach the amplitude the state declares, as the sine
// did on every cycle, so a state's peak-to-peak stays close to what it was.
const NB_K = 16;
const NB_GAIN = 0.76;
const _nb = new Map();
function partials(f, bw) {
  const key = f * 1000 + bw;
  let p = _nb.get(key);
  if (p) return p;
  const fk = [], ph = [], wk = [];
  let s = 0;
  for (let k = 0; k < NB_K; k++) {
    // one partial in each slice of the band, placed at random inside its slice
    const u = (k + hash(f * 31 + k * 7.3 + 575)) / NB_K * 2 - 1;
    fk.push(Math.max(0.12, f + u * bw / 2));
    ph.push(hash(f * 17 + k * 3.1 + 575) * 6.2832);
    const v = Math.exp(-0.8 * u * u);
    wk.push(v); s += v * v;
  }
  p = { fk, ph, wk: wk.map((v) => NB_GAIN * v / Math.sqrt(s)) };
  _nb.set(key, p);
  return p;
}
// how wide each band is drawn, in Hz
function bandWidth(f) { return f < 1.5 ? 1.1 : f < 4 ? 1.4 : f < 8 ? 2.2 : f < 13 ? 3.0 : f < 25 ? 5.0 : 5.0; }
function rhythm(f, t, shape, bw) {
  const p = partials(f, bw);
  let v = 0;
  for (let k = 0; k < NB_K; k++) {
    const th = 2 * Math.PI * p.fk[k] * t + p.ph[k];
    // slow waves are not sinusoidal: second harmonic sharpens the down state
    v += p.wk[k] * (shape === 'slow' ? Math.sin(th) + 0.3 * Math.sin(2 * th + 1.2) : Math.sin(th));
  }
  return v;
}

// ---- channel weighting ----------------------------------------------------
// frontal vs occipital gain per band, per condition.
// Awake alpha is the posterior dominant rhythm; propofol/sevo alpha is frontal
// (anteriorisation, Purdon PNAS 2013). ch: 0 = frontal, 1 = occipital.
function chGain(topo, ch) {
  // topo: 'front' | 'back' | 'flat'
  if (topo === 'front') return ch === 0 ? 1.0 : 0.26;
  if (topo === 'back') return ch === 0 ? 0.38 : 1.0;
  return ch === 0 ? 1.0 : 0.9;
}

// ---- age model ------------------------------------------------------------
// Guay 2025: frontal alpha emerges in sedated infants around 4-5 months,
// power peaks about 6-8 yr, then declines with age, indiscernible in some elderly.
function alphaAge(age) {
  if (age < 0.35) return 0.0;
  if (age < 1) return 0.35 * (age - 0.35) / 0.65;
  if (age < 7) return 0.35 + 0.65 * (age - 1) / 6;
  return Math.max(0.12, 1.0 - 0.88 * Math.min(1, (age - 7) / 83));
}
// Markus 2026: delta predominates in every age group in the awake state before
// induction, with the difference from adults greatest in infants. Modelled as a
// factor that falls away through childhood.
function awakeDeltaAge(age) {
  if (age < 0.5) return 1.0;
  if (age < 8) return 1.0 - 0.85 * (age - 0.5) / 7.5;
  return Math.max(0.06, 0.15 - 0.09 * Math.min(1, (age - 8) / 20));
}

// Guay 2025: slow-delta about 30-40 uV in a younger adult vs 10-20 uV at 89 yr.
function slowAge(age) {
  if (age < 2) return 1.15;
  if (age < 25) return 1.15 - 0.15 * (age - 2) / 23;
  return Math.max(0.4, 1.0 - 0.6 * (age - 25) / 65);
}

// ---- state definitions ----------------------------------------------------
// amp values are uV (peak amplitude of that component before channel gain)
const STATES = {
  quiet: {
    label: 'Isolated element',
    comps: [],
    noise: 0.35, bg: 0,
  },
  awake: {
    label: 'Awake, eyes closed',
    // ageDelta: paediatric awake baseline is delta-dominant (Markus 2026).
    // Their own limitation applies: Narcotrend output without raw traces, so
    // elevated preoperative delta may partly reflect eye-movement artefact.
    ageAwakeDelta: true,
    comps: [
      { f: 1.6, amp: 30, topo: 'flat', mode: 'sustained', band: 'awakeDelta', shape: 'slow' },
      { f: 10.0, amp: 10, topo: 'back', mode: 'sustained', band: 'alpha' },
      { f: 18.2, amp: 2.6, topo: 'back', mode: 'sustained', band: 'beta' },
      { f: 22.0, amp: 1.6, topo: 'front', mode: 'sustained', band: 'beta' },
      { f: 31.0, amp: 1.4, topo: 'front', mode: 'sustained', band: 'gamma' },
      // frontal awake high-frequency activity includes muscle artifact (Guay 2025)
      { f: 41.0, amp: 0.9, topo: 'front', mode: 'sustained', band: 'gamma', emg: true },
    ],
    noise: 1.9, bg: 0.15, ageAlpha: false, ageSlow: false,
  },
  nrem2: {
    label: 'NREM stage 2 sleep',
    comps: [
      { f: 1.0, amp: 26, topo: 'flat', mode: 'sustained', band: 'slow', shape: 'slow' },
      { f: 2.4, amp: 9, topo: 'flat', mode: 'sustained', band: 'delta' },
      { f: 13.2, amp: 20, topo: 'front', mode: 'spindle', band: 'sigma' },
    ],
    noise: 2.2, bg: 0.08, kcomplex: true,
  },
  rem: {
    label: 'REM sleep',
    comps: [
      { f: 8.6, amp: 8, topo: 'back', mode: 'burst', band: 'alpha', period: 2.6, dur: 0.7 },
      { f: 5.6, amp: 4.0, topo: 'flat', mode: 'sustained', band: 'theta' },
      { f: 17.0, amp: 3.8, topo: 'flat', mode: 'sustained', band: 'beta' },
      { f: 29.0, amp: 3.4, topo: 'front', mode: 'sustained', band: 'gamma' },
    ],
    noise: 5.2, bg: 0.1,
  },
  propofol: {
    label: 'Propofol, surgical depth',
    comps: [
      { f: 0.8, amp: 32, topo: 'flat', mode: 'sustained', band: 'slow', shape: 'slow' },
      { f: 2.2, amp: 14, topo: 'flat', mode: 'sustained', band: 'delta' },
      { f: 10.2, amp: 17, topo: 'front', mode: 'sustained', band: 'alpha' },
    ],
    noise: 2.0, ageAlpha: true, ageSlow: true,
  },
  sevoflurane: {
    label: 'Sevoflurane, surgical depth',
    comps: [
      { f: 0.8, amp: 30, topo: 'flat', mode: 'sustained', band: 'slow', shape: 'slow' },
      { f: 2.2, amp: 13, topo: 'flat', mode: 'sustained', band: 'delta' },
      { f: 4.9, amp: 13, topo: 'front', mode: 'sustained', band: 'theta' },
      { f: 9.8, amp: 15, topo: 'front', mode: 'sustained', band: 'alpha' },
    ],
    noise: 2.0, ageAlpha: true, ageSlow: true,
  },
  ketamine: {
    label: 'Ketamine',
    comps: [
      { f: 0.75, amp: 26, topo: 'flat', mode: 'antiphase', band: 'slow', shape: 'slow' },
      { f: 2.0, amp: 9, topo: 'flat', mode: 'antiphase', band: 'delta' },
      { f: 5.4, amp: 10, topo: 'front', mode: 'sustained', band: 'theta' },
      { f: 9.6, amp: 3.0, topo: 'front', mode: 'sustained', band: 'alpha' },
      { f: 28.0, amp: 11, topo: 'front', mode: 'burst', band: 'gamma', period: 1.35, dur: 0.6 },
      { f: 34.0, amp: 6, topo: 'front', mode: 'burst', band: 'gamma', period: 1.35, dur: 0.6 },
    ],
    noise: 2.4, ageAlpha: true, ageSlow: true,
  },
  dexmedetomidine: {
    label: 'Dexmedetomidine',
    comps: [
      { f: 0.9, amp: 24, topo: 'flat', mode: 'sustained', band: 'slow', shape: 'slow' },
      { f: 2.4, amp: 10, topo: 'flat', mode: 'sustained', band: 'delta' },
      { f: 13.0, amp: 14, topo: 'front', mode: 'spindle', band: 'sigma' },
    ],
    noise: 2.0, bg: 0.08, ageAlpha: true, ageSlow: true,
  },
};

// ---- engine ---------------------------------------------------------------
function makeEngine(seed = 3) {
  let n1 = 0, n2 = 0, n3 = 0, n4 = 0, n5 = 0, n6 = 0; // background filter state
  // returns uV sample at time t (s) for channel ch (0 frontal, 1 occipital)
  return function sample(t, cfg, ch) {
      // cfg.custom carries a directly supplied state (case timeline, combination)
      const st = cfg.custom || STATES[cfg.state] || STATES.awake;
      // a state may carry a recorded signal in place of components: play it as it is
      if (st.play) return st.play(t, ch) * (cfg.gain ?? 1);
      const age = cfg.age ?? 40;
      const aA = st.ageAlpha ? alphaAge(age) : 1;
      const aS = st.ageSlow ? slowAge(age) : 1;
      let v = 0;
      for (const c of st.comps) {
        let env = 1;
        if (c.mode === 'sustained') env = 0.86 + 0.14 * vnoise(c.f * 13, t * 0.7);
        else if (c.mode === 'waxing') env = 0.30 + 0.70 * vnoise(c.f * 29, t * Math.max(0.14, c.f / 10));
        else if (c.mode === 'spindle') env = pulses(c.f * 3, t, 3.4, 0.68, 0.16);
        else if (c.mode === 'burst') env = pulses(c.f * 5, t, c.period, c.dur, 0.1);
        else if (c.mode === 'antiphase') env = 1 - 0.85 * pulses(165, t, 1.35, 0.6, 0.1);
        let a = c.amp * env * chGain(c.topo, ch);
        if (c.band === 'alpha') a *= aA;
        if (c.band === 'slow' || c.band === 'delta') a *= aS;
        // awake delta: dominant in infants, receding through childhood, near
        // absent in the adult awake record (Markus 2026)
        if (c.band === 'awakeDelta') a *= st.ageAwakeDelta ? awakeDeltaAge(age) : 0;
        if (c.mode === 'sustained' || c.mode === 'antiphase') {
          // a rhythm that stays fills its band
          v += a * rhythm(c.f, t, c.shape, c.bw ?? bandWidth(c.f));
        } else {
          // A run that comes and goes (a spindle, a gamma burst) stays one oscillator,
          // being too short to wander, and is scaled as the rhythms are. A spindle is
          // scaled a little further: the typical cycle of a slow wave is smaller than
          // the amplitude its power implies, and a spindle keeps its proportion to the
          // wave it rides on. The one-band demonstrations stay as they were: their
          // captions say one oscillator.
          const th = 2 * Math.PI * c.f * t;
          const g = c.mode === 'waxing' ? a : c.mode === 'spindle' ? a * NB_GAIN * 0.85 : a * NB_GAIN;
          // slow waves are not sinusoidal: second harmonic sharpens the down state
          v += c.shape === 'slow' ? g * (Math.sin(th) + 0.3 * Math.sin(2 * th + 1.2)) : g * Math.sin(th + c.f);
        }
      }
      // pink-ish background
      const w = (hash(Math.round(t * FS) * 1.7 + seed) - 0.5) * 2;
      n1 = 0.997 * n1 + w * 0.016;
      n2 = 0.985 * n2 + w * 0.040;
      n3 = 0.90 * n3 + w * 0.18;
      // the noise is scaled with the rhythms, so each state keeps the proportions it had;
      // the isolated element and the one-band demonstrations (bg 0) are drawn as before
      v += (n1 + n2 + n3) * st.noise * 2.3 * (st.bg === 0 ? 1 : NB_GAIN);
      // The broadband activity that fills a recorded spectrogram between its bands:
      // white noise through three one-pole stages, level to about 8 Hz and falling
      // above, which is the shape measured on the VitalDB recordings from 3 to 40 Hz.
      // A state sets how much of it there is (bg, 1 under a general anaesthetic) and
      // it shrinks with age as the slow waves do.
      n4 = 0.5 * n4 + (1 - 0.5) * w;
      n5 = 0.5 * n5 + (1 - 0.5) * n4;
      n6 = 0.5 * n6 + (1 - 0.5) * n5;
      v += 20 * n6 * (st.bg ?? 1) * aS;

      // burst suppression gate (Guay 2025: suppression < 5 uV, threshold 10 uV,
      // electrocerebral inactivity <= 2 uV)
      const bsr = cfg.bsr ?? 0;
      if (bsr > 0) {
        const g = bsGate(t, bsr);
        v = v * g + v * 0.016 * (1 - g);
      }
      // state-intrinsic EMG (awake and emerging patients have muscle; anaesthetised
      // ones largely do not), then any artefact the user has dialled in
      const art = { ...(cfg.art || {}) };
      if (st.emg) art.emg = Math.max(art.emg || 0, st.emg);
      v += artefact(t, art, ch, st);
      // named waveform elements
      v += transient(t, cfg, ch) + stateTransient(t, st, ch) + discharge(t, cfg, ch);
      return v * (cfg.gain ?? 1);
  };
}

// Burst timing. Time is cut into 64 s blocks of 16 cycles whose lengths differ, as
// the intervals between recorded bursts do, and which still average 4 s.
const _bsBlock = new Map();
function bsCycles(b) {
  let c = _bsBlock.get(b);
  if (c) return c;
  const len = [];
  let sum = 0;
  for (let k = 0; k < 16; k++) { const L = 0.6 + 0.8 * hash(b * 16.7 + k * 3.3 + 187); len.push(L); sum += L; }
  c = { t0: [], len: len.map((L) => L * 64 / sum) };
  let t = 0;
  for (let k = 0; k < 16; k++) { c.t0.push(t); t += c.len[k]; }
  if (_bsBlock.size > 64) _bsBlock.clear();
  _bsBlock.set(b, c);
  return c;
}
// burst-suppression gate: 1 during a burst, 0 during suppression, soft edges.
// Each cycle holds one burst, placed anywhere in it. The suppressed share of a
// cycle varies evenly about bsr, so over many cycles it is bsr.
function bsGate(t, bsr) {
  if (bsr <= 0) return 1;
  if (bsr >= 0.99) return 0;
  const b = Math.floor(t / 64), c = bsCycles(b), tb = t - b * 64;
  let k = 0;
  while (k < 15 && tb >= c.t0[k + 1]) k++;
  const L = c.len[k];
  let burst = L * (1 - bsr - Math.min(bsr, 1 - bsr) * 0.25 * (2 * hash(b * 5.1 + k * 9.7 + 187) - 1));
  // The readout counts half-second pieces, and a piece that straddles the edge of a
  // burst counts as burst. Each burst is drawn that much short, so the measured
  // ratio lands close to the ratio set, as it did before.
  burst -= Math.min(0.28, 0.3 * burst);
  const u = tb - (c.t0[k] + (L - burst) * 0.25 * hash(b * 2.3 + k * 4.1 + 187));
  if (u < 0 || u > burst) return 0;
  const e = Math.min(u, burst - u) / 0.09;
  return Math.max(0, Math.min(1, e));
}

// ---- FFT (radix-2) --------------------------------------------------------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

// Sine (Riedel-Sidorenko) multitaper spectrum. K tapers, N-point window.
// Browser-tractable stand-in for the Chronux DPSS multitaper used in the papers.
// Tapers and FFT scratch are memoised: this runs 4x/s inside an animation loop,
// and rebuilding them every call was measured at 189 us per call.
const _taperCache = new Map();
const _scratch = new Map();
function sineTapers(N, K) {
  const key = N + ':' + K;
  let t = _taperCache.get(key);
  if (t) return t;
  t = [];
  for (let k = 1; k <= K; k++) {
    const a = new Float64Array(N);
    for (let i = 0; i < N; i++) a[i] = Math.sin(Math.PI * k * (i + 1) / (N + 1));
    t.push(a);
  }
  _taperCache.set(key, t);
  return t;
}
function spectrum(seg, nfft = 512, K = 3) {
  const N = seg.length;
  const tp = sineTapers(N, K);
  let sc = _scratch.get(nfft);
  if (!sc) { sc = { re: new Float64Array(nfft), im: new Float64Array(nfft) }; _scratch.set(nfft, sc); }
  const out = new Float64Array(nfft / 2);
  for (let k = 0; k < K; k++) {
    const re = sc.re, im = sc.im;
    re.fill(0); im.fill(0);
    const t = tp[k];
    const c = Math.sqrt(2 / (N + 1));
    for (let i = 0; i < N; i++) re[i] = seg[i] * c * t[i];
    fft(re, im);
    for (let i = 0; i < nfft / 2; i++) out[i] += (re[i] * re[i] + im[i] * im[i]) / K;
  }
  return out;
}

function bandPower(psd, lo, hi, nfft = 512, fs = FS) {
  const df = fs / nfft;
  let s = 0;
  for (let i = Math.max(1, Math.round(lo / df)); i <= Math.round(hi / df) && i < psd.length; i++) s += psd[i];
  return s;
}

// Spectral edge frequency: f below which `frac` of total power (0.1-30 Hz) lies.
function sefBand(psd, frac = 0.95, nfft = 512, fs = FS, top = 45) {
  const df = fs / nfft;
  const i0 = Math.max(1, Math.round(0.5 / df)), i1 = Math.round(top / df);
  let tot = 0;
  for (let i = i0; i <= i1; i++) tot += psd[i];
  let acc = 0;
  for (let i = i0; i <= i1; i++) { acc += psd[i]; if (acc >= frac * tot) return i * df; }
  return top;
}

// Measured burst-suppression ratio: fraction of a window under the 5 uV
// suppression criterion, evaluated over 0.5 s sub-epochs (Guay 2025 anchors).
function measuredBSR(sig, fs = FS) {
  const w = Math.round(0.5 * fs);
  let sup = 0, n = 0;
  for (let i = 0; i + w <= sig.length; i += w) {
    let mx = 0, mn = 0;
    for (let j = i; j < i + w; j++) { if (sig[j] > mx) mx = sig[j]; if (sig[j] < mn) mn = sig[j]; }
    if (mx - mn < 5) sup++;
    n++;
  }
  return n ? sup / n : 0;
}

// v31: the stretches a reader would call suppressed. A sample belongs to one when some half
// second holding it stays within 5 uV, the criterion the ratio above counts in pieces. The
// stretches are written to `out` as pairs of sample numbers, first and last, from sample i0
// on, and the count is returned. Nothing is allocated once the scratch is long enough.
let _spanQ = new Int32Array(0);
function suppressedSpans(sig, out, i0 = 0, fs = FS) {
  const w = Math.round(0.5 * fs), n = sig.length;
  if (_spanQ.length < 2 * n) _spanQ = new Int32Array(2 * n);
  const q = _spanQ;                          // the running maximum in q[0..n), the minimum in q[n..2n)
  let xh = 0, xt = 0, nh = 0, nt = 0, count = 0, end = -2;
  for (let i = i0; i < n; i++) {
    while (xt > xh && sig[q[xt - 1]] <= sig[i]) xt--;
    q[xt++] = i;
    while (nt > nh && sig[q[n + nt - 1]] >= sig[i]) nt--;
    q[n + nt++] = i;
    const a = i - w + 1;                     // the half second that ends at sample i begins here
    if (a < i0) continue;
    while (q[xh] < a) xh++;
    while (q[n + nh] < a) nh++;
    if (sig[q[xh]] - sig[q[n + nh]] >= 5) continue;
    if (count && a <= end + 1) out[2 * count - 1] = i;          // it joins the stretch before it
    else if (2 * count + 1 < out.length) { out[2 * count] = a; out[2 * count + 1] = i; count++; }
    else break;
    end = i;
  }
  return count;
}

// Fraction of a window during which a band's envelope exceeds half its own peak.
// Separates a continuous rhythm (propofol alpha) from an episodic one (spindles).
function sustain(sig, lo, hi, fs = FS) {
  const n = sig.length;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = sig[i];
  fft(re, im);
  const df = fs / n;
  for (let i = 0; i < n; i++) {
    const f = i <= n / 2 ? i * df : (i - n) * df;
    const keep = Math.abs(f) >= lo && Math.abs(f) <= hi;
    if (!keep) { re[i] = 0; im[i] = 0; }
    else if (f > 0) { re[i] *= 2; im[i] *= 2; }
    else if (f < 0) { re[i] = 0; im[i] = 0; }
  }
  // inverse FFT -> analytic signal
  for (let i = 0; i < n; i++) im[i] = -im[i];
  fft(re, im);
  const env = new Float64Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { env[i] = Math.hypot(re[i], im[i]) / n; if (env[i] > peak) peak = env[i]; }
  let c = 0;
  for (let i = 0; i < n; i++) if (env[i] > 0.5 * peak) c++;
  return c / n;
}


/* ==========================================================================
   v2 additions: artefacts, the anaesthetic case timeline, and combinations.
   ========================================================================== */

// ---- artefacts ------------------------------------------------------------
// AR1/AR2/AR5 (Berger-Estilita 2026): EMG, electrode movement, electrical
// noise, eye movements; technical vs physiological.
// Levels are 0..1. Frontal channels see EMG and eye movement far more.
const EMG_F = [], EMG_P = [];
for (let k = 0; k < 64; k++) { EMG_F.push(20 + (k + hash(k * 5.3 + 2)) * 38 / 64); EMG_P.push(hash(k * 17) * 6.283); }
function artefact(t, art, ch, st) {
  if (!art) return 0;
  let v = 0;
  const front = ch === 0 ? 1 : 0.3;

  // Frontalis EMG: broadband high frequency, tonic with phasic bursts.
  // PHYSIOLOGICAL. Suppressed by neuromuscular blockade, which is why it
  // moves a processed index without the brain changing.
  if (art.emg) {
    const burst = 0.45 + 0.55 * vnoise(41, t * 1.3);
    let e = 0;
    // Muscle is broadband. 64 partials at uneven spacings from 20 to 58 Hz fill the
    // top of the spectrogram; nine at even spacings drew nine ruled lines across it.
    for (let k = 0; k < 64; k++) {
      e += Math.sin(2 * Math.PI * EMG_F[k] * t + EMG_P[k]) / Math.sqrt(64);
    }
    // scaled with the rhythms, so muscle keeps the share of the record it had
    v += e * 46 * NB_GAIN * art.emg * burst * front;
  }

  // Mains interference: a single narrow line. TECHNICAL.
  if (art.mains) v += Math.sin(2 * Math.PI * (art.mainsHz || 50) * t) * 34 * art.mains;

  // Blinks and eye movement: large, slow, frontal. PHYSIOLOGICAL.
  if (art.eye) {
    const period = 3.6, dur = 0.34;
    const idx = Math.floor(t / period);
    const start = idx * period + (hash(idx + 83 * 7717) - 0.5) * period * 0.5;
    const u = (t - start) / dur;           // position WITHIN the blink, 0..1
    const shape = u >= 0 && u <= 1 ? Math.sin(Math.PI * u) : 0;
    v += shape * 105 * art.eye * front * (0.6 + 0.8 * hash(idx + 5));
  }

  // Electrode pop / movement: abrupt step with exponential decay plus drift.
  // TECHNICAL.
  if (art.pop) {
    const period = 6.5;
    const idx = Math.floor(t / period);
    const t0 = idx * period + hash(idx * 5.1) * period * 0.7;
    const u = t - t0;
    const sign = hash(idx * 9.7) > 0.5 ? 1 : -1;
    if (u >= 0 && u < 1.6) v += sign * 150 * art.pop * Math.exp(-u / 0.28);
    v += Math.sin(2 * Math.PI * 0.13 * t + 1.1) * 18 * art.pop;
  }
  return v;
}

// Illustrative signal quality. Real SQI algorithms are proprietary; this is a
// transparent stand-in so residents can watch quality fall as artefact rises.
function signalQuality(buf, psd) {
  let mx = 0;
  for (let i = 0; i < buf.length; i++) mx = Math.max(mx, Math.abs(buf[i]));
  const tot = bandPower(psd, 0.5, 60);
  const hf = bandPower(psd, 30, 60) / Math.max(1e-9, tot);
  // narrow line anywhere 45-62 Hz relative to its neighbourhood
  let line = 0;
  for (const f of [50, 60]) {
    const i = Math.round(f / (FS / 512));
    const p = psd[i] || 0;
    const nb = ((psd[i - 6] || 0) + (psd[i + 6] || 0)) / 2 + 1e-9;
    line = Math.max(line, Math.min(1, Math.log10(p / nb) / 2));
  }
  const sat = Math.min(1, Math.max(0, (mx - 160) / 180));
  const q = 100 * (1 - Math.min(0.85, hf * 1.5)) * (1 - 0.8 * Math.max(0, line)) * (1 - 0.9 * sat);
  return Math.max(0, Math.min(100, q));
}

// ---- the case: baseline through emergence --------------------------------
// RW7/RW5 (Berger-Estilita 2026). Keyframes are component amplitudes in uV.
// Induction beta activation ("paradoxical excitation") and the alpha dropout
// at inadequate antinociception are both described in Purdon 2015 / Guay 2025.
const KEY = [
  { p: 0.00, n: "Baseline",        d: "Awake before induction. Record this — it is the comparison for everything after.", a: { occAlpha: 10, front18: 2.6, emg: 0.09, slow: 0, delta: 0, theta: 0, froAlpha: 0, beta: 0 } },
  { p: 0.11, n: "Induction",       d: "Beta activation as the drug arrives. Paradoxical excitation, not lightening.",     a: { occAlpha: 4, front18: 3, emg: 0.10, slow: 5, delta: 3, theta: 2, froAlpha: 0, beta: 15 } },
  { p: 0.21, n: "Loss of consciousness", d: "Beta collapses into slow-delta. Frontal alpha begins to build.",             a: { occAlpha: 1, front18: 1, emg: 0.03, slow: 22, delta: 10, theta: 3, froAlpha: 8, beta: 3 } },
  { p: 0.34, n: "Maintenance",     d: "Surgical depth. Slow-delta with a continuous frontal alpha.",                      a: { occAlpha: 0, front18: 0.5, emg: 0.01, slow: 32, delta: 14, theta: 1, froAlpha: 17, beta: 1 } },
  { p: 0.52, n: "Incision",        d: "Alpha drops out. Read it as nociception before you read it as lightening.",        a: { occAlpha: 0, front18: 1, emg: 0.03, slow: 26, delta: 12, theta: 3, froAlpha: 3, beta: 4 } },
  { p: 0.64, n: "Analgesia given", d: "Alpha returns without changing the hypnotic. That supports the nociceptive reading; it does not settle it.",        a: { occAlpha: 0, front18: 0.5, emg: 0.01, slow: 32, delta: 14, theta: 1, froAlpha: 17, beta: 1 } },
  { p: 0.80, n: "Emergence",       d: "Slow-delta recedes, theta appears, the alpha weakens.",                            a: { occAlpha: 1, front18: 1.5, emg: 0.04, slow: 15, delta: 8, theta: 7, froAlpha: 9, beta: 3 } },
  { p: 0.91, n: "Light",           d: "Faster activity returns and EMG comes back with the muscles.",                     a: { occAlpha: 4, front18: 2.5, emg: 0.07, slow: 5, delta: 4, theta: 4, froAlpha: 3, beta: 7 } },
  { p: 1.00, n: "Awake",           d: "Back to the baseline you recorded. Compare them.",                                 a: { occAlpha: 10, front18: 2.6, emg: 0.09, slow: 0, delta: 0, theta: 0, froAlpha: 0, beta: 0 } },
];
const CASE_KEYS = KEY;

function casePhase(p) {
  let k = 0;
  for (let i = 0; i < KEY.length; i++) if (p >= KEY[i].p) k = i;
  return KEY[k];
}
function caseState(p) {
  p = Math.max(0, Math.min(1, p));
  let i = 0;
  while (i < KEY.length - 2 && p > KEY[i + 1].p) i++;
  const A = KEY[i], B = KEY[i + 1];
  const u = B.p === A.p ? 0 : (p - A.p) / (B.p - A.p);
  const s = u * u * (3 - 2 * u);
  const m = (x) => A.a[x] + (B.a[x] - A.a[x]) * s;
  return {
    label: casePhase(p).n,
    comps: [
      { f: 0.8, amp: m("slow"), topo: "flat", mode: "sustained", band: "slow", shape: "slow" },
      { f: 2.2, amp: m("delta"), topo: "flat", mode: "sustained", band: "delta" },
      { f: 5.2, amp: m("theta"), topo: "front", mode: "sustained", band: "theta" },
      { f: 10.2, amp: m("froAlpha"), topo: "front", mode: "sustained", band: "alpha" },
      { f: 10.0, amp: m("occAlpha"), topo: "back", mode: "sustained", band: "alpha" },
      { f: 18.2, amp: m("front18"), topo: "flat", mode: "sustained", band: "beta" },
      { f: 21.5, amp: m("beta"), topo: "front", mode: "sustained", band: "beta" },
    ],
    noise: 2.0,
    bg: 0.15 + (1 - 0.15) * m("slow") / 32,
    emg: m("emg"),
  };
}

// ---- combinations (EF7) ---------------------------------------------------
// sourced: whether the morphology is described in the held literature or is a
// teaching interpolation. Stated on screen either way.
const COMBOS = {
  "propofol+remifentanil": {
    label: "Propofol + remifentanil",
    sourced: true,
    note: "The opioid has no signature of its own at clinical dose. The picture is the propofol picture — reached at a lower propofol dose. What the EEG cannot show you is often what changed.",
    comps: STATES.propofol.comps, noise: 2.0, ageAlpha: true, ageSlow: true,
  },
  "propofol+ketamine": {
    label: "Propofol + ketamine",
    sourced: true,
    note: "Ketamine does not fade the propofol alpha, it moves it. The peak shifts up out of the alpha band into beta, and the slow-delta falls with it. Watch the stripe climb the axis rather than dim. Described by Kim 2020, reporting Hayashi's finding; that primary paper is not held here.",
    comps: [
      { f: 0.8, amp: 24, topo: "flat", mode: "sustained", band: "slow", shape: "slow" },
      { f: 2.2, amp: 9, topo: "flat", mode: "sustained", band: "delta" },
      { f: 5.2, amp: 6, topo: "front", mode: "sustained", band: "theta" },
      { f: 15.0, amp: 11, topo: "front", mode: "sustained", band: "beta" },
      { f: 28.0, amp: 8, topo: "front", mode: "burst", band: "gamma", period: 1.35, dur: 0.6 },
    ],
    noise: 2.2, ageAlpha: true, ageSlow: true,
  },
  "propofol+dexmedetomidine": {
    label: "Propofol + dexmedetomidine",
    sourced: false,
    note: "Interpolated: a continuous alpha and episodic spindles on the same record. Watch which of the two stripes is solid and which is broken.",
    comps: [
      { f: 0.85, amp: 30, topo: "flat", mode: "sustained", band: "slow", shape: "slow" },
      { f: 2.3, amp: 13, topo: "flat", mode: "sustained", band: "delta" },
      { f: 10.2, amp: 13, topo: "front", mode: "sustained", band: "alpha", bw: 2.0 },
      { f: 13.0, amp: 12, topo: "front", mode: "spindle", band: "sigma" },
    ],
    noise: 2.0, bg: 0.35, ageAlpha: true, ageSlow: true,
  },
  "sevoflurane+n2o": {
    label: "Sevoflurane + nitrous oxide",
    sourced: false,
    note: "Qualitative only. Nitrous oxide is known not to suppress the EEG in the typical way — slow-delta falls and high-frequency activity rises. Magnitudes here are chosen, not measured.",
    comps: [
      { f: 0.8, amp: 17, topo: "flat", mode: "sustained", band: "slow", shape: "slow" },
      { f: 2.2, amp: 8, topo: "flat", mode: "sustained", band: "delta" },
      { f: 4.9, amp: 10, topo: "front", mode: "sustained", band: "theta" },
      { f: 9.8, amp: 10, topo: "front", mode: "sustained", band: "alpha" },
      { f: 24.0, amp: 7, topo: "front", mode: "sustained", band: "beta" },
      { f: 31.0, amp: 5, topo: "front", mode: "sustained", band: "gamma" },
    ],
    noise: 2.6, ageAlpha: true, ageSlow: true,
  },
};

/* ==========================================================================
   v3 additions: named waveform elements (transients), defined by DURATION.

   Duration is what separates these from one another and from the rhythms, so
   the DECLARED duration is what the waveform actually measures on screen: each
   shape is time-scaled by its own 20%-of-peak span, and a gate measures it back
   out of the generated signal.

   Signals are in PHYSIOLOGICAL polarity (negative is negative). The display
   applies the negative-up convention, which is why an asymmetric waveform looks
   different on a system that draws positive-up.
   ========================================================================== */

const gauss = (u, c, w) => Math.exp(-(((u - c) / w) ** 2));
// a pointed peak, steeper on the way up than on the way down
const peak = (u, c, wl, wr) => Math.exp(-Math.pow(Math.abs(u - c) / (u < c ? wl : wr), 1.4));

const TRANSIENTS = {
  kcomplex: {
    label: "K-complex", dur: 0.90, amp: 118, topo: "front", sourced: false,
    note: "A sharp negative component followed by a slower positive one, frontally maximal, and long. The usual criterion is at least 0.5 s — an AASM scoring definition, not in any source held here.",
    f: (u) => -1.00 * gauss(u, 0.26, 0.115) + 0.58 * gauss(u, 0.60, 0.175) - 0.09 * gauss(u, 0.88, 0.12),
  },
  vertex: {
    label: "Vertex sharp wave", dur: 0.14, amp: 78, topo: "front", sourced: false,
    note: "A single sharp negative transient, six times shorter than a K-complex. Sharpness is duration, not steepness of drawing — which is why you measure it rather than eyeball it. The duration range is clinical convention and is not in any source held here.",
    f: (u) => -gauss(u, 0.5, 0.19),
  },
  spindleRun: {
    label: "Sleep spindle", dur: 0.80, amp: 34, topo: "front", osc: 13.0, sourced: false,
    note: "Not a transient but a RUN of oscillation, 11-16 Hz, conventionally at least 0.5 s. Beside a K-complex the difference between an element and a rhythm becomes obvious.",
    env: (u) => gauss(u, 0.5, 0.30),
    f: (u) => gauss(u, 0.5, 0.30),
  },
  slowWave: {
    label: "Slow wave", dur: 0.45, amp: 92, topo: "flat", sourced: true, measures: "down-state",
    note: "One cycle of the slow-delta rhythm, alone. The figure measured here is the DOWN-STATE, not the whole cycle — Guay 2025 gives down-states of 0.25 to 2 s. The down-state is sharper than the up-state, and that asymmetry is physiology rather than rendering.",
    f: (u) => -1.0 * gauss(u, 0.32, 0.135) + 0.55 * gauss(u, 0.72, 0.20),
  },
  spike: {
    label: "Spike", dur: 0.05, amp: 140, topo: "flat", sourced: true, measures: "width", epi: true,
    note: "One pointed wave that stands out from the record around it and lasts under 70 ms at its base. A slower wave often follows it. Width is the criterion: from 70 to 200 ms the same shape is called a sharp wave (ACNS 2021).",
    f: (u) => -peak(u, 0.18, 0.048, 0.072) + 0.15 * gauss(u, 0.33, 0.05) - 0.38 * gauss(u, 0.62, 0.165),
  },
};

// The shape of an element at time dt into its window. Its two ends are eased to zero over
// the first and last twentieth of the window, so no element starts or stops with a step.
function elementShape(spec, dt) {
  const u = dt / spec.window;
  if (u < 0 || u > 1) return 0;
  const e = Math.min(1, u / 0.05, (1 - u) / 0.05);
  const raw = spec.osc ? Math.sin(2 * Math.PI * spec.osc * dt) * spec.env(u) : spec.f(u);
  return raw * e * e * (3 - 2 * e);
}

// Each shape is time-scaled so that its measured 20%-of-peak span equals the
// duration it declares. Computed once at load.
function solveWindow(spec) {
  const FSX = FS * 4;                       // oversample so the solve is not quantised
  spec.window = spec.dur;
  for (let iter = 0; iter < 12; iter++) {
    const pad = spec.window;
    const n = Math.round((spec.window + 2 * pad) * FSX);
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      v[i] = elementShape(spec, i / FSX - pad) * spec.amp;
    }
    const m = measureTransient(v, FSX, !!spec.measures);
    if (!m.dur) break;
    const err = (m.dur - spec.dur) / spec.dur;
    if (Math.abs(err) < 0.005) break;
    spec.window *= spec.dur / m.dur;
  }
}
for (const k of Object.keys(TRANSIENTS)) solveWindow(TRANSIENTS[k]);

function transientAt(spec, dt, ch, scale = 1) {
  return elementShape(spec, dt) * spec.amp * scale * chGain(spec.topo, ch);
}

// One named element, repeating at `period` seconds on whatever is running.
function transient(t, cfg, ch) {
  const spec = cfg.transient && TRANSIENTS[cfg.transient.kind];
  if (!spec) return 0;
  const period = cfg.transient.period ?? 3.0;
  const idx = Math.floor(t / period);
  return transientAt(spec, t - (idx * period + period * 0.3), ch);
}

// When the newest element that is whole at time t began. An element is measured once,
// when all of it is on the record, and its width is drawn on the trace from here.
// It holds for an element shorter than 0.7 of its period, as every one here is.
function elementStart(t, cfg) {
  const spec = cfg.transient && TRANSIENTS[cfg.transient.kind];
  if (!spec) return NaN;
  const period = cfg.transient.period ?? 3.0;
  let k = Math.floor(t / period);
  if (k * period + period * 0.3 + spec.window > t) k--;
  return k * period + period * 0.3;            // worked out the same way each time, so one element has one answer
}

// NREM 2 carries K-complexes. The flag sat on the state object from the first
// build and nothing ever read it.
function stateTransient(t, st, ch) {
  if (!st.kcomplex) return 0;
  const K = TRANSIENTS.kcomplex;
  const idx = Math.floor(t / 7.0);
  // placed by its sharp phase, 0.3153 s into the slot as it was when the element was 0.1 s shorter
  const at = idx * 7.0 + hash(idx * 2.9) * 4.5 + 0.3153;
  return transientAt(K, t - (at - 0.26 * K.window), ch, 0.60);
}

/* ==========================================================================
   v31: epileptiform discharges on a running record (cfg.epi).

   Three patterns, after the grouping of Chao 2023 (Br J Anaesth 130:e18):
   single discharges, repeating discharges, and a seizure. The spike is the
   element above. Its width and size, and the half-second interval of the
   repeating pattern, were measured on published forehead traces (Schultz 2012,
   Kreuzer 2014, Gibert 2012). The seizure is drawn to the ACNS 2021 definition
   (Hirsch 2021): discharges faster than 2.5 a second for at least 10 s, here
   also slowing by more than two steps of 0.5 Hz. No recording was copied.
   ========================================================================== */

const EPI = {
  sporadic: { label: "Now and then", title: "spikes now and then", every: 4.6, sourced: true,
    note: "Single spikes at no fixed interval, a few seconds apart, on a sevoflurane record." },
  periodic: { label: "Repeating", title: "repeating spikes", every: 0.5, sourced: true,
    note: "The same spike at a nearly even interval, about two a second, with a gap of plain record between one and the next." },
  seizure: { label: "Seizure", title: "seizure", cycle: 36, start: 8, cycles: 56, f0: 5.2, f1: 2.7, sourced: false,
    note: "Spikes that start fast and small, then slow and grow over about 14 seconds, and stop. Drawn from the published definition of a seizure on the EEG. No recording was copied." },
};
EPI.seizure.secs = EPI.seizure.cycles / ((EPI.seizure.f0 + EPI.seizure.f1) / 2);
// The seizure comes round every 36 s. Its clock starts when the pattern is chosen (the
// app sets it), so a learner who arrives sees it begin eight seconds later. 0 elsewhere.
let epiAt = 0;
function setEpiAt(t) { epiAt = t; }

function discharge(t, cfg, ch) {
  const kind = cfg.epi;
  if (!kind || !EPI[kind]) return 0;
  const S = TRANSIENTS.spike;
  if (kind === 'sporadic') {
    // one spike in each stretch of 4.6 s, placed anywhere inside it
    const p = EPI.sporadic.every, idx = Math.floor(t / p);
    return transientAt(S, t - (idx * p + hash(idx * 3.7 + 11) * (p - 0.6)), ch, 0.8 + 0.25 * hash(idx * 7.3 + 2));
  }
  if (kind === 'periodic') {
    // nearly regular: each one up to 40 ms late, and a little larger or smaller than the last
    const p = EPI.periodic.every, idx = Math.floor(t / p);
    let v = 0;
    for (const k of [idx - 1, idx]) v += transientAt(S, t - (k * p + 0.04 * hash(k * 5.9 + 4)), ch, 0.8 + 0.25 * hash(k * 2.3 + 8));
    return v;
  }
  // seizure: one every 36 s from its clock. Frequency falls evenly from f0 to f1, so the count of
  // discharges is the area under that line; each discharge fills its own cycle, with
  // no gap before the next, and the first five seconds grow.
  const z = EPI.seizure, tau = ((((t - epiAt) % z.cycle) + z.cycle) % z.cycle) - z.start;
  if (tau < 0 || tau >= z.secs) return 0;
  const ph = z.f0 * tau + (z.f1 - z.f0) * tau * tau / (2 * z.secs);
  const k = Math.floor(ph), u = ph - k;
  const grow = 0.35 + 0.65 * Math.min(1, tau / 5);
  return S.f(u) * S.amp * grow * (0.9 + 0.15 * hash(k * 4.3 + 6)) * chGain(S.topo, ch);
}

// Measure an element back out of a record: peak amplitude, and the duration of
// the excursion at 20% of peak, which approximates measuring at the base.
function envelope(sig, fs = FS, win = 0.05) {
  const w = Math.max(1, Math.round(win * fs));
  const out = new Float64Array(sig.length);
  for (let i = 0; i < sig.length; i++) {
    let m = 0;
    for (let j = Math.max(0, i - w); j <= Math.min(sig.length - 1, i + w); j++) m = Math.max(m, Math.abs(sig[j]));
    out[i] = m;
  }
  return out;
}

// v31: the span is read on the signal itself. The envelope only joins the phases of
// one element (a K-complex goes down and then up); it reaches 0.05 s past each end,
// and counting that reach made every element 0.1 s shorter on screen than it declared.
// With `lobe` set, only the largest single excursion is measured: a slow wave's
// down-state, or a spike without the slower wave that follows it.
function measureTransient(sig, fs = FS, lobe = false) {
  const n = sig.length;
  let pk = 0, pi = 0;
  for (let i = 0; i < n; i++) { const m = Math.abs(sig[i]); if (m > pk) { pk = m; pi = i; } }
  if (pk < 8) return { amp: 0, dur: 0, peakAt: 0, from: 0, to: 0 };
  const thr = 0.2 * pk;
  let a = pi, b = pi;
  if (lobe) {
    const sg = Math.sign(sig[pi]);
    while (a > 0 && sig[a - 1] * sg > thr) a--;
    while (b < n - 1 && sig[b + 1] * sg > thr) b++;
  } else {
    const env = envelope(sig, fs);
    let lo = pi, hi = pi;
    while (lo > 0 && env[lo] > thr) lo--;
    while (hi < n - 1 && env[hi] > thr) hi++;
    a = lo; while (a < pi && Math.abs(sig[a]) <= thr) a++;
    b = hi; while (b > pi && Math.abs(sig[b]) <= thr) b--;
  }
  // the two ends, placed between samples where the signal crosses the threshold
  const cross = (i, j) => { const x = Math.abs(sig[i]), y = Math.abs(sig[j]); return x === y ? 0 : (x - thr) / (x - y); };
  const x0 = a > 0 ? a - cross(a, a - 1) : a;
  const x1 = b < n - 1 ? b + cross(b, b + 1) : b;
  // `from` and `to` are the two ends in seconds from the first sample
  return { amp: pk, dur: (x1 - x0) / fs, peakAt: pi / fs, from: x0 / fs, to: x1 / fs };
}

/* ==========================================================================
   v4: the frequency bands, one at a time.

   Every other state here is a mixture of three to six components, so no
   resident can ever have seen a single band alone. Amplitudes fall as
   frequency rises, which is the 1/f character of real EEG and the reason a
   fixed gain flattens the fast bands.
   ========================================================================== */

const BAND_DEMO = {
  slow:  { label: "Slow · 0.6 Hz",  band: "slow",  lo: 0.1, hi: 1,  f: 0.6,  amp: 58, shape: "slow",
           note: "Below 1 Hz. The largest and slowest thing on the record, and the band that grows most as anaesthesia deepens." },
  delta: { label: "Delta · 2 Hz",   band: "delta", lo: 1,   hi: 4,  f: 2.0,  amp: 42, shape: "slow",
           note: "1 to 4 Hz. Dominant under general anaesthesia and in deep sleep. In infants it dominates the record at baseline." },
  theta: { label: "Theta · 6 Hz",   band: "theta", lo: 4,   hi: 8,  f: 6.0,  amp: 26,
           note: "4 to 8 Hz. Sevoflurane's extra stripe against propofol, and it reappears during emergence." },
  alpha: { label: "Alpha · 10 Hz",  band: "alpha", lo: 8,   hi: 12, f: 10.0, amp: 20,
           note: "8 to 12 Hz. The band that moves: occipital when awake with eyes closed, frontal under a GABA-A anaesthetic." },
  beta:  { label: "Beta · 18 Hz",   band: "beta",  lo: 13,  hi: 25, f: 18.0, amp: 11,
           note: "13 to 25 Hz. Rises at induction before consciousness is lost — paradoxical excitation — and in light anaesthesia." },
  gamma: { label: "Gamma · 32 Hz",  band: "gamma", lo: 25,  hi: 45, f: 32.0, amp: 6,
           note: "Above 25 Hz. On a forehead channel a large part of it is frontalis muscle rather than cortex. Ketamine is the anaesthetic that puts real gamma there." },
};

for (const k of Object.keys(BAND_DEMO)) {
  const b = BAND_DEMO[k];
  b.comps = [{ f: b.f, amp: b.amp * 1.25, topo: "flat", mode: "waxing", band: b.band, shape: b.shape }];
  b.noise = 0.45; b.bg = 0;
}

/* ---- analysis constants used by the display ------------------------------
   These must match the defaults inside the engine's spectrum(): nfft 512 and
   3 sine tapers over a 3 s window. Passed explicitly at the call site below so
   the display and the gate suites provably analyse the same way.            */
const NFFT = 512;
const WIN_N = 384;          // 3 s at FS = 128
const DF = FS / NFFT;       // 0.25 Hz per bin

/* ===================== colour maps ======================================== */

function jet(v) {
  const x = Math.max(0, Math.min(1, v)) * 4;
  const r = Math.max(0, Math.min(1, Math.min(x - 1.5, 4.5 - x)));
  const g = Math.max(0, Math.min(1, Math.min(x - 0.5, 3.5 - x)));
  const b = Math.max(0, Math.min(1, Math.min(x + 0.5, 2.5 - x)));
  return [r * 255, g * 255, b * 255];
}
const VIR = [
  [68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142],
  [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37],
];
function viridis(v) {
  const x = Math.max(0, Math.min(0.999, v)) * (VIR.length - 1);
  const i = Math.floor(x), f = x - i;
  const a = VIR[i], b = VIR[i + 1] || VIR[i];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/* ===================== references ========================================= */

const REFS = {
  esaic: {
    s: "Berger-Estilita 2026", ok: true,
    full: "Berger-Estilita, Baron Shahaf, Barreto Chang, and 30 others (Absalom, senior author). Consensus document on electroencephalography education in anaesthesiology: defining learning outcomes. A modified four-round Delphi study. Eur J Anaesthesiol 2026;43:1-12. Modified four-round eDelphi, 33 experts across 17 countries, 100% response every round, consensus set at 80% rating 9 or 10. 58 outcomes accepted from 191 candidates.",
    doi: "10.1097/EJA.0000000000002346",
    note: "Learning outcomes only. No assessment standard, no proficiency bar, no mapping to training year. The paper states it did not validate whether achieving the outcomes improves decision-making or outcomes, and did not assess implementation feasibility.",
  },
  guay: {
    s: "Guay 2025", ok: true,
    full: "Guay, Agrawal, Tseng, Gallo, Schreier, Brown. Clinical EEG for anesthesiologists and intensivists, part 2: physiologic signatures and active management. Anesthesiology 2025;143:1595-1618.",
    doi: "10.1097/ALN.0000000000005739",
  },
  purdon15: {
    s: "Purdon 2015", ok: true,
    full: "Purdon, Sampson, Pavone, Brown. Clinical electroencephalography for anesthesiologists, part I: background and basic signatures. Anesthesiology 2015;123(4):937-960.",
    doi: "10.1097/ALN.0000000000000841",
  },
  prerau: {
    s: "Prerau 2017", ok: true,
    full: "Prerau, Brown, Bianchi, Ellenbogen, Purdon. Sleep neurophysiological dynamics through the lens of multitaper spectral analysis. Physiology (Bethesda) 2017;32:60-92. Cohort of 10 healthy adults aged 19-32, so young-adult normative.",
    doi: "10.1152/physiol.00062.2015",
  },
  akeju14s: {
    s: "Akeju 2014a", ok: true,
    full: "Akeju et al. Effects of sevoflurane and propofol on frontal EEG power and coherence. Anesthesiology 2014;121(5):990-998. n=30 vs 30; sevoflurane theta coherence peak 4.9 +/- 0.6 Hz.",
    doi: "",
  },
  akeju14d: {
    s: "Akeju 2014b", ok: true,
    full: "Akeju et al. A comparison of propofol- and dexmedetomidine-induced electroencephalogram dynamics. Anesthesiology 2014;121:978-989.",
    doi: "",
  },
  akeju16: {
    s: "Akeju 2016", ok: true,
    full: "Akeju et al. Electroencephalogram signatures of ketamine anesthesia-induced unconsciousness. Clin Neurophysiol 2016;127(6):2414-2422. n=12 retrospective; gamma about 27-40 Hz alternating with slow-delta; alpha and beta decreased. Most patients also received midazolam and fentanyl.",
    doi: "",
  },
  ab17: {
    s: "Akeju & Brown 2017", ok: true,
    full: "Akeju, Brown. Neural oscillations demonstrate that general anesthesia and sedative states are neurophysiologically distinct from sleep. Curr Opin Neurobiol 2017;44:178-185.",
    doi: "",
  },
  purdon13: {
    s: "Purdon 2013", ok: false,
    full: "Purdon, Pierce, Mukamel, Prerau, Walsh, Wong, Salazar-Gomez, Harrell, Sampson, Cimenser, Ching, Kopell, Tavares-Stoeckel, Habeeb, Merhar, Brown. Electroencephalogram signatures of loss and recovery of consciousness from propofol. Proc Natl Acad Sci U S A 2013;110(12):E1142-51. Source of the anterior alpha shift.",
    doi: "10.1073/pnas.1221180110",
    note: "Citation now complete; the primary text is still not held, so everything taught from it here comes second-hand through Purdon 2015 and Guay 2025. Read it before teaching from it.",
  },
  markus: {
    s: "Markus 2026", ok: true,
    full: "Markus, Panagiotou, Spies, Koch. EEG dynamics in children before, during and after general anaesthesia. Pediatric Anesthesia 2026;36:641-649. Open access. 147 frontal EEGs, 1 month to 8 years, Narcotrend, Charité Berlin; age groups 0-5 mo (n=6), 6-11 (n=18), 12-23 (n=29), 24+ (n=94). Bands used differ from this programme's: delta 0.5-3.5, theta 3.5-7.5, alpha 7.5-12.5, beta 12.5-30 Hz.",
    doi: "10.1002/pan.70156",
  },
  yoon: {
    s: "Yoon 2025", ok: true,
    full: "Yoon, Park, Kang, Jang, Kim, Lee, Lee, Kim, Kim, Ji. Electroencephalography and anaesthetic depth in children under 2 years of age: a prospective observational study. Pediatric Anesthesia 2025;35:294-301. 50 children aged 4-24 months, sevoflurane, BIS and PSi recorded simultaneously with raw EEG.",
    doi: "10.1111/pan.15058",
  },
  derylo: {
    s: "Derylo 2026", ok: true,
    full: "Derylo, Sannasi, Rosamystica, Pilia. Efficacy of bispectral index-guided sevoflurane administration in paediatric patients: an up-to-date systematic review and meta-analysis. Pediatric Anesthesia 2026;36:164-172. Nine RCTs, 730 patients. CHILDREN UNDER 2 YEARS WERE EXPLICITLY EXCLUDED; 2-4 year olds included despite BIS not being formally validated below 4.",
    doi: "10.1111/pan.70080",
  },
  bong: {
    s: "Bong & Yuan 2026", ok: true,
    full: "Bong, Yuan. The utility of electroencephalography in guiding general anaesthesia in children. Anesth Analg 2026;142:1155-1168. Narrative review with an age-stratified reliability table and SEF95 targets. Yuan declares a consulting fee and research grant from Masimo.",
    doi: "10.1213/ANE.0000000000007230",
  },
  kim20: {
    s: "Kim 2020", ok: true,
    full: "Kim, Fricchione, Brown, Akeju. Role of electroencephalogram oscillations and the spectrogram in monitoring anaesthesia. BJA Education 2020;20(5):166-172. A review, not primary research. Carries a corrigendum at BJA Education 2020;20(7):249 correcting three figure cross-references in the text.",
    doi: "10.1016/j.bjae.2020.01.004",
    note: "Source of the propofol-plus-ketamine morphology used here, which it reports from Hayashi 2007. That primary paper is not held.",
  },
  sewell19: {
    s: "Sewell 2019", ok: true,
    full: "Sewell, Abbas, Kane. Introduction to interpretation of the EEG in intensive care. BJA Education 2019;19(3):74-82. A review, not primary research, written for critical care rather than theatre.",
    doi: "10.1016/j.bjae.2018.11.002",
    note: "Source for burst suppression having causes other than the anaesthetic. It also uses the critical-care glossary, in which suppression is under 10 microvolts; this programme teaches Guay's 5. Two thresholds are in circulation and the difference is not settled here.",
  },
  paeds: {
    s: "Paediatric set", ok: false,
    full: "Long, Lim, Balanza, Allen, Purdon, Bong. Sevoflurane requirements during electroencephalogram (EEG)-guided vs standard anesthesia care in children: a randomized controlled trial. J Clin Anesth 2022;81:110913, doi 10.1016/j.jclinane.2022.110913. And Kratzer, Davidson. Processed EEGs in children; are they useful? Pediatric Anesthesia 2025;35(5):336-337, doi 10.1111/pan.15089 — an editorial, not a study. Yoon, Markus, Derylo and Bong & Yuan are held in full and cited separately.",
    doi: "",
    note: "Both citations are now complete. Neither primary text is held here, so nothing in this programme should rest on either without reading them first.",
  },
  vitaldb: {
    s: "VitalDB · Lee 2022", ok: true,
    full: "Lee HC, Park Y, Yoon SB, Yang SM, Park D, Jung CW. VitalDB, a high-fidelity multi-parameter vital signs database in surgical patients. Sci Data 2022;9:279. An open dataset of 6,388 surgical cases, with the forehead EEG of a BIS monitor at 128 samples a second. The recordings in Real records are stretches of 60 or 90 seconds cut from nine of those cases: 17, 818, 2038, 2182, 2601, 2949, 4609, 4889 and 5918. A real case, start to finish follows a tenth, case 4165, in eight stretches of 62 or 74 seconds, with the spectrogram of his whole recording.",
    doi: "10.1038/s41597-022-01411-5",
    note: "Used under the Creative Commons Attribution 4.0 licence, which the recordings keep. Changes made here: each stretch is cut to length, centred on zero, joined end to start so that it repeats, and stored to the nearest quarter, half or whole microvolt. Each stretch of case 4165 is played from its beginning and starts again when it ends, with a line at the place. Three of them change too much from end to end to be joined smoothly. The spectrogram of that whole case was worked out here, in columns of ten seconds. Age, drug levels, BIS, EMG, suppression ratio and the times of surgery are the dataset's own. The dataset is anonymised. The background activity of the drawn states takes its shape and size from the spectra of twelve maintenance recordings in the same dataset.",
  },
  convention: {
    s: "Display convention", ok: false,
    full: "Clinical EEG is traditionally displayed with negative deflections upward, and channel labels name a derivation — the difference between two electrodes — rather than a location.",
    doi: "",
    note: "Not stated in any source held here. Confirm how your own monitors and EEG systems draw polarity before teaching it.",
  },
  interp: {
    s: "Teaching interpolation", ok: false,
    full: "Morphology built from the single-agent signatures rather than measured for the combination itself.",
    doi: "",
    note: "Not a literature finding. Use it to teach the principle, not the picture.",
  },
  acns21: {
    s: "ACNS 2021", ok: true,
    full: "Hirsch, Fong, Leitinger, LaRoche, Beniczky, Abend, Lee, Wusthoff, Hahn, Westover and 20 others. American Clinical Neurophysiology Society's Standardized Critical Care EEG Terminology: 2021 version. J Clin Neurophysiol 2021;38(1):1-29. The standard definitions of a spike, a sharp wave, periodic discharges, a burst and an electrographic seizure.",
    doi: "10.1097/WNP.0000000000000806",
    note: "Written for critical care recordings with a full set of scalp electrodes. This programme applies its definitions to a single forehead channel, which the authors did not have in mind.",
  },
  chao23: {
    s: "Chao 2023", ok: true,
    full: "Chao, Tam, Ferrera, Ivenitsky, Gizzo, Schwartz, Legatt, Yozawitz, Lo, Li, Shinnar. Epileptiform discharges, electrographic seizures, and electroclinical seizures during paediatric sevoflurane anaesthesia: a systematic review and proposal for standard definitions. Br J Anaesth 2023;130(1):e18-e21. A systematic review published as a letter: 13 studies, 621 children, 192 with an abnormal EEG pattern (30.9%, 95% CI 27.3 to 34.5). Source of the three groups used in Spikes and seizures.",
    doi: "10.1016/j.bja.2022.09.021",
    note: "Eight of its 13 studies used fewer than eight EEG channels, and the review says the clinical significance of these patterns is unclear.",
  },
  schultz12: {
    s: "Schultz 2012", ok: true,
    full: "Schultz B, Otto C, Schultz A, Osthaus WA, Krauss T, Dieck T, Sander B, Rahe-Meyer N, Raymondos K. Incidence of epileptiform EEG activity in children during mask induction of anaesthesia with brief administration of 8% sevoflurane. PLoS One 2012;7(7):e40903. 70 children aged 7 to 96 months, premedicated with midazolam and recorded from the forehead; 14 (20%) had epileptiform patterns, none with motor signs.",
    doi: "10.1371/journal.pone.0040903",
    note: "The width, size and spacing of the drawn spikes were measured for this programme on the example traces printed in this paper, in Kreuzer 2014 and in Gibert 2012. The authors do not state them as figures.",
  },
  kreuzer14: {
    s: "Kreuzer 2014", ok: true,
    full: "Kreuzer I, Osthaus WA, Schultz A, Schultz B. Influence of the sevoflurane concentration on the occurrence of epileptiform EEG patterns. PLoS One 2014;9(2):e89191. 100 children recorded from the forehead; these patterns appeared in 38 of 50 induced with 8% sevoflurane and in 26 of 50 induced with 6%.",
    doi: "10.1371/journal.pone.0089191",
    note: "One of the three papers whose printed traces were measured for the drawn spikes.",
  },
  gibert12: {
    s: "Gibert 2012", ok: false,
    full: "Gibert S, Sabourdin N, Louvet N, Moutard ML, Piat V, Guye ML, Rigouzzo A, Constant I. Epileptogenic effect of sevoflurane: determination of the minimal alveolar concentration of sevoflurane associated with major epileptoid signs in children. Anesthesiology 2012;117(6):1253-61. 79 children aged 3 to 11 years, recorded from the forehead with a two-channel BIS monitor.",
    doi: "10.1097/ALN.0b013e318273e272",
    note: "Abstract and figures seen, full text not read. Used here only for the size and spacing of the spikes on its printed traces.",
  },
  miao22: {
    s: "Miao 2022", ok: false,
    full: "Miao M, Han Y, Zhang Y, Xu Y, Zhang L, Yang Y, Sun M, Zhang J. Epileptiform EEG discharges during sevoflurane anesthesia in children: a meta-analysis. Clin Neurophysiol 2022;143:48-55. 11 studies, 448 children; pooled incidence 38.1% (95% CI 19.1 to 59.2).",
    doi: "10.1016/j.clinph.2022.08.019",
    note: "Abstract only. The figures quoted in Spikes and seizures are the abstract's, and the full text should be read before more is taught from it.",
  },
  thomas20: {
    s: "Thomas 2020", ok: true,
    full: "Thomas E, Martin F, Pollard B. Delayed recovery of consciousness after general anaesthesia. BJA Educ 2020;20(5):173-179. A review of why a patient may not wake after an anaesthetic. Its table of rare causes includes seizures, with non-convulsive status epilepticus among them.",
    doi: "10.1016/j.bjae.2020.01.007",
    note: "The article says the link to anaesthesia rests on a small number of case reports, and it takes its account of non-convulsive status from an earlier review (Carter and Adapa 2015).",
  },
  harada21: {
    s: "Harada 2021", ok: true,
    full: "Harada H, Muta S, Kakuma T, et al. Accuracy of BIS monitoring using a novel interface device connecting conventional needle-electrodes and BIS sensors during frontal neurosurgical procedures. PLoS One 2021;16(10):e0258647. Recordings from a BIS VISTA monitor in which the signal quality figure dips every ten minutes, at the monitor's automatic impedance check.",
    doi: "10.1371/journal.pone.0258647",
    note: "The paper does not describe what the check does to the trace. The instructions for use of a patient monitor that carries the BIS module say that the ground electrode is checked every ten minutes, that the check takes about four seconds, and that it causes an artefact in the EEG wave. The VitalDB recording does not label the event in case 4165, so calling it the monitor's check rests on its ten-minute clock and its shape.",
  },
  drawn: {
    s: "This programme's drawing", ok: false,
    full: "A statement about how a drawn record behaves on this programme's own displays, checked by measurement on the drawing.",
    doi: "",
    note: "Not a literature finding. It shows how a spectrogram treats sharp waves, and a real monitor filters and scales its signal in its own way.",
  },
};

/* ===================== ESAIC framework coverage =========================== */
/* status: 2 = covered, 1 = partly covered, 0 = out of scope                  */

const FRAMEWORK = [
  ["Basic", "EEG Fundamentals", [
    ["FD1", "Describe the basic principles of EEG", 2, "02, 04"],
    ["FD2", "Describe the neurophysiological basis of EEG signals", 2, "02, 04"],
    ["FD3", "Explain why EEG monitoring is applied in anaesthesia", 2, "01"],
    ["FD4", "Proficiency in correct application of EEG electrodes", 0, "Needs a monitor and a head"],
    ["FD5", "Identify and troubleshoot common technical issues", 1, "05"],
    ["FD8", "Name the clinical indications for EEG monitoring", 2, "01"],
    ["FD12", "Identify and recognise basic EEG patterns", 2, "06–11"],
    ["FD13", "Relationship between EEG signatures and clinical effects", 2, "08, 10"],
    ["FD14", "EEG hardware: electrodes, impedance, filters", 1, "04 — filter conventions only; electrodes and impedance need a monitor"],
    ["FD19", "Importance of recognising basic patterns", 2, "01"],
  ]],
  ["Basic", "Raw EEG", [
    ["RW4", "Identify and explain fundamental raw EEG patterns", 2, "04, 06–08"],
    ["RW5", "Transition from wakefulness to deep anaesthesia: amplitude and peak frequency", 2, "10, 11"],
    ["RW7", "Raw EEG across induction, maintenance and emergence, including baseline", 2, "10, 17"],
    ["RW11", "Recognise and differentiate spike and burst suppression patterns", 2, "11, 16"],
    ["RW12", "Identify raw EEG changes with different anaesthetic agents", 2, "08, 09"],
    ["RW13", "Feasibility of staging anaesthesia on raw EEG: awake, alpha-delta, burst suppression", 2, "06, 08, 11"],
  ]],
  ["Basic", "Anaesthetic effects on the EEG", [
    ["EF1", "How agent classes produce distinct EEG signatures", 2, "08"],
    ["EF7", "Single-agent signatures against multimodal anaesthesia and drug combinations", 2, "09"],
  ]],
  ["Basic", "(Semi-)Processed EEG", [
    ["PR2", "Interpret and use pEEG to guide anaesthesia management", 2, "12, 14"],
    ["PR3", "Principles of spectral analysis and the density spectral array", 2, "02"],
    ["PR4", "Read and interpret spectral analysis rather than index construction", 2, "02, 12"],
    ["PR5", "Strengths and limitations of pEEG against raw EEG", 2, "12"],
    ["PR6", "Relevance of SEF, EMG, BSR and Signal Quality Index", 2, "05, 11, 12"],
    ["PR14", "Critique EEG indices and their risk of misinterpretation", 2, "12"],
  ]],
  ["Basic", "Artefacts", [
    ["AR1", "Identify common artefacts: EMG, electrode movement, electrical noise, eye movement", 2, "05"],
    ["AR2", "Differentiate artefacts from genuine EEG signals", 2, "05"],
    ["AR3", "Proficiency in recognising and mitigating artefacts during monitoring", 1, "05 — recognition only; mitigation needs the machine"],
    ["AR5", "Distinguish technical from physiological artefacts", 2, "05"],
  ]],
  ["Basic", "Nociception", [
    ["NC11", "Recognise nociception-related EEG patterns and their significance", 2, "10"],
    ["NC12", "Interpret alpha drop-out alongside other clinical signs", 2, "10, 14"],
  ]],
  ["Basic", "Patient variability", [
    ["PV1", "Variations in specific populations: older adults, paediatric", 2, "13"],
    ["PV2", "How age-related and developmental differences affect monitoring", 2, "13"],
    ["PV3", "Adjust management based on patient-specific EEG variation", 1, "13, 14"],
    ["PV6", "Individual variability beyond age", 1, "13 — named, not modelled"],
    ["PV8", "Frequency-band power and frontal alpha waves", 2, "02, 07"],
    ["PV10", "Outcomes associated with burst suppression", 1, "11 — association stated, evidence not taught in depth"],
    ["PV11", "Identify high-risk patients for PND by pre- or intra-operative EEG", 1, "13"],
  ]],
  ["Basic", "Integration with anaesthetic management", [
    ["AM1", "How EEG monitoring integrates with overall management", 2, "14"],
    ["AM2", "Role of EEG in preventing over-sedation or inadequate anaesthesia", 2, "01, 14"],
    ["AM3", "Communicate EEG findings to the team to inform decisions", 2, "14"],
  ]],
  ["Basic", "Clinical immersion", [
    ["CI1", "Clinical immersion, including video-based scenarios of real EEG", 1, "15, 17: short real recordings and one real case in eight stretches, not video"],
    ["CI2", "Use video and pictures from real clinical scenarios", 1, "05, 15, 17: real recordings with the monitor's own figures"],
    ["CI5", "Use quizzes to reinforce learning", 2, "Drill mode"],
  ]],
  ["Basic", "Continuous professional learning", [
    ["PL1", "Commitment to continuous learning and staying updated", 1, "Sources panel"],
    ["PL3", "Foster an interest in EEG monitoring", 2, "Whole programme"],
    ["PL4", "Establish continuing update sessions", 0, "Departmental, not an app feature"],
  ]],
  ["Advanced", "Advanced EEG concepts", [
    ["AC7", "Identify epileptiform activity", 1, "16: drawn spikes and a drawn seizure on a forehead channel, not real records"],
  ]],
  ["Advanced", "In-depth analysis of EEG patterns", [
    ["AN1", "Define spindle characteristics: frequency, amplitude, typical locations", 2, "06, 08"],
    ["AN4", "Proficiency in visually identifying spindles", 2, "06, 08, Drill"],
    ["AN12", "Clarify the terminological difference between spindle activity and alpha power", 2, "07"],
  ]],
  ["Advanced", "Quantitative EEG analysis", [
    ["QT1", "Limitations and biases of quantitative EEG metrics", 2, "12"],
  ]],
  ["Advanced", "Research, mentorship, lifelong learning", [
    ["RI1", "Engage with current research literature", 0, "Not an EEG competency"],
    ["RI8", "Support international collaborations in EEG research", 0, "Not an EEG competency"],
    ["MT1", "Mentor colleagues in advanced EEG concepts", 0, "Not an EEG competency"],
    ["MT2", "Develop and deliver advanced EEG educational content", 0, "Not an EEG competency"],
    ["MT4", "Strive for high-quality mentorship and teaching", 0, "Not an EEG competency"],
    ["LL2", "Foster interdisciplinary collaboration", 0, "Not an EEG competency"],
    ["LL6", "Launch knowledge-spreading projects", 0, "Not an EEG competency"],
  ]],
];

/* ===================== curriculum ========================================= */

const MODULES = [
  {
    n: "01", id: "why", title: "Why look at all", mins: 5,
    codes: ["FD3", "FD8", "FD19", "AM2"],
    aim: "Know what the EEG adds that no other monitor gives you, and when to reach for it.",
    points: [
      { t: "Every other organ has a monitor that reads the organ. The brain is the target of the drug, and for most of a case we infer its state from blood pressure, heart rate and end-tidal agent. The EEG reads the target.", r: "guay", cfg: { state: "propofol" }, look: "Nothing on this display is derived from a haemodynamic variable." },
      { t: "The old case for monitoring was preventing awareness. The current case is avoiding excess: unnecessarily deep anaesthesia, particularly in older and frailer patients.", r: "esaic", cfg: { state: "propofol", bsr: 0.5 }, look: "This record is not light. It is far too deep, and the blood pressure will not tell you." },
      { t: "Two patients on the same dose of the same drug can be in different states. Dose is an input. The EEG is an output.", r: "guay", cfg: { state: "propofol", age: 82 }, look: "Same propofol, an 82-year-old. Compare the amplitude with a 30-year-old on the same dose in Age changes the picture." },
      { t: "Reaching for it is cheap. Not reading it is the expensive part, and that is what this programme is for.", r: "esaic", cfg: { state: "propofol" }, look: "" },
    ],
    prompt: "Ask the group: in the last month, name one case where you would have changed something if you had been reading the EEG.",
  },
  {
    n: "02", id: "displays", title: "The two displays", mins: 7,
    codes: ["FD1", "FD2", "PR3", "PR4", "PV8"],
    aim: "Read a trace and a density spectral array together, and know which question each answers.",
    points: [
      { t: "The trace answers what is happening now. The spectrogram — the density spectral array on most monitors — answers what has been happening. Neither replaces the other.", r: "guay", cfg: { state: "awake" }, look: "The two lanes move at different speeds. That is the point of having both." },
      { t: "On the DSA, frequency runs up the side, time runs across, and colour is how much of each rhythm is present. Nothing else is encoded.", r: "guay", cfg: { state: "propofol" }, look: "The band near 10 Hz is frontal alpha. The heat along the bottom is slow-delta." },
      { t: "The signal is the summed post-synaptic activity of cortical neurons under the electrode, filtered by skull and scalp. It is cortex you are reading, and mostly the cortex nearest the sensor.", r: "purdon15", cfg: { state: "propofol" }, look: "Which is why where the sensor is placed decides what you can see. Where the alpha is takes that further." },
      { t: "Amplitude changes five to twenty times between states. A fixed gain flattens most of them, so the µV readout matters as much as the shape.", r: "guay", cfg: { state: "awake" }, look: "Switch to propofol and watch the peak-to-peak number, not just the picture." },
      { t: "Bands used here: slow below 1 Hz, delta 1 to 4, theta 4 to 8, alpha 8 to 12, beta 13 to 25, gamma above 25.", r: "guay", cfg: { state: "propofol" }, look: "Other papers set slightly different edges. Say which you are using." },
    ],
    prompt: "Ask the group: on your own monitor, which display do you actually look at during a case, and what does that cost you?",
  },
  {
    n: "03", id: "bands", title: "The frequency bands", mins: 13,
    codes: ["FD1", "PV8", "PR3", "RW4"],
    aim: "Meet alpha, beta, theta, delta, slow and gamma one at a time, before meeting them mixed together.",
    points: [
      { t: "The vertical axis of the DSA is frequency, so the bands are how you read it. Every state in this programme is a mixture of three to six of them. Here is one at a time, which is something you will never see in a patient.", r: "guay", cfg: { band: "alpha", window: 4, scale: 200 }, ctrl: "band", look: "Tap through the six. Watch the trace change speed and the DSA stripe move up the axis. Each is one oscillator waxing and waning — real rhythms are messier than this, and no patient produces one band alone." },
      { t: "Slow, below 1 Hz. The largest and slowest thing on the record, and the band that grows most as anaesthesia deepens.", r: "guay", cfg: { band: "slow", window: 6, scale: 300 }, ctrl: "band", look: "About 120 µV peak to peak here. Nothing else on the record is this big." },
      { t: "Delta, 1 to 4 Hz. Dominant under general anaesthesia and in deep sleep. In the youngest infants it dominates the record at baseline, which is why an index built for adults misreads them.", r: "guay", cfg: { band: "delta", window: 5, scale: 260 }, ctrl: "band", look: "Two cycles a second. Count them against the one-second gridlines." },
      { t: "Theta, 4 to 8 Hz. This is sevoflurane's extra stripe against propofol, and it reappears during emergence.", r: "akeju14s", cfg: { band: "theta", window: 4, scale: 180 }, ctrl: "band", look: "Akeju 2014 puts the sevoflurane coherence peak at 4.9 Hz, near the bottom of this band." },
      { t: "Alpha, 8 to 12 Hz. The band that moves — occipital when awake with the eyes closed, frontal under a GABA-A anaesthetic. Most of this programme is about that one fact.", r: "purdon15", cfg: { band: "alpha", window: 4, scale: 160 }, ctrl: "band", look: "Ten cycles a second. This is the rhythm you will be asked to find most often." },
      { t: "Beta, 13 to 25 Hz. Rises at induction before consciousness is lost, which is paradoxical excitation rather than lightening, and again in light anaesthesia.", r: "purdon15", cfg: { band: "beta", window: 3, scale: 120 }, ctrl: "band", look: "Narrow the window to see individual cycles. It is already hard to count." },
      { t: "Gamma, above 25 Hz. On a forehead channel a large part of it is frontalis muscle rather than cortex. Ketamine is the anaesthetic that puts real cortical gamma there.", r: "guay", cfg: { band: "gamma", window: 2, scale: 90 }, ctrl: "band", look: "At this speed the trace looks like noise. That is why the DSA exists." },
      { t: "Amplitude falls as frequency rises — around 120 µV for slow against 12 µV for gamma, a factor of ten. That is the 1/f character of the EEG, and it is why one fixed gain cannot show you every band at once.", r: "guay", cfg: { band: "gamma", window: 4, scale: 300 }, ctrl: "band", look: "Leave the scale at 300 µV and step from slow to gamma. The fast bands vanish." },
      { t: "Frequency and duration are two ways of saying the same thing: 10 Hz is 100 ms a cycle, 2 Hz is 500 ms. Wave morphology and nomenclature measures in milliseconds, and this is the bridge to it.", r: "guay", cfg: { band: "alpha", window: 4, scale: 160 }, ctrl: "band", look: "One alpha cycle is 100 ms. A vertex sharp wave is 140 ms — barely longer than a single alpha cycle." },
      { t: "The edges are conventions and they disagree. Purdon's Part I table put alpha at 9 to 12; Guay's Part 2 uses 8 to 12, which is what this programme uses. Sleep work adds sigma at 12 to 15. Markus, in the paediatric data this programme now uses, sets delta 0.5 to 3.5, theta 3.5 to 7.5, alpha 7.5 to 12.5. Say which set you mean.", r: "purdon15", cfg: { band: "alpha", window: 4, scale: 160 }, ctrl: "band", look: "This matters when you compare a number from one paper with a number from another." },
      { t: "Last, a distinction that gets lost. A delta wave is any wave in the delta band. A slow wave is a specific morphology with a sharper down-state. The first is a frequency claim, the second is a shape claim, and they are not interchangeable.", r: "guay", cfg: { band: "delta", window: 6, scale: 260 }, ctrl: "band", look: "Wave morphology and nomenclature is where shape gets its own vocabulary." },
    ],
    prompt: "Ask the group: name the band you would look at first for depth, for nociception, and for artefact. Three different answers.",
  },
  {
    n: "04", id: "describe", title: "Wave morphology and nomenclature", mins: 16,
    codes: ["FD1", "FD2", "FD14", "RW4", "PV8"],
    aim: "Acquire the vocabulary for describing a record you cannot yet name — which is most records, most of the time.",
    points: [
      { t: "Four questions describe any segment of EEG: how fast, how big, how regular, and where. Answer those and you have described it without naming it. Naming comes second, and it depends on this.", r: "purdon15", cfg: { state: "propofol" }, look: "Try it on this record before reading on. Fast or slow, big or small, steady or intermittent, front or back." },
      { t: "How fast: count cycles per second. A narrow window makes counting easy; a wide one shows you rhythm and shape instead. Both are the same signal at different magnifications.", r: "guay", cfg: { state: "awake", ch: 1, window: 2 }, ctrl: "display", look: "Set the window to 2 s and count the peaks in one second. Ten of them is alpha." },
      { t: "How big: peak-to-peak amplitude in microvolts. The readout is the fact; the picture is a setting. Change the vertical scale and the same signal looks entirely different.", r: "guay", cfg: { state: "propofol", scale: 200 }, ctrl: "display", look: "Drag the scale from 500 down to 60 µV. The trace transforms. The µV number does not move." },
      { t: "How regular: continuous, intermittent, or episodic. This is the discriminator the rest of the programme leans on hardest, and it is invisible in a snapshot — it takes a few seconds of watching.", r: "akeju14d", cfg: { state: "dexmedetomidine" }, look: "The 13 Hz activity here arrives and leaves. The propofol alpha in Four agents, four signatures does not." },
      { t: "Morphology is shape, and shape is measured rather than judged. Here is a single element on a quiet background, repeating so you can look at it. The readout gives its duration in milliseconds and its peak in microvolts.", r: "guay", cfg: { state: "quiet", transient: { kind: "kcomplex", period: 3.0 }, window: 4, scale: 300 }, ctrl: "element", look: "Read the two numbers beside the trace. Everything below is a claim about one of them." },
      { t: "The K-complex: a sharp negative component followed by a slower positive one, frontally maximal, and long — around 900 ms here. The usual threshold of at least 0.5 s is an AASM scoring definition, which is licensed and not held in this programme, so treat the number as orientation rather than as a criterion you can quote. Switch to the occipital channel and most of it goes.", r: "guay", cfg: { state: "quiet", transient: { kind: "kcomplex", period: 3.0 }, window: 4, scale: 300 }, ctrl: "element", look: "Front to back it is about four to one. Topography is part of the description, not an afterthought." },
      { t: "The vertex sharp wave is the same family and six times shorter, around 140 ms here — a figure from clinical convention rather than from any source held in this programme. Sharp means SHORT. It does not mean steeply drawn — change the vertical scale and the steepness changes while the duration does not.", r: "convention", cfg: { state: "quiet", transient: { kind: "vertex", period: 3.0 }, window: 4, scale: 300 }, ctrl: "element", look: "Flip between vertex and K-complex. Only one number separates them, and it is the one on the left." },
      { t: "A sleep spindle is not an element at all but a run of oscillation, 11 to 16 Hz, lasting around 800 ms. Put it beside a K-complex and you have the difference between a deflection and a rhythm.", r: "prerau", cfg: { state: "quiet", transient: { kind: "spindleRun", period: 3.0 }, window: 4, scale: 200 }, ctrl: "element", look: "One event, many cycles. That is what makes it a run rather than a wave." },
      { t: "The slow wave, alone. Its down-state is sharper than its up-state — measured here at around 450 ms against Guay's range of 0.25 to 2 s. That asymmetry is physiology, not rendering.", r: "guay", cfg: { state: "quiet", transient: { kind: "slowWave", period: 3.0 }, window: 4, scale: 260 }, ctrl: "element", look: "Now switch polarity to positive-up and watch the asymmetry appear to reverse. Same wave, different convention." },
      { t: "Now find them in context. NREM stage 2 carries K-complexes and spindles together, on slow waves, at full amplitude — which is why sleep records are the largest normal EEG you will see.", r: "prerau", cfg: { state: "nrem2", window: 8, scale: 320 }, ctrl: "element", look: "Wait a few seconds. The K-complexes are intermittent, the spindles episodic, the slow waves continuous. Three regularities on one screen." },
      { t: "Three words everything later depends on. A burst is a segment of activity. Suppression is the near-flat segment between bursts, under 5 µV. Attenuation is a fall in amplitude that does not reach that criterion.", r: "guay", cfg: { state: "propofol", bsr: 0.5 }, look: "Both a burst and a suppression are on screen. The difference between the two words is a number, not an impression." },
      { t: "Where: a channel label names two electrodes, and what you see is the difference between them. A derivation is a subtraction, not a place. That is why one rhythm looks different on different channels.", r: "purdon15", cfg: { state: "propofol", ch: 1 }, look: "Switch between the two channels. One brain, two subtractions, two pictures." },
      { t: "Filters shape the signal before it reaches you: a high-pass removes drift, a low-pass removes high-frequency noise, a notch removes the mains line. A filtered artefact has not gone away. It has been hidden.", r: "guay", cfg: { state: "propofol" }, look: "Worth knowing which filters your monitor applies by default, because nothing on the screen announces them." },
      { t: "One convention that catches everyone once: clinical EEG is traditionally drawn with negative deflections UPWARD, the opposite of most physiological traces. This programme draws negative-up. Flip it and see what changes.", r: "convention", cfg: { state: "quiet", transient: { kind: "kcomplex", period: 3.0 }, window: 4, scale: 300 }, ctrl: "element", look: "A sinusoid looks identical either way. An asymmetric element does not — which is the only reason the convention matters. Verify which way your own equipment draws." },
      { t: "None of this names a drug or a state, and that is the point. Describe first, name second, and you will still have something useful to say about a record that matches nothing in this programme.", r: "esaic", cfg: { state: "ketamine" }, look: "" },
    ],
    prompt: "Ask the group: describe this record in four phrases — how fast, how big, how regular, where. No drug names allowed.",
  },
  {
    n: "05", id: "artefact", title: "What is not the brain", mins: 11,
    codes: ["AR1", "AR2", "AR5", "PR6", "FD5"],
    aim: "Recognise the four common artefacts before you learn to trust anything on the screen.",
    points: [
      { t: "This module comes before everything that teaches you to read the display, on purpose. Everything after it teaches you to read the display, and you cannot do that safely until you can tell which parts of it are not the patient's brain.", r: "esaic", cfg: { state: "propofol", art: {} }, ctrl: "art", look: "Turn each artefact on one at a time and watch what it does to the DSA and to the quality reading." },
      { t: "Frontalis EMG is physiological, and it is the commonest contaminant of a forehead montage. It loads the high frequencies and inflates every index built on them.", r: "guay", cfg: { state: "propofol", art: { emg: 0.55 } }, ctrl: "art", look: "The top of the DSA lights up while the slow-delta and alpha underneath have not changed at all." },
      { t: "Give a relaxant and the EMG goes. The index moves. The brain did not.", r: "guay", cfg: { state: "propofol", art: { emg: 0.55 } }, ctrl: "art", look: "Drag EMG from 55 per cent to zero and watch SEF95 fall without touching the drug." },
      { t: "Mains interference is technical: one narrow line at 50 or 60 Hz depending on where you are. It is the easiest artefact to identify and the easiest to filter.", r: "guay", cfg: { state: "propofol", art: { mains: 0.6, mainsHz: 50 } }, ctrl: "art", look: "Mains shows on the trace as a fast, even ripple that thickens the whole line, and the quality figure falls. The line itself is above the 40 Hz top of this spectrogram, so it does not appear there." },
      { t: "Blinks and eye movement are physiological, large, slow and frontal. They can be mistaken for slow-wave activity by anyone reading amplitude alone.", r: "guay", cfg: { state: "propofol", art: { eye: 0.7 } }, ctrl: "art", look: "Big, brief, stereotyped, and repeating. Real slow waves are none of those things." },
      { t: "Electrode pop and movement are technical: abrupt steps with a decay, often with baseline drift. Amplitude far beyond anything cortex produces is the tell.", r: "guay", cfg: { state: "propofol", art: { pop: 0.7 } }, ctrl: "art", look: "Excursions past 150 µV. No anaesthetised adult cortex does that." },
      { t: "The rule for all four: technical artefacts have shapes physiology cannot make. Physiological artefacts come from muscle and eye, not cortex, and have their own topography.", r: "esaic", cfg: { state: "propofol", art: { emg: 0.3, mains: 0.3, eye: 0.4, pop: 0.3 } }, ctrl: "art", look: "All four at once. This is a record you should refuse to interpret." },
      { t: "The signal quality figure here is illustrative and transparent. Commercial SQI algorithms are proprietary, so treat the number on your own monitor as a flag, not a measurement.", r: "guay", cfg: { state: "propofol", art: { emg: 0.4 } }, ctrl: "art", look: "Quality falls as artefact rises. What it will not tell you is which artefact." },
      { t: "This is a real patient, a man of 38 waking from a propofol anaesthetic, with a BIS of 86 to 95. His monitor's muscle figure, EMG, is near 52, and it was near 27 while he was anaesthetised.", r: "vitaldb", cfg: { rec: "k8", real: true, state: "awake", age: 38, art: { emg: 0.55 }, scale: 300 }, ctrl: "real", look: "Fast activity fills the top of the spectrogram, as the drawn EMG did. The switch shows that drawn version, and A real case, start to finish follows this man through his whole anaesthetic." },
      { t: "This is the same man before induction, awake. His trace swings by several hundred microvolts every second or two, and the swings have the size and shape of blinks and eye movement.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "awake", age: 38, art: { eye: 0.7 }, scale: 300 }, ctrl: "real", look: "The recording does not label them, so this is a reading of their shape: large, slow and repeating. Anyone reading amplitude alone could take them for slow waves." },
      { t: "A monitor can make artefact of its own. Every ten minutes in this man's case the trace jumps, lies flat for about eight seconds and jumps again, and this make of monitor checks its sensor on a ten-minute clock.", r: "harada21", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, look: "The record is the same before and after the flat stretch, and the monitor's own measure of flat record, its suppression ratio, stays at 0 through it. The jump at each end passes 150 µV, the size the drawn electrode pop taught you to distrust." },
    ],
    prompt: "Ask the group: when the index reads unexpectedly high, what are the first three things you check before you change the drug?",
  },
  {
    n: "06", id: "sleep", title: "Awake, and asleep", mins: 8,
    codes: ["RW4", "RW13", "AN1", "AN4"],
    aim: "Separate the three physiological states that all involve a 10 Hz rhythm.",
    points: [
      { t: "Awake with eyes closed: alpha is posterior and it persists. It is the posterior dominant rhythm, and it is why eye closure changes the recording.", r: "purdon15", cfg: { state: "awake", ch: 1 }, look: "Switch to frontal. Most of the alpha goes — and your monitor is on the forehead." },
      { t: "That is an adult statement. In children delta predominates in the awake record at every age, and this module assumes an adult until Age changes the picture says otherwise.", r: "markus", cfg: { state: "awake", age: 0.25, ch: 1 }, ctrl: "age", look: "Drop the age to three months here and the awake baseline stops looking like the one this module is built on." },
      { t: "NREM stage 2: slow waves with spindles on top. Spindles are brief and repeated, not continuous, and they fall around 12 to 15 Hz.", r: "prerau", cfg: { state: "nrem2" }, look: "Time the sigma band on the DSA. Discrete blobs every few seconds, not a stripe." },
      { t: "REM on the raw trace looks close to wake. On the DSA it does not: background power is higher, and REM alpha arrives in bursts at a lower frequency.", r: "prerau", cfg: { state: "rem" }, look: "Compare with awake. The whole field is brighter and the alpha stripe is broken." },
      { t: "Same band, three meanings. An EEG pattern is not the same thing as a brain state, and this is the cleanest demonstration of it.", r: "prerau", cfg: { state: "rem" }, look: "Cycle awake, NREM, REM on one channel at one gain." },
    ],
    prompt: "Ask the group: if REM and wake are hard to separate on the trace, what does that say about a device that reduces the trace to one number?",
  },
  {
    n: "07", id: "topography", title: "Where the alpha is", mins: 7,
    codes: ["PV8", "AN12", "RW4"],
    aim: "Understand anteriorisation, and what a forehead montage can and cannot see.",
    points: [
      { t: "Awake, the alpha is at the back of the head. Move the channel and watch it appear and disappear.", r: "purdon15", cfg: { state: "awake", ch: 1 }, look: "Frontal-to-occipital alpha here is about one to seven." },
      { t: "Under propofol the occipital alpha drains and a frontal alpha appears. The band is the same. The generator is not.", r: "purdon13", cfg: { state: "propofol", ch: 0 }, look: "Switch to occipital under propofol and the stripe fades." },
      { t: "Your monitor reads from the forehead. It never shows the occipital channel, so the migration is invisible in theatre. You only ever see the arrival.", r: "guay", cfg: { state: "propofol", ch: 0 }, look: "This is the most under-taught anatomical fact in processed EEG." },
      { t: "Spindle activity and alpha power are not the same thing, and the difference is continuity rather than frequency. Propofol alpha is continuous. Spindles are episodic.", r: "akeju14d", cfg: { state: "dexmedetomidine" }, look: "Compare this sigma stripe with the propofol alpha stripe. One is broken, one is solid." },
    ],
    prompt: "Ask the group: a patient shows frontal alpha at 10 Hz. Name two entirely different situations that produce it.",
  },
  {
    n: "08", id: "agents", title: "Four agents, four signatures", mins: 10,
    codes: ["EF1", "RW12", "AN1"],
    aim: "Recognise propofol, sevoflurane, ketamine and dexmedetomidine by morphology.",
    points: [
      { t: "Propofol at surgical depth: slow-delta with a strong frontal alpha. This is the reference pattern the others are read against.", r: "purdon15", cfg: { state: "propofol" }, look: "Two features only: heat at the bottom, a solid stripe at 10 Hz." },
      { t: "Sevoflurane: the propofol pattern plus theta, with coherence peaking near 4.9 Hz. Both are GABA-A drugs and the family resemblance is real.", r: "akeju14s", cfg: { state: "sevoflurane" }, look: "A second stripe appears between the slow-delta and the alpha." },
      { t: "Ketamine: gamma alternating with slow-delta, cycling below 1 Hz. Not gamma superimposed on continuous slow waves — the two take turns. Alpha and beta are reduced, not abolished.", r: "akeju16", cfg: { state: "ketamine" }, look: "The top of the DSA flickers in antiphase with the bottom." },
      { t: "Dexmedetomidine: slow-delta with spindles. The morphology resembles stage 2 NREM sleep. The state is not sleep, and the distinction matters.", r: "ab17", cfg: { state: "dexmedetomidine" }, look: "Put this beside NREM 2 from Awake, and asleep. The morphology is the similarity; the pharmacology is not." },
      { t: "Three of these are GABA-A drugs. Ketamine blocks NMDA, dexmedetomidine is an alpha-2 agonist. The mechanism predicts the picture.", r: "purdon15", cfg: { state: "ketamine" }, look: "Run all four at one gain before moving on." },
    ],
    prompt: "Ask the group: you walk into a room and see this DSA. Before you look at the vaporiser, what is running?",
  },
  {
    n: "09", id: "combos", title: "Combinations", mins: 7,
    codes: ["EF7", "RW12"],
    aim: "See what happens to the picture when more than one drug is running, and where the honest limit of that knowledge lies.",
    points: [
      { t: "Almost nobody gives one drug. The single-agent signatures are the vocabulary; real anaesthesia is sentences.", r: "esaic", cfg: { combo: "propofol+remifentanil" }, ctrl: "combo", look: "Cycle the four combinations and watch which features survive and which are swamped." },
      { t: "Propofol with remifentanil looks like propofol. The opioid has no signature of its own at clinical dose — it changes the propofol dose needed to produce this picture, not the picture.", r: "purdon15", cfg: { combo: "propofol+remifentanil" }, ctrl: "combo", look: "What the EEG cannot show you is often the thing that changed." },
      { t: "Add ketamine to propofol and the alpha does not fade, it moves: the peak climbs out of the alpha band into beta, and the slow-delta falls with it.", r: "kim20", cfg: { combo: "propofol+ketamine" }, ctrl: "combo", look: "Watch the stripe climb the axis rather than dim. Put it beside the propofol alpha in Four agents, four signatures." },
      { t: "Propofol with dexmedetomidine puts a continuous alpha and an episodic sigma on the same record. Also interpolated.", r: "interp", cfg: { combo: "propofol+dexmedetomidine" }, ctrl: "combo", look: "Two stripes: one solid, one broken. Naming which is which is the skill." },
      { t: "Nitrous oxide does not suppress the EEG in the way the intravenous and volatile hypnotics do. Slow-delta falls and high-frequency activity rises. Direction is sourced; magnitude here is chosen.", r: "esaic", cfg: { combo: "sevoflurane+n2o" }, ctrl: "combo", look: "A record that looks lighter than the patient is. This is how indices get misled." },
      { t: "Akeju's ketamine cohort mostly had midazolam and fentanyl as well. Even the single-agent literature is often not single-agent.", r: "akeju16", cfg: { combo: "propofol+ketamine" }, ctrl: "combo", look: "Worth saying out loud whenever you teach the four signatures." },
    ],
    prompt: "Ask the group: which drug in your usual technique is invisible on the EEG, and why does that matter?",
  },
  {
    n: "10", id: "case", title: "Through a case", mins: 11,
    codes: ["RW7", "RW5", "NC11", "NC12"],
    aim: "Follow one patient from the pre-induction baseline to emergence, and read the events along the way.",
    points: [
      { t: "Drag the timeline. This is one propofol case from baseline to awake. Everything you have learned so far appears somewhere on it.", r: "guay", cfg: { casePos: 0 }, ctrl: "case", look: "Take it slowly the first time. The phase name changes as you cross each boundary." },
      { t: "Record a baseline before induction. It is the comparison for everything afterwards, and it takes seconds.", r: "esaic", cfg: { casePos: 0.0 }, ctrl: "case", look: "Posterior alpha, low amplitude, EMG present because the patient has muscle tone." },
      { t: "At induction, beta activity rises before it falls. Paradoxical excitation is a drug effect, not the patient lightening.", r: "purdon15", cfg: { casePos: 0.11 }, ctrl: "case", look: "The DSA brightens in the beta band, then collapses downward as consciousness goes." },
      { t: "Loss of consciousness: beta collapses into slow-delta and the frontal alpha begins to build. The alpha arrives after the slow waves, not with them.", r: "purdon15", cfg: { casePos: 0.21 }, ctrl: "case", look: "Watch the order. Slow-delta first, then the stripe." },
      { t: "Maintenance at surgical depth: slow-delta with a continuous frontal alpha. This is the picture the rest of the case is judged against.", r: "guay", cfg: { casePos: 0.34 }, ctrl: "case", look: "Note the amplitude. This is a young adult." },
      { t: "At incision the alpha drops out. Consider inadequate antinociception before lightening: the slow-delta has barely moved. In children a noxious stimulus RAISES delta as well — cannulation evoked a 34 per cent rise in delta without any heart-rate change. The EEG alone does not settle which it is.", r: "guay", cfg: { casePos: 0.52 }, ctrl: "case", look: "Alpha at about 7 per cent of maintenance while slow-delta holds at two thirds. Lightening does not look like that." },
      { t: "If the alpha returns after analgesia without touching the hypnotic, that supports the nociceptive reading. It is one input, weighed with the haemodynamics, the stimulus and the timing — not a test that settles the question on its own.", r: "guay", cfg: { casePos: 0.64 }, ctrl: "case", look: "Scrub back and forth across incision and analgesia a few times." },
      { t: "Emergence runs the film backwards but not symmetrically: slow-delta recedes, theta appears, the alpha weakens, and EMG returns with the muscles.", r: "purdon15", cfg: { casePos: 0.8 }, ctrl: "case", look: "The high frequencies at the end are partly muscle, not cortex waking up." },
      { t: "This emergence is idealised — a clean reversal. Real emergences are where the mess is: agitation, prolonged burst suppression in the frail, and trajectories that do not run backwards. None of that is modelled here, and you should say so when you teach from it.", r: "esaic", cfg: { casePos: 0.88 }, ctrl: "case", look: "Take the sequence as the skeleton, and bring the complications from your own cases." },
      { t: "Finish by comparing the end of the case with the baseline you recorded at the start. That comparison is free and almost nobody makes it.", r: "esaic", cfg: { casePos: 1.0 }, ctrl: "case", look: "Same patient, same electrodes, two ends of one anaesthetic." },
    ],
    prompt: "Ask the group: at incision the alpha disappears. Talk me through what you do, in order, and what you say to the surgeon.",
  },
  {
    n: "11", id: "depth", title: "Depth, and past it", mins: 8,
    codes: ["RW11", "RW13", "PV10"],
    aim: "Recognise burst suppression by amplitude criteria rather than by impression.",
    points: [
      { t: "Take the depth control up from zero. Slow-delta grows, the alpha strengthens, and the record starts to break into bursts.", r: "guay", cfg: { state: "propofol", bsr: 0 }, ctrl: "bsr", look: "Move it slowly. There is no line where suppression begins — it is a continuum." },
      { t: "The criterion is amplitude, not shape: under 5 µV. Monitors usually set detection at 10 µV.", r: "guay", cfg: { state: "propofol", bsr: 0.5 }, ctrl: "bsr", look: "Read the measured BSR and check it against what you see." },
      { t: "At or below 2 µV the record is electrocerebral inactivity. That is a different statement from burst suppression.", r: "guay", cfg: { state: "propofol", bsr: 1 }, ctrl: "bsr", look: "The trace is not flat. It is small. Gain alone can make either look like the other." },
      { t: "Burst suppression is usually a dose effect rather than a target, and it is associated with poorer postoperative neurocognitive outcomes. Association, from observational work.", r: "esaic", cfg: { state: "propofol", bsr: 0.6 }, ctrl: "bsr", look: "Note how little the DSA changes compared with how much the trace does." },
      { t: "Indices under-report suppression, particularly in older adults and low-voltage records. If you want to know about suppression, look at the trace.", r: "esaic", cfg: { state: "propofol", bsr: 0.5, age: 84 }, ctrl: "bsr", look: "An 84-year-old in burst suppression. The amplitudes were low before the suppression started." },
    ],
    prompt: "Ask the group: your patient has a BSR of 40 per cent on a standard maintenance dose. What do you change first, and what do you check first?",
  },
  {
    n: "12", id: "index", title: "One number, four brains", mins: 8,
    codes: ["PR2", "PR5", "PR6", "PR14", "QT1"],
    aim: "Know what a processed index summarises, and where the summary fails.",
    points: [
      { t: "SEF95 is the frequency below which 95 per cent of the power lies. It is defined, computable and shown live here. BIS, PSi and the Narcotrend index are proprietary and cannot be reproduced.", r: "guay", cfg: { state: "propofol" }, look: "That is not a limitation of this app. It is a limitation of the field." },
      { t: "Run the four agents and watch SEF95. Ketamine pushes it up while the patient is anaesthetised, because gamma is high-frequency power.", r: "akeju16", cfg: { state: "ketamine" }, look: "Propofol near 10 Hz, ketamine near 28. Same clinical state, opposite direction of travel." },
      { t: "Dexmedetomidine and NREM stage 2 give nearly the same SEF95 from entirely different pharmacology. The number cannot separate them.", r: "akeju14d", cfg: { state: "dexmedetomidine" }, look: "Switch between dex and NREM 2 and watch the readout barely move." },
      { t: "Indices are built largely on GABA-A anaesthesia, they lag state transitions, and they are degraded by EMG. Each of those is a specific, predictable failure, not general unreliability.", r: "esaic", cfg: { state: "propofol", art: { emg: 0.5 } }, ctrl: "art", look: "Add EMG and watch SEF95 climb on an unchanged brain." },
      { t: "Your monitor shows a number this programme deliberately does not: BIS, PSi or the Narcotrend index. The algorithms are proprietary, so any version here would be invented. What you can take across is the spectrum they were computed from — it is on the same screen.", r: "guay", cfg: { state: "propofol" }, look: "If a number here disagreed with the record beneath it, you would trust the record. Do the same in theatre." },
      { t: "An index is a summary of a spectrum. If the spectrum is on the screen, read it. The number is the abstract, not the paper.", r: "guay", cfg: { state: "propofol" }, look: "Every state in this programme can be named from the DSA. None can be named from the index." },
    ],
    prompt: "Ask the group: name a case where you would deliberately ignore the index. Then name what you would look at instead.",
  },
  {
    n: "13", id: "age", title: "Age changes the picture", mins: 14,
    codes: ["PV1", "PV2", "PV3", "PV6", "PV11"],
    aim: "Adjust expectations for infants, children and the elderly, using the paediatric numbers rather than adult ones.",
    points: [
      { t: "Start with the thing most adult teaching gets wrong. In children, delta is the predominant frequency in every age group ALREADY AWAKE, before any drug. Set the age control to three months and look at the baseline.", r: "markus", cfg: { state: "awake", age: 0.25, ch: 1 }, ctrl: "age", look: "Markus recorded 147 frontal EEGs from 1 month to 8 years. Their own caveat: Narcotrend output without raw traces, so some of that preoperative delta may be eye-movement artefact." },
      { t: "That matters because if delta is already high awake, a rise in delta is a weaker signal of anaesthetic depth in a child than in an adult.", r: "markus", cfg: { state: "awake", age: 0.5, ch: 1 }, ctrl: "age", look: "Drag from 3 months to 35 years and watch the awake baseline change character entirely." },
      { t: "Frontal alpha is absent in the youngest infants. It appears around four to five months, and alpha and beta become established from about six months — the developmental threshold both paediatric datasets converge on.", r: "bong", cfg: { state: "propofol", age: 0.17 }, ctrl: "age", look: "Markus found infants under six months stay delta-dominant intraoperatively, with alpha and beta virtually absent." },
      { t: "Alpha power peaks around six to eight years, then declines through adult life. In some elderly patients it is indiscernible.", r: "guay", cfg: { state: "propofol", age: 7 }, ctrl: "age", look: "Drag from 7 to 85 and watch the stripe fade." },
      { t: "Slow-delta amplitude also falls with age: roughly 30 to 40 µV in a younger adult against 10 to 20 µV at 89.", r: "guay", cfg: { state: "propofol", age: 85 }, ctrl: "age", look: "Read the peak-to-peak at 25 and at 85 on the same dose." },
      { t: "Now the number. In children under two on sevoflurane, the processed index read falsely high in 70 per cent of children, occupying 28 per cent of the maintenance phase — with end-tidal agent and haemodynamics held stable throughout.", r: "yoon", cfg: { state: "propofol", age: 1 }, ctrl: "age", look: "50 children aged 4 to 24 months, BIS and PSi recorded together. This is not an occasional artefact. It is most of the patients, for over a quarter of the case." },
      { t: "Those false elevations have a signature. Delta and theta power FALL while alpha and beta RISE, pushing the spectral edge up to around 19 to 22 Hz.", r: "yoon", cfg: { state: "propofol", age: 1.2 }, ctrl: "age", look: "The index is reading a redistribution of power, not a lighter brain." },
      { t: "And they are separable from real arousal. At true emergence power falls across ALL bands — delta 52 dB against 179, theta 38 against 110. A false positive keeps its total power and moves it up the spectrum.", r: "yoon", cfg: { state: "propofol", age: 1.2 }, ctrl: "age", look: "That is the discriminator to teach: total power down means emergence, total power redistributed means the index is misreading." },
      { t: "Reliability is age-banded, not all-or-nothing. Under three months the burst suppression ratio and SEF95 are both unreliable and there are no alpha oscillations to read. From three to six months alpha starts to appear. From six months the raw EEG, BSR and DSA are all usable.", r: "bong", cfg: { state: "propofol", age: 0.17 }, ctrl: "age", look: "The raw trace stays reliable at every age. It is the derived numbers that fail first." },
      { t: "Isoelectric EEG is common in this population and is not the same thing as burst suppression. It was seen in 32 per cent of 648 children under three across fifteen centres, with a range of 9 to 88 per cent between sites.", r: "bong", cfg: { state: "propofol", age: 1.5, bsr: 0.9 }, ctrl: "bsr", look: "That between-site spread is a practice difference, not a patient difference." },
      { t: "It also carries a haemodynamic association: isoelectric events were associated with moderate to severe hypotension between induction and incision, odds ratio 3.5 to 4.6. Association, from observational work.", r: "bong", cfg: { state: "propofol", age: 1.5, bsr: 0.8 }, ctrl: "bsr", look: "Which is the argument for looking at the trace in the first thirty minutes, when most of it happens." },
      { t: "One trap in the evidence itself. The meta-analysis showing index-guided sevoflurane reduces agent and shortens recovery EXCLUDED children under two, and included two-to-four-year-olds despite the index not being validated below four. It does not support what it is often cited for.", r: "derylo", cfg: { state: "propofol", age: 3 }, ctrl: "age", look: "Nine RCTs, 730 patients, end-tidal sevoflurane down 0.46 per cent and PACU discharge 11.8 minutes sooner — in children over two." },
      { t: "Age is the variability you can predict. Individual variability at the same age is real too, and this programme does not model it. Treat every trace as this patient's.", r: "esaic", cfg: { state: "propofol", age: 40 }, ctrl: "age", look: "Which is the argument for recording a baseline, as in Through a case." },
      { t: "Reading the raw EEG in children is physiologically sensible and now has age-stratified guidance behind it. It is still not outcome-proven. Both halves of that sentence are load-bearing.", r: "paeds", cfg: { state: "propofol", age: 1 }, ctrl: "age", look: "This is the honest position, and it is the one to teach." },
    ],
    prompt: "Ask the group: a six-month-old on sevoflurane has an index of 65. What do you do, and what would change your mind?",
  },
  {
    n: "14", id: "act", title: "Acting on it, and saying it", mins: 8,
    codes: ["AM1", "AM2", "AM3", "PR2", "PV3"],
    aim: "Turn a reading into a decision, and a decision into a sentence someone else can act on.",
    points: [
      { t: "A reading that changes nothing is a hobby. Before you look, decide what finding would change what you do.", r: "esaic", cfg: { state: "propofol" }, look: "Three findings change management: suppression, alpha dropout, and a picture that does not match the dose." },
      { t: "Suppression on a standard dose: reduce the hypnotic, and look for why this patient needed less — age, frailty, hypovolaemia, hypothermia, low cardiac output.", r: "esaic", cfg: { state: "propofol", bsr: 0.55 }, ctrl: "bsr", look: "The EEG tells you that it happened. It does not tell you why." },
      { t: "Alpha dropout at a surgical stimulus: consider treating the nociception and watching whether the alpha returns, rather than deepening first. Read the result with everything else in front of you.", r: "guay", cfg: { casePos: 0.52 }, ctrl: "case", look: "Scrub from incision to analgesia. That transition is the argument." },
      { t: "A picture that does not match the dose is a reason to check the sensor before you change the drug. Artefact first, pharmacology second.", r: "esaic", cfg: { state: "propofol", art: { emg: 0.5, pop: 0.4 } }, ctrl: "art", look: "What is not the brain exists so this check is quick." },
      { t: "Then say it in a form the team can use. Not \"the EEG looks deep\" but: what you see, what you think it means, what you are doing, and what you want from them.", r: "esaic", cfg: { state: "propofol", bsr: 0.55 }, look: "Try: \"I have burst suppression at 40 per cent on a normal dose. I am turning the propofol down and I would like the pressure supported rather than the depth increased.\"" },
      { t: "The surgeon does not need the spectrogram. They need to know whether you are about to change something that affects them, and when.", r: "esaic", cfg: { state: "propofol" }, look: "One sentence, no jargon, with a timeframe in it." },
    ],
    prompt: "Ask the group: take the last EEG finding any of you acted on. Say it back in four parts — see, mean, doing, need.",
  },
  {
    n: "15", id: "real", title: "Real records", mins: 7,
    codes: ["CI1", "CI2"],
    aim: "See the signatures you have learned in recordings from real patients, and see what a drawing leaves out.",
    points: [
      { t: "Apart from the three real artefacts in What is not the brain, everything before this module was drawn. These are recordings from real patients in an open research database, and each one is a short stretch that repeats.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "This is a woman of 20 on propofol. BIS and SR under the picture are the monitor's own figures, recorded with the trace, and the switch shows the drawn version of the same state." },
      { t: "Her propofol is steady at 3.0 µg/ml at the effect site. The slow waves along the bottom and the alpha band near 11 Hz are the two things the drawings taught you to find, and both are here.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "Watch the alpha band thicken and thin from second to second. Then use the switch: the drawn band does the same, with less activity around it." },
      { t: "This woman is 73 and her propofol is steady at 2.7 µg/ml. Her monitor reads a BIS near 42, close to the last patient, yet her alpha band is faint and her whole record is smaller.", r: "vitaldb", cfg: { rec: "c2038", real: true, state: "propofol", age: 73, scale: 300 }, ctrl: "real", look: "The slow waves are still there, and the alpha band that was clear at 20 is hard to find at 73. Age changes the picture covered this with drawings." },
      { t: "This man of 40 is on sevoflurane at an end-tidal 1.8 per cent. The slow waves and the alpha band are here again, and the space between them holds more activity than it did on propofol.", r: "vitaldb", cfg: { rec: "c5918", real: true, state: "sevoflurane", age: 40, scale: 300 }, ctrl: "real", look: "Look between 4 and 8 Hz. This is the theta that the drawn sevoflurane shows as a stripe, and on a real record it is a faint fill." },
      { t: "This woman of 29 is also on sevoflurane, at an end-tidal 2.0 per cent. Her picture is close to the propofol recordings, because the two drugs share the slow waves and the alpha band.", r: "vitaldb", cfg: { rec: "c2182", real: true, state: "sevoflurane", age: 29, scale: 300 }, ctrl: "real", look: "Read the depth from the picture and take the name of the drug from the anaesthetic machine. On these recordings the two drugs are hard to tell apart." },
      { t: "This man of 76 is in burst suppression on propofol at 3.0 µg/ml. Bursts of activity alternate with flat stretches, and the monitor's suppression ratio, SR, stays near 57, so more than half of the last minute was flat.", r: "vitaldb", cfg: { rec: "c2949", real: true, state: "propofol", age: 76, bsr: 0.55 }, ctrl: "real", look: "On the spectrogram each flat stretch is a dark gap between columns of colour. The drawn version has shorter bursts and shorter gaps, so its gaps show less." },
      { t: "This man of 68 is in burst suppression with his propofol near 1.7 µg/ml. That is about half the level the first patient had, and she showed no suppression at all.", r: "vitaldb", cfg: { rec: "c818", real: true, state: "propofol", age: 68, bsr: 0.4 }, ctrl: "real", look: "His monitor reads SR near 39 and BIS near 26. A low figure on the pump does not rule out a deep picture." },
      { t: "Burst suppression happens on sevoflurane too. This man of 71 has an end-tidal of 2.9 per cent, and his suppression ratio moves between 33 and 64 over this stretch.", r: "vitaldb", cfg: { rec: "c2601", real: true, state: "sevoflurane", age: 71, bsr: 0.5 }, ctrl: "real", look: "The pattern matches the propofol recordings. Burst suppression does not tell you which drug caused it." },
      { t: "Real records are less tidy than drawings: amplitude differs from patient to patient and more activity fills the space between the bands. The slow waves, the alpha band and the flat stretches are still the things you learned to find.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "This module has no awake or induction recording. A real case, start to finish has both." },
    ],
    prompt: "Ask the group: which of these recordings would you have recognised without the caption, and what on the picture would you have used?",
  },
  {
    n: "16", id: "spikes", title: "Spikes and seizures", mins: 10,
    codes: ["RW11", "AC7"],
    aim: "Recognise a spike, repeating spikes and a seizure on a drawn record, and know what a forehead strip can miss.",
    points: [
      { t: "A spike is one pointed wave that stands out from the record around it. It lasts under 70 ms at its base, so on screen it is a thin point, and a slower wave often follows it.", r: "acns21", cfg: { state: "quiet", transient: { kind: "spike", period: 3.0 }, window: 4, scale: 300 }, ctrl: "epi", look: "Read the two numbers beside the trace. This spike lasts about 50 ms and peaks near 130 µV." },
      { t: "Width separates a spike from the elements in Wave morphology and nomenclature. The vertex sharp wave lasts about 140 ms and the K-complex about 900 ms, and both belong to normal sleep.", r: "acns21", cfg: { state: "quiet", transient: { kind: "vertex", period: 3.0 }, window: 4, scale: 300 }, ctrl: "element", look: "This is the vertex sharp wave again. From 70 to 200 ms the name is sharp wave, and under 70 ms it is spike." },
      { t: "The published examples come from children breathing sevoflurane for induction, recorded from the forehead as your monitor records. This drawing is a child of five on sevoflurane with a single spike every few seconds.", r: "schultz12", cfg: { state: "sevoflurane", age: 5, epi: "sporadic", window: 8, scale: 400 }, ctrl: "epi", look: "Wait for one. It is taller and thinner than the waves around it, a slower wave follows it, and the gaps between spikes are uneven." },
      { t: "Repeating spikes come at a nearly even interval, with plain record between one and the next. On the published forehead traces they come about every half second.", r: "schultz12", cfg: { state: "sevoflurane", age: 5, epi: "periodic", window: 8, scale: 400 }, ctrl: "epi", look: "Count them across the trace: about two a second, each one standing apart from the next." },
      { t: "A spike holds every frequency at once. Repeating spikes therefore brighten the whole spectrogram and lift the spectral edge while the anaesthetic stays the same.", r: "drawn", cfg: { state: "sevoflurane", age: 5, epi: "periodic", window: 8, scale: 400 }, ctrl: "epi", look: "SEF95 reads about 14 Hz with the spikes. Tap None and it returns to about 10 Hz." },
      { t: "A seizure on the EEG has a definition with numbers in it: discharges averaging more than 2.5 a second for at least 10 seconds, or any pattern that evolves for at least 10 seconds.", r: "acns21", cfg: { state: "sevoflurane", age: 5, epi: "seizure", window: 10, scale: 400 }, ctrl: "epi", look: "It begins about eight seconds after you arrive and returns every 36 seconds. The spikes start fast and small, slow and grow for about 14 seconds, then stop. It is drawn from the definition, and no recording was copied." },
      { t: "Evolving means a steady change in rate, shape or place. This seizure evolves in rate: its spikes slow from about five a second to about three.", r: "acns21", cfg: { state: "sevoflurane", age: 5, epi: "seizure", window: 10, scale: 400 }, ctrl: "epi", look: "On the spectrogram it is a ladder of bright bands sliding downward. The lowest band is the rate of the spikes and the others are multiples of it." },
      { t: "These patterns are common in children under sevoflurane and seizures are rare. A review of 13 studies found an abnormal EEG pattern in 192 of 621 children and lists two seizures, and it calls their clinical importance unclear.", r: "chao23", cfg: { state: "sevoflurane", age: 5, epi: "sporadic", window: 8, scale: 400 }, ctrl: "epi", look: "Tap through the patterns. The seizure is the rare one." },
      { t: "They are seen more often at high concentrations. In a meta-analysis of 11 studies and 448 children, discharges appeared in 1.7 per cent of children whose induction began at a low sevoflurane concentration and in 47.7 per cent when it began high.", r: "miao22", cfg: { state: "sevoflurane", age: 5, epi: "periodic", window: 8, scale: 400 }, ctrl: "epi", look: "" },
      { t: "Usually nothing shows on the child. In one study of 70 children induced with 8 per cent sevoflurane, 14 had these patterns and none of them moved with them.", r: "schultz12", cfg: { state: "sevoflurane", age: 5, epi: "periodic", window: 8, scale: 400 }, ctrl: "epi", look: "The trace is the only place these spikes show." },
      { t: "Burst suppression also comes and goes on a quieter record, so it can be taken for repeating spikes. A burst lasts half a second or more and holds several waves, and a spike is a single point under 70 ms.", r: "acns21", cfg: { state: "sevoflurane", age: 5, bsr: 0.5, window: 8, scale: 400 }, ctrl: "epi", look: "Each burst here holds many waves and lasts far longer than a spike. Tap Repeating to lay the spikes over it and compare the two." },
      { t: "With one or two channels, electrode artefact is hard to separate from true spikes. A pop jumps and takes a second or so to drift back, and a spike rises and falls within 70 ms.", r: "chao23", cfg: { state: "sevoflurane", age: 5, art: { pop: 0.7 }, window: 8, scale: 400 }, ctrl: "epi", look: "Wait for a pop: a step with a slow return and nothing after it. Tap Now and then to put spikes on the same record." },
      { t: "Status epilepticus on the EEG is seizure activity that carries on. The definition asks for one seizure lasting ten minutes without a break, or for seizures that add up to a fifth of any hour.", r: "acns21", cfg: { state: "sevoflurane", age: 5, epi: "seizure", window: 10, scale: 400 }, ctrl: "epi", look: "The drawn seizure stops after about 14 seconds. In status this activity would carry on for ten minutes or more." },
      { t: "With no convulsion to see, a seizure or status epilepticus is called non-convulsive, and it takes an EEG to find it. After an anaesthetic, non-convulsive status is a rare reason for a patient not waking, and it is known from a small number of case reports.", r: "thomas20", cfg: { state: "sevoflurane", age: 5, epi: "seizure", window: 10, scale: 400 }, ctrl: "epi", look: "" },
      { t: "A forehead strip samples a small part of the head, so it can miss spikes elsewhere and cannot show how widespread a pattern is. This module teaches you to notice and describe these patterns, and diagnosing a seizure takes a full-head EEG and someone trained to read it.", r: "chao23", cfg: { state: "sevoflurane", age: 5, epi: "seizure", window: 10, scale: 400 }, ctrl: "epi", look: "" },
    ],
    prompt: "Ask the group: thin points appear on the trace, two a second, during a sevoflurane induction in a child. How would you describe them to a colleague, and what else could they be?",
  },
  {
    n: "17", id: "realcase", title: "A real case, start to finish", mins: 9,
    codes: ["CI1", "CI2", "RW7"],
    aim: "Follow one real patient from before induction to after waking, with the monitor's BIS and the pump's propofol level beside the record.",
    points: [
      { t: "This module follows one man of 38 through one anaesthetic, from the minutes before induction to the minutes after he wakes. He had an operation on his chest under propofol and remifentanil, and his recording comes from the same open database as Real records.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The ribbon over the trace is his whole recording, from minute 2 on the left to minute 93 on the right, and the white mark shows where the stretch on screen comes from. The larger strip adds the monitor's BIS, with 40 to 60 shaded, and the pump's estimate of propofol at the effect site. Its two arrows step through eight moments of the case." },
      { t: "Seven minutes into the recording he is awake and no propofol has been given. The monitor reads a BIS of 92 to 98, and the trace swings by several hundred microvolts every second or two.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The swings have the size and shape of blinks and eye movement, the artefact drawn in What is not the brain. They fill the bottom of the spectrogram with a strong slow band, which in this awake man comes from his eyes. They also pull the spectral edge under the picture down to about 5 Hz." },
      { t: "Propofol starts at about nine and a half minutes, and this stretch is the 74 seconds that follow. The pump's estimate climbs from 0.6 to 3.9 µg/ml and the BIS falls from 97 to 45.", r: "vitaldb", cfg: { rec: "k2", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "For about the first 15 seconds little changes. Then activity grows between 4 and 25 Hz, and the slow waves build along the bottom after it. When the stretch ends it starts again, and a line across the trace and the spectrogram marks the place." },
      { t: "At 13 minutes the pump's estimate is steady at 4.0 µg/ml, and the monitor still reads a BIS between 61 and 80. A broad band of activity runs from alpha up into beta, and the slow waves are small.", r: "vitaldb", cfg: { rec: "k3", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The effect-site figure is a calculation from a model of an average patient. The picture is this patient's own, and his BIS first reaches the 30s at 30 minutes, some twenty minutes after the propofol was started." },
      { t: "At 45 minutes surgery is under way and the propofol estimate is steady at 3.5 µg/ml. Large slow waves run along the bottom with an alpha band near 11 Hz above them, and the BIS reads 33 to 39.", r: "vitaldb", cfg: { rec: "k4", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "This is the propofol picture from the drawn modules and from Real records. The monitor's muscle figure, EMG, is near 27, and it stays there through maintenance." },
      { t: "At 62 minutes the trace jumps, lies flat for about eight seconds and jumps again. The same event returns every ten minutes through the whole case, and this make of monitor checks its sensor on a ten-minute clock.", r: "harada21", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The recording does not label the event, so its name here is a reading of that clock. The monitor's suppression ratio, SR, stays at 0 through the flat stretch, and the evenly spaced vertical lines on the ribbon are the same event at each of its returns." },
      { t: "At 85 minutes the propofol estimate has come down to 1.8 µg/ml and the BIS is climbing from 48 to 62. The slow waves have shrunk to about a quarter of their power in maintenance, and the alpha band is still there.", r: "vitaldb", cfg: { rec: "k6", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The whole trace is smaller than it was at 45 minutes. Step back two places on the strip to maintenance and compare the two, which are drawn at the same scale." },
      { t: "Two minutes later he is waking, and this stretch runs for 74 seconds. The alpha band fades, the trace becomes small and fast, and the BIS rises from 58 to the mid 80s.", r: "vitaldb", cfg: { rec: "k7", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "The monitor's EMG climbs to nearly 50 in the middle of the stretch as muscle activity returns, and muscle can fill the top of the spectrogram as well as the brain can. The pump's estimate hardly moves through all of this, from 1.6 to 1.4 µg/ml." },
      { t: "At 91 minutes his BIS is back at 86 to 95. The pump still estimates 1.2 µg/ml of propofol at the effect site.", r: "vitaldb", cfg: { rec: "k8", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "Slow swings are back on the trace and the alpha band of anaesthesia has gone. The EMG is near 52, against 27 in maintenance, and fast activity fills the top of the spectrogram." },
      { t: "This was one man's anaesthetic, and another patient on the same doses would draw a different record. The order of events is what carries over: fast activity at induction, slow waves with alpha in maintenance, a smaller record as the drug comes down, and muscle at the end.", r: "vitaldb", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, ctrl: "realcase", look: "Step through the eight moments once more, and read the trace and the spectrogram before you read the BIS." },
    ],
    prompt: "Ask the group: at which of the eight moments would you have wanted to change something, and what would you have checked first?",
  },
];

/* ===================== drill bank ========================================= */

const AGENTS = ["propofol", "sevoflurane", "ketamine", "dexmedetomidine"];

/* The bank only ever grows by APPENDING. prog.drill.box is keyed by index, so
   inserting an item would silently shift every stored Leitner box for everyone
   who has already used the app. A gate enforces it. v18 added six so that no
   module sits below three — module 01 had one, and the module check asks
   min(3, pool.length) questions, so finishing it gave a one-question check. */

const DRILLS = [
  { mod: "08", cfg: { state: "propofol", ch: 0 }, q: "Which agent?", opts: AGENTS, a: "propofol",
    why: "Slow-delta with a single continuous frontal alpha stripe and nothing between them. No theta, no gamma, no spindles." },
  { mod: "08", cfg: { state: "sevoflurane", ch: 0 }, q: "Which agent?", opts: AGENTS, a: "sevoflurane",
    why: "The propofol pattern plus a theta stripe near 5 Hz. Both are GABA-A drugs, so the alpha and slow-delta look similar; the theta is the discriminator (Akeju 2014)." },
  { mod: "08", cfg: { state: "ketamine", ch: 0 }, q: "Which agent?", opts: AGENTS, a: "ketamine",
    why: "Gamma alternating with slow-delta rather than superimposed on it, and almost no alpha (Akeju 2016)." },
  { mod: "08", cfg: { state: "dexmedetomidine", ch: 0 }, q: "Which agent?", opts: AGENTS, a: "dexmedetomidine",
    why: "Slow-delta with episodic spindles. Against propofol, the give-away is that the 13 Hz stripe is broken, not solid." },
  { mod: "06", cfg: { state: "awake", ch: 1 }, q: "Which state?", opts: ["awake", "nrem2", "rem", "propofol"], a: "awake",
    why: "Low amplitude with a persistent alpha on an occipital channel. Amplitude alone rules out the anaesthetised states." },
  { mod: "06", cfg: { state: "nrem2", ch: 0 }, q: "Which state?", opts: ["awake", "nrem2", "rem", "propofol"], a: "nrem2",
    why: "Slow waves with brief repeated spindles. Against propofol: the sigma stripe is episodic and there is no continuous alpha." },
  { mod: "06", cfg: { state: "rem", ch: 1 }, q: "Which state?", opts: ["awake", "nrem2", "rem", "propofol"], a: "rem",
    why: "Broadband background higher than eyes-closed wake, with alpha arriving in bursts at a lower frequency. On the trace alone this is close to wake (Prerau 2017)." },
  { mod: "05", cfg: { state: "propofol", ch: 0, art: { emg: 0.7 } }, q: "Artefact or brain?", opts: ["Brain: light", "EMG", "Mains", "Eye movement"], a: "EMG",
    why: "High-frequency load across the top of the DSA with the slow-delta and alpha underneath unchanged. Physiological artefact, frontal, and it will disappear with a relaxant." },
  { mod: "05", cfg: { state: "propofol", ch: 0, art: { mains: 0.75, mainsHz: 50 } }, q: "Artefact or brain?", opts: ["Brain: gamma", "EMG", "Mains", "Electrode pop"], a: "Mains",
    why: "A fast, even ripple thickens the whole trace while the spectrogram stays as it was, because the mains line is above its 40 Hz top. EMG would light up the top of the spectrogram. Mains is a technical artefact." },
  { mod: "05", cfg: { state: "propofol", ch: 0, art: { eye: 0.8 } }, q: "Artefact or brain?", opts: ["Slow waves", "Eye movement", "Mains", "Burst suppression"], a: "Eye movement",
    why: "Large, brief, stereotyped, repeating, frontal. Physiological artefact. Real slow waves are none of those things." },
  { mod: "05", cfg: { state: "propofol", ch: 0, art: { pop: 0.8 } }, q: "Artefact or brain?", opts: ["Bursts", "EMG", "Electrode pop", "Eye movement"], a: "Electrode pop",
    why: "Abrupt steps with exponential decay and baseline drift, well past 150 µV. Technical — no anaesthetised adult cortex produces that amplitude." },
  { mod: "11", cfg: { state: "propofol", ch: 0, bsr: 0.55 }, q: "What is the approximate burst suppression ratio?", opts: ["0", "0.2", "0.55", "0.9"], a: "0.55",
    why: "Just over half of each 0.5 s epoch falls under the 5 µV suppression criterion. Check your eye against the measured BSR." },
  { mod: "10", cfg: { casePos: 0.11 }, q: "Which phase of the case?", opts: ["Baseline", "Induction", "Maintenance", "Emergence"], a: "Induction",
    why: "Beta activation with slow-delta only beginning. Paradoxical excitation — a drug effect on the way down, not a patient lightening." },
  { mod: "10", cfg: { casePos: 0.52 }, q: "Alpha has gone. What is this?", opts: ["Lightening", "Nociception", "Deepening", "Artefact"], a: "Nociception",
    why: "Alpha collapses to about 7 per cent of maintenance while slow-delta holds at two thirds. Lightening takes the slow-delta with it; nociception does not." },
  { mod: "10", cfg: { casePos: 0.8 }, q: "Which phase of the case?", opts: ["Induction", "Maintenance", "Incision", "Emergence"], a: "Emergence",
    why: "Slow-delta receding, theta appearing, the alpha weakening, and EMG returning with muscle tone." },
  { mod: "09", cfg: { combo: "propofol+remifentanil" }, q: "Propofol with which second drug?", opts: ["Remifentanil", "Ketamine", "Dexmedetomidine", "Nitrous oxide"], a: "Remifentanil",
    why: "It looks exactly like propofol alone, because the opioid has no EEG signature at clinical dose. It changed the dose needed, not the picture." },
  { mod: "13", cfg: { state: "propofol", ch: 0, age: 0.17 }, q: "This is propofol. Why is there no alpha?", opts: ["Too light", "Too deep", "The patient is an infant", "Electrode fault"], a: "The patient is an infant",
    why: "Frontal alpha emerges around four to five months in sedated infants. A two-month-old shows slow-delta without it, and that is normal (Guay 2025)." },
  { mod: "13", cfg: { state: "propofol", ch: 0, age: 88 }, q: "Same dose, same drug. Why is the amplitude low?", opts: ["Too light", "The patient is elderly", "Burst suppression", "EMG"], a: "The patient is elderly",
    why: "Slow-delta amplitude falls with age — about 30 to 40 µV in a younger adult against 10 to 20 µV at 89. Low amplitude here is age, not depth." },
  { mod: "12", cfg: { state: "ketamine", ch: 0 }, q: "SEF95 reads near 28 Hz. Is the patient light?", opts: ["Yes, the patient is light", "No — the agent explains it", "Cannot say", "Yes, deepen"], a: "No — the agent explains it",
    why: "Ketamine's gamma is high-frequency power, so it drags SEF95 and processed indices upward in an anaesthetised patient." },
  { mod: "05", cfg: { state: "awake", ch: 0 }, q: "Frontal channel. What is most of the high-frequency power?", opts: ["Cortical gamma", "Muscle", "Mains", "Alpha harmonic"], a: "Muscle",
    why: "Frontal awake high-frequency activity is substantially frontalis EMG, which is why relaxants move an index without moving the brain." },
  { mod: "01", cfg: { state: "propofol", ch: 0, bsr: 0.5, age: 84 }, q: "Standard maintenance dose, 84 years old. Does this change anything?",
    opts: ["No, this is normal", "Yes — reduce the hypnotic", "Yes — deepen", "Only if the pressure falls"], a: "Yes — reduce the hypnotic",
    why: "Half of each epoch is under the 5 µV suppression criterion on a standard dose. No haemodynamic variable would have told you. Reduce the hypnotic, then look for why this patient needed less." },
  { mod: "02", cfg: { state: "propofol", ch: 0 }, q: "Which display tells you how long this alpha has been present?",
    opts: ["The trace", "The DSA", "Both equally", "Neither"], a: "The DSA",
    why: "The trace shows a few seconds — the state now. The DSA carries the history along its time axis. That division of labour is why the monitor shows both." },
  { mod: "07", cfg: { state: "propofol", ch: 1 }, q: "Propofol at surgical depth, and the alpha is weak. Why?",
    opts: ["Too light", "This is an occipital channel", "The patient is an infant", "Electrode fault"], a: "This is an occipital channel",
    why: "Propofol alpha is frontal. On an occipital derivation it is largely absent — which is anteriorisation, and the reason a forehead sensor sees what it sees." },
  { mod: "14", cfg: { state: "propofol", ch: 0, art: { emg: 0.6 } }, q: "The index has just risen. What do you do first?",
    opts: ["Deepen", "Check the sensor and the EMG", "Give a relaxant", "Nothing"], a: "Check the sensor and the EMG",
    why: "High-frequency load with the slow-delta and alpha unchanged underneath. Artefact first, pharmacology second — the brain has not moved." },
  { mod: "14", cfg: { state: "propofol", ch: 0, bsr: 0.5 }, q: "Which sentence is usable by the team?",
    opts: ["The EEG looks deep", "Burst suppression at 50 per cent on a normal dose — I am reducing the propofol and would like the pressure supported", "The spectrogram shows slow-delta dominance", "I think we should lighten"],
    a: "Burst suppression at 50 per cent on a normal dose — I am reducing the propofol and would like the pressure supported",
    why: "Four parts: what you see, what it means, what you are doing, what you need from them. The others give an impression with no action and no ask." },
  { mod: "04", cfg: { state: "propofol", ch: 0, bsr: 0.45 }, q: "Between the bursts the trace is small but not flat. What is that segment called?",
    opts: ["Attenuation", "Suppression", "Isoelectric", "Artefact"], a: "Suppression",
    why: "Suppression is defined by amplitude: under 5 µV. Attenuation is a fall that does not reach that criterion, and isoelectric is 2 µV or less. Which word you use is a measurement, not an impression." },
  { mod: "04", cfg: { state: "nrem2", ch: 0 }, q: "Describe the 13 Hz activity here in one word.",
    opts: ["Continuous", "Episodic", "Sharp", "Attenuated"], a: "Episodic",
    why: "It arrives in discrete runs under a second long with clear gaps between them. That is what separates a spindle from the continuous alpha of propofol — and it is a description, not yet a diagnosis." },
  { mod: "04", cfg: { state: "quiet", transient: { kind: "vertex", period: 3.0 }, window: 4, scale: 300 }, q: "Read the duration. Which element is this?",
    opts: ["K-complex", "Vertex sharp wave", "Sleep spindle", "Slow wave"], a: "Vertex sharp wave",
    why: "Around 140 ms. A K-complex runs about 900 ms and a spindle about 800 ms, so duration alone settles it. This is why the readout is on screen — sharpness is a measurement, not an impression." },
  { mod: "04", cfg: { state: "quiet", transient: { kind: "spindleRun", period: 3.0 }, window: 4, scale: 200 }, q: "Element or rhythm?",
    opts: ["A single deflection", "A run of oscillation", "Artefact", "Suppression"], a: "A run of oscillation",
    why: "One event lasting about 800 ms, containing many cycles at 11 to 16 Hz. A K-complex or a vertex wave is one deflection; this is a rhythm with a beginning and an end." },
  { mod: "03", cfg: { band: "theta", window: 4, scale: 180 }, q: "One band, alone. Which is it?",
    opts: ["Delta", "Theta", "Alpha", "Beta"], a: "Theta",
    why: "Six cycles a second, so about 170 ms a cycle. Delta would be one to four, alpha eight to twelve. Counting against the one-second gridlines settles it without the spectrogram." },
  { mod: "03", cfg: { band: "gamma", window: 2, scale: 300 }, q: "At 300 µV full scale this band is almost invisible. Why?",
    opts: ["It is filtered out", "Amplitude falls as frequency rises", "The gain is broken", "It is artefact"], a: "Amplitude falls as frequency rises",
    why: "Slow runs around 120 µV peak to peak and gamma around 12 — a factor of ten. That 1/f character is why no single fixed gain shows every band, and why the µV readout matters more than the picture." },
  { mod: "09", cfg: { combo: "propofol+dexmedetomidine" }, q: "Two stripes. Which is which?",
    opts: ["Both continuous", "Solid alpha, broken sigma", "Solid sigma, broken alpha", "Both broken"], a: "Solid alpha, broken sigma",
    why: "Propofol's alpha runs continuously; dexmedetomidine's spindles are episodic. Continuity separates them, not frequency — and this combination is a teaching interpolation, not a measured morphology." },
  { mod: "09", cfg: { combo: "sevoflurane+n2o" }, q: "This record looks lighter than the patient is. Why?",
    opts: ["The vaporiser is low", "Nitrous oxide does not suppress the EEG typically", "Artefact", "The sensor has failed"], a: "Nitrous oxide does not suppress the EEG typically",
    why: "Slow-delta falls and high-frequency activity rises, so an index built on GABA-A anaesthesia reads high while the patient is adequately anaesthetised. Direction is sourced; the magnitudes here were chosen." },
  { mod: "03", cfg: { band: "beta", window: 3, scale: 120 }, q: "Which band, and when would you expect to see it?",
    opts: ["Delta, deep anaesthesia", "Beta, induction or light anaesthesia", "Gamma, ketamine", "Theta, sevoflurane"], a: "Beta, induction or light anaesthesia",
    why: "Around 18 cycles a second. Beta rises at induction before consciousness is lost — paradoxical excitation rather than lightening — and again when anaesthesia is light." },
  { mod: "02", cfg: { state: "propofol", art: { emg: 0.5 } }, q: "The top of the DSA has lit up. What has changed underneath?",
    opts: ["The slow-delta", "The alpha", "Nothing", "Both"], a: "Nothing",
    why: "High-frequency load with the slow-delta and alpha unchanged beneath it. The DSA shows you which part of the picture moved; a single number could not have." },
  { mod: "11", cfg: { state: "propofol", bsr: 0.85, age: 40 }, q: "BSR is 85 per cent. What is the trace doing between bursts?",
    opts: ["Flat, zero", "Under 5 µV", "Under 20 µV", "Oscillating at 1 Hz"], a: "Under 5 µV",
    why: "Suppression is defined by amplitude, not by flatness — under 5 µV. At 2 µV or less you would call it electrocerebral inactivity, which is a different statement." },
  { mod: "12", cfg: { state: "nrem2" }, q: "SEF95 here is about 3 Hz, the same as dexmedetomidine. What does that tell you?",
    opts: ["Same drug", "Same depth", "The number cannot separate them", "Sensor error"], a: "The number cannot separate them",
    why: "Natural stage 2 sleep and an alpha-2 agonist give nearly the same spectral edge from entirely different pharmacology. One number, two states — which is the argument for reading the spectrum." },
  { mod: "07", cfg: { state: "awake", ch: 0 }, q: "Awake patient, frontal channel. Where has the alpha gone?",
    opts: ["Suppressed by the drug", "It is occipital", "Filtered out", "There is none when awake"], a: "It is occipital",
    why: "Awake alpha is the posterior dominant rhythm. A forehead sensor sees a fraction of it, which is why anteriorisation under propofol looks like an arrival rather than a migration." },
  { mod: "10", cfg: { casePos: 0.21 }, q: "Beta has just collapsed into slow-delta. What has happened?",
    opts: ["Incision", "Loss of consciousness", "Emergence", "Artefact"], a: "Loss of consciousness",
    why: "The induction sequence: beta activation first, then collapse into slow-delta, then the frontal alpha builds. The alpha arrives after the slow waves, not with them." },
  { mod: "14", cfg: { casePos: 0.64 }, q: "You treated the nociception and the alpha came back. What do you tell the surgeon?",
    opts: ["Nothing, it is resolved", "That you have deepened them", "What you saw, what you did, and that nothing changes for them", "Ask them to pause"], a: "What you saw, what you did, and that nothing changes for them",
    why: "See, mean, doing, need. Here the need is nil, and saying so briefly is still worth doing — it tells them the change was yours and that it does not affect their field." },
  { mod: "06", cfg: { state: "rem", ch: 0 }, q: "Frontal channel, REM sleep. Would the raw trace alone let you call this?",
    opts: ["Yes, easily", "No — it resembles wake", "Only with EMG", "Only in children"], a: "No — it resembles wake",
    why: "On the trace REM is close to wake. The discriminators are on the spectrogram: higher background power, and alpha in bursts at a lower frequency than wake's persistent rhythm." },
  { mod: "13", cfg: { state: "awake", age: 0.25, ch: 1 }, q: "Awake three-month-old, before induction. Which band dominates?",
    opts: ["Alpha", "Delta", "Beta", "Theta"], a: "Delta",
    why: "Delta predominates in the awake record at every paediatric age (Markus 2026). The adult teaching — awake means posterior alpha — does not transfer, and it makes a rise in delta a weaker depth signal in a child than in an adult." },
  { mod: "13", cfg: { state: "propofol", age: 1.2 }, q: "The index has risen in a 14-month-old on stable sevoflurane. Total EEG power is unchanged. What is this?",
    opts: ["Emergence", "A false positive", "Burst suppression", "Electrode failure"], a: "A false positive",
    why: "Yoon's discriminator: at true emergence power falls across all bands, delta 52 dB against 179. A false positive keeps its total power and moves it up the spectrum — delta and theta down, alpha and beta up, spectral edge to 19–22 Hz." },
  { mod: "13", cfg: { state: "propofol", age: 0.17 }, q: "Two-month-old. Which of these can you still rely on?",
    opts: ["The processed index", "SEF95", "The burst suppression ratio", "The raw trace"], a: "The raw trace",
    why: "Under three months the BSR and SEF95 are both unreliable and there are no alpha oscillations to read (Bong & Yuan 2026). The raw waveform stays reliable at every age — it is the derived numbers that fail first." },
  { mod: "13", cfg: { state: "propofol", age: 1.5 }, q: "Someone cites the BIS meta-analysis to justify index-guided sevoflurane in an 18-month-old. Is that sound?",
    opts: ["Yes, nine RCTs", "No — under-2s were excluded", "Only for TIVA", "Only over 4 years"], a: "No — under-2s were excluded",
    why: "Derylo 2026 explicitly excluded children under two, and included 2–4 year olds despite the index not being validated below four. Its findings are real for children over two and say nothing about this patient." },
  { mod: "13", cfg: { state: "propofol", age: 1.5, bsr: 0.85 }, q: "Isoelectric EEG in a young child — what is the reported association?",
    opts: ["Awareness", "Hypotension between induction and incision", "Emergence delirium", "Nothing"], a: "Hypotension between induction and incision",
    why: "Odds ratio 3.5 to 4.6 between induction and incision, and 3.6 to 7.1 during maintenance, across a 15-centre study (Bong & Yuan 2026). Observational, and the between-site range of 9 to 88 per cent suggests practice rather than patients." },

  { mod: "01", cfg: { state: "propofol", ch: 0, age: 82 }, q: "Standard propofol maintenance dose. What does this record tell you about the dose?",
    opts: ["It is too high", "It is too low", "Nothing — dose is the input, this is the output", "It is correct for the weight"],
    a: "Nothing — dose is the input, this is the output",
    why: "Two patients on the same dose of the same drug can be in different states, so the record reports where this brain has arrived, not whether the number on the pump was right. Reading it the other way round is how a normal dose gets defended in front of an abnormal record." },
  { mod: "01", cfg: { state: "ketamine", ch: 0 }, q: "The blood pressure and heart rate are up. Does this record support \"too light\"?",
    opts: ["Yes", "No — this is an anaesthetised record", "Cannot say from the EEG", "Only if the alpha returns"],
    a: "No — this is an anaesthetised record",
    why: "Gamma alternating with slow-delta is the ketamine signature at depth (Akeju 2016). Whatever is driving the haemodynamics, the record is not showing arousal — and that divergence is the argument for reading the organ rather than the variables downstream of it." },
  { mod: "02", cfg: { state: "propofol", ch: 0, scale: 500 }, q: "At 500 µV full scale this trace looks small. Is the amplitude low?",
    opts: ["Yes", "No — read the µV number", "Only for this age", "Cannot tell without the DSA"],
    a: "No — read the µV number",
    why: "Around 100 µV peak to peak, which is ordinary maintenance. The vertical scale is a setting; the readout is the fact. Since amplitude changes five- to twentyfold between states, a fixed gain misleads you in one direction or the other most of the time." },
  { mod: "07", cfg: { state: "dexmedetomidine", ch: 0 }, q: "Frontal, around 13 Hz. Is \"frontal alpha\" the right name for it?",
    opts: ["Yes, it is frontal and rhythmic", "No — it is spindle activity, and continuity is the difference", "Yes, if the patient is anaesthetised", "No — it is beta"],
    a: "No — it is spindle activity, and continuity is the difference",
    why: "Two things separate them and neither is topography. It is at 13 Hz, above this programme's 8 to 12 Hz alpha band — under one per cent of the power here is inside it. And it arrives in discrete runs with gaps, where propofol's alpha is continuous. Solid stripe or broken stripe is the discriminator (Akeju 2014)." },
  { mod: "11", cfg: { state: "propofol", ch: 0, bsr: 1 }, q: "No bursts at all, and the trace is small but not a straight line. What is this?",
    opts: ["Burst suppression", "Attenuation", "Electrocerebral inactivity if it measures 2 µV or less", "A disconnected electrode"],
    a: "Electrocerebral inactivity if it measures 2 µV or less",
    why: "Burst suppression needs bursts. With none, and amplitude at or below 2 µV, the term is electrocerebral inactivity — a different statement, made from the µV readout rather than from how flat it looks. Gain alone can make either look like the other (Guay 2025)." },
  { mod: "12", cfg: { state: "sevoflurane", ch: 0 }, q: "Your monitor's index reads 42. The spectrogram beside it shows slow-delta, theta and a frontal alpha. Which is the primary observation?",
    opts: ["The index — it is validated", "The spectrum — the index is computed from it", "Whichever matches the vaporiser", "Neither on its own"],
    a: "The spectrum — the index is computed from it",
    why: "An index is an abstract of the spectrum you are already looking at. Where the two disagree, the record is the observation and the number is the summary of it — which is why this programme shows SEF95, which is defined and computable, and no proprietary index at all." },
  { mod: "11", cfg: { state: "propofol", ch: 0, bsr: 0.5 }, q: "Burst suppression on a standard dose. What does this record tell you about the cause?",
    opts: ["The dose is too high", "The patient is hypothermic", "Nothing — the record cannot name the cause", "There has been a seizure"],
    a: "Nothing — the record cannot name the cause",
    why: "The anaesthetic is the commonest cause and the first thing to check. But a discontinuous record looks the same whether it comes from drug, hypothermia, cerebral ischaemia or the period after a seizure (Sewell 2019). The EEG gives you the state, not the reason — which is why the next move is to look at the patient and not only at the vaporiser." },
  { mod: "15", cfg: { rec: "c17", real: true, state: "propofol", age: 85, bsr: 0.6 }, q: "A real recording. What is the pattern?", opts: ["Propofol at surgical depth", "Burst suppression", "Awake", "Electrode artefact"], a: "Burst suppression",
    why: "Bursts alternate with flat stretches, and each flat stretch shows as a dark gap on the spectrogram. The monitor's suppression ratio for this stretch is about 60." },
  { mod: "15", cfg: { rec: "c4889", real: true, state: "propofol", age: 34 }, q: "A real propofol recording. Where is the frontal alpha?", opts: ["The heat along the bottom", "The band near 11 Hz", "The top of the spectrogram", "There is none"], a: "The band near 11 Hz",
    why: "The heat along the bottom is slow-delta. The alpha is the separate band above it, near 11 Hz." },
  { mod: "15", cfg: { rec: "c2038", real: true, state: "propofol", age: 73 }, q: "A real recording: a woman of 73 on propofol at surgical depth. Why is her alpha band so faint?", opts: ["Alpha fades with age", "She is waking up", "The sensor has come off", "Propofol does not produce alpha"], a: "Alpha fades with age",
    why: "Her slow waves and a BIS near 42 fit surgical depth, so she is not waking. Frontal alpha power falls with age and can be hard to see in an older patient (Guay 2025)." },
  { mod: "16", cfg: { state: "sevoflurane", age: 5, epi: "periodic", window: 8, scale: 400 }, q: "Thin points come about two a second, each with a slower wave after it and plain record before the next. What is this?", opts: ["Repeating spikes", "Burst suppression", "Sleep spindles", "Electrode pop"], a: "Repeating spikes",
    why: "Each one is a single point under 70 ms, and they come at a nearly even interval of about half a second. A burst lasts half a second or more and holds several waves, and a pop is a step with a slow return." },
  { mod: "16", cfg: { state: "sevoflurane", age: 5, epi: "seizure", window: 10, scale: 400 }, q: "Wait about eight seconds for the run of spikes. It comes faster than 2.5 a second, lasts about 14 seconds and slows as it goes. What does the definition call it?", opts: ["An electrographic seizure", "Repeating spikes", "Burst suppression", "Muscle artefact"], a: "An electrographic seizure",
    why: "Discharges averaging more than 2.5 a second for at least 10 seconds meet the ACNS 2021 definition of an electrographic seizure, and so does a pattern that evolves for that long. This one is drawn from the definition. On a real record the diagnosis takes a full-head EEG and someone trained to read it." },
  { mod: "16", cfg: { state: "quiet", transient: { kind: "spike", period: 3.0 }, window: 4, scale: 300 }, q: "Read the duration. Which element is this?", opts: ["Spike", "Vertex sharp wave", "K-complex", "Sleep spindle"], a: "Spike",
    why: "It lasts about 50 ms, and under 70 ms the name is spike. From 70 to 200 ms the same shape is a sharp wave, which is where the vertex sharp wave belongs at about 140 ms." },
  { mod: "16", cfg: { state: "sevoflurane", age: 5, bsr: 0.5, window: 8, scale: 400 }, q: "Stretches of activity alternate with flat record, and each stretch holds many waves. Spikes or bursts?", opts: ["Bursts: this is burst suppression", "Repeating spikes", "A seizure", "Spikes now and then"], a: "Bursts: this is burst suppression",
    why: "A burst lasts half a second or more and holds several waves, with a flat stretch after it. Repeating spikes would be single points under 70 ms at a nearly even interval." },
  { mod: "17", cfg: { rec: "k4", real: true, state: "propofol", age: 38, scale: 300 }, q: "A real recording. What is the state?", opts: ["Awake", "Propofol at surgical depth", "Burst suppression", "A patient waking up"], a: "Propofol at surgical depth",
    why: "Large slow waves along the bottom with an alpha band near 11 Hz above them is the propofol picture at surgical depth. The monitor read a BIS of 33 to 39 over this stretch." },
  { mod: "17", cfg: { rec: "k1", real: true, state: "propofol", age: 38, scale: 300 }, q: "A real recording. The trace swings by hundreds of microvolts and the bottom of the spectrogram is full. Is this deep anaesthesia?", opts: ["Yes, these are the slow waves of deep anaesthesia", "No, an awake patient is moving his eyes", "No, this is burst suppression", "No, this is a seizure"], a: "No, an awake patient is moving his eyes",
    why: "This man is awake before induction, with a BIS of 92 to 98. The swings are large, slow and repeating, the shape of blinks and eye movement, and amplitude alone cannot tell them from slow waves." },
  { mod: "17", cfg: { rec: "k2", real: true, state: "propofol", age: 38, scale: 300, from: 12 }, q: "A real recording, played from near its beginning. Watch it for half a minute. Which part of an anaesthetic is this?", opts: ["Induction", "Maintenance", "Emergence", "Awake before any drug"], a: "Induction",
    why: "Propofol had just been started. Activity between 4 and 25 Hz grows first and the slow waves build after it, while the monitor's BIS falls from 97 to 45." },
  { mod: "17", cfg: { rec: "k7", real: true, state: "propofol", age: 38, scale: 300, from: 20 }, q: "A real recording from the end of a propofol anaesthetic. Watch it for half a minute. What is happening?", opts: ["The patient is waking", "The anaesthetic is deepening", "Burst suppression is starting", "Nothing is changing"], a: "The patient is waking",
    why: "The alpha band fades and the trace becomes small and fast, and the monitor's BIS rises from 58 to the mid 80s. Its EMG climbs to nearly 50 as muscle activity returns." },
  { mod: "17", cfg: { rec: "k3", real: true, state: "propofol", age: 38, scale: 300 }, q: "A real recording about four minutes after propofol was started. The pump estimates 4.0 µg/ml at the effect site and the monitor reads a BIS of 61 to 80. What does the mismatch tell you?", opts: ["The pump has failed", "The estimate is a model's, and the EEG shows this patient's own state", "A BIS above 60 is expected at this dose", "The sensor has come off"], a: "The estimate is a model's, and the EEG shows this patient's own state",
    why: "An effect-site figure is calculated from a model of an average patient. His record still shows a broad band of fast activity with small slow waves, and his BIS first reached the 30s some twenty minutes after the propofol was started." },
  { mod: "17", cfg: { rec: "k6", real: true, state: "propofol", age: 38, scale: 300 }, q: "A real recording late in a propofol anaesthetic. The slow waves are small, the alpha band is still there, and the BIS is climbing through the 50s. What is the likeliest reason?", opts: ["The propofol has been turned down", "Burst suppression has begun", "The sensor is failing", "A muscle relaxant has been given"], a: "The propofol has been turned down",
    why: "The pump's estimate had come down from 3.0 to 1.8 µg/ml. The slow waves fell to about a quarter of their power in maintenance while the alpha band held, so the whole record is smaller." },
  { mod: "05", cfg: { rec: "k5", real: true, state: "propofol", age: 38, scale: 300 }, q: "A real recording during propofol maintenance. The trace jumps, lies flat for about eight seconds and jumps again. What is the flat stretch?", opts: ["Burst suppression", "The monitor checking its sensor", "The end of a seizure", "A sudden deepening of anaesthesia"], a: "The monitor checking its sensor",
    why: "The record is the same before and after the flat stretch, the jump at each end passes 150 µV, and the monitor's suppression ratio stayed at 0. In this case the event returned every ten minutes, the clock on which this make of monitor checks its sensor." },
  { mod: "05", cfg: { rec: "k8", real: true, state: "awake", age: 38, scale: 300 }, q: "A real recording of a man waking from a propofol anaesthetic, with a BIS of 86 to 95. What is the likeliest source of the fast activity at the top of the spectrogram?", opts: ["Muscle in the forehead", "Mains interference", "Burst suppression", "Sleep spindles"], a: "Muscle in the forehead",
    why: "The monitor's EMG read near 52 over this stretch, against 27 while he was anaesthetised. Frontalis muscle loads the high frequencies, which is why an index can read high when muscle returns." },
  { mod: "15", cfg: { rec: "c5918", real: true, state: "sevoflurane", age: 40, scale: 300 }, q: "A real recording at surgical depth. Can the picture tell you whether the drug is propofol or sevoflurane?", opts: ["Yes, this is propofol", "Yes, this is sevoflurane", "Not reliably from the picture", "Only the BIS can tell"], a: "Not reliably from the picture",
    why: "This man is on sevoflurane at an end-tidal 1.8 per cent. Both drugs give slow waves and an alpha band, and the extra activity between 4 and 8 Hz on sevoflurane is faint on a real record. The name of the drug comes from the anaesthetic machine." },
  { mod: "15", cfg: { rec: "c2949", real: true, state: "propofol", age: 76, bsr: 0.55 }, q: "A real recording in burst suppression. About how much of it is flat?", opts: ["About a tenth", "About a quarter", "More than half", "Nearly all of it"], a: "More than half",
    why: "The monitor's suppression ratio stays near 57 over this stretch, so more than half of the last minute was flat. On the spectrogram each flat stretch is a dark gap between columns of colour." },
  { mod: "15", cfg: { rec: "c818", real: true, state: "propofol", age: 68, bsr: 0.4 }, q: "A real recording: a man of 68 with his propofol estimated at 1.7 µg/ml, a low figure. What does the picture show?", opts: ["Light anaesthesia, as the figure suggests", "Burst suppression, despite the figure", "An awake patient", "Electrode artefact"], a: "Burst suppression, despite the figure",
    why: "Bursts alternate with flat stretches, and his monitor reads SR near 39 and BIS near 26. A low figure on the pump does not rule out a deep picture, so the record is read first." },
];


/* ===================== point-of-care reference ============================
   Deliberately written as REFERENCE, not instruction. It states criteria and
   what a finding is consistent with; it does not tell anyone what to do to a
   patient. A card that gives management steps is a different object with a
   different approval bar, and the line is worth not crossing by accident.
   ========================================================================= */

const LOOKUP = [
  {
    id: "amp", title: "Amplitude criteria", r: "guay",
    rows: [
      ["Suppression", "under 5 µV"],
      ["Suppression detection, most monitors", "threshold set at 10 µV"],
      ["Electrocerebral inactivity", "2 µV or less"],
      ["Slow-delta, younger adult", "30 to 40 µV"],
      ["Slow-delta, around 89 years", "10 to 20 µV"],
    ],
  },
  {
    id: "bands", title: "Frequency bands", r: "guay",
    rows: [
      ["Slow", "below 1 Hz"],
      ["Delta", "1 to 4 Hz"],
      ["Theta", "4 to 8 Hz"],
      ["Alpha", "8 to 12 Hz"],
      ["Beta", "13 to 25 Hz"],
      ["Gamma", "above 25 Hz"],
    ],
    foot: "Purdon 2015 Part I put alpha at 9 to 12. Say which set you are using.",
  },
  {
    id: "agents", title: "Agent signatures", r: "purdon15",
    rows: [
      ["Propofol", "slow-delta with a continuous frontal alpha"],
      ["Sevoflurane", "the propofol pattern plus theta near 5 Hz"],
      ["Ketamine", "gamma alternating with slow-delta; alpha and beta reduced"],
      ["Dexmedetomidine", "slow-delta with episodic spindles"],
      ["Opioid alone", "no signature of its own at clinical dose"],
    ],
    foot: "Continuity separates a propofol alpha from spindles, not frequency.",
  },
  {
    id: "age", title: "Age expectations", r: "guay",
    rows: [
      ["Youngest infants", "no frontal alpha; slow-delta dominant"],
      ["Frontal alpha emerges", "around 4 to 5 months, in sedated infants"],
      ["Alpha power peaks", "around 6 to 8 years"],
      ["Older age", "alpha declines; indiscernible in some elderly"],
      ["Under 2 years", "processed index can read falsely high"],
      ["Older children", "essentially adult-like"],
    ],
    foot: "Narcotrend is the only processed EEG with an age-adjusted algorithm, so findings do not transfer between devices.",
  },
  {
    id: "change", title: "What a change is consistent with", r: "guay",
    rows: [
      ["Alpha drops out, slow-delta holds", "nociception, before lightening — read with the other signs"],
      ["Alpha and slow-delta both fall", "lightening"],
      ["High-frequency load, rest unchanged", "EMG or another artefact"],
      ["Index rises on ketamine", "the agent; gamma is high-frequency power"],
      ["Low amplitude at a normal dose", "age, or depth — the trace tells you which"],
      ["Record breaks into bursts", "suppression; check amplitude against 5 µV"],
    ],
    foot: "Each of these is one input. None of them is settled by the EEG alone.",
  },
  {
    id: "artefact", title: "Artefact check", r: "guay",
    rows: [
      ["Frontalis EMG", "physiological · high frequencies, rest unchanged"],
      ["Blink and eye movement", "physiological · large, brief, stereotyped, frontal"],
      ["Mains", "technical · one narrow line at 50 or 60 Hz"],
      ["Electrode pop and drift", "technical · abrupt steps past 150 µV"],
    ],
    foot: "Technical artefacts have shapes physiology cannot make. Check the sensor before the pharmacology.",
  },
  {
    id: "paeds", title: "Paediatric reliability by age", r: "bong",
    rows: [
      ["Under 3 months", "raw trace reliable · BSR unreliable · SEF95 unreliable · no alpha, slow-delta only"],
      ["3 to 6 months", "raw, BSR and DSA reliable · alpha oscillations only from 4 to 5 months"],
      ["6 months to 1 year", "raw, BSR and DSA reliable · a shift in SEF to lower frequency indicates deeper hypnosis"],
      ["All ages", "the raw waveform stays reliable when the derived numbers do not"],
      ["Under 2 years", "index read falsely high in 70% of children, 28% of maintenance (Yoon 2025)"],
      ["Awake baseline, any paediatric age", "delta predominant before induction (Markus 2026)"],
    ],
    foot: "The index meta-analysis showing reduced agent and faster recovery excluded children under two, so it does not speak to this group.",
  },
  {
    id: "sef", title: "SEF95 orientation values", r: "bong",
    rows: [
      ["Sedation", "15 to 20 Hz"],
      ["Maintenance", "10 to 15 Hz"],
      ["Laryngoscopy or incision", "6 to 14 Hz"],
      ["Emergence, measured", "20.7 ± 2.6 Hz"],
      ["Light, end-tidal sevoflurane under 0.7 MAC", "16.9 ± 2 Hz"],
      ["Deep, over 0.8 MAC", "9.6 ± 3.2 Hz"],
      ["Ketamine or nitrous oxide", "SEF95 rises despite deeper hypnosis"],
    ],
    foot: "Suggested targets for propofol or sevoflurane in children, from a narrative review rather than a trial. No association with age was found for the measured values. Unreliable under three months.",
  },
  {
    id: "spikes", title: "Spikes and seizures", r: "acns21",
    rows: [
      ["Spike", "one pointed wave, under 70 ms at its base"],
      ["Sharp wave", "the same shape, 70 to 200 ms"],
      ["Repeating (periodic) spikes", "a nearly even interval with plain record between, for six cycles or more"],
      ["Burst", "0.5 s or more, with four or more phases"],
      ["Electrographic seizure", "more than 2.5 discharges a second for 10 s or more, or a pattern that evolves for 10 s or more"],
      ["Electrographic status epilepticus", "a seizure for 10 minutes without a break, or seizures for a fifth of any hour"],
    ],
    foot: "Definitions written for full-head critical care EEG. On a forehead channel they describe what you see and cannot settle a diagnosis.",
  },
];

/* ---- further reading, distinct from the sources the teaching rests on ---- */

const FURTHER = {
  note: "The sources above are what this programme's claims rest on. These are what to read next. The paediatric selection follows the curriculum curated by PALNET, the Pediatric Anesthesia Learning Network, at pedseeg.com.",
  items: [
    { t: "General anesthesia, sleep, and coma", a: "Brown, Lydic, Schiff", j: "N Engl J Med 2010;363(27):2638-2650", doi: "10.1056/NEJMra0808281",
      w: "The mental model the rest of the field is built on." },
    { t: "Age-dependent EEG patterns during sevoflurane general anaesthesia in infants", a: "Cornelissen, Kim, Purdon, Brown, Berde", j: "eLife 2015;4:e06513", doi: "10.7554/eLife.06513",
      w: "Open access. The empirical basis for developmental EEG teaching, which this programme currently takes second-hand from Guay 2025." },
    { t: "Intraoperative paediatric electroencephalography monitoring: an updated review", a: "Yuan, Bong, Chao", j: "Korean J Anesthesiol 2024;77(3):289-305", doi: "10.4097/kja.23843",
      w: "The most current paediatric review." },
    { t: "Age-dependent changes in propofol-induced EEG oscillations in children", a: "Lee, Akeju, Terzakis et al.", j: "Anesthesiology 2017", doi: "10.1097/ALN.0000000000001717",
      w: "Prospective, and the propofol counterpart to Cornelissen." },
    { t: "A narrative review illustrating the clinical utility of EEG-guided anaesthesia care in children", a: "Bong, Balanza, Khoo et al.", j: "Anesth Analg 2023", doi: "10.1213/ANE.0000000000006267",
      w: "Case-based reasoning with annotated records rather than theory." },
    { t: "Using EEG to guide propofol and sevoflurane dosing in paediatric anaesthesia", a: "Yuan, Xu, Skowno", j: "Anesthesiol Clin 2020;38(3):709-725", doi: "10.1016/j.anclin.2020.06.007",
      w: "Practical titration, which is the step past anything taught here." },
    { t: "The ageing brain: age-dependent EEG changes during propofol and sevoflurane", a: "Purdon, Pavone, Akeju et al.", j: "Br J Anaesth 2015;115 Suppl 1:i46-i57", doi: "10.1093/bja/aev213",
      w: "The other end of the age axis." },
    { t: "Interpreting intraoperative EEG: beyond indices to the essential role of raw EEG and the DSA", a: "Rajan, Nuti et al.", j: "J Neurosurg Anesthesiol 2025", doi: "10.1097/ANA.0000000000001056",
      w: "The argument this programme's index module makes, at length." },
    { t: "Introducing the Safe Brain Initiative's EEG boot camp for anaesthesia", a: "von Dincklage, Helfrich, Koch et al.", j: "BMC Anesthesiology 2025", doi: "10.1186/s12871-025-03276-8",
      w: "Open access. A standardised perioperative EEG training model — the implementation counterpart to a self-study app." },
  ],
};

const REAL_RECORDS = {
  title: "Where to see real records",
  body: "Apart from the recordings from real patients, every waveform in this programme is synthesised. It can teach you to recognise a signature and to describe what you see; it cannot teach you acquisition, and short recordings from ten patients are not experience. That gap closes with real recordings and time at a monitor, not with more simulation.",
  links: [
    ["EEG for Anesthesia", "A free video introduction to the signal and how anaesthetics shape it.", "youtube.com/@eegforanesthesia3954"],
    ["PALNET workshops and site visits", "Small-group interpretation of real cases, and in-theatre teaching at your own institution.", "pedseeg.com"],
  ],
};

/* ---- the author's other teaching apps, listed on the About page ----------- */
const SAME_AUTHOR = {
  title: "More from the same author",
  items: [
    ["Reading the clot", "TEG and ROTEM, one term per card, with the normal trace drawn beside the abnormal one.", "ganeshsivasankara.com/reading-the-clot"],
    ["Cannulation geometry", "Insertion angle, catheter length, and how far the tip reaches into the vein.", "ganeshsivasankara.com/cannulation-geometry"],
    ["How the AI you use works", "The words for what happens once your prompt is inside the model.", "ganeshsivasankara.com/how-the-ai-works"],
    ["Everything else", "The full list of my apps, kept up to date.", "ganeshsivasankara.com/work.html"],
  ],
};

/* ===================== real recordings ====================================
   Short stretches of forehead EEG from the VitalDB open dataset (Lee 2022,
   CC BY 4.0), cut from the cases named in vcase. Each is stored as closed-loop
   differences in steps of q microvolts, so it decodes with one running sum,
   and each repeats: the join is cross-faded over an eighth of a second.
   bis and sr are the monitor's own figures, one a second, recorded with it.
   Nothing is fetched: the samples are in this file.                          */
const REAL = {
  c4609: { label: "Real record · propofol", who: "Woman, 20", dose: "propofol 3.0 µg/ml", vcase: 4609, n: 7671, q: 0.5, x0: 69,
    bis: [44,44,44,44,45,45,46,47,47,46,46,44,44,44,44,43,43,42,42,42,42,42,42,42,43,43,43,43,44,45,46,45,46,46,46,46,44,44,43,44,44,44,45,44,44,44,45,45,45,44,44,45,45,45,44,44,45,45,45,45],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    d: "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" },
  c2038: { label: "Real record · propofol", who: "Woman, 73", dose: "propofol 2.7 µg/ml", vcase: 2038, n: 7626, q: 0.25, x0: -22,
    bis: [41,42,42,42,42,41,42,41,41,41,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42,42],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    d: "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" },
  c5918: { label: "Real record · sevoflurane", who: "Man, 40", dose: "sevoflurane 1.8%", vcase: 5918, n: 7629, q: 0.25, x0: -7,
    bis: [34,34,35,34,34,34,34,35,34,35,35,34,34,34,35,34,34,33,33,34,34,33,33,33,33,33,32,32,32,32,33,33,33,33,33,32,33,33,34,34,33,34,33,32,32,33,33,34,33,32,33,34,33,34,34,35,35,35,36,36],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    d: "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" },
  c2182: { label: "Real record · sevoflurane", who: "Woman, 29", dose: "sevoflurane 2.0%", vcase: 2182, n: 7660, q: 0.5, x0: -23,
    bis: [36,35,34,34,35,35,36,37,37,37,37,37,36,36,37,37,37,38,38,39,39,38,37,36,36,36,36,36,36,36,36,35,34,34,34,34,34,35,36,36,37,37,37,36,36,36,36,36,37,38,39,39,38,38,37,38,36,37,37,37],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    d: "AP8DBwIABQL7/QYJBgUJAfjw7fDx6vH+BgcKEBQNBgQA+/sC/vUDHx8WEAwSEQT8/vz76+Xy/wUPEAwLCQb46ePk6fYHGBYMBv309+/g5/wSGhcTEA4M/ezk2t7w9/sMDAoOFBUXAuTV3/kbKSUfEwb16N/d5gEOBP0DCwb//fz/ERkRCwP4+f4GA/P0+vX9GycgCvTo6/IADREH/v/58fYCAwUAAAHu3fEWKSIP+ujg5PT58/H1+AEIAwIIDxUdGAXi2egCHjAeCAX639brCBILA/z+BQb//QgK+ubr7PH8BxAaGBkQ9+Tw/QQNEQT39vUDFRIMCPv5+fD6FB0YDPLn6ODL0fYXEPXu9vj6///+/vj3//8ADQX3AhQTFREF/AH78PIA/v4EDA8QB/nv6ef1CP/s+RMWDw0SFRMRBfXi3+Pq+Q0KBQgNERgZEgLx8PXw7fcECQwTCPXu9AgZFgr+8Ozo7PX9/Pj0/RAOAfTw+AECDQ8K+unqABAUFgsECgjz49XO1uTq8///+/0MFQ3++v0EBwUJGiEaDQL8AAQKDgDz8/Dt9Pn+DBceIBkREAwMCwT09PkEBwkKDQoDAwL38fj2/AsRFBcUDALy7Ojo7vb8DBELAPbo2dXh7fX/BQgFBQYE/Pn/BAcQEw0E+fwDChAVEAn86ubs8vv/+v4IGx0H9Pr7AxUeEwPz8/n4/QIHCQL4+AQPEhAF+e/s+g4XEQ8E/vXw6ens8fb7/v4FDxcUCvz49erc1OgWNDEmGQbv3tDU5wENBwAFDAcB/wQHCwX/9/kDERMSEQz76uHf5+/xARUZDwcFDxALCwX8+vLm4ePsBhMXFhQNCQT//wH+8ufrBRgWDAgB+PP1/wUFBwgFBggQEwz99O3xBA4GAgsQCf318u3h0dT2GyoiDf79//386dLS9A8SDAoJBPvw9wQE+gQaKCkhEwX36M/C3xU0Ni0W/e/t7u3t7evi3Ob3BhEMCAwK9ejr+QUMDhUTBPj3Ag8TB/39AP706+z3+/jy9gMUGRwYFQ0G/vbz8Onr+g4eJy0hCvTk2eHw+gIA+gQVEAkFAgMH/vn58PcUKyoZ/eff4ODj3tzuBwH1BBgTCAYEBgD4+QUF9uTpCRwdGBAHAvXo3+bx+PHr8vsACAsTIB4bHRcLCQYEAvn8A/3x8/sKEg8HDhUXDwLx8PXs5vMCBQ0PCAACAfrx7eXm9wMPHhoE+vPs9wgHDBIRDggB/Pr08dvV6wYbJhkD9enl5+ff19be6vf8CRoSCxERExYI/gQLDQb7/AgVGg8GCwj7+QYTGh0VDv7q4+Xn8QkeKiIWDwP4+unY5fTz+gAHCwH7+vf19/8D+fL8DxkTBvv/AwoA8vcNGR4bDfn08+/j2+0KFhgWCv3s4ODk7/oBAwD1+QcJAgQKEhQPA/8DBggKCQH79/j/BgUAAA4cEPrp3Nv3CxAGAPv8/P76Aw4GBAwF/vnn6QQPCQcAAwgEAfjs6e/yBBEK/wAEAwII//L6BwcJExUNAgMB/Pbv4+HtCyouIgjr29jkAxwhFgXu4vQIAOji5fQGHR8RBf71/Q4QBv72+BQsMhr97u/t6e79BQAFDgH5+Ojj8wYXFwf+9OLj+RYwNRXv4ubl6Onm7f4NGBYIBQoNBAIGCwoI8trY6wYbKCUVAwH/8+Ld5fL39/XzAw4NDwnv6fUGFBgNCQH37eTo8wYOBQAJDgoFCRMUCf/r1eoVLCwlEfvv6Ofi4e77/wL++PsICgcECAcJCQT57fYOGBAMCAkD/fXo4vP8+wAHDxUPBQT/+/z+AAwZHA3+9/H4BQwE9+7u+QkNA/Pl4vUI/O77ExgXEAX9+fv76uL/Ew8JDBUaBejV3vcHDBciHQn3/QwE8e71AAkPCv3p4uTk6fMJEwT3DBwTA/z3+vfn5PoUJDAqEvn3+fDl4N/vGjMoEAL7+O/t8vLzAwwPFhkSCPzx8vPq4+v7DBMQDAsJ//v29vX9DBcPCgkD+fPw7uje6QYbGhELEgniwsnwCwoFDRMWEhEOAvPy8/sIEA0JCBAXBfDi7wMH9+zm8xEfFggKFRQF/v0ABQ0G8d/i7P0QDgH5+vv27vP3/wgA9P8JCQ8IAQUNCPz19vDp9P4BCRciHgT3/AEFA/0C+N/l/hAaGgr78+7k4ubzBhQRCAQDCv/s9AYF//YADAf7AQ8O9Nfd+xQfHg8A8/j/AP768/H4CBEG+vX5Bx8fCf7++v0B9+jj8AYUFRQG+u7s7vPy9vv8+vf08/gBCAgHCQ4SDgoKDAQA+/r4+fwCAPv4+AIWGxML++/5CgwPEQ0MERsYBvjx5d7g8AgbIx4OBP/19Pf48+/9HCYaBvTo7vfx6PEEEBMQC/33/AsTC+/X2/wpPSoS//Lt5+Ti5+no6u/u8wUMBAYREhAHAw0SBP8ECQ4J+fcCBAIIEALx6ery/QMJBf8OGBUQDAMA+/r46uDn9wYJ//n/Ex8aDwHt4+Pq/Q4RCw0MA/Xn2tjY3enw7O3u8f0JDQb//wUICgcICAkIEBcWEgsHAfjw/A4SCgcF//L1CxgfFwX1+v7/+vb4/QcODAsUDfvp7PsXMDMcBuvNvMbnAhglIhEEAw8M+vP17/YHESAeDPry9QgA7unt+ggE9O3x/gwaGQT2+vn8BA0SB/3+AP7++/8HCwP47/bz6dTE3AwqKRsG+Pb7+/n7AQEFCwoMEA368fX//Pb8FB4T/u/i19rf5O34AQwLAQEHCAcMFhcNCAcKCQcBBAYC+/n9Af/+BgoKCP73BA0REAf69fHt8f4J/vT6DBgZDg8TCPvv7/T2+gH9BBAXEQkB/uze7gcTFA8GAPj5/f34+Pj5+vfy8v8LCwUHAPj4/PTy+wH89/wJDwT8AP32/gUHBwsKCAT7+Pj38fQCFBECAQsG/AQLCQH28wAIDwn/9/Ty+P4CAvj7DBQSFA8NBPn17+fy/wsXFgz759rZ1tTa7f8D/wgVEAcFBAH/9/f9AgoOCAkSEA4SD/7l3PEJGRwZGh4YEgXo0+ICFiMiEwL++vn9+e3g1NTn/REcHhISHhv/6uHuDygoFPrm3tzt8uTPztzzChoZFRkXDwr+8/b5+ffv8gATHhkODAHw5OTuBhccEwkA9O7x69/l7vT4BA0WFAkDBQD9AQH//gcGAgMFAAYQExEKAvv0+AD47PEKFxcTEQn98PX97OL6EREKA/716+zy6ubuAiMuHg8K/vLo5Ovv6d3d7wILDg8bJBb9+//5+wkTFRscGhYNBwQA+evg7AQSFxUH//7+/Pbq7PP09f4HEhIQEw8JBfTa2vANFAsA9/D09vHu5+f3AgYPBPf6BAULEQ0MEAwA/QYQDgoICAH47efs8PcBAv0HDQ8REg8QAv0C/e7h3+0CDRodFQ0UGwnlysDL8BUrNy8UAPX39O7n3OD+EhERCf72+/78+Pfv6wAfJx8UBfXt7uvo7PLt8/b4BhkeHhcH/vDt/A0QCQIOHB0VCwD58e7u6ubl8goZFxAEAgwMBgQD/Pz19PoBCxEMBQH46uDd6QohHRIPAvDr+hIZC/77+f0DBwUFBQsLCAsYHhMB8u7v6NzpAQkB/fr6+fr6/wYF//Xy9wQFAf/99PsOFxkUA/fv5uTi7f4GBwsJCw0IAwEMGBIA+/Ho5vL/CQ0SGAv36vYGDwX69+3h8gwaJi4gBvXo39TZ4ufwAxQZFQkEBg0RCvXi4/kMFhMQCvjm7gAOFQft4+/6AwgGAAYRBfHf2PIVHiMcC/3z4Nvj6fUBBgoOAvn8AfwACxIMBfHZ3PcSGRcH9/Hx7ujq9/f0/AQQISofEwPz6vL7AxAiIg4FCAgEAv/99fHw7vQGEgz99f//+AUXDQL7/QQICQwJ/O/l7f4GBQoLDQoICAX45t/n9wEIDxUWExUN+e3o4uDtBx0rKBwN/vL8CAcB/fT0/AMD+u/n9QoVEgjq4QAWDgEC/fXr9fj6/vvt+Qb/AA4MAwgJ/O7v8/oCBwgKDgoMDgL08vH5DRQJ/ff/A/317+34/Pj9CxAC9vn/BA8O99zX8hEaGSAbCfbu7PH3+PwFAfXy9/8HFRsXCPns6/Lu6O75Bx4qMCkXCPbb09nh7O3vAAwSFwz+/gEAAAEGCAX+8vcIDwsMCP3x8wUdJx4SDwv78ezn4+He5/b/BxMSB/8BAv74+AMMEA4KCw8OBPfy8OjsAhIYHhYJAPry8vwE/Pf08PsMDQgG+/r+9u3u9v4BBRkpHwf48/kCA/sEEhQH9+nl8/8GBw0OBvz9/gL64trtBBEaGhID/fv79foNGP7k8gkYHhcA7uDa0dvx+Pf/CQoJBgP6/wwUEg8D9/P29vMAGyQbDvvt7vf9BAMECxIM/vn7+/0DBAL9/Pz58vb+CAsE/fv9Bw4A9v4EBAUB+fPy/QkSGCEdDQgXD+XCyekRLisX/uLLxszX5fLx8PcBBwgGAwQDBwcIBAcICQwSFREH/PoBBwQB/P0DAPv59P8NAwALDQECDRUMAfwBAP8LFAoAAQMLFhUJ//b1+P8B+wELDA4NAvz17evw8fsEEQ767fL9BxATFAoB+/j3/gYOERMVFREK/fH09PPt6vEKHB8T997S2eLs7enyAwsLBPr3BAwLCgMECQX6+PYDExgWC/ry8O7y9vTv/AwSB/39AwgICQYGDA4E/wAIDhIIBQL69PLn2Nff8AUWFAsBAQQGAQMD/Pn7/wYWGQ/97uTs9v4HCgYDDhYbFwf19/ny8P0FBgsIBQYLBPv59/cAAgEMGBP97e/u5erw7+rt9wIBAPz5AAkLBwEDCAACDQr79foGFRYQCf329+vpAhsXBwIEBAUKDgwB+vkCBgcCAwD9//38/fz8/f7+/vz4+gH45eL5EBkUDwX+9O/s9v0E/vLv+gcRFQoBAwcGBQP68evr8gcOCwcHCA4LA/8B+/v+AxAZEAoH+e3c1eYFFRcQAfHp7fYDCw4PEw8MCgwMDhAOBPz48/f15ub7CBANAe/j39ve5Oz1+fX08fgGFSEoIyAjIhgK+/Lr5/EDExgXEgkEAvr08Ozs6e3/Bfb4/wcWHRcOBAMH/QIQDwYKCgb88+vr8PX6+/f3AQYLERAE//z18fj9+gMQFRIPCw4KBwL79Ozp7/n/CxYXCwH38erm4+/4AgkMDAkEBAb88uzk5gAkOTAS+/Lr4OHr/wwSDw4KAPPw7+/0+AkZIB0dDgL+69fU2tvn7u7x+gUMCQ0RDwwPFA798/b7AgP79vj39QEZJR0aFwj+9+rr6+32AP8OIi4qGwkA//jw8vbt7PUIGRsNAfjv6+Pi6/Tv9QIKCg8RFBYPBwMGAPX2BgwWGgr6+PTo3+LwAxAOAv4CAwkLCAH37fD/DRAMCgD36+Tf4OwDDRUbFQsGBwP9AAX/9fcIFBUNCgL28/Lx7ufo+hEiHxQA9fX5+Pz46+z5BQUHCAkI/vTs5eHu/w0THyAZDAH6/gcH/PL0AgwHAP368/Lx8vjz6O38BQoOEQ8KAwMGDhMTBPT09e/2CRIUEw336uzx8fj5/RQfEwUB/fTr7fDx9Pj4/wcRGhUPBf3+BAYIBQMD/f0LGhwS/+ze3er08fHq5/YDAQMMExIC+v8D/wMIERMPBfLp8PoCExMMBf71+fv59fkFDhUZFQwD8ez3//z39vf+CxwcDgEA+PLm3Ob7BxYbEQLz7fLy8fT3/AMKDQsGCAgDAAL9/QUGCAP+AxQYD//l09/v9wcVFhMTAO/y/QQTGAr68/gBAv4HDgoMFA0IBwUDBfvp3uH2BAcFBgYDAPry8vHu/QgG/wQNFA8H++zd4O/+EiQmGQn67+fk3dvm9PsDFR4VEA0B/vjr5/cJGhcNDADu7PL29e3uABUjJxwJ/Pf3/P7///vz9QYQDwsNCvji3+r8BgMEAv0HGBkRBwX76usCEw398PP/BQYH+/Dz/QQPFxQHBAb45OX6DRoTAe/t9/r3/wcABQ4J/fv5/AofGgYA++nk7ezr6u/9CQcPGBURB/b0AgoXGgv88+z4BAMHDPzu+AEGDQ776+4KHBkG///27e718fDx8PkLDA0WHhD06PH3/RcuJAn16O309vDr9g0UDg4A7eXj7AwiKCEH7uvv8v8MGikvE/bq8fT78+bj4NrnAA4UEwwGAvPl7QAHBAMHERQL//8KDAD38/T39/sIDhUhHhYB4MzZ7QIUGQwECAYKB/LY2/MTFAYHCwH6+wgH8+jw+fj4+QoWEwsI9+7z9ff8Aw8ZEQkHCAb97uLl9QkSJC8oDPrn4N/k4+v5BwHz8Pb7+gMOGx4VCg4QCQ0SCvTn5ejk8QEECREI/QUVFwkCChEG/vXq4vQRHAf6/gUD+erl6u7w8vb+CQ4OCQMLExYH9/H3/gsSFBENAPjy7eXf3+Hn+AkMDg8RDwsFBQYE/PgDAwgWGwoDAPn4/fbr9QgYGBIG/Pb07+vp6PAECgIPHhUD/PoDB//4+AYXFQwF9uzp5+717e3/DwsKDQwD/gEFAvr///kAGykdCf75+f3/BQUA/gYFAAIB8+ft9fgACQsJCgsHCA4OAvn2+f4DCw4M++7u9/n29QYUFRUTAvkA+/Ds8Pf8+gMEAAEAAAUB/QYHAf36AA8L/fHz/P/37eDe+yU7NCQL9+Pe3tnd5urr8vDz9/sBCQP//P4ABQcPExANDxUI+v8MCPz5/f4ABwgC/AQHAf8NDw4NBv0FCgf89fgADR4kD/35/v738O7t6vYHEhAJ//37+gEPDf/08PYCCATx3uwRJSEXBfDh2uL1AwoQDhIWDwcJA+/g3/EIFxEFBQwD+/j7/QUF/fn+AQILCv738PD79O8DEBUZFw4D8fP09QMMBQkG/fz///Pb4vsCBQsD/f4EA/fy9/Xz9fHt7fMCDRcWExIRBfwDDBkcFAsH+/T29+3k6/8A+wMKCAcF/Pn19ff9/Pz7+fX5CAoJBf728vf/AgQNEhUZFgj44+DvAAMOHiMcGhoH69bZ8QMMGCIYAvz/8ej5BgMHBQQPFAn98e7x8O3z/xEYCPDm8wQNDQ0D+PwNGyET/PDk3ewDBQH4+QshJBkC6+To4Nrp+wQIEhwaB/Df2NjZ4+76AQH/BgL9BxIMDxL/6u7+FiIiIBwQ9N/g8wcPFBITDgHy7vL5/wYICQUKDQkNEAP27eLwCBMWFwX68vQABfbl3+8RIB0XHB8P8N/g7PgJFxYOBwDy6OsAEBQJ+/L0+vj19/rw8gkdFxAL/e7r6vMIFxULCQT44dzh8BAoHg4ODAMDBvfs9fjr6PD+DRgXFxH34OLr3uoLFQcHBQUICAgD8uLoCykhCPv19v0LDgD08vAAExYSFRQN9dbQ7hIkJBoSAejV1+X0BAwMDAoJCQX79/js5/ECDAsA/v//BAcBAQQA/fPt7e3zA/vs6u/9EhMHDh0gDfzz9fkBBwsLBf/39f0LB//6/PoBBAEABwgD+u3s8/8MHBkOA/37AQL6/AgD/AIHDAsGBgYB//fr4O8OIR4XDQT+9ez18d/d5O8CDRgcDvr7/Pr7/P0EBw0JAf79+PHx8fkIFiAiGw3+8O7x8/X49PH2/f0KFRcPAfj69vsWIxkH+vL29Orh5ez0AhQaEf/z/AMB+wALFhkLAQD79vHj6P8fQUYf+eHSzc3N0d3s+gD88fb+ChERCQUB/fn8CAkKEBEPExEQDgYA+fX7AP778/sKFSAgCvz4+gEB/w0QBQsODAsG+fwHA/XyARMTBPkBExUL/vXo5Onw+PsGFyEdFQsNCvzv7eHY4wMYEQwLBvrw7u7i0cbI0d7u+wcSGRQQCQoGAgEFBgkLDA8QCwgHBwsK/evh6AMcHxQF+vgBAf/5+QEWHxsLAAEKEAz/9PHv59/sCx0bFgn67OPc193tAAwMBQH+AP/6/woGAgUCAgwXEgf6+gED9+fc4vkNEBEZFQ4F/v0EBQL67/H+CwoLEhEKBv/08/bx6vYWLigYCQDr4Oby7/UDERMKBgUA+/z6/v7r0d0OMCcVDgj+9e/p7vwFAAcNCQUFA//26ejx/wURFxQF+ff6/f7y8P0CBAgECBEMBP/9Agb88OXa1tr9HycfFgwI/vr26uPw/gEJCgYHDBARCgL36+Dn+QIHEBgTDwsNCf/08u/t7/0THhsM/u/m5/Hw5+Pt/QgG/vr3+wINFBcNBP79+vsNGA4IDhAK/Pb9AwUPEQ3/6d/l+RAS+PMFGB4cEgfz5uHc3fYOEhAM9+bq6uf2BwX7+vn5/g4dGg8PBwP9+f0EAgQGAAH58O/0+P//ChAJ/Pr29wMLDQgC9Ozs8/4KCgQGFiYkEv7x6/D7Av/48vUJGR4dFQPz6OfwAQgH/fTp5ebvBA0GAAcNEREK+OXY5fwQGBkWEwv++wUH9en1DR8iGQf17enq6+b1CPbP0PALGCMnHAv78e/5Ag0SEgsB8uvw/AP68PL9DRkZGhIJAPfl4vMLGh8YBvTm3d3j6/f9+fz56+v4/gcOFR8cDhAQDhUUBfr06uf0+OXk/QoWJBgHBP/8CBIK//Hq8gQKDQ8PCv/38+3u/AX8+gYNCgL6+gQC9Orl5/sVGhYTD/73/f/z7uzz/AMLFSAhFf3h1uMBHSAOAv8DA/Ti7wQbKyUM/O/q6ubj8P8KEhkhGgwC+eLY4Onn7vv9+f8JEBQVEwkC9urv/QcUEwUDBAQLHComC/Xgz9Li6/Lw7QEWGA0A/g8XFxQPDQ0REQsC+PH38ur8EAsMFxUL/vbu7+vf0+P9BgsTCf8DAvr6/wMEAAcPEQ4MBf37+v8IBfkEEhofHxID8enu8vP09f8PDgX//Pf48uvu7O4CExQTDQD07vMNGAj48ebk8QUNEBgO+gQN/v0HCxAO/PDr8Pv59/j9AAP5/AEBAwoH//bo7AMXGRQMCAoF+wkeGAX48u3l3t3f6wUgKCgR9vT6+gP/6d/b4f4hMSYN/fHn7O/t6unuBQ0LCAoDAAUH/wUOBv4ADRMN+/Tu5+P9IyoaCQUEBf4B//f3+vT1BRgZBfTy+Pru5fkKDAH5+fz4/QUHB/3p3uXy+v0B/wUaJiQN+Pf/+PL3DB0VCAcBAwj04OwGFhwS/ev0AwT89/L3/gYQFBIK/PsICwYB+Ojo9O7k+RcXDxAUDAL18+re3+74/P4JGRQE+/8GDQoIAPTs8vr8AxMkHQz9/QAA9/Pu7/kACA4REAwB/gD46N3e6PgGDQ0MBf38AwsMBfny9/8GDAsGBAoVGxMD8evx/hYuLR0N+Ofe4ebl4vD/DhQWFA//8ezu7+fvARQWFhIF8/L49/Dy/gD8/gkQFA8NCvrp7/j/BwsA9vf3+fj4/QEGEhYH9+71/QENHQ/67uvw/QcG9+/0/AkVFw8MChESB/bz+foADhgVCv7z6+rv9fX7Aw0QEhYXDfji3Ob3DRcbHBMG/e3d3+z9Bg4UDvvzARgcBu3q9wcVIR4G8/D3/gD/AP/+/v0DCAUBBQL47evy/P368PP+DRIH8uz3/v4DCxEWEwT17+z1DBgXDgb++/756+/7BhINAgD//Pnn4Obv7uzl5e73Bg8PBgcQGh8bEQX49/z+AAYOFhUG/gMMBgIICwYD9OPg1tfvAf4BBQP+/gAGDQsHBwP9CAwGAP8ADg8FAAYJDxchIgvz6+fZ3vcWJyINBQL8+vLo8QD++fXz9AAQHSInIBgL/O3n7vwBAQUF/fjz+Pr18PwC/uzn7vr3+gIMDgkEAvn5AvjzAv/x/Q8YGQn37Oz4AvXu+AYIDAkF/fbv8Pf7AxMcGQ8E+fP0+Pbu8v8PGAn8/P8CBgcDAQsVDgAEDxAI//oBBfz07+vq8v4HCAQHBfnz7eLn8fYAEhoSAf0LFBEC8fH+AAECDA8A59zq+fn18fH8Cg0OGBQD9/fz7vH6AgL7+wMHER4dEg3/8evn6PYGDAsGCAgB9vP1+QgbIBwQ//fy7eTo7vgDCgkKBPn9BQH16u8DERYTEhcP9u7x9QUYGRD95+Hg4+319Pf4+gIKBwcLCQT+AgkKBQD8BA8SDgcB//7/BwX/+vj08vP4+foECw8PA/X2/xAWFAwC+PTs6fYECw8RCgsSDQYHCgoLCf7j3fgUHCEYBPDq6Ovq5eD2GSceCvnx+Pjx7PH18+vv/A4WDwcHCQgPCwECCQ4UFxgSCADz7ujg2tnX6wMMCgH8BAwNDgT/BgX38vkDDA==" },
  c2949: { label: "Real record · burst suppression", who: "Man, 76", dose: "propofol 3.0 µg/ml", vcase: 2949, n: 11501, q: 0.25, x0: 21,
    bis: [19,18,18,17,17,16,16,15,16,16,17,17,16,16,16,16,16,17,17,18,18,18,18,18,18,18,17,17,16,16,16,17,17,17,16,16,16,17,18,18,18,18,18,18,18,18,18,18,18,18,18,18,18,19,19,19,20,20,21,21,20,20,19,18,18,18,18,18,18,18,18,18,18,18,19,19,20,20,20,19,19,19,19,19,20,20,19,18,18,19],
    sr: [56,56,58,59,60,62,63,64,63,62,60,60,61,63,63,63,61,60,59,57,56,57,57,56,56,57,59,60,62,63,61,60,60,60,62,62,61,60,58,57,56,56,56,56,56,56,56,56,56,56,56,57,57,55,56,54,53,52,50,50,52,53,55,56,57,56,57,57,57,57,57,57,57,57,56,54,52,52,52,54,54,54,54,54,53,53,55,56,57,56],
    d: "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" },
  c818: { label: "Real record · burst suppression", who: "Man, 68", dose: "propofol 1.7 µg/ml", vcase: 818, n: 11456, q: 0.25, x0: 41,
    bis: [22,23,23,23,24,24,24,25,25,25,25,25,25,25,25,25,25,25,25,25,25,26,26,26,26,25,25,26,26,26,26,26,27,27,26,26,26,26,26,26,26,26,26,27,27,28,27,27,27,27,27,26,26,26,26,26,26,26,26,26,26,26,26,26,25,25,26,26,26,26,26,26,25,25,24,24,24,24,25,25,26,26,26,26,26,26,26,26,26,26],
    sr: [47,46,45,45,44,42,42,40,40,40,40,40,40,40,40,40,40,40,41,40,39,38,38,38,38,40,39,37,36,36,36,36,36,38,39,39,39,39,40,40,40,40,40,38,37,36,37,39,39,39,39,40,40,40,40,40,40,40,40,38,37,37,39,39,40,40,38,37,37,36,36,38,40,41,43,44,44,43,41,40,38,36,36,36,36,37,37,37,36,35],
    d: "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" },
  c2601: { label: "Real record · burst suppression", who: "Man, 71", dose: "sevoflurane 2.9%", vcase: 2601, n: 11477, q: 0.5, x0: 13,
    bis: [30,30,30,30,30,30,30,30,30,30,29,28,27,26,26,25,24,24,24,25,26,27,28,28,29,30,30,30,29,28,28,27,26,25,24,23,22,22,22,23,24,25,25,25,24,23,22,21,20,20,19,18,18,17,17,17,17,17,18,19,19,20,20,19,19,18,17,17,16,15,15,15,15,16,17,17,18,18,18,18,18,18,18,18,18,18,18,18,18,19],
    sr: [35,35,35,35,35,35,35,35,35,35,36,38,40,41,43,44,45,45,45,44,42,40,39,37,36,34,33,34,36,37,39,40,42,44,45,47,48,49,48,47,45,44,44,44,46,48,49,51,52,53,55,56,58,60,60,60,60,59,57,56,54,52,52,54,56,57,59,60,62,64,64,64,64,62,60,59,57,57,57,57,57,56,56,56,56,56,56,56,56,56],
    d: "AP0C/v0A9+36CQkAAAEFA/z7+v3/AQMHCAb/9fL5AP7/BAYCAwMECP/v+AYG/vwABAL49v4FBgUFBwgEAgUD/f8CAQEA//z4+gIGAff2AAT+/wIB+/kCCg4NCgUA/gAB//r6//779vT8APj3AQL//wQOEBANCQgI/+/i4+z5/vsBChMZFgwFAwYHAf3/+/bz8fL1+v4ABgoF+/b5AP/5+QAFDw8CAwkHBwgHBPzw7uzn8gUJBw8VEAkC+vf39PX2+AIPFBMODAwMCAL7+fnz7e/0+Pz69vf4/AIDAgQHCQMABQQDCwj89/j+BwL9/v0FDgX3+AAEAv3//P0CAP8B/Pr59/wEBwgKCgsKBgIA/fv6+/n7AAD9/P3+Af79BAYD/vwBBf/7AQIDAwEBBAb/+vn+/v8AAQMFBgMEBAD///z+AP39/vn+BQD7/f7+/Pz/AgH9/wkUEQwHAgD26uz09f4CAwoJAQEKDAYBCAn88/sB+fHy8v0MA/T7BgcHCg0NCQQB/fz99e/3+/b8APz4/AQKCgb/AAcNEBEE/fvt7AEKBfvs8/jyAhQJ+fsFCQgDAPr2/f/3+gkQCQT/+Pn/BAb//v78/gIFCxMUEAD0+Pv4+vv6AAkKAvft8f/+9v4LCwD8/QMJCQUFBwYEBQUC/wIC/fb1/QD9AgkJBgcD//z4+Pj0+gID//39/wUDAQACBQYEAAD/+/Py+PsAAf/9AP/5/wsQDwgGDRALAvHp6evu+wIEAwYA+wEI/vwDBgQB/Pz8AgT+/wT+AAQAAgkHBQgJBP79///+AAAABAcB/P38+vr+/PoABgIB/v4BAQADAQEDBAQFAf79/wH+/gIBAQMD/v4BBAMDBQH+///9/wEA/wIB+vwDAPz+/gAB/v8CAf///wMB//8A/v///wAA/v8BAQEA/v4AAf/+AAH/AAEAAQIAAf8CBQP9/fv3/AEBAwQDAQAB//79+/3//wAAAQMB/wD//wL//wABAQIBAQEB/wABAv8A/wAA//v+BAMBAv8AAQH/AP///wEBAQABAQAAAAD/AQEB/wECAP4AAQEAAP8B//8AAQD//wACAP8A//8BAP8AAQIAAAL//gEB/wAB/v//AgIA/wIAAQH+///+AgH/AQL/AP8AAAABAv4AAv36AQQDAP8AAf8BAAD///8A/QEB/wED/f8B/wABAAD/AQH+/wD/AQL/AAD///8AAAICAQH+/QAC/wEA/wAB/wECAf7//wICAQAA/v//AQD/AQEAAP/+////AAADAP//AAAA/gACAv77/wQDAQD/Af4AAv79AQEAAP//AQAAAP4AAP4AAgL/AAECAQH/AAAAAAAAAAIAAAABAQD/AgD/AQD/AAD/AQAB/wAA/wD//wIB//8A/f8DAf//Af7+AwEAAv/9AP//AQEA//8BAf/8AAMDAP//AAAA/wH/AAEBAAEAAAD/AAEBAAAA/wAA//4B/wEAAAD/AAAAAgD/AAL+/gH/AAEBAAD8/QEEAf4AAP7/AQACAQAAAQEB//8BAQAAAAEA/wMB/wEB////AAEA/f8CAf7+AQH+/wEAAAD7/QQEAQH/AP//Af//AAMAAP4AAQEAAQABAP//Av8AAQD/AgEA///+AAAB//8AAf//AP//AgD7/AIDAgEB//4AAQEBAQD+/wEBAQEBAQH/AQH+/gEB/wAA/////gEC//3//wEAAP0AAv8AAf//AP78AAMDAQAAAP8AAAAB//4CAP//AQABAAID/wAA/wECAv8A//8AAP8AAQD/AP8CAQH//gEBAP8B//v9AgQD//7/AAH/AAIA/gACAP8BAQAAAQD/AQD+AAABAP7/AgIA/wEBAAH//wMB/wEA//8AAQIA/vz6AAQCAQABAgIBAAD//v4AAQD/AAID//8AAAAB/wD//gAA/gAA/wEBAQH/AAMAAAL//wD/AAH//wAAAP8A/wAAAAABAPz/AgIBAAAB//8BAAABAv8BAQD//v/+/wIBAP/+/wEAAQEA/wAB/f4AAAECAP8AAQH/AQEAAP/+AP///wD/AQH/AAEBAf/5/QUDAwD+AAH/AAECAgAAAQAAAQH//////wIAAAD+/gEA//8AAAD+AQL+AAEAAQH+/wEA/wD/AAIA/wEA/fz9BAQAAAH/AP//AQEAAQD//QAAAAABAAIB/wD//gD/AAIBAgL/AAH/AQH/AAMCAAAAAQH+/v//AAL//f8A/P8DBP8AAP//AgMC/wABAP8A/////wEB/wABAP8AAQEA/wAA///+AAIBAAABAAAAAf8AAP7/AP3+AgMCAwEA///+/gAB/wABAAEA/wAAAQEA//4AAAEAAAD//////v8CAP8BAf8CAf////8AAP79AwQBAQD+AgIAAQEAAQL//QAA/v0AAAABAAABAQD/AAEAAAAAAAEAAP8AAQIB/wAB/wEAAP/+AAL/AgD/AQH/AQD/AwD/AgAAAP7+AQD+/wAAAQD+AAEAAAAAAAAGCgQCA/78+vHy+wsTFAXw4+7q4un2BiQe+ebe5hY1OCgVFA7l0NXpGSLv4/b5ARAeH/ne9iZJOfbW3u4A8c/e8fAGEvnyBxkiKicN4srbABEKAv39BAkPEgUCAvDm9wgKAAIE8NrtEBIDBREI8/D2+AocD/bo7gYRCAX97/D+EiMkFAHw7fD19PX4+fwIDAgCBAP68fkDChEPBQD9/AMFAAH/9e/9+e72APz6/g0fIRT95+n2+wMLDhEOCv7y9f736OHp+xEeIxsSCQL/+fL8Cf3r7fT0/AEACBQTFBEA9fnz8Pn7+P8HCg0OCgICAfn5BAb8+/z17voGCxMSBf3y6/j9+vTv/REPCQ4OBwMDBQT78+7t9f367vD7/vsCEBkUDRESCPn2AwPz9AQHA//19QwVAezu7+fq+gcKBP8LEAwPFAwE/vr28Ons+wkH+/Ly+gIEBAoMCAD9+wEF//Xz+AAEBwgJDQr7/v33+wgKDAT8+/r4+v0IDgsF+en2BQUGCQMEBgoG/fr7+P4CAQkK//7/+O7s+AT99/z9/P3+BAYDAPz8AwH+CRIKAvn2+P8HCAkJAf7+/P39/v8BAv/59/f+CAYEBQYB/fz8+vb4/wQBAQX++wQQDgf/AwcJDAsB+f0DAf39//n8AwH5/AIF/fr9Av/7AgsKAfj19fr/AQQJBf4FCwUGCQT39wAFAvv6+vXw8fUFExURDw8LBf/9+vn06+nr9gkL//j4AQ0TDgoC9vwA+fsBAP38/QUKBwcF//z+BAsJBPv09PHx/wL+CQ4JDRALCAcEAwH57u72+vz+/v349PgBBwUIERIB+gAC//r18PD4AwUEAv4FEQ8KBgH//gAA9PT9AQwN+Obr+gMEAfz3+QAKCf3z7/X/AgABBg0L/fsECggICQsIA/n49/n6/gEDBQcD+/X39v4IBPf1+QIGBQYD+gADAwUE/P8B/wADBAMAAwT78vkGBfz/BgP/AwkPDwT28PL09gUN+O36CAsF/QAHExYOCwwJ+e7x9O/z/gL++ff9AP77+AASDPoBEQ0IAfj6APj8EiAaBfgEEAr87+Tk7vn+//n4AAUCBBEWFhENB//49/z//PDt9fr7/QEDAfz2+AMGBQUFBQkH/Pf2+f38/wcE9vgCAf0CBgL9AAH+/gQHBgICAgT++wAFBAkLA/r08PP6AQcD/v8BAgEBAf7/BAMDAwEDAv/7/P8FCAYD/vb0/AL//gEDBwcDAQMFA/77/Pn4/P8AAgAAAQAABAIBAgEAAwAAAAEBAAD+/AIFAgAB/wAAAP4CAwD/AQL//wABAQEA/v8AAQAAAAH/AQEC/v4B/wACAAABAAAB/v4BAAAAAQH/AQIAAf/+/wABAP8BAQAAAP//Af8B/wACAP4AAf7/AAEAAAAA/gAAAAEAAAAC/vv+AwQDAf8AAf//AQACAf7/AQEA//4CAf//AAABAP///wAB/gECAAAAAAAA/gABAAABAAAAAAD///4BAQEBAQH/AP8AAAEA/gAA//8AAgEBAP8AAP7+AAACAAAB//8BAQAA/v8BAv/9+wIEAwL//gAB//8AAAAAAgIAAP4AAv/+AP//AQAAAf8DAP0BAf4AAQEA//8BAP///wABAAD//QEAAAL//wEA/gABAQEBAAH//v3/AgIBAf8AAAD//wEA/gEB/wEC/wABAP//AAEC/vz8AAUDAgD//v8BAf8BAQAAAgD/AP8AAf//AP8A/gAAAAECAP//AAH//wACAP7/AQH/AAH+AAEB/wEA//8AAAIAAP8AAgD/AP//AAEA/////wABAAEA//8A/gAAAAMB/wD/AAL/AAAA//39BAQBAAACAAEAAAEA/wD/AgD8/wIAAf79AAD/Af/+AgD/Af/+AwD9AAD+AQH/Af8AAP8BAf8AAAABAf7+/v8BAQD+/wAAAAABAQD+AP8AAgAB//7/AAACAf7/AAIB//8BAAIA/wD/AP/7/wQFAQEAAQH/AAEBAQH+//8BAf8AAQAB/////gEB/gEC/gAB//8BAP8CAAAAAAEBAQAA/wAAAAH/AgD/AQH+/wH/AAH/AAEBAAAB/wEB/wEC/////wD/AQH+AAIA/wEA//8BAAEB/foAAwEEAP0AAQEB//8A/wAB/wEC//8BAQD/AP/+AQEAAAABAf8AAP8AAAAAAAEB/wACAQD/AAD//v8AAAAA/wAA/v8BAQEAAAEBAP8BAQD/AAACAQAAAf7/AAD/AAECAAAB//8BAP8A//v+AwQAAv/+AQD+AP8AAAEA/wAAAAD+AAEAAQEB//0CAAD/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Af7+AAEAAAECAP4AAAABAQAAAQD//wEBAQH//gABAP//AAD+AAAAAQAAAfz7AwMBAgH/AAD//wABAP//AAEB//8DAP4A//4CAP8CAv8BAAD//wEAAgH//gH//wAA/wABAf8AAf//AgD9AAABAf7/AgL/AAH+/wIC//4AAQABAf7/AQH+AP//AgL//wD/AAL/AAD8/AMEAgD/AAD/AQD+AQH/AAABAPwBAwH+Af/9AAL/AQMA/QECAP8AAgEAAf8AAQD/AAD/AQAAAAAAAAEA//8BAAAAAf4BAwD/Af//Af79AgEBAP4AAP7+/wAAAP8BAwABAv////4AA//6/wMDAgH/AP//AQEBAAACAAEB/f8BAAAAAQH/AAD//wH/AP//AQAAAf4A/wABAAABAP//AAEBAP8AAQL///4AAP8AAP8CAQABAP8AAAEAAAAAAQEAAQAA/gAB//0AAAEAAAAAAQL/Av/7/QICBAH////+AQH//wH//wEBAQEBAP8AAP///wABAP8A/wABAAD//gEAAP8AAQIA/////wD//wABAAAAAAACAgAAAAD//gECAAAA/wAB/gABAP//AQD+/wABAAD/AQL//gACAf//Av/9/gQEAgH+/gEAAf8AAf//Af/+AgH/AP8AAQD/AP8AAP8AAAD/AP4AAAIC/wAC//8AAAAB/////wEAAP8AAAIAAAD/AAEB/wABAP4AAf8BAQECAAEAAAH//QAAAQIAAQAA/wD/AQL//wD7/QMEAQL//wICAQH//v///wIAAQIA/wD//wEAAQIAAf//AAD///8AAgD/AP7/Af/+AAEBAAIA/wAA/v8BAQD//gEBAAABAv//AQH/AAECAP//AAMA/v7/AAAAAAIAAQEAAQEAAv////v8BAQCAf8AAv8AAgD/AQD///4CAf8AAf8AAP8AAAEAAQH+/QEBAP8A/gAA/wACAf8CAv/+/wIBAAAB/wD/AAD+AAH+AQH9AAMA//7/AgAAAQD/AQEA/v8AAQAA/gIEBP/+AAAAAAAAAPz6AgYCAAEB/////wEBAQH//gEB/QD//wEC/v8AAQABAQD///8AAf8B//8CAf8AAAAC//8AAgAAAQAAAP/+AP///gABAP8DAf7/AQAA//7+/wIAAQECAP//AQEC/wAAAf8AAQH/AQEB//38AAICAf7/AwD/Af8AAf//AwD+//8AAP//AQL/AQIB//4AAQD//gEBAAIB//8A/wAA/v//AP///QABAP4BAQAA//8BAQAA/QABAAAA/wAC/wEA/wAAAAABAP8BAf//AgABAQEAAwQDAQD6+P4LEQn6+wEGBAP+6eHu8+zq4t79IyUPERsR/vXx+AsUCgkH+vUCEAXm3PIIBgwcFf8EGBECDQbt7PX48+3r5t7uAAEPICM1SSzy0Nrv7dnb7QcJ6uIAIjs/KAfw7/sA/Ova4vP5+/7+CRYP+/UCBwQGBAYNCgIE/PP7CQsDAAHy5fP++OvoAR4UBAUJDRMbIhkB7+vu6+jzAQsUBe/q+woPCw8MBQr/6eTk7gMOEREIDxgNAvv0+Pz28/Lw9vr6AAcD/gYTGhcK+/X09Pz66Oj8CA8VCwYK/OjsCxYA9fv39f//8/H9Dw3++v4BCQ4J+errBRoYERETDgT89vHy+PT4Bf3s8PwECgn9BBkWAwH78vb+//zv8QsXDwUGDxQL/vr37uPsAQD19fsBBAH+BQoHAv36+/nx9QQKBQMGBQEDCQoKDQ8P/ODZ8g0WEggDBAcMDwoFAffv9fnw4tvwDREHAAMOFBAODAsK/vPz9fz/+fsHCwL48/r7+f788/b59gEPEhITDgoNCwX88Obk7/r/AP//AggOBvbs8gIOBvz8/f4EBgL7+AUPA/T9ChAMCgwNB//39ff39Pn/BA0LAPn38PD6APzy9AUL+/gA//4CA/v5/P0EEBMUFAwGA/z5/P369vT3/v77/P36/gcE/wIDBQoJCAkHAgD8+PD0AQoKCwYEB//2+P3+AwQICgYBBQoKBQUHAfn69vLz+gULAfbr6voIDA4LA///AgDw7vf8/gIJDAgBBAH59vj29vwJEAv++wMKCgYA/wD99ern8v4ICwoLCAUBBA0TCfz7+PHs5eT6ExoUB/bx/Q8QBwIA/QMC/v759vwC//n7/Pr19vwKFxoVExEJ/fLu6unt9f7//PwECAUHCwT9/gEECAUDBAH/AP/8Af/7/gUHBgUFBwQC/v4CAPn9AgH//f7++fsA//8CBQUDAQAA/gD//f78AAD//gAB//39//38/P8AA///AwT/AAEAAQMCAQH/AQP+/QH////+AQL+AQMAAAADBAH/Avz7//8BBQIBAf4AAQEBAP4A/PkFDREH+fD1/AAA+/v+//4ABP/6BxQVEgHr5fcOCPLw/QoOAvf///n4+/4CBAIBAgIDAQEBAP38AQAGCgwKCAQGB/np9QL89wACAgP++P8FAPf1+wEFAQAECQ0J/PwB+/n8/P4AAP8AAP//AQIBAwH+AgMCAv8B//8BAfr9AQACBAQDAgECAQICAf77/AIDA//9/v7/AQAAAgH//wH/AAIA/gAC/////wEAAAACAAAB/wABAP8CAf8AAP/+AAAA//8CAAAAAP8AAP/+AQEA/wH/////AAIA/v8BAP8CAv7/Af/+AP/+AAEAAQEAAgH+AAEA/fwABAQBAAH/AQEB/QACAP8AAAAAAAABAQACAP7/AP8A/gACAAAC////AAAA/wEBAAH/AAEBAAABAAAAAAAB/wD///8B/wABAQEAAf//AQD/AQEAAP8AAAECAP8A//8DAf8BAf4AAv39AAMDAgH+AAAB//8B///+/wAAAAEAAAAA/wEB/f8BAv////8BAP4AAf//AQACAP8BAQEA//8AAQD/AAL//wP//wMAAAH+AAH/AAIAAAAAAAD+AAECAQAAAf//Af//AAD//QECAf78+wEEAgEA/v8DAf8AAgD/AQMB/wEAAP///wAB////AQIB//8AAQEA/v8C//8BAAABAAEAAAEA//4AAgD/AQD/AQD9/gACAP8CAQAAAAAA/wABAP4BAAD/AAABAAAAAAIAAQAAAQEAAPz7AQMDAv/+AQAAAf8AAAAAAQIC/gAA/wEAAAAA/gABAAABAQD+AAEA//8AAAH/AgAAAP/9AAEBAQEB//8BAAAAAAAA/v8BAQH/Af8AAAD///8CAf0AAf8AAv8BAP8BAv7/AQICAP7///z/BAIA/wD+AAAAAAEAAQAB//4CAf//AgD+/wEB/wD//gH//wL//wL+/wH//QEB/f4BAf8BAQEAAP8BAf//AAAAAf4AAAEA//8AAAABAQAAAAEAAP///wH//wEBAAH+AAH//wH/AAABAPz9BAL/AgACAQD///8BAP4CAf8BAP7/AgD+AQH/AAH/AAAAAAAAAAAAAAH/AAL//gEB/wAAAAEBAf/+AAD//wEBAQAA/wEAAAH//wIBAAH9/gAAAAL+/wIAAAMAAQH+/gEA/wIAAAL/+wAFAgEA/v///wH//gAC/wD/AAAB/wD+AQH//wIA/wEAAAMCAP8AAQD//wAAAQH+/wD//gEAAAIBAP8BAgAA/v4B/wAC/v8B//8AAAEBAP4AAQEA//7+AAABAP3/BAEBAQACAP8AA/34AAUBAQL/AQL/AAD/Af//AP/+/v8BAQIA/gABAP8AAwL+/wH//wIB/wAB/v3/AgH/AAEAAQL//wD+AQD/AAIAAgD+AgH9AQL+/gD/Af//AAEBAv//AP8B//8AAf4AAP8CAf8BAP8A/f0BAgIE/wADAv8AAQEAAQIB//8A/wABAQACAP////8CAQD+//8BAf8BAAD//gACAP8BAP4CAf8AAQD+AAAAAQL//wH+/gEAAAAAAQH/AAD//gD/AQAAAQH+AAIBAQAAAP8AAQEB/v4A//v9BAIB/wAAAwD/AQEAAQEBAgH//v//////AP///wABAP8AAAEBAf79/wEBAAECAP//AQEAAAD/AAACAAIBAgIB////BAgLBPz3AgYC/vv69uPk9fDf5PUPHhwdFQgB9PUGDQL0ARgC+R0V7ev69eXgCDg4KRv73eb27uj28fAB9OUDIB8E9A0nFwLw8gsK+P/y2OH9CAwXIBH47/gFCALu1tXw+/4GBAMJDxgeFgoKC/zf3O7w7wINBg8UAvoPJR8G+fv29fr26+729/gFDwHv9AMHCRIQAvb4/QEJCwP9/wIGEBALCv/o4fMDCg8I9PIKGAr9///469/m/xYZEwwJCwz+9vf7A//w8/8HBvrw/AsPBv4HA+fpAAwSGRcSCv309/0E/ufZ5/4MDA8P//D4CQb68vD4/wQKERwU/vT1+v716OTuAg4OERIOERENCwYD/fj37+fw9/j8AAIFCAYA+vn+BgH4+f7////5+gADAwMGCQcEAQEB+vT8BgUGA/r3+fsEEBINA/r4+gELBvDq9QMJCw0LAv3+BAwMA/jn6PcDDRcM/gMODwr++v/79Pf4+fn5+gIJDAoGAgP99vX4+wgREAsC+PkDBPrz/gP8/Pzz8fHw9wcXFxAPDwkC/Pn7+PTx7/D8BgsMDA0H/fb6/v/++/j6+/v+AwQFCAoGAfz6+Pz9+vsBBAQFCwwH/ff49fYDCwH3+P8HA/0CAv4AAwP9+wAICQT8+vz8BQr79Pb1/v/6BBUYGA/78fIACwoB/Pry7vgCCQoE/ffy9woSBvb09voHDxMWBN7X5/oGBgIIERIE9fcDDQ0IAvzv8Pfx6vYCAwIAAg4UEQ4ODxAG9u/u6+/9Cg0HAgQIBfzz8fPx+REkJh8PAAAD/vz8/fn28/Dz9/f1+wUJBQABBAUC+/b6/wUJCAYFAwMCAQACAgUD/Pn6+/b5AQMDAgIDA/7+/vn3/gICAQABBAH/AwP/+/r7/fz/AwMDAf7//fwBAfj8AgEFA/4BAwICAfz9AQEAAAUGBAEBBAH8+v39/v79/P3/AQABAgD++vn7/gEBAAEEAfwABQUBAAEEBAEFBgH/Afz8/wEBAQD/AgICAgH//P79/wECAwMBAgQDAQIBAQD+AQMDAQAB/vv7/gEAAAQD/vwBBAQCAP8CBAD+AP/9AQEAAP/+/wAA/f0B/v4CAf8CAgEBAf7/AQH9/wH/AAEAAQD+AgEBAf7//wAAAP77+wIFAwAAAAABAAL/AAEC/wAA/v4BAP8B//8AAAD/AAD//wP//wIC//4AAAD/AP8AAAIAAP4AAf8AAv//Af/+AgAAAf7+AQAAAgAAAP8BAgEA/wEAAQD+/gACAgD/AQICAP//AQEB/vv9AwQCAAAAAP//AQP//wEAAAEBAAD/AAH/AQH/Af/9AAL/AP//AQAAAAD/AP8CAP8AAv8A//4AAP///wABAP8B/wACAf8BAAAAAQD+/gIAAAEAAAD/AQD/AQABAQAA/v4BAP8CAf8A/P0CAwMDAAD//gAC//8AAAIAAAEA/gAAAAIAAAD9/wMBAAEA//8AAf//AP//AAECAQABAQD+/v8BAAABAQD+AQL/AP8AAQEA/v8AAQEAAP//AP4AAP/+AgIAAQD/AAD/AP8CAv7+A/z5AgUDAv/+AAABAv7/AgAAAQEAAAD///8BAP8AAQIBAv8AAP/+/gADAP///wAAAgD//wAAAAAA/wABAQD+AQD//gAAAQACAf////8AAP8BAv8AAQL/AP7/AQIB/wD/Av/9AAIB/wIB+v0DBAIA/QEB//8AAAAAAAD+AQEBAQD/AAH/AQH/AAH9AQH/AQD+AQD/AAH+AQEA/wD//gEB/wABAP8B/gABAf8AAAAAAP8AAAEA/wAA/v8BAAD/AAH//gEBAAABAAMB//8BAf/+AgH8/AIGBAD+/wH/AAAB/wABAgD/AQEAAf//AAEAAAAB//8AAP0AAQAB//8A/v8B/wAC/wD+/gABAf39CA8OC/35A//o4u//CxcVAfL1+PTx/RUgFP/z/wvt2ej479/g+QoKDBQXGRsjGf3p5uz/DRAWEAYMBuzl6O3/EQ0K/fMHGAby+QIDBQgUFg366+vz8PwG8uf08foMCf0ECAsPDgsOEA4D9fT39fr49vn8/Pz29vfz/AwREgTy9v308wMKA/4JGRkMDRIQCgL//vz4/f/48PH5AAID/QEHBwUKDAsJA//7+vfz9ff3/AMEBAMKDP34/wYKAvb48uj9GBoSEBQPA/r5/P749fnz8vn79vYBCwL19vr8BAgJBf79BQP58fH8BAIAAPr5/fz9BQgLEQ8KBf/+/wAA+vb5AAQLFQrv5+73AAD6AAYAAQUGBf7z9f///f0GCgL47vMHEgwICAsOBvz/BAYFAvn38/L6CP7y9v4BAQEB/wALGRcNBwUIBwD39fvv6+/f0fUdHwcAER8aEQkFCAX6+v769Ozo6+zyAw4IBQUJBwIA+vT6/fTzAAsIBQoMCwoIBfzr5vL7/gQQHBADBAQBA//3+AAB9PL+APwIFBQOBfz5/AD27/T2/P/v6PgCBgkDAgUFCQf+/P36/QH/+f7//AADBQoJAgIFAwIEAfv9+/n7/f3/AgMEAgIF//0ECgwKBwYGAf359/b8BwX15e0BBv4ABQYHBwYGBAH+///7+QAB/vX3AwEAEhcTEv7r6/D7BAMAAf76/AYDAQcF/fr5+/z/AP38/fr8AAIEBQMIDAoFAf38////BQcFCAcB/fv8AgIA+/n5+vv9/v8AAAIEAgEBBAX//v/5/QMDAgD+/v0AAgMECAT8+v7/AQMDBAQCAQIDAwMC/vz+/fv+AAACAgQGAwIA/v77+/z8/f8BBAP/AAIBBAL7/P8B//78+fwCAwL///7+AQUFBAL8+v0BBAMA/v7+/gECAgIAAAIAAAEA/wD//v7+///+Av/4/AIDAv39DBYQBfv5//ro5fUABxAM//f6AAH4+P/8+QMEAgoI//8B/v/+/Pz59/f7CRQQBQMA+wAC/ff5/wD7/gH9//39BQYEBgoIBAIEAwAA+PT9APv7/P0A//8EBQQFAgACBAYA/QUNA/r7+vz//Pj6/wEBAQgGA/8BDhL//ADw5fQAAfv3+QMRGAz8+/r49vcGEgj5+fv8AA0UDPz0+gcJAgALEgn99/f4+vsDCwYC//oBA/Ho7gAmMRT99vYEDgwE/PT0+QD9+PXu8/4BAAMFAgEDBQUGBP/9+PsEA/v1+Pr8/wYGAf8DA//7AQYMDwwEAAAAAAL+/Pv8AAL+/fz6+Pn8BAYEAQD/AQcFAAABAgL+AAL9+vf0+wH++/8FBwMC/vwABQIEBQQA/vv8/fv5/AMD+/b6AAIDAwIGBwgHAwACAf75+fr6AQMB/vwAAgAAAQULB/728vr9+gweDfv19gP87PEBChANDRQSBv37+/v/Avv4/v339vr/AQEDBAIBAv/+/v0EBPr7BAD5+/v8/wEA/wMDAwEBAgL+/gABAAABAwD++vr+/v0AAgIBAP3//fv/AgICBAYEAQEC/Pb7AgUEBQQEAwD8+/79+/r49gAPEQP38/j+Av7+AAH8/gIEAP8B//0DCAgJBvn2+vv29/z9/AQIBgUD/wEA/fr7AQgODgb8+PwFAPf+CQkFAPj3/QAAAf79/P8GDQ4G+PL8AP8IEQLz7/IBDQ4KAvn5+O/x/Q8eF/7w+AkOCAL79PPy9/4CBAIDA/8ACAwLBPr3+/4BAQMFBAIA//8BAPz9/wQDAP8CAf/7+f0BAwIBAQL++/4DAgACAQACAv39/QAHBf39/vz9AgoD/AIG+fQABwUBBAQB/gQCAP/6/wP8+//9BgX6+wH/BQT8+gED//39+vv39AgXDAICA/3w8fz5/hIP+/kAAgcLBfn6+/T2/ff4AAQNDQAEBvr9BwcGAPTw8v4IAfwB/fv58PgGAAELCggEBAsOCgz/7/L8BxUP/fT2ARISAfX4/QcNAPD4BQURFQkMEQsIBPfw8u/n5/T8/wgRDgUDAQD/9vL3AAL/+gYRCv78+v79+Pf2+hIaA+jg6gESDQYJBfv59vYAAv39/fj08vsICgsKBwcLDgsIBgcIAvv27OXtAhQVC/zy+QQD/fsAAgQD//v6/gEB/v37AAcHBgU=" },
  c17: { label: "Real record · burst suppression", who: "Man, 85", dose: "propofol 3.0 µg/ml", vcase: 17, n: 7664, q: 0.25, x0: -37,
    bis: [19,20,20,21,22,21,20,20,19,19,18,18,17,16,16,15,14,14,13,13,14,14,15,16,16,17,17,17,16,16,15,14,14,14,14,14,14,14,14,14,14,15,16,16,16,16,16,16,15,14,14,14,14,14,14,14,14,14,15,16],
    sr: [55,53,52,50,49,50,52,53,54,56,56,58,60,61,63,64,66,68,69,69,68,66,65,63,62,60,60,60,61,62,64,66,67,67,67,67,67,67,67,67,66,64,62,61,61,61,62,63,65,66,67,67,67,67,67,67,67,66,64,62],
    d: "AP39/QEJBwb58fgE/gH/AQYB+fn59wIFCQUC/gYDAP/7/P/9+v/8/v8GAQH+/wAB/AEIBQIDBf/89vz+AQIFBQL8/gT8+/sC/f79BAEBAAUC/fwCAvwEBQX//f4KBwP//v/+AgMEAQMA//0AAAD8AAD+/v8EBAL+BPz9/gD/Av//AP8D//79APwCAAICBQEC//0A/QEAAwMFAwT9/fz///78AAL+BQQFAgD+AgAA/wD//v7/AP4DAAD+BQECAgYCAAD5+/8CAAYDAgAE/v39BQMBAP///QAAAv7//QICBQEA//8A/gAABP///gP9/fwC//4AAv4ABP4C/gIBBQIBAAIB/v79/fwDAAEBBQAC/gD+AQAAAf8CAQL/Av4CAQH/BAL/AwIB/gH+AQAB//79AgABAfwCBAD8Av8EAAH+AgIE/vwAAgH+AP0D/wQCAv38/QACAQAAA/4B/f8AA/v/AwH9/wL+/P4C/gEAA////gEDBQL8/v0BAP/9BAAB/wEAAgIBAf0AAQT+AAEF/gP/AAABAQIC/gEBAf0B/wMABP/8AQT+/wIAAf8AAAP+AAED/f4C/wUC/fwB/AQA/wED/wX/AP78/gD9/wT7AAEBAQH/AQH9AQL/+wD/A/0A/wP+/gEB/gEEAAH+//8B/v/9AAEA/wEC/QH/AgEDAAD/A///AwH+AQT9BQL//QL/AwADAQEA/v7+//8E/wICAP8D/QAFBP/+AAEGAQT9/v0DAAD+AQD+/wMB+QD+AAEB+gEAAAABAAEC/gH//v0B//////z/Av//AAD+Af4D/gD/Af4B/wICAAH/Av8CAQIAAP4A/wEA/wIB/f4DAAEBBP7/AQP+//4BAf4A//8AA/wBBAQB/f3//v0B/gAAAAII/wAA+f4GAwEB/gL/AP8B/QD/AgD/AP8A/wMBAvz+/wL7/wD+/gD+AQP+//4AAwcBAfz7+vwBAf7///0D/gD+/vwA/f4AAQH/AgMF/gD8//4D/wIAAgH+/v8BAAIAAfwA/QAAAgAAAP4AAQMCBP8D/gH9/gEEAQL8/AQBAwD//gL9Af8BAP7/AP4ABP8BAAD+AvwA//8BAf8CAvwB/v7/Af8B/QD/AAIAAgMDAAL+AwH+/wP+AAD+AP8BAAD/A/8C/QD/AAEDAP78/QL/Av78+wYCA/8CAQP//wT7+/z9+wMAAf4C/wIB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" },
  c4889: { label: "Real record · propofol", who: "Man, 34", dose: "propofol 4.0 µg/ml", vcase: 4889, n: 7675, q: 0.25, x0: -29,
    bis: [48,48,48,48,48,47,48,47,47,47,47,47,46,45,45,45,45,44,44,44,45,45,45,45,46,46,46,46,46,47,46,47,48,47,47,46,46,46,47,48,48,49,48,48,48,47,46,47,46,47,47,46,45,45,44,44,44,44,45,45],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    d: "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" },
  k1: { label: "Real case · awake", who: "Man, 38", dose: "", vcase: 4165, part: 1, name: "Awake", t0: 427, scale: 800, n: 7896, q: 0.5, x0: 448,
    bis: [92,92,92,92,92,92,92,93,93,93,93,93,93,93,93,93,93,93,93,93,93,94,95,96,96,96,96,96,96,96,96,96,96,96,96,96,96,97,97,97,97,97,97,97,97,97,98,98,98,98,98,98,98,98,98,98,98,98,98,98,98,98],
    emg: [43,44,43,44,44,44,44,44,44,44,45,44,44,44,45,44,44,44,44,44,44,44,44,44,44,45,45,46,47,49,49,50,52,51,49,49,47,46,46,47,49,49,48,48,47,47,50,50,51,49,47,45,44,44,44,44,44,45,45,45,45,45],
    ce: [0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0],
    d: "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" },
  k2: { label: "Real case · induction", who: "Man, 38", dose: "", vcase: 4165, part: 2, name: "Induction", t0: 573, scale: 300, n: 9472, q: 0.25, x0: 52,
    bis: [97,97,97,97,97,97,97,97,97,96,96,96,96,96,96,95,94,93,92,92,92,92,91,90,89,88,88,88,87,86,88,88,88,84,80,79,78,75,73,69,66,62,61,61,59,58,57,56,55,55,53,52,53,53,53,52,52,51,50,49,48,46,47,48,46,45,45,45,46,46,46,46,46,45],
    emg: [45,45,46,46,46,47,47,47,46,46,45,45,45,45,44,44,44,44,44,44,44,43,43,42,42,41,40,40,40,40,40,39,39,39,39,39,38,38,38,37,37,36,36,36,36,35,36,35,35,35,35,35,34,34,34,34,33,33,33,33,33,33,32,32,32,31,31,31,31,30,31,30,30,30],
    ce: [0.6,0.7,0.7,0.8,0.8,0.9,1.0,1.0,1.1,1.3,1.3,1.4,1.4,1.5,1.6,1.6,1.7,1.8,1.9,2.0,2.0,2.1,2.2,2.2,2.1,2.4,2.4,2.5,2.5,2.6,2.6,2.7,2.8,2.6,2.9,2.9,3.0,3.0,3.0,3.1,3.1,3.2,3.2,3.2,3.3,3.3,3.4,3.4,3.4,3.5,3.5,3.5,3.5,3.5,3.6,3.6,3.6,3.6,3.7,3.7,3.7,3.7,3.8,3.8,3.8,3.8,3.8,3.8,3.8,3.9,3.9,3.9,3.9,3.9],
    d: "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" },
  k3: { label: "Real case · after induction", who: "Man, 38", dose: "", vcase: 4165, part: 3, name: "After induction", t0: 790, scale: 300, n: 7922, q: 1.0, x0: -19,
    bis: [80,78,77,76,75,73,72,72,72,73,72,72,72,72,71,71,72,73,72,72,72,73,72,71,71,70,70,69,68,67,67,67,67,66,66,66,66,65,66,66,67,66,65,65,66,66,66,66,66,66,66,68,64,63,63,62,62,62,62,61,61,61],
    emg: [30,30,31,33,32,32,32,31,30,30,29,28,31,31,31,31,35,33,33,34,33,29,29,29,29,29,29,30,29,29,29,29,29,29,30,30,30,30,30,29,29,29,30,30,29,29,29,28,28,28,28,28,28,28,28,28,28,28,28,27,28,27],
    ce: [4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0,4.0],
    d: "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" },
  k4: { label: "Real case · maintenance", who: "Man, 38", dose: "", vcase: 4165, part: 4, name: "Maintenance", t0: 2700, scale: 300, n: 7878, q: 0.25, x0: 17,
    bis: [39,37,35,37,37,36,36,36,35,34,33,33,34,34,34,34,33,34,34,34,34,34,34,35,34,33,33,34,35,35,35,34,35,35,33,33,33,34,36,38,36,35,35,36,36,37,37,37,36,38,38,39,39,39,38,37,37,37,37,36,34,36],
    emg: [27,27,27,27,27,27,27,28,27,27,27,27,27,27,27,27,28,28,28,27,27,27,27,27,27,27,27,27,26,27,27,27,28,28,28,28,27,28,28,27,27,27,26,26,26,27,28,28,28,28,28,27,27,27,27,27,27,27,27,27,27,27],
    ce: [3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5,3.5],
    d: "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" },
  k5: { label: "Real case · an interruption", who: "Man, 38", dose: "", vcase: 4165, part: 5, name: "An interruption", t0: 3723, scale: 300, n: 7936, q: 0.5, x0: -30, w: 2, from: 17,
    bis: [47,46,46,46,45,43,42,43,42,41,43,42,44,46,48,48,47,47,45,47,46,47,49,50,50,48,47,47,46,46,47,47,47,47,47,48,48,48,48,49,49,49,49,47,44,43,43,43,43,42,43,44,45,44,45,45,47,48,48,47,47,45],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    emg: [27,27,27,27,27,27,27,27,27,27,27,27,27,28,28,28,28,28,28,27,27,27,28,28,28,27,27,34,33,33,32,32,24,24,24,33,34,35,36,36,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27,27],
    ce: [3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0,3.0],
    d: "AAASAAkACAACAPb/9v/+/wQACAD7//b/AAAGAAQABwALAAcA/P/z//b/+P/1//b/AAAGAAQAAgAFAAQAAAD8//f/8P/x//L/8f/z//j///8DAAMA/f/9/wQACQAGAAkABQD+/wQADAAJAAIABgAFAAUA/v8AAAEAAwD9//3///8AAAQABgAGAAMA/v8BAAMA//8CAAUAAQD8/wAA//8AAAgACAADAAQACgAFAAMABwACAP7/CAAJAAUABQAHAAMACAAHAPz/+f/8/wMABwADAAAAAwAEAAcAAgD+/wAA/v///wsACAD3//f/AQAFAAAA9v/y//7/EAASAP7/+/8HAAQA9v/3//z/9v/3/wUADAAHAAEA9P/4/wYA/P/t//n/AwAIABYAFwAJAPr/8P/x//f/9v/5//b/9/8BABIAFAADAPL/+f/2/+7/9//+/wIACwAOAAEA9f/z//z/9v/y/wYAEAAOAAoAAQD4//j//f/5/+r/7f8AAAwACwALAAkACQD+//P/8//y/+z/7////wkACwAGAAcABAD5//P/9v/+/wQAAgD5//b/AQAOAA4ABQABAPr/+P/+//n/+f8JAA8ACwAFAP3/AwAIAPv/8P/u//P///8NAAwADQAEAAAA+//0//L///8AAAEACAAGAAEAAwAEAAIAAQD8//X/9f/5/wAACgAMAAcAAAD3//b/9v/1//7/CwAPAAsAAwD7//P/9////wcACwALAAkABAD8//f/+v/4//j//f8CAAMACQAQAAoAAAD5//b/9v8AAAkABwD9//7/BQAGAAUAAwD+/wIABQAEAP//+v8CAAsADgADAP3//P/8//j/+f/5/wIADwALAAQAAgD7//T/9P/y//7/CAAIAP//+//7//3//P8EAAMA/f/7//v//v8DAAMA/P/5//X/+f8DAAsADQAMAAYAAwD9//f/+//9//v/AQACAPv//P8BAAEAAAD//wMABQD+//z////2//b/9//6//7/AAADABIAFQALAP3/+f/8//3/+/////z/+P8CAAsACwAHAAIAAAD+//X/8f/z//P/+P/9/wMAEQAPAPn/9//6//L/9P8DAAYACgARABUAEgADAPL/7v/7/wgACQD7//j/AgAJAAgADQAGAAIABQAAAP3/BgACAP///v/7//z/+//0//n////5//v/CAAMAAYAAgAJAAYA+P/z/wIACgAFAP//AgACAAMABwAEAPz//f////v/9f/3/wIACgAFAP7//v8AAAUACAACAPz/+f///wcAAwDy//b/BwAVABgAEwABAO7/4//q//v/CQANABIADwAGAAUABwD8/+f/4//y/wcADgAQABAADAADAPz/+//y//L/AgANAAcACQAMAA8ACwD3/+X/7v/6////AwAKABMAEwAKAAYA/P/r/+z/8f/x//j/CAAZACQAGwAIAPr/6//u////BwD6//P/9f/9/wkAFQAWAA0A+v/j/9//9P8EAAUACQAQABAACwAEAP//+//r/9z/5v8CABcAHwAcAAkA/f/6//P/6P/m/+n/9v8GABQAGgAbABIABwD7//v/+f/q/+H/8P8BAAsAFwATAAkABgAAAPj/9f/t/+z/+P8CAAAABAAQABAABAD4//b/+f/6//f///8HAAkACgAGAAIA+//3//v/BQAFAAQABQAHAAQAAgD6//L/8/8BAA4ADgANAA8ACwABAPv/7P/m//H/AwAIAAkABgALAA8ACQD5/+3/7P/3/////f///wEAAwAHAAcAAAD5//D/7//5/wMACAANAAsABQACAAEA+f/v//f/AAADAAEA/f8AAA0AEAAOABAABwD7//v/+f/x/+3/8v8AAA4AFwATAAgA+P/z//f/9v/1//T/7f/s//v/DgATAA0ABQD5//L/9f8BAAQA/v8BAAQABwAJAAcA/f/5//f/+P/5//3//P8BAA0ADQAIAAMA/f/4//z/BwANAAYA+v/3////CAAMAAUA+f/0//j////9//z/AAAJAP//+v/+//7//f8CAAQACwAIAPz/AwAHAAAA/P/1/+j/9v8MABAADQANAAgA/P/m/+j//f8LAAgAAQD//wEADAAOAAQA9//0//T/+f/5//r/AgAIAAsACQADAPr/+//2//j///8CAAMACQAMAA0ADgANAP7/6P/l//b/AQAFAA0AEgARAAQA9f/s//P/BAARAAkA8f/q//3/BwAJAAkA/v/0//v/BAD3//P/AQAQAAwABQAHAAEA8v/t//f//v8FAAUABwAFAAgAAQD5//T/+v8FAA0ACwAHAAQA+f/2//P/7//1/wMACQALAAoACAD///P/+P8GAAoACwATAAwA///3//P/6//r//f/CQAZACEAFAADAPv/+P/2//f/+v/9/wUADgAUABQACgD6//T/8//y//P/+/8HAAgACgAJAAQA+v/z//P//P8CAAoACAACAAEABwABAP//AAD6//b/AAAIAAEA+////wQAAgD8//f/+v8BAAEABQAMAAwAAgD7//D/6//y/wIADwASABEAEAAHAP3/+P/u/+j/9v8GAAYABwAIAP//+f/+/wAAAQAIAAUA/P/6//7/AwACAP7/+//+/wEABAAHAAQAAAAEAAgADAAGAPf/6f/l/+j//f8OABEAEgASAAgA/P/r/+L/7/8CAAsADgAIAAMABAD3/+v/8P8CABAAFgAVAAwA+P/o/+T/6P/3/woAFAATABIADQAFAPz/8f/s//X/AAAGAAUA///9////+//2//7/BgAKAAcABgAJAAsACAADAP7/+////wEA+v/5/wEABwAMAAYA+//5//j/7f/2/wUABwAGAAcA/f/5//3//P/3//b///8DAAMABQAMAAwACAD9//H/8f/z////DAAFAPr//f8DAAwADwADAPf/9//9/wkADQAKAAoA///6//r/9P/r//T/AgAOAAwACAAIAAoABgABAP/////3/+j/6v/2/wMADwAUAA0ABQD///v/+P/2//T/8v/2/wIACQADAP///v8AAP3/+P/0////BgAIAAsACQACAPv/9//1//7/BgAGAAYADgAJAPz/9/8BAAUAAgD9////AAABAP7/AgAGAP7/9f/5//7//v////3/+f/9/wkADwAEAPf/+f8BAAMABQABAP3//P/8//v/AgAFAAQABAAFAAIA/v/8//z//f8EAAUAAQABAP7//v8FAAUA/f8EAA0ACAD9//v/+f/5////AgAHAAQA/f/+/wcABwAEAP7/9f/3/wQACAAAAPf//P8HAAYAAgD9//L/8v8BAAoADwAPAAMA/v/3/+z/9f8JAAYAAgAHAA4ABgDu/+j///8IAAAABwAMAAAA+f8CAAQAAQD7/wAABgAIAAEA+f/6/wcABwD+/wMADQAEAPz/AwD+//P/7//w//T/BAAOAA8ADAAEAPr/9v/6//n/+v8CAAcACQARAAwA///2/+f/2v/u/wYACgADAPj/+P8GABEAEAAPAAMA8v/l/+T/7P/+/xAAFAAOAAgA///2//r//P/2/+//+f8HAA8AEgAOAAUABQAFAPT/5//r//z/CgATAA4ACQAIAAYA9//x//r/+v/6/wQABwAFABEADQAAAPj/8//0/wEABgAHAAsACwAEAAQA+f/t//L/AgAKABAAEAAIAPv/9/8AAP7/9//0//j//P8AAAQABwADAP7/AAD6//H/7v/3//v/+//+/wQA/v/3//n/AwAKAAMA9//4//7/AQAGAAoADQAKAAIAAAADAP7/9//6////CAAKAAYA/f///wMA///z/+7/8v/2//r/+/8AAAYABgD+//v/+f/1//D/8v/z//j///8BAPz//f8DAAUABgD9//f/+/8DAAYACgAFAAQABAABAPj/9v/2//v/CQANAAcA/v///wMA/P/5/wQABwAIAAEA+f/6/wAAAQACAAMAAAABAAMABAAFAAcABgAGAAIA/f/+/wEAAgAEAAYABwAJAAgABAD8//v//P///wQACwANAAsACQABAP3/AgAGAAUABQAIAAsACAANAA8ACAD+//v/+f8CAA0AEwAOAAcA///9//r/9P/8/wgADAAJAAYABgAFAP7/+v/+/wEABgARABAABgAEAP//+f/8/wMABAAKAAwACgAIAAAA8//s//L/+/8HAAwADgAKAAIA/v/+//b/8v/5/wMABwAHAAwAFAAOAPz/7v/k/+v/8//8/wcACgACAAcABQD8//3/AAD9/wMAAwD+/wEA/f/5////AgD///7//P/5//r/+v/7//7/BgAFAAEA/v8BAAAA+P/v//f/AwAHAAYACwACAPX/+P/8/wMACQABAPn/AQAFAPv/9f/3/wEACgADAPL/8/8AAAQAAQD//wAACQASAAsA+//u/+3/9////wQAAwD8//7/AgD+//j/9v/3//j/+P/6//7/BAAJAAgABgAFAAAA+v/5//X/+P8BAAgABwACAP//+v/8/wkACwAEAAgACQD8//b/+f/3//b/+f8CAA4AEwAMAAkABwD9//T/7v/s//L//v8DAAkADAAMAA4ACgD1/9//3v/o/+//+f8KABQAFAAOAAkABAD8//P/8v/z//3/BwAKAAsAEAAGAPv/AQADAPP/5v/t//L/+/8KABAACwALAA4ACgAEAAoABQDu/+H/6v/8/wYADwASABAACAACAPn/9P/0//X/8//7/wkAEwAUABEADwAHAPf/5//o//b/BAARABUADAAHAAcA///4//j//v/6//b//f8FAP7///8DAAYABAAAAAEA+//u//T/BQAJAAsADQANAAcAAQD7//n/+//4//P/8//3//7/CQAQABAADAAIAP3/+//7//f/9//9/wUABAAEAAQAAAD3//b/+v8BAAEAAwALAAsAAwD///3/8//x//z/DAAOAAkABgAFAAIAAAD4//D/6P/q//X/BAASABUADwAFAP3/+/////7/AwAIAAMA+v/9/wEABAADAAIAAQAAAAEAAwADAAAA//8CAAkABgD+//v/9//2//3/BQD///r//v8JAAsAAwD4//r/+//5//7/BAAEAAQA/P/5/wEAAgACAAUAAADy//P/9v/+/wYACAANABMABQD5//3/+//z//b//f8AAAUABwAGAAEAAwAIAAMA/P/9//z/+f/+/wEAAwAGAAMA/P/9/wIAAgD6//j///8IAAwACgAFAP///v/9//v/+P/9/wEAAQAEAAcABQAFAP//9P/x//L//P8IABAAFQAYAAkAAAD8//b/8P/1/wAABwAJAA4ADAAGAAcAAwD1/+z/7f/2/wEABwALAAsABQABAAAA9//w//X//f8IABAAEQANAAkAAwAAAPf/7//r//D//P8JABIAGAARAAQAAgD6/+r/4v/o//T/AwAIAAgACwALAAcA/P/4//z//v/4//7/CAALAAcACAADAPr/9P/7/wQACQALAAkABwABAPb/8f/4/wEACQANAA4ACwABAPj/9f/3//3//f/+/wUACAD9/+z/8f8FABEABwD+//7/AQAFAAUABgABAPf/9/8EAAQA/f8AAAUA///9//3//P/9/wcABgD9/wAABAABAAAA///5//z/AwADAAAAAwABAP3/+v/4//r/+//7//7/BwAFAP3/9f/8/wEAAgAFAAcABgAFAAAA/P8BAPr/8P/z//r//f8CAAgAEAAMAAMA/f/3//L/8v/t/+v//f8SAB8AGAAKAPz/9P/y//f/9f/3/wUACgAMAAoAAAD2//n/+/8EAAsACwAMAAYAAQAOAA8ABgD8//T/9v/+/wAAAgALAAsABQABAAIABAADAAEA///9//3//f/9/wUACwAHAPv/9v/5//z//P8BAAIA/f/8//v//P8AAAIAAAACAPr/9v/7/wEA/f/9//7/AQABAAIA/P/8/wYACAD9//f//v8IAAkA+//y//X/+P/5//r///8JAAwA/v/0//T//v8DAAAAAQAGAAYAAwD9//n//P8CAP//AgANABQAEgAEAP7//v/3//D/+P8AAAEAAgAKAAYAAgACAPv/7P/v//z/+f/7/wUADgAQAAsABAD+//j/8v/t/+//+P8BAAQACAANAA0ACgD///v/+P/1//j/9f/3/wQABwACAAUABwABAPz////8//7//v///wAACgAPAAsACQAKAAIA9f/v/+//+P8BAA0AFAANAAIA//////z////9//T/9v8CAAYACQAFAPz/+v8CAAIA///+////AwACAAAABQAIAAYACwAHAPr/8v/0//3/DAANAAYA/v/6//f/+f8AAAQABgADAAMACAALAAUAAQD///v/+P/4//z//v///wEACwANAAwAAwD+//z/+f/3/wUACwAGAAAABAAJAAsAAgD3//T/8f/y//r/BwAMAAsADAALAAQA///0/+n/6//z////EAAeABcADAABAPX/7//3//D/7P/2/wEA/v8BAAgACgADAPz/AQAFAAYAAgD7//f/BAAGAPv/9//+//v/9v/6//r/8v/y/wQAEgAYABUACwD9//b/9v/v/+b/6f/4/wAACAARABIACQADAPn/8//0//f/9v/6/wgAFwATAAQA+//x//T/9//4//3/AwAGAAsAEgAJAPv/9//4//P/8P/1////CgATAA0ABAD9//z/+v/2//P//f8KABEAFAAWABMACQD6//D/7v/w//T///8PABUAEgAJAP3///8GAAUA+f/x//L/+/8FABMAFwAPAAIA/f/8//3/8f/h/+j//v8KABIADAACAAoADQAJAAcAAgD0/+r/7//8/wcACAAHAAMA/f/5/wEAAgAAAP7/BwD///n/+/////3//v/7//7/CwAKAAMA/v8BAAAAAAAGAAYA+f/2/wQACAAAAPr//f///wMA/v/3//n/AQD//wUADwASAAYA+//5//3/+v/0//T/+f8DAAUABAAIAAcA/v/8/wIAAwAFAAQA/v/9/wMA/v///wEA///3//7/CQAOAAkABQACAP///v/3//T/+P/1//b/AQALAA4ADgAFAPn/+v/+//j/9P/z//r//f/6//z/AwACAAUABwAEAP3//f/+/////P/+////BgAMAAkA+//3//v/9//y//P/+/8DAAcABwAEAAUAAAD5/+7/6f/v////CgAUAA0A/P/0//b//P8CAAAA+P/z//X//v8FAAsAAwD7//3/AQD8////AwAEAAoADAAIAAAAAgACAP//+v/7//v/AwAJAAkACQAHAP///P/8//7/BAACAAQACQAJAAUAAwD9///////1//j/AwAFAAUACAAKAAYA///6//z/AQD9//X/+v8LAA4ACQADAPz/AAAKAAQA+P/y//P/+/8DAAoACwALAAYAAQD8//r/+v/8//z//P8BAAYABAAAAAAAAQAFAP3/9P/0//z//v8BAAEAAAADAAAA/v8AAAEAAAACAP3/AQAEAAgACQAEAAAA///8/wAACAD+//7/AwADAAUACQD+//v//f///wAAAgAIAAwAAgD7/wAAAgADAAEA+v/3/wAACQAIAAkABwD6//f/AwACAPz/AwAKAAEAAQD7//f//v8KAAQAAAD+//n/9v/5///////8//v//P/+/wQAAAD9/wEABAAAAPz/+f/7/wEACAADAPf/+P/9/wIABgAHAAAAAgAHAAgABwD///j/AAALAAcABAAFAAoACwAGAP7/AwAAAPv//f/4//j/BAAEAPv/+//6////BwAHAP7//f/9/wAA///8//z/AQACAAQABQD9/wAABQAEAAAABwAHAAEA+v/5//v/AAACAAUAAgD4//X/9/////7/AQAEAP3/9v/8//7//P/9/wMABgADAAIAAgACAPr/9//0//T/9/8GABEAEAAIAAYAAADy/+3/9v8CAAgABAAHAAkA/f/4//f/8//1//z//v8GAA8ADQAJAAYABAD///f/7v/1//n//P///wUABQAHAAUAAgADAPv/9f/9/wIA+////wEA/f/9/wYACAAGAP7/+v/6//z//f8CAAoABgAFAAUABAAAAPz/9//5//7/AQAGAAUA///+////+//3//n//v/7//3/AwADAP3/CAAWABEACAAEAAEA+P/w/+n/7v/4/wAAAwAKAAwADAAHAP7/8v/y//3/AAD+////AwAEAAQABwAOAAcA+P/4//7//f/9/wQACQADAPb/9/////7/+P/8/wEACAAGAAoAEwARAAUAAADz/+T/6P/2/wMADAATABEAEgANAAQA/f/4//P/8v/3/wMABwAAAAMABwAGAAkABwD9/wAAAwABAAMABQD//wIABQAEAAwACgD///r/+f/2//T/9//6/wAAAgD//wEABAD+////AwADAP///f/8/wMAAAD//wIA+//4//z/+/8CAAsABAD9////AgAFAAQAAAAAAP7//v/5//X//f8IAAYABAAIAAAA9f/y//7/AQD7//7/AQD9/wEAAwAEAA0ACwD3/+z/9v/9/////f8DAAIABQAQABYABwDz/+3//P8EAPv/AAAOAAoADQAKAPf/CAD///D/DgDV/yQA7f8NAAUADAAIABYA3/8OAOX/6f8XAAkA7/82ALT/FwAXAJD/iADQ/wX8Q/4nAgoBXwDjADMAOgBiAPP/NQAbAPD/KgD0/wQAEAD1/wsAAgD9/wQA/v8DAPn/DQDs/xcA6v8PAPn//v8GAPz/AwD8/wYA/P8FAP7/AgD+/wEAAQD+/wIA/v8DAPz/BAD7/wUA/P8EAPz/AwD9/wIAAAAAAAEA/v8CAPz/BQD7/wUA+/8FAPz/AwD9/wIA//8AAAEA//8CAP3/AwD8/wUA+/8EAPz/BQD8/wQA/f8CAP////8BAP3/BAD8/wQA/P8GAPv/BAD8/wMA/f8DAP7/AAABAP7/AgD+/wQA/P8FAPv/BAD8/wQA/P8DAP3/AgAAAAAAAQD+/wMA+/8EAPz/BQD7/wQA/P8EAP3/AgD//wEAAAD+/wMA/f8EAPv/BQD7/wUA/P8EAPz/AwD+/wEAAAD//wIA/v8DAPv/BQD7/wQA/P8FAPv/BAD+/wEAAQAAAAAA/v8CAP3/BAD7/wUA/P8EAPz/BAD8/wMA/f8BAAEA//8CAP7/BAD7/wQA/P8EAPv/BQD8/wMA/v8CAP//AAABAP3/AgD9/wUA+/8FAPz/BAD8/wQA/P8CAP//AAAAAAAAAgD9/wQA/P8EAPv/BQD7/wQA/f8DAP7/AgD/////AQD+/wQA+/8EAPz/BQD8/wQA/P8DAP3/AgD//wEAAAD//wIA/f8DAP3/BAD7/wQA/P8FAPz/AwD+/wEAAAD//wIA/f8CAP3/BQD7/wYA/P8DAPz/BAD8/wMA//8AAAAA//8DAPz/AwD9/wUA+v8FAPz/BAD8/wMA/v8CAP7///8CAP7/BAD8/wUA+v8FAPv/BQD7/wQA/f8BAAAAAQAAAP//AwD8/wUA+v8FAPv/BAD7/wYA/P8DAP//AAD//wAAAgD9/wQA+/8EAPz/BAD7/wcA/P8CAP3/AwD+/wEAAQD9/wIA/f8FAPz/BQD8/wQA+/8EAPv/AwD//wAAAAD//wIA/f8EAP3/BAD7/wUA+/8EAP3/AwD+/wMA/////wEA/v8CAP3/BAD7/wUA+/8FAPz/BAD9/wEA//8BAAAA/v8DAP3/BAD8/wQA+/8GAPv/AwD9/wMA/f8CAAAAAAABAP7/AwD8/wQA+/8GAPv/BAD8/wQA/f8DAP7/AAAAAP//AwD8/wQA/f8EAPr/BQD7/wUA/P8DAP7/AQAAAAAAAQD+/wMA/P8EAPz/BAD7/wUA/P8EAP3/AwD+/wAAAQD//wEA/f8EAPv/BQD8/wQA+v8FAP3/AwD//wEA/////wIA/v8DAPz/BQD8/wQA+/8EAPz/AwD+/wIA//8AAAEA/v8DAPz/BQD6/wUA+/8FAPz/BAD8/wQA/v8BAAAA//8BAP3/AwD8/wUA+/8FAPz/BQD8/wMA/P8CAAAAAAABAP3/AwD9/wMA/f8FAPv/BQD7/wQA/P8DAP7/AQAAAP//AgD+/wMA/P8FAPr/BQD8/wMA/f8DAP3/AgAAAAAAAQD9/wQA/P8EAP3/BgD4/wUA/P8EAPz/AgD+/wEAAQD//wIA/v8DAPz/BAD7/wUA+/8EAP7/AgD+/wEAAQD+/wIA/v8DAPz/BAD7/wUA/P8FAPv/AwD9/wIA//8AAAEA//8DAP3/AwD8/wQA/P8EAPz/BAD8/wMA/v8CAAAA//8DAP3/AgD8/wQA+/8FAPv/BQD8/wMA/f8DAP7/AAABAP7/AwD8/wQA/P8GAPv/BAD8/wMA/P8DAP7/AgAAAP//AgD9/wQA+/8FAPv/BQD7/wUA/P8EAP3/AgD//wAAAAD+/wMA/f8EAPv/BQD7/wYA+/8EAP3/AgD+/wAAAQD//wIA/v8EAPz/BAD7/wUA+/8EAP3/AgD+/wIAAAD//wEA/v8DAP3/AwD7/wUA/P8FAPv/BAD9/wIA/v8CAAAA/f8CAP7/AwD9/wUA+/8FAPv/BAD8/wQA/f8CAAAA//8BAP7/AwD8/wQA/P8FAPv/BQD7/wQA/P8DAP7/AAABAP7/AwD+/wQA/P8EAPv/BQD7/wQA/P8DAP3/AgAAAAAAAgD9/wMA/P8EAPv/BQD7/wUA/P8EAP7/AgD+/wAAAQD+/wIA/f8DAPz/BgD7/wUA+/8FAPz/AgD+/wEAAAAAAAEA/v8DAPz/BAD7/wUA+/8FAPz/AwD+/wMA/v8AAAEA/f8CAP3/BAD8/wUA/P8FAPv/BAD8/wMA/v8AAAAA//8DAP7/AwD9/wUA+v8FAPv/AwD8/wMA/v8CAAAAAAACAP3/BAD8/wMA+/8FAPv/BAD8/wQA/f8DAP7/AQABAP//AgD9/wMA+/8GAP3/BQD6/wQA/P8DAP3/AgD+////AQD//wMA/P8FAPv/BQD7/wUA/P8DAP3/AgD//wEAAQD//wIA/f8DAPv/BQD6/wUA/P8EAP3/AwD+/wIA/////wIA/f8DAPz/BQD8/wUA+/8FAPv/BAD9/wEA//8BAAAA/v8EAP3/AwD8/wUA+/8FAPv/BAD8/wMA/v8BAAEA//8BAP7/BAD7/wUA+/8FAPv/BQD8/wMA/v8BAP7/AQAAAP3/AwD+/wQA/P8FAPv/BQD7/wQA/f8CAP7/AgD//wAAAgD9/wMA/f8EAPv/BAD8/wUA/P8DAP3/AgD//wAAAAD+/wQA/P8FAPz/BAD7/wQA+/8EAAAA+v8GAAEA+f8IAAMA5P89AKb/ZACt/zEA8//8//j/JQDB/0IA2v/4/y0A1P///z0AoP88ADgAL/88AQf/BfppAVcFhf+S/94AR/8+AEkAYf+rAJj/7/+WAA7/8AAzA2P+t/1OADQAh/9sANX/4v9LAKv/PgDs//H/FQD0//3/GgDo/wsADADs/x0A7f8bAOD/EgDK/wQA3P8bABIAGAAQAAMA+v/1//D/6v/s//P//P8FAAgACAAAAP3/+/8AAAcAAgD3//v/CwAVABYACAD3//X/+//8//n/7v/o/+n/8/8DABAAEAAJAAUACAACAPT/8f/1//n/+v/7////BgAJAAgABwADAAEA/P/w/+j/8f/4/wEADAALAAQAAwABAP/////7////CwANAAkABQD9//7/AgACAAAA/f/2//v/BgAOAA4ADAALAAgAAwD8//v//f/6//L/9f8BAA4ADQAIAAcACQAGAP3/+//z/+7/9v8FAAoACgAHAAYACAAIAAMA/P/y//D//f8GAAgACwANAAgACAADAP///v////j/+f/9////AgAFAAcADAANAAgA///1//X/AAAHAAMAAwAFAAAA/v8CAP//9f/2//7/AgAAAAYACgAPAAsAAgD+/wIA/v/4//P/8//7/wgAEgAOAAgABAD+//X/9f/8/////v8CAAkAAgD8//3/AQADAAQA/P/4//z/BQAMABAADAAAAPr/+//9//7/AwAGAAQA//8BAAEA+//2//n//v8IABAACwD9//r//f/7//7/BQACAAQABwD7//r//v/7//z////8//3/BwAOAAsAAQD1//H/AwARAAsA/f/4//n/AwABAPj/+f//////AwAEAAQAAwD3//X/AQAMAAYAAQAIAAkAAAD8//3/9f/0//r/AgAJABAADQAHAPz/9//y//L/+/8DAAcABgD7//3/CAAFAPn/9/8BAAYACgAMAA0AAQDt/+n/9/8EAAsADgAAAPb//v8AAPH/9P/8////AwALAAkAAwADAPr/9v/z//L/9/8FAAkABwAFAAYABgAAAPX/7v/v//D/9//+/wIABwAPAAgA+//w/+//9P/9//z/9v8EABMADwADAP//9//x//f/BQAEAAAAAgAFAAUABQD//wEABQD///j/9//3/wAACgAIAAYAAwABAAcABgD4//P/9v/6////BAAFAAIA//8AAAIA/f/9//v//v8BAAAAAAAEAAMABAAFAP3/AQAFAPz/9P/8/wcACgACAP3/AwD+//f/+/8DAAAAAgD/////AwAKAAkABQAAAP7/9//3//j//v8AAAYADwAPAAYA+//0//D/8v/8/wMABQAMABIACQD+//v//v8BAAIA/P/4//r//P8DAAkABAAAAP3//v8CAAIA/f///wkABwD///v////7//f/+P/+/wMACgAGAAIACgALAAMA///6/+//8P/9/wYAAAAAAP3/+f/0//T//P8MAA4ABQACAAMABgADAPv/7//o/+3/AQAHAAQABwAIAAUAAwAAAP///P/1//f//f8HAAwADQAHAAUABQACAPz/+f/1/+//9f8BAAsAFAAXAA4ABgD6/+//8v/6/wAABwAGAAEACQAJAAEA///+//j/+f/8/wIABgAHAAgADgAPAAwACAD///H/6P/v//r/BQALABUADwAEAPz/+//2//P/8//z//7/CgAJAAcADAALAAkAAwD4//L/9//8/wIABAAJAA8ADAAEAPz/9//1//r/+f/+/wcACQALAAsAAwABAAMA/P/5//3/+v/8/woACwAIAAYAAgD+/wAA//////7/AQAJAA0ACgAFAPf/7f/4//7//v8EAAkABAAGAAsAAAD2//v/AQD//wIA+v/6/wAACAAQABIAAwD6//X/7//y//z//f/4//z///8HAAkABgD6//H/+v8IAAkABAD+//X/8v/2/wAACQANAAgACAALAAIA6//e/+j//v8IAA0AEAAMAAoAAwD8//T/7P/x//7/AQAHAA8AEAAFAPv/7//u//b/+P/3//z/BwALAAsAAQD2//X/9P/0/wAACgAHAAYACAAFAPr/8P/z//f/9v8BAAUA/v/9/woAEgAMAP3/+v/9//z/8v/x//j///8EAAYACAAGAPz/8v/2/wAAAwAEAAkADAAMAAsABwAGAP//+v/y//D/8//8////BgAHAAEA/f///wUACwAOAAQA/P/8//v/9P/5/wAAAwAKAA0ACQAEAP//+P/4//r/+f/v/+3/8//3//b/+f/+/wEABwALAA0ACgD9//L//P8HAAYABAADAP7/AAD+/wIABwD///3/AAAIAA8ACgD//wMAAAD5////AwACAAYADAAOAAsAAwD///r/+f/1//P/9/8AAAEACwASAA0ACAAGAP3/9v/t/+z///8KAAgAAQACAAQABgADAAIA/v/2//X/AAAIAAkABQACAAQAAQABAAIA///9//r/9v/7////AgAIAAwACgACAPb/7v/2/wAABgAEAAQACAAOAAsACgACAPX/9f/5//r/9v/5/wEABAD+//7/+v/6////AwD//wAABQAFAP//+f/8//7/AAAAAAcABgABAAIACAAFAAMA/v/4//v/BAALAAsABwABAAQABgADAP7//v/9////BgAKAAkABwAAAPr/AQACAAEA/v/+/wQACgALAA4ACQD7//T/9f/7/wMABgAAAAIACAAFAP///v/2//b/AwAIAPz//f8FAAUACgAKAPn/7//2//r//v/7/wAACwAJAAIAAwABAP3//v8EAAQA/v///wYABAD6//f/+P/9/wIAAQD9//v///8DAAYABAAEAAEAAgD//wAAAgD///b/+v8AAAEA/f///wIA+//7/wEAAAABAAYA///8/wAA/P///woAAwD6//3/+f/3//r/AQAGAAwAAwADAAkABgAAAPn/8P/1//7/BAAMAAsAAAAAAAEA+v/2/+//8P/3//n/8//7/wYACAAIAAcAAQD2//L/9v/6//r///8DAAcADAAPAAUA//8CAAYABQD7//H/8P/1//T//f8JAA4ACwAIAPv/+f8CAAsAAwD7//7/BAAKAAwACgAAAPb/9f/4//j//P/9////BQAIAAsADAAGAP3//f/6//b/+P/4//H/+f8FAAsACQD///z/AAABAAAABgD8//H/+f8IAAsADwAMAAIA+P/x/+//9////wIABgAJAAgABQD///v///8BAPv//P8HAAUAAQACAPr/9/8AAAAA/P8EAAIA/P8FAAYA+f/6//j/9P/8/wUAEAARAAUAAQACAPX/+f8HAAwADAAPAAcAAQD3/+//9/8AAPz/BAARABEACwADAP7/+f/1//j/BAANAAoA/P/7//z/9v/4//7/AAACAAkABwAFAPz/9P/1//3/AQADAAYACwAKAPn/8f/8/wEAAAABAAQABAD7//b/AwAGAPf/+/8FAP7/BAALAAQAAQAAAPP/9f/5//f/9v/5//7/BAAHAAYAAgAAAAUABQABAAEABAAAAPn/+f/3//H/8v8AAAYABwAHAAMA+v/8/wQABwD5//b/AQAGAAIABwALAAkAAAD5//j/9P/3/wAAAQD6////AwACAP3/+v/5//7/BgAJAAsABQD9//T/+P8EABAADgAFAPj/9v/+//7/+P/7/wcAEAANAAQAAQD3//L//v8HAAYAAwD///n/9f/4/wgAGAAVAAoAAgD5//D/6f/y/wIADQATABUADAD8//H/6v/w//b/+/8DABMAIQAiABQABQD1/+v/5P/p//P/9P/x//3/EAAWABcAFAAOAAcAAgD8//b/7P/o/+n/7f/9/xAAEwAPAAoABgAFAP7/9v/w//L/AgATABAAEAAQAAMA9f/y//L/7//z//X/+v8CAA0AEQAKAAIA/P/2//r/AAD7//3/AgD+//r/AgD+//j/+P8BAAgADQAGAP7/+/8CAAoABQD8/wAADAAKAAUAAwADAAMAAgD4//L/8f/0//z/AAD9//v////9//v/+v/6//3/AQACAAIABgALAAsABAD///7/AAACAAIAAAAEAAQACgANAAgAAQAAAAcACgAIAAQAAAD9//7//f8BAAoADwANAAYAAgADAP7//P////7/+/8AAAoACAD///z/+v/2//n/AAAHAAoABgD8//v//v8CAP7//v8EAAcACAAEAPv//v8CAPX/8v/6//b/8v/+/wgABgAIAAUAAAD4//X/9f/9//r/+v/+/wIABwADAPv/+v/4//n//P/3//T/+v8CAAYADQAMAAoAAQD2//b//v8BAPr/+P8BAAwACwAGAPj/9P/6////+/8FAAYA///7//n//P8HAAQA+P/4//b//P8GAAUABwALAAIA/f/2//L/AAAKAAUAAwACAAMAAwD8//r/+//7/wMADAACAP3//v8AAAoACgD///v//v8AAAYABwAHAP3/+P/5//n/+v8EAAUABgAIAP7/8v/w//X/AAANAA8AEAAFAPT/6//v//r/CgATABIAEAAKAAIA7f/f/+X/9P8CABAAEwAZABIA/P/v/+7/7//2/wEADAATABAAEAARAAgA+f/w/+r/6v/v//3/DQATAA4ABQAAAP3/////////AAACAAMAAQAAAAIAAgAEAAcABQD+//j/+f/2//j/+/8EAAUABQADAP///f/8////BwAIAAEA/v/9//z//P////3/+//+/wUABAABAAYABwAFAAMA///3//X/9/8AAAYABQAEAAMAAAAGAAQA9f/z//j//v8CAAkABwAFAPn/7f/1/wcADAAQAA4ADAAHAAIA/v/+//v/+f/8////DQATAAsABAABAPP/6v/y/wEACQAGAAYADAAOAAIA+f/1//v/BAD9//P//f8JAAYABAABAPn//f8IAAEA+//4//n//f8GAAcACAAMAAcA9v/v//H/8v/7/wMACQANABIADQAEAP3/9v/s/+z/7v/x//r/BwANAAsAAwD9//v/9//0//P/+v///wEA+//6//z//P8CAAYAAQD9//z/+/8GAAkAAgAEAA8ACgADAAAAAgAFAAIA/v/+//z//v8KAAoACAAKAAMA/P/+/wQAAQD6//3/BwAJAAgACAAJAAcABQD8//v/+//6//z//P/y//P//v8DAAIA/f/7//j/+v/6/wQACgAHAAMAAQD+/wAAAwADAP//9//1//v//f/5//j/+/8AAAEAAQD//wAAAAD9//f/8//2//X/9f/8/wQACAAJAAcABQABAP3/+v/7//j//P8EAAwADQACAPv/AQAHAAEA/P8AAAkABQABAAgABwAAAAYABAD6//r/AwANAA8ACgAHAAEA9v///wQAAwACAAcABgAJAAkAAwD+//v/+/8AAPz//v8MAAwACQAKAAUA/v/9//r/AAAIAAkABwAAAAEABAAAAAAACQAEAAQABgADAAQAAgD+//7/AwAHAAMA/P8DAAMA/f8GAAsAAQD//wYAAgD8//n//P8AAP//AgAJAAMA+v/3//f/9f/z//z/DAAMAAAA///+//f/8//y//X/AwALAA4ACAAGAP//+P/3//z/AgAGAAgAAQD8//7/BAACAP///f/7//f//v/+//b/9/8BAAIABgANAAUA/v/4//H/8/8BAAUAAAD//wQAAgD6//P/8v/5////AwAJAAsAAAD2//f/+P/0//7/CwAOAAsABgACAP//+//4/////v/8//n/+f/9/wUAAwAEAAYAAwD9//j/+v8AAP//9//6//7/BAABAPz//P8AAP3//v///////P/9/wAAAAD///v/AQAGAAUAAAD+//v//v8EAAEA+//5//z/AwAIAAEAAAABAP//9//3//n/+f/5/wQADQAKAAQAAwABAPP/6f/v//7/CgAVABAA///4//r/+//9//3/+v/8/wAABQAEAAIA/P/8/wEABgAGAAYA/P/y//L/+P/4//v/AwADAP3///8BAPz//v8GAAoABAD//wUABgD+//3/BAD8//v/BQAJAAIABwANAAsA///0//H//P8EAAEA/f/9/wAACAALAP3/+v/+//3/9v/3//3/CQAOAAcABAAJAAwACQAEAPv/8//x//X/9f/6/wAACAAKAAsACAADAAEA///+//z/+//8////BQAIAAcACwAKAAEA/P/6//n////9//n/AQAHAAgACAAGAPz/+//9//v/+f/8/wEABgAIAAQABQAFAAsABgD2/+3/9f/9/wcAEwAVAAoA/v/4//f/+f/5//3/+//+/wIABQAKAA4ACQAEAP//+v/1//P/9f/8/wUADwATABEADAD9//H/8P/3//r//P/8/wQADQANAAgAAgABAP///P/3//j//P8BAAYAEQAXABgADwD8/+v/6f/1/wEACgAMAAwACQAFAP3//f/2/+z/9v8FAAgAEgALAPj/9f/z//v/FAARAAEAAwD5//b//v/8////CQADAP3/+//4//z/BwALAAcAAAD7//7//v/6//j//f8BAP///P/4//v////5//b/AAD+//3/BQAIAAcABQD///z//P/5//v/+f/7////AwD8//3/AAACAAYABgD9//j/+//6//3/AQAFAAcACAACAAEAAAD2/+//9P/3/wAACQANABAADQADAPr/9P/y//f/+/8EAAkAAwAAAAIABQACAPv/+//6//X//v8EAAMABAAGAAIAAAD1//P/+//9//n/9/8AAA0ACQAAAAMAAAD4//L/8//6/wMACwARAA4ACAABAPj/9//2//T/+P/9//f/AAAKAAsABgD///z/AQD//wEABgACAP7/AwAJAAcABQAAAP7/AwAEAP//9P/p/+r//P8IAA0ADAAKAAMAAgAHAA4AAwDv/+L/6v/4/woAEgASABAADQALAAQA+f/w//D/8//2//3/BAAMAA0AAgD4//r/AAADAAQACQAEAAIAAQD+/wAADQAJAPz/8f/0//3/CwAQAAgAAgABAAIA/v/6//n///8FAAMABgAMAAYAAAD+//n/+v8AAAYADQAQAAgACgABAPP/8v/6//3/BQAMAA0ABwAEAAIA/f8BAAQA/f8AABEACwD//wAA///+////+v/y//b/BQATAA8ABQADAP3/8f/4/wEAAgAEAAAA9v/6/wsADwAGAPz//P/8//j//P8GAAAA/v8CAAAA+P/5//z/AwAEAP7//f/6//n//v8HAAEA/P/+/wIAAAD//wEAAAD3//H/9v////3//P8DAAUAAgABAP//+v/5//f/8//w/+z/8P/2//j/+//+//z//v///wAAAgAGAAIAAAD/////AwAGAAkABAD9//v/+v/8/wUABAAFAAcAAAD9/wcABwAEAAYA/v/6//z///8FAA4AAgD9/wEABAADAAAAAAAKABQAEQAEAPP/7//6/wQABgAIAAgACQAIAP7/+P/7/wAABgAKAAMAAAAFAP7/9//4//T/+v8DAAgACwALAAMAAwACAP//AAD+//r/+P/0//T/AAADAP3//f8BAP7/AAADAAQAAwACAP7/+//7//3//v8AAAUAAgADAAIAAAAGAAsACAAEAAQA//////3/+//5//3/+/8BAAYACQAIAAsADQAIAAEA+//y//H/9v/8/wAA/////wUACgAPABMADwADAPv/9v/0//b///8MABUAEQAFAPn/9v/1//z/AAAEAAQABwAMAAoAAwD8//f/9v8BAA4ADwANAA0ACgD///L/7f/3/wUADgAMAAMA+/8BAP7/+/8BAAQAAwAHAP//+//8//r/+/8CAP///f8JAAsA/P/2//3//P/6/wEACAABAPj/+/8DAAAA9P/9/wcA///1//b/+f8BAAIAAAABAPv/+/8GAAgAAQAFAAAA9//4//n/9//7//f/9f8AAAgABwAFAP3/+P/4//j//P/8//v//v/6//P/AAAGAPr/+v8DAAEA///9//n//P/6//b///8KAAYA/f/6//v/AQAFAAUA/v/4//n/9//2/wIACQAEAAQAAwD+/wMABwADAP//AQD6//P/9/8AAAoACwAHAAAA/P/0//L/+v8HAAkAAwADAAQAAQD6//T/8f/y//b/AgANABEACwAIAAMA/f/9/wMAAADv/+f/7f/z//X///8IAAgABAAHAAIA/v////n/8//8/woAEAASABEAFQAIAPr//P8KAAgA/P/w//X//v8DAP//+P/1/wEACAAHAAIAAgACAP//AQAHAAkABwABAP3///8KABAADgAIAAIAAgAAAPr/+//+/wIAAQAHAAsABwAAAAAA//8AAPv/8v/8/wQA//8BAAsABwAGAAgABwADAPz/9//1//n///8HAAkABQABAAUABQD///b/9v8AAAsAFAAQAAUA/f/+//z/+P/1//r/CQAIAP3/BgAFAP3//v/9//v//v8AAAQACQD8//7/CAAAAP3/BAD5//X/AAD///j/AwAJAP3//f8HAAMA9f/8/wUACAAGAAUA/P/y//T/AAADAPv/AAAGAAgABwAGAAIA/P/1//T/+P/+/wIABgADAP3/+v/3//j//P8CAAcABwABAP7/+//9//3////7//n/+v8BAAoACQAAAP7////6//3/AgAAAPn/+v/7//z//P/4//r/AgAEAAYACQAFAAMAAwAGAAIA///2//L/9f/6/wIACQAKAAgAAwD9/wAA///9//v/+P/1/wEACAAIAAgACgAGAAEA/f/2//v/+//6////BgAEAAMAAQD///r/9//3/wMACQACAAAABAAHAAcACwAKAAMA+//9//r/9P/1//f/+/8FAA0ACgALAA0ADAAEAAAA+//3//P/+/8DAAgADwANAAkABgABAPf/9v/3//H/7P/w//b/+//+/wkADAACAP3/+//3//7/CQAAAPf/+v8AAAEAAwAAAAMABAAGAAoABQD9//z/BAAFAAUA/f/9/wMABwAGAAgACQADAPv/+//8//n//P8FAAkABgAHAAcAAwACAAQABAADAP///P/7//r//f/9////AwALAAcAAAD3//b/+P/6//z/BQAFAAoADAAIAAMA+//2//f/+/8AAAcAAwD//wQABwAGAP//8//2//n///8RABMABQD+/wYABAADAAYAAAD4//v/AQAHAAsAAQD7/wMABgD4//v/AgACAAAABAAEAAAAAQACAP3/+f/4//3/BAAEAAQAAwD+//z/+v/4//3//v8CAAwACAD8//L/9f/6//r/9/8AAAQABQAEAAcABAABAP7//P/8/wAABQD9//n///8GAAAA+f/4//7/BAAFAAIAAgACAAAAAQD5//T/9v8CAAIA+v/5/wcACQAEAAcABAD5//P/8v/x//P/9P/8/wMAAQAAAAMAAAD+//r/+v8BAAYA///4//z/CAAPAAoAAgD6//r//v/+//f/+P/+/wcABQACAAIA//8AAAAA/v/7//r/9v/4////BAAJABAACgABAPv/+f/2//j/AQACAP/////9//z/DQAMAAAAAgAEAPj/8//5/wEACgAJAAwAFQAXAAgA+f/q/+j/8P8BAA4AFgATAAsAAQD6//f/+f8AAAYACwAMAAgABAADAPf/7//4//3/+v/8/wUADgAPAAgAAgD8//n//P8AAP7/AgAHAAMACAATAAoAAQADAPT/7/8DAA4ABgADAAgABgD7//j/AAD/////AAD7//v/AQD///v/9P/v//f//f/5//r//f8BAAIA/f/9//r/9v/2//b//P8=" },
  k6: { label: "Real case · lightening", who: "Man, 38", dose: "", vcase: 4165, part: 6, name: "Lightening", t0: 5101, scale: 300, n: 7923, q: 0.25, x0: 2,
    bis: [50,50,49,48,51,52,51,51,52,50,50,52,53,56,57,58,59,61,61,60,58,58,59,59,60,58,57,56,55,55,53,53,52,54,55,57,57,56,56,57,59,59,59,61,61,61,61,61,61,61,61,61,61,61,61,61,62,61,62,62,62,62],
    emg: [27,27,27,27,28,27,27,27,27,27,27,27,27,27,26,26,26,26,27,27,27,28,28,27,27,27,27,27,27,27,27,27,27,27,27,28,28,27,27,27,27,27,28,28,27,27,27,27,27,28,28,28,27,27,27,27,27,27,27,27,28,28],
    ce: [1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.6,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.8,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7,1.7],
    d: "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" },
  k7: { label: "Real case · emergence", who: "Man, 38", dose: "", vcase: 4165, part: 7, name: "Emergence", t0: 5227, scale: 300, n: 9472, q: 0.5, x0: -47,
    bis: [58,57,57,60,67,72,73,68,64,64,64,63,62,62,63,62,62,62,61,60,60,61,61,61,61,61,61,61,61,59,58,58,58,59,60,61,61,62,68,76,77,78,78,78,78,78,78,80,81,83,85,85,85,85,85,85,85,85,85,85,85,86,85,84,84,84,84,84,84,84,83,83,82,82],
    emg: [38,40,41,41,39,37,35,34,34,35,36,37,38,38,36,35,34,33,33,33,33,33,32,32,32,32,31,31,32,34,35,39,42,44,44,45,46,45,45,46,49,48,47,47,47,44,45,44,45,44,44,44,45,44,44,42,41,38,38,38,39,40,40,40,39,38,38,37,36,36,38,37,38,39],
    ce: [1.6,1.6,1.6,1.6,1.6,1.6,1.6,1.5,1.4,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.5,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4,1.4],
    d: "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" },
  k8: { label: "Real case · awake again", who: "Man, 38", dose: "", vcase: 4165, part: 8, name: "Awake again", t0: 5436, scale: 300, n: 7936, q: 0.5, x0: -34,
    bis: [89,89,90,89,89,89,90,90,90,89,90,88,88,89,89,90,90,89,87,86,86,87,87,87,87,87,86,86,86,87,88,88,88,88,88,88,88,89,91,91,91,91,92,94,95,95,95,95,94,94,94,94,94,94,94,94,94,92,92,92,91,91],
    emg: [52,52,51,51,51,53,54,55,54,53,51,50,51,51,51,52,53,53,53,55,56,55,54,53,53,53,53,53,54,54,54,54,53,53,53,54,54,53,52,51,50,50,50,50,50,50,50,50,49,49,50,50,51,52,51,51,49,49,48,49,49,50],
    ce: [1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2,1.2],
    d: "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" },
};

/* v32, a real case from start to finish. VitalDB case 4165: a man of 38, chest surgery under propofol and
   remifentanil. `dsa` is his whole-case spectrogram from the second minute of the recording, 548 columns of ten
   seconds by 40 rows of 1 Hz, on the scale the live spectrogram uses (0 to 255 for -8 to 44 dB). `bis` is the
   monitor's own index and `ce` the pump's effect-site estimate of propofol times 40, one figure a column, 255
   where there is none. `levels` are the propofol levels that held within 0.05 for three minutes or more, as
   first column, last column and level. `op` is when surgery began and ended, in seconds of the recording. */
const REAL_CASE = { vcase: 4165, who: "Man, 38", t0: 120, colSecs: 10, cols: 548, bins: 40, op: [1867, 5467], levels: [[53, 74, 4.0], [93, 186, 3.0], [190, 289, 3.5], [306, 422, 3.0], [460, 477, 1.9]],
  bis: "WVlcXl5gX19fX2BgYWFhYWBgYWFhYWFfYGBfX19fXV1dYGFiYmJhX11fYGFhYWBbVUA1MC4vPUNERkZGRUdIRkZIUEtIRkJCPz4/QD48PkNEQ0FAOzc4P0JERUVCRERCRERERENAPT9AQUFAQkJBQkNCQEFBQkI/Pj5BRENBP0BAQD88ODc3OjQzNjY2Ly81NTQ0NjY2NDUyLjQ2ODk3NjI0MCwtLCgpJyUnKCspLjA0NTIuLS0uNDgzMS4sKSgxKyorLzU4NTEsKy4wLysvMi0qLSwrJiooKCYoLigpKisuKSYqJiYuNSsiHiIhJyUgIyMjIiIiHxwjKi0oISEgJCglJCIiIyQmIyEiJCgnJSwoISAmJyYlIiUfHyMkKCYnJiEkJi3/ISIpKCYkKSMmKCwqIyAnJygjJiolJyooJyMgJSsoJSksKSssKCgqMiwsLi8uMS0uJiAkJSYvMTI2NS0pKC0wMS0uLiwwLy8sLikoLS4vMTAuKygrLiosMTAvLTUvKi8yMzE5ODQzMTU5NDQ8PDs2Njg4NDUzLzMtLS4rLS0sMiclKzAsJCUlIyckJyglKColJS4tMDArKisrMS80MzI3PjoyNDM1Ojg5Nzw8PD4+OTg8PDMxNzo2PkA/ODo4NjY3OD9CQj09Pz8+QkE8Mzg6Nzw9Pjw9PzY1OEI9PERRVVRSUVJRUlJRUVFRUlVaWVlYV1peXFtZVVZXWVhZWFs=",
  ce: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJHDhVbH+MlZueoKCgoKCgoKCgoKCgoKCgoKCgoJ+dmpaTj4uHg357enp6eXl5eXl5eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eX2Dh4qLjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyLioiGhIGBgHt6enp6eXl5eXl5eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHd2dHNxb21raWdlY2FgXlxaWVdWVFNRUE9OTEtKSkpJSUlJSUpLTU5PUFBQT09OTU1NTUxMTExMTEtLSkpJSUlJSUlISEhJSUpKSklJSEZGRkVEQ0JBQEA/Pj09PDs7Ojk5ODg3NjY1NTQ0MzIzMjIxMTAwMC8vLy4uLv////8=",
  dsa: "//////jo49HLvLanoZuNiY6DgYR/cXFvcnZmYl5uZmNdWVpfZ1lVYv//////9OLW1M64samelIx8eHqCdHxzdnp4bm93YltlaVdcaWZcXm3///////Po3MvEvLesmJaSipCDg4F9bGVvaXJqZ2FjZmRmY15kZmdt///++PHkysTDsZqYlYuKi4J7eXJyb2RwcW5ybGp2d25weXF0fIV3b///+//y3tLPw7uyqpWflJOOl4t3e4N+e3h5c394e2dla2Rucm1sbGv////67uLa2cm6sbqukp6Yko6Ff4B3dnNnanRrZmxrZVtoXGVfV1Vm//////Xl0s7Nt6aro5uSjIiBfHt3dWpxf31naGJxc2tqenplbm98e////PTp3dDPwbelnpaVfYl9dXx9ZV1qbXBggXx3anN0Y2xxb3Nzd4b////58+fXycm8r6mfnZeDf3x2dHZ2bmhjb2VbXWBfZmJjalJcVlZY////9e/f2MW+sLGdkZGQgHZ1enFsbmtocGRbY1dmX2JbYGdkbG1paf/////////////////////////////////////////////6////////////++3g1My6sa6poJl/gYiNhn+EeYGAfn16hH11eXmCfXaFgIF+/////u7m1czBtK2dmI2OiIKLi4KDfnx6cWh1fWttbWpmZGdiZGtpfP////vp3M7FrK2jmpKPg4F8cHhsZVpqZGBmXFpkV1ZQVVxZUEpUUlL///zo3NHEuaOjmY6KfXp5cmRfXmJdVlpeVV1aTFxaWV9hUlhYS09U////8efbzsK3r6minJKKhIN5bnduZWxnWWVhV1hdV09YV1dSXFhYTv////bl1MW9ra2ck42AfnZ2c25lY2RhX1teUVldUVFYU2BOTltRX1z///n37trVxbCwopSKdXt7XmlsaWNtY2BgS19lWlxRVVZPUlxTVVpP////9Ofcx8W5rqyonKCEjIpzdnZmaGZjbGJiUUtXTFJSVUpCTlJISv///e/h2Mm7vKejm46DgX16dGpqam9jX1lbY1ZbWVZTTExSS0tUVVn///zs5trSvLKwsKGdioeEinZ7dHNlbmxhX1pbWVlXT01ZVlhSUVFS///48uXUzMqzqaeflIyEen1zbHVscHdkY2xgXVVoaWJ2cVBoWlJVb//////v6dzWyryzrrCfkpaUgn+Ce3dza3VwaFxZWWFoXk5ZWV5UTVj///nt2Mm/t6eZj4B+fG1uY11oZWllYVteXV1XX1hWXVlZZFpORkhK//////Hj3MvDv62nnpeVjIJ9f3NwcWZaX2lbX1hZXlZaW2FpWFtYSf/98+bRwbGupZSHf31xcmReXlxXW1xbW1VcW1hUUEhESVRWT0k4SEX////36NDAsqyio5WPhoJ8e3h2cmdpWFddXltcYWZiVkpMWlZiZl1g/////+7j3snDtaSmkZKAgnp0cWVeZGxiX2ZfSlZRU1hNSFRUTlJHT/////377+7j4Nvf3t3ZzsbBy8/OxLi2vMPBurGvr6yqp6aelpOdo6f///z76+HYzcS5saucl5eIh315cWNoZ2VhYGVUVFZVTkVQWFVIUVJT////++ve0cm5sKeal45+fHxteG1qaGVvZF1kWGBfYWNeXF5aS1VQVv///+/n2sS8s6Cbm45/iIB4dGVmal5ZVmNfW15hZGBYX1dYUlRXZln////25tjOvLqmnp2Ug4F/cXB0dWNmaV5lW2FiX19UU1VcWVdcXFBK/////vHk28q9p6Wqm46Ih4CAgHVwdmp0bm5kd3FnZWprcHZsZ2ZqbP////3s39TEvbOro5iQjIGEgnpxaXZzd3FuYVtZY3VrYGxrZW1sZFz////s283Dt6KhkYeBgHdreXFzdGdpbnZubmtramRxdXRsaHdzcGdn/////Ozd1cnCsaSTk4aAfGpkZ2dnZmNnWVdeZWZmVGpjW2NfZWBhX/////z56+Tax8a4rKiej4SDg3x4enVyam1pbGtdYF5scnNta2FsZWT////87ejc0sK8saeelIyIhn9ya2psY2RkamNbaHNmYF5fXGNsY1Zh///////w4+DVvrexrJ+RjnyCfHBgbHFdYWhlZ2JnZFxVYGVcYltZYP//////7djUzcKrmpiOhYuFbn12d2dqfHhud3NqZ2haUk1ecnN0Zmj///v07+HMxL61qo2Oi393d3p1bWVmbWJjW1lhXVZYVFtbWE5dXl5O////7fDmz8fAwrajhYN5b3Bsb3JyXmJob3Nncm5sZWRrbG1qdnd2b////O/P0La9tbGqmIaGcmJqaG1sb2hqcHZvZmdsc3B0bXRqZWZlZGz///nw5tm5sru0mo+RjIh0fnd7cG9iZltjaGNeZGBjX2BdZGJcXV9s5MK4oZydmpygqq2Dc2djbGZse354aGpqZWhoY2poX29sbGxnbmppbOrWybGVnJScusGlgnZxZ2tqcHdxbmpraF5icGlfZG9xcGlhYF9eV17/7cOpn5+npqmdqKqal5CNiZGYlZOQkJCJl5eSlZOAenNra3hmYV1g3dnVwL/i5qCyrLKzrqienpeQhpWPgIaJhHaAfnhucmpkX1pTTU5STfXm1MzI2+Ktqqavraiim5+Vl5ONgYCKfHVzeHBlYmVZV1ROTUxMRTf13NrNyeDUqKqrr6irq5uGj5KXlo+Ih4J7enpzbmdjXVJbXVVLQT8+8vLqz8rLz6WsrKyopKajjpaSlomBf31qgHlqYldWU1hKSEtUPkQ7OOnoy7e2w8qorKShp62opI2Qm5qOjIaFiHZ5cWRhYGdYVk9IQEBEQj/a1b+lr7O5lp+ppq2msKCOlZqbkYOBgXpxcG9oYGNdZ1JWVEhDQkg+5dXDop65up2do56rsLOjmIyZmpqUg4d0fXl+c2FdYl9SUldNQkRGUODKsaOdrq2in6ixt7GrpZyfk5WNiJGBiIV1bGZdXV5jUFRSUVFNRUjg1bCok6CsnKKqq6ysp6CboKOVmJWNiYt1goF+eXJhXWBUUE5VU1tX2M21oJKjsZueoKetrqugnpSVk5qOi46Kf3lra3NzblRSVVVPVVlHP/////////////Xs29zd1MzU1MnU0s7PzMbExLi1uq2ps7CosK+nra3TtZmJhYKRjIeUmJKmraekqqinq6yusLi4ubu+wMPGyMrMzs7Q0tTWxsOsl4eImpSVn56eqbGioJ6Pm4+Pko+HfoODgHx1aWZnXV9TT1RaYN3HppWXnZ6SmZiWpKSpp6GPo5qTjIqNio2Jf21lc3NlaGZoYF1SVVDGu6iWipCako6Zl6Oyo6CjnpSMk46DhoeGdXhvZ2lhYVhZWVhXV0lM////793h18jCwcW0v7+2qaimpKKinJ6RkI+NjYaCgn1+gHhzd3Fxbv/////////77/nx3ePj2drc1c3Ny8fCvry9u6+ytK6xrbGtr6qpraf/2r+zp5iYkJeXlZKNnYyTkJiYl5aFiZmMlot0enx3bnF0bmhicGxk+c2wk5e5yZ6Sn6uys6ypnZydnpiTi5CMfnByfm9ja2xaXFVPT1BQSOjGppyWorqZj5iYraujnpyfnJKVko2Hh4eRh3R3dG1uaG5jUVxeWVrjzsG0t8rQpquxsLK8r66hm6Sgm5KVj5B9eHV5eHR9enVwZ1xeVFhU5smzlZaptZ2Wna25sa+gn6KakpmQkJGJent+bWJmX2NeUVFRUUZETtjUx76zuLuzrq21ubyyrKSfm5yZko+Sh3p1eW9scHNmYVZbWVdQSkLi48qpp7nAr6Kstby5qZmdlJaUiYuBhHl5eHt1bWVmY19nbFtNUkk98uPBqaCstqqrqaK3tbWmnJ+cjYyTlJV/dHBlZGpfZlpRX1FRSUNMTOnjysKwxcOfnqSowLeppZ+alpuPjYt+eXJ8cGpuZWNXWlRCSExFQ0T/+9Wsoba2mZejtLa8p6Ggop2VioeDg3pzcmhsbGpjV15XSUtLRUtG9trGs6vGxKuwsMHCxLWuqZWhoI+RioaCg4B3fHZwbmhtX1BMSkE5Q/Ljyq+ivLaaqam9va2vo5GPg4uMiod8fHRvYFxiX1tfS0ZJWE1DPjzd27+jjqqwmqqpvsCvop+dmp6Uk45+hIh/dGxkXWZiYFlYV1ZRTkdF/ui/qaGstqKbo6G+v6yen5+joZuSkpuLhYmIh318emBdYVVcXVtXWd7ItKaUmKOalZ+luLilqpqZlJaUlYyRno2JfXdyc29uZGldVU1UVEv////659vVy767vMS/saqspJidlJegk5aLh4qNiId9b3BtY1VUVF1d/ujDsKaRmp+itbe/tbelmZOSjYmOkIN8eXlscWVfWV9bVFBQTT46PuDNsJ6cpqSen5u6vrS2pqilppSemIOEgYNsa3FnWWNfVV1aW0tHTED348nBoqitqKynrrrAubCknZGMgZSIbX9waGVnV2BZVVZRV1FERUc//9/Huai4xrCgpLGzuaSgnZ6gjoSHhoGLenNqYFRYT1hNSVROSUNARP//6eTSz9e8zLm8vL6/t5+ZpaOgn52Vo5KejJ2JkYOMk4GGiIF5gHf/zrSotKyunZ6iobm/u6WcnqGUjJKOh3p8eW9oY2ReWFVWUExPT0lH182rnpipvq2Yq62usaikm5OTjY+UhICIhH1pa2xiWFFTX15NUUY6Qd3RtqarmbitmaKhwMO6p5aPlpiKlZWSio+Ff3p6fHRnbWlgZWBgV1nVz7eeiZSikZadoaqysKCempGQj36Ri4J7fXV4bmVcX1ZeWlBVZWFG88S3p6KuwLGeq7O5r7GnoqWXmZeJkZ2Th4mEfXpvaWBlbmxiW1VVVOLQrZuQpbaYnJ6Wqa6rmpaUlJmYgHp8goN7dXhrWGFkal9eT0tER0HozLWklqu2mpuYqrGzp52lmJWRjYyLiYaLjnFxcGxhYGpcUlNOVUJA59G6oqGurZuSoZuusZ+en5CWlI+QiJWLhnx6a2pobGtZVVtTUFBORefYrZ2UmKaXnaGssrqoqZ+ZjpOVh36JiXyIfHV5cF5ZWVNJT0lIRDzhxq6RiI+am5Wnr7K+s6CTkY6QkZSTjIOOgoJ4ZW1pZGBdVllSVlNJyL6gmZOjrpKhqLSwu7+popiTk5STgYmOhXl+d3J3a15jZ19YT1FRTO/btJ+UnJOTn5yjpLG3qKGbnJWOk4eNhH54d29rdG5mY15gX1JNRULj2bKimp2kmpueprm0qqqmoImSiYGOfX14dXBqcHB3dGNkXlxPRUhO18OupJaZlaSoqaK0x8Svp6aPkpqejYeVg4mHc3FxcW9jX1liWktLTP3hs6GZmpqcoqqtuL2umJqTj4yPk5J+dm56bGhuZl5YYl5NTkpNQz/k38y8qK21rqmuo7THsp+YloyLloiFgoCHk5GRj46HemheZ2t0fYOD6+K+r6atpaKsq6u1rK2ployCi5aCfH2AfGlmbGpfbGFXW11UUkZBOunSsKOVoJmgrK62vbqen5WZnIuRio2Df3FycG1iXlxVVUNKTUpCPj/v2q2jjKWllpmiprG1sqyalI+QlYqMiH10d21raG9mZ19gUExMRUZC3MOunJaUn6Kjpa6+w6momqCYl5KEkISBgoB+dWRvaWRXU0pKT0hKPdfJwKqdlpmfmqSusrq1tqWUlI2KmY+JgHlye3ZybWddYmBPSVVHSEj03sm/s6izrqOytL24vKybmJeLko+DgYR8fXp6a2tlZmBeVVJSTFJK//fh2cO5vrWvu8bDxry3saSkl4yfl4F+gY2AcoRvhX6DjYCIgXeAeP/499u7xMisp7Wxvb61npqalIqJiIqEiIRtdGxqYWhYWFNQT0xMQz7lzrqpoZuUlZ6kqrnFzLqXoZiQjZeVjYuMgn9vZ2NhWV5kWEpJUUtG/+TGs6euxqiZmaa2sbCqmJSUo5qEkYmEf3t/cG1lW11iYmFrVVVUVf/549THuMK3rra8t8GsqK+wq6SbpaajoKmcj5SJl5WSkIuJi4+Bg3750bu2oLKwnqGeq8LGrJeSk5GLe4WGfHZ2dGJlZFhZW1RRUk1OSz895dXFtq+3uaCcparBvayim5CIjYyKh4iIenVpbnFrZFhhU0hUTUJCRdq/pZeIjZeXhpSqt8CwqqCempqRjYyKiYKHgm9lbmlcYFFNUUlLSVDr4sCvnqOcmZebqbC0pZqclpeSj4WFg4OAdWtscmhmZF9UVE5HUE1I/d24tqmnq5ynu7m2saainZ6QjomKhIV5b3NxaGJhZ1hST0VISEdDQ//1yLmjqKSipaWrtLCspZ6hnJaZk46OhXqCgHNuamdwbGRsWFZRSU3/8OTd29zZz9LPx8rBw8C9vLm0srGwrqusqKWno6KjoJydnJuamZeY6tvMq6e6yrWrqa26wKycpaWfoIuLjpGWk5OGd3WCh5CNiX5yaHiEi9TIsp6Poq2koKaerb+qpqelqJWWlZqYiY2Ki3hua2plXVRHUVhHOUf///vp1MrOvsTKurnBura7s7K0rq+imKCgpKCWi4p/h4qBgXdqa2V3//vlzMm5ub2uvK+6rbanoaWfj5KTkIqAgX53dG12e2lmWWBcYmlpYOzRu6KklKKloaeuuMjHqqKZl4+FhomNjI2KhXtuaGhjXlVVWlNLSEPd27mukpqqpqenq7/FvrWck5mZl4iLkYR9d3dwaWVzaGFfWk9NTEdE8N+zoaChpaGhsKa0xrynoaGho5KGjoeEg4WHfHFwbGpqZGFWVllRTvLft62lqaSip6q+xsWxpqKbkpSPiIaHg3N7gHh4alllcXNqZWFdWWP12cGtp52fqquotcLBvrWmmJKQjYyIhX97eG5iY2NYXFRYUUZFQ0NF9tXErJ+dnZmTpre8vLKsm5mHiYuBf311dG9jYmVcVU5JSlBARElHN+zZuqqloKapq6K+xMK/r5SNkZKBjIN8fGtqZmZjZllWRktLR0VHQDv24bmmoZyYoqOousnBqp6TjouWhXp2bGlsYGRiZVNRUUlBOTVCQkA02tKqoZquraKgobTLybCinJaJhIiJhXZzcmVYXFVeXFRMREpDP0I3PPfgtrKem5ufoayyvci2qpmik4eEhXx8gHxzaGlfWFJQT0tWVE9IQDnw0rOkmqe0oZqlssTTw8OXlJGGh4aFhX1tbGVnZVtaVVVTTE1ERD099ui3qqGVm56Xl6yzxrujnZOQi4CChXR5b25oXFdgWk1QU1Q8MDJAOP/mrpuRoaabnaeyxb6zrZ2cjYeBc3l2cWloaltcX1hSR0VAQkQ6NS3z4MGpqJ6foZybrcLEvqiVhYF+fH6EeHl0YFVaUlBXW0hLRUxIQDQ3/Nu0raGkppmdnqy5vq6soJiUjIV7cG1pam5pYVlXV1JBRkJGOzw8Rv3kuqmlpaykoqq10My2nY6OkI6FfXFzaHBlWFpaU0pOSUE4QkA4Li/w3r6zq5ijoKCtt8KysZyRkIyDfol6cWpmX2RTUEZVTktQQjs4Pjks8OS+pKGkoZSnp7vKu7CjnYWAh4R+cnNxaVxcWFlZVUtFSkM4QUU4N+XUt5+kn6Cgpq23w8XBqZWQjoSEhHR2c3R2b2hdUk9PSENGNzI4MzDm5L+vs6ebkaCkv8nEuKyfk39+e3t8d3pxYlhdXVFRVFJJTUlGOS8y69i2mZifm5+jpbnBuq6ToJOMgIF8gHRga1pdWlVWUE1GMDM8OUM5Lv/ftKqmlZ2jo6m9vru8qJyOjYuEfnh3bHFrY1pTVFBKQkZBOTg3MDjs376dl6Onn6KgsMnLvqybkH2Kf3R6dm9paWRfYFtJUUlDQD1CPkEw+da4maGalpahscTEtLWmkISCgnqHg3VoaGRnYlZWTEY+TENCPjcxKvHdyrSjnKOnpa2yuce2pJKGiId9eXNqeWxpZ19gXVhTSkhGSD06Pzbs17aqlZeVmaGrsLvJu6KXkYOAdXFwZV5cYFdUV1dLRkxBN0A9LzA85d3DppaXmZ+osbDMxbCmkYqEeXVpeHFoZGdlXlVRR09USTs9PTg6LunWv7qimZ+nqLLBysG5o4uMgIF6fHhoaWtgV09RTkY6NDotMTUtMib55LSmpZucmaWmt8u2paCUf3d0dHtvZWdoWFdbV1BCQkZKRD02NjYm58+5sZ6RhY6fqrbKurKglIWHeXtvcG9sZGVgWVZRUEpARUhFODM6M/jaxbKonp6kmqu3v7asmIqCfYF3dW9vbmNqX1paUUdIQzlBQz8tKCnb07Oko6CjoqSfvsS7ua+PhYSBeG90aWtrX2ReUE9QPD04PD83Oj0o1tC4rauiqKOmnrrJsayaiIWCcmx0aWFlZFVTUl9LRUtJPTA/ODY6Ku7Kr6KUmJGIjaK1xrilmI6Hf3h4c2ZuY11aYlBHRkM5PTo+PD03MCbX0rWam52UlqOivsa7sJyShISEd29yZmFbXF9eTktKPzdDRkA4Kywp//C+qJifnZ2UqLi0qpucj4B5cnVvYGdnZldXUkdDQkhCQjA1Nz01MO7WuKGZkZCVj5qkvMCpooqEenV2a29pX2RiVlFJUUxLPUA1O0E3KB3w5L6rq52WpaGor7SvrZmUjIeHhnxtd2ViY2VVUVdUSk9MUElNTUk79OrKwKmYoZ+dssC0q6WViIt9fnl2amVhXGhiVVJFP0VAPTo7MCslJf/qt6GinJyZk6vBt7KliIJ0fHh7e3NsX2RgT05HTkw/QT0xJjgtLyb317ywrKign5mdr7illoiAfXp4cG5hZWVZTE5ESUlANjoxNS4wKiwg8uPAtK6sp5qdprG9tp+NgYKBd3JramhlZFxWUUpCPUM4MikfKDAnIf3gt66npKapm6G5xbifi46GgXZ3Z3B0YlRVTllVR0o3PzYwMC0rJh7/5b+noqWknpaeq7Whio2PjnVtanR5alpZVkpPRzo+Ozw3NDswHyce/+29sqKTkZejqLe1o5mXjoKAenNobW1kZlleWVBNSEQ5MzYsOjosJPzjubKdmZegmqW6uKaklIeBgHN3fXFocGVVXFhJSElKRUA5MS8xICr84KmjnZidoJqcvcGnmImCentzbGtnb11LU1BLT0xRNThFKy4rLyMj/tqrmJaPlJuZoq+2o4+HgH2Db3FxamliW1hNVlBERENGODdBNjUmIf/rsKeVlpqWlaOstaKRiIJ9gXZmd3JpYFhRVEZKRDs1PTgyMCwtMCP44LSnlZqWlqyqsL+nkouBgYB2fHZzYmZkT0ZERklJQTg9Ni8xNS0h6tywnZmampebq7u3opCHeIF+fXRxaGRhXFhMSEpBQEBCPj4wJiIkIOnQuqafoZiamKKxtKqUiIh8eHBsa2poWk5fUUhIREM7QjwzMCMqLyn34LWrmJCOkpaQvLaimY2GkIN7b3ZyfWlbXVdUUU9SRkBGODtBOiMq7969mZORh4+SlqyxpZd8eXl8dnJpampbUlJIRUZKQT5FPzsqNikwKOrhwqSjl5+jo660uaSGh3ZybnpwbWRnaltZWFFQVEVAQDYwMTIrKSrt0rKni4uSjZOhs6qRjYF1e3RucWxwa1hcXVhRU1NOPUFFRzw5MDEx8P////////////z+/fv8+/Lz9e7i5+fm7N7i3OTh4Nbc2+DT19fY1+jd5OLk6dPXvtHb2djV0tDS2dLh49nOxtHNzNjc1MvF0MDFztne0cjv47+ioKmelpaYqrWploiEeIN0a3hoYVtiZVdUT0xHRUA8OzEwNSoo//XFrZSYnZ6oraewpZuShn57cXB5bmVmXV5UV1hNQ0ZKPjMtMTo1PvbgwayWlJSbm6Kws6yek42KiHtxbnFsYFtkYU9UVVJLR0U6QUNDQED947qbj5qinqeqtb20pZCOgYZ9d3NscW1wZl9VV1dTSE5NUz1BREUu/ei4oaOYlZGXoaesn5WLhH56f3Nzc2dcTllVWlRHR0lESkVARDY0NfHeuaGbnpeSnJ2yuaCOgHt8cnZyc2VoXVFNUE5UTUhAOjktPDUzNCj/7L+no5SalI+ZqbarlYmFf3x0cnVybV1dWWNZVUtLS0dSS0tIQks+/+y6oJmglpiao62xpIyDfYKCdHR1bWhhW2BeW1NNT0hCQUU9Qi87Of/ltauajJyVmp+jo5WRiYl8anN2aWRgW11cUVFFSFFMRUA+Pjo6NCv/6rKan5+XnZaru7allYx7eIR4bnBwYVlgV09UVE9RTkhCRzgxMjgq++Gum5OSko6hpLC9sp2UjIiLgnpzcX1oV3BoUk9JSlA6QjsuPjs/OvnfuJ2Voo6FkJqltaeek4h6dGt3cnFsbGlmUlFUSk5IS0Y3OEQwKyf/772lj4+Zmp2doqifho2Gdm5wbWRpYWNhVFZTQkNDQT0wNDMpKDYv8Nuzq5qNk5aepK60pqGKd3tzcHNra2hoYl1dV1BLVEtGST0vNTMuNP/otJiRip6Vhp+xuLesmIFze3l7fGllZ2FeVlNPS09ISkhMQjA2Ni3/6sKwoaKgpZyXrLesmYuEfIB6cHFrZ2FhWExTTk5ISko5QD1BODw98N+wmZCSoI+SobC4rJSCh4F1f3Z7cGNfX2JcTVRVUE5HPzk7O0A5NP/xvaaco5aWnJqpt6GMio2Be3puYnBwZWJiVVZKSkdFRkU3Oz04MDD96ryinZKToJmiq8G6po6GeHNvfGhqYmRkXFtRT05HS0A1NjgzKTQx7OnEsqWZnqGXoLTEwK+bjYF8d3Vtb3dpZmRoXlhUSztBRkRALzAlKPXnwrisnJifnKW1vLismoOEf3JygHd0a25tamZcTVJWVUpITD8+Si//5LSel5WcmaKhsbSynot6cXB7dm1rZV5iXVlQVFZKL0g9Ozg9Lyga/+Szrpqgj46Ro7OypZOJhX14gHd6d2tbYlhLVVlIQUY2Nj4/PS42Lf/swZ+YmJiXo6qtt6CWhoV7fXh8eHFsW2dXUkxLVU5CPjQ6Nyo1Myr/3bailJOTlZOcp7Sumoxydn94Zmp4cWFbWVdVVEhFRkU+ODstLjAp9ty0pZ6Xm6CdnrKxppqEgH5yaG5mZ2tuYUtTSUhNRzs8RD07MzA0Mf/uuJaWkomYm5+vq52Tf3h3eHJzb2hsZlZZXlVBSktIPz1JQzgzLiX+4rukl5eamZSiq7mbkYqEdXlydGdpYmhcTVJMQUpMSUVANj0+QDsu/OG+sKeWkpSQmqm7rJmLh3l7cXZwcWFmaWRXU0lQSUhQSEM8PTI5MPnmuaaik5Wenam7vrWpool6eHJmbnFpaGhmYFVVTUtVRz8+NTkzNTP/8b+rl5WUmpictr+yppN2hYBvdGtvYmxmXFpVUEtQR1VUTjs7Nz81/+a2mpOQnJukobW+qpONh4WEgoB/b11eWVVWXFRTS0RGREI+NiosL/7kvKeYlZuZpKestaSVgXCAfn11b2hkaWJgXFFRTEA9Qzk9RDc6LC7/7cG3p5qcnKGgr8K8m5KFgH19fnpzdmhmW1hNSlNTSEA4NjA1NTU0/+m0n5aanZKRl5e2s5qHeH55cnR1bGtraFVeVkpDTUdGUEU5QEQ2K//tq6egm5ial5itppSLiH55d394cGJsZGNhU09STE85LEE1MzM3JSj/5Lukl5qLgIyZr7Gmi3hseHpramNrZl5aW1ZPVE5KSU1QPjgtOjox/+O0oZKRk4WYnqWhkZKHfm92f2ppaWBhYlpQVFlCR01CQT89SEc+QP/mvqCPlYyJk4qZqZeEf317dm10cWZmbGFeWklQT0lNPkFJQzY4Njbu57ujl5iSnqCfsLahmXyAd3t5b3FuZF9hXEtPT0xKR0E2OT48MzYx/++3oaGcmZWak6uvm4uFcnhtcm1nbGRrZ1xUT0xFSE5IST1CNjw0NP7fuJudlZ2dnZ6tsqmbiH5+gHR4dG9nYlxTTlJUUVBMPTo0SElDOTH/88CenKOenKCcqaqtnoh+g3h2eXBta2RoY1xhWlVERUtJPTxNTD03/+zDpZiknJOaoKqtnY2NfW57dG5zcWhhYV1gXFtJQU9KQkdGP0g7L//nxaadn5aYm5eatqCNgIF+eYR4dG1sZWVhVkdOTENIRj9DSjYvJSn/7L2nmo2Ql5SQrLKjlYx8coBwc29pZmJaYFdMUU9FQkFCRT00LSwr/+O0pJKSkoqfqrGqnZJ/hXp3enxqbm5lWVVZUUtKRENAQUA6NTUvKv/qs5ydiZCTlpaut5+LgXt4fXxmYWhpZ11UUk5PWlRIUklCPkA6ODT/6cOvmZGXmJWWo6KZi4B/eX9sanRxX1dYWltUUFpOSUU8OkhAKik4/+i/oZyZlJaXqK6pp5GLem9xfHx1fGthYVRaUkRKSjRCPj82MzcwNf/vv6+TkqKcoJWZrKyRh36HgWZvfHFnXFtcXFVNQUA/Qkc7OzMwJi7/9cOvqZyXlJCWpqqahoSGhYVzdYV4aWtnYVtRVlJRTj07Njc7LjUp/+S0q6ibh5qVnqy2tZ6Shn6Bem9zZm9kXVpZVFNNVEtLSTMsMDg6Kv/zuaualpKQmJ+ls56RinZugoN0cXRmaGZrXlheVUpHQEBDQEFGNzT/9L+ynZCTlJ6eqK6nlIN5fXt1bnVybV9eZFhQT1VXVUc8Pzs9LSQw/++/ppqjkZ2Qkqmpo4eEenx5c3JyZmRqamZbVl5YXE1JPz9CQz5COf/yv7Klmpiak5ysrqiWjoCFdm5tc2tlaF9XVlNHRERFQkc9MSw0KTD/4LOnooyTmJ2esKmom4p/cnR0bmpvbWFYZl5TVU1OPEFXTz9CNzY1//G/sKOdlJiapKuon5KKgXx5fnhxaVlpXWJeWVNSUz49QDI0PjgtKv/08/Hv7ejn5OHd29nW1NDPy8jFxMHAvry7uLazs7Gwrq2sq6qpqKb/7tba2tDJwrPC09fY0sq7rr3J0dPQxreqtsXNz83EtKWuvsjLycGx/+ysoJKUk5ueo6+yppKDdHh3eHZwc3hzb2ZcV0tWWUtPSDw/QUpBNf/ms6CYl6CkkJ6kr56JfXtzeIVwcmBqZWBlX1FIRkJIS0I9PjYuKyv/88Ohl4yNjJupnpyXhnt6d3dsaWxjZmlbYVVYWEtPQk9HQjY1MzM0//C0o52kkY+On6Gml5GFgYN4c3NkYGJiXGdXV0xQTU5ATEYyQDkzMv/xtKCbnYySl6ukoZ2SjIaCg3lwbnZrXWRnZ1RJTE1CRUhHQjg4Jx//4sCloaObl5OWo62aiYZ8d2dqc2pweWNiUFFaXlROVlBEQkNDPzY4/+O3o6Cbn46Vm6yxqp2IgYJ5dWttbGtfYmZYVFZOS1BKTUdEO0c+PfzlvKqinKGamaexspqQdHltbnRwbXJuaFxRT1RTU0xBQzw2Mi0yKy/66L+moJ+Zl5qjqLGml46ThHp3dHZtV2FlWVZTT05NR0hHOTc1LSYt/+27nYiak5Kcna+ooY+JhIZ5d3NuY2RdW1BTUlhZTkRKPztCQDUvMP/vtKKVmI+SlaCmq5qXhoJ1d3eAaWZwbFhRUlFPUlM7OzlFMzExKSn068m5oZ6al5icqLGokoOAfHl2bGhlbGxeUFNKTFBIQzo8Pz46MzUx/+DBrJCQhpKRl6aoj4uBcndvbHB2ZGdrWFlVS05STkZEND4+Nzw+Of/owKGWk5SVi5WzsKGZgn96fGtvd2xmYFdfT1JZUEdRPis3RkYqOzn/3bqhm52qoJWeqa6kgIFxZ2Z0dWtiWlteXFJQUkREQj48PkI9MzEs/+a6o5OSkY2XmKiwnY6MhX13aW5yaWlpZ2NUU0ZASU0+ODlAQkErKP/uu5uakpWXnZqloo+Ignd6cHhzbGxpaFZWUU9TSkdCSUM/TE9ENi//6bigmZ6aiYuYq6GVjoGEgnhucXFraGxoW1tSV1VPQkFBRTk1NTkt//C0paWZmZKOm7OpjIN+f396c25xb2tlWltXUkpJTVFNS01COTg5MP/wuKGWio6PkpijqqGBfoSLd3qAdGV0bmReUk9TVU1ORkk7MDUoJDD/5r+nl46bo6GcpqyknoqEf3Jtem5mcmRfWlRLQ0tNPDM9NTk0MzQr//O+ppWIjZueqayjkol+enp+gHVwbV1uWl5XQUVNXVRHQ0dFP0I/MP/rv6GSlJaVlZ2oq6KKgHV5cnVxeXBoZGVXWlJKUUpERElKNjI1LDb/7byhnpuckZ+or62aioV+dHFzc3ZwaWxeXFdUWEtJU0lCNTY9Mykp/+i9pJ2dnZuYoa6rp5CIgHd0eX51bnBrY2heW1JPUkY4PDxESkA4L//vwJ6ckqKroZ6tqIyDiHN9fHBqbGlqXGBpVElOU1RGO0A4PUE+MC7/9cGjl5+anJujo66ijn93fHpyc3VsaGtqZFdZUFFSTUxLTTMtMTIr//XOtp+Zk5SRnKKplIx8cm9tcXRwYWxjXlhQUkZOS0tBP0g4Qjo0Nv/ktaKTiZaYlJumr6CCfnh+fXRuamllXmNhYk1KRkhFRks+Pjo1KS3/6sGXiJmalp6YnbKmkH+GfXRzdXFqZWhpZFtVU1VORUtFRUJEMzIr/+y+oJualo6PoKGhnJOJiHl4enJvd2pgW1tYUUpHSUVFOTI9Ojw6K//ftq2qlpuWkqKtpZ2Tg3+IfG51cG9yZV5WVVBMS0lIPTxDODQtLjL/78OqjZaIe4afqaigjoOFfmxpZ2tmZ2NhV1FQUVBQSklCQkEyMi4z/OKxmZSOmIyan62klJJ3c3Bxamp2dW9fSk5aUlZERUFFOEBGRTwyQf/ss5+ZmpOcnZytrqmMh36CfXhzcmlZW1ZXWVZOQ0BHRU4+PzoqLTD/6ryin52WkJKepq6un4+JfIB9fHxsb2dgWF5cWE9MSExOR0E3PDsz/9a8n5uVkpKamLC0on59fXpydXN5cGFiaGBjU1BWTUpGQ0VEPz4yJ//rurKekJagl6eyq5iRgHpzeXSBcmZfYmVoXUtbXlFDMjM6Oj04OzL/8rickpSRj52drqmXi314dXNva2hnZl1XWVZZW0tSV0E1OTYzLzcv/+jDrJaWlI2Sl6u0qpKOg3WAbW5scGtsXGNiYFtTVUtFSEs+NDI1Nf/yu6iel5WQmJ+mrKSPi4Bmd3hwY2twZWNaWk5HQ05KPzU5PjkyODP/77ejn4+LjZ2doqKmk4d5f3NzdmtrbWFhYV1PUVFNVFZINjc7MjY3/+u9nZGTkZigoaSkkpCBd3ByeHV9b2tjYVpTTVhYSlBCOzM7RkI3M//tu6qblIqLlJqerJ2Mf3Z/g3Nza2ZpX1ZUWVpdUk1DQUU5LzM7MSj/67OqnJiVkpqlrq+oi4V9hHh1Z3B4YWVkXWliXlhMUU9EMjMwPTo5//O7qaSZj5GdorGqmId5gnqCgXNfXGBhWE9QSklJSlZMRUs5Mz01O//itaGXj5uXlJOur52Sg4x9c3h9aGlnamVkVllRTUxORUA2QTw4Lyn14qqgk4uKlqWst7GZhoCDgHxyenNpaGFfWVBQSldSQzoxLTc6Ojk0/+3DrZ2XkpCfkaClpZyYhXdxeXB2cGleW2RbUVNSRU9GR1ZUTT5ERPvNo5qEe3p9gZSbm4NtYFFWZl1jXVdYSlBNQlM/PzY+OC8tFhMfFxsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/9S0lYeEhnt4iI+Ug19nZWZnXVNYXlxRV05SP0NGSEk9NjIgLDooLf/1ybOglo+Sj5qcpZt7cXV4dWpuamVlX19fXFtKTk1ERT1CODA9MS7/5ruolZ6dnZqur7CRi4OBd3hzcGxrbWhhWkhVTVBOQ0E+NzU+NjQz/+W3pZGRlZWXn6qvnn95gnZ7cWdxb2JbW1FVTFRUUk1QRUI9MC05O//vuKWXmZCQjJqnppOOjHl2c2xwdmVlYltbVVNYTUJFR0VCPTYtLyn/5qmQkY+NkJyjr7Clf313eWpvZGBmbGBaWlBXUU9GVVtFNzs9LyYr//O1n46Vl5aej6ehioR2dnh5bWtjZWFgVVVgUlNKO0tKSEc5NC8yL//1vaqTi4qRlJulpoqJdm6AfYF4bmdpY1xaUV9XTUhNTktGNTc7Qz/k4eTn5uLb1tPU19nZ1czEwcbO09TQxru2vsjNz8vBtK+4w8nKxr2v/92wnpCIjY2QlaCsl41/em9obW9rZmJXWVdLTVJKTkNBRkU2Qz02Jf/pqpyekZOal5S1spWTe355cW1veG5cWl5dTkpHTU1ROTo+LCk3PDn/6saynpSalpikubWZhW50fnF3bWpsaWRmXVlRT0hMREBARjcwLDEj/+61o5uWlJadm6evnIiDf4BvdnRsZW1kW1BXZ1JHQkZAOjc1OT0zLf/vwqujkYuYlZisspOJg3txc3NvbW1qZFVTTFpWUFJGPjs4PT0zOzH/8r6ok4uPnZymsbink4Z+cHJva2lqaWNfV1VXRExMVEdERUE0NzUu/dyzm5menJuWn7q+loaDgXR6cW9zcmheVlJSTEtGOkY9PTcoMjAmIP/qvZ+LkY+PlZquopiNd3NycW5vaW1VYFxQXE1RT0NAOjY3NDg2KyD/7sWnmpiWmqCkpq6Wj3l8d3d1cHB1amJXXFVUUlFGRUJHRDszKi4r/+q/qI2Vl5qVn6ytj4eEf2ZrYHN0WmJhX2FNT0RBQEk9OTo3Nzo1Mv3gw6OXl56Tna+yp5qTfHZ5cnJxbHBpXWJiU0xGSj1ALDk7PCY1NyL/5rmgn6KakZemt6ujkYJyeYN2cm5uZVtbTVRQTE5SVEdGOTwtLC4k9ty0op2fqZigoLG3qp2Wh4N5d29vbmpmYFtZTE5EQz4+OkNAOC0uJf/mv6qelJGIn6Kvro+PgHRob3Zsbm1eWVpUW1VKRzxBNjY/PTEvLir14Laol52XjZOhsbOQh4Z9fXFjam5qaGxeWFVVTk9GVEM8P0E5NTAt+ey5pJ2fn5Sfprq8qph8gX5uc3htb2VjXE1SS1FDQ0lCQC40QDIyLP/uyauliJGTj5mtq5aDf3h9b3BubW1eYFdUT0dITUZAQzo5NDQwJzf/8cSwoZebmJiaqrmilXx9gH13cWpsZVdgVFZbW0pBSTw0QEI/LTQ0+d24oZKOh4uWl7C3pI+GfHt6c3B1YGNlUUlWUFVSREFGQkA5Ozc4Kv/prKWcnJ6am6autqKTh3t1eXhtcHRmXFVdWFRSSktNUEU2Oj46MCv/47aim5makZejubSdkn91aH14dm1uZl1aTldMSUBAR0hMPUA4NzQq/OKvppKQjouRna2vo5KJdW5vaHB1b2JQZ1dUS0pGPUlJPT5AKy0vNvLfrKCShpWUnaSuvK2WhoF9dW5pdWtjVllTP0RMSkdGRERCOCgzOCr/5bOqlIiLlpahrbOZhoN4eXl2Z21yaVpeVFROTEZHO0E6MEVGPjYm/+u5p5ehnZSVo6yonp2Me3l2d3RwcGhgYFtXSFRPTElLRT05PTU7MP/stamgmp2UpZetraSTi4R9c3hsa21iWFpkV0tQTUlKQD83ODM2MS//6MGtnJmXl52trbyxo418d3hzZG9ucWNjVVdXUUZJQUlDQDg/OTAg/+i8pJ6gmpOYm6agkXx6e3JnaWpqZ2ViU0hTUE5LOzs4OUE2MTMpJv/xtp2YpZuYkJWmrZJ+dXRxZ2ZmZGplXFVTS05LQz08OkcvODo3Nynz2LGdmZSMkpGZrqmTgnp5eXRrbWdhZFxYUU9MR01DOj08PT40Kisr7eq6p5aWnJ2VmKWnn5iCbHV1bnByWGZnXldSTU9LR0NCNys4MjY3O+fXu6eUmZqMh6Cyuq+RjIJ/c3FpbGRqbGFmZF5gXEk7P0NHPzY3OCj/57eilJWYnZ2owrigl4l7gHx2b4OAcWVhXFFLUFZOSjo2OUBEMjIu//XIs6SWlZqZoLC5qpeBgoOCfnp2ZWhaXVhVWFdVRkU9QkI9Pjg6Lf/swqSXmZiYlpGsqqKVgX16em1manFlVldSSFFVUUY9Pjg4PTcvOSv778inoZuWmJ6ls7eto5GCdHR+e3tyZWRcYFpPRUNKQ0FAPz4zLilA/+25pqaWm56bm6+xoIhvf3NweXZZZ2ZYVVNTTlFAQjs7Q0hART4wMf/lvKqSjJKenqKwsJ2GhXtycXhqa2hiYFhWVU5QRzo6QkQ9NDQ1Njr/77KspJmLjJqfsbSmlIN8fHd6c2ltYWFZS1BYUUZCRz5CSEBDQTQw/++xp6aYk5aSmqKnlouEdnZ2dm5qZldpW1lcUEhDQzw7Ozk+MzE1NPznr6mcmZWYnKSztqWUlYaHg3p0c3RpXWVdVVdTTVFLR0ZAPTwsLDvz0rCWjZONkJGcuLGnmHFpdXRuZnBqcGxgXEpJUURDPTVCOyw2Li0l8t+4p5KYl52boruplJN/d25wYW1wcV5WXV5YS0s/TEs8QDpDQjQtJuDYtp+blpSVlZqvoZaKf3Z2dW9zcGdmWVJSUE5TTkVFSkZIPTc2LyX74rmsmo2SlpaktLShjYJ8dXlsY2NaVV1YWV1QSU1KRkJFR0IzLigw/+2/q6WflYeao7i2pY56fG5tdnJubVxfW1dZVVFISEI+PjY6Oi0wKPPbxrGko5ebkaSvpI5/dnJseXl0amJWWV1UUElIREFCQUE9ODI1LSv61birlJ+YmZqjrbKgipGDgIF0aGVmZWBbV1lXUUFPTTxHQkI8PDkw9Nm1oZmXmYeKqMDBsJuQf3dwdnF+cmtgU1RSTExSQ0dCOkBFNC4zL//ltqOXn5WKm6CmoqKYkXx0a4B7bGxcWmVgTlNYV0FFRUZGPjtGQjL/5LeXjI6Rj56gsauahYN6Z3N2bHVxYGZcVlFTTDlFSD8xKSguOzQr69i3nKGVmYmOpLiznouIg3JqeWplaWZfWlJRT0dFQkVJPDYkLzAvLvTYuZ2Sm52hoa2zpaOTd25za3ZtamJdZVtVU0xKU04/QD4+MT8sKCry47iVnJOMg5GjrK2nhHt8dW9obmxtYmNbVU5PTk1KQERCPjc0MC8x+uS0pJ+bmpmcm620s6OGgYOCb3J6cWJhTlRWV05NRT03QEA3Li8xL/rdtKiPkpeWlpm2t5+KgHx9em5tY3BiYllRVlFISEI6QjozND0yJyL/4byooaqmm5aZtMO0lJaPgoh7bHFscGNOYGNYWFhCTEBFPzVBOC4y+du7rZyQl5GhqL/Cqo6Gfn16gIB6fGxtYGZZV0pPSUVHSEI+NS05M//nuKaWlpSSl6K4ua6bkYl/eW9tcmZqW11XVVFMRkZFQzo/NzkzKDH07Ofj39zZ1dLP0dTHwcC8urm6trW1sa+uqqmpqKWjpKKhoZ+cnJua8dfe4ubf1r29zNrl493UvrfJ19/h3NG+ssXU3N7ZzruuwNDY2tbLuP3ctKGZnaSinaa0sJ6YiH9waWRvbG1iW1pOTEU6PkZNPDtDMDMzKjT/6rOgnZSHl5ecsaqdi46AcW96dGpmXlFQW1RHQT88Oj06NzEwKzAj/+m5qaCUlI+dq6+qn4WCe3N3c2hjY19gWlhYTUg4REI+RENCQD4xNP/rvKOajpeLmaewtJ+NiW9vd3hvcGxXWWNdUlhGQTdMPEBAMTIxLSX/7MGwoqGTj56xubWij3x8c2tgZGdqZ19aWUdRT05MTkBFQTosNDY+/ujBrJiTk5aZprOypJiWeHJxaG1ubmNbWlFNUE5FQT1BPDg5MTYuJ+jbraGPnZaPmaOwqKCXi4qCa3BzZ2BiX2NPRk5DQj9FPz89ODY8OCb/57SjnqOFhZaoua6jmYF+cmt1Z25nZ11aWFJSUUxDQzw3Ny8wNS4m/+i4qZ+TlJOco7Gxn46Og3lscG1nY19eXlRST0FMRDxIPzo1OCwoK/zcsqCXmZKHjJSyvLabin92fXh2dWxpXltnYVxWSkVFSzs8QDMwOCv/9MCtlpujoJukvbOek4yJh4d/cXRxZV5hXF1YST48SDg5MTcwMC8n/eG9opmcmpGdorO2tqiLeXpzZW9xaF5hXFhUV1NKQktDOkIuLDE0MurctqWblpiRoqmxurSkkX59fX9+c29vZ19YWE49VVJGREQ5NzU0LTLmzqWcnqSYkJqgvL6wqo17h4RzdIF2X2VmVlRPTVNMRkQ4MzUpIxUe/+O3pJCQmpGMnaizrpmFfnV1bnR1c19cXE9aUEpISUtDPDMzLy43K//mt66dmJeYm6Sxvq6kkHl5e3dsam9hWlhYUEE/RD5CP0VAODM2JzX24q6qp6qhmKWhrbOXi3lyc2lvbm9nXltcUFFHUVFISkBEQjs1LCcj/+PCnpKLlJaWm7C0pJZ+dnJzc2dYZWFSYVFRUFFMSlJFQzMmKjIpI+7atJ2XkJKUpaW4vrCki3Z5gn93dnpkX19fWmJfWExIRzQ3LjMyIjD/7MSjpJ6SjJycp7yslox6eYB3eXBuaF1pWldKRkREQEA/Njg4MCQc8dK2qZ2inZWipbXCtpeGf3x6fm1tbm1jVVdUVkxGPDMyPj0wMTArLvvmsqWdopKQnpSat7KhiXR+cG5xeG5ZWVdbUEpRTT5DPjYyOzk8LzD/7bChn6GalZmitrWYgn1zb3F0c3Vta1xVW047RD9BOzI6LzM4NS4q9OLArZ2Wl5KOkKGnkoODfnJsYGBkXF5eUU1QTkhVPkhJPTw9OjkuMf7dqZKVm5COlKO3rZSDbmxvb29ub2ReXlJUT1VJQkxFP0k/NTE1OC/t47KWkZWGj5ufrJ+NfX90d211dmRsZVxXVE1KTz86P0E3MC82LzAq7+azlqKtpI6RobG7ooxyeH1xcGZwamBgYFtZVUpIRElDPTA2MTQ1Mc7Gq6WXkYOOlaTDu6ugnYiEgHBtdmx2bWdcWlZUUktCSkVAPTg2NiDm0KqhmJ6Tm5icqbm5mJGBen15fXBpYWFoXFtJU1pPT0lQRjhANjpA59qxoZainJeZoquyn4qNf31ud3RqXWNRV1ZWWVVOP0JBO0A8MDQtLe3fvaWemZ2Zn5myuJ+MiHt/c3lvc2dqbGBVWlVRT0lCPzwyPzQsLij94s+7rKurrpuam6GhmJaMdHNqY21wbGxxW1pbX1M9SENGR0E7PTtE7ejDx7euvr6imKmim5iNfnmCf3ZxamVnZWpeVVxdSUdCRUxCOzs9PdXQrp+XqKCel6W+tqWTiX59fmpnZ3Rwb2ZYTlBIRU5MQz48MDMxNTv978qwpqiiqJ2Wp7WokoqIhXx6a2tqaGpoYFtbU2FORlBMPD8/Pio2+u68qpmioqCfm6qqppKJi3uAdWt5Y2FsbGFjVlRUVE5HT0VBRUc5OdzCq6KQlKGbnZ6lr6aTiYSGf3lvam9ta2lhUFZXWFFBNTw/OzQ0ODT44cCpmpifnKCosrGqqaGGf3yBe3J5dW1sa2tiXmJeWUpRUEhCNzs49uDPu7Gks8WroaGrpKGXjH1veXlud21kZl5VUVleW089T0g7PTY5PeHSqpeIl56YoayytKiZjYNxfn5vaGxmX2JUVURNU0I7PD09Pzk5MST+7Lebl46Tm5qgqbKkkpCHent0cG9yamdWVVFSUVdHSj0/Pzc4Nyoo8t6zpp2jnZ6irbrArI+KgYN9d3ZzaWZcTFtVWF1MSEM9QTo0Myc5N/jeu6KZmZGam6iurqSYj313ZXB3cXd1cV5RT1NISkhJPS45OTMvMCbx1aijm6ehmpWZq7Kee351gWtzemhtcGRfXFNOVERJRDxEMDw3NCsi9961lJWJkJOSprbCqJaJh3t9bnd4bl5fZFdNSkZDRkZJSTg6NTMuQv/pvqqhlpyPoaGvureokY2Ce3Rwa2hqcGJmW19hUkpQSkJEQkVANSXy2a6bkp6clqKqs7qtpZSIenFyZ25pamljW2RZSElUUDc9Oi8vLDQi8dm6o5OZnpeZpLq6t5aFcHJ5fnJvcXNeX2ZdXVZPTFNVSDw4LzEvKfbfraunl52eqJ6zvaWViHFwe3RzenppZGBkWlNNQktET0I2ODw7OCT+5caqmKKioJenrrGomYyGfniAbmx7emplYVRQUlRDQD01REQ3OTIv//HSt6KlmYmImqCjkoeQg3JqdXZvaFtiX1dVTUc9QEM1O0AxMzo3Lvrhtp6UnJaTmJqmq6SMeoGAf3hlcnFyXVFVUUZQT0g9PEBLS0I7OjD92K+qlYydm5yot7+1rJmNiYaNe297cWtlaWRgWGNSQURBNjguODUt+N61n5ugpJeUnbC1qZ2DfX94eXRrZXNlVFNMUEpHS0NHQTwzNj0yKv/gs62elY6Jj6SsramaiX5vZXl5eGdeYGBhW15TTElNODhCPjkxO0H/5cCtl5uWlqGgqrGwnoKCf3J1d3VrXW5gV1pRVEs8Sjk4QDc1NDE8/+e5opmalpubnbS3oZ+Xh4V6eG9tbWphZmNXT0pGT0NFRkhAOTU5LP/xxqOVoqWTpZmgr5uNhH1/cWxyeWdnYlZOR0dLTU1FNzssMishLCf+4cG8rp6bnaGmq7iYmI93hHd5c3xzb2RmXVZeV01ETEBFPzAsLy42//3y7+7r5+bi3Nzb2tjQzcvJyMXCwb+/vbu5tre1s7KxsK6urauqqfPf4OXn4dTFtdDd4efh1L+1zNrh497SvrDF1d3f28+7rMDR2tzYzLj/9bSpoJmRl5SSoaCRkI6Df3pze3t1aVxaYVxXXVlOU0BAUUM0Ojo0/+W9qJidmpOWp7KooZqOfHFoaXB2eGVrW2BaV0tQSk1MQEFDRT8xKv/guqWZlpSKmJyknZuVi3x3enVscWxkYVphW1ZVRk5PQD06PDE2PTP/9MWuoZ2Xk5WbppiViYeNlop7eGlubnVjT1dbWFhUU0U8SEAyKx4o/+W+s56bpJiXn66qspiAfndqeG9vYl1XWF1USUtLRkI9Pzo6Ozw1Nv/qtaicpaGXmqC1sJ2RkIV+aHNxc3FmW1hUUVJKR0ZRQjw/QTMlJy//47KmmJWanZiTqK2hnpCAf312Y2xuYllVXVlNTUlPVFNIT0c0MjQr/9jAsZ+enqCaorWsn5KEdnV0doB4Z2lfXF1WVVdYTkhBQ0I6PzktM//ssqyZk4iamZivuayJg391fHNxfXZucGRiVlpNOz9EOT5DQUI2NzT+37OllJeQkpyUp6igoIV8fH11bGxlZGFcWVZLSU5JU0M+QjQ4MSg489++p5iimJOYn6mtqJ2JgHp5eWhqa2tnYWFXTk5HSEQ3RT88Mz0uKv/mv6qkpZqRmqOxtKWLgYNycm9lbm9vaVpgUU1XT0NFK0I9PD0zLin+3q+nnqCkl5upt7iimYx/eHxyfHVcaVtbW0hQS0FKTUxFMklAQDQl+de2ppuYlZOVor2zopqIfXlzempsbWZhV1BLUlBIT0c3RUM3Mjg2KPrnt6admo+TjqGztKmckIR6fXR0am5lY15gUkVKSUdJNDY3NzMqNS392bOml5qel5eVqbGwoJaLi4J+g25lamhgW19dWlNFN0JLTkY8PD9B/eHAn5iXlJKUqLW2qZGAfXt/eG9mYWVfYV1aUGNZRDc4RVBNOywqN/reuaacpJ6al6CpvLOgjXducWxidWZeY19fVExHRjw7RFBONDU5LyT93aKknaGgmJiftry0pYiEb3JweWhraGdfTEtIPUlJQDU1Mzc5OSsp8M6roZaYl5ugqK++tI51c3J7enBvamljWV9XT0hSTUdBOzgvRTwrNv/rv6SemZqWpKm2s6qYknhwaml3b2ZiXVdTTEs+QkpANz8/NDg+NDDc1baunpWQn52sucS4qZeAdH14e3Jtbl9PW1NUUlNDQkVHQT5EQDgy8+Oyq52YnJKYqLS3ooyKfHNzeH52amVhUV5RTVFXVEhFQTk5PDs3J+rYuaSfn6Gdn6ajsLWplYN6cHRwc2RvcltOWlBRUUpCOERBNDMrKTbc1ruim5ejoZ6otbmypJGHdXt3dXZuY2RjXFhJSEpIP0ZDOj08OSwl596yrpCalpWgo6u0rp2HfHtua3BsaGZXVltYWlVVUEZFPUVINTExMPPhuK6ZjqCgnae2uJqQfWtcZm15eGdgYF5WTU5DSUJOSz4wMjc1LjTt3Ly4opSjmpyksbSooZB0dnFpb21gYFZkW1JUV1BJUFFHRDs4OTA3/9i0o5WLio2Mh6Gnr6SUgHVwaW1rXVthaFZfVktTTEdGQzs1PDsmK+vVuKWcl5+cnqO2sauhj4hydnR1ampra2RYXVlOTUxLTUhCPzQ3MzDv27afnpyWi5uotrWqloZ/cXRycHRwd2dTYFVQT1I9RUE8MjxHOzQv38+wpI+RmZWYmqqtq5+FdoF9eXZtY2FhXWRYV0c9QEJAQjo0NCUoKe/atqKdlJCHipezuKiZgnV4b2ZiZ2pqYVpYWUtPRUJJQUJIPjkvLi3k06ufjY+en6GiuMGto4qAd2poZHZ4b1ZXWF1LREdES0RBN0M9Ozg13NK0oqKalqGfobC4q52Ng3JxdXRyYkxXVFdWRUREQDs3PT80OC4yLOfivaahm6Kioqqtq6eik4B1c29qY2RoY1VWWk9RT0JISTw3PEEuMi/i2baooZWSipSep7OxoY6GenNsc2pvZmBZQ0xOST8/Rk5DRUw6QTww7Oq6m5+cpp2gmamyo5R+bmt1aHNvbmpYT09NTkZURTQ2OzU9PDc2KvzsuqycmpWWmJ2dp5SMg3RycmdmdW1jY2JZRk9FQUc+Qjk7LjU8OyHhzryooKWWmaaturyrkYJzbXp3cmtbWVpbVkhGREVJSj86ODgoLi0q5NGpp42OlY+UjqK4qpaGamlrb2NjXmJkU1ZSVk5HOTo9Ozo5NjAtK+XTsJyUnJKRmI+gtK6nkoF5bXhtcWxrZWZiW0tJT1FZTzs+Ojg3KjDn16qYl6eRj5aRs7uzmJSAcHJ4bnVvcVtYU0o6RUBISEJBPDc6Nik06eCyopWMj5KQnq61raCGdXBtb3F2bmdZVFBFR01MVkRAQDY6PjYyNODPtqSSiZCamKS/tqOQhHRybG1ygHpgW1pTU1hKTU9FODUzPTg3Ozfz06uVl5CNi5ubrbmomZh9b2tqbW5lXVdTUUtFSUpGQUU9PDM1NCUp//PBtKCVkZ2mq7mqm4iBeXdqcGJvYldjV1ZWVExKRTpCSDc2NDUtM+PZsqecjZGWmaLBsqKUgX1vcm1rcXFWXVVUUUtKQUZCPz06QTYuMSvi1aiglZ2ZnKGppbKol3R7cXd2ZmVdZWRRVUdOSEM+Tkc2PDUwOzEi4tmsk4SLjJSboKi0sZmPgXZrb29tZF9hYVpRRFhdWlBJPzw2PDwrLv/518O3pqChq6Okp6ONfm9xamheb2hiVF5TR09JREpFRUE1PUU7MTHjyrSgm56RmJWjp66kjYBqXWFpaWFdWlxbUVJOREI1PEo9NDo0OTMl59y2pqCXlJKdqLOuppiCb2ppcm53amNeXVZUVl9WVUdBQTo2MzQzLvvzxLWgnqCToaWrr5uMhnRwamlsbFhZXltQWExSUFFWSUFJS0IrOT3G1LqpmI2RmaCir76tmIl/b2xZYl9oY1RXTkRKQz9DOTc3MzEsMigf69WzpJqTlZaOn6WvrJh+dGhtbGBfX19aTlVfVktCRERCSEc1NS4vK93WuJycm5mfnaiwtqedh4BzbGVlanVpX1xPVFZPUUtGQUZBQkJALyjl3LagoJigm6SjrrykkYF3dW1ja19fYmVRTVNaWlJINjkvND5BKzIr9ejDqpWSjJGborK0q5mFcHByZmRuYlRNT0dTTUlMRTs6Oj42MjQuJvj89/Tz7ejm5OPg39vX1NHOzcrHx8XDwsC9u7q6uLe1tLKysK+uraz/6tfb29jLrbLC0dza1Mevpb/P1tjSxKyhvMzT1c/Cqp+4ydDSzL+nzsSpppiOkpicqJylpI2Cf3x1Y15gYWpgV05JVlRSVlJIRj8sMzkzMeHIqpCLho6ZkpCfr6qcf3l4b2tlW2RhXmBVUk5UU05BR0U9NTkxMTXHwrCij5GRj4+WrKuclHx3bnNodWpmW15UTVRZRVVJRz9BPT46Pjww4dOkk46GiZSanq60rI6Pf3dlY2tgY15QXE5UWlFMUlBPQ0M8QT0zJOLQv7KZmY6TmKW1wbWfg4N5cG1seG9fX1pQXldKRkE7MkhHQT0yMi3/9rmypJ6SkJOTnJyWk4KCdGhwYWNrYFlNSktQSklGPUg9Nj5APCsxzMGxop6iqsCqkJSypIiHhm9oaGxbVVpgUkhQTkdCSEE5Pj01NTE2MNvSqZOKgoiNk5GipJGFi4d2dnJqYWRlWlZRU1NTUVZVT0lFOj86Pi7VwKqonJOIj5WgpK+2oZSBhXdzeHZpaWFeY1dUVVNVTktGQEE9Mjs43s6xn5OSmZyXnKCotZ+Rd2hra2t3cmlcX15bUVNRVUxHUEs9MjczKvbivZaTlpGeoZmsuK2dh3ZtbGZkY2ZjVVlNUU5EQEVCQDI3ODYzLzL/8LetqKuko5qftLCdjn12a2JfZ2VkUFRLTkpEQUNBPTA7JSQmJCgt2cy0rZGWp56fmaq3qaGId3FwdHFuc3FsW1FKSUxLRkQ8PDcxODMxMt3Wu6qekY+XkZCgsKyXi3x3cXZkamphWlNOUlNKQz9AOz44Mzo6MCzx6MCno5KdpKWsqLGmnYeAdm5vcnZua2RhVE5PRkY/QkM2OkM1Lzgv59Gzk42VlJahmKOuoJB2bHFybnBoU11fYmJXRVZYRUdLQDs8NDQxL9XPsp2alZ6fmpGkrKCXj3lsaWhiYWVoZVpMTkZHSklBNz09NUA0LzHbzqWEi4eClpeMh5adrJeTf350a21vcF5dVkdfY2NXW1ZLSEM/PkNF8+21jJOZiIaQkJy0rpiReWxrb3Fxa2ViWVdUV09JSUhNTUVFPicvLeDIrJOMiIeTlZCgq62hgXZvaW10aWRnYllMU1JSTU1NRUxEOjxANSzW3L6xpKCfoZ+ltLmkmId7b1xbX2FoYFdNVkxPS0tLPz86LTE4Ozcz6O/Yv6msrKenq7SzopOJhXRvcGl2c2ZcW0hZVktCOjxFREU4MjY2Ne/34s3Bwr+0l6WooKehn5OJfX5xgH1sbmFnYl9aVU1KPUZHS0BANzb+68ayrLG5vbSfkZuml4Z9c295b2VrYV9ZV1FZXU5HREI8Q0s4Mi4z6ODHvbOuubmpnZqToqGlm46Ebmt5cnNtZm5sYGBgY2BVWGFlVU5VS/jmxbeno6ywq6aTiZaZk5KRint9dXN2bGZaZWpeUV9UUklSUDs/QEHg0LiZnZqvxLiamJ6plIqLfIJ5cnxlZmZja1lcWVFPQkZDRDo4Mzoy6d7CqaGSr8C0n5eUmpOWoJR/g4F2c3dtamdscGRbYl9RWFxdSVRUV/7nvKqViYOBk4OCh4yMhoCSiYiJkYaLl42Mfn+Fin+Kh4F/eXp3b3bWy6megXd8h5WTe39+ioOAf4WFjIeNlYSAb3N2c395bHFybWxlb21pxLmjmot6d3V1enh2en+IiYeAgYuJmJiNh3mEfHh0a29wcG1faF9gUcu4n5h+eXN5fXJweoJ/fYqIiId+dYWGi4Rzd3VqZ2xqcG5tY1xbXkresJGNfnR+b4aFbXSDdnZ6eIKDh4aHgoV8f312dHRsdWpjZmZhW1ZO2bmZi3lsc3Z9gXBzcnBsaYKBc3t6joZ9enF9eXeAe29dZFhcYGBeT//Trp2doJmMhYOLj5WMlJKQkZCNjIaLiIp8goiNhoSAeG9tdW5oZWbgt6CkioN+fpSTk4+NkHd9hISFd3iHg4B6eHF5cnFpa2tjYlldX1pM///mzMnIuKyppJ+alZGMjI+KhIuEfoOGfYKMgXl2emt4cW5ucGppXeLHoZSMgpaZkZSclYOBe4yMf46UhoeFfYiJe39+e36CeX15amJhWV7cvKqSh3Zxc4iAen6Ifnd+d3qGg3F3iHt7enV7f4B+bGdpYVZQUlNQ/+DIp5+GfHR2e3qBfXBocH2CiHt5dXF8fnl8doN5dnBtaV9fYFVHQd+/q6OZfXmOhnl/e32DenJygH16dntzdYl+em5zg35pX1RSV1hTUUr90q6vpIF0em5wcoJ6e4eKe35zeIR+hnd7cnF6fm9ycmxeV1BXV0ZJ89uppqOCeYKKh4GAgYaFgoSLgW5pdH92cHFrc3x/d3NmbVxUZl1aYf/2z8GskH16eomJcmdzeHB4fHyEhHWChn91fnyBeYh9bGp1bXJscGn/3ayPiIN2aXh+d3N0cHV9coKJgoCGg35+fICGf4SHeXx6aWxwZ2xq//G7nYV/fXZ3fnp+bniGfH16en56gXyKfXaAh4yFg4WChIGAfXB1iP/yyayOh4JzgXdtcm9waXFwfn51a3F6cHp7fH6AhYeEi4mBiYd6d33/+M6mk4aDdHuBd35+gXhpe3iGfoCEhH2Cho6dkpCMi4N+foKAg4GK//XEpJyUf3J7c3Z8fnN5b3aHhXyCf4WBiIyFkJSIgIuNiYiGgIaHhv/muZmLfWxuboKHgXx2foOBeHRxa4B8e3+AfHR8f4R/en54ZnB8cHf/+M+rjH+CcW93cnRwb216dXFxbnh2dX9/gnp9gX2Be3d9eHZmcG5p//fNvamgmZCXlo+NjH+AdXVzeXF6h4WEgn99iYVzeH50bXN/fnpzcf/628SZjYB7gn17eW1zc2Z3gnx6dnt+e3Z5doyIiYWCgYF7gG5ucXL/99O5oZWCfIB9enl0cXF1b3VzfoF6e3d7gn19jImLgXdyf3drZXBx//O8q5iEb2N4dXd0c21zc3ByenlvdHJ3gHx/hIB+d290cG1yaWRvav/1zbKjjnl2c29uZnFxbW9rbnN3dXd3gXVogYaAh4d3dGdmZGd2enj/9curlXx5aXN1bHxyZ2xrb3NzY3VxZnF0cWVydXtua3F0YltjZ2Zl//G+nZSFdmVpY19mcHVsam1ta214dGRqdHd2dHqAe3Rlb2ldZmlxX//iu52FdWtlcm1qcm9kZXNwboNwfHppb3BxeYSSjHdpcWdVU1ZTV0////rr7evp5+Pf29rY1dHNzMvJycbAvsC/vLq3ura3srKzsK2sq6il//HY1sK1q5uKorK5ubKjj36gsbW2sKOIf5yssrOvnYJ7mamwsqybff//////9un/+f/54uzz4+3v6e7d0N/I29XF6uDVvrm+08vMvdfUzr0=" };

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64bytes(s) {
  const n = Math.floor(s.replace(/=+$/, "").length * 3 / 4);
  const out = new Uint8Array(n);
  let acc = 0, bits = 0, o = 0;
  for (let i = 0; i < s.length && o < n; i++) {
    const v = B64.indexOf(s[i]);
    if (v < 0) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
  }
  return out;
}

// Decoded once, on first use, and kept. The state it returns is what the engine
// plays: label for the scope, play() for the signal, mon() for the monitor's
// own BIS and suppression ratio at the same moment of the recording.
const _real = {};
function realState(key) {
  if (_real[key]) return _real[key];
  const R = REAL[key];
  const b = b64bytes(R.d);
  const x = new Float32Array(R.n);
  let v = R.x0 * R.q;
  x[0] = v;
  // v32: a stretch with a step too large for one byte is stored as two, low byte first
  if (R.w === 2) for (let i = 1; i < R.n; i++) { const u = b[2 * i] | (b[2 * i + 1] << 8); v += (u > 32767 ? u - 65536 : u) * R.q; x[i] = v; }
  else for (let i = 1; i < R.n; i++) { v += (b[i] > 127 ? b[i] - 256 : b[i]) * R.q; x[i] = v; }
  // v32: a stretch of the real case is played from its own beginning. begin(t) is called when its screen
  // opens, and from then the sample at scope time t is counted from there; pos(t) is how many seconds in.
  if (R.part) {
    let off = 0;
    const at = (t) => { const k = Math.round((t - off) * FS) % R.n; return k < 0 ? k + R.n : k; };
    return (_real[key] = {
      label: R.label, comps: [], noise: 0, real: key,
      play: (t) => x[at(t)],
      mon: (t) => { const s = Math.min(R.bis.length - 1, Math.floor(at(t) / FS)); return { bis: R.bis[s], sr: R.sr ? R.sr[s] : -1, emg: R.emg[s], ce: R.ce[s], sec: R.t0 + s }; },
      begin: (t, from) => { off = t - (from ?? R.from ?? 0); },
      pos: (t) => at(t) / FS,
    });
  }
  const at = (t) => Math.round(t * FS) % R.n;
  return (_real[key] = {
    label: R.label, comps: [], noise: 0, real: key,
    play: (t) => x[at(t)],
    mon: (t) => { const s = Math.min(R.bis.length - 1, Math.floor(at(t) / FS)); return { bis: R.bis[s], sr: R.sr[s] }; },
  });
}

/* v32, the whole of the real case as a picture: one pixel a column and a row, painted once for each colour
   map and theme and kept. A column with no signal is left in the ground colour of the spectrogram. */
const CASE_PARTS = Object.keys(REAL).filter((k) => REAL[k].part).sort((a, b) => REAL[a].part - REAL[b].part);
const _case = { t: null, key: "", cv: null };
function caseTracks() {
  if (!_case.t) _case.t = { dsa: b64bytes(REAL_CASE.dsa), bis: b64bytes(REAL_CASE.bis), ce: b64bytes(REAL_CASE.ce) };
  return _case.t;
}
// where a second of the recording falls along a strip `w` wide
function caseX(sec, w) { return ((sec - REAL_CASE.t0) / (REAL_CASE.cols * REAL_CASE.colSecs)) * w; }
// which stretch of the case lies nearest a second of the recording
function casePartAt(sec) {
  let best = CASE_PARTS[0], bd = Infinity;
  for (const k of CASE_PARTS) { const d = Math.abs(REAL[k].t0 + REAL[k].n / FS / 2 - sec); if (d < bd) { bd = d; best = k; } }
  return best;
}
// 581 s reads "9 min 41 s"
function caseClock(sec) { const m = Math.floor(sec / 60), r = Math.floor(sec % 60); return m + " min " + (r < 10 ? "0" : "") + r + " s"; }

/* v33, Your turn on the real case. Four of the eight stretches of A real case are played again without their names,
   the monitor's BIS or the pump's estimate, and each asks what you would do with the propofol. A choice is not marked
   right or wrong: it is set beside what was done, and the strip then shows what the EEG, the BIS and the propofol did
   next, as far as `to`, in seconds of the recording. Every figure in these sentences is the case's own, and gates9.js
   holds each one to the tables above and to the database. Nothing is kept: the calls last as long as the screen. */
const REPLAY_Q = "What would you do with the propofol now?";
const REPLAY_CHOICES = [["lower", "Lower it"], ["leave", "Leave it"], ["raise", "Raise it"]];
const REPLAY = [
  { rec: "k3", min: 13, to: 1950, done: "lower", tag: "Done as the minute ended", short: "Lowered as the minute ended",
    say: "A minute of his record at 13 minutes, about four minutes after the propofol was started. Surgery has not begun.",
    did: "Both drugs were turned down as this minute ended. Within four minutes the pump's propofol estimate had come down from 4.0 to 3.0 µg/ml, and the remifentanil came down with it.",
    mon: "BIS 61 to 80, with the propofol estimate at 4.0 µg/ml.",
    after: "Neither drug was changed again until 33 minutes, yet the record went on deepening: the fast activity faded, and his BIS, mostly in the 60s for the first ten minutes, reached the 30s at 30 minutes." },
  { rec: "k4", min: 45, to: 3615, done: "lower", tag: "Done four minutes later", short: "Lowered four minutes later",
    say: "A minute at 45 minutes. Surgery started at 31 minutes.",
    did: "Nothing for four more minutes. Then the propofol was lowered, its estimate coming down from 3.5 to 3.0 µg/ml within two minutes, and the remifentanil was left as it was.",
    mon: "BIS 33 to 39, with the propofol estimate at 3.5 µg/ml.",
    after: "The slow waves and the alpha band stayed, and the BIS rose slowly: mostly in the 30s before the change, mostly in the 40s by ten minutes after it." },
  { rec: "k5", min: 62, to: 4380, done: "leave", tag: "What was done", short: "Left as it was",
    say: "A minute at 62 minutes, half an hour into surgery.",
    did: "Nothing. Neither drug was changed for the next nine minutes.",
    mon: "BIS 41 to 50, with the propofol estimate at 3.0 µg/ml and the monitor's SR at 0 throughout.",
    after: "The jump and the flat stretch are the event that returns every ten minutes, most likely the monitor checking its sensor, and the record before it and after it is much the same. The event came back at 72 minutes." },
  { rec: "k6", min: 85, to: 5600, done: "lower", tag: "Already under way", short: "Already coming down",
    say: "A minute at 85 minutes, the last of the four.",
    did: "The propofol was already coming down: its estimate fell from 1.8 to 1.7 µg/ml during this minute and went on falling. The remifentanil followed at 87 minutes.",
    mon: "BIS 48 to 62, as the propofol estimate fell from 1.8 to 1.7 µg/ml.",
    after: "Two minutes later he was waking: the alpha band faded, the trace became small and fast, and the BIS rose to the mid 80s." },
];

/* ===================== storage ============================================ */

const KEY_STORE = "eeg-programme:v9";
const KEY_OLD = "eeg-programme:v2";
const EMPTY_PROG = { done: {}, last: null, seenIntro: false, theme: "dark", primer: { seen: false, at: 0 }, drill: { seen: 0, right: 0, byMod: {}, box: {}, idx: 0 } };

async function loadProgress() {
  try {
    if (!window.storage) return null;
    const r = await window.storage.get(KEY_STORE, false);
    return { ...EMPTY_PROG, ...JSON.parse(r.value) };
  } catch {
    // migrate anyone who started on the old key rather than silently orphan them
    try {
      const old = await window.storage.get(KEY_OLD, false);
      const p = { ...EMPTY_PROG, ...JSON.parse(old.value) };
      p.drill = { ...EMPTY_PROG.drill, ...(p.drill || {}) };
      await window.storage.set(KEY_STORE, JSON.stringify(p), false);
      return p;
    } catch { return null; }
  }
}
async function saveProgress(p) {
  try { if (window.storage) await window.storage.set(KEY_STORE, JSON.stringify(p), false); } catch { /* best effort */ }
}

/* ===================== config resolution ================================== */

function resolveCfg(cfg) {
  if (cfg.rec && cfg.real) return REAL[cfg.rec].scale ? { ...cfg, custom: realState(cfg.rec), ch: 0, scale: REAL[cfg.rec].scale } : { ...cfg, custom: realState(cfg.rec), ch: 0 };
  if (cfg.band) return { ...cfg, custom: BAND_DEMO[cfg.band] };
  if (cfg.casePos != null) return { ...cfg, custom: caseState(cfg.casePos) };
  if (cfg.combo) return { ...cfg, custom: COMBOS[cfg.combo] };
  return cfg;
}

/* ===================== phone-first UI ====================================
   Rebuilt for a phone held in one hand. Navigation lives in the thumb zone,
   the instrument takes only the height it earns, and each screen carries one
   teaching point rather than a page of prose.
   ========================================================================= */

/* ---- themes --------------------------------------------------------------
   Two palettes for one instrument. The dark theme is the monitor in a darkened
   theatre; the paper theme is a neurophysiology chart — ink on stock, with the
   pen colours doing the work the amber does in the dark. The density spectral
   array keeps a dark inset in BOTH, because jet needs a dark floor to read and
   a spectrogram is a screen object, not a paper one.

   P is MUTATED IN PLACE, never reassigned. Every inline style object is built
   during render and the scope reads P inside its animation loop, so a theme
   change reaches all of them on the next frame WITHOUT remounting anything.
   That matters: remounting Scope would destroy the canvas 2d context and the
   drawn spectrogram along with it.

   Every colour literal in this file lives in the table below. A gate enforces
   it, because a stray hex is a value that only one theme can be right about. */

const THEMES = {
  dark: {
    label: "Instrument",
    note: "Dark. Built for theatre light and for reading a trace at night.",
    bg: "#0E1116",
    surface: "#171B22",
    surface2: "#212831",
    line: "#2C3540",
    ink: "#F2EEE6",
    dim: "#99A2AE",
    accent: "#F0A63C",
    ok: "#5FBF8F",
    warn: "#E0796E",
    specBg: "#171B22",
    specInk: "#F2EEE6",
    specRef: "#F0A63C",
    gridA: 0.22,
  },
  paper: {
    label: "Chart paper",
    note: "Light. For a bright room, a shared screen or a projector.",
    bg: "#E3E7E1",
    surface: "#FBFBF8",
    surface2: "#EDF0EA",
    line: "#C3C9BF",
    ink: "#14181D",
    dim: "#57544C",
    accent: "#0F5285",
    ok: "#1E523E",
    warn: "#822A24",
    specBg: "#171B22",
    specInk: "#F2EEE6",
    specRef: "#F0A63C",
    gridA: 0.30,
  },
};

const P = { name: "dark", ...THEMES.dark };

function rgbOf(hex) {
  const h = String(hex).replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
// A wash of a token at low alpha, so tinted surfaces follow the theme instead
// of being frozen at whatever the dark palette happened to be.
function tint(hex, a) {
  const c = rgbOf(hex);
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function applyTheme(name) {
  const t = THEMES[name] ? name : "dark";
  for (const k in THEMES[t]) P[k] = THEMES[t][k];
  P.name = t;
  // the page behind #root, and the iOS status bar, are outside React
  try {
    if (typeof document !== "undefined" && document.body) {
      document.body.style.background = P.bg;
      // the html element shows during overscroll bounce on iOS; left at the
      // boot colour it flashed a dark band above and below a chart-paper page
      if (document.documentElement) document.documentElement.style.background = P.bg;
      const m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute("content", P.bg);
    }
  } catch { /* no document in the test harness */ }
  return t;
}

// Read the stored theme synchronously at load where we can, so a paper user
// does not get a dark flash on every launch. window.storage is async by design;
// localStorage is not, and the standalone build is backed by it.
function bootTheme() {
  try {
    const raw = localStorage.getItem(KEY_STORE);
    if (raw) applyTheme(JSON.parse(raw).theme || "dark");
  } catch { /* first run, private mode, or no localStorage */ }
}
bootTheme();

// Bump both by hand when the content changes. Without them a colleague who hits
// a problem cannot say which build, and there is no way to issue a correction.
const VERSION = "v33";
// the number of modules in words, for the sentence that opens the landing screen
const COUNT_WORD = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen", "Twenty", "Twenty-one", "Twenty-two", "Twenty-three", "Twenty-four"];
const BUILT = "9 December 2026";

/* One line on the home screen saying what this version added, and the module it opens. */
const WHATS_NEW = { text: "Your turn on the real case: the record stops at four moments, and you decide on the propofol before you see the BIS.", open: "replay" };

const AUTHOR = "Dr Ganesh Sivasankara";
const CREDENTIALS = "MD · FRCA · FCARCSI · Consultant Anaesthetist";

const UI = "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const NUM = "'Newsreader', Georgia, serif";
const MN = "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, monospace";

/* ---- three layouts from one file -----------------------------------------
   Chosen by the width of the window, never by the reader. Under 700 px is the
   phone column, unchanged. 700 to 999 is one wider column that uses the window,
   with lists in two columns. From 1000 the instrument and the reading are side
   by side, up to a 1240 px page. narrow keeps its old meaning, so the phone
   draws exactly what it drew before. tall only sizes the wide instrument. */
function bandOf(w) { return w >= 1000 ? "wide" : w >= 700 ? "mid" : "phone"; }
const SHELL = {
  phone: { max: 620, padX: 17 },
  mid: { max: 880, padX: 32 },
  wide: { max: 1320, padX: 40 },
};
// the fixed tab bar: a 1 px rule over 58 px of buttons, over the home indicator
const TABBAR = "calc(59px + env(safe-area-inset-bottom))";

/* v32, use without a signal. A worker beside the page (sw.js) keeps a copy of the page on the device. This
   says whether it has: "yes" once the worker is in charge and the copy is in its store, "no" where the
   page cannot keep one (from a file, in a private window, inside another page's frame) or has not managed
   to within six seconds, and "" while that is being found out. The name of the store is the worker's. */
function canKeep() {
  try { return typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof caches !== "undefined" && !!window.isSecureContext && location.protocol !== "file:" && window.top === window.self; }
  catch { return false; }
}
function useKept() {
  const [kept, setKept] = useState(() => (canKeep() ? "" : "no"));
  useEffect(() => {
    if (kept === "no") return;
    let live = true;
    const say = (v) => { if (live) setKept(v); };
    const giveUp = setTimeout(() => say("no"), 6000);
    navigator.serviceWorker.ready
      .then(() => caches.open("reading-the-eeg-1"))
      .then((store) => store.match(new URL("./", location.href).href))
      .then((hit) => { clearTimeout(giveUp); say(hit ? "yes" : "no"); })
      .catch(() => { clearTimeout(giveUp); say("no"); });
    return () => { live = false; clearTimeout(giveUp); };
  }, []);
  return kept;
}

function useViewport() {
  const read = () => {
    const w = typeof window !== "undefined" ? window.innerWidth || 390 : 390;
    const h = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
    return { w, tall: h >= 900 };
  };
  const [vp, setVp] = useState(read);
  useEffect(() => {
    // a phone toolbar sliding away changes the height on every scroll; only a
    // change of width, or of tall, is worth a render
    const on = () => { const n = read(); setVp((o) => (o.w === n.w && o.tall === n.tall ? o : n)); };
    window.addEventListener("resize", on);
    window.addEventListener("orientationchange", on);
    return () => { window.removeEventListener("resize", on); window.removeEventListener("orientationchange", on); };
  }, []);
  return { w: vp.w, narrow: vp.w < 620, band: bandOf(vp.w), tall: vp.tall };
}

// Two panes on a wide screen: the instrument on the left, held in view, and the
// reading, options and controls on the right scrolling past it.
const paneGrid = { display: "grid", gridTemplateColumns: "minmax(0, 1.12fr) minmax(0, 1fr)", gap: 44, alignItems: "start" };
const paneStick = { position: "sticky", top: 20 };
const listGrid = (cols, gap) => ({ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap });
// instrument heights: the phone keeps its own, the wide panes get the room
const scopeH = (band, narrow, tall, phone, other) =>
  band === "wide" ? (tall ? 180 : 150) : band === "mid" ? 150 : narrow ? phone : other;

/* The way on, pinned to the foot of the screen. A Next that is only reached by
   scrolling past the whole card is a Next nobody sees. Opaque in the theme's
   own ground, so text passing under it is hidden rather than overprinted; in
   the tab shell it stops above the tab bar. Sticky, not fixed, so at the end of
   the card it settles back into place under the last line instead of covering
   it. On a phone it runs edge to edge, like the tab bar. */
function pinStyle(band, inShell, gapTop) {
  const pad = SHELL[band].padX;
  const padB = inShell ? "10px" : "calc(10px + env(safe-area-inset-bottom))";
  const base = { position: "sticky", bottom: inShell ? TABBAR : 0, zIndex: 5, background: P.bg, borderTop: `1px solid ${P.line}` };
  if (band === "wide") return { ...base, margin: `${gapTop}px 0 0`, padding: `12px 0 ${padB}` };
  return { ...base, margin: `${gapTop}px -${pad}px 0`, padding: `10px ${pad}px ${padB}` };
}

// a screen opens at its top: the reader came for the new screen, not for the
// spot they had scrolled to on the old one
function toTop() {
  try { if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0); } catch { /* no window in the test harness */ }
}

/* ---- scope --------------------------------------------------------------- */

// The scope's signal history lives OUTSIDE the component. Only one scope is ever
// on screen, and holding this in refs meant every tab change unmounted it and
// threw away 37.5 s of spectrogram.
const SCOPE = {
  buf: new Float64Array(FS * 12),
  win: new Float64Array(FS * 12),
  wr: 0,
  cols: [],
  epi: "",
  eng: makeEngine(3),
  t: 0,
  acc: 0,
  // v32: the part of a sample that the last frame owed and could not draw, carried to this one
  owed: 0,
  // v31, measurements drawn on the trace: which element is running and since when, its last
  // reading, the last four elements measured (their two ends as scope times, their label and
  // its width), and room for the suppressed stretches found on each frame
  elKind: "", elPer: 0, elT: 0, elLast: -1, elDur: 0, elAmp: 0,
  calN: 0, calT0: new Float64Array(4), calT1: new Float64Array(4), calW: new Float64Array(4), calTxt: ["", "", "", ""],
  sup: new Int32Array(64),
  // v32, a stretch of the real case: which one is running, how many seconds into it, how many samples and
  // how many spectrogram columns have been drawn since it last began (-1 for none), whether that was a
  // second beginning, and what the ribbon shows
  rec: null, recPos: 0, seamN: -1, seamCols: -1, seamAgain: false, ribKey: "",
};

/* v31, a measured span drawn on the trace: a bracket under the record from xa to xb, each
   end carried up to the trace, and the measure written beneath. It is placed from the
   samples on screen, so it keeps clear of the trace at any gain: under the lowest point
   of the record along the span and for `reach` pixels to each side of it. An end that
   lies off the canvas gets no upright, and an empty label is not written. */
function markSpan(ctx, win, start, n, W, H, pol, uvPerPx, dpr, xa, xb, label, tw, px, reach) {
  const ca = Math.max(0, xa), cb = Math.min(W, xb);
  if (cb <= ca) return;
  const k = (n - 1) / W, last = start + n - 1, gap = 6 * dpr;
  let low = 0;
  for (let j = Math.max(start, Math.floor(start + (ca - reach) * k)), e = Math.min(last, Math.ceil(start + (cb + reach) * k)); j <= e; j++) {
    const y = H / 2 - (pol * win[j]) / uvPerPx;
    if (y > low) low = y;
  }
  const yb = Math.round(Math.min(H - px - 5 * dpr, low + gap)) + (dpr % 2) / 2;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  if (xa >= 0) { const y = H / 2 - (pol * win[Math.min(last, Math.round(start + xa * k))]) / uvPerPx; ctx.moveTo(xa, Math.min(y, yb - 4 * dpr)); ctx.lineTo(xa, yb); }
  if (xb <= W) { const y = H / 2 - (pol * win[Math.min(last, Math.round(start + xb * k))]) / uvPerPx; ctx.moveTo(xb, Math.min(y, yb - 4 * dpr)); ctx.lineTo(xb, yb); }
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.moveTo(ca, yb); ctx.lineTo(cb, yb); ctx.stroke();
  if (!label) return;
  const xc = Math.max(tw / 2 + 3 * dpr, Math.min(W - tw / 2 - 3 * dpr, (ca + cb) / 2));
  let lowT = yb;
  for (let j = Math.max(start, Math.floor(start + (xc - tw / 2) * k)), e = Math.min(last, Math.ceil(start + (xc + tw / 2) * k)); j <= e; j++) {
    const y = H / 2 - (pol * win[j]) / uvPerPx;
    if (y > lowT) lowT = y;
  }
  ctx.fillText(label, xc, Math.min(H - px - 2 * dpr, lowT + 3 * dpr));
}

// The spectrogram fills one column every 0.25 s and holds 150 of them, so an
// unprimed scope spends 37.5 s as a small block in the corner of an empty panel
// while the landing text says everything above is live and running. Generate
// that history up front, through the SAME code path the live loop uses, so the
// instrument opens full. Costs one synchronous pass at first mount and nothing
// afterwards — SCOPE is a singleton and this runs once.
function primeScope(cfg) {
  if (SCOPE.cols.length) return;
  const c = resolveCfg(cfg);
  const ch = c.ch ?? 0;
  SCOPE.epi = c.epi || "";
  const step = Math.round(0.25 * FS);
  const buf = SCOPE.buf, win = SCOPE.win;
  // fill the ring buffer first, so no column is computed over silence
  for (let i = 0; i < buf.length; i++) {
    SCOPE.t += 1 / FS;
    buf[SCOPE.wr] = SCOPE.eng(SCOPE.t, c, ch);
    SCOPE.wr = (SCOPE.wr + 1) % buf.length;
  }
  for (let n = 0; n < 150 * step; n++) {
    SCOPE.t += 1 / FS;
    buf[SCOPE.wr] = SCOPE.eng(SCOPE.t, c, ch);
    SCOPE.wr = (SCOPE.wr + 1) % buf.length;
    if ((n + 1) % step === 0) {
      win.set(buf.subarray(SCOPE.wr));
      win.set(buf.subarray(0, SCOPE.wr), buf.length - SCOPE.wr);
      SCOPE.cols.push(spectrum(win.subarray(win.length - WIN_N), NFFT, 3));
    }
  }
}

function Scope({ cfg, trace = 104, spec = 104, onPause, blind }) {
  const traceRef = useRef(null);
  const specRef = useRef(null);
  const lastRef = useRef(0);
  const cfgRef = useRef(cfg);
  const [ro, setRo] = useState({ pp: 0, sef: 0, bsr: 0, sqi: 100, dur: 0, amp: 0, bis: -1, sr: -1, emg: -1, ce: -1, sec: -1 });
  cfgRef.current = cfg;
  const mapRef = useRef(null);
  const blindRef = useRef(blind);
  blindRef.current = blind;

  const NCOL = 150;
  const NBIN = Math.round(40 / DF);

  useEffect(() => {
    let raf;
    const tc = traceRef.current, sc = specRef.current;
    if (!tc || !sc) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const off = document.createElement("canvas");
    off.width = NCOL; off.height = NBIN;
    const octx = off.getContext("2d");
    if (!octx) return;
    const img = octx.createImageData(NCOL, NBIN);

    const fit = (cv) => {
      const r = cv.getBoundingClientRect();
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
      return cv.getContext("2d");
    };
    let tctx = fit(tc), sctx = fit(sc);
    const mc = mapRef.current;
    let mW = 0;
    const onResize = () => { tctx = fit(tc); sctx = fit(sc); mW = mc ? mc.getBoundingClientRect().width : 0; SCOPE.ribKey = ""; };
    window.addEventListener("resize", onResize);
    // a rotation, or a move between layouts, changes the canvas size; watch the
    // canvas itself so it is redrawn at its new width, not stretched
    let obs = null;
    if (typeof ResizeObserver !== "undefined") {
      obs = new ResizeObserver(() => requestAnimationFrame(onResize));
      obs.observe(tc); obs.observe(sc); if (mc) obs.observe(mc);
    }
    primeScope(cfgRef.current);
    // a stretch of the real case begins again whenever a scope is opened on it
    SCOPE.rec = null; SCOPE.ribKey = "";
    // the type the measures are written in, and the width of the one label that never changes
    const calPx = Math.round(12 * dpr), calFont = "600 " + calPx + "px " + MN;
    tctx.font = calFont;
    const supW = tctx.measureText("under 5 µV").width;
    const againW = tctx.measureText("starts again").width;
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const minGap = reduced ? 1000 / 12 : 0;

    const step = (now) => {
      raf = requestAnimationFrame(step);
      if (lastRef.current && now - lastRef.current < minGap) return;
      if (!lastRef.current) lastRef.current = now;
      let dt = (now - lastRef.current) / 1000;
      lastRef.current = now;
      dt = Math.min(dt, 0.1);
      const c = resolveCfg(cfgRef.current);
      if (c.paused) { lastRef.current = now; return; }
      // a seizure begins eight seconds after its pattern is chosen, wherever its 36 s cycle had got to
      if ((c.epi || "") !== SCOPE.epi) { SCOPE.epi = c.epi || ""; setEpiAt(SCOPE.t); }
      // v32, a stretch of the real case is played from its own beginning each time its screen opens.
      // The place is kept, so that a line can mark it on the trace and on the spectrogram.
      const rk = c.custom && c.custom.begin ? c.custom.real : "";
      if (rk !== SCOPE.rec) {
        SCOPE.rec = rk; SCOPE.seamN = -1; SCOPE.seamCols = -1; SCOPE.seamAgain = false; SCOPE.ribKey = "";
        if (rk) { c.custom.begin(SCOPE.t, c.from); SCOPE.seamN = 0; SCOPE.seamCols = 0; SCOPE.recPos = c.custom.pos(SCOPE.t); }
      }
      // An element screen. The clock is moved on to 0.4 s before the next element, so the first
      // one arrives at once, and each element is then measured once, when the whole of it is drawn.
      const tk = c.transient && TRANSIENTS[c.transient.kind] ? c.transient.kind : "";
      const tp = tk ? (c.transient.period ?? 3.0) : 0;
      if (tk !== SCOPE.elKind || tp !== SCOPE.elPer) {
        SCOPE.elKind = tk; SCOPE.elPer = tp; SCOPE.calN = 0; SCOPE.elLast = -1; SCOPE.elDur = 0; SCOPE.elAmp = 0;
        if (tk && tp > 0) { let nx = elementStart(SCOPE.t, c) + tp; while (nx < SCOPE.t + 0.4) nx += tp; SCOPE.t = nx - 0.4; }
        SCOPE.elT = SCOPE.t;
      }

      // v32: the whole samples this frame owes, with the fraction carried on, so that a second of clock draws
      // a second of record. Dropping the fraction drew 120 samples a second, and the trace ran 6 per cent slow.
      SCOPE.owed += dt * FS;
      const nNew = Math.floor(SCOPE.owed);
      SCOPE.owed -= nNew;
      const buf = SCOPE.buf;
      for (let i = 0; i < nNew; i++) {
        SCOPE.t += 1 / FS;
        buf[SCOPE.wr] = SCOPE.eng(SCOPE.t, c, c.ch ?? 0);
        SCOPE.wr = (SCOPE.wr + 1) % buf.length;
      }
      // v32: the spectrogram is moved on by the samples drawn, as on the basics cards, so that a column is the
      // same quarter of a second of record on every screen
      SCOPE.acc += nNew / FS;
      // a stretch that has run to its end starts again, and the place where it did is kept
      if (rk) {
        if (SCOPE.seamN >= 0) SCOPE.seamN += nNew;
        const p = c.custom.pos(SCOPE.t);
        if (p + 1 < SCOPE.recPos) { SCOPE.seamN = Math.round(p * FS); SCOPE.seamCols = 0; SCOPE.seamAgain = true; }
        SCOPE.recPos = p;
      }

      const win = SCOPE.win;
      const wr = SCOPE.wr;
      win.set(buf.subarray(wr));
      win.set(buf.subarray(0, wr), buf.length - wr);

      if (SCOPE.acc >= 0.25) {
        SCOPE.acc -= 0.25;
        const psd = spectrum(win.subarray(win.length - WIN_N), NFFT, 3);
        // v32: a spectrum worked out across the join of two recordings describes neither of them, so for the
        // three seconds after a stretch of the real case begins, or begins again, its columns are left empty
        SCOPE.cols.push(rk && SCOPE.seamN >= 0 && SCOPE.seamN < WIN_N ? null : psd);
        if (SCOPE.seamCols >= 0) SCOPE.seamCols++;
        if (SCOPE.cols.length > NCOL) SCOPE.cols.shift();
        let mx = -1e9, mn = 1e9;
        for (let i = 0; i < win.length; i++) { if (win[i] > mx) mx = win[i]; if (win[i] < mn) mn = win[i]; }
        // An element is measured once, on its own stretch of the record, when the whole of it and
        // 0.15 s after it have been drawn. One whose caption gives a single excursion (a slow
        // wave's down-state, a spike's width) is read by that excursion. The reading stays in the
        // readout until the next element has been measured.
        if (tk) {
          const spec = TRANSIENTS[tk], PAD = 0.15;
          const s = elementStart(SCOPE.t - PAD, c);
          if (s >= SCOPE.elT && s > SCOPE.elLast) {
            SCOPE.elLast = s;
            const i0 = win.length - 1 - Math.round((SCOPE.t - s + PAD) * FS);
            const m = i0 >= 0 ? measureTransient(win.subarray(i0, i0 + Math.round((spec.window + 2 * PAD) * FS) + 1), FS, !!spec.measures) : { amp: 0, dur: 0, from: 0, to: 0 };
            SCOPE.elDur = m.dur; SCOPE.elAmp = m.amp;
            // on the quiet record its width is also drawn under it, and goes with it across the screen
            if (m.amp && c.state === "quiet" && !c.custom) {
              const k = SCOPE.calN % 4, at = SCOPE.t - (win.length - 1 - i0) / FS;
              SCOPE.calT0[k] = at + m.from; SCOPE.calT1[k] = at + m.to;
              SCOPE.calTxt[k] = Math.round(m.dur * 1000) + " ms";
              tctx.font = calFont;
              SCOPE.calW[k] = tctx.measureText(SCOPE.calTxt[k]).width;
              SCOPE.calN++;
            }
          }
        }
        const mon = c.custom && c.custom.mon ? c.custom.mon(SCOPE.t) : null;
        setRo({ pp: mx - mn, sef: sefBand(psd), bsr: measuredBSR(win), sqi: signalQuality(win, psd), dur: SCOPE.elDur, amp: SCOPE.elAmp, bis: mon ? mon.bis : -1, sr: mon ? mon.sr : -1, emg: mon && mon.emg != null ? mon.emg : -1, ce: mon && mon.ce != null ? mon.ce : -1, sec: mon && mon.sec != null ? mon.sec : -1 });
      }

      const W = tc.width, H = tc.height;
      tctx.fillStyle = P.surface;
      tctx.fillRect(0, 0, W, H);
      const secs = c.window ?? 5;
      const n = Math.min(win.length, Math.round(secs * FS));
      const uvPerPx = (c.scale ?? 200) / H;
      tctx.strokeStyle = tint(P.accent, P.gridA);
      tctx.lineWidth = 1;
      for (const uv of [-50, 50]) {
        const y = H / 2 - uv / uvPerPx;
        if (y > 2 && y < H - 2) { tctx.beginPath(); tctx.moveTo(0, y); tctx.lineTo(W, y); tctx.stroke(); }
      }
      // Clinical EEG is drawn negative-up. The engine emits physiological
      // polarity, so the display flips unless the user asks for positive-up.
      const pol = c.polarity === "pos-up" ? 1 : -1;
      const start = win.length - n;
      // v31, measurements drawn on the trace. On a drawn burst suppression, every stretch that
      // stays within 5 µV for half a second or more is found on the samples on screen, and on the
      // half second before them so that a stretch leaving the screen keeps its mark. Each gets a
      // band 5 µV high under the trace, and a bracket beneath it once the trace is drawn.
      const nSup = (c.bsr ?? 0) > 0.005 && c.bsr < 0.99 && !c.custom && !tk && c.state !== "quiet"
        ? suppressedSpans(win, SCOPE.sup, Math.max(0, start - Math.round(0.5 * FS))) : 0;
      if (nSup) {
        tctx.fillStyle = tint(P.accent, 0.3);
        for (let k = 0; k < nSup; k++) {
          const a = Math.max(start, SCOPE.sup[2 * k]), b = SCOPE.sup[2 * k + 1];
          if (b <= a) continue;
          let hi = -1e9, lo = 1e9;
          for (let j = a; j <= b; j++) { if (win[j] > hi) hi = win[j]; if (win[j] < lo) lo = win[j]; }
          const yc = H / 2 - (pol * (hi + lo) / 2) / uvPerPx, hb = 2.5 / uvPerPx;
          tctx.fillRect(((a - start) / (n - 1)) * W, yc - hb, ((b - a) / (n - 1)) * W, 2 * hb);
        }
      }
      // v32: where a stretch of the real case began, the pen is lifted, so the two recordings are not joined by a stroke
      const lift = rk && !SCOPE.seamAgain && SCOPE.seamN > 0 && SCOPE.seamN < n ? n - SCOPE.seamN : -1;
      tctx.strokeStyle = P.ink;
      tctx.lineWidth = Math.max(1, 1.2 * dpr);
      tctx.lineJoin = "round";
      tctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * W;
        const y = H / 2 - (pol * win[start + i]) / uvPerPx;
        if (i === 0 || i === lift) tctx.moveTo(x, y); else tctx.lineTo(x, y);
      }
      tctx.stroke();
      if (nSup || SCOPE.calN) {
        tctx.strokeStyle = P.accent; tctx.fillStyle = P.accent; tctx.lineWidth = dpr;
        tctx.font = calFont; tctx.textAlign = "center"; tctx.textBaseline = "top";
        // every suppressed stretch gets its bracket, and the longest one in view the words
        let best = -1, bestN = 0;
        for (let k = 0; k < nSup; k++) { const len = SCOPE.sup[2 * k + 1] - Math.max(start, SCOPE.sup[2 * k]); if (len > bestN) { bestN = len; best = k; } }
        for (let k = 0; k < nSup; k++) {
          const a = SCOPE.sup[2 * k], b = SCOPE.sup[2 * k + 1];
          if (b <= start) continue;
          // a stretch still running at the right-hand edge has no end yet
          markSpan(tctx, win, start, n, W, H, pol, uvPerPx, dpr, ((a - start) / (n - 1)) * W, b >= win.length - 1 ? W + 1 : ((b - start) / (n - 1)) * W, k === best ? "under 5 µV" : "", supW, calPx, 0);
        }
        // every whole element measured on the quiet record carries its width
        const pps = (W / (n - 1)) * FS;
        for (let k = 0; k < Math.min(SCOPE.calN, 4); k++) {
          const xb = W - (SCOPE.t - SCOPE.calT1[k]) * pps;
          if (xb > 0) markSpan(tctx, win, start, n, W, H, pol, uvPerPx, dpr, W - (SCOPE.t - SCOPE.calT0[k]) * pps, xb, SCOPE.calTxt[k], SCOPE.calW[k], calPx, 6 * dpr);
        }
      }

      // v32, a stretch of the real case: a broken line where it began, and the words where it began again
      if (rk && SCOPE.seamN >= 0) {
        // the middle of the line is put where a stroke of this width covers whole pixels
        const xs = Math.round(W - SCOPE.seamN * (W / (n - 1)) - dpr / 2) + dpr / 2;
        if (xs > 0 && xs < W) {
          tctx.strokeStyle = P.accent; tctx.lineWidth = dpr;
          tctx.setLineDash([3 * dpr, 3 * dpr]);
          tctx.beginPath(); tctx.moveTo(xs, 0); tctx.lineTo(xs, H); tctx.stroke();
          tctx.setLineDash([]);
          if (SCOPE.seamAgain) {
            const right = xs + 5 * dpr + againW < W, tx = right ? xs + 5 * dpr : xs - 5 * dpr - againW;
            tctx.fillStyle = tint(P.surface, 0.86); tctx.fillRect(tx - 2 * dpr, 2 * dpr, againW + 4 * dpr, calPx + 3 * dpr);
            tctx.fillStyle = P.accent; tctx.font = calFont; tctx.textAlign = "left"; tctx.textBaseline = "top";
            tctx.fillText("starts again", tx, 3 * dpr);
          }
        }
      }

      const cols = SCOPE.cols;
      const se = rgbOf(P.specBg);
      const map = c.map === "viridis" ? viridis : jet;
      const lo = -8, hi = 44;
      for (let x = 0; x < NCOL; x++) {
        const col = cols[cols.length - NCOL + x];
        for (let y = 0; y < NBIN; y++) {
          const o = (y * NCOL + x) * 4;
          if (!col) { img.data[o] = se[0]; img.data[o + 1] = se[1]; img.data[o + 2] = se[2]; img.data[o + 3] = 255; continue; }
          const db = 10 * Math.log10(Math.max(1e-6, col[NBIN - 1 - y]));
          const rgb = map((db - lo) / (hi - lo));
          img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      sctx.drawImage(off, 0, 0, sc.width, sc.height);
      // v32, the same place on the spectrogram, counted in the columns drawn since
      if (rk && SCOPE.seamCols > 0 && SCOPE.seamCols < NCOL) {
        // on whole pixels, so that the line is as sharp on a screen of one pixel to the point as on one of two
        const x = Math.round(((NCOL - SCOPE.seamCols) / NCOL) * sc.width), lw = Math.max(1, Math.round(dpr));
        sctx.fillStyle = tint(P.specBg, 0.9); sctx.fillRect(x - lw, 0, 3 * lw, sc.height);
        sctx.fillStyle = P.specInk; sctx.fillRect(x, 0, lw, sc.height);
      }
      // v32, the ribbon over the trace: the whole case, with a mark where the stretch on screen comes from.
      // It is painted again only when the stretch, the width, the colours or the place of the mark change.
      if (mc && rk && !blindRef.current) {
        if (!mW) mW = mc.getBoundingClientRect().width;
        const mx = Math.round(caseX(REAL[rk].t0 + SCOPE.recPos, mW * dpr));
        const key = rk + "|" + mW + "|" + P.name + "|" + (c.map || "") + "|" + mx;
        if (mW && key !== SCOPE.ribKey) {
          SCOPE.ribKey = key;
          const w = Math.round(mW * dpr), h = Math.round(RIBBON * dpr);
          if (mc.width !== w || mc.height !== h) { mc.width = w; mc.height = h; }
          const g = mc.getContext("2d"), pic = g ? casePicture(c.map === "viridis" ? "viridis" : "jet") : null;
          if (pic) {
            g.imageSmoothingEnabled = true;
            g.drawImage(pic, 0, 0, w, h);
            g.fillStyle = P.specBg; g.fillRect(mx - 2 * dpr, 0, 4 * dpr, h);
            g.fillStyle = P.specInk; g.fillRect(mx - dpr, 0, 2 * dpr, h);
          }
        }
      }
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", onResize); if (obs) obs.disconnect(); };
  }, [NBIN]);

  const rc = resolveCfg(cfg);
  // a recording carries its own caption and the monitor's own figures; a drill
  // shows neither, nor the name of the state, until the question is answered
  const real = rc.custom && rc.custom.real ? REAL[rc.custom.real] : null;
  // v32: a stretch of the real case carries the ribbon, a clock and the figures of the pump and the monitor
  const part = real && real.part ? real : null;
  const title = blind ? "Unlabelled record" : (rc.custom ? rc.custom.label : ((STATES[cfg.state] || {}).label || "")) + (cfg.epi && EPI[cfg.epi] ? " · " + EPI[cfg.epi].title : "");
  const chip = { fontFamily: MN, fontSize: 12, letterSpacing: "0.06em", color: P.dim };
  const sqiCol = ro.sqi > 75 ? P.ok : ro.sqi > 45 ? P.accent : P.warn;

  return (
    <div style={{ background: P.surface, borderRadius: 14, overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 13px 5px", gap: 8 }}>
        <span style={{ ...chip, color: P.ink, fontFamily: UI, fontSize: 12.5, fontWeight: 500 }}>{title}</span>
        <span style={chip}>{real || (cfg.ch ?? 0) === 0 ? "frontal" : "occipital"}</span>
      </div>
      {/* Always present, shown only beside a recording. This renderer places
          children by position, so a line that came and went above the two
          canvases would hand the trace's canvas to the spectrogram. */}
      <canvas ref={mapRef} role="img" aria-label={part ? `The whole recording of this case, with a mark at ${part.name.toLowerCase()}, minute ${Math.round(part.t0 / 60)}` : "The whole recording"}
        style={{ display: part && !blind ? "block" : "none", width: "calc(100% - 26px)", height: RIBBON, margin: "0 13px 6px", borderRadius: 3 }} />
      <p style={{ fontFamily: UI, fontSize: 12.5, lineHeight: 1.3, color: P.ink, margin: 0, padding: "0 13px 6px", display: real && !blind ? "block" : "none" }}>
        <span style={{ display: "block" }}>{real ? real.who + (part ? (ro.sec >= 0 ? " · " + caseClock(ro.sec) + " into the recording" : "") : " · " + real.dose) : "·"}</span>
        <span style={{ display: part ? "block" : "none", color: P.accent, marginTop: 2 }}>{part && ro.ce >= 0 ? "Propofol " + ro.ce.toFixed(1) + " µg/ml · BIS " + ro.bis + (ro.sr >= 0 ? " · SR " + ro.sr : "") + " · EMG " + ro.emg : "·"}</span>
      </p>
      <canvas ref={traceRef} role="img" aria-label={`Live EEG trace, ${title}, ${Math.round(ro.pp)} microvolts peak to peak`} style={{ display: "block", width: "100%", height: trace }} />
      <canvas ref={specRef} role="img" aria-label={`Density spectral array, 0 to 40 hertz, spectral edge frequency ${ro.sef.toFixed(1)} hertz`} style={{ display: "block", width: "100%", height: spec }} />
      <div style={{ display: "flex", gap: 12, padding: "2px 13px 4px", flexWrap: "wrap", alignItems: "center" }}>
        <span style={chip}>{Math.round(ro.pp)} µV</span>
        {/* On the isolated-element screen the background is deliberately near
            silent, so a spectral edge and a burst suppression ratio measured
            over it describe the demonstration, not an EEG. The BSR read 33 to
            50 per cent in red beside a K-complex; the element's own duration
            and peak are the readout that screen is for. */}
        {cfg.state === "quiet" ? null : <span style={chip}>SEF95 {ro.sef.toFixed(1)}</span>}
        {cfg.state === "quiet" || real ? null : <span style={{ ...chip, color: ro.bsr > 0.05 ? P.warn : P.dim }}>BSR {(ro.bsr * 100).toFixed(0)}%</span>}
        {real && !part && !blind && ro.bis >= 0 ? <span style={{ ...chip, color: P.accent }}>BIS {ro.bis}</span> : null}
        {real && !part && !blind && ro.sr >= 0 ? <span style={{ ...chip, color: ro.sr > 5 ? P.warn : P.accent }}>SR {ro.sr}</span> : null}
        {cfg.transient && ro.dur > 0 ? (
          <span style={{ ...chip, color: P.accent }}>{Math.round(ro.dur * 1000)} ms · {Math.round(ro.amp)} µV pk</span>
        ) : null}
        {real ? <span style={{ marginLeft: "auto" }} /> : <span style={{ ...chip, color: sqiCol, marginLeft: "auto" }}>Q{Math.round(ro.sqi)}</span>}
        {onPause ? (
          <button onClick={onPause} aria-label={cfg.paused ? "Resume the trace" : "Still the trace"} style={{
            background: "none", border: "none", cursor: "pointer", padding: "0 8px", minHeight: 44,
            fontFamily: MN, fontSize: 11, color: cfg.paused ? P.accent : P.dim,
          }}>{cfg.paused ? "resume" : "still"}</button>
        ) : null}
      </div>
    </div>
  );
}

/* ---- primitives ---------------------------------------------------------- */

/* App installs its theme setter here on render. The alternative was threading
   two props through eight screens to reach one 40px button; this renderer has
   no context API, and there is exactly one App, so a module-level pointer is
   the honest version of the same thing. ThemeButton holds no state of its own —
   the re-render that follows a change comes from App, and the button simply
   reads P.name again on the way through. */
let setThemeFromAnywhere = () => {};

function ThemeButton() {
  const keys = Object.keys(THEMES);
  const next = keys[(keys.indexOf(P.name) + 1) % keys.length];
  return (
    <button onClick={() => setThemeFromAnywhere(next)} title={`Switch to ${THEMES[next].label}`}
      aria-label={`Switch to the ${THEMES[next].label} theme`} style={{
        background: P.surface2, border: "none", borderRadius: 10, width: 44, height: 44,
        cursor: "pointer", flexShrink: 0, padding: 0,
        display: "inline-flex", alignItems: "center", justifyContent: "center",
      }}>
      {/* the swatch is the thing itself: the ground and the ink of the theme you
          are in, split down the middle. Not a sun and a moon — this programme
          has no icon set and is not about to acquire one for a single control. */}
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8.4" fill={P.surface} stroke={P.dim} strokeWidth="1.4" />
        <path d="M10 1.6 A8.4 8.4 0 0 1 10 18.4 Z" fill={P.ink} />
      </svg>
    </button>
  );
}

/* An outbound link is not an outbound FETCH. The page still needs no network to
   run; tapping one opens a new tab on a deliberate action. The build gate now
   distinguishes the two, and the privacy wording says so. */
function Link({ href, children, style }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer"
      style={{ color: P.accent, textDecoration: "underline",
               textUnderlineOffset: 2, ...(style || {}) }}>{children}</a>
  );
}
/* Every outbound destination is a literal here, so the build can audit the list
   rather than guess at a runtime-built string. A site not on it simply is not
   tappable — it fails safe rather than opening somewhere unaudited. */
const OUTBOUND = {
  "youtube.com/@eegforanesthesia3954": "https://youtube.com/@eegforanesthesia3954",
  "pedseeg.com": "https://pedseeg.com",
  "ganeshsivasankara.com/reading-the-clot": "https://ganeshsivasankara.com/reading-the-clot/",
  "ganeshsivasankara.com/cannulation-geometry": "https://ganeshsivasankara.com/cannulation-geometry/",
  "ganeshsivasankara.com/how-the-ai-works": "https://ganeshsivasankara.com/how-the-ai-works/",
  "ganeshsivasankara.com/work.html": "https://ganeshsivasankara.com/work.html",
};

/* The way back to the author's site, at the top of the two opening screens: the
   platform's own back idiom, a chevron and the place it returns to, in the accent.
   It is the one link that opens in the same tab, because it goes back to the site
   a visitor came from rather than out to another one. Its address is taken from
   OUTBOUND, so the list of destinations stays the single place to audit. It rises into the
   page's top margin, and clears the status bar when the page runs from the home screen. */
function SiteBack() {
  return (
    <div style={{ marginTop: "max(-10px, calc(env(safe-area-inset-top, 0px) - 20px))", marginBottom: 6 }}>
      <a href={OUTBOUND["ganeshsivasankara.com/work.html"]} aria-label="Back to ganeshsivasankara.com" style={{
        display: "inline-flex", alignItems: "center", gap: 5, minHeight: 44, marginLeft: -1,
        fontFamily: UI, fontSize: 15, fontWeight: 600, color: P.accent, textDecoration: "none",
      }}>
        <span aria-hidden="true" style={{ fontSize: 24, lineHeight: 1, fontWeight: 400, position: "relative", top: -1 }}>‹</span>
        ganeshsivasankara.com
      </a>
    </div>
  );
}
const DOI_RE = /\b(10\.\d{4,9}\/[^\s,;)\]]+)/;
// render a line of prose with any doi inside it turned into a link
function withDoi(text, key) {
  // every doi in the string becomes a link, not only the first: the paediatric
  // set in Sources carries two in its text and both were plain
  const out = [];
  let rest = text, n = 0;
  for (;;) {
    const m = DOI_RE.exec(rest);
    if (!m) { out.push(rest); break; }
    out.push(rest.slice(0, m.index));
    out.push(React.createElement(Link, { href: "https://doi.org/" + m[1], key: "d" + key + "-" + n++ }, m[1]));
    rest = rest.slice(m.index + m[1].length);
  }
  return out.length === 1 ? text : out;
}

function Btn({ children, onClick, kind = "ghost", full, size = "md" }) {
  const base = {
    fontFamily: UI, fontWeight: 600, cursor: "pointer", borderRadius: 12,
    minHeight: size === "lg" ? 52 : 44, padding: size === "lg" ? "0 22px" : "0 16px",
    fontSize: size === "lg" ? 16 : 14.5, width: full ? "100%" : undefined,
    display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8,
  };
  const kinds = {
    primary: { background: P.accent, color: P.bg, border: "none" },
    ghost: { background: "transparent", color: P.ink, border: `1px solid ${P.line}` },
    quiet: { background: P.surface2, color: P.ink, border: "none" },
  };
  return <button style={{ ...base, ...kinds[kind] }} onClick={onClick}>{children}</button>;
}

/* Spikes and seizures. A pattern rides on whatever record is running; the single spike
   is shown alone on the quiet background, as the other elements are. */
function EpiControls({ cfg, setCfg }) {
  const alone = !!(cfg.transient && cfg.transient.kind === "spike");
  const cur = alone ? "alone" : cfg.epi && EPI[cfg.epi] ? cfg.epi : "none";
  const on = (k) => setCfg({ ...cfg, epi: k, transient: null, band: null, ...(cfg.state === "quiet" ? { state: "sevoflurane", age: 5, window: 8, scale: 400 } : {}) });
  const drawn = cur !== "alone" && cur !== "none" && !EPI[cur].sourced;
  const line = alone ? "One spike · width and size measured on published traces"
    : cur === "none" ? "" : EPI[cur].label + (drawn ? " · drawn from the definition, no recording copied" : " · spacing and size measured on published traces");
  return (
    <div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 10 }}>
        <Pill active={alone} onClick={() => setCfg({ ...cfg, epi: null, band: null, casePos: null, combo: null, state: "quiet", transient: { kind: "spike", period: 3.0 }, window: 4, scale: 300 })}>One spike</Pill>
        {Object.entries(EPI).map(([k, v]) => (
          <Pill key={k} active={cur === k} onClick={() => on(k)}>{v.label}</Pill>
        ))}
        <Pill active={cur === "none"} onClick={() => on(null)}>None</Pill>
      </div>
      <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.45, color: drawn ? P.warn : P.ink, margin: 0, display: line ? "block" : "none" }}>{line || "·"}</p>
    </div>
  );
}

function Pill({ children, active, onClick }) {
  return (
    <button onClick={onClick} style={{
      fontFamily: UI, fontSize: 13, fontWeight: 500, cursor: "pointer",
      borderRadius: 999, minHeight: 44, padding: "0 15px",
      background: active ? P.accent : P.surface2, color: active ? P.bg : P.dim, border: "none",
    }}>{children}</button>
  );
}

function Slider({ label, value, min, max, step, onChange, fmt }) {
  return (
    <label style={{ display: "block", marginBottom: 16 }}>
      <span style={{ display: "flex", justifyContent: "space-between", fontFamily: UI, fontSize: 13, color: P.dim, marginBottom: 9 }}>
        <span>{label}</span><span style={{ color: P.accent, fontFamily: MN, fontSize: 12.5 }}>{fmt(value)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={`${label}, currently ${fmt(value)}`}
        onChange={(e) => onChange(parseFloat(e.target.value))} />
    </label>
  );
}

function Ring({ done, total, size = 54 }) {
  const r = (size - 6) / 2, cx = size / 2, circ = 2 * Math.PI * r;
  const frac = total ? done / total : 0;
  return (
    <svg width={size} height={size} style={{ flexShrink: 0 }} role="img" aria-label={`${done} of ${total} modules complete`}>
      <circle cx={cx} cy={cx} r={r} fill="none" stroke={P.line} strokeWidth="4" />
      <circle cx={cx} cy={cx} r={r} fill="none" stroke={P.accent} strokeWidth="4" strokeLinecap="round"
        strokeDasharray={`${circ * frac} ${circ}`} transform={`rotate(-90 ${cx} ${cx})`} />
      <text x={cx} y={cx + 5} textAnchor="middle" style={{ fontFamily: UI, fontSize: 15, fontWeight: 600, fill: P.ink }}>{done}</text>
    </svg>
  );
}

function Dots({ n, i }) {
  return (
    <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
      {Array.from({ length: n }, (_, k) => (
        <span key={k} style={{
          height: 4, borderRadius: 2, flex: k === i ? "0 0 18px" : "0 0 4px",
          background: k === i ? P.accent : k < i ? P.dim : P.line,
        }} />
      ))}
    </div>
  );
}

/* ---- controls ------------------------------------------------------------ */

function ArtefactControls({ cfg, setCfg }) {
  const art = cfg.art || {};
  const set = (k, v) => setCfg({ ...cfg, art: { ...art, [k]: v } });
  return (
    <div>
      {[["emg", "Frontalis EMG", "physiological"], ["eye", "Blink / eye movement", "physiological"],
        ["mains", "Mains interference", "technical"], ["pop", "Electrode pop / drift", "technical"]].map(([k, l, kind]) => (
        <Slider key={k} label={`${l} · ${kind}`} value={art[k] || 0} min={0} max={1} step={0.05}
          onChange={(v) => set(k, v)} fmt={(v) => `${Math.round(v * 100)}%`} />
      ))}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Pill active={(art.mainsHz || 50) === 50} onClick={() => set("mainsHz", 50)}>50 Hz</Pill>
        <Pill active={(art.mainsHz || 50) === 60} onClick={() => set("mainsHz", 60)}>60 Hz</Pill>
        <Pill onClick={() => setCfg({ ...cfg, art: {} })}>Clear</Pill>
      </div>
    </div>
  );
}

function CaseScrubber({ cfg, setCfg }) {
  const p = cfg.casePos ?? 0;
  const ph = casePhase(p);
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
        <span style={{ fontFamily: UI, fontSize: 15, fontWeight: 600, color: P.accent }}>{ph.n}</span>
        <span style={{ fontFamily: MN, fontSize: 11.5, color: P.dim }}>{Math.round(p * 100)}%</span>
      </div>
      <input type="range" min={0} max={1} step={0.005} value={p} aria-label={`Position through the case, currently ${ph.n}`}
        onChange={(e) => setCfg({ ...cfg, casePos: parseFloat(e.target.value) })} />
      <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.5, color: P.ink, margin: "10px 0 12px" }}>{ph.d}</p>
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4, WebkitOverflowScrolling: "touch" }}>
        {CASE_KEYS.map((k) => (
          <button key={k.n} onClick={() => setCfg({ ...cfg, casePos: k.p })} style={{
            fontFamily: UI, fontSize: 12.5, whiteSpace: "nowrap", cursor: "pointer",
            borderRadius: 999, minHeight: 44, padding: "0 14px", border: "none",
            background: Math.abs(p - k.p) < 0.02 ? P.accent : P.surface2,
            color: Math.abs(p - k.p) < 0.02 ? P.bg : P.dim,
          }}>{k.n}</button>
        ))}
      </div>
    </div>
  );
}

function ComboControls({ cfg, setCfg }) {
  const cur = cfg.combo || "propofol+remifentanil";
  const c = COMBOS[cur];
  return (
    <div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 12 }}>
        {Object.entries(COMBOS).map(([k, v]) => (
          <Pill key={k} active={cur === k} onClick={() => setCfg({ ...cfg, combo: k, casePos: null })}>{v.label}</Pill>
        ))}
      </div>
      <div style={{ background: P.surface2, borderRadius: 12, padding: "12px 14px" }}>
        <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
          color: c.sourced ? P.ok : P.warn, margin: "0 0 5px" }}>
          {c.sourced ? "Sourced" : "Teaching interpolation"}
        </p>
        <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.5, color: P.ink, margin: 0 }}>{c.note}</p>
      </div>
    </div>
  );
}

function BandControls({ cfg, setCfg }) {
  const cur = cfg.band || "alpha";
  const b = BAND_DEMO[cur];
  return (
    <div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 12 }}>
        {Object.entries(BAND_DEMO).map(([k, v]) => (
          <Pill key={k} active={cur === k} onClick={() => setCfg({ ...cfg, band: k, transient: null, epi: null, casePos: null, combo: null })}>{v.label}</Pill>
        ))}
      </div>
      <div style={{ background: P.surface2, borderRadius: 12, padding: "12px 14px" }}>
        <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: P.accent, margin: "0 0 5px" }}>
          {b.band} · {b.lo} to {b.hi} Hz · {Math.round(1000 / b.f)} ms a cycle
        </p>
        <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.5, color: P.ink, margin: 0 }}>{b.note}</p>
      </div>
    </div>
  );
}

function ElementControls({ cfg, setCfg }) {
  const kind = (cfg.transient && !TRANSIENTS[cfg.transient.kind].epi && cfg.transient.kind) || "kcomplex";
  const spec = TRANSIENTS[kind];
  return (
    <div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 12 }}>
        {Object.entries(TRANSIENTS).filter(([k, v]) => !v.epi).map(([k, v]) => (
          <Pill key={k} active={kind === k}
            onClick={() => setCfg({ ...cfg, state: "quiet", epi: null, transient: { kind: k, period: 3.0 } })}>{v.label}</Pill>
        ))}
      </div>
      <div style={{ background: P.surface2, borderRadius: 12, padding: "12px 14px", marginBottom: 12 }}>
        <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
          color: spec.sourced ? P.ok : P.warn, margin: "0 0 5px" }}>
          {spec.label} · {spec.measures || "duration"} {Math.round(spec.dur * 1000)} ms{spec.sourced ? "" : " · criterion not in a held source"}
        </p>
        <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.5, color: P.ink, margin: 0 }}>{spec.note}</p>
      </div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
        <Pill active={(cfg.polarity || "neg-up") === "neg-up"} onClick={() => setCfg({ ...cfg, polarity: "neg-up" })}>Negative up</Pill>
        <Pill active={cfg.polarity === "pos-up"} onClick={() => setCfg({ ...cfg, polarity: "pos-up" })}>Positive up</Pill>
        <Pill onClick={() => setCfg({ ...cfg, transient: null, state: "nrem2" })}>See it in NREM 2</Pill>
      </div>
    </div>
  );
}

function casePicture(mapName) {
  const key = mapName + "|" + P.name;
  if (_case.key === key && _case.cv) return _case.cv;
  const C = REAL_CASE, T = caseTracks();
  const cv = document.createElement("canvas");
  cv.width = C.cols; cv.height = C.bins;
  const g = cv.getContext("2d");
  if (!g) return null;
  const img = g.createImageData(C.cols, C.bins), map = mapName === "viridis" ? viridis : jet, bg = rgbOf(P.specBg);
  for (let x = 0; x < C.cols; x++) {
    let top = 0;
    for (let y = 0; y < C.bins; y++) if (T.dsa[x * C.bins + y] > top) top = T.dsa[x * C.bins + y];
    for (let y = 0; y < C.bins; y++) {
      const o = ((C.bins - 1 - y) * C.cols + x) * 4;
      const rgb = top < 20 ? bg : map(T.dsa[x * C.bins + y] / 255);
      img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  _case.key = key; _case.cv = cv;
  return cv;
}

/* v32, the strip of the whole case. From the top: a mark for each of the eight stretches, the spectrogram,
   the monitor's BIS with 40 to 60 shaded, the pump's propofol estimate with each level that held written on
   it, and the minutes of the recording. The names of the rows are in a gutter on the left, so that the plot
   to the right of it is one clock for all three. */
const RIBBON = 14;
// two sizes: the phone's, and a taller one with larger type where the strip has the width of a tablet or a desk
const STRIPS = {
  phone: { gut: 58, tick: 10, spec: 40, gap: 4, bis: 24, prop: 26, axis: 14, h: 122, small: 11, name: 12 },
  wide: { gut: 66, tick: 12, spec: 64, gap: 5, bis: 32, prop: 32, axis: 16, h: 166, small: 12, name: 13 },
};
function drawCaseStrip(cv, cur, mapName, S) {
  const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.round(S.h * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext("2d");
  if (!g) return;
  const C = REAL_CASE, T = caseTracks();
  const gx = S.gut * dpr, pw = W - gx;
  const X = (sec) => gx + caseX(sec, pw);
  const y1 = S.tick * dpr, y2 = y1 + S.spec * dpr, y3 = y2 + S.gap * dpr, y4 = y3 + S.bis * dpr, y5 = y4 + S.gap * dpr, y6 = y5 + S.prop * dpr;
  const small = Math.round(S.small * dpr) + "px " + MN, name = "600 " + Math.round(S.name * dpr) + "px " + UI;
  g.fillStyle = P.surface; g.fillRect(0, 0, W, H);
  const pic = casePicture(mapName);
  g.imageSmoothingEnabled = true;
  if (pic) g.drawImage(pic, gx, y1, pw, y2 - y1);
  // the gutter
  g.textAlign = "right"; g.textBaseline = "middle";
  g.fillStyle = P.dim; g.font = small;
  g.fillText("40 Hz", gx - 6 * dpr, y1 + 6 * dpr); g.fillText("0", gx - 6 * dpr, y2 - 5 * dpr);
  g.fillText("µg/ml", gx - 6 * dpr, y6 - 6 * dpr); g.fillText("minutes", gx - 6 * dpr, y6 + (S.axis / 2 + 2) * dpr);
  g.fillStyle = P.ink; g.font = name;
  g.fillText("BIS", gx - 6 * dpr, (y3 + y4) / 2); g.fillText("Propofol", gx - 6 * dpr, y5 + 7 * dpr);
  // the monitor's BIS, from 20 to 100, with 40 to 60 shaded
  const yB = (v) => y4 - ((Math.max(20, Math.min(100, v)) - 20) / 80) * (y4 - y3);
  g.fillStyle = tint(P.ink, 0.05); g.fillRect(gx, y3, pw, y4 - y3);
  g.fillStyle = tint(P.ink, 0.11); g.fillRect(gx, yB(60), pw, yB(40) - yB(60));
  g.strokeStyle = P.ink; g.lineWidth = 1.5 * dpr; g.lineJoin = "round";
  g.beginPath();
  let pen = false;
  for (let c = 0; c < C.cols; c++) {
    if (T.bis[c] === 255) { pen = false; continue; }
    const x = gx + ((c + 0.5) / C.cols) * pw, y = yB(T.bis[c]);
    if (pen) g.lineTo(x, y); else g.moveTo(x, y);
    pen = true;
  }
  g.stroke();
  // the pump's propofol estimate, from 0 to 6.5 so that a level can be written over its own step
  const yP = (v) => y6 - (v / 6.5) * (y6 - y5), cw = pw / C.cols;
  g.fillStyle = tint(P.ink, 0.05); g.fillRect(gx, y5, pw, y6 - y5);
  g.fillStyle = tint(P.ink, 0.2);
  for (let c = 0; c < C.cols; c++) if (T.ce[c] !== 255 && T.ce[c] > 0) { const y = yP(T.ce[c] / 40); g.fillRect(gx + c * cw, y, cw + 0.5, y6 - y); }
  g.beginPath();
  pen = false;
  for (let c = 0; c < C.cols; c++) {
    if (T.ce[c] === 255) { pen = false; continue; }
    const x = gx + (c + 0.5) * cw, y = yP(T.ce[c] / 40);
    if (pen) g.lineTo(x, y); else g.moveTo(x, y);
    pen = true;
  }
  g.stroke();
  // the minutes of the recording
  g.font = small; g.textAlign = "center";
  g.fillStyle = P.dim; g.strokeStyle = P.dim; g.lineWidth = dpr;
  for (let m = 15; m * 60 < C.t0 + C.cols * C.colSecs; m += 15) {
    const x = X(m * 60);
    g.beginPath(); g.moveTo(x, y6); g.lineTo(x, y6 + 3 * dpr); g.stroke();
    g.fillText(String(m), x, y6 + (S.axis / 2 + 2) * dpr);
  }
  // a mark for each stretch along the top edge, and the stretch on screen carried down through all three rows
  for (const k of CASE_PARTS) {
    const x = Math.round(X(REAL[k].t0 + REAL[k].n / FS / 2));
    if (k !== cur) { g.fillStyle = P.dim; g.fillRect(x - dpr, 4 * dpr, 2 * dpr, y1 - 5 * dpr); continue; }
    g.fillStyle = P.specBg; g.fillRect(x - 2 * dpr, y1, 4 * dpr, y2 - y1);
    g.fillStyle = P.specInk; g.fillRect(x - dpr, y1, 2 * dpr, y2 - y1);
    g.fillStyle = P.accent; g.fillRect(x - 2 * dpr, 0, 4 * dpr, y1 - dpr); g.fillRect(x - dpr, y3, 2 * dpr, y6 - y3);
  }
  // each level that held, written over its own step on a plate of the row's ground, so the mark passes behind it
  g.font = small; g.textAlign = "center";
  for (const [a, b, v] of C.levels) {
    const txt = v.toFixed(1), x = gx + ((a + b + 1) / 2) * cw, hh = (S.small / 2) * dpr, y = yP(v) - hh - dpr, tw = g.measureText(txt).width + 4 * dpr;
    g.fillStyle = P.surface; g.fillRect(x - tw / 2, y - hh, tw, 2 * hh);
    g.fillStyle = tint(P.ink, 0.05); g.fillRect(x - tw / 2, Math.max(y5, y - hh), tw, y + hh - Math.max(y5, y - hh));
    g.fillStyle = P.ink; g.fillText(txt, x, y);
  }
}

function CaseStrip({ cfg, setCfg }) {
  const ref = useRef(null);
  const cur = cfg.real && cfg.rec && REAL[cfg.rec] && REAL[cfg.rec].part ? cfg.rec : CASE_PARTS[0];
  const i = CASE_PARTS.indexOf(cur), R = REAL[cur];
  const mapName = cfg.map === "viridis" ? "viridis" : "jet";
  const S = STRIPS[useViewport().band === "phone" ? "phone" : "wide"];
  // a stretch chosen here starts from its beginning, with the trace running
  const go = (k) => setCfg({ ...cfg, rec: k, real: true, ch: 0, paused: false });
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const draw = () => drawCaseStrip(cv, cur, mapName, S);
    draw();
    window.addEventListener("resize", draw);
    // a redraw asked for by a change of size waits for the next frame; it is called off when this stretch is
    // left, so that it cannot arrive late and paint the mark of the stretch before over the mark of this one
    let obs = null, frame = 0;
    if (typeof ResizeObserver !== "undefined") { obs = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); }); obs.observe(cv); }
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", draw); if (obs) obs.disconnect(); };
  }, [cur, mapName, P.name, S]);
  const pick = (e) => {
    const cv = ref.current;
    if (!cv) return;
    const r = cv.getBoundingClientRect(), pw = Math.max(1, r.width - S.gut);
    const k = casePartAt(REAL_CASE.t0 + ((e.clientX - r.left - S.gut) / pw) * REAL_CASE.cols * REAL_CASE.colSecs);
    if (k !== cur) go(k);
  };
  const arrow = (to, glyph, label) => (
    <button onClick={() => (to ? go(to) : null)} disabled={!to} aria-label={label} style={{
      background: P.surface2, border: "none", borderRadius: 10, width: 48, height: 44, flexShrink: 0,
      color: P.ink, opacity: to ? 1 : 0.4, fontSize: 19, cursor: to ? "pointer" : "default",
    }}>{glyph}</button>
  );
  return (
    <div style={{ background: P.surface, borderRadius: 12, padding: "11px 12px 10px" }}>
      <canvas ref={ref} onClick={pick} role="img"
        aria-label={`The whole case from minute 2 to minute ${Math.round((REAL_CASE.t0 + REAL_CASE.cols * REAL_CASE.colSecs) / 60)}: spectrogram, BIS and propofol level, with a mark at ${R.name.toLowerCase()}, minute ${Math.round(R.t0 / 60)}`}
        style={{ display: "block", width: "100%", height: S.h, cursor: "pointer" }} />
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 9 }}>
        {arrow(i > 0 ? CASE_PARTS[i - 1] : null, "‹", "The stretch before this one")}
        <span style={{ flex: 1, minWidth: 0, textAlign: "center" }}>
          <span style={{ display: "block", fontFamily: UI, fontSize: 15, fontWeight: 600, color: P.ink }}>{R.name}</span>
          <span style={{ display: "block", fontFamily: MN, fontSize: 11.5, color: P.dim, marginTop: 1 }}>{i + 1} of {CASE_PARTS.length} · minute {Math.round(R.t0 / 60)}</span>
        </span>
        {arrow(i < CASE_PARTS.length - 1 ? CASE_PARTS[i + 1] : null, "›", "The stretch after this one")}
      </div>
    </div>
  );
}

/* v33, the strip of the case for Your turn. The spectrogram runs only as far as the minute on screen, and the
   monitor's BIS and the pump's estimate are kept back. Once a choice is made, all three are drawn on to `to`, the end
   of what followed, with a mark where the minute on screen ended. Rows, sizes and colours are the case strip's own. */
function drawReplayStrip(cv, at, to, mapName, S) {
  const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.round(S.h * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext("2d");
  if (!g) return;
  const C = REAL_CASE, T = caseTracks();
  const gx = S.gut * dpr, pw = W - gx, cw = pw / C.cols;
  const X = (sec) => gx + caseX(sec, pw);
  const y1 = S.tick * dpr, y2 = y1 + S.spec * dpr, y3 = y2 + S.gap * dpr, y4 = y3 + S.bis * dpr, y5 = y4 + S.gap * dpr, y6 = y5 + S.prop * dpr;
  const small = Math.round(S.small * dpr) + "px " + MN, name = "600 " + Math.round(S.name * dpr) + "px " + UI;
  // the last whole column of ten seconds that ends by `end`: nothing after the minute on screen is drawn before a choice
  const end = to > at ? to : at, last = Math.min(C.cols - 1, Math.floor((end - C.t0) / C.colSecs) - 1), xe = gx + (last + 1) * cw;
  g.fillStyle = P.surface; g.fillRect(0, 0, W, H);
  g.fillStyle = tint(P.ink, 0.05); g.fillRect(gx, y1, pw, y2 - y1); g.fillRect(gx, y3, pw, y4 - y3); g.fillRect(gx, y5, pw, y6 - y5);
  const pic = casePicture(mapName);
  if (pic && last >= 0) {
    g.save(); g.beginPath(); g.rect(gx, y1, xe - gx, y2 - y1); g.clip();
    g.imageSmoothingEnabled = true; g.drawImage(pic, gx, y1, pw, y2 - y1);
    g.restore();
  }
  // the gutter, as on the case strip
  g.textAlign = "right"; g.textBaseline = "middle";
  g.fillStyle = P.dim; g.font = small;
  g.fillText("40 Hz", gx - 6 * dpr, y1 + 6 * dpr); g.fillText("0", gx - 6 * dpr, y2 - 5 * dpr);
  g.fillText("µg/ml", gx - 6 * dpr, y6 - 6 * dpr); g.fillText("minutes", gx - 6 * dpr, y6 + (S.axis / 2 + 2) * dpr);
  g.fillStyle = P.ink; g.font = name;
  g.fillText("BIS", gx - 6 * dpr, (y3 + y4) / 2); g.fillText("Propofol", gx - 6 * dpr, y5 + 7 * dpr);
  // where the minute on screen ended, along the top edge and down through the three rows; drawn before the levels,
  // which are written on plates of their row's ground so that the mark passes behind them, as on the case strip
  const xa = Math.round(X(at));
  const markAt = () => { g.fillStyle = P.accent; g.fillRect(xa - 2 * dpr, 0, 4 * dpr, y1 - dpr); g.fillRect(xa - dpr, y1, 2 * dpr, y6 - y1); };
  if (to > at) {
    // the monitor's BIS, from 20 to 100, with 40 to 60 shaded, as far as `to`
    const yB = (v) => y4 - ((Math.max(20, Math.min(100, v)) - 20) / 80) * (y4 - y3);
    g.fillStyle = tint(P.ink, 0.11); g.fillRect(gx, yB(60), xe - gx, yB(40) - yB(60));
    g.strokeStyle = P.ink; g.lineWidth = 1.5 * dpr; g.lineJoin = "round";
    g.beginPath();
    let pen = false;
    for (let c = 0; c <= last; c++) {
      if (T.bis[c] === 255) { pen = false; continue; }
      const x = gx + (c + 0.5) * cw, y = yB(T.bis[c]);
      if (pen) g.lineTo(x, y); else g.moveTo(x, y);
      pen = true;
    }
    g.stroke();
    // the pump's propofol estimate, from 0 to 6.5, with each level that held written over the part of it shown
    const yP = (v) => y6 - (v / 6.5) * (y6 - y5);
    g.fillStyle = tint(P.ink, 0.2);
    for (let c = 0; c <= last; c++) if (T.ce[c] !== 255 && T.ce[c] > 0) { const y = yP(T.ce[c] / 40); g.fillRect(gx + c * cw, y, cw + 0.5, y6 - y); }
    g.beginPath();
    pen = false;
    for (let c = 0; c <= last; c++) {
      if (T.ce[c] === 255) { pen = false; continue; }
      const x = gx + (c + 0.5) * cw, y = yP(T.ce[c] / 40);
      if (pen) g.lineTo(x, y); else g.moveTo(x, y);
      pen = true;
    }
    g.stroke();
    markAt();
    g.font = small; g.textAlign = "center";
    for (const [a, b, v] of C.levels) {
      if (a > last) continue;
      const txt = v.toFixed(1), x = gx + ((a + Math.min(b, last) + 1) / 2) * cw, hh = (S.small / 2) * dpr, y = yP(v) - hh - dpr, tw = g.measureText(txt).width + 4 * dpr;
      g.fillStyle = P.surface; g.fillRect(x - tw / 2, y - hh, tw, 2 * hh);
      g.fillStyle = tint(P.ink, 0.05); g.fillRect(x - tw / 2, Math.max(y5, y - hh), tw, y + hh - Math.max(y5, y - hh));
      g.fillStyle = P.ink; g.fillText(txt, x, y);
    }
  } else {
    // kept back until a choice is made: the words go in the wider of the two spans either side of the mark
    markAt();
    g.font = small; g.textAlign = "center"; g.fillStyle = P.dim;
    const room = 8 * dpr, l0 = gx + room, l1 = xa - room, r0 = xa + room, r1 = gx + pw - room;
    const xt = r1 - r0 >= l1 - l0 ? (r0 + r1) / 2 : (l0 + l1) / 2;
    g.fillText("shown once you choose", xt, (y3 + y4) / 2);
    g.fillText("shown once you choose", xt, (y5 + y6) / 2);
  }
  // the minutes of the recording
  g.font = small; g.textAlign = "center";
  g.fillStyle = P.dim; g.strokeStyle = P.dim; g.lineWidth = dpr;
  for (let m = 15; m * 60 < C.t0 + C.cols * C.colSecs; m += 15) {
    const x = X(m * 60);
    g.beginPath(); g.moveTo(x, y6); g.lineTo(x, y6 + 3 * dpr); g.stroke();
    g.fillText(String(m), x, y6 + (S.axis / 2 + 2) * dpr);
  }
}

function ReplayStrip({ at, to, mapName }) {
  const ref = useRef(null);
  const S = STRIPS[useViewport().band === "phone" ? "phone" : "wide"];
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const draw = () => drawReplayStrip(cv, at, to, mapName, S);
    draw();
    window.addEventListener("resize", draw);
    let obs = null, frame = 0;
    if (typeof ResizeObserver !== "undefined") { obs = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); }); obs.observe(cv); }
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", draw); if (obs) obs.disconnect(); };
  }, [at, to, mapName, P.name, S]);
  const mins = (sec) => Math.round(sec / 60);
  return (
    <div style={{ background: P.surface, borderRadius: 12, padding: "11px 12px 10px" }}>
      <canvas ref={ref} role="img"
        aria-label={to > at ? `The case from minute 2 to minute ${mins(to)}: spectrogram, BIS and propofol level, with a mark at minute ${mins(at)}` : `The case from minute 2 to minute ${mins(at)}: the spectrogram only, with the BIS and the propofol level kept back until you choose`}
        style={{ display: "block", width: "100%", height: S.h }} />
    </div>
  );
}

function Control({ which, cfg, setCfg }) {
  if (which === "band") return <BandControls cfg={cfg} setCfg={setCfg} />;
  if (which === "element") return <ElementControls cfg={cfg} setCfg={setCfg} />;
  if (which === "epi") return <EpiControls cfg={cfg} setCfg={setCfg} />;
  if (which === "bsr") return <Slider label="Depth · burst suppression ratio" value={cfg.bsr || 0} min={0} max={1} step={0.05} onChange={(v) => setCfg({ ...cfg, bsr: v })} fmt={(v) => `${Math.round(v * 100)}%`} />;
  if (which === "age") return <Slider label="Patient age" value={cfg.age} min={0.08} max={95} step={0.08} onChange={(v) => setCfg({ ...cfg, age: v })} fmt={(v) => (v < 1 ? `${Math.round(v * 12)} mo` : `${Math.round(v)} yr`)} />;
  if (which === "art") return <ArtefactControls cfg={cfg} setCfg={setCfg} />;
  if (which === "case") return <CaseScrubber cfg={cfg} setCfg={setCfg} />;
  if (which === "combo") return <ComboControls cfg={cfg} setCfg={setCfg} />;
  if (which === "realcase") return <CaseStrip cfg={cfg} setCfg={setCfg} />;
  if (which === "real") return (
    <div style={{ display: "flex", gap: 8 }}>
      <Pill active={!!cfg.real} onClick={() => setCfg({ ...cfg, real: true, ch: 0 })}>Real recording</Pill>
      <Pill active={!cfg.real} onClick={() => setCfg({ ...cfg, real: false })}>Drawn version</Pill>
    </div>
  );
  if (which === "display") return (
    <div>
      <Slider label="Trace window" value={cfg.window} min={2} max={10} step={1} onChange={(v) => setCfg({ ...cfg, window: v })} fmt={(v) => `${v} s`} />
      <Slider label="Vertical scale" value={cfg.scale} min={40} max={500} step={10} onChange={(v) => setCfg({ ...cfg, scale: v })} fmt={(v) => `${v} µV`} />
    </div>
  );
  return null;
}


/* ---- drill scheduling ----------------------------------------------------
   A three-box Leitner queue. An item answered correctly moves up a box and is
   seen less often; a wrong answer sends it back to box 1. Items you have never
   seen come first. Replaces "next record = idx + 1", which showed every item
   once, in the same order, forever.                                          */

function nextDrill(prog, currentIdx, pool) {
  const box = (prog.drill && prog.drill.box) || {};
  const candidates = pool.map((d, i) => i).filter((i) => i !== currentIdx);
  const unseen = candidates.filter((i) => box[i] === undefined);
  if (unseen.length) return unseen[Math.floor(Math.random() * unseen.length)];
  // weight by box: box 1 is four times as likely as box 3
  const weights = candidates.map((i) => 1 / Math.max(1, box[i] || 1) ** 2);
  const total = weights.reduce((a, w) => a + w, 0);
  let r = Math.random() * total;
  for (let k = 0; k < candidates.length; k++) { r -= weights[k]; if (r <= 0) return candidates[k]; }
  return candidates[0];
}

function scoreDrill(prog, idx, right, mod) {
  const d = prog.drill || {};
  const box = { ...(d.box || {}) };
  box[idx] = right ? Math.min(3, (box[idx] || 1) + 1) : 1;
  const byMod = { ...(d.byMod || {}) };
  const m = byMod[mod] || { seen: 0, right: 0 };
  byMod[mod] = { seen: m.seen + 1, right: m.right + (right ? 1 : 0) };
  return { ...prog, drill: { ...d, seen: (d.seen || 0) + 1, right: (d.right || 0) + (right ? 1 : 0), box, byMod } };
}

/* ---- screens ------------------------------------------------------------- */

function Landing({ onStart, onSkip, onPrimer, band = "phone", tall }) {
  const mins = MODULES.reduce((a, m) => a + m.mins, 0);
  const kept = useKept();
  const wide = band === "wide";
  // These four are the first prose anyone reads, and one of them is the promise
  // that nothing is downloaded. Full strength, like every other paragraph.
  const fact = { fontFamily: UI, fontSize: 14.5, lineHeight: 1.5, color: P.ink, margin: "0 0 9px", paddingLeft: 15, position: "relative" };
  const dot = { position: "absolute", left: 0, top: 8, width: 5, height: 5, borderRadius: 3, background: P.accent };
  const sh = wide ? (tall ? 180 : 150) : band === "mid" ? 140 : 112;
  const scope = <Scope cfg={{ state: "propofol", ch: 0, age: 40, bsr: 0, window: 5, scale: 220, map: "jet", art: {} }} trace={sh} spec={sh} />;
  const eyebrow = (
    <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "18px 0 8px" }}>
      <p style={{ flex: 1, minWidth: 0, fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: P.accent, margin: 0 }}>
        A teaching instrument
      </p>
      <ThemeButton />
    </div>
  );
  const title = (
    <h1 style={{ fontFamily: UI, fontSize: wide ? 36 : 30, fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.1, margin: "0 0 12px" }}>
      Reading the EEG
    </h1>
  );
  const lede = (
    <p style={{ fontFamily: UI, fontSize: 17, lineHeight: 1.45, color: P.ink, margin: "0 0 22px" }}>
      {COUNT_WORD[MODULES.length] || MODULES.length} modules on the raw EEG and the density spectral array, for anaesthetists learning to read
      the brain rather than the number. Everything above is live and running now.
    </p>
  );
  const byline = (
    <div style={wide
      ? { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }
      : { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", padding: "0 0 20px", marginBottom: 20, borderBottom: `1px solid ${P.line}` }}>
      <span style={{ fontFamily: UI, fontSize: 15, fontWeight: 600, color: P.ink }}>{AUTHOR}</span>
      <span style={{ fontFamily: UI, fontSize: 13.5, color: P.dim }}>{CREDENTIALS}</span>
    </div>
  );
  const before = (
    <div style={{ background: P.surface, borderRadius: 14, padding: wide ? "20px 22px" : "16px 17px", marginBottom: 18 }}>
      <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: "0 0 11px" }}>Before you start</p>
      <p style={fact}><span style={dot} />{MODULES.length} modules, {mins} minutes, designed for separate sittings. It remembers where you stopped.</p>
      <p style={fact}><span style={dot} />Every waveform is synthesised from published parameters, apart from the recordings from real patients, each of which is labelled as real. It teaches recognition, not acquisition, and it is not a patient.</p>
      <p style={fact}><span style={dot} />{kept === "no" ? "Nothing is downloaded and nothing is sent anywhere. Your progress stays on this device." : "It keeps a copy of itself on this device, so it opens without a signal. Nothing is sent anywhere, and your progress stays on this device."} Links to other sites open in a new tab, and only if you tap one.</p>
      <p style={{ ...fact, margin: 0 }}><span style={dot} />Mapped to the ESAIC 2026 learning outcomes, but it cannot certify you against them.</p>
    </div>
  );
  const start = <Btn kind="primary" size="lg" full onClick={onPrimer}>Start with the basics</Btn>;
  const know = (
    <div style={{ marginTop: 10 }}>
      <Btn kind="ghost" full onClick={onStart}>I know the vocabulary — start at module 01</Btn>
    </div>
  );
  const skip = (
    <div style={{ marginTop: 10 }}>
      <Btn kind="ghost" full onClick={onSkip}>I already read raw EEG — skip the foundations</Btn>
    </div>
  );
  const reopen = (
    <p style={{ fontFamily: UI, fontSize: 13, lineHeight: 1.5, color: P.dim, margin: "16px 0 0", textAlign: "center" }}>
      You can reopen this from More.
    </p>
  );
  if (wide) {
    // the live instrument and the title on one side, the way in on the other
    return (
      <div>
        <SiteBack />
        <div style={{ ...paneGrid, gap: 56, minHeight: "calc(100vh - 168px)", alignContent: "center" }}>
          <div>{scope}{eyebrow}{title}{lede}{byline}</div>
          <div>{before}{start}{know}{skip}{reopen}</div>
        </div>
      </div>
    );
  }
  return (
    <div>
      <SiteBack />
      {scope}
      {eyebrow}
      {title}
      {lede}
      {byline}
      {before}
      {start}
      {know}
      {skip}
      {reopen}
    </div>
  );
}

function Home({ prog, onOpen, onSession, onReplay, band = "phone" }) {
  const cols = band === "wide" ? 3 : band === "mid" ? 2 : 1;
  const done = Object.keys(prog.done).length;
  const resume = prog.last && MODULES[prog.last.mi] ? prog.last : null;
  const nextIdx = resume ? resume.mi : MODULES.findIndex((m) => !prog.done[m.id]);
  const next = MODULES[nextIdx === -1 ? MODULES.length - 1 : nextIdx];
  const mins = MODULES.filter((m) => !prog.done[m.id]).reduce((a, m) => a + m.mins, 0);
  return (
    <div>
      <SiteBack />
      <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 20 }}>
        <Ring done={done} total={MODULES.length} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 style={{ fontFamily: UI, fontSize: 21, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>Reading the EEG</h1>
          <p style={{ fontFamily: UI, fontSize: 13.5, color: P.dim, margin: "3px 0 0" }}>
            {done ? `${done} of ${MODULES.length} done · ${mins} min left` : `${MODULES.length} modules · ${mins} min`}
          </p>
        </div>
        <ThemeButton />
      </div>

      <button onClick={() => (WHATS_NEW.open === "replay" && onReplay ? onReplay() : onOpen(MODULES.findIndex((m) => m.id === WHATS_NEW.open), 0))} style={{
        width: "100%", textAlign: "left", cursor: "pointer", background: "transparent", border: `1px solid ${P.line}`,
        borderRadius: 12, padding: "11px 14px", marginBottom: 14, minHeight: 44,
        fontFamily: UI, fontSize: 14.5, lineHeight: 1.4, color: P.ink,
      }}>
        <span style={{ color: P.accent, fontWeight: 700 }}>New in {VERSION}</span> · {WHATS_NEW.text}
      </button>

      <button onClick={() => onOpen(MODULES.indexOf(next), resume ? resume.pi : 0)} style={{
        width: "100%", textAlign: "left", cursor: "pointer", border: "none",
        background: P.surface, borderRadius: 16, padding: "16px 17px", marginBottom: 22,
        display: "flex", alignItems: "center", gap: 15,
      }}>
        <span style={{ fontFamily: NUM, fontSize: 38, lineHeight: 1, color: P.accent, fontWeight: 500 }}>{next.n}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, marginBottom: 3 }}>
            {resume ? `Resume · point ${resume.pi + 1}` : done ? "Continue" : "Start here"}
          </span>
          <span style={{ display: "block", fontFamily: UI, fontSize: 17, fontWeight: 600, color: P.ink, lineHeight: 1.25 }}>{next.title}</span>
          <span style={{ display: "block", fontFamily: UI, fontSize: 13, color: P.dim, marginTop: 3 }}>{next.mins} min · {next.points.length} points</span>
        </span>
      </button>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 10 }}>
        <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: 0 }}>All modules</p>
        <button onClick={() => onOpen(5, 0)} style={{
          background: "none", border: "none", cursor: "pointer", padding: "6px 0",
          fontFamily: UI, fontSize: 13, fontWeight: 600, color: P.accent, minHeight: 44,
        }}>Skip the foundations ›</button>
      </div>
      <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.ink, margin: "0 0 12px", maxWidth: cols > 1 ? 760 : undefined }}>
        Modules 01 to 05 are foundations — why to look, the two displays, the bands, morphology and artefacts.
        If you already read raw EEG, start at Awake, and asleep.
      </p>
      <div style={cols > 1 ? listGrid(cols, 8) : { display: "flex", flexDirection: "column", gap: 7 }}>
        {MODULES.map((m, i) => {
          const isDone = !!prog.done[m.id];
          return (
            <button key={m.id} onClick={() => onOpen(i)} style={{
              width: "100%", textAlign: "left", cursor: "pointer", border: "none",
              background: P.surface, borderRadius: 12, padding: "13px 15px",
              display: "flex", alignItems: "center", gap: 13, minHeight: 56,
            }}>
              <span style={{ fontFamily: NUM, fontSize: 19, color: isDone ? P.ok : P.dim, width: 26, flexShrink: 0 }}>{m.n}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontFamily: UI, fontSize: 15.5, fontWeight: 600, color: P.ink, lineHeight: 1.3 }}>{m.title}</span>
                <span style={{ display: "block", fontFamily: UI, fontSize: 12.5, color: P.dim, marginTop: 2 }}>{m.mins} min · {m.codes.join(" ")}</span>
              </span>
              {isDone ? <span style={{ color: P.ok, fontSize: 16 }} aria-label="complete">✓</span> : null}
            </button>
          );
        })}
      </div>
      <div style={{ marginTop: 18, maxWidth: cols > 1 ? 420 : undefined }}>
        <Btn kind="ghost" full onClick={onSession}>Run as a teaching session</Btn>
        {onReplay ? <div style={{ marginTop: 10 }}><Btn kind="ghost" full onClick={onReplay}>Your turn: the real case</Btn></div> : null}
      </div>
    </div>
  );
}

function ModuleScreen({ mi, pi, setPi, cfg, setCfg, onBack, onDone, onReplay, narrow, band = "phone", tall }) {
  const [notes, setNotes] = useState(false);
  const mod = MODULES[mi];
  const pt = mod.points[Math.min(pi, mod.points.length - 1)];
  const last = pi === mod.points.length - 1;
  const ref = REFS[pt.r];
  const wide = band === "wide";
  const sh = scopeH(band, narrow, tall, 96, 132);
  const header = (
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
        <button onClick={onBack} aria-label="Back to all modules" style={{
          background: P.surface2, border: "none", borderRadius: 10, width: 44, height: 44,
          color: P.ink, fontSize: 19, cursor: "pointer", flexShrink: 0,
        }}>‹</button>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontFamily: UI, fontSize: 15.5, fontWeight: 600, lineHeight: 1.25,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{mod.title}</span>
          <span style={{ display: "block", fontFamily: MN, fontSize: 11.5, color: P.dim, marginTop: 1 }}>{mod.n} · {pi + 1} of {mod.points.length}</span>
        </span>
        <ThemeButton />
        <button onClick={() => setNotes(!notes)} aria-label="Teaching notes" style={{
          background: notes ? P.accent : P.surface2, border: "none", borderRadius: 10, minWidth: 44, height: 44,
          color: notes ? P.bg : P.dim, fontFamily: UI, fontSize: 12.5, fontWeight: 700, cursor: "pointer", flexShrink: 0,
        }}>T</button>
      </div>
  );

  const notesEl = notes ? (
        <div style={{ background: P.surface, borderRadius: 12, padding: "13px 15px", marginBottom: 14, borderLeft: `3px solid ${P.accent}` }}>
          <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.accent, margin: "0 0 6px" }}>Teaching notes</p>
          <p style={{ fontFamily: UI, fontSize: 15, lineHeight: 1.55, color: P.ink, margin: "0 0 8px" }}>{mod.prompt}</p>
          <p style={{ fontFamily: MN, fontSize: 12, color: P.dim, margin: 0 }}>{mod.codes.join(" · ")}</p>
        </div>
  ) : null;

  const scope = <Scope cfg={cfg} trace={sh} spec={sh} onPause={() => setCfg({ ...cfg, paused: !cfg.paused })} />;

  const dots = <div style={{ margin: wide && !notes ? "4px 0 14px" : "16px 0 14px" }}><Dots n={mod.points.length} i={pi} /></div>;

  const text = <p style={{ fontFamily: UI, fontSize: narrow ? 18.5 : 21, lineHeight: 1.42, fontWeight: 500, margin: "0 0 14px", letterSpacing: "-0.01em" }}>{pt.t}</p>;

  const look = pt.look ? (
        <div style={{ background: P.surface, borderRadius: 12, padding: "12px 14px", marginBottom: 16 }}>
          <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.accent, margin: "0 0 5px" }}>Look for</p>
          <p style={{ fontFamily: UI, fontSize: 15, lineHeight: 1.5, color: P.ink, margin: 0 }}>{pt.look}</p>
        </div>
  ) : null;

  const ctrlTop = pt.ctrl === "real" || (wide && pt.ctrl === "realcase") ? <div style={{ marginTop: 10 }}><Control which={pt.ctrl} cfg={cfg} setCfg={setCfg} /></div> : null;
  const ctrl = pt.ctrl && !ctrlTop ? <div style={{ marginBottom: 14 }}><Control which={pt.ctrl} cfg={cfg} setCfg={setCfg} /></div> : null;

  const chans = pt.cfg.rec ? null : (
      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <Pill active={(cfg.ch ?? 0) === 0} onClick={() => setCfg({ ...cfg, ch: 0 })}>Frontal</Pill>
        <Pill active={cfg.ch === 1} onClick={() => setCfg({ ...cfg, ch: 1 })}>Occipital</Pill>
      </div>
  );

  const refLine = (
      <p style={{ fontFamily: MN, fontSize: 11.5, color: ref && ref.ok ? P.dim : P.warn, margin: "0 0 16px" }}>
        {ref ? ref.s + (ref.ok ? "" : " · flagged") : ""}
      </p>
  );

  // v33: the last point of A real case leads on to Your turn, where the same record is played without its figures
  const replayBtn = mod.id === "realcase" && last && onReplay ? (
      <div style={{ marginBottom: 14 }}><Btn kind="ghost" full onClick={onReplay}>Your turn: replay this case</Btn></div>
  ) : null;

  const nav = (
      <div style={{ ...pinStyle(band, true, 0), display: "flex", gap: 10 }}>
        {pi > 0 ? <Btn kind="quiet" onClick={() => setPi(pi - 1)}>Back</Btn> : null}
        <div style={{ flex: 1 }}>
          <Btn kind="primary" size="lg" full onClick={() => (last ? onDone() : setPi(pi + 1))}>
            {last ? "Finish module" : "Next"}
          </Btn>
        </div>
      </div>
  );

  if (wide) {
    return (
      <div>
        {header}
        <div style={paneGrid}>
          <div style={paneStick}>{scope}{ctrlTop}</div>
          <div>{notesEl}{dots}{text}{look}{ctrl}{chans}{refLine}{replayBtn}{nav}</div>
        </div>
      </div>
    );
  }
  return (
    <div>
      {header}
      {notesEl}
      {scope}
      {ctrlTop}
      {dots}
      {text}
      {look}
      {ctrl}
      {chans}
      {refLine}
      {replayBtn}
      {nav}
    </div>
  );
}

function DrillScreen({ prog, persist, cfg, setCfg, narrow, only, onDone, band = "phone", tall }) {
  const pool = only ? DRILLS.filter((d) => d.mod === only) : DRILLS;
  const [idx, setIdx] = useState(() => (only ? 0 : (prog.drill && prog.drill.idx) || 0));
  const [picked, setPicked] = useState(null);
  const [asked, setAsked] = useState(0);
  // A module check draws its questions in a fresh random order on every visit,
  // so the same three no longer come up in the same order each time. In a check
  // idx counts along that order; in the open drill it is the item itself.
  const [order] = useState(() => {
    const o = pool.map((_, i) => i);
    for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = o[i]; o[i] = o[j]; o[j] = t; }
    return o;
  });
  const at = (i) => (only ? order[i % order.length] : i % pool.length);
  const d = pool[at(idx)];
  const load = (i) => {
    const nd = pool[at(i)];
    setIdx(i % pool.length); setPicked(null);
    setCfg((c) => ({ ...c, bsr: 0, age: 40, ch: 0, art: {}, casePos: null, combo: null, transient: null, epi: null, band: null, rec: null, real: null, polarity: 'neg-up', window: 5, scale: 200, from: null, ...nd.cfg }));
  };
  useEffect(() => { load(idx); }, []); // eslint-disable-line
  const answer = (o) => {
    if (picked) return;
    setPicked(o);
    setAsked(asked + 1);
    const globalIdx = DRILLS.indexOf(d);
    const p = scoreDrill(prog, globalIdx, o === d.a, d.mod);
    persist({ ...p, drill: { ...p.drill, idx: only ? p.drill.idx : idx } });
  };
  const pct = prog.drill.seen ? Math.round((prog.drill.right / prog.drill.seen) * 100) : null;
  // a new record is a new screen: open it at the top, with the trace in view
  useEffect(() => { toTop(); }, [idx]);
  const wide = band === "wide";
  const sh = scopeH(band, narrow, tall, 96, 132);
  const header = (
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
        <h1 style={{ flex: 1, minWidth: 0, fontFamily: UI, fontSize: 21, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
          {only ? "Module check" : "Drill"}
        </h1>
        <span style={{ fontFamily: MN, fontSize: 12, color: P.dim, flexShrink: 0 }}>
          {pct !== null ? `${prog.drill.right}/${prog.drill.seen} · ${pct}%` : "no attempts"}
        </span>
        <ThemeButton />
      </div>
  );
  const scope = <Scope cfg={cfg} trace={sh} spec={sh} blind={!picked} />;
  const body = (
    <div>
      <p style={{ fontFamily: MN, fontSize: 11, color: P.dim, margin: wide ? "2px 0 8px" : "14px 0 8px" }}>
        {only ? `Question ${asked + (picked ? 0 : 1)} · module ${d.mod}` : `Module ${d.mod} · box ${(prog.drill.box || {})[DRILLS.indexOf(d)] || 1} of 3`}
      </p>
      <p style={{ fontFamily: UI, fontSize: narrow ? 18.5 : 21, fontWeight: 600, lineHeight: 1.35, margin: "0 0 16px", letterSpacing: "-0.01em" }}>{d.q}</p>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
        {d.opts.map((o) => {
          const isA = picked && o === d.a;
          const isW = picked && o === picked && o !== d.a;
          return (
            <button key={o} onClick={() => answer(o)} style={{
              width: "100%", textAlign: "left", cursor: picked ? "default" : "pointer",
              minHeight: 52, padding: "13px 16px", borderRadius: 12, fontFamily: UI,
              fontSize: 15.5, fontWeight: 500, lineHeight: 1.35,
              background: isA ? tint(P.ok, 0.14) : isW ? tint(P.warn, 0.14) : P.surface,
              color: isA ? P.ok : isW ? P.warn : P.ink,
              border: `1px solid ${isA ? P.ok : isW ? P.warn : "transparent"}`,
            }}>{o}</button>
          );
        })}
      </div>
      {picked ? (
        <div style={{ background: P.surface, borderRadius: 12, padding: "13px 15px", marginBottom: 16 }}>
          <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase",
            color: picked === d.a ? P.ok : P.warn, margin: "0 0 6px" }}>
            {picked === d.a ? "Correct" : `Answer: ${d.a}`}
          </p>
          <p style={{ fontFamily: UI, fontSize: 15, lineHeight: 1.55, margin: 0 }}>{d.why}</p>
        </div>
      ) : null}
      <div style={pinStyle(band, true, 0)}>
        {only && asked >= Math.min(3, pool.length) && picked ? (
          <Btn kind="primary" size="lg" full onClick={onDone}>Finish check</Btn>
        ) : (
          <Btn kind="primary" size="lg" full onClick={() => load(only ? idx + 1 : nextDrill(prog, DRILLS.indexOf(d), DRILLS))}>
            Next record
          </Btn>
        )}
      </div>
    </div>
  );
  if (wide) {
    return (
      <div>
        {header}
        <div style={paneGrid}>
          <div style={paneStick}>{scope}</div>
          {body}
        </div>
      </div>
    );
  }
  return (
    <div>
      {header}
      {scope}
      {body}
    </div>
  );
}

/* v33, Your turn on the real case: a stretch at a time, its scope blind and its strip kept back, a choice, and then
   what was done, what the monitor read and what followed. Opened from the home screen, from New in, and from the
   last point of A real case. The calls are not stored and nothing is scored. */
function Replay({ cfg, setCfg, narrow, band = "phone", tall, onExit }) {
  const [idx, setIdx] = useState(0);
  const [calls, setCalls] = useState([]);
  const over = idx >= REPLAY.length;
  const m = REPLAY[Math.min(idx, REPLAY.length - 1)], R = REAL[m.rec];
  const at = R.t0 + R.n / FS;
  const picked = over ? null : calls[idx] || null;
  // each stretch plays from its own beginning, at the scale and with the settings it has in A real case
  useEffect(() => {
    if (over) return;
    setCfg((c) => ({ ...c, bsr: 0, age: 38, ch: 0, art: {}, casePos: null, combo: null, transient: null, epi: null, band: null, polarity: "neg-up", window: 5, scale: 300, from: null, state: "propofol", rec: m.rec, real: true, paused: false }));
  }, [idx]); // eslint-disable-line
  useEffect(() => { toTop(); }, [idx]);
  const choose = (k) => { if (picked || over) return; const n = calls.slice(); n[idx] = k; setCalls(n); };
  const leave = () => { setCfg((c) => ({ ...c, paused: false })); onExit(); };
  const wide = band === "wide";
  const sh = scopeH(band, narrow, tall, 96, 132);
  const label = (k) => (REPLAY_CHOICES.find((c) => c[0] === k) || ["", ""])[1];
  const eyebrow = { fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.accent, margin: "0 0 5px" };
  const body = { fontFamily: UI, fontSize: 15, lineHeight: 1.5, color: P.ink, margin: "0 0 12px" };
  const header = (
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
        <button onClick={leave} aria-label="Back to all modules" style={{
          background: P.surface2, border: "none", borderRadius: 10, width: 44, height: 44,
          color: P.ink, fontSize: 19, cursor: "pointer", flexShrink: 0,
        }}>‹</button>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontFamily: UI, fontSize: 15.5, fontWeight: 600, lineHeight: 1.25,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Your turn: the real case</span>
          <span style={{ display: "block", fontFamily: MN, fontSize: 11.5, color: P.dim, marginTop: 1 }}>{over ? "summary" : `${idx + 1} of ${REPLAY.length}`}</span>
        </span>
        <ThemeButton />
      </div>
  );

  if (over) {
    return (
      <div>
        {header}
        <h1 style={{ fontFamily: UI, fontSize: 21, fontWeight: 700, margin: "4px 0 12px", letterSpacing: "-0.02em" }}>Your four calls</h1>
        <div style={{ background: P.surface, borderRadius: 12, padding: "2px 15px", marginBottom: 16, maxWidth: wide ? 640 : undefined }}>
          {REPLAY.map((q, i) => (
            <div key={q.rec} style={{ display: "flex", gap: 14, alignItems: "baseline", padding: "11px 0", borderTop: i ? `1px solid ${P.line}` : "none" }}>
              <span style={{ fontFamily: MN, fontSize: 12, color: P.dim, width: 52, flexShrink: 0 }}>{q.min} min</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontFamily: UI, fontSize: 15, lineHeight: 1.4, color: P.ink }}>You: {calls[i] ? label(calls[i]) : "no call"}</span>
                <span style={{ display: "block", fontFamily: UI, fontSize: 15, lineHeight: 1.4, color: P.accent }}>Done: {q.short}</span>
              </span>
            </div>
          ))}
        </div>
        <p style={{ ...body, lineHeight: 1.55, margin: "0 0 18px", maxWidth: wide ? 640 : undefined }}>
          This is one anaesthetist's record of one patient. It shows what was done and what followed, not what should have been done, and it does not say why.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: wide ? 420 : undefined }}>
          <Btn kind="primary" size="lg" full onClick={() => { setCalls([]); setIdx(0); }}>Go through it again</Btn>
          <Btn kind="ghost" full onClick={leave}>Back to all modules</Btn>
        </div>
      </div>
    );
  }

  const scope = <Scope cfg={cfg} trace={sh} spec={sh} blind onPause={() => setCfg({ ...cfg, paused: !cfg.paused })} />;
  // on a wide screen the strip stands under the scope; on a phone it comes under the choice, where what followed is drawn
  const strip = <div style={{ margin: wide ? "10px 0 0" : "0 0 16px" }}><ReplayStrip at={at} to={picked ? m.to : 0} mapName={cfg.map === "viridis" ? "viridis" : "jet"} /></div>;
  // Always present, shown on the first moment only: this renderer places children by position.
  const intro = (
      <p style={{ ...body, margin: wide ? "2px 0 12px" : "14px 0 0", display: idx === 0 ? "block" : "none" }}>
        The BIS and the pump's estimate stay hidden until you choose.
      </p>
  );
  const dots = <div style={{ margin: wide ? "4px 0 14px" : "16px 0 14px" }}><Dots n={REPLAY.length} i={idx} /></div>;
  const say = <p style={{ fontFamily: UI, fontSize: narrow ? 18.5 : 21, lineHeight: 1.42, fontWeight: 500, margin: "0 0 14px", letterSpacing: "-0.01em" }}>{m.say}</p>;
  const ask = <p style={{ fontFamily: UI, fontSize: 15.5, fontWeight: 700, lineHeight: 1.35, color: P.ink, margin: "0 0 10px" }}>{REPLAY_Q}</p>;
  const options = (
      <div role="group" aria-label={REPLAY_Q} style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
        {REPLAY_CHOICES.map(([k, l]) => {
          const mine = picked === k, did = !!picked && m.done === k;
          return (
            <button key={k} onClick={() => choose(k)} aria-pressed={mine} style={{
              width: "100%", textAlign: "left", cursor: picked ? "default" : "pointer",
              minHeight: 52, padding: "12px 16px", borderRadius: 12, fontFamily: UI,
              fontSize: 15.5, fontWeight: 500, lineHeight: 1.35, background: P.surface, color: P.ink,
              border: `1px solid ${did ? P.accent : mine ? P.ink : "transparent"}`,
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
            }}>
              <span>{l}</span>
              <span style={{ fontFamily: MN, fontSize: 11.5, lineHeight: 1.3, textAlign: "right", color: did ? P.accent : P.dim }}>
                {did && mine ? "Your call · " + m.tag : did ? m.tag : mine ? "Your call" : ""}
              </span>
            </button>
          );
        })}
      </div>
  );
  const reveal = picked ? (
      <div style={{ background: P.surface, borderRadius: 12, padding: "13px 15px 1px", marginBottom: 16 }}>
        <p style={eyebrow}>What was done</p>
        <p style={body}>{m.did}</p>
        <p style={eyebrow}>During this minute</p>
        <p style={body}>{m.mon}</p>
        <p style={eyebrow}>What followed</p>
        <p style={body}>{m.after}</p>
        <p style={{ fontFamily: MN, fontSize: 12, lineHeight: 1.45, color: P.dim, margin: "0 0 12px" }}>The strip now runs on to minute {Math.round(m.to / 60)}, with the BIS and the propofol.</p>
      </div>
  ) : null;
  const nav = picked ? (
      <div style={pinStyle(band, true, 0)}>
        <Btn kind="primary" size="lg" full onClick={() => setIdx(idx + 1)}>{idx < REPLAY.length - 1 ? "Next moment" : "See your four calls"}</Btn>
      </div>
  ) : null;

  if (wide) {
    return (
      <div>
        {header}
        <div style={paneGrid}>
          <div style={paneStick}>{scope}{strip}</div>
          <div>{intro}{dots}{say}{ask}{options}{reveal}{nav}</div>
        </div>
      </div>
    );
  }
  return (
    <div>
      {header}
      {scope}
      {intro}
      {dots}
      {say}
      {ask}
      {options}
      {strip}
      {reveal}
      {nav}
    </div>
  );
}

function BenchScreen({ cfg, setCfg, narrow, band = "phone", tall }) {
  const wide = band === "wide";
  const section = { fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: "22px 0 10px" };
  const sh = band === "wide" ? (tall ? 190 : 160) : band === "mid" ? 150 : narrow ? 104 : 140;
  const header = (
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
        <h1 style={{ flex: 1, fontFamily: UI, fontSize: 21, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>Bench</h1>
        <ThemeButton />
      </div>
  );
  const scope = <Scope cfg={cfg} trace={sh} spec={sh} />;
  const controls = (
    <div>
      <p style={wide ? { ...section, marginTop: 2 } : section}>State or agent</p>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
        {Object.keys(STATES).filter((k) => k !== "quiet").map((s) => (
          <Pill key={s} active={cfg.state === s && !cfg.combo && cfg.casePos == null}
            onClick={() => setCfg({ ...cfg, state: s, combo: null, casePos: null })}>{STATES[s].label}</Pill>
        ))}
      </div>
      <p style={section}>One band at a time</p>
      <BandControls cfg={cfg} setCfg={setCfg} />
      <p style={section}>Waveform elements</p>
      <ElementControls cfg={cfg} setCfg={setCfg} />
      <p style={section}>Spikes and seizures</p>
      <EpiControls cfg={cfg} setCfg={setCfg} />
      <p style={section}>Combinations</p>
      <ComboControls cfg={cfg} setCfg={setCfg} />
      <p style={section}>The case</p>
      <CaseScrubber cfg={cfg} setCfg={setCfg} />
      <p style={section}>Artefacts</p>
      <ArtefactControls cfg={cfg} setCfg={setCfg} />
      <p style={section}>Display</p>
      <Slider label="Patient age" value={cfg.age} min={0.08} max={95} step={0.08} onChange={(v) => setCfg({ ...cfg, age: v })} fmt={(v) => (v < 1 ? `${Math.round(v * 12)} mo` : `${Math.round(v)} yr`)} />
      <Slider label="Burst suppression ratio" value={cfg.bsr || 0} min={0} max={1} step={0.05} onChange={(v) => setCfg({ ...cfg, bsr: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
      <Slider label="Trace window" value={cfg.window} min={2} max={10} step={1} onChange={(v) => setCfg({ ...cfg, window: v })} fmt={(v) => `${v} s`} />
      <Slider label="Vertical scale" value={cfg.scale} min={40} max={500} step={10} onChange={(v) => setCfg({ ...cfg, scale: v })} fmt={(v) => `${v} µV`} />
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
        <Pill active={(cfg.ch ?? 0) === 0} onClick={() => setCfg({ ...cfg, ch: 0 })}>Frontal</Pill>
        <Pill active={cfg.ch === 1} onClick={() => setCfg({ ...cfg, ch: 1 })}>Occipital</Pill>
        <Pill active={cfg.map === "jet"} onClick={() => setCfg({ ...cfg, map: "jet" })}>Jet</Pill>
        <Pill active={cfg.map === "viridis"} onClick={() => setCfg({ ...cfg, map: "viridis" })}>Viridis</Pill>
      </div>
      <p style={{ fontFamily: UI, fontSize: 14, lineHeight: 1.55, color: P.ink, marginTop: 18 }}>
        Jet is the map used in the source papers and on most clinical monitors, so it is the default. Viridis is
        perceptually uniform. Learn on jet, because that is what theatre shows you.
      </p>
    </div>
  );
  if (wide) {
    return (
      <div>
        {header}
        <div style={paneGrid}>
          <div style={paneStick}>{scope}</div>
          {controls}
        </div>
      </div>
    );
  }
  return (
    <div>
      {header}
      {scope}
      {controls}
    </div>
  );
}

function RefScreen({ band = "phone" }) {
  const [open, setOpen] = useState(LOOKUP[0].id);
  const wide = band === "wide";
  const header = (
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <h1 style={{ flex: 1, fontFamily: UI, fontSize: 21, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>Reference</h1>
        <ThemeButton />
      </div>
  );
  const intro = (
      <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.ink, margin: "0 0 16px", maxWidth: wide ? 760 : undefined }}>
        Criteria and what a finding is consistent with. It does not tell you what to do — that judgement is yours and your department's.
      </p>
  );
  const cardEl = (card) => {
        const isOpen = open === card.id;
        const ref = REFS[card.r];
        return (
          <div key={card.id} style={{ background: P.surface, borderRadius: 14, marginBottom: 8, overflow: "hidden" }}>
            <button onClick={() => setOpen(isOpen ? null : card.id)} aria-label={card.title} style={{
              width: "100%", textAlign: "left", background: "transparent", border: "none", cursor: "pointer",
              minHeight: 54, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12,
              fontFamily: UI, fontSize: 16, fontWeight: 600, color: P.ink,
            }}>
              <span style={{ flex: 1 }}>{card.title}</span>
              <span style={{ color: P.accent, fontSize: 15, transform: isOpen ? "rotate(90deg)" : "none", display: "inline-block" }}>›</span>
            </button>
            {isOpen ? (
              <div style={{ padding: "0 16px 14px" }}>
                {card.rows.map((row) => (
                  <div key={row[0]} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "7px 0", borderTop: `1px solid ${P.line}` }}>
                    <span style={{ fontFamily: UI, fontSize: 14.5, color: P.dim, flex: "0 0 42%", lineHeight: 1.35 }}>{row[0]}</span>
                    <span style={{ fontFamily: UI, fontSize: 14.5, fontWeight: 600, color: P.ink, flex: 1, lineHeight: 1.35 }}>{row[1]}</span>
                  </div>
                ))}
                {card.foot ? (
                  <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.ink, margin: "11px 0 0", paddingTop: 10, borderTop: `1px solid ${P.line}` }}>{card.foot}</p>
                ) : null}
                <p style={{ fontFamily: MN, fontSize: 11, color: ref && ref.ok ? P.dim : P.warn, margin: "9px 0 0" }}>
                  {ref ? ref.s + (ref.ok ? "" : " · flagged") : ""}
                </p>
              </div>
            ) : null}
          </div>
        );
  };
  const links = REAL_RECORDS.links.map((l) => (
          <div key={l[0]} style={{ marginBottom: 10 }}>
            <span style={{ display: "block", fontFamily: UI, fontSize: 14.5, fontWeight: 600, color: P.ink }}>{l[0]}</span>
            <span style={{ display: "block", fontFamily: UI, fontSize: 13.5, lineHeight: 1.45, color: P.ink, margin: "2px 0" }}>{l[1]}</span>
            {OUTBOUND[l[2]]
              ? <Link href={OUTBOUND[l[2]]} style={{ display: "block", fontFamily: MN, fontSize: 12 }}>{l[2]}</Link>
              : <span style={{ display: "block", fontFamily: MN, fontSize: 12, color: P.dim }}>{l[2]}</span>}
          </div>
  ));
  const records = (
      <div style={{ background: P.surface, borderRadius: 14, padding: wide ? "18px 20px" : "15px 16px", marginTop: 14, borderLeft: `3px solid ${P.accent}` }}>
        <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.accent, margin: "0 0 7px" }}>{REAL_RECORDS.title}</p>
        <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.55, color: P.ink, margin: "0 0 12px", maxWidth: wide ? 760 : undefined }}>{REAL_RECORDS.body}</p>
        {wide ? <div style={listGrid(2, 24)}>{links}</div> : links}
      </div>
  );
  if (wide) {
    // two independent columns, so opening a card only moves the cards under it
    const half = Math.ceil(LOOKUP.length / 2);
    return (
      <div>
        {header}
        {intro}
        <div style={{ ...listGrid(2, 12), alignItems: "start" }}>
          <div>{LOOKUP.slice(0, half).map(cardEl)}</div>
          <div>{LOOKUP.slice(half).map(cardEl)}</div>
        </div>
        {records}
      </div>
    );
  }
  return (
    <div>
      {header}
      {intro}
      {LOOKUP.map(cardEl)}
      {records}
    </div>
  );
}

function MoreScreen({ prog, persist, theme, onTheme, onShowIntro, band = "phone" }) {
  const [panel, setPanel] = useState("framework");
  const kept = useKept();
  const wide = band === "wide";
  const cols = band === "phone" ? 1 : 2;
  const prose = wide ? 760 : undefined;   // a readable measure for long paragraphs on a wide page
  const all = FRAMEWORK.flatMap(([, , items]) => items);
  const n2 = all.filter((i) => i[2] === 2).length;
  const n1 = all.filter((i) => i[2] === 1).length;
  const n0 = all.filter((i) => i[2] === 0).length;
  // "out of scope" used the rule colour, which measured 1.4:1 against the card
  // where a meaningful indicator needs 3:1 — so the one state this panel most
  // needs to be honest about was the one you could not see. dim clears it.
  // Three filled circles told apart by hue alone are unreadable to a colour-blind
  // eye. Shape now carries the meaning and colour reinforces it: disc, square, ring.
  const dotStyle = (s) => (s === 2 ? { background: P.ok, borderRadius: 4 }
    : s === 1 ? { background: P.accent, borderRadius: 1 }
    : { background: "transparent", border: `2px solid ${P.dim}`, borderRadius: 4 });
  const word = (s) => (s === 2 ? "covered" : s === 1 ? "partly covered" : "out of scope");
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
        <h1 style={{ flex: 1, fontFamily: UI, fontSize: 21, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>More</h1>
        <ThemeButton />
      </div>
      <div style={{ display: "flex", gap: 7, marginBottom: 18, flexWrap: "wrap" }}>
        <Pill active={panel === "framework"} onClick={() => setPanel("framework")}>Framework</Pill>
        <Pill active={panel === "sources"} onClick={() => setPanel("sources")}>Sources</Pill>
        <Pill active={panel === "about"} onClick={() => setPanel("about")}>About</Pill>
        <Pill active={panel === "reading"} onClick={() => setPanel("reading")}>Reading</Pill>
        <Pill active={panel === "reset"} onClick={() => setPanel("reset")}>Progress</Pill>
      </div>

      {panel === "framework" && (
        <>
          <p style={{ fontFamily: UI, fontSize: 18, fontWeight: 600, margin: "0 0 10px", lineHeight: 1.35 }}>
            {n2} covered · {n1} partly · {n0} out of scope
          </p>
          <div style={{ display: "flex", gap: 15, flexWrap: "wrap", margin: "0 0 16px" }}>
            {[[2, "covered"], [1, "partly"], [0, "out of scope"]].map(([s, w]) => (
              <span key={w} style={{ display: "inline-flex", alignItems: "center", gap: 7, fontFamily: UI, fontSize: 12.5, color: P.dim }}>
                <span style={{ width: 9, height: 9, flexShrink: 0, ...dotStyle(s) }} />{w}
              </span>
            ))}
          </div>
          <p style={{ fontFamily: UI, fontSize: 14, lineHeight: 1.55, color: P.ink, margin: "0 0 20px", maxWidth: prose }}>
            Against the 58 learning outcomes in Berger-Estilita et al., Eur J Anaesthesiol 2026;43:1-12. That paper
            defines outcomes only — no assessment standard, no proficiency bar, no mapping to training year — so this
            programme cannot certify anyone against it. Seven of the twelve advanced outcomes are research and
            mentorship activities rather than EEG competencies.
          </p>
          {FRAMEWORK.map(([level, dim, items]) => (
            <div key={level + dim} style={{ marginBottom: 18 }}>
              <h3 style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", color: P.dim, margin: "0 0 8px" }}>{level} · {dim}</h3>
              {(() => { const els = items.map(([code, text, status, where]) => (
                <div key={code} style={{ display: "flex", gap: 10, alignItems: "flex-start", background: P.surface, borderRadius: 10, padding: "10px 12px", marginBottom: cols > 1 ? 0 : 6 }}>
                  <span aria-label={word(status)} title={word(status)} style={{ width: 9, height: 9, flexShrink: 0, marginTop: 6, ...dotStyle(status) }} />
                  <span style={{ fontFamily: MN, fontSize: 12, color: P.accent, width: 42, flexShrink: 0, paddingTop: 1 }}>{code}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontFamily: UI, fontSize: 14.5, lineHeight: 1.4 }}>{text}</span>
                    <span style={{ display: "block", fontFamily: MN, fontSize: 11, color: status === 0 ? P.warn : P.dim, marginTop: 3 }}>{where}</span>
                  </span>
                </div>
              )); return cols > 1 ? <div style={listGrid(cols, 6)}>{els}</div> : els; })()}
            </div>
          ))}
        </>
      )}

      {panel === "sources" && (
        <>
          <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.55, margin: "0 0 16px", maxWidth: prose }}>
            Apart from the recordings from real patients, every waveform here is synthesised from published parameters. It is idealised — the only artefacts are the
            ones you switch on, and there is no electrode drift and no inter-patient variation. The only pathology is the drawn spikes and seizure in Spikes and seizures. It teaches
            recognition, not acquisition. {REAL_RECORDS.links.map((l) => l[2]).join(" and ")} are where to see more real records.
          </p>
          {(() => { const els = Object.entries(REFS).map(([k, r]) => (
            <div key={k} style={{ background: P.surface, borderRadius: 12, padding: "12px 14px", marginBottom: cols > 1 ? 0 : 8 }}>
              <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", color: r.ok ? P.accent : P.warn, margin: "0 0 5px" }}>
                {r.s}{r.ok ? "" : " · flagged"}
              </p>
              <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.ink, margin: 0 }}>{withDoi(r.full, k)}</p>
              {r.doi ? <p style={{ fontFamily: MN, fontSize: 12, color: P.dim, margin: "4px 0 0" }}>doi <Link href={"https://doi.org/" + r.doi}>{r.doi}</Link></p> : null}
              {r.note ? <p style={{ fontFamily: UI, fontSize: 13, lineHeight: 1.5, color: P.warn, margin: "5px 0 0" }}>{r.note}</p> : null}
            </div>
          )); return cols > 1 ? <div style={listGrid(cols, 8)}>{els}</div> : els; })()}
          <p style={{ fontFamily: UI, fontSize: 13, lineHeight: 1.5, color: P.ink, margin: cols > 1 ? "16px 0 0" : "12px 0 0", maxWidth: prose }}>
            Declared conflicts. Berger-Estilita 2026: six authors report Medtronic travel support, four Medtronic speaker
            fees, two Masimo grants, one BIS and Narcotrend honoraria, one Medtronic consulting for EEG teaching;
            Medtronic owns BIS through Covidien. Purdon 2015 discloses a Masimo licensing agreement with MGH. Guay 2025:
            Brown cofounded Pascall Systems with royalties from Masimo and issued patents, Guay reports Masimo travel
            support, and recordings were made on a Masimo Sedline. Bong &amp; Yuan 2026 also declares a Masimo interest.
          </p>
        </>
      )}

      {panel === "about" && (() => {
        // on a wide page the programme on the left, the author and the way back on the right
        const about = (
          <div>
          <h2 style={{ fontFamily: UI, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", margin: "0 0 10px" }}>Reading the EEG</h2>
          <p style={{ fontFamily: UI, fontSize: 15.5, lineHeight: 1.55, color: P.ink, margin: "0 0 14px" }}>
            {MODULES.length} modules, {MODULES.reduce((a, m) => a + m.mins, 0)} minutes, on the raw EEG and the density
            spectral array for anaesthetists learning to read the brain rather than the number.
          </p>
          <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.55, color: P.ink, margin: "0 0 14px" }}>
            Every waveform is synthesised from published parameters, apart from the recordings from real patients, each of which is labelled as real. It teaches recognition, not acquisition. It is
            mapped to the ESAIC 2026 learning outcomes and cannot certify anyone against them — that paper defines
            outcomes only and sets no assessment standard. No data leaves this device. The doi and site links open in a new tab, and only when you tap them.
          </p>
          <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.55, color: P.ink, margin: "0 0 14px" }}>
            {kept === "yes" ? "This device now holds a copy of the page, so it opens without a signal." : kept === "no" ? "This page is not keeping a copy on this device. A private window, or a page shown inside another app, cannot keep one." : "The page keeps a copy of itself on the device it is opened on, so it opens without a signal."}
            {" "}On an iPhone or iPad, tap Share in Safari and then Add to Home Screen, and it opens from there like an app. Safari can clear a site that has not been opened for a week, which takes the copy and your progress with it. A page opened from the Home Screen is not cleared this way.
          </p>
          <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.55, color: P.ink, margin: "0 0 16px" }}>
            The sources every claim rests on are under Sources. What to read next is under Reading. Where to see real
            records is at the foot of the Reference tab.
          </p>
          <div style={{ padding: "14px 0 16px", marginBottom: 16, borderTop: `1px solid ${P.line}`, borderBottom: `1px solid ${P.line}` }}>
            <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: "0 0 9px" }}>Appearance</p>
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 9 }}>
              {Object.entries(THEMES).map(([k, t]) => (
                <Pill key={k} active={theme === k} onClick={() => onTheme(k)}>{t.label}</Pill>
              ))}
            </div>
            <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.dim, margin: 0 }}>
              {THEMES[theme].note} Same modules, same readings — only the colours change, and the choice stays on this device.
            </p>
          </div>

          </div>
        );
        const who = (
          <div>
          <div style={{ padding: "0 0 16px", marginBottom: 16, borderBottom: `1px solid ${P.line}` }}>
            <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: "0 0 6px" }}>Written by</p>
            <p style={{ fontFamily: UI, fontSize: 16, fontWeight: 600, color: P.ink, margin: "0 0 2px" }}>{AUTHOR}</p>
            <p style={{ fontFamily: UI, fontSize: 14, color: P.dim, margin: 0 }}>{CREDENTIALS}</p>
            <p style={{ fontFamily: MN, fontSize: 11.5, color: P.dim, margin: "9px 0 0" }}>{VERSION} · built {BUILT}</p>
            <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.dim, margin: "12px 0 0" }}>Built with Claude (Anthropic). It wrote the code and the first draft of the text; every figure and source was checked by me.</p>
            <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.dim, margin: "6px 0 0" }}>© 2026 Ganesh Sivasankara. Shared under CC BY-NC-ND 4.0: you may share it unchanged, with credit, but not for commercial use.</p>
            <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.dim, margin: "6px 0 0" }}>The real recordings come from the VitalDB open dataset and keep its own licence, CC BY 4.0. The details are under Sources.</p>
            <p style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.5, color: P.dim, margin: "6px 0 0" }}>Spotted an error? Message me on LinkedIn.</p>
          </div>

          <div style={{ padding: "0 0 16px", marginBottom: 16, borderBottom: `1px solid ${P.line}` }}>
            <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: "0 0 10px" }}>{SAME_AUTHOR.title}</p>
            {SAME_AUTHOR.items.map((l) => (
              <div key={l[0]} style={{ marginBottom: 12 }}>
                <span style={{ display: "block", fontFamily: UI, fontSize: 15.5, fontWeight: 600, color: P.ink }}>{l[0]}</span>
                <span style={{ display: "block", fontFamily: UI, fontSize: 13.5, lineHeight: 1.45, color: P.ink, margin: "2px 0" }}>{l[1]}</span>
                {OUTBOUND[l[2]]
                  ? <Link href={OUTBOUND[l[2]]} style={{ display: "block", fontFamily: MN, fontSize: 12 }}>{l[2]}</Link>
                  : <span style={{ display: "block", fontFamily: MN, fontSize: 12, color: P.dim }}>{l[2]}</span>}
              </div>
            ))}
          </div>
          <Btn kind="ghost" full onClick={onShowIntro}>Show the opening screen again</Btn>
          </div>
        );
        return wide
          ? <div style={{ ...paneGrid, gap: 56 }}>{about}{who}</div>
          : <div>{about.props.children}{who.props.children}</div>;
      })()}

      {panel === "reading" && (
        <>
          <p style={{ fontFamily: UI, fontSize: 14.5, lineHeight: 1.55, color: P.ink, margin: "0 0 16px", maxWidth: prose }}>{FURTHER.note}</p>
          {(() => { const els = FURTHER.items.map((it) => (
            <div key={it.doi} style={{ background: P.surface, borderRadius: 12, padding: "13px 15px", marginBottom: cols > 1 ? 0 : 8 }}>
              <p style={{ fontFamily: UI, fontSize: 15, fontWeight: 600, lineHeight: 1.35, margin: "0 0 4px" }}>{it.t}</p>
              <p style={{ fontFamily: UI, fontSize: 13, color: P.dim, margin: "0 0 6px" }}>{it.a} · {it.j}</p>
              <p style={{ fontFamily: UI, fontSize: 14, lineHeight: 1.5, color: P.ink, margin: "0 0 6px" }}>{it.w}</p>
              <p style={{ fontFamily: MN, fontSize: 12, color: P.dim, margin: 0 }}>doi <Link href={"https://doi.org/" + it.doi}>{it.doi}</Link></p>
            </div>
          )); return cols > 1 ? <div style={listGrid(cols, 8)}>{els}</div> : els; })()}
        </>
      )}

      {panel === "reset" && (
        <div>
          <p style={{ fontFamily: UI, fontSize: 15, lineHeight: 1.55, color: P.ink, margin: "0 0 16px" }}>
            {Object.keys(prog.done).length} of {MODULES.length} modules complete.
            {prog.drill.seen ? ` ${prog.drill.right} of ${prog.drill.seen} drill records correct.` : " No drill attempts yet."}
          </p>
          <p style={{ fontFamily: UI, fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.dim, margin: "0 0 10px" }}>Accuracy by module</p>
          <div style={cols > 1 ? { ...listGrid(cols, 6), marginBottom: 20 } : { display: "flex", flexDirection: "column", gap: 6, marginBottom: 20 }}>
            {MODULES.map((m) => {
              const a = (prog.drill.byMod || {})[m.n];
              const pct = a && a.seen ? Math.round((a.right / a.seen) * 100) : null;
              return (
                <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 11, background: P.surface, borderRadius: 10, padding: "9px 12px" }}>
                  <span style={{ fontFamily: NUM, fontSize: 16, color: P.dim, width: 24, flexShrink: 0 }}>{m.n}</span>
                  <span style={{ flex: 1, minWidth: 0, fontFamily: UI, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.title}</span>
                  <span style={{ height: 4, width: 54, background: P.line, borderRadius: 2, overflow: "hidden", flexShrink: 0 }}>
                    <span style={{ display: "block", height: 4, width: `${pct || 0}%`, background: pct === null ? P.line : pct >= 70 ? P.ok : P.warn }} />
                  </span>
                  <span style={{ fontFamily: MN, fontSize: 11.5, color: pct === null ? P.dim : pct >= 70 ? P.ok : P.warn, width: 44, textAlign: "right", flexShrink: 0 }}>
                    {pct === null ? "—" : `${pct}%`}
                  </span>
                </div>
              );
            })}
          </div>
          <div style={{ maxWidth: cols > 1 ? 420 : undefined }}>
            <Btn kind="ghost" full onClick={() => persist(EMPTY_PROG)}>Reset all progress</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

function Session({ mi, pi, setMi, setPi, cfg, setCfg, onExit }) {
  const mod = MODULES[mi];
  const pt = mod.points[Math.min(pi, mod.points.length - 1)];
  const next = () => { if (pi < mod.points.length - 1) setPi(pi + 1); else if (mi < MODULES.length - 1) { setMi(mi + 1); setPi(0); } };
  const prev = () => { if (pi > 0) setPi(pi - 1); else if (mi > 0) { setMi(mi - 1); setPi(MODULES[mi - 1].points.length - 1); } };
  useEffect(() => {
    const k = (e) => {
      if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); next(); }
      if (e.key === "ArrowLeft") { e.preventDefault(); prev(); }
      if (e.key === "Escape") onExit();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  return (
    <div style={{ minHeight: "100vh", background: P.bg, color: P.ink, fontFamily: UI, padding: "22px 20px 40px" }}>
      <div style={{ maxWidth: 940, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 16 }}>
          <span style={{ flex: 1, minWidth: 0, fontFamily: UI, fontSize: 14, fontWeight: 600, color: P.accent }}>{mod.n} · {mod.title}</span>
          <span style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
            <ThemeButton />
            <Btn kind="quiet" onClick={onExit}>Exit</Btn>
          </span>
        </div>
        <Scope cfg={cfg} trace={170} spec={170} />
        <p style={{ fontSize: "clamp(21px, 3.4vw, 33px)", lineHeight: 1.34, fontWeight: 500, margin: "22px 0 12px", letterSpacing: "-0.015em" }}>{pt.t}</p>
        {pt.look ? <p style={{ fontSize: "clamp(15px, 2vw, 18px)", lineHeight: 1.5, color: P.dim, margin: "0 0 16px" }}>{pt.look}</p> : null}
        {pt.ctrl ? <div style={{ marginBottom: 16 }}><Control which={pt.ctrl} cfg={cfg} setCfg={setCfg} /></div> : null}
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <Btn kind="quiet" onClick={prev}>Back</Btn>
          <Btn kind="primary" onClick={next}>Next</Btn>
          <span style={{ fontFamily: MN, fontSize: 12, color: P.dim, marginLeft: "auto" }}>{pi + 1}/{mod.points.length}</span>
        </div>
        <p style={{ fontSize: 15, lineHeight: 1.55, color: P.ink, marginTop: 22, paddingTop: 16, borderTop: `1px solid ${P.line}` }}>{mod.prompt}</p>
        <p style={{ fontFamily: MN, fontSize: 11.5, color: P.dim, marginTop: 12 }}>Arrow keys to move · Esc to exit</p>
      </div>
    </div>
  );
}

/* Generated from the tested primer build. Do not hand-edit: regenerate. */
const PRIMER_CARDS = [
 {
  "id": "raw-trace",
  "topic": "The two pictures",
  "title": "The raw trace",
  "tldr": "The wiggly line. Voltage at the forehead, drawn against time.",
  "lede": "A seismograph does not know what the earthquake was. It records how the ground moved, and everything else is read off that.",
  "body": [
   {
    "p": "The raw trace is the same kind of instrument. It plots the voltage difference between two electrodes against time, in microvolts. Millionths of a volt. An ECG deals in millivolts, a thousand times larger, which is most of why the EEG is so much fussier about electrode contact."
   },
   {
    "h": "What it is good at"
   },
   {
    "p": "Shape, timing, and anything sudden. Every named thing in this dictionary is named on the raw trace, because a name is a claim about a shape and this is the only picture that shows shape."
   },
   {
    "h": "What it hides"
   },
   {
    "p": "Anything slow. You cannot watch a line for forty minutes and notice that a rhythm has been gradually fading, because by the time it has faded the earlier picture is gone. That is the job of the second picture."
   }
  ],
  "src": [
   "General signal description. The microvolt and millivolt figures are standard and are not taken from any paper held here."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "scale": 70
 },
 {
  "id": "amplitude",
  "topic": "Describing what you see",
  "title": "Amplitude",
  "tldr": "How big a wave is, measured in microvolts from its bottom to its top.",
  "lede": "Wave height at sea is measured trough to crest, not from an imagined flat sea level, because the flat level is a fiction and the trough is a thing you can point at.",
  "body": [
   {
    "p": "EEG amplitude works the same way and gets described the same way: peak to peak, bottom of the wave to top. It is worth saying out loud because it means the numbers run roughly double what you would guess if you were measuring from the middle line."
   },
   {
    "h": "Rough sizes worth carrying"
   },
   {
    "p": "Tap the three settings above and watch the microvolt readout, not the picture. An anaesthetised adult on propofol runs somewhere around 100 microvolts peak to peak. Suppression is under 5. Electrocerebral inactivity is 2 or less. Those last two are criteria with their own card further along, so take them as landmarks for now. The two faint horizontal lines are at plus and minus 50 microvolts, so a wave that reaches both of them is 100 peak to peak, and at the other two settings the trace does not come close to either line."
   },
   {
    "h": "The catch, which the card on gain takes up"
   },
   {
    "p": "How big a wave looks on a screen is not the same question as how big it is. The picture depends on a setting, and the setting is not part of the patient."
   }
  ],
  "src": [
   "Guay 2025 — the 5 microvolt suppression and 2 microvolt inactivity anchors the programme teaches."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "scale": 70,
  "ctrl": {
   "k": "Same patient, three depths",
   "key": "cfg",
   "def": 0,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Maintenance"
    ],
    [
     {
      "state": "propofol",
      "bsr": 0.55
     },
     "Suppression"
    ],
    [
     {
      "state": "propofol",
      "bsr": 1
     },
     "Inactivity"
    ]
   ]
  },
  "fwd": [
   "suppression",
   "gain"
  ]
 },
 {
  "id": "gain",
  "topic": "Describing what you see",
  "title": "Gain and the scale",
  "tldr": "The setting that changes how big a wave looks without changing the patient.",
  "lede": "Turning up the volume does not make the singer louder. It is an honest control and it tells you nothing about the performance.",
  "body": [
   {
    "p": "Try the three settings above. It is one recording, unchanged, drawn three times. At the tightest scale it looks like a patient in trouble and at the widest it looks like a quiet record, and neither impression is about the patient."
   },
   {
    "h": "Sweep speed does the same thing sideways"
   },
   {
    "p": "Widening the stretch of time on screen squeezes the same waves closer together, so a rhythm can look faster or slower than it is. Together the two settings can make one record look like several different ones."
   },
   {
    "h": "So read the number"
   },
   {
    "p": "When size is the actual question, take it off the readout rather than off the picture. This is also the first honest reason to look at the second picture, which does not care what the trace gain was set to."
   }
  ],
  "src": [
   "The scale control here changes only the drawing. The signal behind all three settings is byte-identical."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "scale": 70,
  "ctrl": {
   "k": "Vertical scale",
   "key": "scale",
   "opts": [
    [
     35,
     "±35 µV"
    ],
    [
     70,
     "±70 µV"
    ],
    [
     140,
     "±140 µV"
    ]
   ]
  }
 },
 {
  "id": "frequency",
  "topic": "Describing what you see",
  "title": "Frequency",
  "tldr": "How fast, counted in cycles per second.",
  "lede": "You do not need an instrument for this one. You need to be able to count, and to know where one second is.",
  "body": [
   {
    "p": "The faint vertical lines on the panel above are one second apart. Count the peaks between two of them and you have the frequency in hertz. Tap through the three settings: two peaks, then six, then ten. Each one is a single oscillation drawn alone, so there is nothing else to count."
   },
   {
    "h": "Frequency and duration are one fact said two ways"
   },
   {
    "p": "A ten hertz rhythm has a cycle lasting a hundred milliseconds. A two hertz rhythm has a cycle lasting five hundred. You can see that above: at 2 Hz each cycle fills half the gap between gridlines, at 10 Hz it fills a tenth. This matters more than it looks, because rhythms get described by their frequency and single waves get described by their duration, and it is the same measurement underneath."
   },
   {
    "h": "Why nobody counts in practice"
   },
   {
    "p": "Because the real record is several rhythms on top of each other and you cannot count a sum by eye. That is the whole reason the second picture exists: it does the counting without pause and shows you the answer as a picture."
   }
  ],
  "src": [
   "The oscillation above is the programme's own single-component band demonstration, generated at 10 Hz."
  ],
  "band": "alpha",
  "kind": "trace",
  "span": 3,
  "scale": 40,
  "ctrl": {
   "k": "Count the peaks between two gridlines",
   "key": "band",
   "def": 2,
   "opts": [
    [
     "delta",
     "2 Hz"
    ],
    [
     "theta",
     "6 Hz"
    ],
    [
     "alpha",
     "10 Hz"
    ]
   ]
  }
 },
 {
  "id": "epoch",
  "topic": "Describing what you see",
  "title": "Epoch",
  "tldr": "The slice of time you happen to be looking at, and what it lets you ask.",
  "lede": "A photograph of a crowd and a photograph of a face are both true. They answer different questions and you cannot get one from the other.",
  "body": [
   {
    "p": "An epoch is just the length of record in front of you. Move the control above. Nothing about the patient changes, but the question you are able to ask does, and on this record the change is not subtle: the same trace measures about 105 microvolts peak to peak at four seconds and 140 at sixteen."
   },
   {
    "h": "Short windows answer shape questions"
   },
   {
    "p": "At four seconds you can see individual waves and you could measure one. This is the window for anything with a shape and a name."
   },
   {
    "h": "Long windows answer pattern questions"
   },
   {
    "p": "At sixteen seconds the individual waves are too cramped to measure, but brief events appear that the short window kept missing entirely. They were always there. They just recur more slowly than four seconds, so a four-second view could only ever catch them by luck."
   },
   {
    "h": "Which is why the readout grew"
   },
   {
    "p": "That is the whole reason the peak-to-peak figure changed when you moved the control. It is not a bigger signal. It is a longer look at the same one, and a longer look catches the rare large events."
   },
   {
    "h": "So the honest answer to most disagreements"
   },
   {
    "p": "When two people are looking at the same record and describing it differently, check the window before you check the physiology."
   }
  ],
  "src": [
   "The record behind all three windows is the same, generated continuously. The peak-to-peak figures are measured off it."
  ],
  "cfg": {
   "state": "nrem2"
  },
  "kind": "trace",
  "scale": 90,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "opts": [
    [
     4,
     "4 s"
    ],
    [
     8,
     "8 s"
    ],
    [
     16,
     "16 s"
    ]
   ]
  }
 },
 {
  "id": "dsa",
  "topic": "The second picture",
  "title": "The DSA",
  "tldr": "The same signal, redrawn so that minutes fit where the trace shows seconds.",
  "lede": "A thermometer tells you the temperature now. A weather map tells you what has been moving across the country all week. Neither one replaces the other.",
  "body": [
   {
    "p": "The raw trace answers what is happening now. The DSA answers what has been happening. Both come from exactly the same signal."
   },
   {
    "p": "Tap between the two settings above. Nothing about the signal changes; only the way it is drawn. That is the entire claim of this card, and it is worth doing rather than reading."
   },
   {
    "h": "How it is made"
   },
   {
    "p": "Chop the record into short epochs of a few seconds. For each slice, work out how much of the signal is at each frequency. Draw that slice as a single vertical stripe, with colour standing for how much. Then set the stripes side by side as time passes, so the picture crawls across the screen."
   },
   {
    "h": "The two axes"
   },
   {
    "p": "Time runs across. Frequency runs up, slow at the bottom and fast at the top. Colour is how much power is at that frequency at that moment. Once you can read those three things you can read any spectrogram on any monitor."
   },
   {
    "h": "What you give up"
   },
   {
    "p": "Shape. Everything the raw trace was good at has been thrown away to buy the long view, which is exactly why every monitor shows you both and why this dictionary teaches both."
   },
   {
    "h": "How much time is on it"
   },
   {
    "p": "The window above holds about 38 seconds, which is short for a density spectral array. A theatre monitor will usually show you many minutes at once, and that compression is the whole reason it exists. The picture does not change in kind when it holds more, only in how much history you can take in at a glance."
   }
  ],
  "src": [
   "Density spectral array is the term the ESAIC consensus uses. Spectrogram is the same object under a different name.",
   "The spectrum here is a sine multitaper estimate, which is the browser-tractable stand-in the programme uses for Chronux DPSS."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "spec",
  "ctrl": {
   "k": "One signal, two pictures",
   "key": "view",
   "def": 1,
   "opts": [
    [
     "trace",
     "Raw trace"
    ],
    [
     "spec",
     "The DSA"
    ]
   ]
  }
 },
 {
  "id": "morphology",
  "topic": "Describing what you see",
  "title": "Morphology",
  "tldr": "The shape of a wave, described before anybody names it.",
  "lede": "You can describe a letter of handwriting without knowing which letter it is. Tall, looped, joined to the next one. The description comes first and it survives being wrong about the letter.",
  "body": [
   {
    "p": "Morphology is that description applied to a wave: how steep, how symmetrical, how sharp, which way up, and does it look like a sine wave or like something else. The element above is drawn alone on a near-silent background so there is nothing else to look at."
   },
   {
    "h": "Sinusoidal, and not"
   },
   {
    "p": "A sine wave is symmetrical: one half is the mirror of the other. The wave above is not. One phase is faster and sharper than the other, and that asymmetry is a property of the physiology rather than of the drawing, which is why it survives being redrawn on any monitor."
   },
   {
    "h": "Which way is up"
   },
   {
    "p": "Clinical EEG is drawn with negative deflections pointing upward, the opposite of most physiological traces, and that is the convention used here. It only matters for a wave like this one: a sine wave looks identical either way, but an asymmetric element turns over. If a record ever looks upside down to you against a textbook, check the convention before you check the patient."
   },
   {
    "h": "Describe first, name second"
   },
   {
    "p": "This is the rule the rest of the dictionary rests on. Two different things can share a name, and one thing can have several names depending on who taught you. A description does not have that problem, and if you can describe it accurately you can always find out later what it is called."
   }
  ],
  "src": [
   "The element above is the programme's slow-wave shape, whose asymmetric down-state is sourced to Guay 2025 (down-states of 0.25 to 2 s).",
   "The negative-up display convention is not stated in any source the programme holds. Confirm how your own equipment draws polarity."
  ],
  "cfg": {
   "state": "quiet",
   "transient": {
    "kind": "slowWave",
    "period": 2.4
   }
  },
  "kind": "trace",
  "span": 3,
  "scale": 100
 },
 {
  "id": "continuity",
  "topic": "Describing what you see",
  "title": "Continuity",
  "tldr": "Whether the activity runs on, comes and goes, or arrives as separate events.",
  "lede": "Rain, showers, and a single thunderclap are three different weather reports, and the difference between them is not how hard the water falls.",
  "body": [
   {
    "p": "Continuity is the same distinction applied to a record, and it is one of the few descriptions you can make confidently from across the room. Activity that runs on without interruption is continuous. Activity that stops and restarts is intermittent. A one-off event on an otherwise unremarkable background is episodic."
   },
   {
    "h": "What is on the screen above"
   },
   {
    "p": "That record is intermittent. There are stretches of activity and stretches with almost nothing, alternating. It has a name, the name is a criterion with a number attached, and you will meet it properly further along."
   },
   {
    "h": "Why not just say the name now"
   },
   {
    "p": "Because the useful skill at this stage is being able to say what you see without reaching for a label. A registrar who can say the record went from continuous to intermittent has told you something real and checkable. A registrar who reaches for the name and picks the wrong one has told you nothing, and you cannot tell which has happened."
   }
  ],
  "src": [
   "The record above is generated at a burst-suppression ratio of 0.45 using the programme's own gate."
  ],
  "cfg": {
   "state": "propofol",
   "bsr": 0.45
  },
  "kind": "trace",
  "scale": 70
 },
 {
  "id": "the-bands",
  "topic": "The frequency bands",
  "title": "The bands",
  "tldr": "Six named slices of the frequency axis, with edges that are conventions rather than facts.",
  "lede": "A graphic equaliser has sliders labelled bass, mid and treble. Nothing in the music changes at the boundary between them. Somebody drew the lines so that people could talk about it.",
  "body": [
   {
    "p": "The EEG frequency axis is divided the same way and for the same reason. Six names, running from the slowest at the bottom to the fastest at the top. Tap through them above and watch the bright stripe climb the axis. That vertical position is the band, and it is the only thing the name refers to."
   },
   {
    "h": "The edges used here"
   },
   {
    "p": "Slow below 1 Hz, delta 1 to 4, theta 4 to 8, alpha 8 to 12, beta 13 to 25, gamma above 25. Carry them as landmarks rather than as thresholds, and do not expect them to add up to a tidy hundred per cent of anything."
   },
   {
    "h": "And they disagree between sources"
   },
   {
    "p": "Guay puts alpha at 8 to 12, which is what you have just read. Purdon puts it at 9 to 12. A recent paediatric paper uses 7.5 to 12.5 and shifts every neighbouring edge to match. Sleep medicine adds a seventh band that anaesthesia does not use at all. None of them is wrong. They are conventions, and which numbers you were taught depends on whose table you learned from."
   },
   {
    "h": "Why that is worth knowing"
   },
   {
    "p": "Because two monitors computing over different edges will not agree, and neither will two people describing the same record. When a band figure is quoted at you, the useful question is which edges it was measured over."
   }
  ],
  "src": [
   "Guay 2025 — the band edges this programme uses.",
   "Purdon 2015 Part I, Table 1 — alpha at 9 to 12 Hz.",
   "Markus et al. Pediatric Anesthesia 2026;36:641-49 — delta 0.5-3.5, theta 3.5-7.5, alpha 7.5-12.5, beta 12.5-30.",
   "<em>Flagged:</em> Guay 2025 and Purdon 2015 are cited second-hand; the primary texts are not held here."
  ],
  "band": "slow",
  "kind": "spec",
  "ctrl": {
   "k": "One band at a time",
   "key": "band",
   "def": 0,
   "opts": [
    [
     "slow",
     "Slow"
    ],
    [
     "delta",
     "Delta"
    ],
    [
     "theta",
     "Theta"
    ],
    [
     "alpha",
     "Alpha"
    ],
    [
     "beta",
     "Beta"
    ],
    [
     "gamma",
     "Gamma"
    ]
   ]
  },
  "section": "bands",
  "opener": true
 },
 {
  "id": "band-slow",
  "topic": "The frequency bands",
  "title": "Slow",
  "tldr": "Below 1 Hz. The largest and slowest thing on the record.",
  "lede": "Start at the bottom of the ladder. Everything after this is faster and, on the same scale, smaller.",
  "body": [
   {
    "p": "The trace above is that band on its own, one oscillation with nothing else in the record. On Compare, all six cards use the same window and the same vertical scale, so the size you see is directly comparable between them — but the fast bands pack so many cycles into the window that they read as texture rather than as waves. Close up shortens the window until you can see the individual cycles. Same signal, and the gridline spacing changes with it. The size rises and falls as you watch, which is deliberate: a single frequency held at a fixed amplitude looks like a test tone rather than like a rhythm. That is not the intermittent pattern from Continuity, which drops to almost nothing and comes back."
   },
   {
    "h": "Where you see it"
   },
   {
    "p": "It grows more than any other band as anaesthesia deepens, which is most of why a deep record looks like long rolling swells rather than a busy line."
   },
   {
    "h": "A word of warning about the name"
   },
   {
    "p": "Slow here is a claim about speed. There is also a named element called a slow wave, which is a claim about shape. They overlap constantly in conversation and they are not the same claim. That shape gets its own card further along; for now just keep the two claims apart."
   }
  ],
  "src": [
   "Generated from the programme's own single-component band demonstration. The clinical line is the note that demonstration already carries."
  ],
  "band": "slow",
  "kind": "trace",
  "span": 8,
  "scale": 80,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "def": 0,
   "opts": [
    [
     8,
     "Compare · 8 s"
    ],
    [
     16,
     "Wider · 16 s"
    ]
   ]
  },
  "section": "bands",
  "fwd": [
   "slow-wave"
  ]
 },
 {
  "id": "band-delta",
  "topic": "The frequency bands",
  "title": "Delta",
  "tldr": "1 to 4 Hz. The band that dominates general anaesthesia.",
  "lede": "One step up, and still large enough that it carries most of what you can see on an anaesthetised trace.",
  "body": [
   {
    "h": "Where you see it"
   },
   {
    "p": "Dominant under general anaesthesia and in deep sleep. In infants it dominates the record at baseline, before any drug at all, which is a trap if you are used to adults."
   },
   {
    "h": "Against the card before this one"
   },
   {
    "p": "Slow and delta usually move together and are often spoken of as one thing, slow-delta. That is a convenience rather than a rule, and the two have different edges."
   }
  ],
  "src": [
   "Generated from the programme's own single-component band demonstration. The clinical line is the note that demonstration already carries."
  ],
  "band": "delta",
  "kind": "trace",
  "span": 8,
  "scale": 80,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "def": 0,
   "opts": [
    [
     8,
     "Compare · 8 s"
    ],
    [
     4,
     "Close up · 4 s"
    ]
   ]
  },
  "section": "bands"
 },
 {
  "id": "band-theta",
  "topic": "The frequency bands",
  "title": "Theta",
  "tldr": "4 to 8 Hz. The middle of the ladder, and easy to overlook.",
  "lede": "Halfway up. The amplitude has fallen by more than half since the slow band, and it keeps falling.",
  "body": [
   {
    "h": "Where you see it"
   },
   {
    "p": "It is sevoflurane's extra stripe against propofol, and it reappears during emergence."
   },
   {
    "h": "Why it gets missed"
   },
   {
    "p": "It lies between two bands that are louder than it in almost every record, so on a raw trace it is buried. This is a band you read off the second picture rather than off the line."
   }
  ],
  "src": [
   "Generated from the programme's own single-component band demonstration. The clinical line is the note that demonstration already carries."
  ],
  "band": "theta",
  "kind": "trace",
  "span": 8,
  "scale": 80,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "def": 0,
   "opts": [
    [
     8,
     "Compare · 8 s"
    ],
    [
     3,
     "Close up · 3 s"
    ]
   ]
  },
  "section": "bands"
 },
 {
  "id": "band-alpha",
  "topic": "The frequency bands",
  "title": "Alpha",
  "tldr": "8 to 12 Hz. The band that moves.",
  "lede": "The most useful band in anaesthesia, and the only one whose location on the head is part of what it means.",
  "body": [
   {
    "h": "Where you see it"
   },
   {
    "p": "Occipital when a patient is awake with their eyes closed. Frontal under a GABA-A anaesthetic. The rhythm does not appear from nowhere; it changes address."
   },
   {
    "h": "Where it is not"
   },
   {
    "p": "In infants it is not reliably present until somewhere between four and six months of age, and the sources do not agree on exactly when."
   }
  ],
  "src": [
   "Generated from the programme's own single-component band demonstration. The clinical line is the note that demonstration already carries."
  ],
  "band": "alpha",
  "kind": "trace",
  "span": 8,
  "scale": 80,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "def": 0,
   "opts": [
    [
     8,
     "Compare · 8 s"
    ],
    [
     2,
     "Close up · 2 s"
    ]
   ]
  },
  "section": "bands"
 },
 {
  "id": "band-beta",
  "topic": "The frequency bands",
  "title": "Beta",
  "tldr": "13 to 25 Hz. Small, fast, and informative at exactly one moment.",
  "lede": "Near the top of the ladder. At this scale you are looking at texture rather than at waves you could measure by eye.",
  "body": [
   {
    "h": "Where you see it"
   },
   {
    "p": "It rises at induction, before consciousness is lost, which is the phenomenon called paradoxical excitation. It also rises in light anaesthesia."
   },
   {
    "h": "Why the size is the point"
   },
   {
    "p": "Beta is roughly a fifth of the amplitude of the slow band. That fall from bottom to top is a real property of the EEG, not a rendering choice, and it is why one fixed vertical scale can never show every band well."
   }
  ],
  "src": [
   "Generated from the programme's own single-component band demonstration. The clinical line is the note that demonstration already carries."
  ],
  "band": "beta",
  "kind": "trace",
  "span": 8,
  "scale": 80,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "def": 0,
   "opts": [
    [
     8,
     "Compare · 8 s"
    ],
    [
     1,
     "Close up · 1 s"
    ]
   ]
  },
  "section": "bands"
 },
 {
  "id": "band-gamma",
  "topic": "The frequency bands",
  "title": "Gamma",
  "tldr": "Above 25 Hz. The band most likely not to be the brain.",
  "lede": "The top of the ladder, and the one to be most suspicious of.",
  "body": [
   {
    "h": "Where you see it"
   },
   {
    "p": "On a forehead channel a large part of what lies up here is frontalis muscle rather than cortex. Ketamine is the anaesthetic that puts real gamma there."
   },
   {
    "h": "What that means in practice"
   },
   {
    "p": "A number that climbs when a patient is light and their muscles come back is doing something real, but it is not necessarily telling you about the cortex. Anything read off this band deserves the question of whether the patient was paralysed."
   }
  ],
  "src": [
   "Generated from the programme's own single-component band demonstration. The clinical line is the note that demonstration already carries."
  ],
  "band": "gamma",
  "kind": "trace",
  "span": 8,
  "scale": 80,
  "ctrl": {
   "k": "Window",
   "key": "span",
   "def": 0,
   "opts": [
    [
     8,
     "Compare · 8 s"
    ],
    [
     0.5,
     "Close up · 0.5 s"
    ]
   ]
  },
  "section": "bands"
 },
 {
  "id": "slow-wave",
  "topic": "The waves themselves",
  "title": "Slow wave",
  "tldr": "One cycle of the slow rhythm, on its own, measured by its down-state.",
  "lede": "You have already met this one. It was the shape on the morphology card, and it is worth naming now that you have the vocabulary for it.",
  "body": [
   {
    "p": "A single cycle of the slow-delta rhythm, drawn alone on a near-silent background of about 2 microvolts so there is nothing else to look at. It peaks at about 91 microvolts here."
   },
   {
    "h": "It is measured by its down-state, not its whole cycle"
   },
   {
    "p": "The figure is 453 milliseconds, and that is the down-state alone. Guay gives down-states of a quarter of a second to two seconds. Measuring the whole cycle would give a different and less useful number, because the down-state is the part that carries the meaning."
   },
   {
    "h": "Why the asymmetry matters"
   },
   {
    "p": "The down-state is sharper than the up-state. Tap the polarity control and watch the whole thing turn over. That is what the negative-up convention does to an asymmetric element, and it is the only reason the convention is worth knowing."
   },
   {
    "h": "Slow wave against delta wave"
   },
   {
    "p": "A delta wave is any wave in the delta band, which is a claim about speed. A slow wave is this shape, which is a claim about form. They get used interchangeably in conversation and they are not the same claim."
   }
  ],
  "src": [
   "Guay 2025 — down-states of 0.25 to 2 s. This is the only one of the four named elements here whose criterion comes from a source the programme holds."
  ],
  "cfg": {
   "state": "quiet",
   "transient": {
    "kind": "slowWave",
    "period": 3.0
   }
  },
  "kind": "trace",
  "span": 3,
  "scale": 110,
  "ctrl": {
   "k": "Polarity",
   "key": "pol",
   "def": 0,
   "opts": [
    [
     1,
     "Negative up"
    ],
    [
     -1,
     "Positive up"
    ]
   ]
  },
  "section": "waves"
 },
 {
  "id": "k-complex",
  "topic": "The waves themselves",
  "title": "K-complex",
  "tldr": "A large, long, two-part deflection, biggest at the front of the head.",
  "lede": "The largest single thing you will see on a normal record, and the easiest to recognise once you have seen one.",
  "body": [
   {
    "p": "A sharp negative component followed by a slower positive one, frontally maximal, and long. It measures 900 milliseconds here and peaks at about 117 microvolts, which is more than the whole propofol record you met earlier."
   },
   {
    "h": "Long is the defining feature"
   },
   {
    "p": "The usual criterion is at least half a second. That figure is an AASM scoring definition, which is licensed and is not held by this programme, so treat it as orientation rather than as something you can quote."
   },
   {
    "h": "Two parts, and both of them count"
   },
   {
    "p": "Tap the polarity control. The sharp phase and the slow phase swap sides, and the shape stops looking like the one in your textbook if the textbook drew it the other way up. Nothing about the element changed."
   }
  ],
  "src": [
   "<em>Flagged:</em> the at-least-0.5-second criterion is an AASM scoring definition. AASM is licensed and is not held by this programme. Confirm it against your own reference before teaching it."
  ],
  "cfg": {
   "state": "quiet",
   "transient": {
    "kind": "kcomplex",
    "period": 3.0
   }
  },
  "kind": "trace",
  "span": 3,
  "scale": 140,
  "ctrl": {
   "k": "Polarity",
   "key": "pol",
   "def": 0,
   "opts": [
    [
     1,
     "Negative up"
    ],
    [
     -1,
     "Positive up"
    ]
   ]
  },
  "section": "waves"
 },
 {
  "id": "vertex",
  "topic": "The waves themselves",
  "title": "Vertex sharp wave",
  "tldr": "A single sharp deflection, about six times shorter than a K-complex.",
  "lede": "Sharp means short. It does not mean steeply drawn, and the difference is the whole point of this card.",
  "body": [
   {
    "p": "One negative transient, measuring 140 milliseconds against the K-complex's 900, and peaking at about 78 microvolts."
   },
   {
    "h": "Sharpness is a duration, not an impression"
   },
   {
    "p": "Go back to the card on gain and remember what changing the vertical scale did. Steepness on a screen is a setting. Duration is not. That is why sharpness is something you measure rather than something you judge, and it is why the two elements are told apart by one number."
   },
   {
    "h": "What the polarity control shows here"
   },
   {
    "p": "Less than on the other two, because this shape is nearly symmetrical about its peak. Which is itself the lesson: the convention only bites on an asymmetric element."
   }
  ],
  "src": [
   "<em>Flagged:</em> the duration range for this element is clinical convention and is not stated in any source the programme holds."
  ],
  "cfg": {
   "state": "quiet",
   "transient": {
    "kind": "vertex",
    "period": 3.0
   }
  },
  "kind": "trace",
  "span": 3,
  "scale": 100,
  "ctrl": {
   "k": "Polarity",
   "key": "pol",
   "def": 0,
   "opts": [
    [
     1,
     "Negative up"
    ],
    [
     -1,
     "Positive up"
    ]
   ]
  },
  "section": "waves"
 },
 {
  "id": "spindle",
  "topic": "The waves themselves",
  "title": "Sleep spindle",
  "tldr": "Not a single deflection at all, but a short run of oscillation.",
  "lede": "Put this beside a K-complex and the difference between an element and a rhythm stops being abstract.",
  "body": [
   {
    "p": "A run of oscillation between about 11 and 16 hertz, lasting around 805 milliseconds here and peaking at only 34 microvolts. Conventionally a run has to last at least half a second to count."
   },
   {
    "h": "One event, many cycles"
   },
   {
    "p": "A K-complex is one deflection that happens to be long. This is many cycles inside one envelope that begins and ends. Both last about eight hundred milliseconds, and they are nothing like each other."
   },
   {
    "h": "Why it is small"
   },
   {
    "p": "At 34 microvolts it is a third the size of a K-complex. It lies in the sigma range just above alpha, and by the ladder you have already walked, faster means smaller."
   },
   {
    "h": "Polarity does almost nothing here"
   },
   {
    "p": "An oscillation is symmetrical, so turning it over leaves it looking the same. Compare that with the slow wave and you have the whole of why the convention matters where it matters."
   }
  ],
  "src": [
   "<em>Flagged:</em> the 11 to 16 hertz range and the half-second minimum are scoring conventions and are not stated in any source the programme holds."
  ],
  "cfg": {
   "state": "quiet",
   "transient": {
    "kind": "spindleRun",
    "period": 3.0
   }
  },
  "kind": "trace",
  "span": 3,
  "scale": 60,
  "ctrl": {
   "k": "Polarity",
   "key": "pol",
   "def": 0,
   "opts": [
    [
     1,
     "Negative up"
    ],
    [
     -1,
     "Positive up"
    ]
   ]
  },
  "section": "waves"
 },
 {
  "id": "suppression",
  "topic": "The waves themselves",
  "title": "Suppression",
  "tldr": "Three words that everything later depends on, separated by one number.",
  "lede": "These are not descriptions of how a record feels. They are three names for three measurements, and getting them the wrong way round changes what you have said.",
  "body": [
   {
    "p": "A burst is a segment of activity. Suppression is the near-flat segment between bursts, under 5 microvolts peak to peak. Attenuation is a fall in amplitude that does not reach that criterion. Both a burst and a suppression are on the record above."
   },
   {
    "h": "The scale control is the argument"
   },
   {
    "p": "Move it. At the widest setting the quiet stretch looks completely flat and the bursts look modest. At the tightest it looks like there is something going on in both. Neither impression is a measurement, and the microvolt readout has not moved through any of it."
   },
   {
    "h": "So the difference between the three words is a number"
   },
   {
    "p": "Not an impression, and not how flat something looks at whatever gain the last person left the monitor on. If you cannot say which side of 5 microvolts a segment falls, you cannot yet say which of the three words applies."
   }
  ],
  "src": [
   "Guay 2025 — the 5 microvolt suppression criterion, and attenuation as a fall that does not reach it."
  ],
  "cfg": {
   "state": "propofol",
   "bsr": 0.45
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Vertical scale",
   "key": "scale",
   "def": 1,
   "opts": [
    [
     35,
     "±35 µV"
    ],
    [
     70,
     "±70 µV"
    ],
    [
     140,
     "±140 µV"
    ]
   ]
  },
  "section": "waves"
 },
 {
  "id": "frontal-alpha",
  "topic": "Rhythms",
  "title": "Frontal alpha",
  "tldr": "A steady rhythm over the forehead that turns up when propofol takes hold.",
  "lede": "Pick up a landline and you get a dial tone. It tells you nothing about who you are calling, only that the line is open and the exchange is working.",
  "body": [
   {
    "p": "Frontal alpha works a little like that. Once propofol has taken an adult past loss of consciousness, a rhythm of about ten cycles a second appears over the forehead, riding on much slower and much larger waves. On the record above the slow and delta bands carry about 86% of the power and the alpha about 11%, which is why it reads as a fine ripple on a long swell rather than as a wave in its own right."
   },
   {
    "h": "The rhythm changed address, it did not appear"
   },
   {
    "p": "An awake patient with their eyes shut already has alpha. It is found at the back of the head. Under propofol it turns up at the front instead. That relocation is the finding, and it reverses on the way out."
   },
   {
    "h": "What it is good for"
   },
   {
    "p": "It is one of the steadier things on the screen once you can see it. It arrives with loss of consciousness and it leaves on emergence. If it fades in the middle of a case while nothing about the dose has changed, that is worth a second look at the patient rather than at the monitor."
   },
   {
    "h": "Where it is not"
   },
   {
    "p": "Tap the second setting. Same drug, same dose, a two-month-old, and the alpha is simply not there. It is not reliably present until somewhere between four and six months of age, and the sources do not agree on exactly when. In a small baby its absence tells you about the age of the brain, not about the depth of anaesthesia."
   }
  ],
  "src": [
   "Purdon et al. Proc Natl Acad Sci USA 2013;110(12):E1142-51. doi 10.1073/pnas.1221180110 — the anterior shift.",
   "Bong &amp; Yuan. Anesth Analg 2026;142:1155-68, and Markus et al. Pediatric Anesthesia 2026;36:641-49 — the paediatric threshold, and the disagreement about it.",
   "<em>Flagged:</em> the Purdon primary text is cited second-hand in the programme's own notes. Verify before teaching from it."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Same drug, two patients",
   "key": "cfg",
   "def": 0,
   "opts": [
    [
     {
      "state": "propofol",
      "age": 40
     },
     "Adult"
    ],
    [
     {
      "state": "propofol",
      "age": 0.17
     },
     "Two months old"
    ]
   ]
  }
 },
 {
  "id": "sensor-position",
  "topic": "The instrument",
  "title": "Where the sensor is placed",
  "tldr": "The strip on the forehead records the front of the head, and the alpha you were taught lives at the back.",
  "lede": "A rain gauge in the front garden measures the front garden. If the shower fell on the back garden, the gauge reads dry and it has not lied.",
  "body": [
   {
    "p": "Every monitoring strip is placed on the forehead; the one in the source papers records from four spots near Fp1, Fp2, F7 and F8. Awake with the eyes closed, the alpha rhythm is at the back of the head. Tap between the two awake settings above: on the same record the forehead carries about one seventh of the alpha power that the back of the head does, so a frontal monitor on an awake patient shows very little alpha, and the reason is where the sensor is placed."
   },
   {
    "h": "Under propofol the address changes"
   },
   {
    "p": "Now tap the two propofol settings. The occipital alpha has faded and a frontal alpha has appeared, about fourteen times stronger at the front than at the back. Purdon's group called this anteriorisation. From the forehead you only ever see the rhythm arrive, because the strip never recorded the back of the head, so the move the textbooks describe happens off screen."
   },
   {
    "h": "What to expect on a frontal monitor"
   },
   {
    "p": "Alpha there is a frontal fact. Expect little of it awake, expect it to appear with loss of consciousness under propofol or sevoflurane, and expect it to go on emergence. If someone says the awake patient has no alpha, ask where the sensor was."
   }
  ],
  "src": [
   "Purdon 2015 Part I, p. 947 - most brain monitors record a few channels from the front of the head; eyes-closed alpha is occipital in the awake patient; anteriorisation with loss of consciousness and its reversal on emergence. Electrode positions from their methods, the Sedline array at approximately Fp1, Fp2, F7 and F8.",
   "Guay 2025 Part 2, p. 1598-9 - alpha most prominent occipitally in the resting, eyes-closed state; under propofol and sevoflurane occipital alpha power falls as frontal alpha power rises.",
   "The one-seventh and fourteen-fold figures are alpha band power measured off the programme's own two channels, whose weighting follows Purdon 2013's anterior shift. The back channel is a teaching model; no occipital recording was used to build it."
  ],
  "cfg": {
   "state": "awake",
   "ch": 1
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Sensor and state",
   "key": "cfg",
   "def": 0,
   "opts": [
    [
     {
      "state": "awake",
      "ch": 1
     },
     "Awake · back of the head"
    ],
    [
     {
      "state": "awake",
      "ch": 0
     },
     "Awake · forehead"
    ],
    [
     {
      "state": "propofol",
      "ch": 0
     },
     "Propofol · forehead"
    ],
    [
     {
      "state": "propofol",
      "ch": 1
     },
     "Propofol · back of the head"
    ]
   ]
  }
 },
 {
  "id": "burst-suppression",
  "topic": "Patterns",
  "title": "Burst suppression",
  "tldr": "The cortex goes quiet between bursts. That is the whole of what it tells you.",
  "lede": "A smoke alarm tells you there is smoke. It will not tell you whether that is toast, a candle or the wiring.",
  "body": [
   {
    "p": "It is a good instrument for exactly that reason: completely unambiguous about one thing, completely silent about everything else. Burst suppression carries the same shape of information. The record alternates. A few seconds of activity, then a stretch that is almost flat, then activity again. The flat stretches are the suppression."
   },
   {
    "h": "How flat counts as flat"
   },
   {
    "p": "The threshold taught here is under 5 microvolts peak to peak. On the middle setting the suppressed stretches measure about 1.5 against bursts of about 75, so the difference stops being subtle once you know to look for it. Critical care and the ACNS glossary use under 10 microvolts for the same word. Two numbers for one term is worth knowing before somebody quotes one of them at you."
   },
   {
    "h": "The third setting is not more of the same"
   },
   {
    "p": "Tap it and the bursts stop entirely. A record with no bursts at all, measuring 2 microvolts or less, is electrocerebral inactivity, and that is a different statement. Notice what does not distinguish them: the suppressed stretches are about as small in both. What makes it burst suppression is that something still bursts."
   },
   {
    "h": "It is a state, not a cause"
   },
   {
    "p": "Too much anaesthetic will produce it. So will hypothermia, cerebral ischaemia, and the period after a seizure. The record cannot tell you which of those you are looking at. That is not a gap to work around, it is how the finding is meant to be used. You read the trace, then you read the temperature, the pressure, the dose and the patient."
   }
  ],
  "src": [
   "Guay 2025 — the 5 microvolt suppression figure and the 2 microvolt inactivity figure this programme teaches.",
   "Sewell, Abbas &amp; Kane. BJA Education 2019;19(3):74-82. doi 10.1016/j.bjae.2018.11.002 — the 10 microvolt critical-care figure, and the alternative causes."
  ],
  "cfg": {
   "state": "propofol",
   "bsr": 0.6
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Depth",
   "key": "cfg",
   "def": 1,
   "opts": [
    [
     {
      "state": "propofol",
      "bsr": 0.3
     },
     "Occasional"
    ],
    [
     {
      "state": "propofol",
      "bsr": 0.6
     },
     "Frequent"
    ],
    [
     {
      "state": "propofol",
      "bsr": 1
     },
     "No bursts"
    ]
   ]
  }
 },
 {
  "id": "bsr",
  "topic": "The numbers",
  "title": "Burst suppression ratio",
  "tldr": "The share of the recent record that was suppressed, shown as a percentage.",
  "lede": "A parking meter that reports how much of the last hour the space was occupied. Forty per cent is a share of time, and it says nothing about which car was there or when.",
  "body": [
   {
    "p": "The ratio takes the criterion you already know, suppression under 5 microvolts, and asks how much of a window of record fell below it. The answer is a fraction of time. Move the depth control and read the figure in the corner of the trace: mostly bursts reads around 25 to 30 per cent, mostly suppressed around 55, and with no bursts at all it reads 100. The figure drifts as the window slides along the record, because each new second replaces an old one."
   },
   {
    "h": "The window is part of the number"
   },
   {
    "p": "On the BIS monitor the ratio is the share of the last 63 seconds that was suppressed, so 5 per cent means three seconds of suppression in the last minute. A number averaged over a minute moves slowly, which is why suppression shows on the trace first and reaches the figure later. The readout on this card averages about the last half minute in half-second pieces, so it moves faster than a monitor would."
   },
   {
    "h": "What it cannot tell you"
   },
   {
    "p": "The number counts time below a threshold and has no way of knowing why the record went quiet. It reads the same whether the suppression came from the anaesthetic, from cooling, from low blood sugar or from a brain short of blood or oxygen. Studies that set the monitor's figure against a person reading the same trace found the monitor reported less suppression than was there, so the ratio is a prompt to look at the trace, and the trace settles it."
   }
  ],
  "src": [
   "Purdon 2015 Part I, p. 948 and Figure 8 - the burst suppression ratio as the fraction of a time interval in which the record is suppressed, 0 to 1; the plus and minus 5 microvolt thresholds separating bursts from suppression.",
   "Aydin et al. Anesth Analg 2026;142:1056-66. doi 10.1213/ANE.0000000000007877 - the BIS ratio is the percentage of the last 63 seconds fully suppressed; 5 per cent equals 3 seconds; the ratio rose with a lag behind visually identified suppression; no agreed threshold for a clinically relevant ratio.",
   "Garcia and Goldstein, Anesth Analg 2026;142:1050-54. doi 10.1213/ANE.0000000000007934 - algorithm-based suppression ratios underestimate suppression against visual inspection of the raw EEG.",
   "Guay 2025 Part 2, p. 1600 - burst suppression precipitated by ischaemia, hypoxaemia, hypothermia, hypoglycaemia and brain injury as well as by the anaesthetic.",
   "The readout figures are measured from the programme's own gate: half-second pieces of about the last half minute under 5 microvolts peak to peak."
  ],
  "cfg": {
   "state": "propofol",
   "bsr": 0.6
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Depth",
   "key": "cfg",
   "def": 1,
   "opts": [
    [
     {
      "state": "propofol",
      "bsr": 0.3
     },
     "Mostly bursts"
    ],
    [
     {
      "state": "propofol",
      "bsr": 0.6
     },
     "Mostly suppressed"
    ],
    [
     {
      "state": "propofol",
      "bsr": 1
     },
     "No bursts"
    ]
   ]
  },
  "readout": "bsr"
 },
 {
  "id": "sef95",
  "topic": "The numbers",
  "title": "SEF95",
  "tldr": "One line across the spectrogram with 95% of the power below it.",
  "lede": "Look at a loaded ship and you can see where the water comes up the hull. The waterline tells you nothing at all about what is in the hold.",
  "body": [
   {
    "p": "SEF95 is a waterline drawn across the frequency axis. Take all the power in the record, from the slowest waves to the fastest, and find the frequency with 95% of it underneath. The picture above is the density spectral array you already know, with that line drawn on it. This is how a monitor shows it, and it is worth noticing why: the line and the picture it came from are on the same screen."
   },
   {
    "h": "Why it moves the way it does"
   },
   {
    "p": "Slow, large waves carry most of the power. So as a patient goes deeper and the record fills with slow activity, the line drops. As they lighten and faster activity comes back, it climbs. As orientation rather than as targets: around 20 Hz at emergence, around 17 when light, around 10 when deep. The record above is at about 10.5."
   },
   {
    "h": "The catch"
   },
   {
    "p": "It is a summary, and summarising costs you the picture. On this exact record 95% of the power lies below 10.5 Hz, but 50% of it lies below 1.3 Hz. Same signal, two lines nine hertz apart. Which of them you are shown is a choice somebody else made, and so is the frequency band it was measured over, which here is 0.5 to 45 Hz."
   },
   {
    "h": "It is not the number on your monitor"
   },
   {
    "p": "BIS, PSi and Narcotrend are proprietary and are calculated differently. SEF95 is one of the few figures you can work out openly and check against the picture underneath it."
   }
  ],
  "src": [
   "Bong &amp; Yuan. Anesth Analg 2026;142:1155-68. doi 10.1213/ANE.0000000000007230 — the orientation values.",
   "<em>Provenance:</em> that is a narrative review rather than a trial, and one author declares a Masimo consulting fee and research grant."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "spec",
  "span": 8,
  "sef": true
 },
 {
  "id": "the-index",
  "topic": "The numbers",
  "title": "The index",
  "tldr": "The single number on your monitor, computed from this same signal by a method the maker does not publish.",
  "lede": "A credit score. It is built from real transactions by a formula you cannot see, and two people with very different accounts can carry the same number.",
  "body": [
   {
    "p": "BIS, PSi and the Narcotrend index are numbers from 0 to 100 built from the frontal EEG on the same strip, with lower meaning deeper. The formulas are proprietary, which is why this programme shows you SEF95 and never shows an index: any index drawn here would have to be invented. The record on this card is the record such a number would be made from."
   },
   {
    "h": "When the index reads adequate during suppression"
   },
   {
    "p": "Tap the second setting. Suppression has crept into the record, and the ratio in the corner of the trace has risen to around 15 to 20 per cent. In 62 patients aged around 81 having valve replacement, titrated to a BIS of 40 to 60, 29 had a run of at least ten seconds in which the index stayed inside that range while the suppression ratio stayed at 5 per cent or more. The median run was 52 seconds and the longest 202. The index read adequate while the record underneath it was suppressed."
   },
   {
    "h": "So read the record"
   },
   {
    "p": "An index is a summary of the spectrum you can already see, and where the two disagree the record is the observation. The editorial published with that study says to reduce the hypnotic when suppression appears even if the index drifts into the 60s. Treat the number as a prompt to look at the trace, because two states this programme can tell apart from the display can share one index value."
   }
  ],
  "src": [
   "Purdon 2015 Part I, p. 938 - indices scaled 0 to 100 with low values meaning greater depth; the algorithms in many monitors are proprietary; the indices assume one value means the same depth for every anaesthetic.",
   "Aydin et al. Anesth Analg 2026;142:1056-66. doi 10.1213/ANE.0000000000007877 - retrospective, 62 patients aged 80.9 ± 5.8 years, elective transcatheter aortic valve replacement, sevoflurane with remifentanil; 29 of 62 with BIS 40 to 60 and a suppression ratio of 5 per cent or more for over ten seconds, median run 52 s, maximum 202 s. Kreuzer and Schneider hold EEG patents; Kreuzer reports funding from Masimo, Narcotrend, Medtronic and Fresenius Kabi.",
   "Garcia and Goldstein, Anesth Analg 2026;142:1050-54. doi 10.1213/ANE.0000000000007934 - editorial: reduce hypnotic dosing when burst suppression emerges even if the BIS drifts into the 60s; reading the raw EEG as integral to training. Goldstein handled the Aydin manuscript as editor; both authors declare EEG-related patents and company links.",
   "The ratio in the corner of the trace is the programme's own measured figure, described on the Burst suppression ratio card."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Two records",
   "key": "cfg",
   "def": 0,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Maintenance"
    ],
    [
     {
      "state": "propofol",
      "bsr": 0.2
     },
     "Suppression creeping in"
    ]
   ]
  },
  "readout": "bsr"
 },
 {
  "id": "artefact",
  "topic": "Artefacts",
  "title": "Artefact",
  "tldr": "Signal that was never the brain.",
  "lede": "A microphone picks up the singer and also the traffic outside. The traffic is on the tape; it was never part of the song.",
  "body": [
   {
    "p": "The electrode records everything electrical that reaches it, and the brain is only one of the sources. Some of the rest comes from equipment and surroundings, which the sources call technical; some comes from the patient's own body, which they call physiological. The rule the app already teaches carries the whole card: technical artefacts have shapes physiology cannot make, and physiological artefacts come from muscle and eye, with their own topography."
   }
  ],
  "src": [
   "AR1, AR2, AR5, Berger-Estilita 2026, mapped to module 05."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "One at a time",
   "key": "cfg",
   "def": 0,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Clean"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "mains": 0.6,
       "mainsHz": 50
      }
     },
     "Mains on (technical)"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "emg": 0.55
      }
     },
     "EMG on (physiological)"
    ]
   ]
  },
  "section": "artefacts",
  "opener": true
 },
 {
  "id": "muscle",
  "topic": "Artefacts",
  "title": "Muscle",
  "tldr": "The forehead has muscles, and they are loud.",
  "lede": "Fingers drumming on the microphone stand. It arrives with the music, and it stops the moment the fingers do.",
  "body": [
   {
    "p": "Frontalis muscle activity writes fast, spiky voltage on top of whatever the brain is doing, loading the top of the display while the record underneath is unchanged. It rides hardest on frontal electrodes, which is exactly where the monitoring strip is placed."
   }
  ],
  "src": [
   "Suppressed by neuromuscular blockade, which is why it moves a processed index without the brain changing."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "EMG, then the relaxant",
   "key": "cfg",
   "def": 1,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Clean"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "emg": 0.55
      }
     },
     "EMG on"
    ],
    [
     {
      "state": "propofol",
      "art": {}
     },
     "Relaxant given"
    ]
   ]
  },
  "section": "artefacts"
 },
 {
  "id": "eye-blink",
  "topic": "Artefacts",
  "title": "Eye blink",
  "tldr": "The biggest thing on a frontal trace can be the eyes.",
  "lede": "A wiper sweeping across a dashcam lens - huge in the picture, nothing to do with the road.",
  "body": [
   {
    "p": "A blink writes a tall, slow dome lasting about a third of a second, far larger than the rhythms behind it. It is big, brief, stereotyped and repeating, which is how you tell it from a slow wave, and the engine draws it at about a third of its size on the back channel - the topography is a text claim here, since the primer window is frontal-only."
   }
  ],
  "src": [
   "Blinks and eye movement: large, slow, frontal. PHYSIOLOGICAL."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 140,
  "ctrl": {
   "k": "Blinks",
   "key": "cfg",
   "def": 1,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Clean"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "eye": 0.7
      }
     },
     "Blinks on"
    ]
   ]
  },
  "section": "artefacts"
 },
 {
  "id": "electrical-noise",
  "topic": "Artefacts",
  "title": "Electrical noise",
  "tldr": "The wall socket, drawn on the trace.",
  "lede": "The feedback whine from a PA system - it holds a single pitch no instrument holds.",
  "body": [
   {
    "p": "Mains interference arrives at exactly one frequency, 50 or 60 Hz depending on the country. Brain rhythms occupy bands several hertz wide, so a perfectly thin, perfectly steady oscillation at one frequency has a machine behind it. On this display the line falls above the 40 Hz top of the spectral array, so you find mains on the trace and in the quality figure."
   }
  ],
  "src": [
   "Mains interference: a single narrow line. TECHNICAL."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 70,
  "ctrl": {
   "k": "Mains frequency",
   "key": "cfg",
   "def": 1,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Clean"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "mains": 0.6,
       "mainsHz": 50
      }
     },
     "50 Hz"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "mains": 0.6,
       "mainsHz": 60
      }
     },
     "60 Hz"
    ]
   ]
  },
  "section": "artefacts"
 },
 {
  "id": "electrode-pop",
  "topic": "Artefacts",
  "title": "Electrode pop",
  "tldr": "Physiology has no jumps.",
  "lede": "A half-seated headphone plug. The music jumps when the plug moves, and the jump tells you about the plug.",
  "body": [
   {
    "p": "A failing electrode contact writes an abrupt step that then decays away, with a slow wander underneath. No brain process changes voltage in an instant, and the excursions run past 150 microvolts, beyond anything an anaesthetised adult cortex produces - both giveaways point at the contact."
   }
  ],
  "src": [
   "Electrode pop / movement: abrupt step with exponential decay plus drift. TECHNICAL."
  ],
  "cfg": {
   "state": "propofol"
  },
  "kind": "trace",
  "span": 8,
  "scale": 140,
  "ctrl": {
   "k": "Electrode contact",
   "key": "cfg",
   "def": 1,
   "opts": [
    [
     {
      "state": "propofol"
     },
     "Clean"
    ],
    [
     {
      "state": "propofol",
      "art": {
       "pop": 1
      }
     },
     "Pop on"
    ]
   ]
  },
  "section": "artefacts"
 }
];

/* ==========================================================================
   THE PRIMER — a basics on-ramp that runs before module 01.

   Everything here is ADDITIVE. It calls the app's own makeEngine, spectrum,
   sefBand, jet, BAND_DEMO, TRANSIENTS and P, so there is one engine and one
   theme table, not two.

   Written against the subset mini.js implements: useState / useEffect / useRef.
   No fragments, no context, and NO MEMOISATION OF ANY KIND — the build already
   rejects that, because P is mutated in place and a memoised subtree would stop
   seeing a theme change.
   ========================================================================== */

/* ---- scopes ---------------------------------------------------------------
   SCOPE is a singleton for the ONE instrument the app shows. The primer's index
   shows 31 at once, so it needs a map. Kept SEPARATE and additive: nothing here
   touches SCOPE, and SCOPE never sees these buffers.

   Held OUTSIDE the components for the same reason SCOPE is: a tab change would
   otherwise unmount every canvas and throw away its history.                  */

const PSCOPES = {};
const PSCOPE_MAX = 40;
const PSCOPE_ORDER = [];
const PCOL_S = 0.25;                 // seconds per spectrogram column
const PNCOL = 150;
const PNBIN = Math.round(40 / DF);

function pOrdered(s) {
  if (!s.scratch || s.scratch.length !== s.buf.length) s.scratch = new Float64Array(s.buf.length);
  const out = s.scratch, n = s.buf.length, head = n - s.i;
  out.set(s.buf.subarray(s.i));
  out.set(s.buf.subarray(0, s.i), head);
  return out;
}

function pScopeFor(key, cfg, span, wantsDSA, hold = 0) {
  let s = PSCOPES[key];
  if (s) return s;
  // hold: seconds of record to keep beyond what the window shows, so a figure
  // measured over the buffer (the burst suppression ratio) has a longer, steadier
  // window than the trace it sits on. The trace still draws only the last span.
  const need = Math.max(Math.round(Math.max(span, hold) * FS), FS * 4);
  // ch: 0 is the forehead, 1 the back of the head. The engine already draws both;
  // the primer only ever asked it for the front until the sensor card.
  const ch = cfg.ch ?? 0;
  s = { eng: makeEngine(3), cfg, ch, span, buf: new Float64Array(need), i: 0, t: 0, acc: 0, cols: [], dsa: wantsDSA };
  // prime the ring buffer, then the column history, through the SAME path the
  // live loop uses, so a DSA never opens as a block in the corner
  for (let k = 0; k < need; k++) { s.buf[k] = s.eng(s.t, cfg, ch); s.t += 1 / FS; }
  if (wantsDSA) {
    const per = Math.round(PCOL_S * FS);
    for (let c = 0; c < PNCOL; c++) {
      for (let j = 0; j < per; j++) {
        s.buf[s.i] = s.eng(s.t, cfg, ch);
        s.i = (s.i + 1) % s.buf.length; s.t += 1 / FS;
      }
      s.cols.push(spectrum(pOrdered(s).subarray(s.buf.length - WIN_N), NFFT, 3));
    }
  }
  PSCOPES[key] = s;
  PSCOPE_ORDER.push(key);
  while (PSCOPE_ORDER.length > PSCOPE_MAX) {
    const k = PSCOPE_ORDER.shift();
    delete PSCOPES[k];
  }
  return s;
}

function pAdvance(s, dt) {
  // v32: as in the scope, the fraction of a sample is carried to the next frame; after a background tab no more
  // than a second is drawn and the rest is let go
  s.owed = (s.owed || 0) + dt * FS;
  const whole = Math.floor(s.owed), n = Math.min(whole, FS);
  s.owed -= whole;
  for (let k = 0; k < n; k++) {
    s.buf[s.i] = s.eng(s.t, s.cfg, s.ch || 0);
    s.i = (s.i + 1) % s.buf.length; s.t += 1 / FS;
  }
  if (!s.dsa || !n) return;
  s.acc += n / FS;
  while (s.acc >= PCOL_S) {
    s.acc -= PCOL_S;
    s.cols.push(spectrum(pOrdered(s).subarray(s.buf.length - WIN_N), NFFT, 3));
    if (s.cols.length > PNCOL) s.cols.shift();
  }
}

/* ---- the burst suppression ratio of a held buffer --------------------------
   measuredBSR counts half-second pieces from the start of whatever it is given.
   Counting from the start of a sliding buffer moves the grid under the record on
   every sample, and the count then flickers as burst edges cross piece boundaries.
   Anchoring the pieces to the record's own clock makes the figure change only
   when the record does.                                                          */

function pBSR(s) {
  const sig = pOrdered(s), w = Math.round(0.5 * FS);
  const first = Math.round(s.t * FS) - sig.length;   // absolute index of sig[0]
  const off = (w - (first % w)) % w;
  return measuredBSR(sig.subarray(off));
}

/* ---- resolving a card to something the engine can draw -------------------- */

function pResolve(card, optIdx) {
  const c = { band: card.band, cfg: card.cfg, kind: card.kind, scale: card.scale,
              span: card.span, sef: card.sef, pol: 1 };
  let tag = "";
  if (card.ctrl) {
    const v = card.ctrl.opts[optIdx][0];
    tag = ":" + optIdx;
    if (card.ctrl.key === "scale") c.scale = v;
    else if (card.ctrl.key === "span") c.span = v;
    else if (card.ctrl.key === "band") c.band = v;
    else if (card.ctrl.key === "view") c.kind = v;
    else if (card.ctrl.key === "cfg") c.cfg = v;
    else if (card.ctrl.key === "pol") c.pol = v;
  }
  const cfg = c.band ? { custom: BAND_DEMO[c.band] } : (c.cfg || { state: "propofol" });
  return {
    key: card.id + tag + ":" + (c.span || 8) + ":" + (c.band || ""),
    cfg, kind: c.kind || "trace", scale: c.scale || 70, span: c.span || 8,
    sef: !!c.sef, pol: c.pol === -1 ? -1 : 1,
    dsa: c.kind === "spec" || (card.ctrl && card.ctrl.key === "view"),
    // the burst suppression ratio is measured over 32 s of held record, eight
    // gate periods, so the figure moves less than it would over the 8 s shown
    bsr: card.readout === "bsr", hold: card.readout === "bsr" ? 32 : 0,
  };
}

const pGrid = (span) => (span >= 2 ? 1 : 0.1);
const pGridLabel = (span) => (pGrid(span) === 1 ? "gridlines 1 s apart" : "gridlines 100 ms apart");

/* ---- one instrument window ------------------------------------------------
   Colours read P on every frame, so a theme change lands on the next frame
   without remounting — the same property that keeps SCOPE's spectrogram alive.
   The window itself stays specBg in BOTH themes: it sits inside a P.surface
   card, so a P.surface window would be the same colour as its own card.       */


function PrimerScope({ spec, height, small }) {
  const ref = useRef(null);
  const specRef = useRef(spec);
  const lastRef = useRef(0);
  const [ro, setRo] = useState({ pp: 0, sef: 0 });
  specRef.current = spec;

  useEffect(() => {
    let raf;
    const cv = ref.current;
    if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let off = null, octx = null, img = null;
    const fit = () => {
      const r = cv.getBoundingClientRect();
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
      const c2 = cv.getContext("2d");
      if (c2) c2.setTransform(dpr, 0, 0, dpr, 0, 0);
      return c2;
    };
    let ctx = fit();
    const onResize = () => { ctx = fit(); };
    window.addEventListener("resize", onResize);
    let obs = null;
    if (typeof ResizeObserver !== "undefined") {
      obs = new ResizeObserver(() => requestAnimationFrame(onResize));
      obs.observe(cv);
    }
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const minGap = reduced ? 1000 / 12 : 1000 / 30;

    const step = (now) => {
      raf = requestAnimationFrame(step);
      if (!ctx) return;
      if (lastRef.current && now - lastRef.current < minGap) return;
      const dt = lastRef.current ? Math.min((now - lastRef.current) / 1000, 0.5) : 0;
      lastRef.current = now;

      const sp = specRef.current;
      const s = pScopeFor(sp.key, sp.cfg, sp.span, sp.dsa, sp.hold);
      if (dt) pAdvance(s, dt);
      const sig = pOrdered(s);
      const w = cv.width / dpr, h = cv.height / dpr;

      if (sp.kind === "spec") {
        if (!off) {
          off = document.createElement("canvas");
          off.width = PNCOL; off.height = PNBIN;
          octx = off.getContext("2d");
          if (!octx) return;
          img = octx.createImageData(PNCOL, PNBIN);
        }
        const cols = s.cols, d = img.data, sb = rgbOf(P.specBg);
        for (let cx = 0; cx < PNCOL; cx++) {
          const col = cols[cols.length - PNCOL + cx];
          for (let y = 0; y < PNBIN; y++) {
            const o = (y * PNCOL + cx) * 4;
            if (!col) { d[o] = sb[0]; d[o + 1] = sb[1]; d[o + 2] = sb[2]; d[o + 3] = 255; continue; }
            const db = 10 * Math.log10(Math.max(1e-6, col[PNBIN - 1 - y]));
            const rgb = jet((db + 8) / 52);
            d[o] = rgb[0]; d[o + 1] = rgb[1]; d[o + 2] = rgb[2]; d[o + 3] = 255;
          }
        }
        octx.putImageData(img, 0, 0);
        const padL = small ? 0 : 26, padB = small ? 0 : 14;
        ctx.fillStyle = P.specBg; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(off, padL, 0, w - padL, h - padB);
        const last = s.cols[s.cols.length - 1];
        const s95 = last ? sefBand(last, 0.95, NFFT, FS, 45) : 0;
        if (sp.sef && last) {
          const sy = (h - padB) * (1 - Math.min(s95, 40) / 40);
          ctx.strokeStyle = P.specInk; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.moveTo(padL, sy); ctx.lineTo(w, sy); ctx.stroke();
          if (!small) {
            ctx.fillStyle = P.specInk; ctx.font = "600 10px " + MN; ctx.textAlign = "right";
            ctx.fillText("SEF95 " + s95.toFixed(1) + " Hz", w - 5, Math.max(11, sy - 5));
          }
        }
        if (!small) {
          ctx.fillStyle = tint(P.specInk, 0.55); ctx.font = "9px " + MN; ctx.textAlign = "right";
          for (let i = 0; i <= 40; i += 10) {
            const yy = (h - padB) * (1 - i / 40);
            ctx.fillText(i === 40 ? "40 Hz" : String(i), padL - 4, Math.min(h - padB - 1, Math.max(8, yy + 3)));
          }
          ctx.textAlign = "left";
          ctx.fillText("\u2190 " + Math.round(PNCOL * PCOL_S) + " s of record", padL + 2, h - 4);
        }
        if (Math.abs(s95 - ro.sef) > 0.05) setRo({ pp: ro.pp, sef: s95 });
        return;
      }

      // trace
      const scale = sp.scale, span = sp.span, pol = sp.pol;
      const n = Math.min(sig.length, Math.round(span * FS)), start = sig.length - n;
      ctx.fillStyle = P.specBg; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = tint(P.specInk, 0.10); ctx.lineWidth = 1;
      const gi = pGrid(span);
      for (let g = gi; g < span - 1e-9; g += gi) {
        const px = Math.round(w * g / span) + 0.5;
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
      }
      const mid = h / 2, k = (h / 2 - 3) / scale;
      if (scale > 55 && h > 60) {
        ctx.strokeStyle = tint(P.specRef, 0.26);
        for (let u = 0; u < 2; u++) {
          const yy = mid - (u ? 50 : -50) * k;
          if (yy > 2 && yy < h - 2) { ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(w, yy); ctx.stroke(); }
        }
      }
      ctx.strokeStyle = tint(P.specInk, 0.16);
      ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(w, Math.round(mid) + 0.5); ctx.stroke();
      ctx.strokeStyle = P.specInk; ctx.lineWidth = h < 70 ? 1 : 1.4; ctx.lineJoin = "round";
      ctx.beginPath();
      // Catmull-Rom when stretched: at a close-up window there are four samples
      // per cycle at 32 Hz, and a polyline through four points under-reads the
      // true peak by up to 29%.
      const sub = (w / Math.max(1, n - 1)) > 3 ? 6 : 1;
      const g0 = (j) => sig[start + Math.max(0, Math.min(n - 1, j))];
      let lo = 1e9, hi = -1e9;
      for (let i = 0; i < n; i++) { const v = g0(i); if (v < lo) lo = v; if (v > hi) hi = v; }
      for (let i = 0; i < n - 1; i++) {
        for (let q = 0; q < sub; q++) {
          const u = q / sub, u2 = u * u, u3 = u2 * u;
          const v = sub === 1 ? g0(i)
            : 0.5 * ((2 * g0(i)) + (-g0(i - 1) + g0(i + 1)) * u
                   + (2 * g0(i - 1) - 5 * g0(i) + 4 * g0(i + 1) - g0(i + 2)) * u2
                   + (-g0(i - 1) + 3 * g0(i) - 3 * g0(i + 1) + g0(i + 2)) * u3);
          const px = ((i + u) / (n - 1)) * w, y = mid + pol * v * k;
          if (i === 0 && q === 0) ctx.moveTo(px, y); else ctx.lineTo(px, y);
        }
      }
      ctx.lineTo(w, mid + pol * g0(n - 1) * k);
      ctx.stroke();
      if (sp.bsr && !small) {
        // measured over the whole held buffer, 0.5 s pieces under 5 uV peak to
        // peak, the same measuredBSR the app's own readout uses, on pieces
        // anchored to the record's clock. A backing pill keeps the figure
        // legible when a burst runs under it.
        const label = "BSR " + Math.round(pBSR(s) * 100) + "%";
        ctx.font = "600 10px " + MN; ctx.textAlign = "right";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = tint(P.specBg, 0.82); ctx.fillRect(w - 5 - tw - 6, 2, tw + 10, 15);
        ctx.fillStyle = P.specInk; ctx.fillText(label, w - 6, 13);
      }
      const pp = hi - lo;
      if (Math.abs(pp - ro.pp) > 0.5) setRo({ pp, sef: ro.sef });
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", onResize); if (obs) obs.disconnect(); };
  }, []);

  const label = spec.kind === "spec"
    ? "Density spectral array, 0 to 40 hertz, " + Math.round(PNCOL * PCOL_S) + " seconds of record, colour is power"
    : "Live EEG trace, " + spec.span + " second window";
  return (
    <div style={{ background: P.specBg, borderRadius: small ? 8 : 10, overflow: "hidden", lineHeight: 0 }}>
      <canvas ref={ref} role="img" aria-label={label}
        style={{ display: "block", width: "100%", height }} />
    </div>
  );
}

/* ---- readout -------------------------------------------------------------- */

function PrimerReadout({ spec }) {
  const chip = { fontFamily: MN, fontSize: 12, color: P.dim, letterSpacing: "0.02em" };
  if (spec.kind === "spec") {
    return (
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "7px 0 0" }}>
        <span style={chip}>{spec.sef ? "SEF95 · band 0.5–45 Hz" : "time across · frequency up · colour is power"}</span>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "7px 0 0" }}>
      <span style={chip}>{spec.span} s window</span>
      <span style={chip}>{pGridLabel(spec.span)}</span>
    </div>
  );
}

/* ---- index ---------------------------------------------------------------- */

function PrimerIndex({ opts, onOpen, onExit, band = "phone" }) {
  // the index as a grid of cards once there is room: two across in the wider
  // column, three on a wide page, each with a larger live thumbnail
  const cols = band === "wide" ? 3 : band === "mid" ? 2 : 1;
  const grid = cols > 1;
  const tw = grid ? 120 : 96, th = grid ? 66 : 52;
  const cards = PRIMER_CARDS.map((c, i) => (
        <button key={c.id} onClick={() => onOpen(i)} style={{
          width: "100%", textAlign: "left", cursor: "pointer", border: `1px solid ${P.line}`,
          background: P.surface, borderRadius: 13, padding: grid ? "12px 14px" : "11px 13px", marginBottom: grid ? 0 : 9,
          minHeight: 74, display: "block",
        }}>
          <span style={{ display: "flex", alignItems: "center", gap: 13 }}>
            <span style={{ fontFamily: MN, fontSize: 11, color: P.dim, flex: "0 0 20px" }}>
              {i < 9 ? "0" + (i + 1) : String(i + 1)}
            </span>
            <span style={{ flex: `0 0 ${tw}px`, height: th }}>
              <PrimerScope spec={pResolve(c, (c.ctrl && c.ctrl.def) || 0)} height={th} small />
            </span>
            <span style={{ flex: 1, minWidth: 0, display: "block" }}>
              <span style={{ display: "block", fontFamily: UI, fontSize: 16, fontWeight: 600,
                color: P.ink, lineHeight: 1.2 }}>{c.title}</span>
              <span style={{ display: "block", fontFamily: UI, fontSize: 12.5, lineHeight: 1.4,
                color: P.dim, marginTop: 3 }}>{c.tldr}</span>
            </span>
          </span>
        </button>
  ));
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <p style={{ flex: 1, minWidth: 0, fontFamily: MN, fontSize: 12, letterSpacing: "0.13em",
          textTransform: "uppercase", color: P.dim, margin: 0 }}>The basics</p>
        <ThemeButton />
      </div>
      <h1 style={{ fontFamily: UI, fontSize: band === "wide" ? 34 : 28, fontWeight: 700, letterSpacing: "-0.03em",
        lineHeight: 1.12, margin: "0 0 10px" }}>Before the modules</h1>
      <p style={{ fontFamily: UI, fontSize: 15.5, lineHeight: 1.5, color: P.ink, margin: "0 0 18px", maxWidth: grid ? 760 : undefined }}>
        {PRIMER_CARDS.length} terms, read in order. Nothing here uses a word that has not already
        been explained. Every panel is live and is generated on this device.
      </p>

      {grid ? <div style={listGrid(cols, 10)}>{cards}</div> : cards}

      <div style={{ marginTop: 16, maxWidth: grid ? 420 : undefined }}>
        <Btn kind="ghost" full onClick={onExit}>Done — go to the modules</Btn>
      </div>
    </div>
  );
}

/* ---- one term ------------------------------------------------------------- */

function PrimerEntry({ idx, optIdx, setOpt, onGo, onBack, narrow, band = "phone", tall }) {
  const c = PRIMER_CARDS[idx];
  const spec = pResolve(c, optIdx);
  const prev = PRIMER_CARDS[idx - 1], next = PRIMER_CARDS[idx + 1];
  const eyebrow = { fontFamily: MN, fontSize: 12, letterSpacing: "0.13em",
    textTransform: "uppercase", color: P.dim, margin: 0 };
  const wide = band === "wide";
  const figH = wide ? (tall ? 340 : 280) : band === "mid" ? 220 : narrow ? 152 : 180;
  const top = (
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: wide ? 10 : 6 }}>
        <button onClick={onBack} aria-label="Back to all terms" style={{
          background: "none", border: "none", cursor: "pointer", minHeight: 44, padding: 0,
          fontFamily: UI, fontSize: 14, fontWeight: 500, color: P.accent,
        }}>&larr; All terms</button>
        <span style={{ ...eyebrow, marginLeft: "auto" }}>{idx + 1} of {PRIMER_CARDS.length}</span>
        <ThemeButton />
      </div>
  );
  const figure = <PrimerScope spec={spec} height={figH} />;
  const readout = <PrimerReadout spec={spec} />;
  const ctrl = c.ctrl ? (
        <div>
          <p style={{ ...eyebrow, margin: "14px 0 0" }}>{c.ctrl.k}</p>
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            {c.ctrl.opts.map((o, i) => (
              <button key={String(o[1])} onClick={() => setOpt(i)} aria-pressed={i === optIdx} style={{
                flex: c.ctrl.opts.length === 4 ? "1 1 42%" : "1 1 28%", minWidth: 84, minHeight: 44, borderRadius: 10, cursor: "pointer",
                textAlign: "center", fontFamily: MN, fontSize: 12,
                background: i === optIdx ? P.ink : P.surface,
                color: i === optIdx ? P.surface : P.dim,
                border: `1px solid ${i === optIdx ? P.ink : P.line}`,
              }}>{o[1]}</button>
            ))}
          </div>
        </div>
  ) : null;
  const topic = <p style={{ ...eyebrow, margin: wide ? "0" : "22px 0 0" }}>{c.topic}</p>;
  const title = (
      <h1 style={{ fontFamily: UI, fontSize: wide ? 34 : narrow ? 27 : 30, fontWeight: 700,
        letterSpacing: "-0.03em", lineHeight: 1.12, margin: "6px 0 0" }}>{c.title}</h1>
  );
  const oneLine = (
      <div style={{ borderLeft: `3px solid ${P.accent}`, padding: "1px 0 1px 13px", margin: "13px 0 0" }}>
        <span style={{ ...eyebrow, color: P.accent, display: "block" }}>In one line</span>
        <p style={{ fontFamily: UI, fontSize: 16.5, lineHeight: 1.45, color: P.ink, margin: "4px 0 0" }}>{c.tldr}</p>
      </div>
  );
  const lede = (
      <p style={{ fontFamily: UI, fontSize: 17.5, lineHeight: 1.55, fontStyle: "italic",
        color: P.ink, margin: "22px 0 15px" }}>{c.lede}</p>
  );
  const body = c.body.map((x, i) => (x.h
        ? <p key={i} style={{ fontFamily: UI, fontSize: 15, fontWeight: 700, lineHeight: 1.4,
            color: P.ink, margin: "24px 0 9px" }}>{x.h}</p>
        : <p key={i} style={{ fontFamily: UI, fontSize: 16, lineHeight: 1.6,
            color: P.ink, margin: "0 0 15px" }}>{x.p}</p>));
  const sources = (
      <div style={{ background: P.surface, border: `1px solid ${P.line}`, borderRadius: 11,
        padding: "13px 14px", margin: "22px 0 0" }}>
        <span style={{ ...eyebrow, display: "block", marginBottom: 7 }}>Sources</span>
        {c.src.map((s, i) => (
          <p key={i} style={{ fontFamily: UI, fontSize: 13.5, lineHeight: 1.55, color: P.ink,
            margin: i === c.src.length - 1 ? 0 : "0 0 7px" }}>{withDoi(s.replace(/<\/?em>/g, ""), i)}</p>
        ))}
      </div>
  );
  // Back and Next, pinned to the foot of the screen so the way on is always in view
  const nav = (
      <div style={{ ...pinStyle(band, false, 26), display: "flex", gap: 10 }}>
        <button onClick={() => onGo(prev ? idx - 1 : -1)} style={{
          flex: 1, minHeight: 60, display: "block", padding: "10px 14px", cursor: "pointer",
          border: `1px solid ${P.line}`, borderRadius: 12, background: P.surface, textAlign: "left",
        }}>
          <span style={{ display: "block", ...eyebrow }}>&larr; {prev ? "Previous" : "Back"}</span>
          <span style={{ display: "block", fontFamily: UI, fontSize: 15, fontWeight: 600,
            color: P.ink, marginTop: 3 }}>{prev ? prev.title : "All terms"}</span>
        </button>
        <button onClick={() => onGo(next ? idx + 1 : -1)} style={{
          flex: 1, minHeight: 60, display: "block", padding: "10px 14px", cursor: "pointer",
          border: `1px solid ${P.line}`, borderRadius: 12, background: P.surface, textAlign: "right",
        }}>
          <span style={{ display: "block", ...eyebrow }}>{next ? "Next" : "Done"} &rarr;</span>
          <span style={{ display: "block", fontFamily: UI, fontSize: 15, fontWeight: 600,
            color: P.ink, marginTop: 3 }}>{next ? next.title : "All terms"}</span>
        </button>
      </div>
  );
  if (wide) {
    // the instrument and its settings on the left, held in view; the reading on the right
    return (
      <div>
        {top}
        <div style={paneGrid}>
          <div style={paneStick}>{figure}{readout}{ctrl}</div>
          <div>{topic}{title}{oneLine}{lede}{body}{sources}{nav}</div>
        </div>
      </div>
    );
  }
  return (
    <div>
      {top}
      {figure}
      {readout}
      {ctrl}
      {topic}
      {title}
      {oneLine}
      {lede}
      {body}
      {sources}
      {nav}
    </div>
  );
}

/* ---- the primer view ------------------------------------------------------
   Sits where Session sits: a top-level branch that bypasses the tab shell,
   because the primer is an on-ramp rather than a destination.                 */

function Primer({ prog, persist, onExit, narrow, band = "phone", tall }) {
  const start = (prog.primer && prog.primer.at) || 0;
  const [idx, setIdx] = useState(start > 0 ? start : -1);   // -1 = the index screen
  const [opts, setOpts] = useState({});

  useEffect(() => {
    persist({ ...prog, primer: { seen: true, at: idx < 0 ? 0 : idx } });
  }, [idx]); // eslint-disable-line
  // every move between the index and a term, either way, opens at the top
  useEffect(() => { toTop(); }, [idx]);
  const shell = SHELL[band] || SHELL.phone;

  const card = idx >= 0 ? PRIMER_CARDS[idx] : null;
  const optIdx = card ? (opts[card.id] !== undefined ? opts[card.id] : (card.ctrl && card.ctrl.def) || 0) : 0;
  const announce = card
    ? card.title + ", term " + (idx + 1) + " of " + PRIMER_CARDS.length + ". " + card.tldr
    : "The basics, all " + PRIMER_CARDS.length + " terms";

  return (
    <div style={{ minHeight: "100vh", background: P.bg, color: P.ink, fontFamily: UI }}>
      <Styles />
      <p aria-live="polite" aria-atomic="true" style={{
        position: "absolute", width: 1, height: 1, margin: -1, padding: 0,
        overflow: "hidden", whiteSpace: "nowrap", border: 0, clip: "rect(0 0 0 0)",
      }}>{announce}</p>
      <main style={{ maxWidth: shell.max, margin: "0 auto", padding: `20px ${shell.padX}px 44px` }}>
        {idx < 0
          ? <PrimerIndex opts={opts} onOpen={setIdx} onExit={onExit} band={band} />
          : <PrimerEntry idx={idx} optIdx={optIdx} narrow={narrow} band={band} tall={tall}
              setOpt={(i) => { if (card) setOpts({ ...opts, [card.id]: i }); }}
              onGo={setIdx} onBack={() => setIdx(-1)} />}
      </main>
    </div>
  );
}

/* ---- app ----------------------------------------------------------------- */

export function App() {
  const [tab, setTab] = useState("learn");
  const [view, setView] = useState("home");
  const [mi, setMi] = useState(0);
  const [pi, setPi] = useState(0);
  const [inSession, setInSession] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [inPrimer, setInPrimer] = useState(false);
  const [cfg, setCfg] = useState({ state: "awake", ch: 0, age: 40, bsr: 0, window: 5, scale: 200, map: "jet", art: {} });
  const [prog, setProg] = useState(EMPTY_PROG);
  const [theme, setTheme] = useState(P.name);
  const { narrow, band, tall } = useViewport();
  const shell = SHELL[band];

  useEffect(() => {
    loadProgress().then((p) => {
      if (p) setProg(p);
      setTheme(applyTheme((p && p.theme) || "dark"));
      // the landing is orientation, not a gate: shown on the first run only,
      // and reachable from More afterwards
      if (!p || !p.seenIntro) setShowIntro(true);
    });
  }, []);
  const persist = useCallback((p) => { setProg(p); saveProgress(p); }, []);
  // applyTheme mutates P in place, so the re-render triggered by setTheme is
  // what repaints the tree; Scope picks the new colours up on its next frame
  // without unmounting, which is why the spectrogram history survives.
  const chooseTheme = (name) => {
    const t = applyTheme(name);
    setTheme(t);
    persist({ ...prog, theme: t });
  };
  setThemeFromAnywhere = chooseTheme;

  const pt = MODULES[mi].points[Math.min(pi, MODULES[mi].points.length - 1)];
  useEffect(() => {
    if (view === "module" && !inSession) persist({ ...prog, last: { mi, pi } });
  }, [mi, pi, view]); // eslint-disable-line
  useEffect(() => {
    if (view === "module" || inSession) {
      setCfg((c) => ({ ...c, bsr: 0, age: 40, ch: 0, art: {}, casePos: null, combo: null, transient: null, epi: null, band: null, rec: null, real: null, polarity: 'neg-up', window: 5, scale: 200, from: null, ...pt.cfg }));
    }
  }, [mi, pi, view, inSession]); // eslint-disable-line
  // Every change of screen opens the new screen at its top: landing to primer,
  // a tab, a module, the next point, the way back. Without this the page kept
  // the old scroll position, and the primer opened part way down its index.
  const screenKey = [inPrimer, inSession, tab, view, mi, pi, showIntro].join("|");
  useEffect(() => { toTop(); }, [screenKey]);

  // This used to only write seenIntro: false. showIntro is state, set once at
  // mount, so writing the flag deferred the whole effect to the next launch and
  // the control looked dead. It also has to leave More, because the landing
  // only renders on Learn / home.
  const showOpening = () => {
    persist({ ...prog, seenIntro: false });
    setShowIntro(true);
    setTab("learn");
    setView("home");
  };

  const openModule = (i, atPoint = 0) => { setMi(i); setPi(atPoint); setView("module"); };
  const finishModule = () => setView("check");
  const finishCheck = () => {
    persist({ ...prog, done: { ...prog.done, [MODULES[mi].id]: true }, last: null });
    if (mi < MODULES.length - 1) { setMi(mi + 1); setPi(0); setView("module"); } else setView("home");
  };

  if (inPrimer) {
    return <Primer prog={prog} persist={persist} narrow={narrow} band={band} tall={tall} onExit={() => setInPrimer(false)} />;
  }

  if (inSession) {
    return <Session mi={mi} pi={pi} setMi={setMi} setPi={setPi} cfg={cfg} setCfg={setCfg} onExit={() => setInSession(false)} />;
  }

  const TABS = [["learn", "Learn"], ["drill", "Drill"], ["bench", "Bench"], ["ref", "Ref"], ["more", "More"]];

  // Tapping a tab swaps the whole screen with no focus change, so a screen
  // reader user was left where they stood with nothing announced. This string
  // only changes when the screen does, so the live region does not chatter.
  const announce =
    tab !== "learn" ? { drill: "Drill", bench: "Bench", ref: "Reference", more: "More" }[tab]
    : view === "module" ? `${MODULES[mi].n}, ${MODULES[mi].title}, point ${pi + 1} of ${MODULES[mi].points.length}`
    : view === "check" ? `Module check, ${MODULES[mi].title}`
    : view === "replay" ? "Your turn, the real case"
    : showIntro ? "Reading the EEG, opening screen"
    : "All modules";

  return (
    <div style={{ minHeight: "100vh", background: P.bg, color: P.ink, fontFamily: UI }}>
      <Styles />
      <p aria-live="polite" aria-atomic="true" style={{
        position: "absolute", width: 1, height: 1, margin: -1, padding: 0,
        overflow: "hidden", whiteSpace: "nowrap", border: 0, clip: "rect(0 0 0 0)",
      }}>{announce}</p>
      <main style={{ maxWidth: shell.max, margin: "0 auto", padding: `20px ${shell.padX}px 108px` }}>
        {tab === "learn" && view === "home" && showIntro && (
          <Landing band={band} tall={tall}
            onStart={() => { persist({ ...prog, seenIntro: true }); setShowIntro(false); openModule(0, 0); }}
            onSkip={() => { persist({ ...prog, seenIntro: true }); setShowIntro(false); openModule(5, 0); }}
            onPrimer={() => { persist({ ...prog, seenIntro: true }); setShowIntro(false); setInPrimer(true); }}
          />
        )}
        {tab === "learn" && view === "home" && !showIntro && (
          <Home prog={prog} band={band} onOpen={openModule} onSession={() => { setMi(0); setPi(0); setInSession(true); }} onReplay={() => setView("replay")} />
        )}
        {tab === "learn" && view === "check" && (
          <DrillScreen prog={prog} persist={persist} cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall}
            only={MODULES[mi].n} onDone={finishCheck} />
        )}
        {tab === "learn" && view === "module" && (
          <ModuleScreen mi={mi} pi={pi} setPi={setPi} cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall}
            onBack={() => setView("home")} onDone={finishModule} onReplay={() => setView("replay")} />
        )}
        {tab === "learn" && view === "replay" && (
          <Replay cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall} onExit={() => setView("home")} />
        )}
        {tab === "drill" && <DrillScreen prog={prog} persist={persist} cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall} />}
        {tab === "bench" && <BenchScreen cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall} />}
        {tab === "ref" && <RefScreen band={band} />}
        {tab === "more" && <MoreScreen prog={prog} persist={persist} theme={theme} onTheme={chooseTheme} onShowIntro={showOpening} band={band} />}
      </main>

      <nav style={{
        position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 10,
        background: tint(P.bg, 0.94), borderTop: `1px solid ${P.line}`,
        backdropFilter: "blur(12px)", paddingBottom: "env(safe-area-inset-bottom)",
      }}>
        <div style={{ maxWidth: shell.max, margin: "0 auto", display: "flex", padding: band === "phone" ? undefined : `0 ${shell.padX}px` }}>
          {TABS.map(([k, l]) => (
            <button key={k} onClick={() => { setTab(k); if (k === "learn") setView("home"); setCfg((c) => (c.rec || c.epi ? { ...c, rec: null, real: null, epi: null } : c)); }}
              aria-label={l} style={{
                flex: 1, minHeight: 58, background: "transparent", border: "none", cursor: "pointer",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4,
                color: tab === k ? P.accent : P.dim, fontFamily: UI, fontSize: 11.5, fontWeight: 600,
              }}>
              <span style={{ width: 20, height: 3, borderRadius: 2, background: tab === k ? P.accent : "transparent" }} />
              {l}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

class Boundary extends React.Component {
  constructor(props) { super(props); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error("EEG programme error:", err, info); }
  render() {
    if (!this.state.err) return this.props.children;
    return React.createElement("div",
      { style: { minHeight: "100vh", background: P.bg, color: P.ink, fontFamily: UI, padding: "44px 20px" } },
      React.createElement("div", { style: { maxWidth: 560, margin: "0 auto" } },
        React.createElement("p", { style: { fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: P.warn, margin: 0 } }, "Something broke"),
        React.createElement("h1", { style: { fontSize: 24, fontWeight: 700, margin: "6px 0 12px", letterSpacing: "-0.02em" } }, "The programme stopped."),
        React.createElement("p", { style: { fontSize: 15.5, lineHeight: 1.55, color: P.ink, margin: "0 0 16px" } },
          "Reload to carry on. Progress is saved per module, so you will come back where you were. If it happens again, the message below is what to report."),
        React.createElement("pre", { style: { fontFamily: MN, fontSize: 12.5, lineHeight: 1.5, color: P.warn, background: P.surface, borderRadius: 12, padding: "13px 15px", whiteSpace: "pre-wrap", margin: 0 } },
          String((this.state.err && this.state.err.message) || this.state.err))
      )
    );
  }
}

export default function Root() {
  return React.createElement(Boundary, null, React.createElement(App, null));
}

function Styles() {
  return (
    <style>{`
      /* No web font is fetched. The page states on the landing screen and in
         More > About that nothing is downloaded and no data leaves the device,
         and a Google Fonts import would have made all three of those sentences
         false while sending every reader's IP and referrer to Google. The font
         stacks below already name system faces as fallbacks, so the type
         degrades to SF / Georgia / SF Mono rather than breaking. */
      *{ -webkit-tap-highlight-color: transparent; box-sizing: border-box; }
      input[type=range]{ -webkit-appearance:none; appearance:none; width:100%; height:4px; background:${P.line}; border-radius:2px; }
      input[type=range]::-webkit-slider-thumb{ -webkit-appearance:none; width:26px; height:26px; border-radius:50%; background:${P.accent}; cursor:pointer; }
      input[type=range]::-moz-range-thumb{ width:26px; height:26px; border:0; border-radius:50%; background:${P.accent}; cursor:pointer; }
      button:focus-visible, input:focus-visible{ outline:2px solid ${P.accent}; outline-offset:3px; }
      button:active{ opacity:0.75; }
    `}</style>
  );
}
