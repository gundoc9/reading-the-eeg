import React, { useState, useEffect, useRef, useCallback } from "react";

/* ==========================================================================
   Reading the EEG — a teaching instrument for anaesthesia residents.

   Modules are mapped to the learning outcomes in Berger-Estilita et al.,
   Eur J Anaesthesiol 2026;43:1-12 (ESAIC Delphi consensus). Codes shown
   on each module are that paper's item codes.

   All waveforms are SYNTHESISED from published parameters, not patient data.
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
    full: "Lee HC, Park Y, Yoon SB, Yang SM, Park D, Jung CW. VitalDB, a high-fidelity multi-parameter vital signs database in surgical patients. Sci Data 2022;9:279. An open dataset of 6,388 surgical cases, with the forehead EEG of a BIS monitor at 128 samples a second. The recordings in Real records are stretches of 60 or 90 seconds cut from nine of those cases: 17, 818, 2038, 2182, 2601, 2949, 4609, 4889 and 5918.",
    doi: "10.1038/s41597-022-01411-5",
    note: "Used under the Creative Commons Attribution 4.0 licence, which the recordings keep. Changes made here: each stretch is cut to length, centred on zero, joined end to start so that it repeats, and stored to the nearest quarter, half or whole microvolt. Age, drug levels, BIS and suppression ratio are the dataset's own. The dataset is anonymised. The background activity of the drawn states takes its shape and size from the spectra of twelve maintenance recordings in the same dataset.",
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
    ["RW7", "Raw EEG across induction, maintenance and emergence, including baseline", 2, "10"],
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
    ["CI1", "Clinical immersion, including video-based scenarios of real EEG", 1, "15: short real recordings, not whole cases or video"],
    ["CI2", "Use video and pictures from real clinical scenarios", 1, "15: real recordings with the monitor's own figures"],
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
    n: "05", id: "artefact", title: "What is not the brain", mins: 9,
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
      { t: "Everything before this module was drawn. These are recordings from real patients in an open research database, and each one is a short stretch that repeats.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "This is a woman of 20 on propofol. BIS and SR under the picture are the monitor's own figures, recorded with the trace, and the switch shows the drawn version of the same state." },
      { t: "Her propofol is steady at 3.0 µg/ml at the effect site. The slow waves along the bottom and the alpha band near 11 Hz are the two things the drawings taught you to find, and both are here.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "Watch the alpha band thicken and thin from second to second. Then use the switch: the drawn band does the same, with less activity around it." },
      { t: "This woman is 73 and her propofol is steady at 2.7 µg/ml. Her monitor reads a BIS near 42, close to the last patient, yet her alpha band is faint and her whole record is smaller.", r: "vitaldb", cfg: { rec: "c2038", real: true, state: "propofol", age: 73, scale: 300 }, ctrl: "real", look: "The slow waves are still there, and the alpha band that was clear at 20 is hard to find at 73. Age changes the picture covered this with drawings." },
      { t: "This man of 40 is on sevoflurane at an end-tidal 1.8 per cent. The slow waves and the alpha band are here again, and the space between them holds more activity than it did on propofol.", r: "vitaldb", cfg: { rec: "c5918", real: true, state: "sevoflurane", age: 40, scale: 300 }, ctrl: "real", look: "Look between 4 and 8 Hz. This is the theta that the drawn sevoflurane shows as a stripe, and on a real record it is a faint fill." },
      { t: "This woman of 29 is also on sevoflurane, at an end-tidal 2.0 per cent. Her picture is close to the propofol recordings, because the two drugs share the slow waves and the alpha band.", r: "vitaldb", cfg: { rec: "c2182", real: true, state: "sevoflurane", age: 29, scale: 300 }, ctrl: "real", look: "Read the depth from the picture and take the name of the drug from the anaesthetic machine. On these recordings the two drugs are hard to tell apart." },
      { t: "This man of 76 is in burst suppression on propofol at 3.0 µg/ml. Bursts of activity alternate with flat stretches, and the monitor's suppression ratio, SR, stays near 57, so more than half of the last minute was flat.", r: "vitaldb", cfg: { rec: "c2949", real: true, state: "propofol", age: 76, bsr: 0.55 }, ctrl: "real", look: "On the spectrogram each flat stretch is a dark gap between columns of colour. The drawn version has shorter bursts and shorter gaps, so its gaps show less." },
      { t: "This man of 68 is in burst suppression with his propofol near 1.7 µg/ml. That is about half the level the first patient had, and she showed no suppression at all.", r: "vitaldb", cfg: { rec: "c818", real: true, state: "propofol", age: 68, bsr: 0.4 }, ctrl: "real", look: "His monitor reads SR near 39 and BIS near 26. A low figure on the pump does not rule out a deep picture." },
      { t: "Burst suppression happens on sevoflurane too. This man of 71 has an end-tidal of 2.9 per cent, and his suppression ratio moves between 33 and 64 over this stretch.", r: "vitaldb", cfg: { rec: "c2601", real: true, state: "sevoflurane", age: 71, bsr: 0.5 }, ctrl: "real", look: "The pattern matches the propofol recordings. Burst suppression does not tell you which drug caused it." },
      { t: "Real records are less tidy than drawings: amplitude differs from patient to patient and more activity fills the space between the bands. The slow waves, the alpha band and the flat stretches are still the things you learned to find.", r: "vitaldb", cfg: { rec: "c4609", real: true, state: "propofol", age: 20, scale: 300 }, ctrl: "real", look: "This module has no awake or induction recording, so those two states stay drawn." },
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
  body: "Apart from the short recordings in Real records, every waveform in this programme is synthesised. It can teach you to recognise a signature and to describe what you see; it cannot teach you acquisition, and a few short recordings are not a case. That gap closes with real recordings and time at a monitor, not with more simulation.",
  links: [
    ["EEG for Anesthesia", "A free video introduction to the signal and how anaesthetics shape it.", "youtube.com/@eegforanesthesia3954"],
    ["PALNET workshops and site visits", "Small-group interpretation of real cases, and in-theatre teaching at your own institution.", "pedseeg.com"],
  ],
};

/* ---- the author's other teaching apps, listed on the About page ----------- */
const SAME_AUTHOR = {
  title: "More from the same author",
  items: [
    ["Reading the clot", "TEG and ROTEM, one term per card, with the normal trace drawn beside the abnormal one.", "gundoc9.github.io/reading-the-clot"],
    ["Cannulation geometry", "Insertion angle, catheter length, and how far the tip reaches into the vein.", "gundoc9.github.io/cannulation-geometry"],
    ["How the AI you use works", "The words for what happens once your prompt is inside the model.", "gundoc9.github.io/how-the-ai-works"],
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
    d: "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" },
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
    d: "AP0C/v0A9+36CQkAAAEFA/z7+v3/AQMHCAb/9fL5AP7/BAYCAwMECP/v+AYG/vwABAL49v4FBgUFBwgEAgUD/f8CAQEA//z4+gIGAff2AAT+/wIB+/kCCg4NCgUA/gAB//r6//779vT8APj3AQL//wQOEBANCQgI/+/i4+z5/vsBChMZFgwFAwYHAf3/+/bz8fL1+v4ABgoF+/b5AP/5+QAFDw8CAwkHBwgHBPzw7uzn8gUJBw8VEAkC+vf39PX2+AIPFBMODAwMCAL7+fnz7e/0+Pz69vf4/AIDAgQHCQMABQQDCwj89/j+BwL9/v0FDgX3+AAEAv3//P0CAP8B/Pr59/wEBwgKCgsKBgIA/fv6+/n7AAD9/P3+Af79BAYD/vwBBf/7AQIDAwEBBAb/+vn+/v8AAQMFBgMEBAD///z+AP39/vn+BQD7/f7+/Pz/AgH9/wkUEQwHAgD26uz09f4CAwoJAQEKDAYBCAn88/sB+fHy8v0MA/T7BgcHCg0NCQQB/fz99e/3+/b8APz4/AQKCgb/AAcNEBEE/fvt7AEKBfvs8/jyAhQJ+fsFCQgDAPr2/f/3+gkQCQT/+Pn/BAb//v78/gIFCxMUEAD0+Pv4+vv6AAkKAvft8f/+9v4LCwD8/QMJCQUFBwYEBQUC/wIC/fb1/QD9AgkJBgcD//z4+Pj0+gID//39/wUDAQACBQYEAAD/+/Py+PsAAf/9AP/5/wsQDwgGDRALAvHp6evu+wIEAwYA+wEI/vwDBgQB/Pz8AgT+/wT+AAQAAgkHBQgJBP79///+AAAABAcB/P38+vr+/PoABgIB/v4BAQADAQEDBAQFAf79/wH+/gIBAQMD/v4BBAMDBQH+///9/wEA/wIB+vwDAPz+/gAB/v8CAf///wMB//8A/v///wAA/v8BAQEA/v4AAf/+AAH/AAEAAQIAAf8CBQP9/fv3/AEBAwQDAQAB//79+/3//wAAAQMB/wD//wL//wABAQIBAQEB/wABAv8A/wAA//v+BAMBAv8AAQH/AP///wEBAQABAQAAAAD/AQEB/wECAP4AAQEAAP8B//8AAQD//wACAP8A//8BAP8AAQIAAAL//gEB/wAB/v//AgIA/wIAAQH+///+AgH/AQL/AP8AAAABAv4AAv36AQQDAP8AAf8BAAD///8A/QEB/wED/f8B/wABAAD/AQH+/wD/AQL/AAD///8AAAICAQH+/QAC/wEA/wAB/wECAf7//wICAQAA/v//AQD/AQEAAP/+////AAADAP//AAAA/gACAv77/wQDAQD/Af4AAv79AQEAAP//AQAAAP4AAP4AAgL/AAECAQH/AAAAAAAAAAIAAAABAQD/AgD/AQD/AAD/AQAB/wAA/wD//wIB//8A/f8DAf//Af7+AwEAAv/9AP//AQEA//8BAf/8AAMDAP//AAAA/wH/AAEBAAEAAAD/AAEBAAAA/wAA//4B/wEAAAD/AAAAAgD/AAL+/gH/AAEBAAD8/QEEAf4AAP7/AQACAQAAAQEB//8BAQAAAAEA/wMB/wEB////AAEA/f8CAf7+AQH+/wEAAAD7/QQEAQH/AP//Af//AAMAAP4AAQEAAQABAP//Av8AAQD/AgEA///+AAAB//8AAf//AP//AgD7/AIDAgEB//4AAQEBAQD+/wEBAQEBAQH/AQH+/gEB/wAA/////gEC//3//wEAAP0AAv8AAf//AP78AAMDAQAAAP8AAAAB//4CAP//AQABAAID/wAA/wECAv8A//8AAP8AAQD/AP8CAQH//gEBAP8B//v9AgQD//7/AAH/AAIA/gACAP8BAQAAAQD/AQD+AAABAP7/AgIA/wEBAAH//wMB/wEA//8AAQIA/vz6AAQCAQABAgIBAAD//v4AAQD/AAID//8AAAAB/wD//gAA/gAA/wEBAQH/AAMAAAL//wD/AAH//wAAAP8A/wAAAAABAPz/AgIBAAAB//8BAAABAv8BAQD//v/+/wIBAP/+/wEAAQEA/wAB/f4AAAECAP8AAQH/AQEAAP/+AP///wD/AQH/AAEBAf/5/QUDAwD+AAH/AAECAgAAAQAAAQH//////wIAAAD+/gEA//8AAAD+AQL+AAEAAQH+/wEA/wD/AAIA/wEA/fz9BAQAAAH/AP//AQEAAQD//QAAAAABAAIB/wD//gD/AAIBAgL/AAH/AQH/AAMCAAAAAQH+/v//AAL//f8A/P8DBP8AAP//AgMC/wABAP8A/////wEB/wABAP8AAQEA/wAA///+AAIBAAABAAAAAf8AAP7/AP3+AgMCAwEA///+/gAB/wABAAEA/wAAAQEA//4AAAEAAAD//////v8CAP8BAf8CAf////8AAP79AwQBAQD+AgIAAQEAAQL//QAA/v0AAAABAAABAQD/AAEAAAAAAAEAAP8AAQIB/wAB/wEAAP/+AAL/AgD/AQH/AQD/AwD/AgAAAP7+AQD+/wAAAQD+AAEAAAAAAAAGCgQCA/78+vHy+wsTFAXw4+7q4un2BiQe+ebe5hY1OCgVFA7l0NXpGSLv4/b5ARAeH/ne9iZJOfbW3u4A8c/e8fAGEvnyBxkiKicN4srbABEKAv39BAkPEgUCAvDm9wgKAAIE8NrtEBIDBREI8/D2+AocD/bo7gYRCAX97/D+EiMkFAHw7fD19PX4+fwIDAgCBAP68fkDChEPBQD9/AMFAAH/9e/9+e72APz6/g0fIRT95+n2+wMLDhEOCv7y9f736OHp+xEeIxsSCQL/+fL8Cf3r7fT0/AEACBQTFBEA9fnz8Pn7+P8HCg0OCgICAfn5BAb8+/z17voGCxMSBf3y6/j9+vTv/REPCQ4OBwMDBQT78+7t9f367vD7/vsCEBkUDRESCPn2AwPz9AQHA//19QwVAezu7+fq+gcKBP8LEAwPFAwE/vr28Ons+wkH+/Ly+gIEBAoMCAD9+wEF//Xz+AAEBwgJDQr7/v33+wgKDAT8+/r4+v0IDgsF+en2BQUGCQMEBgoG/fr7+P4CAQkK//7/+O7s+AT99/z9/P3+BAYDAPz8AwH+CRIKAvn2+P8HCAkJAf7+/P39/v8BAv/59/f+CAYEBQYB/fz8+vb4/wQBAQX++wQQDgf/AwcJDAsB+f0DAf39//n8AwH5/AIF/fr9Av/7AgsKAfj19fr/AQQJBf4FCwUGCQT39wAFAvv6+vXw8fUFExURDw8LBf/9+vn06+nr9gkL//j4AQ0TDgoC9vwA+fsBAP38/QUKBwcF//z+BAsJBPv09PHx/wL+CQ4JDRALCAcEAwH57u72+vz+/v349PgBBwUIERIB+gAC//r18PD4AwUEAv4FEQ8KBgH//gAA9PT9AQwN+Obr+gMEAfz3+QAKCf3z7/X/AgABBg0L/fsECggICQsIA/n49/n6/gEDBQcD+/X39v4IBPf1+QIGBQYD+gADAwUE/P8B/wADBAMAAwT78vkGBfz/BgP/AwkPDwT28PL09gUN+O36CAsF/QAHExYOCwwJ+e7x9O/z/gL++ff9AP77+AASDPoBEQ0IAfj6APj8EiAaBfgEEAr87+Tk7vn+//n4AAUCBBEWFhENB//49/z//PDt9fr7/QEDAfz2+AMGBQUFBQkH/Pf2+f38/wcE9vgCAf0CBgL9AAH+/gQHBgICAgT++wAFBAkLA/r08PP6AQcD/v8BAgEBAf7/BAMDAwEDAv/7/P8FCAYD/vb0/AL//gEDBwcDAQMFA/77/Pn4/P8AAgAAAQAABAIBAgEAAwAAAAEBAAD+/AIFAgAB/wAAAP4CAwD/AQL//wABAQEA/v8AAQAAAAH/AQEC/v4B/wACAAABAAAB/v4BAAAAAQH/AQIAAf/+/wABAP8BAQAAAP//Af8B/wACAP4AAf7/AAEAAAAA/gAAAAEAAAAC/vv+AwQDAf8AAf//AQACAf7/AQEA//4CAf//AAABAP///wAB/gECAAAAAAAA/gABAAABAAAAAAD///4BAQEBAQH/AP8AAAEA/gAA//8AAgEBAP8AAP7+AAACAAAB//8BAQAA/v8BAv/9+wIEAwL//gAB//8AAAAAAgIAAP4AAv/+AP//AQAAAf8DAP0BAf4AAQEA//8BAP///wABAAD//QEAAAL//wEA/gABAQEBAAH//v3/AgIBAf8AAAD//wEA/gEB/wEC/wABAP//AAEC/vz8AAUDAgD//v8BAf8BAQAAAgD/AP8AAf//AP8A/gAAAAECAP//AAH//wACAP7/AQH/AAH+AAEB/wEA//8AAAIAAP8AAgD/AP//AAEA/////wABAAEA//8A/gAAAAMB/wD/AAL/AAAA//39BAQBAAACAAEAAAEA/wD/AgD8/wIAAf79AAD/Af/+AgD/Af/+AwD9AAD+AQH/Af8AAP8BAf8AAAABAf7+/v8BAQD+/wAAAAABAQD+AP8AAgAB//7/AAACAf7/AAIB//8BAAIA/wD/AP/7/wQFAQEAAQH/AAEBAQH+//8BAf8AAQAB/////gEB/gEC/gAB//8BAP8CAAAAAAEBAQAA/wAAAAH/AgD/AQH+/wH/AAH/AAEBAAAB/wEB/wEC/////wD/AQH+AAIA/wEA//8BAAEB/foAAwEEAP0AAQEB//8A/wAB/wEC//8BAQD/AP/+AQEAAAABAf8AAP8AAAAAAAEB/wACAQD/AAD//v8AAAAA/wAA/v8BAQEAAAEBAP8BAQD/AAACAQAAAf7/AAD/AAECAAAB//8BAP8A//v+AwQAAv/+AQD+AP8AAAEA/wAAAAD+AAEAAQEB//0CAAD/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Af7+AAEAAAECAP4AAAABAQAAAQD//wEBAQH//gABAP//AAD+AAAAAQAAAfz7AwMBAgH/AAD//wABAP//AAEB//8DAP4A//4CAP8CAv8BAAD//wEAAgH//gH//wAA/wABAf8AAf//AgD9AAABAf7/AgL/AAH+/wIC//4AAQABAf7/AQH+AP//AgL//wD/AAL/AAD8/AMEAgD/AAD/AQD+AQH/AAABAPwBAwH+Af/9AAL/AQMA/QECAP8AAgEAAf8AAQD/AAD/AQAAAAAAAAEA//8BAAAAAf4BAwD/Af//Af79AgEBAP4AAP7+/wAAAP8BAwABAv////4AA//6/wMDAgH/AP//AQEBAAACAAEB/f8BAAAAAQH/AAD//wH/AP//AQAAAf4A/wABAAABAP//AAEBAP8AAQL///4AAP8AAP8CAQABAP8AAAEAAAAAAQEAAQAA/gAB//0AAAEAAAAAAQL/Av/7/QICBAH////+AQH//wH//wEBAQEBAP8AAP///wABAP8A/wABAAD//gEAAP8AAQIA/////wD//wABAAAAAAACAgAAAAD//gECAAAA/wAB/gABAP//AQD+/wABAAD/AQL//gACAf//Av/9/gQEAgH+/gEAAf8AAf//Af/+AgH/AP8AAQD/AP8AAP8AAAD/AP4AAAIC/wAC//8AAAAB/////wEAAP8AAAIAAAD/AAEB/wABAP4AAf8BAQECAAEAAAH//QAAAQIAAQAA/wD/AQL//wD7/QMEAQL//wICAQH//v///wIAAQIA/wD//wEAAQIAAf//AAD///8AAgD/AP7/Af/+AAEBAAIA/wAA/v8BAQD//gEBAAABAv//AQH/AAECAP//AAMA/v7/AAAAAAIAAQEAAQEAAv////v8BAQCAf8AAv8AAgD/AQD///4CAf8AAf8AAP8AAAEAAQH+/QEBAP8A/gAA/wACAf8CAv/+/wIBAAAB/wD/AAD+AAH+AQH9AAMA//7/AgAAAQD/AQEA/v8AAQAA/gIEBP/+AAAAAAAAAPz6AgYCAAEB/////wEBAQH//gEB/QD//wEC/v8AAQABAQD///8AAf8B//8CAf8AAAAC//8AAgAAAQAAAP/+AP///gABAP8DAf7/AQAA//7+/wIAAQECAP//AQEC/wAAAf8AAQH/AQEB//38AAICAf7/AwD/Af8AAf//AwD+//8AAP//AQL/AQIB//4AAQD//gEBAAIB//8A/wAA/v//AP///QABAP4BAQAA//8BAQAA/QABAAAA/wAC/wEA/wAAAAABAP8BAf//AgABAQEAAwQDAQD6+P4LEQn6+wEGBAP+6eHu8+zq4t79IyUPERsR/vXx+AsUCgkH+vUCEAXm3PIIBgwcFf8EGBECDQbt7PX48+3r5t7uAAEPICM1SSzy0Nrv7dnb7QcJ6uIAIjs/KAfw7/sA/Ova4vP5+/7+CRYP+/UCBwQGBAYNCgIE/PP7CQsDAAHy5fP++OvoAR4UBAUJDRMbIhkB7+vu6+jzAQsUBe/q+woPCw8MBQr/6eTk7gMOEREIDxgNAvv0+Pz28/Lw9vr6AAcD/gYTGhcK+/X09Pz66Oj8CA8VCwYK/OjsCxYA9fv39f//8/H9Dw3++v4BCQ4J+errBRoYERETDgT89vHy+PT4Bf3s8PwECgn9BBkWAwH78vb+//zv8QsXDwUGDxQL/vr37uPsAQD19fsBBAH+BQoHAv36+/nx9QQKBQMGBQEDCQoKDQ8P/ODZ8g0WEggDBAcMDwoFAffv9fnw4tvwDREHAAMOFBAODAsK/vPz9fz/+fsHCwL48/r7+f788/b59gEPEhITDgoNCwX88Obk7/r/AP//AggOBvbs8gIOBvz8/f4EBgL7+AUPA/T9ChAMCgwNB//39ff39Pn/BA0LAPn38PD6APzy9AUL+/gA//4CA/v5/P0EEBMUFAwGA/z5/P369vT3/v77/P36/gcE/wIDBQoJCAkHAgD8+PD0AQoKCwYEB//2+P3+AwQICgYBBQoKBQUHAfn69vLz+gULAfbr6voIDA4LA///AgDw7vf8/gIJDAgBBAH59vj29vwJEAv++wMKCgYA/wD99ern8v4ICwoLCAUBBA0TCfz7+PHs5eT6ExoUB/bx/Q8QBwIA/QMC/v759vwC//n7/Pr19vwKFxoVExEJ/fLu6unt9f7//PwECAUHCwT9/gEECAUDBAH/AP/8Af/7/gUHBgUFBwQC/v4CAPn9AgH//f7++fsA//8CBQUDAQAA/gD//f78AAD//gAB//39//38/P8AA///AwT/AAEAAQMCAQH/AQP+/QH////+AQL+AQMAAAADBAH/Avz7//8BBQIBAf4AAQEBAP4A/PkFDREH+fD1/AAA+/v+//4ABP/6BxQVEgHr5fcOCPLw/QoOAvf///n4+/4CBAIBAgIDAQEBAP38AQAGCgwKCAQGB/np9QL89wACAgP++P8FAPf1+wEFAQAECQ0J/PwB+/n8/P4AAP8AAP//AQIBAwH+AgMCAv8B//8BAfr9AQACBAQDAgECAQICAf77/AIDA//9/v7/AQAAAgH//wH/AAIA/gAC/////wEAAAACAAAB/wABAP8CAf8AAP/+AAAA//8CAAAAAP8AAP/+AQEA/wH/////AAIA/v8BAP8CAv7/Af/+AP/+AAEAAQEAAgH+AAEA/fwABAQBAAH/AQEB/QACAP8AAAAAAAABAQACAP7/AP8A/gACAAAC////AAAA/wEBAAH/AAEBAAABAAAAAAAB/wD///8B/wABAQEAAf//AQD/AQEAAP8AAAECAP8A//8DAf8BAf4AAv39AAMDAgH+AAAB//8B///+/wAAAAEAAAAA/wEB/f8BAv////8BAP4AAf//AQACAP8BAQEA//8AAQD/AAL//wP//wMAAAH+AAH/AAIAAAAAAAD+AAECAQAAAf//Af//AAD//QECAf78+wEEAgEA/v8DAf8AAgD/AQMB/wEAAP///wAB////AQIB//8AAQEA/v8C//8BAAABAAEAAAEA//4AAgD/AQD/AQD9/gACAP8CAQAAAAAA/wABAP4BAAD/AAABAAAAAAIAAQAAAQEAAPz7AQMDAv/+AQAAAf8AAAAAAQIC/gAA/wEAAAAA/gABAAABAQD+AAEA//8AAAH/AgAAAP/9AAEBAQEB//8BAAAAAAAA/v8BAQH/Af8AAAD///8CAf0AAf8AAv8BAP8BAv7/AQICAP7///z/BAIA/wD+AAAAAAEAAQAB//4CAf//AgD+/wEB/wD//gH//wL//wL+/wH//QEB/f4BAf8BAQEAAP8BAf//AAAAAf4AAAEA//8AAAABAQAAAAEAAP///wH//wEBAAH+AAH//wH/AAABAPz9BAL/AgACAQD///8BAP4CAf8BAP7/AgD+AQH/AAH/AAAAAAAAAAAAAAH/AAL//gEB/wAAAAEBAf/+AAD//wEBAQAA/wEAAAH//wIBAAH9/gAAAAL+/wIAAAMAAQH+/gEA/wIAAAL/+wAFAgEA/v///wH//gAC/wD/AAAB/wD+AQH//wIA/wEAAAMCAP8AAQD//wAAAQH+/wD//gEAAAIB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" },
  c17: { label: "Real record · burst suppression", who: "Man, 85", dose: "propofol 3.0 µg/ml", vcase: 17, n: 7664, q: 0.25, x0: -37,
    bis: [19,20,20,21,22,21,20,20,19,19,18,18,17,16,16,15,14,14,13,13,14,14,15,16,16,17,17,17,16,16,15,14,14,14,14,14,14,14,14,14,14,15,16,16,16,16,16,16,15,14,14,14,14,14,14,14,14,14,15,16],
    sr: [55,53,52,50,49,50,52,53,54,56,56,58,60,61,63,64,66,68,69,69,68,66,65,63,62,60,60,60,61,62,64,66,67,67,67,67,67,67,67,67,66,64,62,61,61,61,62,63,65,66,67,67,67,67,67,67,67,66,64,62],
    d: "AP39/QEJBwb58fgE/gH/AQYB+fn59wIFCQUC/gYDAP/7/P/9+v/8/v8GAQH+/wAB/AEIBQIDBf/89vz+AQIFBQL8/gT8+/sC/f79BAEBAAUC/fwCAvwEBQX//f4KBwP//v/+AgMEAQMA//0AAAD8AAD+/v8EBAL+BPz9/gD/Av//AP8D//79APwCAAICBQEC//0A/QEAAwMFAwT9/fz///78AAL+BQQFAgD+AgAA/wD//v7/AP4DAAD+BQECAgYCAAD5+/8CAAYDAgAE/v39BQMBAP///QAAAv7//QICBQEA//8A/gAABP///gP9/fwC//4AAv4ABP4C/gIBBQIBAAIB/v79/fwDAAEBBQAC/gD+AQAAAf8CAQL/Av4CAQH/BAL/AwIB/gH+AQAB//79AgABAfwCBAD8Av8EAAH+AgIE/vwAAgH+AP0D/wQCAv38/QACAQAAA/4B/f8AA/v/AwH9/wL+/P4C/gEAA////gEDBQL8/v0BAP/9BAAB/wEAAgIBAf0AAQT+AAEF/gP/AAABAQIC/gEBAf0B/wMABP/8AQT+/wIAAf8AAAP+AAED/f4C/wUC/fwB/AQA/wED/wX/AP78/gD9/wT7AAEBAQH/AQH9AQL/+wD/A/0A/wP+/gEB/gEEAAH+//8B/v/9AAEA/wEC/QH/AgEDAAD/A///AwH+AQT9BQL//QL/AwADAQEA/v7+//8E/wICAP8D/QAFBP/+AAEGAQT9/v0DAAD+AQD+/wMB+QD+AAEB+gEAAAABAAEC/gH//v0B//////z/Av//AAD+Af4D/gD/Af4B/wICAAH/Av8CAQIAAP4A/wEA/wIB/f4DAAEBBP7/AQP+//4BAf4A//8AA/wBBAQB/f3//v0B/gAAAAII/wAA+f4GAwEB/gL/AP8B/QD/AgD/AP8A/wMBAvz+/wL7/wD+/gD+AQP+//4AAwcBAfz7+vwBAf7///0D/gD+/vwA/f4AAQH/AgMF/gD8//4D/wIAAgH+/v8BAAIAAfwA/QAAAgAAAP4AAQMCBP8D/gH9/gEEAQL8/AQBAwD//gL9Af8BAP7/AP4ABP8BAAD+AvwA//8BAf8CAvwB/v7/Af8B/QD/AAIAAgMDAAL+AwH+/wP+AAD+AP8BAAD/A/8C/QD/AAEDAP78/QL/Av78+wYCA/8CAQP//wT7+/z9+wMAAf4C/wIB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" },
  c4889: { label: "Real record · propofol", who: "Man, 34", dose: "propofol 4.0 µg/ml", vcase: 4889, n: 7675, q: 0.25, x0: -29,
    bis: [48,48,48,48,48,47,48,47,47,47,47,47,46,45,45,45,45,44,44,44,45,45,45,45,46,46,46,46,46,47,46,47,48,47,47,46,46,46,47,48,48,49,48,48,48,47,46,47,46,47,47,46,45,45,44,44,44,44,45,45],
    sr: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    d: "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" },
};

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
  for (let i = 1; i < R.n; i++) { v += (b[i] > 127 ? b[i] - 256 : b[i]) * R.q; x[i] = v; }
  const at = (t) => Math.round(t * FS) % R.n;
  return (_real[key] = {
    label: R.label, comps: [], noise: 0, real: key,
    play: (t) => x[at(t)],
    mon: (t) => { const s = Math.min(R.bis.length - 1, Math.floor(at(t) / FS)); return { bis: R.bis[s], sr: R.sr[s] }; },
  });
}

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
  if (cfg.rec && cfg.real) return { ...cfg, custom: realState(cfg.rec), ch: 0 };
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
const VERSION = "v31";
const BUILT = "4 December 2026";

/* One line on the home screen saying what this version added, and the module it opens. */
const WHATS_NEW = { text: "The drawn waves now look like recordings, and two new modules play real ones and draw spikes and seizures.", open: "real" };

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
  // v31, measurements drawn on the trace: which element is running and since when, its last
  // reading, the last four elements measured (their two ends as scope times, their label and
  // its width), and room for the suppressed stretches found on each frame
  elKind: "", elPer: 0, elT: 0, elLast: -1, elDur: 0, elAmp: 0,
  calN: 0, calT0: new Float64Array(4), calT1: new Float64Array(4), calW: new Float64Array(4), calTxt: ["", "", "", ""],
  sup: new Int32Array(64),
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
  const [ro, setRo] = useState({ pp: 0, sef: 0, bsr: 0, sqi: 100, dur: 0, amp: 0, bis: -1, sr: -1 });
  cfgRef.current = cfg;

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
    const onResize = () => { tctx = fit(tc); sctx = fit(sc); };
    window.addEventListener("resize", onResize);
    // a rotation, or a move between layouts, changes the canvas size; watch the
    // canvas itself so it is redrawn at its new width, not stretched
    let obs = null;
    if (typeof ResizeObserver !== "undefined") {
      obs = new ResizeObserver(() => requestAnimationFrame(onResize));
      obs.observe(tc); obs.observe(sc);
    }
    primeScope(cfgRef.current);
    // the type the measures are written in, and the width of the one label that never changes
    const calPx = Math.round(12 * dpr), calFont = "600 " + calPx + "px " + MN;
    tctx.font = calFont;
    const supW = tctx.measureText("under 5 µV").width;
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
      // An element screen. The clock is moved on to 0.4 s before the next element, so the first
      // one arrives at once, and each element is then measured once, when the whole of it is drawn.
      const tk = c.transient && TRANSIENTS[c.transient.kind] ? c.transient.kind : "";
      const tp = tk ? (c.transient.period ?? 3.0) : 0;
      if (tk !== SCOPE.elKind || tp !== SCOPE.elPer) {
        SCOPE.elKind = tk; SCOPE.elPer = tp; SCOPE.calN = 0; SCOPE.elLast = -1; SCOPE.elDur = 0; SCOPE.elAmp = 0;
        if (tk && tp > 0) { let nx = elementStart(SCOPE.t, c) + tp; while (nx < SCOPE.t + 0.4) nx += tp; SCOPE.t = nx - 0.4; }
        SCOPE.elT = SCOPE.t;
      }

      const nNew = Math.floor(dt * FS);
      const buf = SCOPE.buf;
      for (let i = 0; i < nNew; i++) {
        SCOPE.t += 1 / FS;
        buf[SCOPE.wr] = SCOPE.eng(SCOPE.t, c, c.ch ?? 0);
        SCOPE.wr = (SCOPE.wr + 1) % buf.length;
      }
      SCOPE.acc += dt;

      const win = SCOPE.win;
      const wr = SCOPE.wr;
      win.set(buf.subarray(wr));
      win.set(buf.subarray(0, wr), buf.length - wr);

      if (SCOPE.acc >= 0.25) {
        SCOPE.acc = 0;
        const psd = spectrum(win.subarray(win.length - WIN_N), NFFT, 3);
        SCOPE.cols.push(psd);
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
        setRo({ pp: mx - mn, sef: sefBand(psd), bsr: measuredBSR(win), sqi: signalQuality(win, psd), dur: SCOPE.elDur, amp: SCOPE.elAmp, bis: mon ? mon.bis : -1, sr: mon ? mon.sr : -1 });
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
      tctx.strokeStyle = P.ink;
      tctx.lineWidth = Math.max(1, 1.2 * dpr);
      tctx.lineJoin = "round";
      tctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * W;
        const y = H / 2 - (pol * win[start + i]) / uvPerPx;
        if (i === 0) tctx.moveTo(x, y); else tctx.lineTo(x, y);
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
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", onResize); if (obs) obs.disconnect(); };
  }, [NBIN]);

  const rc = resolveCfg(cfg);
  // a recording carries its own caption and the monitor's own figures; a drill
  // shows neither, nor the name of the state, until the question is answered
  const real = rc.custom && rc.custom.real ? REAL[rc.custom.real] : null;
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
      <p style={{ fontFamily: UI, fontSize: 12.5, lineHeight: 1.3, color: P.ink, margin: 0, padding: "0 13px 6px", display: real && !blind ? "block" : "none" }}>{real ? real.who + " · " + real.dose : "·"}</p>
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
        {real && !blind && ro.bis >= 0 ? <span style={{ ...chip, color: P.accent }}>BIS {ro.bis}</span> : null}
        {real && !blind && ro.sr >= 0 ? <span style={{ ...chip, color: ro.sr > 5 ? P.warn : P.accent }}>SR {ro.sr}</span> : null}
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
  "gundoc9.github.io/reading-the-clot": "https://gundoc9.github.io/reading-the-clot/",
  "gundoc9.github.io/cannulation-geometry": "https://gundoc9.github.io/cannulation-geometry/",
  "gundoc9.github.io/how-the-ai-works": "https://gundoc9.github.io/how-the-ai-works/",
  "ganeshsivasankara.com/work.html": "https://ganeshsivasankara.com/work.html",
};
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

function Control({ which, cfg, setCfg }) {
  if (which === "band") return <BandControls cfg={cfg} setCfg={setCfg} />;
  if (which === "element") return <ElementControls cfg={cfg} setCfg={setCfg} />;
  if (which === "epi") return <EpiControls cfg={cfg} setCfg={setCfg} />;
  if (which === "bsr") return <Slider label="Depth · burst suppression ratio" value={cfg.bsr || 0} min={0} max={1} step={0.05} onChange={(v) => setCfg({ ...cfg, bsr: v })} fmt={(v) => `${Math.round(v * 100)}%`} />;
  if (which === "age") return <Slider label="Patient age" value={cfg.age} min={0.08} max={95} step={0.08} onChange={(v) => setCfg({ ...cfg, age: v })} fmt={(v) => (v < 1 ? `${Math.round(v * 12)} mo` : `${Math.round(v)} yr`)} />;
  if (which === "art") return <ArtefactControls cfg={cfg} setCfg={setCfg} />;
  if (which === "case") return <CaseScrubber cfg={cfg} setCfg={setCfg} />;
  if (which === "combo") return <ComboControls cfg={cfg} setCfg={setCfg} />;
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
      Sixteen modules on the raw EEG and the density spectral array, for anaesthetists learning to read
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
      <p style={fact}><span style={dot} />Every waveform is synthesised from published parameters, apart from the short real recordings in the last module. It teaches recognition, not acquisition, and it is not a patient.</p>
      <p style={fact}><span style={dot} />Nothing is downloaded and nothing is sent anywhere. Your progress stays on this device. Links open in a new tab, and only if you tap one.</p>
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
      <div style={{ ...paneGrid, gap: 56, minHeight: "calc(100vh - 128px)", alignContent: "center" }}>
        <div>{scope}{eyebrow}{title}{lede}{byline}</div>
        <div>{before}{start}{know}{skip}{reopen}</div>
      </div>
    );
  }
  return (
    <div>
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

function Home({ prog, onOpen, onSession, band = "phone" }) {
  const cols = band === "wide" ? 3 : band === "mid" ? 2 : 1;
  const done = Object.keys(prog.done).length;
  const resume = prog.last && MODULES[prog.last.mi] ? prog.last : null;
  const nextIdx = resume ? resume.mi : MODULES.findIndex((m) => !prog.done[m.id]);
  const next = MODULES[nextIdx === -1 ? MODULES.length - 1 : nextIdx];
  const mins = MODULES.filter((m) => !prog.done[m.id]).reduce((a, m) => a + m.mins, 0);
  return (
    <div>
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

      <button onClick={() => onOpen(MODULES.findIndex((m) => m.id === WHATS_NEW.open), 0)} style={{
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
      </div>
    </div>
  );
}

function ModuleScreen({ mi, pi, setPi, cfg, setCfg, onBack, onDone, narrow, band = "phone", tall }) {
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

  const ctrlTop = pt.ctrl === "real" ? <div style={{ marginTop: 10 }}><Control which="real" cfg={cfg} setCfg={setCfg} /></div> : null;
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
          <div>{notesEl}{dots}{text}{look}{ctrl}{chans}{refLine}{nav}</div>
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
    setCfg((c) => ({ ...c, bsr: 0, age: 40, ch: 0, art: {}, casePos: null, combo: null, transient: null, epi: null, band: null, rec: null, real: null, polarity: 'neg-up', window: 5, scale: 200, ...nd.cfg }));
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
            Apart from the recordings in Real records, every waveform here is synthesised from published parameters. It is idealised — the only artefacts are the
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
            Every waveform is synthesised from published parameters, apart from the short real recordings in the last module. It teaches recognition, not acquisition. It is
            mapped to the ESAIC 2026 learning outcomes and cannot certify anyone against them — that paper defines
            outcomes only and sets no assessment standard. Nothing is downloaded and no data leaves this device. The doi and site links open in a new tab, and only when you tap them.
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
  const n = Math.min(Math.round(dt * FS), FS);       // cap after a background tab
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
      setCfg((c) => ({ ...c, bsr: 0, age: 40, ch: 0, art: {}, casePos: null, combo: null, transient: null, epi: null, band: null, rec: null, real: null, polarity: 'neg-up', window: 5, scale: 200, ...pt.cfg }));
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
          <Home prog={prog} band={band} onOpen={openModule} onSession={() => { setMi(0); setPi(0); setInSession(true); }} />
        )}
        {tab === "learn" && view === "check" && (
          <DrillScreen prog={prog} persist={persist} cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall}
            only={MODULES[mi].n} onDone={finishCheck} />
        )}
        {tab === "learn" && view === "module" && (
          <ModuleScreen mi={mi} pi={pi} setPi={setPi} cfg={cfg} setCfg={setCfg} narrow={narrow} band={band} tall={tall}
            onBack={() => setView("home")} onDone={finishModule} />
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
