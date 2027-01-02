// Procedural Web Audio soundscape for the Alderich PS1 disc.
// Zero external audio files: synthesised chords, bells, steel clangs and wind.

type SfxName =
  | 'boot'
  | 'cursor'
  | 'confirm'
  | 'back'
  | 'swing'
  | 'swingHeavy'
  | 'hit'
  | 'crit'
  | 'block'
  | 'hurt'
  | 'roll'
  | 'step'
  | 'magic'
  | 'heal'
  | 'chest'
  | 'item'
  | 'lantern'
  | 'roar'
  | 'bossSting'
  | 'vanquished'
  | 'death'
  | 'gate'
  | 'coins';

class AudioEngine {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  sfxGain: GainNode | null = null;
  ambientGain: GainNode | null = null;
  muted = false;
  private noiseBuf: AudioBuffer | null = null;
  private reverb: ConvolverNode | null = null;
  private droneTimer: number | null = null;
  private ambientMode: 'menu' | 'overworld' | 'town' | 'dungeon' | 'boss' | 'off' = 'off';
  private lastStep = 0;

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.55;
      this.master.connect(ctx.destination);

      this.sfxGain = ctx.createGain();
      this.sfxGain.gain.value = 0.9;
      this.sfxGain.connect(this.master);

      this.ambientGain = ctx.createGain();
      this.ambientGain.gain.value = 0.32;
      this.ambientGain.connect(this.master);

      // Simple hall reverb impulse
      const len = Math.floor(ctx.sampleRate * 2.1);
      const impulse = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = impulse.getChannelData(ch);
        for (let i = 0; i < len; i++) {
          d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
        }
      }
      this.reverb = ctx.createConvolver();
      this.reverb.buffer = impulse;
      const wet = ctx.createGain();
      wet.gain.value = 0.38;
      this.reverb.connect(wet);
      wet.connect(this.master);

      // Shared white noise buffer
      const nlen = ctx.sampleRate * 2;
      this.noiseBuf = ctx.createBuffer(1, nlen, ctx.sampleRate);
      const nd = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < nlen; i++) nd[i] = Math.random() * 2 - 1;

      this.startAmbientLoop();
    } catch {
      // Audio unsupported; game stays playable in silence.
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, slideTo?: number, delay = 0, wet = true) {
    if (!this.ctx || !this.sfxGain) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.015, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(this.sfxGain);
    if (wet && this.reverb) g.connect(this.reverb);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private noise(dur: number, freq: number, q: number, vol: number, slideTo?: number, delay = 0, type: BiquadFilterType = 'bandpass') {
    if (!this.ctx || !this.noiseBuf || !this.sfxGain) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t0);
    if (slideTo) f.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfxGain);
    if (this.reverb) g.connect(this.reverb);
    src.start(t0, Math.random() * 1.2);
    src.stop(t0 + dur + 0.05);
  }

  play(name: SfxName) {
    if (!this.ctx || this.muted) return;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    switch (name) {
      case 'boot':
        // D-minor add9 crystalline swell: D3, A3, F4, C5, E5
        [146.83, 220, 349.23, 523.25, 659.25].forEach((f, i) => {
          this.tone(f, 2.4, 'sine', 0.16, undefined, i * 0.11);
          this.tone(f * 2.001, 1.8, 'triangle', 0.04, undefined, i * 0.11);
        });
        break;
      case 'cursor':
        this.tone(680, 0.045, 'square', 0.05, 620, 0, false);
        break;
      case 'confirm':
        this.tone(523.25, 0.09, 'triangle', 0.12, 784, 0, false);
        this.tone(784, 0.12, 'triangle', 0.1, undefined, 0.05, false);
        break;
      case 'back':
        this.tone(440, 0.08, 'triangle', 0.1, 290, 0, false);
        break;
      case 'swing':
        this.noise(0.16, 900, 1.5, 0.22, 260);
        break;
      case 'swingHeavy':
        this.noise(0.26, 520, 1.2, 0.3, 120);
        this.tone(120, 0.2, 'sawtooth', 0.08, 60);
        break;
      case 'hit':
        this.noise(0.12, 1800, 1.2, 0.32, 500);
        this.tone(190, 0.11, 'square', 0.12, 85, 0, false);
        break;
      case 'crit':
        this.noise(0.18, 2400, 1.4, 0.34, 600);
        this.tone(320, 0.16, 'sawtooth', 0.13, 120);
        this.tone(880, 0.18, 'triangle', 0.11, 1320);
        break;
      case 'block':
        [1400, 2090, 3180].forEach((f, i) => this.tone(f, 0.22, 'square', 0.06, f * 0.92, i * 0.005, false));
        this.noise(0.08, 3000, 2, 0.18);
        break;
      case 'hurt':
        this.tone(180, 0.22, 'sawtooth', 0.18, 65);
        this.noise(0.2, 600, 1, 0.24, 180);
        break;
      case 'roll':
        this.noise(0.3, 420, 0.9, 0.18, 180, 0, 'lowpass');
        break;
      case 'step': {
        const now = performance.now();
        if (now - this.lastStep < 170) return;
        this.lastStep = now;
        this.noise(0.05, 260 + Math.random() * 120, 1.2, 0.08, 120, 0, 'lowpass');
        break;
      }
      case 'magic':
        this.tone(320, 0.35, 'sine', 0.14, 960);
        this.tone(640, 0.3, 'triangle', 0.08, 1400, 0.03);
        this.noise(0.25, 2200, 2, 0.1, 3800);
        break;
      case 'heal':
        [392, 493.88, 587.33, 783.99].forEach((f, i) => this.tone(f, 0.45, 'sine', 0.1, undefined, i * 0.07));
        break;
      case 'chest':
        this.tone(180, 0.25, 'sawtooth', 0.08, 110, 0, false);
        [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.1, undefined, 0.14 + i * 0.08));
        break;
      case 'item':
        [587.33, 739.99, 880, 1174.66, 1174.66].forEach((f, i) =>
          this.tone(f, i === 4 ? 0.7 : 0.16, 'triangle', 0.14, undefined, i * 0.11),
        );
        break;
      case 'lantern':
        [293.66, 440, 587.33, 659.25, 880].forEach((f, i) => this.tone(f, 1.4, 'sine', 0.11, undefined, i * 0.13));
        break;
      case 'roar':
        this.tone(110, 0.75, 'sawtooth', 0.2, 48);
        this.tone(76, 0.85, 'square', 0.12, 34, 0.05);
        this.noise(0.8, 350, 0.8, 0.25, 90, 0, 'lowpass');
        break;
      case 'bossSting':
        [73.42, 110, 146.83, 155.56].forEach((f) => this.tone(f, 2.2, 'sawtooth', 0.09, f * 0.96));
        this.tone(587.33, 1.8, 'sawtooth', 0.05, 552.4, 0.4);
        break;
      case 'vanquished':
        [146.83, 220, 293.66, 369.99, 440].forEach((f, i) => this.tone(f, 1.6, 'triangle', 0.13, undefined, i * 0.16));
        break;
      case 'death':
        [220, 207.65, 196, 146.83].forEach((f, i) => this.tone(f, 1.2, 'sawtooth', 0.09, f * 0.92, i * 0.28));
        break;
      case 'gate':
        this.noise(0.9, 180, 1.2, 0.26, 60, 0, 'lowpass');
        this.tone(55, 0.9, 'sawtooth', 0.12, 38);
        break;
      case 'coins':
        this.tone(1175, 0.09, 'square', 0.05, 1318, 0, false);
        this.tone(1568, 0.12, 'square', 0.04, undefined, 0.05, false);
        break;
    }
  }

  // Ambient evolving dark medieval organ/choir drone + Grey Wind air
  setAmbientMode(mode: AudioEngine['ambientMode']) {
    this.ambientMode = mode;
    if (this.ambientGain && this.ctx) {
      const vol = mode === 'off' ? 0 : mode === 'boss' ? 0.46 : 0.3;
      this.ambientGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.8);
    }
  }

  private startAmbientLoop() {
    if (!this.ctx || !this.ambientGain || !this.noiseBuf) return;
    const ctx = this.ctx;

    // Continuous wind bed through modulated lowpass
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuf;
    wind.loop = true;
    const wf = ctx.createBiquadFilter();
    wf.type = 'bandpass';
    wf.frequency.value = 320;
    wf.Q.value = 0.7;
    const wg = ctx.createGain();
    wg.gain.value = 0.11;
    wind.connect(wf);
    wf.connect(wg);
    wg.connect(this.ambientGain);
    wind.start();

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain);
    lfoGain.connect(wf.frequency);
    lfo.start();

    // Slow minor chord pads every ~6 seconds
    const progressions: Record<string, number[][]> = {
      menu: [[73.42, 110, 146.83, 174.61], [58.27, 87.31, 116.54, 146.83], [65.41, 98, 130.81, 164.81]],
      overworld: [[73.42, 110, 174.61, 220], [65.41, 98, 146.83, 196], [55, 82.41, 110, 164.81]],
      town: [[73.42, 110, 146.83, 220], [98, 146.83, 196, 246.94], [87.31, 130.81, 174.61, 220]],
      dungeon: [[55, 82.41, 116.54], [51.91, 77.78, 103.83], [49, 73.42, 110]],
      boss: [[73.42, 110, 155.56, 207.65], [65.41, 98, 138.59, 196], [69.3, 103.83, 146.83, 207.65]],
      off: [[73.42, 110]],
    };
    let idx = 0;
    const tick = () => {
      if (!this.ctx || !this.ambientGain) return;
      const mode = this.ambientMode === 'off' ? 'menu' : this.ambientMode;
      const chords = progressions[mode] || progressions.menu;
      const chord = chords[idx % chords.length];
      idx++;
      const dur = mode === 'boss' ? 3.8 : 7.2;
      for (const f of chord) {
        const osc = ctx.createOscillator();
        osc.type = mode === 'town' ? 'triangle' : 'sawtooth';
        osc.frequency.value = f * (1 + (Math.random() - 0.5) * 0.004);
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = mode === 'dungeon' ? 260 : mode === 'boss' ? 420 : 380;
        const g = ctx.createGain();
        const now = ctx.currentTime;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(mode === 'town' ? 0.045 : 0.06, now + dur * 0.35);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        osc.connect(filter);
        filter.connect(g);
        g.connect(this.ambientGain);
        if (this.reverb) g.connect(this.reverb);
        osc.start(now);
        osc.stop(now + dur + 0.05);
      }
      this.droneTimer = window.setTimeout(tick, (dur - 1.2) * 1000);
    };
    tick();
  }

  dispose() {
    if (this.droneTimer !== null) clearTimeout(this.droneTimer);
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}

export const audio = new AudioEngine();
