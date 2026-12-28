import { clamp, fbm2D, mulberry32, ridged2D, smoothstep } from './noise';
import {
  CELL_MM,
  GRID_H,
  GRID_W,
  SoilMaterial,
  WORLD_DEPTH_MM,
  WORLD_HALF_WIDTH_MM,
  WORLD_WIDTH_MM,
  type Rock,
  type RockKind,
  type SoilStats,
} from './types';

export interface MaterialProperties {
  permeability: number;
  retention: number;
  penetrability: number;
  nutrientBase: number;
}

export const MATERIAL_PROPS: Record<SoilMaterial, MaterialProperties> = {
  [SoilMaterial.Air]: { permeability: 1, retention: 0, penetrability: 0, nutrientBase: 0 },
  [SoilMaterial.Humus]: { permeability: 0.92, retention: 0.82, penetrability: 0.98, nutrientBase: 0.92 },
  [SoilMaterial.Loam]: { permeability: 0.68, retention: 0.66, penetrability: 0.88, nutrientBase: 0.68 },
  [SoilMaterial.Sand]: { permeability: 0.96, retention: 0.28, penetrability: 0.94, nutrientBase: 0.22 },
  [SoilMaterial.Clay]: { permeability: 0.26, retention: 0.86, penetrability: 0.42, nutrientBase: 0.48 },
  [SoilMaterial.Sandstone]: { permeability: 0.14, retention: 0.22, penetrability: 0.08, nutrientBase: 0.08 },
  [SoilMaterial.Granite]: { permeability: 0.008, retention: 0.02, penetrability: 0, nutrientBase: 0 },
};

export interface GeologyProfile {
  seed: number;
  surfaceMm: Float32Array;
  materials: Uint8Array;
  rockIdGrid: Int16Array;
  rocks: Rock[];
  stats: SoilStats;
}

export function sampleSurfaceY(xMm: number, seed: number): number {
  const n1 = (fbm2D(xMm * 0.0065 + 4.1, 1.3, seed + 17, 3) - 0.5) * 14;
  const n2 = (fbm2D(xMm * 0.024 - 2.7, 7.9, seed + 43, 2) - 0.5) * 4.2;
  const mound = Math.exp(-(xMm * xMm) / (95 * 95)) * -4.2;
  return clamp(n1 + n2 + mound, -10, 12);
}

export function rockSdf(rock: Rock, x: number, y: number): number {
  const dx = x - rock.x;
  const dy = y - rock.y;
  const c = Math.cos(-rock.angle);
  const s = Math.sin(-rock.angle);
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;

  const nx = lx / rock.rx;
  const ny = ly / rock.ry;
  const r = Math.hypot(nx, ny);
  const theta = Math.atan2(ny, nx);

  const deform =
    1 +
    rock.lobeA * Math.sin(theta * rock.lobeFreqA + rock.phaseA) +
    rock.lobeB * Math.cos(theta * rock.lobeFreqB + rock.phaseB);

  const avgScale = Math.sqrt(rock.rx * rock.ry);
  return (r - deform) * avgScale;
}

export function rockNormal(rock: Rock, x: number, y: number): { nx: number; ny: number } {
  const eps = 0.6;
  const gx = rockSdf(rock, x + eps, y) - rockSdf(rock, x - eps, y);
  const gy = rockSdf(rock, x, y + eps) - rockSdf(rock, x, y - eps);
  const len = Math.hypot(gx, gy) || 1;
  return { nx: gx / len, ny: gy / len };
}

export function sampleBaseStrata(xMm: number, yMm: number, surfaceY: number, seed: number): SoilMaterial {
  const depth = yMm - surfaceY;
  if (depth < 0) return SoilMaterial.Air;

  const warpX = (fbm2D(xMm * 0.0045, yMm * 0.0045, seed + 101, 3) - 0.5) * 58;
  const warpY = (fbm2D(xMm * 0.0042 + 12, yMm * 0.0038 + 3, seed + 211, 3) - 0.5) * 44;
  const sx = xMm + warpX;
  const sy = depth + warpY;

  const humusThickness = 26 + (fbm2D(xMm * 0.015, 2.5, seed + 307, 3) - 0.5) * 18;
  if (depth < humusThickness) return SoilMaterial.Humus;

  const sandBand1 = Math.exp(-Math.pow((sy - (145 + sx * 0.14)) / 36, 2));
  const sandBand2 = Math.exp(-Math.pow((sy - (440 - sx * 0.18)) / 54, 2));
  const sandPocket = fbm2D(sx * 0.008 + 7.2, sy * 0.0085 + 2.1, seed + 409, 3);
  if (
    depth > 48 &&
    ((sandBand1 > 0.42 && sandPocket > 0.36) ||
      (sandBand2 > 0.4 && sandPocket > 0.34) ||
      (depth > 180 && depth < 760 && sandPocket > 0.71))
  ) {
    return SoilMaterial.Sand;
  }

  const sandstoneVein1 = Math.exp(-Math.pow((sy - (685 + sx * 0.16)) / 34, 2));
  const sandstoneVein2 = Math.exp(-Math.pow((sy - (1040 - sx * 0.11)) / 62, 2));
  const ridge = ridged2D(sx * 0.007, sy * 0.007, seed + 523, 3);
  if (
    (depth > 520 && sandstoneVein1 > 0.54 && ridge > 0.56) ||
    (depth > 860 && sandstoneVein2 > 0.42 && ridge > 0.45) ||
    (depth > 1130 + (fbm2D(xMm * 0.009, 8.4, seed + 617, 3) - 0.5) * 75)
  ) {
    return SoilMaterial.Sandstone;
  }

  const clayStart = 240 + (fbm2D(xMm * 0.006, 5.1, seed + 701, 3) - 0.5) * 90;
  const clayPatch = fbm2D(sx * 0.0075 - 4.3, sy * 0.0065 + 1.8, seed + 809, 3);
  if (depth > clayStart && (depth > 360 || clayPatch > 0.46)) {
    if (sandPocket > 0.64 && depth < 880) return SoilMaterial.Sand;
    return SoilMaterial.Clay;
  }

  return SoilMaterial.Loam;
}

function generateRocks(seed: number): Rock[] {
  const rng = mulberry32(seed + 9973);
  const rocks: Rock[] = [];

  const tiers: Array<{
    count: number;
    minDepth: number;
    maxDepth: number;
    minR: number;
    maxR: number;
    kinds: RockKind[];
  }> = [
    { count: 8, minDepth: 115, maxDepth: 1160, minR: 26, maxR: 46, kinds: ['granite', 'sandstone', 'slate'] },
    { count: 19, minDepth: 55, maxDepth: 1180, minR: 13, maxR: 25, kinds: ['granite', 'sandstone', 'quartz', 'slate'] },
    { count: 38, minDepth: 22, maxDepth: 1200, minR: 5.5, maxR: 12.5, kinds: ['quartz', 'granite', 'sandstone', 'slate'] },
  ];

  let nextId = 1;

  for (const tier of tiers) {
    let placed = 0;
    let attempts = 0;
    while (placed < tier.count && attempts < tier.count * 24) {
      attempts++;
      const rx = tier.minR + rng() * (tier.maxR - tier.minR);
      const aspect = 0.58 + rng() * 0.42;
      const ry = rx * aspect;
      const x = -WORLD_HALF_WIDTH_MM + 24 + rng() * (WORLD_WIDTH_MM - 48);
      const y = tier.minDepth + rng() * (tier.maxDepth - tier.minDepth);

      // Keep the immediate inoculation pocket below the mushroom stem open for initial root emergence
      if (Math.hypot(x, y - 28) < rx + 34) continue;

      let overlaps = false;
      for (const other of rocks) {
        const minSep = Math.max(rx, ry) + Math.max(other.rx, other.ry) + 8;
        if (Math.hypot(x - other.x, y - other.y) < minSep) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;

      const kind = tier.kinds[Math.floor(rng() * tier.kinds.length)]!;
      const hardness = kind === 'sandstone' ? 0.65 : kind === 'slate' ? 0.86 : 1.0;

      rocks.push({
        id: nextId++,
        x,
        y,
        rx,
        ry,
        angle: (rng() - 0.5) * 1.15,
        kind,
        seed: Math.floor(rng() * 100000),
        lobeA: 0.03 + rng() * 0.055,
        lobeB: 0.02 + rng() * 0.04,
        lobeFreqA: 3 + Math.floor(rng() * 2),
        lobeFreqB: 5 + Math.floor(rng() * 3),
        phaseA: rng() * Math.PI * 2,
        phaseB: rng() * Math.PI * 2,
        hardness,
      });
      placed++;
    }
  }

  return rocks;
}

export function generateGeology(seed: number): GeologyProfile {
  const surfaceMm = new Float32Array(GRID_W);
  for (let gx = 0; gx < GRID_W; gx++) {
    const xMm = -WORLD_HALF_WIDTH_MM + (gx + 0.5) * CELL_MM;
    surfaceMm[gx] = sampleSurfaceY(xMm, seed);
  }

  const rocks = generateRocks(seed);
  const materials = new Uint8Array(GRID_W * GRID_H);
  const rockIdGrid = new Int16Array(GRID_W * GRID_H);

  const counts = new Uint32Array(7);
  let totalSoilCells = 0;

  for (let gy = 0; gy < GRID_H; gy++) {
    const yMm = (gy + 0.5) * CELL_MM;
    for (let gx = 0; gx < GRID_W; gx++) {
      const idx = gy * GRID_W + gx;
      const xMm = -WORLD_HALF_WIDTH_MM + (gx + 0.5) * CELL_MM;
      const surf = surfaceMm[gx]!;

      let mat = sampleBaseStrata(xMm, yMm, surf, seed);
      let hitRockId = 0;

      if (mat !== SoilMaterial.Air) {
        for (let r = 0; r < rocks.length; r++) {
          const rock = rocks[r]!;
          const maxR = Math.max(rock.rx, rock.ry) * 1.3;
          if (Math.abs(xMm - rock.x) > maxR || Math.abs(yMm - rock.y) > maxR) continue;
          if (rockSdf(rock, xMm, yMm) <= 0) {
            hitRockId = rock.id;
            mat = rock.kind === 'sandstone' ? SoilMaterial.Sandstone : SoilMaterial.Granite;
            break;
          }
        }
      }

      materials[idx] = mat;
      rockIdGrid[idx] = hitRockId;
      if (mat !== SoilMaterial.Air) {
        counts[mat] = (counts[mat] ?? 0) + 1;
        totalSoilCells++;
      }
    }
  }

  const norm = totalSoilCells > 0 ? 100 / totalSoilCells : 0;
  const stats: SoilStats = {
    humusPct: (counts[SoilMaterial.Humus] ?? 0) * norm,
    loamPct: (counts[SoilMaterial.Loam] ?? 0) * norm,
    sandPct: (counts[SoilMaterial.Sand] ?? 0) * norm,
    clayPct: (counts[SoilMaterial.Clay] ?? 0) * norm,
    sandstonePct: (counts[SoilMaterial.Sandstone] ?? 0) * norm,
    granitePct: (counts[SoilMaterial.Granite] ?? 0) * norm,
    rockCount: rocks.length,
  };

  return { seed, surfaceMm, materials, rockIdGrid, rocks, stats };
}

export function worldToGrid(xMm: number, yMm: number): { gx: number; gy: number; idx: number } | null {
  const gx = Math.floor((xMm + WORLD_HALF_WIDTH_MM) / CELL_MM);
  const gy = Math.floor(yMm / CELL_MM);
  if (gx < 0 || gx >= GRID_W || gy < 0 || gy >= GRID_H) return null;
  return { gx, gy, idx: gy * GRID_W + gx };
}

export function gridToWorld(gx: number, gy: number): { x: number; y: number } {
  return {
    x: -WORLD_HALF_WIDTH_MM + (gx + 0.5) * CELL_MM,
    y: (gy + 0.5) * CELL_MM,
  };
}

export function queryRockCollision(
  geology: GeologyProfile,
  xMm: number,
  yMm: number,
  paddingMm = 0,
): { hit: boolean; dist: number; rock: Rock | null } {
  let minDist = Infinity;
  let nearest: Rock | null = null;
  for (let i = 0; i < geology.rocks.length; i++) {
    const rock = geology.rocks[i]!;
    const bound = Math.max(rock.rx, rock.ry) * 1.35 + paddingMm + 8;
    if (Math.abs(xMm - rock.x) > bound || Math.abs(yMm - rock.y) > bound) continue;
    const d = rockSdf(rock, xMm, yMm) - paddingMm;
    if (d < minDist) {
      minDist = d;
      nearest = rock;
    }
  }
  return { hit: minDist <= 0, dist: minDist, rock: nearest };
}

export function initialMoistureForCell(
  mat: SoilMaterial,
  xMm: number,
  yMm: number,
  seed: number,
): number {
  if (mat === SoilMaterial.Air || mat === SoilMaterial.Granite) return 0;
  const depthFrac = clamp(yMm / WORLD_DEPTH_MM, 0, 1);
  const pocket = fbm2D(xMm * 0.008 + 3.4, yMm * 0.007 - 1.9, seed + 1337, 3);
  const baseByMat =
    mat === SoilMaterial.Humus
      ? 0.44
      : mat === SoilMaterial.Loam
        ? 0.46
        : mat === SoilMaterial.Sand
          ? 0.24
          : mat === SoilMaterial.Clay
            ? 0.56
            : 0.16;
  const groundwater = smoothstep(0.65, 1.0, depthFrac) * 0.24;
  return clamp(baseByMat + (pocket - 0.5) * 0.18 + groundwater, 0.05, 0.86);
}
