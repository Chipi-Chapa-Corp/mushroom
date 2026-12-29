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
  wetness: number; // 0..1 accumulated rain/dew moisture on this blade
}

export interface GrassInteractionResult {
  rustleEnergy: number;
  disturbedTips: Array<{ x: number; y: number; vx: number; vy: number }>;
}

export class MeadowGrass {
  readonly blades: GrassBlade[] = [];

  constructor(seed: number) {
    const rng = mulberry32(seed + 424242);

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
        if (rng() < 0.72) layer = 0;
      }

      const nearHeroClearance = distFromMushroom < 40 ? 0.36 + (distFromMushroom / 40) * 0.64 : 1.0;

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

      const fanLean = clamp(offset / Math.max(4, tuft.spread), -1, 1) * (0.34 + rng() * 0.38);
      const heroPart = distFromMushroom < 46 ? Math.sign(x || 1) * 0.22 * (1 - distFromMushroom / 46) : 0;
      const baseLean = clamp(fanLean + heroPart + (rng() - 0.5) * 0.26, -0.82, 0.82);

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
        damping: 2.7 + rng() * 1.6,
        hueShift,
        shade: 0.52 + rng() * 0.62,
        layer,
        phase: rng() * Math.PI * 2,
        wetness: rng() * 0.35,
      });
    }

    // Sort by x so neighboring blade elastic wave coupling is O(N)
    this.blades.sort((a, b) => a.x - b.x);
  }

  update(
    dt: number,
    timeSec: number,
    windSpeedMs: number,
    rainIntensity: number,
    humidity: number,
    cursorWorldX: number,
    cursorWorldY: number,
    cursorVelX: number,
    cursorVelY: number,
    cursorActive: boolean,
  ): GrassInteractionResult {
    const stepDt = Math.min(dt, 0.033);
    const windStrength = clamp(windSpeedMs * 0.055, 0.04, 0.52);
    const cursorSpeed = Math.hypot(cursorVelX, cursorVelY);
    const accumRate =
      rainIntensity > 0.02
        ? 0.022 * clamp(rainIntensity, 0.3, 6)
        : humidity > 0.82
          ? 0.003 * (humidity - 0.8) * 5
          : -0.004;

    let rustleAccum = 0;
    const disturbedTips: Array<{ x: number; y: number; vx: number; vy: number }> = [];

    for (let i = 0; i < this.blades.length; i++) {
      const b = this.blades[i]!;
      b.wetness = clamp(b.wetness + accumRate * stepDt * (0.7 + 0.6 * ((i * 37) % 10) / 10), 0, 1);

      const gust1 = Math.sin(timeSec * 1.35 + b.x * 0.018 + b.phase);
      const gust2 = Math.sin(timeSec * 2.9 - b.x * 0.041 + b.phase * 1.7) * 0.45;
      const rainTremble =
        rainIntensity > 0.05
          ? Math.sin(timeSec * 14 + b.phase * 9) * clamp(rainIntensity * 0.02, 0, 0.07)
          : 0;
      const windTarget = b.baseLean + (gust1 + gust2) * windStrength + rainTremble;

      // Neighboring blade elastic ripple coupling (when one blade bends hard, nearby blades lean with it!)
      let neighborPull = 0;
      if (i > 0) {
        const left = this.blades[i - 1]!;
        if (b.x - left.x < 10) neighborPull += (left.angle - left.baseLean) * 2.6;
      }
      if (i < this.blades.length - 1) {
        const right = this.blades[i + 1]!;
        if (right.x - b.x < 10) neighborPull += (right.angle - right.baseLean) * 2.6;
      }

      let externalTorque = 0;
      if (cursorActive) {
        const tipX = b.x + Math.sin(b.angle) * b.height;
        const tipY = b.y - Math.cos(b.angle) * b.height;
        const midX = b.x + Math.sin(b.angle) * b.height * 0.55;
        const midY = b.y - Math.cos(b.angle) * b.height * 0.55;
        const dx = midX - cursorWorldX;
        const dy = midY - cursorWorldY;
        const dist = Math.hypot(dx, dy);
        const reach = 56 + b.height * 0.48;

        if (dist < reach) {
          const influence = Math.pow(1 - dist / reach, 1.55);
          const partDir = dx === 0 ? (b.x >= 0 ? 1 : -1) : Math.sign(dx);
          const partForce = partDir * influence * 24.0;
          const sweepForce =
            clamp(cursorVelX * 0.085, -36, 36) *
            influence *
            (0.5 + Math.min(1.2, cursorSpeed / 100));
          const downPress =
            cursorVelY > 0 ? partDir * clamp(cursorVelY * 0.03, 0, 11) * influence : 0;
          externalTorque = partForce + sweepForce + downPress;

          const energy = influence * (0.25 + clamp(cursorSpeed / 220, 0, 1.4));
          rustleAccum += energy;

          // Flick a real droplet ONLY when this blade has genuinely accumulated moisture!
          if (b.wetness >= 0.68 && cursorSpeed > 110 && influence > 0.42 && disturbedTips.length < 3) {
            b.wetness = 0.04;
            disturbedTips.push({
              x: tipX,
              y: tipY,
              vx: clamp(cursorVelX * 0.22, -65, 65) + (Math.random() - 0.5) * 18,
              vy: -(20 + Math.random() * 34),
            });
          }
        }
      }

      const acc =
        (windTarget - b.angle) * b.stiffness -
        b.angVel * b.damping +
        neighborPull +
        externalTorque;
      b.angVel += acc * stepDt;
      b.angle += b.angVel * stepDt;
      b.angle = clamp(b.angle, -1.36, 1.36);
    }

    return {
      rustleEnergy: clamp(rustleAccum / 14, 0, 1),
      disturbedTips,
    };
  }
}
