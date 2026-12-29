export const WORLD_WIDTH_MM = 640;
export const WORLD_HALF_WIDTH_MM = WORLD_WIDTH_MM / 2;
export const WORLD_DEPTH_MM = 1280;
export const GRID_W = 160;
export const GRID_H = 320;
export const CELL_MM = WORLD_WIDTH_MM / GRID_W;

export const enum SoilMaterial {
  Air = 0,
  Humus = 1,
  Loam = 2,
  Sand = 3,
  Clay = 4,
  Sandstone = 5,
  Granite = 6,
}

export type RockKind = 'granite' | 'sandstone' | 'quartz' | 'slate';

export interface Rock {
  id: number;
  x: number;
  y: number;
  rx: number;
  ry: number;
  angle: number;
  kind: RockKind;
  seed: number;
  lobeA: number;
  lobeB: number;
  lobeFreqA: number;
  lobeFreqB: number;
  phaseA: number;
  phaseB: number;
  hardness: number;
}

export interface MyceliumNode {
  id: number;
  parentId: number;
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  radius: number;
  branchOrder: number;
  alive: boolean;
  severedAtSec: number;
  decayProgress: number;
  isTip: boolean;
  ageSec: number;
  waterFlow: number;
  localMoisture: number;
  nutrientBoost: number;
  lengthFromParent: number;
  cumulativeLength: number;
  growthAccMm: number;
  stalledTicks: number;
}

export interface WormPoint {
  x: number;
  y: number;
}

export interface Worm {
  id: number;
  points: WormPoint[];
  heading: number;
  speedMmPerSec: number;
  radiusMm: number;
  segLenMm?: number;
  toneHue?: number;      // -1..1 (pale greyish-rose -> rosy terracotta -> deep crimson-brown)
  toneDarkness?: number; // 0..1 (light translucent -> rich deep burgundy/copper)
  pauseSec?: number;
  maxRootsToEat?: number;
  phase: number;
  state: 'entering' | 'foraging' | 'exiting';
  ageSec: number;
  maxLifeSec: number;
  rootsEaten: number;
  lengthCarvedMm: number;
  targetDepthMm: number;
}

export interface CapDroplet {
  id: number;
  u: number;
  v: number;
  radiusMm: number;
  mass: number;
}

export type MushroomStage =
  | 'inoculation'
  | 'colonization'
  | 'primordium'
  | 'button'
  | 'veil_stretch'
  | 'expanding'
  | 'mature';

export interface MushroomBody {
  ageSec: number;
  stage: MushroomStage;
  growthProgress: number;
  heightMm: number;
  capRadiusMm: number;
  capOpenness: number;
  stipeRadiusMm: number;
  stipeCurve: number;
  veilTear: number;
  gillExposure: number;
  waterReserveMl: number;
  maxWaterReserveMl: number;
  totalWaterConsumedMl: number;
  waterUptakeRateMlPerHour: number;
  transpirationRateMlPerHour: number;
  turgorMpa: number;
  biomassFreshG: number;
  biomassDryG: number;
  sporeMaturity: number;
  droplets: CapDroplet[];
  shakeCount: number;
  lastShakeAtMs: number;
}

export interface RainStationReport {
  name: string;
  mmH: number;
  code: number;
  tempC: number;
  humidity: number;
}

export interface CzechWeather {
  fetchedAtMs: number;
  raining: boolean;
  rainIntensityMmH: number;
  rainingStations: RainStationReport[];
  totalStationsPolled: number;
  cloudCover: number;
  temperatureC: number;
  humidity: number;
  windSpeedMs: number;
  windDirDeg: number;
  source: 'open-meteo' | 'fallback';
}

export interface SoilStats {
  humusPct: number;
  loamPct: number;
  sandPct: number;
  clayPct: number;
  sandstonePct: number;
  granitePct: number;
  rockCount: number;
}

export interface EcologyCounters {
  totalWormVisits: number;
  totalRootsSevered: number;
  totalRootsComposted: number;
  totalTunnelCarvedMm: number;
  totalFertilizerGeneratedMg: number;
  totalRainReceivedMm: number;
  lastRainAtMs: number;
}

export interface WorldState {
  version: number;
  seed: number;
  createdAtMs: number;
  simTimeSec: number;
  lastTickAtMs: number;
  nextNodeId: number;
  nextWormId: number;
  nextDropletId: number;
  moisture: Float32Array;
  fertilizer: Float32Array;
  burrow: Float32Array;
  rootDepletion: Float32Array;
  nodes: MyceliumNode[];
  worms: Worm[];
  mushroom: MushroomBody;
  weather: CzechWeather;
  counters: EcologyCounters;
}

export interface SerializedWorldState {
  version: number;
  seed: number;
  createdAtMs: number;
  simTimeSec: number;
  lastTickAtMs: number;
  nextNodeId: number;
  nextWormId: number;
  nextDropletId: number;
  moistureB64: string;
  fertilizerB64: string;
  burrowB64: string;
  rootDepletionB64: string;
  nodes: MyceliumNode[];
  worms: Worm[];
  mushroom: MushroomBody;
  weather: CzechWeather;
  counters: EcologyCounters;
}

export interface SkyAstronomy {
  pragueTimeIso: string;
  pragueClock: string;
  pragueDate: string;
  sunAltitudeDeg: number;
  sunAzimuthDeg: number;
  sunX: number;
  sunY: number;
  moonAltitudeDeg: number;
  moonAzimuthDeg: number;
  moonX: number;
  moonY: number;
  moonPhase: number;
  moonIllumination: number;
  moonPhaseName: string;
  daylight: number;
  twilight: number;
  phaseLabel: string;
}

export interface WorldMetrics {
  specimen: {
    species: string;
    czechName: string;
    stage: MushroomStage;
    stageLabel: string;
    status: string;
    ageSec: number;
    growthPct: number;
    vitalityPct: number;
    turgorMpa: number;
    biomassFreshG: number;
    biomassDryG: number;
    waterContentPct: number;
  };
  fruitingBody: {
    visibleAboveGround: boolean;
    heightMm: number;
    capDiameterMm: number;
    capOpennessPct: number;
    stipeDiameterMm: number;
    gillExposurePct: number;
    sporeMaturityPct: number;
    dropletCount: number;
    dropletVolumeUl: number;
    shakeCount: number;
  };
  mycelium: {
    totalLengthMm: number;
    aliveLengthMm: number;
    decayingLengthMm: number;
    maxRootLengthMm: number;
    maxDepthMm: number;
    maxSpreadMm: number;
    avgBranchLengthMm: number;
    branchCount: number;
    activeTips: number;
    totalNodes: number;
    aliveNodes: number;
    severedNodes: number;
    bifurcationRatio: number;
    colonizedAreaCm2: number;
    absorptionZoneAreaCm2: number;
    rootDensityMmPerCm2: number;
    avgCordDiameterUm: number;
    maxCordDiameterUm: number;
    totalRootsSevered: number;
    totalRootsComposted: number;
  };
  hydrology: {
    waterReserveMl: number;
    maxWaterReserveMl: number;
    waterUptakeMlPerHour: number;
    transpirationMlPerHour: number;
    netWaterBalanceMlPerHour: number;
    totalWaterConsumedMl: number;
    avgSoilMoisturePct: number;
    topsoilMoisturePct: number;
    subsoilMoisturePct: number;
    deepMoisturePct: number;
    rhizosphereMoisturePct: number;
    wetFrontDepthCm: number;
    totalRainReceivedMm: number;
  };
  soilEcology: {
    composition: SoilStats;
    activeFertilizerMg: number;
    totalFertilizerGeneratedMg: number;
    activeWorms: number;
    totalWormVisits: number;
    activeBurrowAreaCm2: number;
    totalTunnelCarvedCm: number;
  };
  environment: {
    pragueClock: string;
    pragueDate: string;
    skyPhase: string;
    sunAltitudeDeg: number;
    moonAltitudeDeg: number;
    moonIlluminationPct: number;
    moonPhaseName: string;
    raining: boolean;
    rainIntensityMmH: number;
    rainingStations: RainStationReport[];
    totalStationsPolled: number;
    cloudCoverPct: number;
    temperatureC: number;
    humidityPct: number;
    windSpeedMs: number;
    weatherSource: 'open-meteo' | 'fallback';
    weatherAgeSec: number;
  };
}
