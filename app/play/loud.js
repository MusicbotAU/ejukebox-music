// LOUD AND EVEN in the browser: this runs in the browser's audio thread, between the station and the speakers.
// Everything between the two lines is the phone app's own levelling, word for word (app/scripts/loudness.mjs in ejukebox-music-app):
// change it there, run its test-loudness.cjs, then copy it here. Every station is brought to the level of our own streams.
// ---------------------------------------------------------------- the same in every app
const TARGET = -7, CEILING = Math.fround(0.891), MIN = -15, MAX = 18, MAX_CALM = 10;
const SMOOTH = 4, UP = 1.5, UP_FIRST = 6, DOWN = 4, STILL = 0.7, SILENCE = -50, PAUSE = 12, PAUSE_MAX = 80;
const f32 = Math.fround;
const round = (v) => Math.floor(v + 0.5);

class Loudness {
  constructor(rate, channels) {
    this.ch = channels;
    this.n = Math.max(1, round(rate * 0.005));
    this.hold = round(rate * 0.015) + 1;
    this.release = f32(1 - Math.exp(-1 / (rate * 0.2)));
    this.glide = f32(1 - Math.exp(-1 / (rate * 0.05)));
    this.step = round(rate / 10);
    this.delay = new Float32Array(this.n * channels);
    this.box = new Float32Array(this.n);
    this.qi = new Int32Array(this.hold + 1);
    this.qv = new Float32Array(this.hold + 1);
    let k = Math.tan(Math.PI * 1681.974450955533 / rate), q = 0.7071752369554196;
    const vh = Math.pow(10, 3.999843853973347 / 20), vb = Math.pow(vh, 0.4996667741545416);
    let a0 = 1 + k / q + k * k;
    this.s = [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
    k = Math.tan(Math.PI * 38.13547087602444 / rate); q = 0.5003270373238773; a0 = 1 + k / q + k * k;
    this.h = [2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
    this.z = new Float64Array(channels * 4);
    this.blocks = [];
    this.lin = 1;
    this.clear();
    this.start({ lufs: null, measured: false, calm: false });
  }

  clear() {
    this.delay.fill(0); this.box.fill(1); this.sum = this.n; this.pos = 0; this.front = 0; this.size = 0; this.count = 0; this.e = 1;
    this.z.fill(0); this.acc = 0; this.frames = 0; this.blocks.length = 0; this.quiet = 0;
    this.g = this.lin;
  }

  start({ lufs = null, measured = true, calm = false }) {
    this.ride = !(calm && lufs != null);
    this.most = this.ride ? MAX : MAX_CALM;
    this.sure = lufs != null && measured;
    this.level = lufs ?? TARGET - 1;
    this.power = Math.pow(10, (this.level + 0.691) / 10);
    this.gainDb = this.want(); this.lin = f32(Math.pow(10, this.gainDb / 20)); this.g = this.lin;
    this.quiet = 0; this.heard = 0; this.moving = false; this.blocks.length = 0; this.acc = 0; this.frames = 0;
  }

  want() { return Math.max(MIN, Math.min(this.most, TARGET - this.level)); }

  tick() {
    if (this.blocks.length === 4) this.blocks.shift();
    this.blocks.push(this.acc / this.frames * (this.ch === 1 ? 2 : 1));
    this.acc = 0; this.frames = 0;
    let p = 0;
    for (const b of this.blocks) p += b;
    p /= this.blocks.length;
    const now = -0.691 + 10 * Math.log10(p + 1e-12);
    if (!this.ride || now < SILENCE) return;
    if (this.heard > 0 || this.sure) {
      if (now < this.level - PAUSE) { if (++this.quiet < PAUSE_MAX) return; } else this.quiet = 0;
    }
    this.heard++;
    const t = this.sure ? SMOOTH : Math.min(SMOOTH, 0.4 + this.heard / 10);
    this.power += (p - this.power) * (1 - Math.exp(-0.1 / t));
    this.level = -0.691 + 10 * Math.log10(this.power + 1e-12);
    const d = this.want() - this.gainDb;
    if (Math.abs(d) < STILL && !this.moving) return;
    this.moving = Math.abs(d) >= 0.1;
    this.gainDb += Math.max(-DOWN / 10, Math.min((this.sure || this.heard > 30 ? UP : UP_FIRST) / 10, d));
    this.lin = f32(Math.pow(10, this.gainDb / 20));
  }

  /** `x`: Float32Array, the channels side by side, changed in place. `report`: an array that gets [gain, squeeze, level] every 480 frames. */
  process(x, report) {
    const { ch, n, hold, release, glide, delay, box, qi, qv, s, h, z } = this;
    const cap = hold + 1;
    for (let i = 0; i < x.length; i += ch) {
      let p = 0;
      this.g = f32(this.g + f32(f32(this.lin - this.g) * glide));
      for (let c = 0; c < ch; c++) {
        const v = x[i + c], k = c * 4;
        const a = s[0] * v + z[k]; z[k] = s[1] * v - s[3] * a + z[k + 1]; z[k + 1] = s[2] * v - s[4] * a;
        const b = a + z[k + 2]; z[k + 2] = -2 * a - h[0] * b + z[k + 3]; z[k + 3] = a - h[1] * b;
        this.acc += b * b;
        const w = Math.abs(f32(v * this.g)); if (w > p) p = w;
      }
      if (++this.frames >= this.step) this.tick();
      const r = p > CEILING ? f32(CEILING / p) : 1;
      while (this.size > 0 && qv[(this.front + this.size - 1) % cap] >= r) this.size--;
      const at = (this.front + this.size) % cap; qi[at] = this.count; qv[at] = r; this.size++;
      if (((this.count - qi[this.front]) | 0) >= hold) { this.front = (this.front + 1) % cap; this.size--; }
      const m = qv[this.front];
      this.e = m < this.e ? m : f32(this.e + f32(f32(m - this.e) * release));
      this.sum += this.e - box[this.pos]; box[this.pos] = this.e;
      const a = f32(this.sum / n);
      for (let c = 0; c < ch; c++) { const k = this.pos * ch + c; const out = f32(delay[k] * a); delay[k] = f32(x[i + c] * this.g); x[i + c] = out; }
      this.pos = this.pos + 1 === n ? 0 : this.pos + 1;
      this.count = (this.count + 1) | 0;
      if (report && this.count % 480 === 0) report.push([this.gainDb, -20 * Math.log10(a), this.level]);
    }
  }
}
// ---------------------------------------------------------------- the browser's side of it
registerProcessor('loud', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.l = new Loudness(sampleRate, 2); this.x = new Float32Array(256); this.said = 0; this.tell = false;
    this.port.onmessage = (e) => {
      if ('tell' in e.data) { this.tell = e.data.tell; return; }                       // for the tests: say how it goes, once a second
      this.l.start(e.data); this.l.clear();                                            // another station
    };
  }
  process(inputs, outputs) {
    const i = inputs[0], o = outputs[0], n = o[0].length;
    if (this.x.length !== n * 2) this.x = new Float32Array(n * 2);
    const x = this.x, a = i[0], b = i[1] || a;
    if (a) for (let k = 0; k < n; k++) { x[k * 2] = a[k]; x[k * 2 + 1] = b[k]; } else x.fill(0);
    const report = this.tell ? [] : null;
    this.l.process(x, report);
    for (let k = 0; k < n; k++) { o[0][k] = x[k * 2]; if (o[1]) o[1][k] = x[k * 2 + 1]; }
    if (report && report.length && currentTime - this.said >= 1) { this.said = currentTime; const [gain, squeeze, level] = report[report.length - 1]; this.port.postMessage({ gain, squeeze, level }); }
    return true;
  }
});
