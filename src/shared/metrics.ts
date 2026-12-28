import { computePragueAstronomy } from './astronomy';
import { sampleSurfaceY, type GeologyProfile } from './geology';
import { clamp } from './noise';
import {
  CELL_MM,
  GRID_H,
  GRID_W,
  SoilMaterial,
  type MushroomStage,
  type WorldMetrics,
  type WorldState,
} from './types';

const STAGE_LABELS: Record<MushroomStage, string> = {
  inoculation: 'Spore Inoculation (Subterranean)',
  colonization: 'Mycelial Colonization',
  primordium: 'Primordium / Pinhead',
  button: 'Button Stage',
  veil_stretch: 'Partial Veil Stretching',
  expanding: 'Cap Expansion & Gill Opening',
  mature: 'Mature Fruiting Body',
};

export function computeWorldMetrics(
  state: WorldState,
  geology: GeologyProfile,
  nowMs = Date.now(),
): WorldMetrics {
  const { nodes, mushroom, weather, moisture, fertilizer, burrow, worms, counters } = state;
  const astro = computePragueAstronomy(nowMs);
  const originSurfaceY = sampleSurfaceY(0, geology.seed);

  let totalLengthMm = 0;
  let aliveLengthMm = 0;
  let decayingLengthMm = 0;
  let maxRootLengthMm = 0;
  let maxDepthMm = 0;
  let minX = 0;
  let maxX = 0;
  let activeTips = 0;
  let aliveNodes = 0;
  let severedNodes = 0;
  let radiusSumMm = 0;
  let maxRadiusMm = 0;

  const childCounts = new Map<number, number>();
  const absorptionCells = new Set<number>();
  const branchLengths: number[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    totalLengthMm += n.lengthFromParent;
    if (n.parentId >= 0) {
      childCounts.set(n.parentId, (childCounts.get(n.parentId) ?? 0) + 1);
    }

    if (n.alive) {
      aliveNodes++;
      aliveLengthMm += n.lengthFromParent;
      if (n.isTip) activeTips++;
      if (n.cumulativeLength > maxRootLengthMm) maxRootLengthMm = n.cumulativeLength;
      const depthBelowSurface = Math.max(0, n.y - originSurfaceY);
      if (depthBelowSurface > maxDepthMm) maxDepthMm = depthBelowSurface;
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      radiusSumMm += n.radius;
      if (n.radius > maxRadiusMm) maxRadiusMm = n.radius;

      // Absorption zone grid coverage (~12mm x 12mm around each alive node)
      const gx = Math.floor((n.x + (GRID_W * CELL_MM) / 2) / CELL_MM);
      const gy = Math.floor(n.y / CELL_MM);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = gx + dx;
          const cy = gy + dy;
          if (cx >= 0 && cx < GRID_W && cy >= 0 && cy < GRID_H) {
            absorptionCells.add(cy * GRID_W + cx);
          }
        }
      }
    } else {
      severedNodes++;
      decayingLengthMm += n.lengthFromParent;
    }
  }

  let branchCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (!n.alive) continue;
    const kids = childCounts.get(n.id) ?? 0;
    if (kids >= 2) branchCount += kids - 1;
    if (n.isTip || kids === 0) {
      branchLengths.push(n.cumulativeLength);
    }
  }

  const avgBranchLengthMm =
    branchLengths.length > 0
      ? branchLengths.reduce((acc, v) => acc + v, 0) / branchLengths.length
      : 0;

  const maxSpreadMm = maxX - minX;
  const colonizedAreaCm2 = Math.max(0.01, (maxSpreadMm * maxDepthMm * 0.62) / 100);
  const absorptionZoneAreaCm2 = (absorptionCells.size * CELL_MM * CELL_MM) / 100;
  const rootDensityMmPerCm2 = aliveLengthMm / colonizedAreaCm2;
  const avgCordDiameterUm = aliveNodes > 0 ? (radiusSumMm / aliveNodes) * 2000 : 0;
  const maxCordDiameterUm = maxRadiusMm * 2000;
  const bifurcationRatio =
    branchCount > 0 ? aliveNodes / (branchCount + 1) : aliveNodes > 1 ? aliveNodes : 1;

  // Soil moisture & ecology aggregation
  let soilCount = 0;
  let moistureSum = 0;
  let topCount = 0;
  let topSum = 0;
  let subCount = 0;
  let subSum = 0;
  let deepCount = 0;
  let deepSum = 0;
  let fertSum = 0;
  let burrowCells = 0;
  let wetFrontMaxRow = 0;

  for (let gy = 0; gy < GRID_H; gy++) {
    const depthMm = (gy + 0.5) * CELL_MM;
    let rowWetSum = 0;
    let rowSoilCount = 0;
    for (let gx = 0; gx < GRID_W; gx++) {
      const idx = gy * GRID_W + gx;
      const mat = geology.materials[idx] as SoilMaterial;
      if (mat === SoilMaterial.Air || mat === SoilMaterial.Granite) continue;
      const m = moisture[idx]!;
      soilCount++;
      moistureSum += m;
      fertSum += fertilizer[idx]!;
      if (burrow[idx]! > 0.12) burrowCells++;

      if (depthMm < 200) {
        topCount++;
        topSum += m;
      } else if (depthMm < 650) {
        subCount++;
        subSum += m;
      } else {
        deepCount++;
        deepSum += m;
      }

      rowWetSum += m;
      rowSoilCount++;
    }
    if (rowSoilCount > 0 && rowWetSum / rowSoilCount > 0.58 && depthMm < 700) {
      wetFrontMaxRow = gy;
    }
  }

  let rhizoSum = 0;
  for (const idx of absorptionCells) {
    rhizoSum += moisture[idx]!;
  }
  const rhizosphereMoisturePct =
    absorptionCells.size > 0 ? (rhizoSum / absorptionCells.size) * 100 : 0;

  const avgSoilMoisturePct = soilCount > 0 ? (moistureSum / soilCount) * 100 : 0;
  const topsoilMoisturePct = topCount > 0 ? (topSum / topCount) * 100 : 0;
  const subsoilMoisturePct = subCount > 0 ? (subSum / subCount) * 100 : 0;
  const deepMoisturePct = deepCount > 0 ? (deepSum / deepCount) * 100 : 0;

  const dropletVolumeUl = mushroom.droplets.reduce(
    (sum, d) => sum + (4 / 3) * Math.PI * d.radiusMm * d.radiusMm * d.radiusMm * 0.6,
    0,
  );

  const vitalityPct = clamp(
    (mushroom.turgorMpa / 0.72) * 60 + clamp(rhizosphereMoisturePct / 50, 0, 1) * 40,
    12,
    100,
  );

  let status = 'Thriving';
  if (weather.raining) status = 'Rain-Fed Hydration';
  else if (mushroom.turgorMpa < 0.28) status = 'Thirsty (Seeking Moisture)';
  else if (mushroom.growthProgress <= 0.14) status = 'Subterranean Germination';
  else if (mushroom.growthProgress >= 0.95) status = 'Mature & Sporulating';
  else if (worms.length > 0) status = 'Active Growth · Soil Fauna Present';
  else status = 'Active Hydraulic Growth';

  const waterContentPct =
    mushroom.biomassFreshG > 0
      ? clamp(((mushroom.biomassFreshG - mushroom.biomassDryG) / mushroom.biomassFreshG) * 100, 75, 93)
      : 89;

  return {
    specimen: {
      species: 'Agaricus arvensis',
      czechName: 'Pečárka ovčí',
      stage: mushroom.stage,
      stageLabel: STAGE_LABELS[mushroom.stage],
      status,
      ageSec: mushroom.ageSec,
      growthPct: mushroom.growthProgress * 100,
      vitalityPct,
      turgorMpa: mushroom.turgorMpa,
      biomassFreshG: mushroom.biomassFreshG,
      biomassDryG: mushroom.biomassDryG,
      waterContentPct,
    },
    fruitingBody: {
      visibleAboveGround: mushroom.heightMm > 0.3,
      heightMm: mushroom.heightMm,
      capDiameterMm: mushroom.capRadiusMm * 2,
      capOpennessPct: mushroom.capOpenness * 100,
      stipeDiameterMm: mushroom.stipeRadiusMm * 2,
      gillExposurePct: mushroom.gillExposure * 100,
      sporeMaturityPct: mushroom.sporeMaturity * 100,
      dropletCount: mushroom.droplets.length,
      dropletVolumeUl,
      shakeCount: mushroom.shakeCount,
    },
    mycelium: {
      totalLengthMm,
      aliveLengthMm,
      decayingLengthMm,
      maxRootLengthMm,
      maxDepthMm,
      maxSpreadMm,
      avgBranchLengthMm,
      branchCount,
      activeTips,
      totalNodes: nodes.length,
      aliveNodes,
      severedNodes,
      bifurcationRatio,
      colonizedAreaCm2,
      absorptionZoneAreaCm2,
      rootDensityMmPerCm2,
      avgCordDiameterUm,
      maxCordDiameterUm,
      totalRootsSevered: counters.totalRootsSevered,
      totalRootsComposted: counters.totalRootsComposted,
    },
    hydrology: {
      waterReserveMl: mushroom.waterReserveMl,
      maxWaterReserveMl: mushroom.maxWaterReserveMl,
      waterUptakeMlPerHour: mushroom.waterUptakeRateMlPerHour,
      transpirationMlPerHour: mushroom.transpirationRateMlPerHour,
      netWaterBalanceMlPerHour: mushroom.waterUptakeRateMlPerHour - mushroom.transpirationRateMlPerHour,
      totalWaterConsumedMl: mushroom.totalWaterConsumedMl,
      avgSoilMoisturePct,
      topsoilMoisturePct,
      subsoilMoisturePct,
      deepMoisturePct,
      rhizosphereMoisturePct,
      wetFrontDepthCm: (wetFrontMaxRow * CELL_MM) / 10,
      totalRainReceivedMm: counters.totalRainReceivedMm,
    },
    soilEcology: {
      composition: geology.stats,
      activeFertilizerMg: fertSum * 1.4,
      totalFertilizerGeneratedMg: counters.totalFertilizerGeneratedMg,
      activeWorms: worms.length,
      totalWormVisits: counters.totalWormVisits,
      activeBurrowAreaCm2: (burrowCells * CELL_MM * CELL_MM) / 100,
      totalTunnelCarvedCm: counters.totalTunnelCarvedMm / 10,
    },
    environment: {
      pragueClock: astro.pragueClock,
      pragueDate: astro.pragueDate,
      skyPhase: astro.phaseLabel,
      sunAltitudeDeg: astro.sunAltitudeDeg,
      moonAltitudeDeg: astro.moonAltitudeDeg,
      moonIlluminationPct: astro.moonIllumination * 100,
      moonPhaseName: astro.moonPhaseName,
      raining: weather.raining,
      rainIntensityMmH: weather.rainIntensityMmH,
      rainingStations: weather.rainingStations,
      totalStationsPolled: weather.totalStationsPolled,
      cloudCoverPct: weather.cloudCover * 100,
      temperatureC: weather.temperatureC,
      humidityPct: weather.humidity * 100,
      windSpeedMs: weather.windSpeedMs,
      weatherSource: weather.source,
      weatherAgeSec: Math.max(0, (nowMs - weather.fetchedAtMs) / 1000),
    },
  };
}
