import { computePragueAstronomy } from './astronomy';
import {
  generateGeology,
  gridToWorld,
  initialMoistureForCell,
  MATERIAL_PROPS,
  queryRockCollision,
  rockNormal,
  sampleSurfaceY,
  worldToGrid,
  type GeologyProfile,
} from './geology';
import { clamp, lerp, mulberry32, smoothstep } from './noise';
import {
  CELL_MM,
  GRID_H,
  GRID_W,
  SoilMaterial,
  WORLD_DEPTH_MM,
  WORLD_HALF_WIDTH_MM,
  type CapDroplet,
  type CzechWeather,
  type MushroomBody,
  type MushroomStage,
  type MyceliumNode,
  type SerializedWorldState,
  type WorldState,
  type Worm,
} from './types';

export const WORLD_VERSION = 1;
export const DEFAULT_WORLD_SEED = 20261228;
const MAX_MYCELIUM_NODES = 2400;
const MAX_ACTIVE_TIPS = 140;
const MAX_CAP_DROPLETS = 24;
const FULL_GROWTH_SECONDS = 5.0 * 86400;

const PERM_LUT = new Float32Array([1, 0.92, 0.68, 0.96, 0.26, 0.14, 0.008]);
const RET_LUT = new Float32Array([0, 0.82, 0.66, 0.28, 0.86, 0.22, 0.02]);

export function createDefaultWeather(nowMs: number): CzechWeather {
  return {
    fetchedAtMs: nowMs,
    raining: false,
    rainIntensityMmH: 0,
    rainingStations: [],
    totalStationsPolled: 16,
    cloudCover: 0.42,
    temperatureC: 7.2,
    humidity: 0.76,
    windSpeedMs: 2.4,
    windDirDeg: 245,
    source: 'fallback',
  };
}

function createInitialMushroom(): MushroomBody {
  return {
    ageSec: 0,
    stage: 'inoculation',
    growthProgress: 0,
    heightMm: 0,
    capRadiusMm: 0,
    capOpenness: 0,
    stipeRadiusMm: 0,
    stipeCurve: 0.08,
    veilTear: 0,
    gillExposure: 0,
    waterReserveMl: 1.4,
    maxWaterReserveMl: 48,
    totalWaterConsumedMl: 0,
    waterUptakeRateMlPerHour: 0,
    transpirationRateMlPerHour: 0,
    turgorMpa: 0.42,
    biomassFreshG: 0.02,
    biomassDryG: 0.002,
    sporeMaturity: 0,
    droplets: [],
    shakeCount: 0,
    lastShakeAtMs: 0,
  };
}

export function createInitialWorld(
  seed = DEFAULT_WORLD_SEED,
  nowMs = Date.now(),
): { state: WorldState; geology: GeologyProfile } {
  const geology = generateGeology(seed);
  const cellCount = GRID_W * GRID_H;
  const moisture = new Float32Array(cellCount);
  const fertilizer = new Float32Array(cellCount);
  const burrow = new Float32Array(cellCount);
  const rootDepletion = new Float32Array(cellCount);

  for (let gy = 0; gy < GRID_H; gy++) {
    for (let gx = 0; gx < GRID_W; gx++) {
      const idx = gy * GRID_W + gx;
      const mat = geology.materials[idx] as SoilMaterial;
      const { x, y } = gridToWorld(gx, gy);
      moisture[idx] = initialMoistureForCell(mat, x, y, seed);
      fertilizer[idx] = mat === SoilMaterial.Humus ? 0.28 : mat === SoilMaterial.Loam ? 0.1 : 0;
    }
  }

  const surfY = sampleSurfaceY(0, seed);
  const originY = surfY + 7.5;
  const nodes: MyceliumNode[] = [
    {
      id: 1,
      parentId: -1,
      x: 0,
      y: originY,
      dirX: 0,
      dirY: 1,
      radius: 0.85,
      branchOrder: 0,
      alive: true,
      severedAtSec: -1,
      decayProgress: 0,
      isTip: false,
      ageSec: 0,
      waterFlow: 0,
      localMoisture: 0.5,
      nutrientBoost: 0.25,
      lengthFromParent: 0,
      cumulativeLength: 0,
      growthAccMm: 0,
      stalledTicks: 0,
    },
  ];

  // 4 microscopic initial germination pioneer hyphae radiating beneath the humus (invisible above ground)
  const initAngles = [Math.PI * 0.34, Math.PI * 0.46, Math.PI * 0.56, Math.PI * 0.68];
  let nextNodeId = 2;
  for (let i = 0; i < initAngles.length; i++) {
    const ang = initAngles[i]!;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const len = 2.6 + (i % 2) * 0.9;
    nodes.push({
      id: nextNodeId++,
      parentId: 1,
      x: dx * len,
      y: originY + dy * len,
      dirX: dx,
      dirY: dy,
      radius: 0.34,
      branchOrder: 0,
      alive: true,
      severedAtSec: -1,
      decayProgress: 0,
      isTip: true,
      ageSec: 0,
      waterFlow: 0,
      localMoisture: 0.48,
      nutrientBoost: 0.22,
      lengthFromParent: len,
      cumulativeLength: len,
      growthAccMm: 0,
      stalledTicks: 0,
    });
  }

  const state: WorldState = {
    version: WORLD_VERSION,
    seed,
    createdAtMs: nowMs,
    simTimeSec: 0,
    lastTickAtMs: nowMs,
    nextNodeId,
    nextWormId: 1,
    nextDropletId: 1,
    moisture,
    fertilizer,
    burrow,
    rootDepletion,
    nodes,
    worms: [],
    mushroom: createInitialMushroom(),
    weather: createDefaultWeather(nowMs),
    counters: {
      totalWormVisits: 0,
      totalRootsSevered: 0,
      totalRootsComposted: 0,
      totalTunnelCarvedMm: 0,
      totalFertilizerGeneratedMg: 0,
      totalRainReceivedMm: 0,
      lastRainAtMs: 0,
    },
  };

  return { state, geology };
}

function sampleGrid(arr: Float32Array, xMm: number, yMm: number): number {
  const cell = worldToGrid(xMm, yMm);
  if (!cell) return 0;
  return arr[cell.idx]!;
}

function stepHydrology(
  state: WorldState,
  geology: GeologyProfile,
  dtSec: number,
  nowMs: number,
  rng: () => number,
): void {
  const { moisture, burrow, rootDepletion, weather } = state;
  const { materials, surfaceMm } = geology;

  const astro = computePragueAstronomy(nowMs);
  const isRaining = weather.raining && weather.rainIntensityMmH > 0.01;

  // 1. Rain infiltration at surface cells
  if (isRaining) {
    const rainMm = (weather.rainIntensityMmH / 3600) * dtSec;
    state.counters.totalRainReceivedMm += rainMm;
    state.counters.lastRainAtMs = nowMs;

    // Visible wet-front recharge rate scaled so a real Czech shower visibly soaks topsoil over minutes
    const surfaceAdd = clamp(rainMm * 0.55 + dtSec * 0.0042 * clamp(weather.rainIntensityMmH, 0.2, 10), 0, 0.16);
    for (let gx = 0; gx < GRID_W; gx++) {
      const surfRow = clamp(Math.floor(surfaceMm[gx]! / CELL_MM) + 1, 0, GRID_H - 1);
      const idx = surfRow * GRID_W + gx;
      const mat = materials[idx] as SoilMaterial;
      if (mat !== SoilMaterial.Air && mat !== SoilMaterial.Granite) {
        const jitter = 0.85 + rng() * 0.3;
        moisture[idx] = clamp(moisture[idx]! + surfaceAdd * jitter, 0, 0.99);
      }
    }
  } else {
    // Gentle daytime surface evaporation modulated by sunlight, temperature, wind, humidity
    const evapBase =
      (0.000018 + astro.daylight * 0.000038) *
      clamp(1.05 - weather.humidity, 0.08, 0.9) *
      (1 + weather.windSpeedMs * 0.08) *
      dtSec;
    for (let gx = 0; gx < GRID_W; gx++) {
      const surfRow = clamp(Math.floor(surfaceMm[gx]! / CELL_MM) + 1, 0, GRID_H - 2);
      for (let off = 0; off < 3; off++) {
        const idx = (surfRow + off) * GRID_W + gx;
        const mat = materials[idx] as SoilMaterial;
        if (mat !== SoilMaterial.Air && mat !== SoilMaterial.Granite) {
          const factor = off === 0 ? 1 : off === 1 ? 0.45 : 0.15;
          moisture[idx] = Math.max(0.06, moisture[idx]! - evapBase * factor);
        }
      }
    }
  }

  // 2. Vertical gravity percolation + lateral capillary redistribution (including pooling over rocks!)
  const hydroSubSteps = dtSec > 180 ? 2 : 1;
  const subDt = dtSec / hydroSubSteps;
  const gravRate = clamp(subDt * 0.0085, 0, 0.28);
  const latRate = clamp(subDt * 0.0042, 0, 0.14);

  for (let step = 0; step < hydroSubSteps; step++) {
    for (let gy = GRID_H - 2; gy >= 0; gy--) {
      const rowOffset = gy * GRID_W;
      const belowOffset = (gy + 1) * GRID_W;
      for (let gx = 0; gx < GRID_W; gx++) {
        const idx = rowOffset + gx;
        const mat = materials[idx]!;
        if (mat === SoilMaterial.Air || mat === SoilMaterial.Granite) continue;

        const m = moisture[idx]!;
        if (m <= 0.04) continue;

        const perm = PERM_LUT[mat]!;
        const ret = RET_LUT[mat]!;
        const belowIdx = belowOffset + gx;
        const belowMat = materials[belowIdx]!;

        if (belowMat !== SoilMaterial.Air && belowMat !== SoilMaterial.Granite) {
          const belowPerm = PERM_LUT[belowMat]!;
          const mBelow = moisture[belowIdx]!;
          const effPerm = (perm < belowPerm ? perm : belowPerm) * (1 + burrow[idx]! * 0.65);
          const fieldCap = ret * 0.56;
          const excess = m > fieldCap ? m - fieldCap : 0;
          const gradient = m > mBelow ? m - mBelow : 0;
          const rawFlow = (excess * 0.85 + gradient * 0.42) * effPerm * gravRate;
          const capSpace = (0.99 - mBelow) * 0.5;
          const flow = Math.min(rawFlow, capSpace > 0 ? capSpace : 0, m * 0.35);
          if (flow > 0.00001) {
            moisture[idx] = m - flow;
            moisture[belowIdx] = mBelow + flow;
          }
        } else if (belowMat === SoilMaterial.Granite && m > 0.25) {
          const spill = (m - 0.22) * perm * latRate * 2.2;
          let transferred = 0;
          if (gx > 0 && materials[idx - 1]! !== SoilMaterial.Granite) {
            const lm = moisture[idx - 1]!;
            const diff = m - lm;
            if (diff > 0) {
              const f = Math.min(spill * 0.5, diff * 0.35, Math.max(0, 0.98 - lm));
              moisture[idx - 1] = lm + f;
              transferred += f;
            }
          }
          if (gx < GRID_W - 1 && materials[idx + 1]! !== SoilMaterial.Granite) {
            const rm = moisture[idx + 1]!;
            const diff = m - rm;
            if (diff > 0) {
              const f = Math.min(spill * 0.5, diff * 0.35, Math.max(0, 0.98 - rm));
              moisture[idx + 1] = rm + f;
              transferred += f;
            }
          }
          moisture[idx] = m - transferred;
        }

        if (gx < GRID_W - 1) {
          const rightIdx = idx + 1;
          const rMat = materials[rightIdx]!;
          if (rMat !== SoilMaterial.Air && rMat !== SoilMaterial.Granite) {
            const mCur = moisture[idx]!;
            const mRight = moisture[rightIdx]!;
            const diff = mCur - mRight;
            if (diff > 0.008 || diff < -0.008) {
              const rPerm = PERM_LUT[rMat]!;
              const eff = perm < rPerm ? perm : rPerm;
              const f = diff * eff * latRate * 0.38;
              moisture[idx] = clamp(mCur - f, 0, 0.99);
              moisture[rightIdx] = clamp(mRight + f, 0, 0.99);
            }
          }
        }
      }
    }

    const bottomRow = (GRID_H - 1) * GRID_W;
    const gwLerp = clamp(subDt * 0.00035, 0, 0.1);
    for (let gx = 0; gx < GRID_W; gx++) {
      const idx = bottomRow + gx;
      const mat = materials[idx]!;
      if (mat !== SoilMaterial.Air && mat !== SoilMaterial.Granite) {
        moisture[idx] = moisture[idx]! + (0.72 - moisture[idx]!) * gwLerp;
      }
    }
  }

  // 3. Burrow natural collapse / backfilling (faster during rain & wet soil!)
  const collapseBase = (isRaining ? 0.00042 : 0.00012) * dtSec;
  const depletionFade = clamp(dtSec * 0.0004, 0, 0.2);
  for (let i = 0; i < burrow.length; i++) {
    if (burrow[i]! > 0.001) {
      const mFactor = 0.6 + moisture[i]! * 1.4;
      burrow[i] = Math.max(0, burrow[i]! - collapseBase * mFactor);
    }
    if (rootDepletion[i]! > 0.001) {
      rootDepletion[i] = Math.max(0, rootDepletion[i]! - depletionFade);
    }
  }
}

function stepWaterUptakeAndTransport(
  state: WorldState,
  geology: GeologyProfile,
  dtSec: number,
): void {
  const { nodes, moisture, fertilizer, rootDepletion, mushroom } = state;
  const nodeById = new Map<number, MyceliumNode>();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    n.waterFlow = 0;
    nodeById.set(n.id, n);
  }

  const dtHours = dtSec / 3600;
  const reserveDeficit = clamp(
    (mushroom.maxWaterReserveMl - mushroom.waterReserveMl) / mushroom.maxWaterReserveMl,
    0.15,
    1.0,
  );
  // Active fruiting body demands significantly more water for hydraulic expansion
  const demandMultiplier = 0.35 + reserveDeficit * 0.9 + (mushroom.growthProgress > 0.12 && mushroom.growthProgress < 0.95 ? 0.55 : 0.15);

  let totalUptakeMl = 0;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (!node.alive) continue;

    const center = worldToGrid(node.x, node.y);
    if (!center) continue;

    // Sample & absorb from a local rhizosphere absorption zone (3x3 cell neighborhood = ~12mm diameter)
    let localMSum = 0;
    let localFSum = 0;
    let validCount = 0;
    let nodeAbsorbedMl = 0;

    // Fine hyphae (higher branchOrder) & tips have highest specific water uptake per unit mass
    const uptakeCapacityPerHour =
      (0.0042 + node.lengthFromParent * 0.0018) *
      (node.isTip ? 1.5 : 1.0) *
      demandMultiplier;

    for (let dy = -1; dy <= 1; dy++) {
      const gy = center.gy + dy;
      if (gy < 0 || gy >= GRID_H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const gx = center.gx + dx;
        if (gx < 0 || gx >= GRID_W) continue;
        const idx = gy * GRID_W + gx;
        const mat = geology.materials[idx] as SoilMaterial;
        if (mat === SoilMaterial.Air || mat === SoilMaterial.Granite) continue;

        const m = moisture[idx]!;
        const f = fertilizer[idx]!;
        localMSum += m;
        localFSum += f;
        validCount++;

        const available = Math.max(0, m - 0.12);
        if (available > 0) {
          const weight = dx === 0 && dy === 0 ? 0.36 : 0.08;
          const cellDrawMl = uptakeCapacityPerHour * dtHours * weight * available * (1 + f * 0.4);
          // 1 cell = 4mm x 4mm x ~25mm rhizotron depth = 0.4 mL pore capacity
          const soilMoistureDrop = Math.min(available * 0.25, cellDrawMl / 0.4);
          const actualMl = soilMoistureDrop * 0.4;
          moisture[idx] = Math.max(0.08, m - soilMoistureDrop);
          rootDepletion[idx] = clamp(rootDepletion[idx]! + soilMoistureDrop * 3.5, 0, 1);
          nodeAbsorbedMl += actualMl;
        }
      }
    }

    node.localMoisture = validCount > 0 ? localMSum / validCount : 0;
    node.nutrientBoost = validCount > 0 ? localFSum / validCount : 0;
    totalUptakeMl += nodeAbsorbedMl;

    // Accumulate upward hydraulic flow rate (mL/h) along parent chain to the stipe
    const flowRate = dtHours > 0 ? nodeAbsorbedMl / dtHours : 0;
    if (flowRate > 0) {
      let cur: MyceliumNode | undefined = node;
      let guard = 0;
      while (cur && guard < 400) {
        cur.waterFlow += flowRate;
        if (cur.parentId < 0) break;
        cur = nodeById.get(cur.parentId);
        guard++;
      }
    }
  }

  // Murray's law / vascular cord thickening based on sustained hydraulic transport
  const thickenStep = clamp(dtSec * 0.00003, 0, 0.05);
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (!n.alive) continue;
    const targetRadius = clamp(
      0.18 + Math.pow(Math.max(0, n.waterFlow) * 28, 0.35) * 0.42 + (n.branchOrder === 0 ? 0.14 : 0),
      0.16,
      1.45,
    );
    if (targetRadius > n.radius) {
      n.radius = lerp(n.radius, targetRadius, thickenStep);
    }
  }

  const uptakeRateMlH = dtHours > 0 ? totalUptakeMl / dtHours : 0;
  mushroom.waterUptakeRateMlPerHour = lerp(mushroom.waterUptakeRateMlPerHour, uptakeRateMlH, 0.35);
  mushroom.waterReserveMl = clamp(mushroom.waterReserveMl + totalUptakeMl, 0, mushroom.maxWaterReserveMl);
  mushroom.totalWaterConsumedMl += totalUptakeMl;
}

function stepMyceliumGrowth(
  state: WorldState,
  geology: GeologyProfile,
  dtSec: number,
  rng: () => number,
): void {
  const { nodes, moisture, fertilizer, weather } = state;

  // Forest soil under leaf litter stays buffered from freezing air
  const soilTempC = Math.max(4.5, weather.temperatureC * 0.65 + 4.8);
  const tempFactor = clamp((soilTempC - 1.5) / 14, 0.35, 1.35);

  let activeTipCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.alive) {
      n.ageSec += dtSec;
      if (n.isTip) activeTipCount++;
    }
  }

  // Primary exploratory rhizomorphs push deep boldly (~44 mm/day); finer lateral hyphae fan densely (~16-24 mm/day)
  const baseSpeedMmPerSec = 36.0 / 86400;
  const newNodes: MyceliumNode[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const tip = nodes[i]!;
    if (!tip.alive || !tip.isTip) continue;
    if (nodes.length + newNodes.length >= MAX_MYCELIUM_NODES) break;

    const cell = worldToGrid(tip.x, tip.y);
    if (!cell) {
      tip.isTip = false;
      continue;
    }

    const mat = geology.materials[cell.idx] as SoilMaterial;
    const props = MATERIAL_PROPS[mat];
    const m = tip.localMoisture;
    const f = tip.nutrientBoost;

    // Optimal fungal moisture window: thrives between 0.20 and 0.92
    const moistFactor = smoothstep(0.08, 0.28, m) * (1 - smoothstep(0.95, 1.0, m) * 0.25);
    const nutrientFactor = 1 + f * 0.9 + props.nutrientBase * 0.4;
    const orderFactor = tip.branchOrder === 0 ? 1.55 : tip.branchOrder === 1 ? 0.95 : 0.62;

    const stepDist =
      baseSpeedMmPerSec *
      dtSec *
      tempFactor *
      moistFactor *
      nutrientFactor *
      Math.max(0.14, props.penetrability) *
      orderFactor;

    tip.growthAccMm += stepDist;
    const segmentLen = 4.4 + ((tip.id * 17) % 10) * 0.28;
    if (tip.growthAccMm < segmentLen) continue;
    const carryOver = tip.growthAccMm - segmentLen;
    tip.growthAccMm = 0;

    // Steering forces:
    // 1. Hydrotropism (gradient of soil moisture)
    // 2. Chemotropism (gradient of fertilizer/humus nutrients)
    // 3. Mild positive geotropism (downward bias, weaker for lateral branches)
    // 4. Strong rock-surface tangential wrapping (never enters rocks!)
    const probe = 10;
    const mL = sampleGrid(moisture, tip.x - probe, tip.y);
    const mR = sampleGrid(moisture, tip.x + probe, tip.y);
    const mU = sampleGrid(moisture, tip.x, tip.y - probe);
    const mD = sampleGrid(moisture, tip.x, tip.y + probe);

    const fL = sampleGrid(fertilizer, tip.x - probe, tip.y);
    const fR = sampleGrid(fertilizer, tip.x + probe, tip.y);
    const fU = sampleGrid(fertilizer, tip.x, tip.y - probe);
    const fD = sampleGrid(fertilizer, tip.x, tip.y + probe);

    let gx = (mR - mL) * 2.2 + (fR - fL) * 3.0;
    let gy = (mD - mU) * 2.2 + (fD - fU) * 3.0;

    // Real Agaricus mycelium fans laterally across rich humus while exploratory cords probe deeper
    const depthBelowSurf = tip.y - sampleSurfaceY(tip.x, geology.seed);
    const inHumus = depthBelowSurf < 70;
    const spreadBase = tip.branchOrder === 0 ? (inHumus ? 0.38 : 0.24) : (inHumus ? 0.48 : 0.32);
    const spreadBias = tip.x === 0 ? (rng() - 0.5) * 0.5 : Math.sign(tip.x) * spreadBase;
    const geoBias =
      tip.branchOrder === 0 ? (inHumus ? 0.34 : 0.52) : tip.branchOrder === 1 ? (inHumus ? 0.14 : 0.24) : 0.08;
    gx += spreadBias + (rng() - 0.5) * 0.62;
    gy += geoBias + (rng() - 0.5) * 0.42;

    let dirX = tip.dirX * 0.72 + gx * 0.34;
    let dirY = tip.dirY * 0.72 + gy * 0.34;
    const dLen = Math.hypot(dirX, dirY) || 1;
    dirX /= dLen;
    dirY /= dLen;

    // Prevent climbing into open air above surface
    const surfAtTip = sampleSurfaceY(tip.x, geology.seed);
    if (tip.y - surfAtTip < 12 && dirY < 0.18) {
      dirY = Math.abs(dirY) + 0.25;
      const nl = Math.hypot(dirX, dirY) || 1;
      dirX /= nl;
      dirY /= nl;
    }

    // Keep inside rhizotron horizontal walls with gentle bounce
    if (tip.x < -WORLD_HALF_WIDTH_MM + 18 && dirX < 0) dirX = Math.abs(dirX) * 0.7 + 0.2;
    if (tip.x > WORLD_HALF_WIDTH_MM - 18 && dirX > 0) dirX = -Math.abs(dirX) * 0.7 - 0.2;

    let candX = tip.x + dirX * segmentLen;
    let candY = tip.y + dirY * segmentLen;

    // Geology rock-wrapping check!
    const rockCheck = queryRockCollision(geology, candX, candY, 1.8);
    if (rockCheck.hit || (rockCheck.rock && rockCheck.dist < 4.5)) {
      const rock = rockCheck.rock!;
      const norm = rockNormal(rock, tip.x, tip.y);
      // Two tangent vectors along rock boundary
      const t1x = -norm.ny;
      const t1y = norm.nx;
      const t2x = norm.ny;
      const t2y = -norm.nx;
      // Pick tangent closest to current heading + downward bias
      const score1 = t1x * dirX + t1y * (dirY + 0.35);
      const score2 = t2x * dirX + t2y * (dirY + 0.35);
      const tx = score1 >= score2 ? t1x : t2x;
      const ty = score1 >= score2 ? t1y : t2y;

      dirX = tx * 0.88 + norm.nx * 0.28;
      dirY = ty * 0.88 + norm.ny * 0.28;
      const tl = Math.hypot(dirX, dirY) || 1;
      dirX /= tl;
      dirY /= tl;

      candX = tip.x + dirX * segmentLen;
      candY = tip.y + dirY * segmentLen;

      // Verify deflected point is strictly outside all rocks
      if (queryRockCollision(geology, candX, candY, 1.0).hit) {
        tip.stalledTicks++;
        if (tip.stalledTicks > 10) tip.isTip = false;
        continue;
      }
    }

    const candSurf = sampleSurfaceY(candX, geology.seed);
    if (
      candX <= -WORLD_HALF_WIDTH_MM + 8 ||
      candX >= WORLD_HALF_WIDTH_MM - 8 ||
      candY <= candSurf + 5 ||
      candY >= WORLD_DEPTH_MM - 14
    ) {
      tip.isTip = false;
      continue;
    }

    // Also block penetrating solid sandstone strata deeply unless finding soft fissure
    const candCell = worldToGrid(candX, candY);
    if (!candCell) continue;
    const candMat = geology.materials[candCell.idx] as SoilMaterial;
    if (candMat === SoilMaterial.Granite) {
      tip.stalledTicks++;
      if (tip.stalledTicks > 8) tip.isTip = false;
      continue;
    }
    if (candMat === SoilMaterial.Sandstone && rng() > 0.25) {
      // Deflect horizontally along sandstone bedding plane
      dirX = Math.sign(dirX || (rng() - 0.5)) * 0.92;
      dirY = 0.25;
      candX = clamp(tip.x + dirX * segmentLen, -WORLD_HALF_WIDTH_MM + 10, WORLD_HALF_WIDTH_MM - 10);
      candY = tip.y + dirY * segmentLen;
      if (queryRockCollision(geology, candX, candY, 1.0).hit) continue;
    }

    const actualLen = Math.hypot(candX - tip.x, candY - tip.y);
    tip.isTip = false;
    tip.stalledTicks = 0;

    const childRadius = clamp(tip.radius * 0.96, 0.2, 1.8);
    newNodes.push({
      id: state.nextNodeId++,
      parentId: tip.id,
      x: candX,
      y: candY,
      dirX,
      dirY,
      radius: childRadius,
      branchOrder: tip.branchOrder,
      alive: true,
      severedAtSec: -1,
      decayProgress: 0,
      isTip: true,
      ageSec: 0,
      waterFlow: 0,
      localMoisture: m,
      nutrientBoost: f,
      lengthFromParent: actualLen,
      cumulativeLength: tip.cumulativeLength + actualLen,
      growthAccMm: Math.min(carryOver, segmentLen * 0.8),
      stalledTicks: 0,
    });

    // Organic bifurcation: much richer branching in humus, moist loam, and fertilized zones!
    const branchChance =
      (0.30 + f * 0.45 + (mat === SoilMaterial.Humus ? 0.22 : mat === SoilMaterial.Loam ? 0.12 : 0)) *
      (tip.branchOrder < 3 ? 1 : 0.28) *
      (activeTipCount < MAX_ACTIVE_TIPS ? 1 : 0.08);

    if (
      nodes.length + newNodes.length < MAX_MYCELIUM_NODES &&
      tip.cumulativeLength > 7 &&
      rng() < branchChance
    ) {
      const side = rng() < 0.5 ? -1 : 1;
      const spreadAngle = side * (0.42 + rng() * 0.58);
      const ca = Math.cos(spreadAngle);
      const sa = Math.sin(spreadAngle);
      const bdx = dirX * ca - dirY * sa;
      const bdy = dirX * sa + dirY * ca;
      const bLen = segmentLen * 0.78;
      const bx = tip.x + bdx * bLen;
      const by = tip.y + bdy * bLen;
      const bSurf = sampleSurfaceY(bx, geology.seed);

      if (
        bx > -WORLD_HALF_WIDTH_MM + 12 &&
        bx < WORLD_HALF_WIDTH_MM - 12 &&
        by > bSurf + 6 &&
        by < WORLD_DEPTH_MM - 18 &&
        !queryRockCollision(geology, bx, by, 1.4).hit
      ) {
        const bOrder = Math.min(3, tip.branchOrder + 1);
        newNodes.push({
          id: state.nextNodeId++,
          parentId: tip.id,
          x: bx,
          y: by,
          dirX: bdx,
          dirY: bdy,
          radius: clamp(childRadius * 0.78, 0.18, 1.3),
          branchOrder: bOrder,
          alive: true,
          severedAtSec: -1,
          decayProgress: 0,
          isTip: true,
          ageSec: 0,
          waterFlow: 0,
          localMoisture: m,
          nutrientBoost: f,
          lengthFromParent: bLen,
          cumulativeLength: tip.cumulativeLength + bLen,
          growthAccMm: 0,
          stalledTicks: 0,
        });
        activeTipCount++;
      }
    }
  }

  for (let i = 0; i < newNodes.length; i++) {
    nodes.push(newNodes[i]!);
  }
}

function stepMushroomBody(
  state: WorldState,
  dtSec: number,
  nowMs: number,
  rng: () => number,
): void {
  const { mushroom, nodes, weather } = state;
  mushroom.ageSec += dtSec;

  // Count alive mycelial length supporting the fruiting body
  let aliveLengthMm = 0;
  let avgLocalMoisture = 0;
  let aliveCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.alive) {
      aliveLengthMm += n.lengthFromParent;
      avgLocalMoisture += n.localMoisture;
      aliveCount++;
    }
  }
  avgLocalMoisture = aliveCount > 0 ? avgLocalMoisture / aliveCount : 0.3;

  const astro = computePragueAstronomy(nowMs);
  const dtHours = dtSec / 3600;

  // Gentle transpiration from exposed cap & gills (higher in warm dry daytime air, near zero in rain/humid night)
  const exposedSurfaceFactor = clamp((mushroom.heightMm / 100) * (0.4 + mushroom.capOpenness * 0.8), 0, 1.2);
  const vpd = clamp(1 - weather.humidity, 0.04, 0.85);
  const transpRateMlH = exposedSurfaceFactor * vpd * (0.04 + astro.daylight * 0.055) * (weather.raining ? 0.05 : 1);
  mushroom.transpirationRateMlPerHour = transpRateMlH;

  const transpLoss = transpRateMlH * dtHours;
  mushroom.waterReserveMl = Math.max(0, mushroom.waterReserveMl - transpLoss);

  // Turgor pressure (MPa) reflects water reserve hydration & active root uptake
  const hydrationRatio = clamp(mushroom.waterReserveMl / Math.max(2, mushroom.maxWaterReserveMl * 0.25 + mushroom.biomassFreshG * 0.9), 0, 1.2);
  const targetTurgor = clamp(0.18 + hydrationRatio * 0.56 + clamp(mushroom.waterUptakeRateMlPerHour * 0.15, 0, 0.12), 0.14, 0.88);
  mushroom.turgorMpa = lerp(mushroom.turgorMpa, targetTurgor, clamp(dtSec * 0.008, 0.01, 0.5));

  // Hydraulic growth advancement over ~5 real days (water-gated!)
  const mycelialReadiness = clamp(0.65 + aliveLengthMm / 480, 0.65, 1.35);
  const waterGate = smoothstep(0.06, 0.42, hydrationRatio) * (0.45 + 0.55 * clamp(avgLocalMoisture / 0.42, 0.25, 1.25));
  const rainBoost = weather.raining ? 1.22 : 1.0;

  const prevProgress = mushroom.growthProgress;
  if (mushroom.growthProgress < 1.0) {
    const deltaProgress = (dtSec / FULL_GROWTH_SECONDS) * mycelialReadiness * waterGate * rainBoost;
    mushroom.growthProgress = clamp(mushroom.growthProgress + deltaProgress, 0, 1);
  }

  // Real hydraulic water cost for tissue expansion (~90% of fresh mushroom mass is water!)
  const p = mushroom.growthProgress;
  const aboveGroundT = smoothstep(0.14, 1.0, p);

  // Sigmoidal biological expansion curve (slow pin -> explosive hydraulic swell -> graceful maturation)
  const heightCurve = Math.pow(aboveGroundT, 1.18) * (1.12 - 0.12 * aboveGroundT);
  mushroom.heightMm = p <= 0.14 ? 0 : clamp(heightCurve * 112, 0, 114);

  // Cap swells later than initial stipe elongation, then flares out into a creamy umbrella
  const capEmergence = smoothstep(0.18, 0.96, p);
  const capFlare = smoothstep(0.48, 0.98, p);
  mushroom.capRadiusMm = p <= 0.16 ? 0 : clamp((capEmergence * 24 + capFlare * 34), 0, 58);
  mushroom.capOpenness = smoothstep(0.42, 0.96, p);

  // Stipe starts plump/bulbous, elongates steadily
  mushroom.stipeRadiusMm = p <= 0.14 ? 0 : clamp(smoothstep(0.14, 0.82, p) * 11.8, 0, 12.2);

  // Partial veil stretches from 0.48..0.68 and tears into a delicate annulus ring around the stem
  mushroom.veilTear = smoothstep(0.48, 0.72, p);
  mushroom.gillExposure = smoothstep(0.54, 0.92, p);
  mushroom.sporeMaturity = smoothstep(0.68, 1.0, p);

  // Fresh mass & dry mass (Agaricus arvensis ~35-55g mature, ~90% water)
  const prevFreshG = mushroom.biomassFreshG;
  const fruitingFreshG = Math.pow(aboveGroundT, 2.2) * 46;
  const myceliumDryG = 0.002 + aliveLengthMm * 0.00045;
  const fruitingDryG = fruitingFreshG * 0.1;
  mushroom.biomassDryG = myceliumDryG + fruitingDryG;
  mushroom.biomassFreshG = fruitingFreshG + myceliumDryG * 4.5;

  const massGainG = Math.max(0, mushroom.biomassFreshG - prevFreshG);
  const waterUsedForGrowthMl = massGainG * 0.9;
  if (waterUsedForGrowthMl > 0 && p > prevProgress) {
    mushroom.waterReserveMl = Math.max(0.1, mushroom.waterReserveMl - waterUsedForGrowthMl * 0.35);
  }

  // Stage classification
  let stage: MushroomStage;
  if (p < 0.05) stage = 'inoculation';
  else if (p <= 0.14) stage = 'colonization';
  else if (p < 0.28) stage = 'primordium';
  else if (p < 0.48) stage = 'button';
  else if (p < 0.68) stage = 'veil_stretch';
  else if (p < 0.92) stage = 'expanding';
  else stage = 'mature';
  mushroom.stage = stage;

  // Cap surface water droplets (accumulate in rain or high humidity / night dew, evaporate in dry sun)
  if (mushroom.capRadiusMm >= 10) {
    const dewCondition = weather.humidity >= 0.78 && astro.daylight < 0.35;
    const wetAccumRate = weather.raining
      ? 0.018 * clamp(weather.rainIntensityMmH, 0.3, 6)
      : dewCondition
        ? 0.0016 * (weather.humidity - 0.72) * 4
        : 0;

    if (wetAccumRate > 0 && mushroom.droplets.length < MAX_CAP_DROPLETS) {
      const expected = wetAccumRate * dtSec;
      const spawnCount = Math.min(
        MAX_CAP_DROPLETS - mushroom.droplets.length,
        Math.floor(expected) + (rng() < expected % 1 ? 1 : 0),
      );
      for (let d = 0; d < spawnCount; d++) {
        // Place droplets naturally on the upper hemisphere of the cap (u in [-0.88, 0.88], v in [0.05, 0.92])
        const u = (rng() * 2 - 1) * 0.84;
        const v = 0.08 + rng() * 0.78;
        const radiusMm = 0.85 + rng() * 1.45;
        mushroom.droplets.push({
          id: state.nextDropletId++,
          u,
          v,
          radiusMm,
          mass: radiusMm * radiusMm * radiusMm,
        });
      }
    } else if (!weather.raining && astro.daylight > 0.35 && weather.humidity < 0.72 && mushroom.droplets.length > 0) {
      const evapProb = clamp(dtSec * 0.00055 * (1 - weather.humidity), 0, 0.4);
      for (let i = mushroom.droplets.length - 1; i >= 0; i--) {
        if (rng() < evapProb) {
          mushroom.droplets.splice(i, 1);
        }
      }
    }
  } else if (mushroom.droplets.length > 0) {
    mushroom.droplets.length = 0;
  }
}

function severSubtree(state: WorldState, rootNodeId: number): number {
  const childrenByParent = new Map<number, number[]>();
  const nodeById = new Map<number, MyceliumNode>();
  for (let i = 0; i < state.nodes.length; i++) {
    const n = state.nodes[i]!;
    nodeById.set(n.id, n);
    if (n.parentId >= 0) {
      let arr = childrenByParent.get(n.parentId);
      if (!arr) {
        arr = [];
        childrenByParent.set(n.parentId, arr);
      }
      arr.push(n.id);
    }
  }

  const queue: number[] = [rootNodeId];
  let count = 0;
  while (queue.length > 0) {
    const id = queue.pop()!;
    const node = nodeById.get(id);
    if (!node || !node.alive) continue;
    node.alive = false;
    node.isTip = false;
    node.severedAtSec = state.simTimeSec;
    node.waterFlow = 0;
    count++;

    const kids = childrenByParent.get(id);
    if (kids) {
      for (let k = 0; k < kids.length; k++) queue.push(kids[k]!);
    }
  }
  return count;
}

function spawnWorm(state: WorldState, geology: GeologyProfile, rng: () => number): void {
  const fromLeft = rng() < 0.5;
  const startX = fromLeft ? -WORLD_HALF_WIDTH_MM + 8 : WORLD_HALF_WIDTH_MM - 8;

  // Pick a natural Czech forest earthworm morph: thin juvenile, classic terracotta, deep crimson, pale clay, or rare thick giant
  const morphRoll = rng();
  let radiusMm: number;
  let segLenMm: number;
  let speedMmPerSec: number;
  let toneHue: number;
  let toneDarkness: number;
  let minDepth: number;
  let maxDepth: number;

  if (morphRoll < 0.24) {
    // Thin nimble pale-pink juvenile in upper humus/loam
    radiusMm = 1.45 + rng() * 0.55;
    segLenMm = 2.6 + rng() * 0.6;
    speedMmPerSec = 0.85 + rng() * 0.45;
    toneHue = -0.35 + rng() * 0.35;
    toneDarkness = 0.1 + rng() * 0.22;
    minDepth = 55;
    maxDepth = 260;
  } else if (morphRoll < 0.54) {
    // Classic rosy-terracotta Lumbricus terrestris
    radiusMm = 2.2 + rng() * 0.9;
    segLenMm = 3.5 + rng() * 0.7;
    speedMmPerSec = 0.65 + rng() * 0.38;
    toneHue = -0.1 + rng() * 0.3;
    toneDarkness = 0.35 + rng() * 0.28;
    minDepth = 75;
    maxDepth = 480;
  } else if (morphRoll < 0.76) {
    // Deep crimson-burgundy forest leaf-litter worm (Lumbricus rubellus)
    radiusMm = 1.9 + rng() * 0.85;
    segLenMm = 3.2 + rng() * 0.6;
    speedMmPerSec = 0.7 + rng() * 0.4;
    toneHue = 0.45 + rng() * 0.45;
    toneDarkness = 0.62 + rng() * 0.32;
    minDepth = 65;
    maxDepth = 380;
  } else if (morphRoll < 0.91) {
    // Pale grey-rose clay/subsoil worm (Aporrectodea caliginosa)
    radiusMm = 1.8 + rng() * 0.75;
    segLenMm = 3.4 + rng() * 0.8;
    speedMmPerSec = 0.55 + rng() * 0.32;
    toneHue = -0.85 + rng() * 0.35;
    toneDarkness = 0.08 + rng() * 0.2;
    minDepth = 220;
    maxDepth = 720;
  } else {
    // Rare thick copper-brown veteran giant!
    radiusMm = 3.4 + rng() * 0.85;
    segLenMm = 4.4 + rng() * 0.8;
    speedMmPerSec = 0.45 + rng() * 0.25;
    toneHue = 0.25 + rng() * 0.4;
    toneDarkness = 0.52 + rng() * 0.3;
    minDepth = 140;
    maxDepth = 640;
  }

  const startY = minDepth + rng() * (maxDepth - minDepth);
  if (queryRockCollision(geology, startX, startY, radiusMm + 3).hit) return;

  const heading = fromLeft ? (rng() - 0.5) * 0.5 : Math.PI + (rng() - 0.5) * 0.5;
  const segCount = 14;
  const points = [];
  for (let i = 0; i < segCount; i++) {
    points.push({
      x: startX - Math.cos(heading) * i * segLenMm,
      y: startY - Math.sin(heading) * i * segLenMm,
    });
  }

  state.worms.push({
    id: state.nextWormId++,
    points,
    heading,
    speedMmPerSec,
    radiusMm,
    segLenMm,
    toneHue,
    toneDarkness,
    pauseSec: 0,
    maxRootsToEat: rng() < 0.65 ? 1 : 2,
    phase: rng() * Math.PI * 2,
    state: 'entering',
    ageSec: 0,
    maxLifeSec: 180 + rng() * 160,
    rootsEaten: 0,
    lengthCarvedMm: 0,
    targetDepthMm: minDepth + rng() * (maxDepth - minDepth),
  });
  state.counters.totalWormVisits++;
}

function stepWormsAndDecay(
  state: WorldState,
  geology: GeologyProfile,
  dtSec: number,
  rng: () => number,
): void {
  const { worms, burrow, nodes, fertilizer, moisture, weather } = state;

  // Natural rare wildlife sightings: ~1 worm every 1.8h in rain, ~5h in dry soil, max 1 at a time
  if (worms.length < 1) {
    const baseRatePerSec = weather.raining ? 1 / 6400 : 1 / 18000;
    const spawnProb = clamp(baseRatePerSec * dtSec, 0, 0.25);
    if (rng() < spawnProb) {
      spawnWorm(state, geology, rng);
    }
  }

  const wormSubSteps = clamp(Math.ceil(dtSec / 2.5), 1, 24);
  const wDt = dtSec / wormSubSteps;

  for (let wi = worms.length - 1; wi >= 0; wi--) {
    const worm = worms[wi]!;
    const segLen = worm.segLenMm ?? 3.8;
    const maxBites = worm.maxRootsToEat ?? 2;
    let exited = false;

    for (let s = 0; s < wormSubSteps; s++) {
      worm.ageSec += wDt;
      if (worm.ageSec > worm.maxLifeSec * 0.72) {
        worm.state = 'exiting';
      } else if (worm.ageSec > 18) {
        worm.state = 'foraging';
      }

      // Natural foraging pauses (earthworm stops to sense soil, gently flexing in place)
      if ((worm.pauseSec ?? 0) > 0) {
        worm.pauseSec = Math.max(0, (worm.pauseSec ?? 0) - wDt);
        worm.phase += wDt * 1.1;
        continue;
      } else if (worm.state === 'foraging' && rng() < 0.022 * wDt) {
        worm.pauseSec = 5 + rng() * 12;
        continue;
      }

      worm.phase += wDt * (2.4 + worm.speedMmPerSec * 1.1);

      const head = worm.points[0]!;
      let turn = (rng() - 0.5) * 0.55 * Math.sqrt(wDt);

      if (worm.state === 'exiting') {
        const exitTargetX = head.x < 0 ? -WORLD_HALF_WIDTH_MM - 40 : WORLD_HALF_WIDTH_MM + 40;
        const desired = Math.atan2(worm.targetDepthMm - head.y, exitTargetX - head.x);
        const diff = Math.atan2(Math.sin(desired - worm.heading), Math.cos(desired - worm.heading));
        turn += clamp(diff, -0.45, 0.45) * wDt * 0.45;
      } else {
        // Gently seek moist humus/loam depths and occasionally drift toward mycelial zones
        const depthPull = clamp((worm.targetDepthMm - head.y) * 0.0025, -0.25, 0.25);
        turn += Math.cos(worm.heading) * depthPull * wDt * 0.5;
        if (Math.abs(head.x) > WORLD_HALF_WIDTH_MM - 34) {
          const inward = head.x > 0 ? Math.PI : 0;
          const diff = Math.atan2(Math.sin(inward - worm.heading), Math.cos(inward - worm.heading));
          turn += clamp(diff, -0.8, 0.8) * wDt;
        }
      }

      worm.heading += turn;

      // Avoid surface air and bottom bedrock
      const surfY = sampleSurfaceY(head.x, geology.seed);
      if (head.y < surfY + 26 && Math.sin(worm.heading) < 0) {
        worm.heading = lerp(worm.heading, Math.PI * 0.5, 0.35);
      }
      if (head.y > WORLD_DEPTH_MM - 90 && Math.sin(worm.heading) > 0) {
        worm.heading = lerp(worm.heading, -Math.PI * 0.5, 0.35);
      }

      const dist = worm.speedMmPerSec * wDt;
      let nextX = head.x + Math.cos(worm.heading) * dist;
      let nextY = head.y + Math.sin(worm.heading) * dist;

      // Rock avoidance
      const rockHit = queryRockCollision(geology, nextX, nextY, worm.radiusMm + 2.2);
      if (rockHit.hit && rockHit.rock) {
        const norm = rockNormal(rockHit.rock, head.x, head.y);
        const t1 = Math.atan2(norm.nx, -norm.ny);
        const t2 = Math.atan2(-norm.nx, norm.ny);
        const d1 = Math.abs(Math.atan2(Math.sin(t1 - worm.heading), Math.cos(t1 - worm.heading)));
        const d2 = Math.abs(Math.atan2(Math.sin(t2 - worm.heading), Math.cos(t2 - worm.heading)));
        worm.heading = d1 < d2 ? t1 : t2;
        nextX = head.x + Math.cos(worm.heading) * dist;
        nextY = head.y + Math.sin(worm.heading) * dist;
      }

      // Move head and pull trailing spine segments cleanly
      head.x = nextX;
      head.y = nextY;
      worm.lengthCarvedMm += dist;
      state.counters.totalTunnelCarvedMm += dist;

      for (let p = 1; p < worm.points.length; p++) {
        const prev = worm.points[p - 1]!;
        const cur = worm.points[p]!;
        const dx = cur.x - prev.x;
        const dy = cur.y - prev.y;
        const d = Math.hypot(dx, dy) || 0.001;
        cur.x = prev.x + (dx / d) * segLen;
        cur.y = prev.y + (dy / d) * segLen;
      }

      // Carve visible dark burrow tunnel in soil grid
      const hc = worldToGrid(head.x, head.y);
      if (hc) {
        for (let oy = -1; oy <= 1; oy++) {
          const gy = hc.gy + oy;
          if (gy < 0 || gy >= GRID_H) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const gx = hc.gx + ox;
            if (gx < 0 || gx >= GRID_W) continue;
            const idx = gy * GRID_W + gx;
            const mat = geology.materials[idx] as SoilMaterial;
            if (mat !== SoilMaterial.Air && mat !== SoilMaterial.Granite && mat !== SoilMaterial.Sandstone) {
              const strength = ox === 0 && oy === 0 ? 1.0 : 0.42;
              if (strength > burrow[idx]!) burrow[idx] = strength;
            }
          }
        }
      }

      // Check for chewing through live lateral mycelial roots (stops once satiated!)
      if (worm.rootsEaten < maxBites) {
        const biteRadius = worm.radiusMm + 2.6;
        for (let ni = 0; ni < nodes.length; ni++) {
          const n = nodes[ni]!;
          if (!n.alive || n.parentId < 0 || n.cumulativeLength < 34) continue;
          if (Math.abs(n.x - head.x) > biteRadius || Math.abs(n.y - head.y) > biteRadius) continue;
          if (Math.hypot(n.x - head.x, n.y - head.y) <= biteRadius) {
            const severed = severSubtree(state, n.id);
            if (severed > 0) {
              worm.rootsEaten += 1;
              state.counters.totalRootsSevered += severed;
            }
            break;
          }
        }
      }

      if (
        worm.state === 'exiting' &&
        (head.x < -WORLD_HALF_WIDTH_MM - 18 || head.x > WORLD_HALF_WIDTH_MM + 18)
      ) {
        exited = true;
        break;
      }
      if (worm.ageSec > worm.maxLifeSec * 1.4) {
        exited = true;
        break;
      }
    }

    if (exited) {
      worms.splice(wi, 1);
    }
  }

  // Decay severed roots over ~5 hours into nutrient-rich organic fertilizer!
  const baseDecayPerSec = 1 / (5 * 3600);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]!;
    if (n.alive) continue;

    const cell = worldToGrid(n.x, n.y);
    const localM = cell ? moisture[cell.idx]! : 0.4;
    const decayDelta = baseDecayPerSec * dtSec * (0.65 + localM * 1.1);
    const prevDecay = n.decayProgress;
    n.decayProgress = clamp(n.decayProgress + decayDelta, 0, 1);

    // Release fertilizer into nearby soil cells proportional to decayed biomass
    if (cell && n.decayProgress > prevDecay) {
      const release = (n.decayProgress - prevDecay) * (0.14 + n.radius * 0.16);
      for (let oy = -1; oy <= 1; oy++) {
        const gy = cell.gy + oy;
        if (gy < 0 || gy >= GRID_H) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const gx = cell.gx + ox;
          if (gx < 0 || gx >= GRID_W) continue;
          const idx = gy * GRID_W + gx;
          const mat = geology.materials[idx] as SoilMaterial;
          if (mat !== SoilMaterial.Air && mat !== SoilMaterial.Granite) {
            const w = ox === 0 && oy === 0 ? 1.0 : 0.35;
            fertilizer[idx] = clamp(fertilizer[idx]! + release * w, 0, 1);
          }
        }
      }
      state.counters.totalFertilizerGeneratedMg += release * 18;
    }

    if (n.decayProgress >= 1) {
      nodes.splice(i, 1);
      state.counters.totalRootsComposted++;
    }
  }
}

export function stepWorld(
  state: WorldState,
  geology: GeologyProfile,
  dtSec: number,
  nowMs = state.lastTickAtMs + dtSec * 1000,
): void {
  if (dtSec <= 0) return;
  const clampedDt = Math.min(dtSec, 600);
  const rng = mulberry32((state.seed ^ Math.floor(state.simTimeSec * 17) ^ state.nextNodeId) >>> 0);

  state.simTimeSec += clampedDt;
  state.lastTickAtMs = nowMs;

  stepHydrology(state, geology, clampedDt, nowMs, rng);
  stepWaterUptakeAndTransport(state, geology, clampedDt);
  stepMyceliumGrowth(state, geology, clampedDt, rng);
  stepMushroomBody(state, clampedDt, nowMs, rng);
  stepWormsAndDecay(state, geology, clampedDt, rng);
}

export function advanceWorldFast(
  state: WorldState,
  geology: GeologyProfile,
  totalSec: number,
  stepSec = 180,
): void {
  let remaining = totalSec;
  while (remaining > 0) {
    const dt = Math.min(stepSec, remaining);
    stepWorld(state, geology, dt, state.lastTickAtMs + dt * 1000);
    remaining -= dt;
  }
}

export function shakeMushroom(state: WorldState, nowMs = Date.now()): CapDroplet[] {
  const { mushroom } = state;
  if (mushroom.heightMm < 8) return [];

  mushroom.shakeCount++;
  mushroom.lastShakeAtMs = nowMs;

  const detached: CapDroplet[] = [];
  const remaining: CapDroplet[] = [];
  const rng = mulberry32((nowMs ^ mushroom.shakeCount * 7919) >>> 0);

  for (let i = 0; i < mushroom.droplets.length; i++) {
    const drop = mushroom.droplets[i]!;
    // Larger droplets detach easily under inertia; tiny micro-beads occasionally cling
    const detachProb = clamp(0.68 + drop.radiusMm * 0.16, 0.72, 0.98);
    if (rng() < detachProb) {
      detached.push(drop);
    } else {
      remaining.push(drop);
    }
  }

  mushroom.droplets = remaining;
  return detached;
}

function float32ToUint8Base64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    bytes[i] = Math.round(clamp(arr[i]!, 0, 1) * 255);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function uint8Base64ToFloat32(b64: string, expectedLen: number): Float32Array {
  const out = new Float32Array(expectedLen);
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    const len = Math.min(expectedLen, buf.length);
    for (let i = 0; i < len; i++) out[i] = buf[i]! / 255;
    return out;
  }
  const binary = atob(b64);
  const len = Math.min(expectedLen, binary.length);
  for (let i = 0; i < len; i++) out[i] = binary.charCodeAt(i) / 255;
  return out;
}

export function serializeWorld(state: WorldState): SerializedWorldState {
  return {
    version: state.version,
    seed: state.seed,
    createdAtMs: state.createdAtMs,
    simTimeSec: state.simTimeSec,
    lastTickAtMs: state.lastTickAtMs,
    nextNodeId: state.nextNodeId,
    nextWormId: state.nextWormId,
    nextDropletId: state.nextDropletId,
    moistureB64: float32ToUint8Base64(state.moisture),
    fertilizerB64: float32ToUint8Base64(state.fertilizer),
    burrowB64: float32ToUint8Base64(state.burrow),
    rootDepletionB64: float32ToUint8Base64(state.rootDepletion),
    nodes: state.nodes,
    worms: state.worms,
    mushroom: state.mushroom,
    weather: state.weather,
    counters: state.counters,
  };
}

export function deserializeWorld(raw: SerializedWorldState): WorldState {
  const cellCount = GRID_W * GRID_H;
  return {
    version: raw.version,
    seed: raw.seed,
    createdAtMs: raw.createdAtMs,
    simTimeSec: raw.simTimeSec,
    lastTickAtMs: raw.lastTickAtMs,
    nextNodeId: raw.nextNodeId,
    nextWormId: raw.nextWormId,
    nextDropletId: raw.nextDropletId,
    moisture: uint8Base64ToFloat32(raw.moistureB64, cellCount),
    fertilizer: uint8Base64ToFloat32(raw.fertilizerB64, cellCount),
    burrow: uint8Base64ToFloat32(raw.burrowB64, cellCount),
    rootDepletion: uint8Base64ToFloat32(raw.rootDepletionB64, cellCount),
    nodes: raw.nodes,
    worms: raw.worms,
    mushroom: raw.mushroom,
    weather: raw.weather,
    counters: raw.counters,
  };
}
