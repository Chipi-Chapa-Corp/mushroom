import { clamp } from '../shared/noise';

export interface AmbientAudioState {
  depthSubmerge: number;
  rainIntensity: number;
  windSpeed: number;
  daylight: number;
  grassRustle: number;
  wormActivity: number;
}

export class TerrariumAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private surfaceFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private underGain: GainNode | null = null;
  private rustleGain: GainNode | null = null;
  private rustleFilter: BiquadFilterNode | null = null;
  private brownBuf: AudioBuffer | null = null;
  private pinkBuf: AudioBuffer | null = null;

  private muted = false;
  private unlocked = false;
  private cricketCooldown = 2.0;
  private birdCooldown = 4.5;
  private rainDropCooldown = 0.14;
  private crumbCooldown = 0;

  isMuted(): boolean {
    return this.muted;
  }

  isUnlocked(): boolean {
    return this.unlocked;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (!this.unlocked && !this.muted) {
      this.unlock();
    }
    this.applyMasterGain();
    return this.muted;
  }

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const sampleRate = ctx.sampleRate;
    const len = sampleRate * 6;

    // Warm velvety pink & deep brown noise buffers (zero harsh hissing white noise!)
    const pinkBuf = ctx.createBuffer(2, len, sampleRate);
    const brownBuf = ctx.createBuffer(2, len, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const pData = pinkBuf.getChannelData(ch);
      const bData = brownBuf.getChannelData(ch);
      let p0 = 0;
      let p1 = 0;
      let p2 = 0;
      let br = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        p0 = 0.997 * p0 + w * 0.029;
        p1 = 0.985 * p1 + w * 0.032;
        p2 = 0.950 * p2 + w * 0.045;
        pData[i] = clamp((p0 + p1 + p2) * 2.1, -1, 1);

        br = (br + 0.022 * w) / 1.022;
        bData[i] = clamp(br * 3.4, -1, 1);
      }
    }
    this.pinkBuf = pinkBuf;
    this.brownBuf = brownBuf;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 24;
    comp.ratio.value = 3;
    comp.attack.value = 0.02;
    comp.release.value = 0.25;
    comp.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.78;
    master.connect(comp);
    this.masterGain = master;

    // Surface filter muffles above-ground sound smoothly as you scroll under the earth
    const surfaceFilter = ctx.createBiquadFilter();
    surfaceFilter.type = 'lowpass';
    surfaceFilter.frequency.value = 6500;
    surfaceFilter.Q.value = 0.5;
    surfaceFilter.connect(master);
    this.surfaceFilter = surfaceFilter;

    // 1. Soft breathing forest wind (warm brown noise, gentle low cutoff)
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = brownBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 340;
    windFilter.Q.value = 0.65;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.05;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(surfaceFilter);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // 2. Meditative warm rain bed (soft filtered pink noise — ZERO harsh HF hiss!)
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = pinkBuf;
    rainSrc.loop = true;
    const rainHp = ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.value = 180;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'lowpass';
    rainFilter.frequency.value = 1350;
    rainFilter.Q.value = 0.5;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    rainSrc.connect(rainHp);
    rainHp.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(surfaceFilter);
    rainSrc.start();
    this.rainFilter = rainFilter;
    this.rainGain = rainGain;

    // 3. Cozy deep underground earth hush
    const underSrc = ctx.createBufferSource();
    underSrc.buffer = brownBuf;
    underSrc.loop = true;
    underSrc.playbackRate.value = 0.55;
    const underFilter = ctx.createBiquadFilter();
    underFilter.type = 'lowpass';
    underFilter.frequency.value = 120;
    underFilter.Q.value = 0.6;
    const underGain = ctx.createGain();
    underGain.gain.value = 0;
    underSrc.connect(underFilter);
    underFilter.connect(underGain);
    underGain.connect(master);
    underSrc.start();
    this.underGain = underGain;

    // 4. Whisper-soft silky grass sway (warm low-mid pink noise, NEVER scratchy!)
    const rustleSrc = ctx.createBufferSource();
    rustleSrc.buffer = pinkBuf;
    rustleSrc.loop = true;
    const rustleFilter = ctx.createBiquadFilter();
    rustleFilter.type = 'bandpass';
    rustleFilter.frequency.value = 980;
    rustleFilter.Q.value = 0.7;
    const rustleGain = ctx.createGain();
    rustleGain.gain.value = 0;
    rustleSrc.connect(rustleFilter);
    rustleFilter.connect(rustleGain);
    rustleGain.connect(surfaceFilter);
    rustleSrc.start();
    this.rustleFilter = rustleFilter;
    this.rustleGain = rustleGain;

    this.unlocked = true;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.78, this.ctx.currentTime, 0.12);
  }

  update(dt: number, state: AmbientAudioState, timeSec: number): void {
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running' || this.muted) return;

    const now = this.ctx.currentTime;
    const sub = clamp(state.depthSubmerge, 0, 1);

    // Smooth underwater/underground muffling (6.5 kHz -> 210 Hz)
    const surfCutoff = 210 + Math.pow(1 - sub, 2.0) * 6300;
    this.surfaceFilter?.frequency.setTargetAtTime(surfCutoff, now, 0.18);

    // Slow, meditative forest breeze swells
    const windBase = clamp(state.windSpeed / 8, 0.22, 0.9);
    const breath = 0.68 + 0.32 * Math.sin(timeSec * 0.24) + 0.12 * Math.sin(timeSec * 0.61);
    this.windGain?.gain.setTargetAtTime(0.095 * windBase * breath * (1 - sub * 0.6), now, 0.35);
    this.windFilter?.frequency.setTargetAtTime(220 + windBase * 210 + breath * 80, now, 0.4);

    // Soft velvety rain bed + organic stereo droplets hitting leaves, moss & humus!
    const rainNorm = state.rainIntensity > 0.02 ? clamp(0.35 + state.rainIntensity * 0.14, 0, 1) : 0;
    this.rainGain?.gain.setTargetAtTime(rainNorm * 0.135 * (1 - sub * 0.5), now, 0.35);
    this.rainFilter?.frequency.setTargetAtTime(1050 + rainNorm * 750, now, 0.35);

    if (rainNorm > 0.05 && sub < 0.85) {
      this.rainDropCooldown -= dt;
      if (this.rainDropCooldown <= 0) {
        this.rainDropCooldown = (0.075 + Math.random() * 0.26) / Math.max(0.4, rainNorm);
        this.playMeditativeRainDrop(0.032 + Math.random() * 0.048 * rainNorm);
      }
    }

    // Warm deep subterranean hush
    const underVol = sub * (0.14 + state.wormActivity * 0.06);
    this.underGain?.gain.setTargetAtTime(underVol, now, 0.25);

    // Gentle silky grass whisper (smooth attack/release, never harsh!)
    const rustle = Math.pow(clamp(state.grassRustle, 0, 1), 1.35);
    this.rustleGain?.gain.setTargetAtTime(rustle * 0.055 * (1 - sub * 0.8), now, 0.11);
    this.rustleFilter?.frequency.setTargetAtTime(820 + rustle * 560, now, 0.12);

    // Soft distant night crickets
    if (state.daylight < 0.28 && sub < 0.65 && rainNorm < 0.75) {
      this.cricketCooldown -= dt;
      if (this.cricketCooldown <= 0) {
        this.cricketCooldown = 2.4 + Math.random() * 5.0;
        this.playCricketChirp((1 - state.daylight * 3) * (1 - rainNorm * 0.5));
      }
    }

    // Soft distant daytime woodland birds
    if (state.daylight > 0.22 && sub < 0.55 && rainNorm < 0.55) {
      this.birdCooldown -= dt;
      if (this.birdCooldown <= 0) {
        this.birdCooldown = 5.5 + Math.random() * 10.5;
        this.playDistantBird(state.daylight * (1 - rainNorm * 0.65));
      }
    }

    if (this.crumbCooldown > 0) this.crumbCooldown -= dt;
  }

  private connectWithPan(node: AudioNode, panVal: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = clamp(panVal, -0.85, 0.85);
      node.connect(panner);
      panner.connect(this.surfaceFilter);
    } else {
      node.connect(this.surfaceFilter);
    }
  }

  // Soft natural raindrop tap on wet leaf / moss / humus (wooden-watery resonant plip)
  private playMeditativeRainDrop(vol: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const pan = (Math.random() - 0.5) * 1.5;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const isHollowWater = Math.random() < 0.42;
    const f0 = isHollowWater ? 520 + Math.random() * 680 : 280 + Math.random() * 440;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, now);
    if (isHollowWater) {
      // Gentle rising bubble-plip on wet surface
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.42, now + 0.032);
    } else {
      // Soft leaf/moss thud
      osc.frequency.exponentialRampToValueAtTime(f0 * 0.52, now + 0.026);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.044);

    osc.connect(gain);
    this.connectWithPan(gain, pan);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  private playCricketChirp(intensity: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const pan = (Math.random() - 0.5) * 1.3;
    const pulses = 2 + Math.floor(Math.random() * 2);
    const baseFreq = 3700 + Math.random() * 320;
    const vol = clamp(intensity, 0.15, 1) * 0.022;

    for (let i = 0; i < pulses; i++) {
      const t = now + i * 0.074;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      osc.connect(gain);
      this.connectWithPan(gain, pan);
      osc.start(t);
      osc.stop(t + 0.062);
    }
  }

  private playDistantBird(intensity: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const pan = (Math.random() - 0.5) * 1.4;
    const notes = 2 + Math.floor(Math.random() * 2);
    const root = 2150 + Math.random() * 750;
    const vol = clamp(intensity, 0.15, 1) * 0.028;

    for (let i = 0; i < notes; i++) {
      const t = now + i * (0.16 + Math.random() * 0.06);
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const fStart = root * (1 + (i % 2) * 0.16);
      osc.frequency.setValueAtTime(fStart, t);
      osc.frequency.exponentialRampToValueAtTime(fStart * (0.84 + Math.random() * 0.28), t + 0.12);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain);
      this.connectWithPan(gain, pan);
      osc.start(t);
      osc.stop(t + 0.15);
    }
  }

  playMushroomShake(detachedDrops: number): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(54, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);

    const count = Math.min(7, detachedDrops);
    for (let i = 0; i < count; i++) {
      const delay = 0.045 + i * 0.042 + Math.random() * 0.04;
      this.scheduleWaterPlip(now + delay, 0.055 + Math.random() * 0.035, 760 + Math.random() * 620);
    }
  }

  playDropletSplash(intensity = 0.5): void {
    if (!this.ctx || !this.surfaceFilter || this.muted || this.ctx.state !== 'running') return;
    this.scheduleWaterPlip(
      this.ctx.currentTime,
      clamp(intensity, 0.15, 1) * 0.06,
      680 + Math.random() * 580,
    );
  }

  private scheduleWaterPlip(when: number, vol: number, freq: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.72, when);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.42, when + 0.036);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.052);
    osc.connect(gain);
    this.connectWithPan(gain, (Math.random() - 0.5) * 0.6);
    osc.start(when);
    osc.stop(when + 0.06);
  }

  playSoilTap(isRock: boolean, intensity = 0.6): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    if (this.crumbCooldown > 0 && !isRock) return;
    this.crumbCooldown = 0.11;

    const now = this.ctx.currentTime;
    const vol = clamp(intensity, 0.15, 1);

    if (isRock) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420 + Math.random() * 180, now);
      osc.frequency.exponentialRampToValueAtTime(160, now + 0.045);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.14 * vol, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.058);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.062);
      return;
    }

    if (!this.pinkBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 820 + Math.random() * 480;
    filter.Q.value = 0.7;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.075 * vol, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 4.0, 0.11);
  }
}
