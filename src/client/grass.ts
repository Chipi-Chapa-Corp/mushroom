import { sampleSurfaceY } from '../shared/geology';
import { clamp, mulberry32 } from '../shared/noise';
import { WORLD_HALF_WIDTH_MM, WORLD_WIDTH_MM } from '../shared/types';

export interface GrassBlade {
  x: number;
  y: number;
  height: number;
  width: number;
  baseLean: number;
  angle: number;
  angVel: number;
  stiffness: number;
  damping: number;
  hueShift: number;
  shade: number;
  layer: 0 | 1;
  phase: number;
}

export class MeadowGrass {
  readonly blades: GrassBlade[] = [];

  constructor(seed: number) {
    const rng = mulberry32(seed + 424242);

    // Natural meadow tufts (wild clustered roots radiating outward at natural drooping angles!)
    const tuftCount = 38;
    const tuftCenters: Array<{ x: number; spread: number; vigor: number }> = [];
    for (let t = 0; t < tuftCount; t++) {
      const u = (t + rng() * 0.9) / tuftCount;
      const x = -WORLD_HALF_WIDTH_MM - 35 + u * (WORLD_WIDTH_MM + 70);
      tuftCenters.push({
        x,
        spread: 7 + rng() * 14,
        vigor: 0.65 + rng() * 0.65,
      });
    }

    const totalBlades = 410;
    for (let i = 0; i < totalBlades; i++) {
      const tuft = tuftCenters[Math.floor(rng() * tuftCenters.length)]!;
      const offset = (rng() + rng() - 1) * tuft.spread;
      const x = tuft.x + offset;
      const y = sampleSurfaceY(clamp(x, -WORLD_HALF_WIDTH_MM, WORLD_HALF_WIDTH_MM), seed) + 2.2;

      const distFromMushroom = Math.abs(x);
      let layer: 0 | 1 = rng() < 0.56 ? 0 : 1;
      if (distFromMushroom < 24 && layer === 1) {
        // Keep short mossy shoots at base of mushroom, push tall blades behind it
        if (rng() < 0.72) layer = 0;
      }

      const nearHeroClearance = distFromMushroom < 40 ? 0.36 + (distFromMushroom / 40) * 0.64 : 1.0;

      // Wild variety: dense short undergrowth + medium curved meadow blades + tall arching stalks
      const tier = rng();
      let baseHeight: number;
      let baseWidth: number;
      if (tier < 0.35) {
        baseHeight = 10 + rng() * 18;
        baseWidth = 1.4 + rng() * 1.1;
      } else if (tier < 0.82) {
        baseHeight = 24 + rng() * 34;
        baseWidth = 1.7 + rng() * 1.6;
      } else {
        baseHeight = 52 + rng() * 40;
        baseWidth = 1.5 + rng() * 1.4;
      }

      const height = baseHeight * tuft.vigor * nearHeroClearance;
      const width = baseWidth * (0.72 + Math.min(1, height / 70) * 0.35);

      // Blades fan naturally outward from their tuft center and droop organically!
      const fanLean = clamp(offset / Math.max(4, tuft.spread), -1, 1) * (0.34 + rng() * 0.38);
      const heroPart = distFromMushroom < 46 ? Math.sign(x || 1) * 0.22 * (1 - distFromMushroom / 46) : 0;
      const baseLean = clamp(fanLean + heroPart + (rng() - 0.5) * 0.26, -0.82, 0.82);

      // Mix of lush deep emerald, olive meadow, and occasional sun-cured dry golden straw blades
      const isDryStraw = rng() < 0.14;
      const hueShift = isDryStraw ? 0.95 + rng() * 0.45 : (rng() - 0.5) * 0.95;

      this.blades.push({
        x,
        y: y + (layer === 1 ? 1.6 : -0.6),
        height,
        width,
        baseLean,
        angle: baseLean,
        angVel: 0,
        stiffness: 15 + rng() * 16,
        damping: 3.1 + rng() * 1.9,
        hueShift,
        shade: 0.52 + rng() * 0.62,
        layer,
        phase: rng() * Math.PI * 2,
      });
    }
  }

  update(
    dt: number,
    timeSec: number,
    windSpeedMs: number,
    rainIntensity: number,
    cursorWorldX: number,
    cursorWorldY: number,
    cursorVelX: number,
    cursorVelY: number,
    cursorActive: boolean,
  ): void {
    const stepDt = Math.min(dt, 0.033);
    const windStrength = clamp(windSpeedMs * 0.055, 0.04, 0.52);
    const cursorSpeed = Math.hypot(cursorVelX, cursorVelY);

    for (let i = 0; i < this.blades.length; i++) {
      const b = this.blades[i]!;

      const gust1 = Math.sin(timeSec * 1.35 + b.x * 0.018 + b.phase);
      const gust2 = Math.sin(timeSec * 2.9 - b.x * 0.041 + b.phase * 1.7) * 0.45;
      const rainTremble =
        rainIntensity > 0.05
          ? Math.sin(timeSec * 14 + b.phase * 9) * clamp(rainIntensity * 0.02, 0, 0.07)
          : 0;
      const windTarget = b.baseLean + (gust1 + gust2) * windStrength + rainTremble;

      let externalTorque = 0;
      if (cursorActive) {
        const midX = b.x + Math.sin(b.angle) * b.height * 0.55;
        const midY = b.y - Math.cos(b.angle) * b.height * 0.55;
        const dx = midX - cursorWorldX;
        const dy = midY - cursorWorldY;
        const dist = Math.hypot(dx, dy);
        const reach = 42 + b.height * 0.35;

        if (dist < reach) {
          const influence = Math.pow(1 - dist / reach, 1.65);
          const partDir = dx === 0 ? (b.x >= 0 ? 1 : -1) : Math.sign(dx);
          const partForce = partDir * influence * 16.0;
          const sweepForce =
            clamp(cursorVelX * 0.055, -24, 24) *
            influence *
            (0.45 + Math.min(1, cursorSpeed / 120));
          const downPress = cursorVelY > 0 ? partDir * clamp(cursorVelY * 0.02, 0, 7) * influence : 0;
          externalTorque = partForce + sweepForce + downPress;
        }
      }

      const acc = (windTarget - b.angle) * b.stiffness - b.angVel * b.damping + externalTorque;
      b.angVel += acc * stepDt;
      b.angle += b.angVel * stepDt;
      b.angle = clamp(b.angle, -1.32, 1.32);
    }
  }
}
