import {
  rockNormal,
  rockSdf,
  sampleBaseStrata,
  sampleSurfaceY,
  type GeologyProfile,
} from '../../shared/geology';
import { clamp } from '../../shared/noise';
import {
  SoilMaterial,
  WORLD_DEPTH_MM,
  WORLD_HALF_WIDTH_MM,
  WORLD_WIDTH_MM,
  type Rock,
} from '../../shared/types';

export const BAKE_W = 512;
export const BAKE_H = 1024;
export const SURFACE_LUT_W = 512;
const SDF_RANGE_MM = 24;

export interface BakedGeologyTextures {
  geoRgba: Uint8Array;
  rockNormRgba: Uint8Array;
  surfaceRgba: Uint8Array;
}

export function bakeGeologyTextures(geology: GeologyProfile): BakedGeologyTextures {
  const geoRgba = new Uint8Array(BAKE_W * BAKE_H * 4);
  const rockNormRgba = new Uint8Array(BAKE_W * BAKE_H * 4);
  const surfaceRgba = new Uint8Array(SURFACE_LUT_W * 4);

  const surfaceLut = new Float32Array(BAKE_W);
  for (let x = 0; x < BAKE_W; x++) {
    const xMm = -WORLD_HALF_WIDTH_MM + ((x + 0.5) / BAKE_W) * WORLD_WIDTH_MM;
    const sy = sampleSurfaceY(xMm, geology.seed);
    surfaceLut[x] = sy;
    // Encode surfaceY in [-16..+16] mm into RG16 precision
    const norm = clamp((sy + 16) / 32, 0, 1);
    const q = Math.round(norm * 65535);
    surfaceRgba[x * 4] = (q >> 8) & 0xff;
    surfaceRgba[x * 4 + 1] = q & 0xff;
    surfaceRgba[x * 4 + 2] = 0;
    surfaceRgba[x * 4 + 3] = 255;
  }

  // Spatial acceleration buckets for fast rock SDF baking
  const tileCols = 16;
  const tileRows = 32;
  const buckets: Rock[][] = Array.from({ length: tileCols * tileRows }, () => []);
  const tileW = WORLD_WIDTH_MM / tileCols;
  const tileH = WORLD_DEPTH_MM / tileRows;

  for (const rock of geology.rocks) {
    const pad = Math.max(rock.rx, rock.ry) * 1.35 + SDF_RANGE_MM;
    const minC = clamp(Math.floor((rock.x - pad + WORLD_HALF_WIDTH_MM) / tileW), 0, tileCols - 1);
    const maxC = clamp(Math.floor((rock.x + pad + WORLD_HALF_WIDTH_MM) / tileW), 0, tileCols - 1);
    const minR = clamp(Math.floor((rock.y - pad) / tileH), 0, tileRows - 1);
    const maxR = clamp(Math.floor((rock.y + pad) / tileH), 0, tileRows - 1);
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        buckets[r * tileCols + c]!.push(rock);
      }
    }
  }

  const kindCode = (k: Rock['kind']): number =>
    k === 'granite' ? 0 : k === 'sandstone' ? 1 : k === 'quartz' ? 2 : 3;

  for (let py = 0; py < BAKE_H; py++) {
    const yMm = ((py + 0.5) / BAKE_H) * WORLD_DEPTH_MM;
    const tr = clamp(Math.floor(yMm / tileH), 0, tileRows - 1);

    for (let px = 0; px < BAKE_W; px++) {
      const xMm = -WORLD_HALF_WIDTH_MM + ((px + 0.5) / BAKE_W) * WORLD_WIDTH_MM;
      const surfY = surfaceLut[px]!;
      const tc = clamp(Math.floor((xMm + WORLD_HALF_WIDTH_MM) / tileW), 0, tileCols - 1);
      const list = buckets[tr * tileCols + tc]!;

      const mat = sampleBaseStrata(xMm, yMm, surfY, geology.seed);

      let minSdf = SDF_RANGE_MM;
      let hitRock: Rock | null = null;
      for (let i = 0; i < list.length; i++) {
        const rock = list[i]!;
        const d = rockSdf(rock, xMm, yMm);
        if (d < minSdf) {
          minSdf = d;
          hitRock = rock;
        }
      }

      const off = (py * BAKE_W + px) * 4;
      const sdfEncoded = clamp(0.5 + minSdf / (SDF_RANGE_MM * 2), 0, 1);

      let rockMeta = 0;
      let rockHash = 0;
      let nx = 0;
      let ny = -1;
      let rockCrest = 0;

      if (hitRock && minSdf < SDF_RANGE_MM * 0.9) {
        rockMeta = kindCode(hitRock.kind) / 3;
        rockHash = ((hitRock.seed * 0.000137) % 1 + 1) % 1;
        if (minSdf < 6) {
          const n = rockNormal(hitRock, xMm, yMm);
          nx = n.nx;
          ny = n.ny;
          const avgR = Math.sqrt(hitRock.rx * hitRock.ry);
          rockCrest = clamp(-minSdf / Math.max(4, avgR), 0, 1);
        }
      }

      geoRgba[off] = Math.round((mat / 6) * 255);
      geoRgba[off + 1] = Math.round(sdfEncoded * 255);
      geoRgba[off + 2] = Math.round(rockMeta * 255);
      geoRgba[off + 3] = Math.round(rockHash * 255);

      rockNormRgba[off] = Math.round((nx * 0.5 + 0.5) * 255);
      rockNormRgba[off + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      rockNormRgba[off + 2] = Math.round(rockCrest * 255);
      rockNormRgba[off + 3] = mat === SoilMaterial.Air ? 0 : 255;
    }
  }

  return { geoRgba, rockNormRgba, surfaceRgba };
}
