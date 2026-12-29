import { clamp } from '../shared/noise';

export interface AmbientAudioState {
  depthSubmerge: number;
  rainIntensity: number;
  windSpeed: number;
  daylight: number;
  grassRustle: number;
  wormActivity: number;
}

interface LoopTrack {
  url: string;
  gain: GainNode;
  source: AudioBufferSourceNode | null;
  buffer: AudioBuffer | null;
}

export class TerrariumAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private surfaceFilter: BiquadFilterNode | null = null;
  private surfaceGain: GainNode | null = null;

  private rainTrack: LoopTrack | null = null;
  private nightTrack: LoopTrack | null = null;
  private dayTrack: LoopTrack | null = null;
  private grassTrack: LoopTrack | null = null;

  private muted = false;
  private tabActive = true;
  private initialized = false;
  private loadingStarted = false;
  private crumbCooldown = 0;
  private onStateChange?: () => void;

  setTabActive(active: boolean): void {
    if (this.tabActive === active) return;
    this.tabActive = active;
    if (!this.ctx || !this.masterGain) return;

    if (!active) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.06);
      const ctx = this.ctx;
      window.setTimeout(() => {
        if (!this.tabActive && ctx.state === 'running') {
          void ctx.suspend().then(() => this.onStateChange?.()).catch(() => {});
        }
      }, 180);
    } else if (!this.muted) {
      void this.ctx
        .resume()
        .then(() => {
          if (this.tabActive && !this.muted && this.ctx && this.masterGain) {
            this.masterGain.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.14);
          }
          this.onStateChange?.();
        })
        .catch(() => {});
    }
  }

  setStateChangeHandler(cb: () => void): void {
    this.onStateChange = cb;
  }

  isMuted(): boolean {
    return this.muted;
  }

  isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  toggleMute(): boolean {
    if (!this.isRunning() && !this.muted) {
      // First click on the button while browser holds AudioContext suspended: resume instead of muting!
      this.unlock();
      return false;
    }
    this.muted = !this.muted;
    if (!this.muted) {
      this.unlock();
    }
    this.applyMasterGain();
    this.onStateChange?.();
    return this.muted;
  }

  unlock(): void {
    if (this.initialized && this.ctx) {
      if (this.ctx.state !== 'running') {
        void this.ctx.resume().then(() => this.onStateChange?.()).catch(() => {});
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    ctx.addEventListener('statechange', () => this.onStateChange?.());

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 1.0;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Shared surface low-pass + gain smoothly muffles rain/crickets/forest as viewer scrolls underground
    const surfaceFilter = ctx.createBiquadFilter();
    surfaceFilter.type = 'lowpass';
    surfaceFilter.frequency.value = 18000;
    surfaceFilter.Q.value = 0.55;

    const surfaceGain = ctx.createGain();
    surfaceGain.gain.value = 1.0;

    surfaceFilter.connect(surfaceGain);
    surfaceGain.connect(master);
    this.surfaceFilter = surfaceFilter;
    this.surfaceGain = surfaceGain;

    const makeTrack = (url: string): LoopTrack => {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(surfaceFilter);
      return { url, gain, source: null, buffer: null };
    };

    this.rainTrack = makeTrack('/audio/rain.mp3');
    this.nightTrack = makeTrack('/audio/night.mp3');
    this.dayTrack = makeTrack('/audio/day.mp3');
    this.grassTrack = makeTrack('/audio/grass.mp3');

    this.initialized = true;
    void ctx.resume().then(() => this.onStateChange?.()).catch(() => {});

    if (!this.loadingStarted) {
      this.loadingStarted = true;
      void this.loadAllTracks();
    }
  }

  private async loadAllTracks(): Promise<void> {
    const tracks = [this.rainTrack, this.nightTrack, this.dayTrack, this.grassTrack].filter(
      (t): t is LoopTrack => t !== null,
    );
    await Promise.all(tracks.map((t) => this.loadTrack(t)));
  }

  private async loadTrack(track: LoopTrack): Promise<void> {
    if (!this.ctx) return;
    try {
      const res = await fetch(track.url);
      if (!res.ok) return;
      const arr = await res.arrayBuffer();
      const decoded = await this.ctx.decodeAudioData(arr);
      track.buffer = decoded;

      const src = this.ctx.createBufferSource();
      src.buffer = decoded;
      src.loop = true;
      src.connect(track.gain);
      // Start each track at a slight random offset so revisits feel organic
      src.start(0, Math.random() * Math.max(0.1, decoded.duration - 0.5));
      track.source = src;
    } catch (err) {
      console.warn('[audio] Failed to load track', track.url, err);
    }
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted || !this.tabActive ? 0 : 1.0;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.14);
  }

  update(dt: number, state: AmbientAudioState, timeSec: number): void {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running' || this.muted || !this.tabActive) return;

    const now = this.ctx.currentTime;
    const sub = clamp(state.depthSubmerge, 0, 1);

    // Muffle surface nature naturally under the soil cross-section (18 kHz -> 240 Hz, volume 1.0 -> 0.30)
    const cutoff = 240 + Math.pow(1 - sub, 2.2) * 17760;
    this.surfaceFilter?.frequency.setTargetAtTime(cutoff, now, 0.18);
    this.surfaceGain?.gain.setTargetAtTime(1.0 - sub * 0.68, now, 0.22);

    const breath = 0.94 + 0.06 * Math.sin(timeSec * 0.27);

    // 1. Real Czech rain (Calm rain, normalized -20 LUFS -> clear cozy ambient level)
    const isRaining = state.rainIntensity > 0.02;
    const rainTarget = isRaining
      ? clamp(0.64 + state.rainIntensity * 0.08, 0.64, 0.96) * breath
      : 0;
    this.rainTrack?.gain.gain.setTargetAtTime(rainTarget, now, 0.45);

    // 2. Real night crickets choir (clearly audible alongside gentle rain, leads on dry nights)
    const nightVis = clamp(1 - state.daylight * 2.2, 0, 1);
    const rainDuck = isRaining ? 0.56 : 1.0;
    const nightTarget = nightVis * 0.68 * rainDuck * breath;
    this.nightTrack?.gain.gain.setTargetAtTime(nightTarget, now, 0.5);

    // 3. Real daytime forest birdsong & breeze
    const dayVis = clamp((state.daylight - 0.12) * 1.4, 0, 1);
    const dayTarget = dayVis * 0.64 * (isRaining ? 0.45 : 1.0) * breath;
    this.dayTrack?.gain.gain.setTargetAtTime(dayTarget, now, 0.5);

    // 4. Real rustling leaves/grass triggered smoothly by cursor brushing the grass
    const rustle = Math.pow(clamp(state.grassRustle, 0, 1), 1.15);
    const grassTarget = rustle * 0.55 * (1 - sub * 0.85);
    this.grassTrack?.gain.gain.setTargetAtTime(grassTarget, now, 0.075);
    if (this.grassTrack?.source) {
      this.grassTrack.source.playbackRate.setTargetAtTime(0.92 + rustle * 0.22, now, 0.1);
    }

    if (this.crumbCooldown > 0) this.crumbCooldown -= dt;
  }

  playMushroomShake(detachedDrops: number): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    // Soft fleshy organic thump
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);

    const count = Math.min(7, detachedDrops);
    for (let i = 0; i < count; i++) {
      const delay = 0.045 + i * 0.042 + Math.random() * 0.04;
      this.scheduleWaterPlip(now + delay, 0.065 + Math.random() * 0.035, 760 + Math.random() * 580);
    }
  }

  playDropletSplash(intensity = 0.5): void {
    if (!this.ctx || !this.surfaceFilter || this.muted || this.ctx.state !== 'running') return;
    this.scheduleWaterPlip(
      this.ctx.currentTime,
      clamp(intensity, 0.15, 1) * 0.065,
      680 + Math.random() * 540,
    );
  }

  private scheduleWaterPlip(when: number, vol: number, freq: number): void {
    if (!this.ctx || !this.surfaceFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.72, when);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.4, when + 0.036);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.052);
    osc.connect(gain);
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = (Math.random() - 0.5) * 0.6;
      gain.connect(panner);
      panner.connect(this.surfaceFilter);
    } else {
      gain.connect(this.surfaceFilter);
    }
    osc.start(when);
    osc.stop(when + 0.06);
  }

  playSoilTap(isRock: boolean, intensity = 0.6): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    if (this.crumbCooldown > 0 && !isRock) return;
    this.crumbCooldown = 0.12;

    const now = this.ctx.currentTime;
    const vol = clamp(intensity, 0.15, 1);

    if (isRock) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420 + Math.random() * 160, now);
      osc.frequency.exponentialRampToValueAtTime(155, now + 0.045);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.14 * vol, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.058);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.062);
      return;
    }

    // Play a tiny warm low-passed snippet of the real organic rustle buffer for authentic crumbling soil!
    const buf = this.grassTrack?.buffer;
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.68 + Math.random() * 0.22;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 680;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.24 * vol, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * Math.max(0.2, buf.duration - 0.3), 0.16);
  }
}
