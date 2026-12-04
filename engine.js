// EEG synthesis engine. Parameters derived from:
//   Purdon 2015 Anesthesiology 123:937-960 (Part I)
//   Guay 2025 Anesthesiology 143:1595-1618 (Part 2) - bands, amplitude anchors, age
//   Prerau 2017 Physiology 32:60-92 - sleep spectral dynamics
//   Akeju 2014 Anesthesiology 121:990-8 (sevo), 121:978-89 (dex), 2016 Clin Neurophysiol 127:2414-22 (ket)
//   Purdon PNAS 2013 - anterior alpha shift
// Synthesised, idealised signal. Not patient data.

export const FS = 128;

export const BANDS = {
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
export function alphaAge(age) {
  if (age < 0.35) return 0.0;
  if (age < 1) return 0.35 * (age - 0.35) / 0.65;
  if (age < 7) return 0.35 + 0.65 * (age - 1) / 6;
  return Math.max(0.12, 1.0 - 0.88 * Math.min(1, (age - 7) / 83));
}
// Markus 2026: delta predominates in every age group in the awake state before
// induction, with the difference from adults greatest in infants. Modelled as a
// factor that falls away through childhood.
export function awakeDeltaAge(age) {
  if (age < 0.5) return 1.0;
  if (age < 8) return 1.0 - 0.85 * (age - 0.5) / 7.5;
  return Math.max(0.06, 0.15 - 0.09 * Math.min(1, (age - 8) / 20));
}

// Guay 2025: slow-delta about 30-40 uV in a younger adult vs 10-20 uV at 89 yr.
export function slowAge(age) {
  if (age < 2) return 1.15;
  if (age < 25) return 1.15 - 0.15 * (age - 2) / 23;
  return Math.max(0.4, 1.0 - 0.6 * (age - 25) / 65);
}

// ---- state definitions ----------------------------------------------------
// amp values are uV (peak amplitude of that component before channel gain)
export const STATES = {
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
export function makeEngine(seed = 3) {
  let n1 = 0, n2 = 0, n3 = 0, n4 = 0, n5 = 0, n6 = 0; // background filter state
  return {
    // returns uV sample at time t (s) for channel ch (0 frontal, 1 occipital)
    sample(t, cfg, ch) {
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
    },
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
export function bsGate(t, bsr) {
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
export function fft(re, im) {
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
export function spectrum(seg, nfft = 512, K = 3) {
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

export function bandPower(psd, lo, hi, nfft = 512, fs = FS) {
  const df = fs / nfft;
  let s = 0;
  for (let i = Math.max(1, Math.round(lo / df)); i <= Math.round(hi / df) && i < psd.length; i++) s += psd[i];
  return s;
}

// Spectral edge frequency: f below which `frac` of total power (0.1-30 Hz) lies.
export function sef(psd, frac = 0.95, nfft = 512, fs = FS, top = 45) {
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
export function measuredBSR(sig, fs = FS) {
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
export function suppressedSpans(sig, out, i0 = 0, fs = FS) {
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
export function sustain(sig, lo, hi, fs = FS) {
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

export function record(cfg, secs, ch = 0, seed = 3) {
  const e = makeEngine(seed);
  const n = Math.round(secs * FS);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = e.sample(i / FS, cfg, ch);
  return out;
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
export function artefact(t, art, ch, st) {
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
export function signalQuality(buf, psd) {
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
export const CASE_KEYS = KEY;

export function casePhase(p) {
  let k = 0;
  for (let i = 0; i < KEY.length; i++) if (p >= KEY[i].p) k = i;
  return KEY[k];
}
export function caseState(p) {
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
export const COMBOS = {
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

export const TRANSIENTS = {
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
export function elementShape(spec, dt) {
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
export function transient(t, cfg, ch) {
  const spec = cfg.transient && TRANSIENTS[cfg.transient.kind];
  if (!spec) return 0;
  const period = cfg.transient.period ?? 3.0;
  const idx = Math.floor(t / period);
  return transientAt(spec, t - (idx * period + period * 0.3), ch);
}

// When the newest element that is whole at time t began. An element is measured once,
// when all of it is on the record, and its width is drawn on the trace from here.
// It holds for an element shorter than 0.7 of its period, as every one here is.
export function elementStart(t, cfg) {
  const spec = cfg.transient && TRANSIENTS[cfg.transient.kind];
  if (!spec) return NaN;
  const period = cfg.transient.period ?? 3.0;
  let k = Math.floor(t / period);
  if (k * period + period * 0.3 + spec.window > t) k--;
  return k * period + period * 0.3;            // worked out the same way each time, so one element has one answer
}

// NREM 2 carries K-complexes. The flag sat on the state object from the first
// build and nothing ever read it.
export function stateTransient(t, st, ch) {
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

export const EPI = {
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
export function setEpiAt(t) { epiAt = t; }

export function discharge(t, cfg, ch) {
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
export function envelope(sig, fs = FS, win = 0.05) {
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
export function measureTransient(sig, fs = FS, lobe = false) {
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

export const BAND_DEMO = {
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
