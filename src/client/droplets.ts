import { sampleSurfaceY } from '../shared/geology';
import { clamp } from '../shared/noise';
import {
  WORLD_HALF_WIDTH_MM,
  WORLD_WIDTH_MM,
  type CapDroplet,
  type MushroomBody,
} from '../shared/types';

export interface FallingDroplet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  life: number;
}

export interface RainDrop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  length: number;
  depth: number;
  alpha: number;
}

export interface SplashParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  radius: number;
}

export class WeatherParticleSystem {
  readonly fallingDroplets: FallingDroplet[] = [];
  readonly rainDrops: RainDrop[] = [];
  readonly splashes: SplashParticle[] = [];
  private readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
  }

  spawnShakenDroplets(
    detached: CapDroplet[],
    mushroom: MushroomBody,
    shakeImpulse: number,
  ): void {
    const baseSurfY = sampleSurfaceY(0, this.seed);
    const stemTopY = baseSurfY - mushroom.heightMm * 0.72;
    const capH = mushroom.capRadiusMm * (0.68 - mushroom.capOpenness * 0.22);

    for (const d of detached) {
      const capX = d.u * mushroom.capRadiusMm * 0.94 + mushroom.stipeCurve * mushroom.heightMm * 0.08;
      const domeY = Math.sqrt(Math.max(0.05, 1 - d.u * d.u)) * capH * (0.45 + 0.55 * d.v);
      const capY = stemTopY - domeY;

      const kickX = Math.sign(d.u || 1) * (18 + Math.random() * 34) + shakeImpulse * 45;
      const kickY = -(14 + Math.random() * 26);

      this.fallingDroplets.push({
        x: capX,
        y: capY,
        vx: kickX,
        vy: kickY,
        radius: clamp(d.radiusMm * 1.1, 1.0, 2.7),
        alpha: 0.95,
        life: 0,
      });
    }
  }

  update(
    dt: number,
    raining: boolean,
    rainIntensityMmH: number,
    windSpeedMs: number,
    cameraTopMm: number,
    cameraBottomMm: number,
  ): void {
    const stepDt = Math.min(dt, 0.04);
    const gravity = 420; // mm/s^2 scaled for crisp macro visual feel

    // Update shaken falling mushroom droplets
    for (let i = this.fallingDroplets.length - 1; i >= 0; i--) {
      const p = this.fallingDroplets[i]!;
      p.life += stepDt;
      p.vy += gravity * stepDt;
      p.vx *= 1 - stepDt * 0.45;
      p.x += p.vx * stepDt;
      p.y += p.vy * stepDt;

      const surfY = sampleSurfaceY(clamp(p.x, -WORLD_HALF_WIDTH_MM, WORLD_HALF_WIDTH_MM), this.seed);
      if (p.y >= surfY) {
        this.spawnSplash(p.x, surfY, 4, p.radius * 0.85);
        this.fallingDroplets.splice(i, 1);
      } else if (p.life > 3.5) {
        this.fallingDroplets.splice(i, 1);
      }
    }

    // Update Czech rain streaks (only visible above ground)
    const targetRain =
      raining && cameraTopMm < 30
        ? Math.round(clamp(45 + rainIntensityMmH * 55, 45, 280))
        : 0;

    const windX = clamp(windSpeedMs * 18, -140, 140) + 32;
    while (this.rainDrops.length < targetRain) {
      const depth = 0.35 + Math.random() * 0.65;
      this.rainDrops.push({
        x: -WORLD_HALF_WIDTH_MM - 90 + Math.random() * (WORLD_WIDTH_MM + 180),
        y: Math.min(cameraTopMm, -210) - Math.random() * 240,
        vx: windX * depth,
        vy: (380 + Math.random() * 220) * (0.7 + depth * 0.45),
        length: (12 + Math.random() * 14) * depth,
        depth,
        alpha: (0.18 + Math.random() * 0.28) * depth,
      });
    }

    for (let i = this.rainDrops.length - 1; i >= 0; i--) {
      const r = this.rainDrops[i]!;
      r.x += r.vx * stepDt;
      r.y += r.vy * stepDt;
      const clampedX = clamp(r.x, -WORLD_HALF_WIDTH_MM, WORLD_HALF_WIDTH_MM);
      const surfY = sampleSurfaceY(clampedX, this.seed);
      if (r.y >= surfY) {
        if (Math.random() < 0.34 && cameraBottomMm > -30 && cameraTopMm < 45) {
          this.spawnSplash(r.x, surfY, 2, 0.75 * r.depth);
        }
        if (this.rainDrops.length > targetRain) {
          this.rainDrops.splice(i, 1);
        } else {
          r.x = -WORLD_HALF_WIDTH_MM - 90 + Math.random() * (WORLD_WIDTH_MM + 180);
          r.y = Math.min(cameraTopMm, -210) - Math.random() * 45;
          r.vx = windX * r.depth;
        }
      }
    }

    // Update tiny water splash crowns on soil & grass
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      const s = this.splashes[i]!;
      s.life += stepDt;
      s.vy += gravity * 0.72 * stepDt;
      s.x += s.vx * stepDt;
      s.y += s.vy * stepDt;
      if (s.life >= s.maxLife) {
        this.splashes.splice(i, 1);
      }
    }
  }

  private spawnSplash(x: number, y: number, count: number, radius: number): void {
    if (this.splashes.length > 140) return;
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * (0.18 + Math.random() * 0.64);
      const spd = 22 + Math.random() * 48;
      this.splashes.push({
        x,
        y: y - 0.8,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0,
        maxLife: 0.18 + Math.random() * 0.22,
        radius: clamp(radius * (0.65 + Math.random() * 0.55), 0.45, 1.6),
      });
    }
  }
}
