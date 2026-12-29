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
  private whiteBuf: AudioBuffer | null = null;
  private pinkBuf: AudioBuffer | null = null;

  private muted = false;
  private unlocked = false;
  private cricketCooldown = 1.0;
  private birdCooldown = 2.8;
  private rainDropCooldown = 0.07;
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
    const len = sampleRate * 4;

    // 1. Pink/brown noise buffer for warm wind & deep subterranean earth ambiance
    const pinkBuf = ctx.createBuffer(2, len, sampleRate);
    // 2. Crisp white noise buffer for rain, grass rustle, and sand granules (full HF energy!)
    const whiteBuf = ctx.createBuffer(2, len, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const pData = pinkBuf.getChannelData(ch);
      const wData = whiteBuf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        wData[i] = w;
        b0 = 0.996 * b0 + w * 0.038;
        b1 = 0.982 * b1 + w * 0.044;
        b2 = 0.945 * b2 + w * 0.062;
        pData[i] = clamp((b0 + b1 + b2 + w * 0.08) * 1.8, -1, 1);
      }
    }
    this.pinkBuf = pinkBuf;
    this.whiteBuf = whiteBuf;

    // Gentle mastering compressor prevents clipping while keeping nature sounds lush and clear
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.01;
    comp.release.value = 0.18;
    comp.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.88;
    master.connect(comp);
    this.masterGain = master;

    // Surface low-pass filter muffles above-ground wind/rain/birds naturally as viewer scrolls underground
    const surfaceFilter = ctx.createBiquadFilter();
    surfaceFilter.type = 'lowpass';
    surfaceFilter.frequency.value = 16000;
    surfaceFilter.Q.value = 0.55;
    surfaceFilter.connect(master);
    this.surfaceFilter = surfaceFilter;

    // 1. Forest wind layer (warm pink noise)
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = pinkBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 380;
    windFilter.Q.value = 1.1;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.08;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(surfaceFilter);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // 2. Czech rain layer (rich broadband white noise sculpted with highpass + soft lowpass)
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = whiteBuf;
    rainSrc.loop = true;
    const rainHp = ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.value = 750;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'lowpass';
    rainFilter.frequency.value = 4600;
    rainFilter.Q.value = 0.6;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    rainSrc.connect(rainHp);
    rainHp.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(surfaceFilter);
    rainSrc.start();
    this.rainFilter = rainFilter;
    this.rainGain = rainGain;

    // 3. Intimate underground earth resonance (muffled deep soil bed)
    const underSrc = ctx.createBufferSource();
    underSrc.buffer = pinkBuf;
    underSrc.loop = true;
    underSrc.playbackRate.value = 0.55;
    const underFilter = ctx.createBiquadFilter();
    underFilter.type = 'lowpass';
    underFilter.frequency.value = 185;
    underFilter.Q.value = 0.7;
    const underGain = ctx.createGain();
    underGain.gain.value = 0;
    underSrc.connect(underFilter);
    underFilter.connect(underGain);
    underGain.connect(master);
    underSrc.start();
    this.underGain = underGain;

    // 4. Crisp interactive grass rustle layer (white noise bandpass!)
    const rustleSrc = ctx.createBufferSource();
    rustleSrc.buffer = whiteBuf;
    rustleSrc.loop = true;
    const rustleFilter = ctx.createBiquadFilter();
    rustleFilter.type = 'bandpass';
    rustleFilter.frequency.value = 3400;
    rustleFilter.Q.value = 1.1;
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
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.88, this.ctx.currentTime, 0.08);
  }

  update(dt: number, state: AmbientAudioState, timeSec: number): void {
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running' || this.muted) return;

    const now = this.ctx.currentTime;
    const sub = clamp(state.depthSubmerge, 0, 1);

    // Muffle surface ambiance smoothly as viewer scrolls underground (16 kHz -> 280 Hz)
    const surfCutoff = 280 + Math.pow(1 - sub, 2.0) * 15500;
    this.surfaceFilter?.frequency.setTargetAtTime(surfCutoff, now, 0.14);

    // Living wind swells
    const windBase = clamp(state.windSpeed / 7, 0.25, 1.0);
    const gust = 0.70 + 0.30 * Math.sin(timeSec * 0.42) + 0.18 * Math.sin(timeSec * 1.13);
    this.windGain?.gain.setTargetAtTime(0.18 * windBase * gust * (1 - sub * 0.55), now, 0.2);
    this.windFilter?.frequency.setTargetAtTime(260 + windBase * 360 + gust * 130, now, 0.25);

    // Rich Czech rain bed + audible leaf/humus patters
    const rainNorm = state.rainIntensity > 0.02 ? clamp(0.38 + state.rainIntensity * 0.16, 0, 1) : 0;
    this.rainGain?.gain.setTargetAtTime(rainNorm * 0.26 * (1 - sub * 0.45), now, 0.22);
    this.rainFilter?.frequency.setTargetAtTime(3200 + rainNorm * 3200, now, 0.25);

    if (rainNorm > 0.05 && sub < 0.8) {
      this.rainDropCooldown -= dt;
      if (this.rainDropCooldown <= 0) {
        this.rainDropCooldown = (0.045 + Math.random() * 0.17) / Math.max(0.35, rainNorm);
        this.playRainPatter(0.055 + Math.random() * 0.07 * rainNorm);
      }
    }

    // Deep underground earth resonance + faint worm activity
    const underVol = sub * (0.26 + state.wormActivity * 0.14);
    this.underGain?.gain.setTargetAtTime(underVol, now, 0.18);

    // Crisp audible grass rustle under cursor
    const rustle = clamp(state.grassRustle, 0, 1);
    this.rustleGain?.gain.setTargetAtTime(rustle * 0.32 * (1 - sub * 0.75), now, 0.04);
    this.rustleFilter?.frequency.setTargetAtTime(2400 + rustle * 2600, now, 0.05);

    // Night crickets
    if (state.daylight < 0.28 && sub < 0.65 && rainNorm < 0.75) {
      this.cricketCooldown -= dt;
      if (this.cricketCooldown <= 0) {
        this.cricketCooldown = 1.4 + Math.random() * 3.4;
        this.playCricketChirp((1 - state.daylight * 3) * (1 - rainNorm * 0.45));
      }
    }

    // Distant forest birds by day
    if (state.daylight > 0.22 && sub < 0.55 && rainNorm < 0.55) {
      this.birdCooldown -= dt;
      if (this.birdCooldown <= 0) {
        this.birdCooldown = 4.0 + Math.random() * 8.5;
        this.playDistantBird(state.daylight * (1 - rainNorm * 0.6));
      }
    }

    if (this.crumbCooldown > 0) this.crumbCooldown -= dt;
  }

  private playRainPatter(vol: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const f0 = 720 + Math.random() * 1450;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.44, now + 0.032);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);
    osc.connect(gain);
    gain.connect(this.surfaceFilter);
    osc.start(now);
    osc.stop(now + 0.042);
  }

  private playCricketChirp(intensity: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const pulses = 2 + Math.floor(Math.random() * 3);
    const baseFreq = 4100 + Math.random() * 340;
    const vol = clamp(intensity, 0.2, 1) * 0.055;

    for (let i = 0; i < pulses; i++) {
      const t = now + i * 0.068;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.048);
      osc.connect(gain);
      gain.connect(this.surfaceFilter);
      osc.start(t);
      osc.stop(t + 0.055);
    }
  }

  private playDistantBird(intensity: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const notes = 2 + Math.floor(Math.random() * 2);
    const root = 2350 + Math.random() * 900;
    const vol = clamp(intensity, 0.2, 1) * 0.06;

    for (let i = 0; i < notes; i++) {
      const t = now + i * (0.14 + Math.random() * 0.06);
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const fStart = root * (1 + (i % 2) * 0.18);
      osc.frequency.setValueAtTime(fStart, t);
      osc.frequency.exponentialRampToValueAtTime(fStart * (0.82 + Math.random() * 0.34), t + 0.11);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      osc.connect(gain);
      gain.connect(this.surfaceFilter);
      osc.start(t);
      osc.stop(t + 0.14);
    }
  }

  playMushroomShake(detachedDrops: number): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(56, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.36, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);

    const count = Math.min(8, detachedDrops);
    for (let i = 0; i < count; i++) {
      const delay = 0.04 + i * 0.038 + Math.random() * 0.04;
      this.scheduleWaterPlip(now + delay, 0.09 + Math.random() * 0.06, 1100 + Math.random() * 900);
    }
  }

  playDropletSplash(intensity = 0.5): void {
    if (!this.ctx || !this.surfaceFilter || this.muted || this.ctx.state !== 'running') return;
    this.scheduleWaterPlip(
      this.ctx.currentTime,
      clamp(intensity, 0.15, 1) * 0.11,
      820 + Math.random() * 750,
    );
  }

  private scheduleWaterPlip(when: number, vol: number, freq: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.72, when);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.48, when + 0.038);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.056);
    osc.connect(gain);
    gain.connect(this.surfaceFilter);
    osc.start(when);
    osc.stop(when + 0.065);
  }

  playSoilTap(isRock: boolean, intensity = 0.6): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    if (this.crumbCooldown > 0 && !isRock) return;
    this.crumbCooldown = 0.055;

    const now = this.ctx.currentTime;
    const vol = clamp(intensity, 0.15, 1);

    if (isRock) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520 + Math.random() * 240, now);
      osc.frequency.exponentialRampToValueAtTime(185, now + 0.048);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.24 * vol, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.065);
      return;
    }

    if (!this.whiteBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800 + Math.random() * 1800;
    filter.Q.value = 1.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.18 * vol, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 2.5, 0.095);
  }
}
