import { clamp } from '../shared/noise';

export interface AmbientAudioState {
  depthSubmerge: number; // 0 = above ground, 1 = deep underground
  rainIntensity: number; // mm/h
  windSpeed: number; // m/s
  daylight: number; // 0..1
  grassRustle: number; // 0..1 instantaneous grass movement from cursor
  wormActivity: number; // 0..1 nearby active worm crawling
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
  private noiseBuf: AudioBuffer | null = null;

  private muted = false;
  private unlocked = false;
  private cricketCooldown = 1.2;
  private birdCooldown = 3.5;
  private rainDropCooldown = 0.08;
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

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // 4-second seamless pink/brown-weighted noise buffer
    const sampleRate = ctx.sampleRate;
    const len = sampleRate * 4;
    const buf = ctx.createBuffer(2, len, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = clamp((b0 + b1 + b2 + white * 0.12) * 1.4, -1, 1);
      }
    }
    this.noiseBuf = buf;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.72;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Shared surface low-pass filter (muffles surface wind/rain/birds naturally as you scroll deep underground!)
    const surfaceFilter = ctx.createBiquadFilter();
    surfaceFilter.type = 'lowpass';
    surfaceFilter.frequency.value = 14000;
    surfaceFilter.Q.value = 0.6;
    surfaceFilter.connect(master);
    this.surfaceFilter = surfaceFilter;

    // 1. Forest wind layer
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 340;
    windFilter.Q.value = 1.4;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.02;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(surfaceFilter);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // 2. Czech rain layer
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = buf;
    rainSrc.loop = true;
    rainSrc.playbackRate.value = 1.35;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 2100;
    rainFilter.Q.value = 0.55;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    rainSrc.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(surfaceFilter);
    rainSrc.start();
    this.rainFilter = rainFilter;
    this.rainGain = rainGain;

    // 3. Intimate underground earth resonance (soft muffled soil ambiance when scrolled below surface)
    const underSrc = ctx.createBufferSource();
    underSrc.buffer = buf;
    underSrc.loop = true;
    underSrc.playbackRate.value = 0.48;
    const underFilter = ctx.createBiquadFilter();
    underFilter.type = 'lowpass';
    underFilter.frequency.value = 155;
    underFilter.Q.value = 0.8;
    const underGain = ctx.createGain();
    underGain.gain.value = 0;
    underSrc.connect(underFilter);
    underFilter.connect(underGain);
    underGain.connect(master);
    underSrc.start();
    this.underGain = underGain;

    // 4. Interactive grass rustle layer driven by cursor movement
    const rustleSrc = ctx.createBufferSource();
    rustleSrc.buffer = buf;
    rustleSrc.loop = true;
    rustleSrc.playbackRate.value = 1.65;
    const rustleFilter = ctx.createBiquadFilter();
    rustleFilter.type = 'bandpass';
    rustleFilter.frequency.value = 3200;
    rustleFilter.Q.value = 1.2;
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
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.72, this.ctx.currentTime, 0.08);
  }

  update(dt: number, state: AmbientAudioState, timeSec: number): void {
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running' || this.muted) return;

    const now = this.ctx.currentTime;
    const sub = clamp(state.depthSubmerge, 0, 1);

    // Muffle surface sound smoothly as viewer descends underground (14 kHz -> 240 Hz!)
    const surfCutoff = 240 + Math.pow(1 - sub, 2.2) * 13500;
    this.surfaceFilter?.frequency.setTargetAtTime(surfCutoff, now, 0.14);

    // Gentle living wind swells
    const windBase = clamp(state.windSpeed / 9, 0.12, 1.0);
    const gust = 0.72 + 0.28 * Math.sin(timeSec * 0.42) + 0.18 * Math.sin(timeSec * 1.13);
    this.windGain?.gain.setTargetAtTime(0.032 * windBase * gust * (1 - sub * 0.65), now, 0.2);
    this.windFilter?.frequency.setTargetAtTime(240 + windBase * 320 + gust * 110, now, 0.25);

    // Czech rain intensity bed + individual leaf/humus raindrop patters
    const rainNorm = state.rainIntensity > 0.02 ? clamp(0.28 + state.rainIntensity * 0.14, 0, 1) : 0;
    this.rainGain?.gain.setTargetAtTime(rainNorm * 0.16 * (1 - sub * 0.55), now, 0.25);
    this.rainFilter?.frequency.setTargetAtTime(1600 + rainNorm * 1800, now, 0.25);

    if (rainNorm > 0.05 && sub < 0.75) {
      this.rainDropCooldown -= dt;
      if (this.rainDropCooldown <= 0) {
        this.rainDropCooldown = (0.04 + Math.random() * 0.18) / Math.max(0.3, rainNorm);
        this.playRainPatter(0.015 + Math.random() * 0.025 * rainNorm);
      }
    }

    // Deep underground earth hush + faint worm rustle
    const underVol = sub * (0.09 + state.wormActivity * 0.06);
    this.underGain?.gain.setTargetAtTime(underVol, now, 0.18);

    // Interactive grass rustle directly proportional to cursor-grass velocity
    const rustle = clamp(state.grassRustle, 0, 1);
    this.rustleGain?.gain.setTargetAtTime(rustle * 0.13 * (1 - sub * 0.8), now, 0.045);
    this.rustleFilter?.frequency.setTargetAtTime(2400 + rustle * 2600, now, 0.06);

    // Night crickets (when dark, calm, near surface)
    if (state.daylight < 0.28 && sub < 0.6 && rainNorm < 0.6) {
      this.cricketCooldown -= dt;
      if (this.cricketCooldown <= 0) {
        this.cricketCooldown = 1.6 + Math.random() * 3.8;
        this.playCricketChirp((1 - state.daylight * 3) * (1 - rainNorm * 0.65));
      }
    }

    // Distant forest birds (daytime / dawn, near surface)
    if (state.daylight > 0.22 && sub < 0.55 && rainNorm < 0.5) {
      this.birdCooldown -= dt;
      if (this.birdCooldown <= 0) {
        this.birdCooldown = 4.5 + Math.random() * 9.5;
        this.playDistantBird(state.daylight * (1 - rainNorm * 0.7));
      }
    }

    if (this.crumbCooldown > 0) this.crumbCooldown -= dt;
  }

  private playRainPatter(vol: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const f0 = 750 + Math.random() * 1400;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.42, now + 0.028);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
    osc.connect(gain);
    gain.connect(this.surfaceFilter);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  private playCricketChirp(intensity: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const now = this.ctx.currentTime;
    const pulses = 2 + Math.floor(Math.random() * 3);
    const baseFreq = 4150 + Math.random() * 320;
    const vol = clamp(intensity, 0.1, 1) * 0.012;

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
    const root = 2400 + Math.random() * 900;
    const vol = clamp(intensity, 0.1, 1) * 0.014;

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

    // Soft, fleshy low-mid organic elastic thump
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.13);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.18);

    // Quick watery flick if droplets shake off!
    const count = Math.min(8, detachedDrops);
    for (let i = 0; i < count; i++) {
      const delay = 0.04 + i * 0.035 + Math.random() * 0.05;
      this.scheduleWaterPlip(now + delay, 0.025 + Math.random() * 0.025, 1150 + Math.random() * 900);
    }
  }

  playDropletSplash(intensity = 0.5): void {
    if (!this.ctx || !this.surfaceFilter || this.muted || this.ctx.state !== 'running') return;
    this.scheduleWaterPlip(
      this.ctx.currentTime,
      clamp(intensity, 0.1, 1) * 0.032,
      820 + Math.random() * 750,
    );
  }

  private scheduleWaterPlip(when: number, vol: number, freq: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.72, when);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.45, when + 0.036);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.052);
    osc.connect(gain);
    gain.connect(this.surfaceFilter);
    osc.start(when);
    osc.stop(when + 0.06);
  }

  playSoilTap(isRock: boolean, intensity = 0.6): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    if (this.crumbCooldown > 0 && !isRock) return;
    this.crumbCooldown = 0.055;

    const now = this.ctx.currentTime;
    const vol = clamp(intensity, 0.1, 1);

    if (isRock) {
      // Crisp muted mineral knock on stone behind glass
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520 + Math.random() * 240, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.045);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.08 * vol, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.06);
      return;
    }

    if (!this.noiseBuf) return;
    // Soft granular sand/soil trickle sound
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 1.2 + Math.random() * 0.6;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1400 + Math.random() * 1400;
    filter.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.032 * vol, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 2.5, 0.09);
  }
}
