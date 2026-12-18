// AudioWorklet processors for plug-ins that native Web Audio nodes can't do (noise gate, bit crusher).
// Loaded once per AudioContext (live and offline/bounce). Until loaded, those plug-ins pass audio through.

const CODE = `
const db = v => Math.pow(10, v / 20);
class Gate extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    { name: 'threshold', defaultValue: -40, automationRate: 'k-rate' },
    { name: 'attack', defaultValue: 1, automationRate: 'k-rate' },
    { name: 'hold', defaultValue: 50, automationRate: 'k-rate' },
    { name: 'release', defaultValue: 120, automationRate: 'k-rate' },
    { name: 'range', defaultValue: -80, automationRate: 'k-rate' },
    { name: 'hysteresis', defaultValue: 6, automationRate: 'k-rate' },
  ]; }
  constructor() { super(); this.g = 1; this.env = 0; this.open = false; this.holdLeft = 0; this.red = 0; this.port.onmessage = () => this.port.postMessage(this.red); }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, sr = sampleRate;
    const thOpen = db(p.threshold[0]), thClose = db(p.threshold[0] - p.hysteresis[0]), floor = db(p.range[0]);
    const aC = Math.exp(-1 / (sr * Math.max(0.05, p.attack[0]) / 1000)), rC = Math.exp(-1 / (sr * Math.max(1, p.release[0]) / 1000));
    const envC = Math.exp(-1 / (sr * 0.002)), holdS = p.hold[0] / 1000 * sr;
    for (let i = 0; i < n; i++) {
      let pk = 0; for (let c = 0; c < inp.length; c++) { const v = Math.abs(inp[c][i]); if (v > pk) pk = v; }
      this.env = pk > this.env ? pk : this.env * envC + pk * (1 - envC);
      if (this.env >= thOpen) { this.open = true; this.holdLeft = holdS; }
      else if (this.env < thClose) { if (this.holdLeft > 0) this.holdLeft--; else this.open = false; }
      const target = this.open ? 1 : floor;
      this.g = target > this.g ? target + (this.g - target) * aC : target + (this.g - target) * rC;
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[c] || inp[0])[i] * this.g;
    }
    this.red = 20 * Math.log10(Math.max(1e-5, this.g));
    return true;
  }
}
registerProcessor('daw-gate', Gate);

class Crusher extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    { name: 'bits', defaultValue: 8, automationRate: 'k-rate' },
    { name: 'downsample', defaultValue: 4, automationRate: 'k-rate' },
    { name: 'mix', defaultValue: 1, automationRate: 'k-rate' },
  ]; }
  constructor() { super(); this.hold = [0, 0]; this.cnt = 0; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const steps = Math.pow(2, Math.max(1, Math.min(24, p.bits[0]))) / 2, ds = Math.max(1, Math.round(p.downsample[0])), mix = p.mix[0];
    const n = inp[0].length;
    for (let i = 0; i < n; i++) {
      if (this.cnt <= 0) { for (let c = 0; c < out.length; c++) { const v = (inp[c] || inp[0])[i]; this.hold[c] = Math.round(v * steps) / steps; } this.cnt = ds; }
      this.cnt--;
      for (let c = 0; c < out.length; c++) { const dry = (inp[c] || inp[0])[i]; out[c][i] = dry + (this.hold[c] - dry) * mix; }
    }
    return true;
  }
}
registerProcessor('daw-crusher', Crusher);
// granular pitch shifter: two read heads sweep a short delay line with crossfading windows
class Pitch extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    { name: 'ratio', defaultValue: 1, automationRate: 'k-rate' },
    { name: 'window', defaultValue: 0.06, automationRate: 'k-rate' },
    { name: 'mix', defaultValue: 1, automationRate: 'k-rate' },
  ]; }
  constructor() { super(); this.size = 1 << 15; this.buf = [new Float32Array(this.size), new Float32Array(this.size)]; this.w = 0; this.ph = 0; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, ratio = p.ratio[0], mix = p.mix[0], win = Math.max(256, Math.min(this.size / 2 - 4, Math.round(p.window[0] * sampleRate)));
    const step = (1 - ratio) / win, M = this.size - 1;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 2; c++) this.buf[c][this.w] = (inp[c] || inp[0])[i];
      this.ph += step; if (this.ph >= 1) this.ph -= 1; if (this.ph < 0) this.ph += 1;
      const ph2 = (this.ph + 0.5) % 1;
      const d1 = this.ph * win + 2, d2 = ph2 * win + 2;
      const g1 = Math.sin(Math.PI * this.ph), g2 = Math.sin(Math.PI * ph2);
      for (let c = 0; c < out.length; c++) {
        const b = this.buf[c] || this.buf[0];
        const r1 = this.w - d1, r2 = this.w - d2;
        const i1 = Math.floor(r1), f1 = r1 - i1, i2 = Math.floor(r2), f2 = r2 - i2;
        const a1 = b[i1 & M] + (b[(i1 + 1) & M] - b[i1 & M]) * f1;
        const a2 = b[i2 & M] + (b[(i2 + 1) & M] - b[i2 & M]) * f2;
        const wet = a1 * g1 * g1 + a2 * g2 * g2;
        const dry = (inp[c] || inp[0])[i];
        out[c][i] = dry + (wet - dry) * mix;
      }
      this.w = (this.w + 1) & M;
    }
    return true;
  }
}
registerProcessor('daw-pitch', Pitch);

// envelope filter (auto-wah): an envelope follower opens a resonant state-variable filter
class EnvFilter extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    { name: 'sens', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'base', defaultValue: 300, automationRate: 'k-rate' },
    { name: 'range', defaultValue: 4, automationRate: 'k-rate' },
    { name: 'q', defaultValue: 4, automationRate: 'k-rate' },
    { name: 'attack', defaultValue: 5, automationRate: 'k-rate' },
    { name: 'release', defaultValue: 120, automationRate: 'k-rate' },
    { name: 'mode', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'mix', defaultValue: 1, automationRate: 'k-rate' },
  ]; }
  constructor() { super(); this.env = 0; this.s = [[0, 0], [0, 0]]; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, sr = sampleRate, gain = Math.pow(10, p.sens[0] / 20);
    const aC = Math.exp(-1 / (sr * Math.max(0.1, p.attack[0]) / 1000)), rC = Math.exp(-1 / (sr * Math.max(1, p.release[0]) / 1000));
    const k = 1 / Math.max(0.5, p.q[0]), mode = Math.round(p.mode[0]), mix = p.mix[0];
    for (let i = 0; i < n; i++) {
      let pk = 0; for (let c = 0; c < inp.length; c++) pk = Math.max(pk, Math.abs(inp[c][i]));
      pk = Math.min(1, pk * gain * 4);
      this.env = pk > this.env ? pk + (this.env - pk) * aC : pk + (this.env - pk) * rC;
      const fc = Math.min(sr * 0.45, p.base[0] * Math.pow(2, this.env * p.range[0]));
      const g = Math.tan(Math.PI * fc / sr), a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      for (let c = 0; c < out.length; c++) {
        const x = (inp[c] || inp[0])[i], st = this.s[c];
        const v3 = x - st[1], v1 = a1 * st[0] + a2 * v3, v2 = st[1] + a2 * st[0] + a3 * v3;
        st[0] = 2 * v1 - st[0]; st[1] = 2 * v2 - st[1];
        const y = mode === 1 ? v1 * k * 2 : mode === 2 ? x - k * v1 - v2 : v2;
        out[c][i] = x + (y - x) * mix;
      }
    }
    return true;
  }
}
registerProcessor('daw-envfilter', EnvFilter);

// transient designer: compares a fast and a slow envelope to boost/cut attacks and sustain
class Transient extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    { name: 'attack', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'sustain', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'out', defaultValue: 0, automationRate: 'k-rate' },
  ]; }
  constructor() { super(); this.f = 0; this.sl = 0; this.g = 1; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, sr = sampleRate;
    const fa = Math.exp(-1 / (sr * 0.001)), fr = Math.exp(-1 / (sr * 0.02)), sa = Math.exp(-1 / (sr * 0.03)), sr2 = Math.exp(-1 / (sr * 0.25)), gs = Math.exp(-1 / (sr * 0.002));
    const att = p.attack[0] / 100, sus = p.sustain[0] / 100, og = Math.pow(10, p.out[0] / 20);
    for (let i = 0; i < n; i++) {
      let pk = 0; for (let c = 0; c < inp.length; c++) pk = Math.max(pk, Math.abs(inp[c][i]));
      this.f = pk > this.f ? pk + (this.f - pk) * fa : pk + (this.f - pk) * fr;
      this.sl = pk > this.sl ? pk + (this.sl - pk) * sa : pk + (this.sl - pk) * sr2;
      const diff = 20 * Math.log10((this.f + 1e-6) / (this.sl + 1e-6));
      const db = att * Math.max(0, Math.min(24, diff)) * 0.75 + sus * Math.max(0, Math.min(24, -diff)) * 0.75;
      const target = Math.pow(10, Math.max(-24, Math.min(12, db)) / 20);
      this.g = target + (this.g - target) * gs;
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[c] || inp[0])[i] * this.g * og;
    }
    return true;
  }
}
registerProcessor('daw-transient', Transient);
// Sample-accurate recorder: captures the raw input (no encoder, no MediaRecorder timing guesswork)
// and posts it in blocks of ~8192 frames together with the context time of the first frame.
class Rec extends AudioWorkletProcessor {
  constructor() {
    super(); this.on = false; this.buf = null; this.n = 0; this.t0 = -1;
    this.port.onmessage = e => {
      if (e.data === 'start') { this.on = true; this.t0 = -1; }
      else if (e.data === 'stop') { this.flush(); this.on = false; this.port.postMessage({ done: true }); }
    };
  }
  flush() {
    if (this.buf && this.n) { const out = this.buf.map(c => c.slice(0, this.n)); this.port.postMessage({ t0: this.t0, ch: out }, out.map(c => c.buffer)); }
    this.buf = null; this.n = 0;
  }
  process(inputs) {
    const inp = inputs[0];
    if (!this.on || !inp || !inp.length) return true;
    if (this.t0 < 0) this.t0 = currentTime;
    if (!this.buf) this.buf = inp.map(() => new Float32Array(8192));
    const len = inp[0].length;
    for (let c = 0; c < this.buf.length; c++) this.buf[c].set(inp[Math.min(c, inp.length - 1)], this.n);
    this.n += len;
    if (this.n + len > 8192) this.flush();
    return true;
  }
}
registerProcessor('daw-recorder', Rec);
// Pitch Correct: YIN pitch detection (on a 2x decimated mono copy) + nearest scale note + a smooth
// two-tap delay-line pitch shifter, like the classic automatic vocal tuners.
const SCALE_STEPS = [[0,1,2,3,4,5,6,7,8,9,10,11], [0,2,4,5,7,9,11], [0,2,3,5,7,8,10]];
class PitchCorrect extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    { name: 'key', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'scale', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'speed', defaultValue: 0.7, automationRate: 'k-rate' },
    { name: 'tolerance', defaultValue: 5, automationRate: 'k-rate' },
    { name: 'shift', defaultValue: 0, automationRate: 'k-rate' },
    { name: 'mix', defaultValue: 1, automationRate: 'k-rate' },
  ]; }
  constructor() {
    super();
    this.size = 1 << 14; this.buf = [new Float32Array(this.size), new Float32Array(this.size)]; this.w = 0; this.ph = 0;
    this.A = new Float32Array(1024); this.aw = 0; this.half = 0; this.cnt = 0;
    this.ratio = 1; this.target = 1; this.d = new Float32Array(400);
  }
  detect() {
    // last 700 decimated samples (~ 32 ms at 44.1 kHz)
    const A = this.A, N = 1024, W = 360, TMAX = 330, TMIN = Math.max(10, Math.floor(sampleRate / 2 / 1000));
    const sr2 = sampleRate / 2, d = this.d, start = (this.aw - W - TMAX + N) % N;
    let energy = 0;
    for (let j = 0; j < W; j++) { const v = A[(start + j) % N]; energy += v * v; }
    if (energy / W < 1e-5) return 0;
    let run = 0; d[0] = 1;
    for (let t = 1; t <= TMAX; t++) {
      let s = 0;
      for (let j = 0; j < W; j++) { const x = A[(start + j) % N] - A[(start + j + t) % N]; s += x * x; }
      run += s; d[t] = run > 0 ? s * t / run : 1;
    }
    for (let t = TMIN; t < TMAX; t++) {
      if (d[t] < 0.15) {
        while (t + 1 < TMAX && d[t + 1] < d[t]) t++;
        const a = d[t - 1], b = d[t], c = d[t + 1], den = a + c - 2 * b;
        const tt = den ? t + (a - c) / (2 * den) : t;
        return sr2 / tt;
      }
    }
    return 0;
  }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, mix = p.mix[0], M = this.size - 1;
    const key = Math.round(p.key[0]), steps = SCALE_STEPS[Math.round(p.scale[0])] || SCALE_STEPS[0];
    const hopDur = 256 / sampleRate, tc = 0.002 + (1 - p.speed[0]) * 0.25, alpha = 1 - Math.exp(-hopDur / tc);
    for (let i = 0; i < n; i++) {
      const L = inp[0][i], R = (inp[1] || inp[0])[i];
      this.buf[0][this.w] = L; this.buf[1][this.w] = R;
      // analysis: decimate by 2
      this.half += (L + R) * 0.25;
      if ((this.w & 1) === 1) { this.A[this.aw] = this.half; this.aw = (this.aw + 1) & 1023; this.half = 0; }
      if (++this.cnt >= 256) {
        this.cnt = 0;
        const f = this.detect();
        let tgt = 1;
        if (f > 60 && f < 1100) {
          const m = 69 + 12 * Math.log2(f / 440);
          let best = m, bd = 99;
          for (let o = -1; o <= 1; o++) for (const st of steps) {
            const c = Math.round((m - key - st) / 12) * 12 + key + st + o * 12, dd = Math.abs(c - m);
            if (dd < bd) { bd = dd; best = c; }
          }
          const corr = bd * 100 <= p.tolerance[0] ? 0 : best - m;
          tgt = Math.pow(2, (corr + p.shift[0]) / 12);
        } else tgt = Math.pow(2, p.shift[0] / 12);
        this.target = tgt;
      }
      this.ratio += (this.target - this.ratio) * (alpha / 256);
      const win = Math.round(0.03 * sampleRate), step = (1 - this.ratio) / win;
      this.ph += step; if (this.ph >= 1) this.ph -= 1; if (this.ph < 0) this.ph += 1;
      const ph2 = (this.ph + 0.5) % 1, d1 = this.ph * win + 2, d2 = ph2 * win + 2;
      const g1 = Math.sin(Math.PI * this.ph), g2 = Math.sin(Math.PI * ph2);
      for (let c = 0; c < out.length; c++) {
        const b = this.buf[c] || this.buf[0], dry = c ? R : L;
        const r1 = this.w - d1, r2 = this.w - d2, i1 = Math.floor(r1), f1 = r1 - i1, i2 = Math.floor(r2), f2 = r2 - i2;
        const a1 = b[i1 & M] + (b[(i1 + 1) & M] - b[i1 & M]) * f1, a2 = b[i2 & M] + (b[(i2 + 1) & M] - b[i2 & M]) * f2;
        const wet = a1 * g1 * g1 + a2 * g2 * g2;
        out[c][i] = dry + (wet - dry) * mix;
      }
      this.w = (this.w + 1) & M;
    }
    return true;
  }
}
registerProcessor('daw-pitchcorrect', PitchCorrect);

// Pro compressor: stereo-linked detector (peak / RMS) with a side-chain high-pass, soft knee,
// attack/release in the gain (dB) domain, auto release (program dependent), five circuit models
// (Clean, VCA, FET, Opto, Vari-Mu), auto make-up and parallel mix.
class ProComp extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [
    ['threshold', -18], ['ratio', 4], ['attack', 10], ['release', 150], ['knee', 6], ['makeup', 0], ['auto', 0],
    ['mix', 1], ['schpf', 20], ['detector', 0], ['model', 0], ['autorel', 0],
  ].map(d => ({ name: d[0], defaultValue: d[1], automationRate: 'k-rate' })); }
  constructor() {
    super();
    this.gr = 0; this.min = 0; this.ms = 0; this.pkT = 0; this.rmsT = 0; this.mem = 0;
    this.hpF = -1; this.co = [0, 0, 0, 0, 0]; this.z = [[0, 0, 0, 0], [0, 0, 0, 0]];
    this.port.onmessage = () => { this.port.postMessage(this.min); this.min = this.gr; };
  }
  hp(c, x) {
    const k = this.co, s = this.z[c];
    const y = k[0] * x + k[1] * s[0] + k[2] * s[1] - k[3] * s[2] - k[4] * s[3];
    s[1] = s[0]; s[0] = x; s[3] = s[2]; s[2] = y;
    return y;
  }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) { this.gr = 0; return true; }
    const n = inp[0].length, sr = sampleRate, L = inp[0], R = inp[1] || inp[0];
    const th = p.threshold[0], model = Math.round(p.model[0]), ratio = Math.max(1, p.ratio[0]), knee = Math.max(0, p.knee[0]);
    const aC = Math.exp(-1 / (sr * Math.max(0.02, p.attack[0]) / 1000)), rel = Math.max(5, p.release[0]);
    const mix = Math.min(1, Math.max(0, p.mix[0])), rms = p.detector[0] >= 0.5, autoRel = p.autorel[0] >= 0.5;
    let mk = p.makeup[0];
    if (p.auto[0] >= 0.5) mk += Math.max(0, -10 - th) * (1 - 1 / ratio) * 0.55;
    const mkG = Math.pow(10, mk / 20);
    const f = p.schpf[0], hpOn = f > 21;
    if (hpOn && f !== this.hpF) {
      const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * 0.707), a0 = 1 + al;
      this.co = [(1 + cs) / 2 / a0, -(1 + cs) / a0, (1 + cs) / 2 / a0, -2 * cs / a0, (1 - al) / a0];
      this.hpF = f;
    }
    // circuit colour: how much soft saturation the gain stage adds
    const drive = [0, 0.12, 0.35, 0.08, 0.22][model] || 0;
    const rmsC = Math.exp(-1 / (sr * 0.012)), pkRel = Math.exp(-1 / (sr * 0.015)), slowC = Math.exp(-1 / (sr * 0.3)), memC = Math.exp(-1 / (sr * 1.5));
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      const dl = hpOn ? this.hp(0, l) : l, dr = hpOn ? this.hp(1, r) : r;
      const x = Math.max(Math.abs(dl), Math.abs(dr));
      let lv = x;
      if (rms) { this.ms = rmsC * this.ms + (1 - rmsC) * x * x; lv = Math.sqrt(this.ms) * 1.414; }
      const xdb = lv > 1e-6 ? 20 * Math.log10(lv) : -120;
      let rt = ratio;
      if (model === 4) rt = 1 + (ratio - 1) * Math.min(1, 0.2 + Math.max(0, xdb - th) / 12); // vari-mu: ratio rises with level
      const d = xdb - th;
      let tgt;
      if (2 * d < -knee) tgt = 0;
      else if (knee > 0 && 2 * Math.abs(d) <= knee) tgt = (1 / rt - 1) * (d + knee / 2) * (d + knee / 2) / (2 * knee);
      else tgt = (1 / rt - 1) * d;
      let rl = rel;
      if (autoRel) {
        this.pkT = x > this.pkT ? x : this.pkT * pkRel;
        this.rmsT = slowC * this.rmsT + (1 - slowC) * x * x;
        const crest = 20 * Math.log10((this.pkT + 1e-9) / (Math.sqrt(this.rmsT) + 1e-9));
        rl = rel * Math.min(1.8, Math.max(0.35, 2.2 - crest / 8));
      }
      if (model === 3) rl *= 1 + 2.5 * this.mem; // opto: the cell remembers sustained compression
      const rC = Math.exp(-1 / (sr * rl / 1000));
      this.gr = tgt < this.gr ? tgt + (this.gr - tgt) * aC : tgt + (this.gr - tgt) * rC;
      if (model === 3) this.mem = this.mem * memC + (1 - memC) * Math.min(1, -this.gr / 8);
      if (this.gr < this.min) this.min = this.gr;
      const g = Math.exp(this.gr * 0.11512925) * mkG;
      let wl = l * g, wr = r * g;
      if (drive) { wl = (1 - drive) * wl + drive * Math.tanh(wl); wr = (1 - drive) * wr + drive * Math.tanh(wr); }
      if (out[0]) out[0][i] = l + (wl - l) * mix;
      if (out[1]) out[1][i] = r + (wr - r) * mix;
    }
    return true;
  }
}
registerProcessor('daw-procomp', ProComp);
`;

const loaded = new WeakSet<BaseAudioContext>();
const loading = new WeakMap<BaseAudioContext, Promise<void>>();
let url = '';

export const workletsReady = (ctx: BaseAudioContext) => loaded.has(ctx);

export function ensureWorklets(ctx: BaseAudioContext): Promise<void> {
  if (loaded.has(ctx)) return Promise.resolve();
  let p = loading.get(ctx);
  if (!p) {
    if (!url) url = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' }));
    const add = (u: string) => ctx.audioWorklet ? ctx.audioWorklet.addModule(u) : Promise.reject(new Error('no AudioWorklet'));
    // blob: URLs don't load on file:// pages (opaque origin); a data: URL does
    p = add(url).catch(() => add('data:text/javascript;base64,' + btoa(unescape(encodeURIComponent(CODE)))))
      .then(() => { loaded.add(ctx); })
      .catch(e => { console.warn('worklets unavailable', e); });
    loading.set(ctx, p);
  }
  return p;
}
