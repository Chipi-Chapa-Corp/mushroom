import { clamp } from './noise';
import { serializeWorld } from './simulation';
import {
  GRID_H,
  GRID_W,
  type CzechWeather,
  type EcologyCounters,
  type MushroomBody,
  type MyceliumNode,
  type SerializedWorldState,
  type WorldState,
  type Worm,
} from './types';

export type NodePatch = [
  id: number,
  flags: number,
  radius: number,
  decayProgress: number,
  waterFlow: number,
  localMoisture: number,
  nutrientBoost: number,
  severedAtSec: number,
];

export interface GridPatches {
  m?: string;
  f?: string;
  b?: string;
  r?: string;
}

export interface WorldDelta {
  simTimeSec: number;
  lastTickAtMs: number;
  nextNodeId: number;
  nextWormId: number;
  nextDropletId: number;
  mushroom: MushroomBody;
  worms?: Worm[];
  weather?: CzechWeather;
  counters?: EcologyCounters;
  grids?: GridPatches;
  addedNodes?: MyceliumNode[];
  removedNodeIds?: number[];
  updatedNodes?: NodePatch[];
}

export type WsServerMessage =
  | { type: 'snapshot'; bootId: string; seq: number; state: SerializedWorldState }
  | { type: 'delta'; bootId: string; prevSeq: number; seq: number; delta: WorldDelta }
  | { type: 'shake'; count: number };

export type WsClientMessage = { type: 'resync' };

interface TrackedNode {
  alive: boolean;
  isTip: boolean;
  severedAtSec: number;
  radius: number;
  decayProgress: number;
  waterFlow: number;
  localMoisture: number;
  nutrientBoost: number;
}

const CELL_COUNT = GRID_W * GRID_H;
const NODE_FLAG_ALIVE = 1;
const NODE_FLAG_TIP = 2;

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function quantizeByte(v: number): number {
  return Math.round(clamp(v, 0, 1) * 255);
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function fillQuantized(src: Float32Array, dst: Uint8Array): void {
  for (let i = 0; i < CELL_COUNT; i++) {
    dst[i] = quantizeByte(src[i]!);
  }
}

function diffAndUpdateGrid(src: Float32Array, prev: Uint8Array, scratch: Uint8Array): string | undefined {
  let outPos = 0;
  for (let i = 0; i < CELL_COUNT; i++) {
    const q = quantizeByte(src[i]!);
    if (q !== prev[i]!) {
      prev[i] = q;
      scratch[outPos] = i & 0xff;
      scratch[outPos + 1] = (i >> 8) & 0xff;
      scratch[outPos + 2] = q;
      outPos += 3;
    }
  }
  if (outPos === 0) return undefined;
  return bytesToBase64(scratch.subarray(0, outPos));
}

function applyGridPatch(target: Float32Array, patchB64: string): void {
  const bytes = base64ToBytes(patchB64);
  for (let i = 0; i + 2 < bytes.length; i += 3) {
    const idx = bytes[i]! | (bytes[i + 1]! << 8);
    if (idx < target.length) {
      target[idx] = bytes[i + 2]! / 255;
    }
  }
}

function snapshotTrackedNode(n: MyceliumNode): TrackedNode {
  return {
    alive: n.alive,
    isTip: n.isTip,
    severedAtSec: round4(n.severedAtSec),
    radius: round4(n.radius),
    decayProgress: round4(n.decayProgress),
    waterFlow: round4(n.waterFlow),
    localMoisture: round4(n.localMoisture),
    nutrientBoost: round4(n.nutrientBoost),
  };
}

function countersEqual(a: EcologyCounters, b: EcologyCounters): boolean {
  return (
    a.totalWormVisits === b.totalWormVisits &&
    a.totalRootsSevered === b.totalRootsSevered &&
    a.totalRootsComposted === b.totalRootsComposted &&
    a.totalTunnelCarvedMm === b.totalTunnelCarvedMm &&
    a.totalFertilizerGeneratedMg === b.totalFertilizerGeneratedMg &&
    a.totalRainReceivedMm === b.totalRainReceivedMm &&
    a.lastRainAtMs === b.lastRainAtMs
  );
}

function weatherEqual(a: CzechWeather, b: CzechWeather): boolean {
  return (
    a.fetchedAtMs === b.fetchedAtMs &&
    a.raining === b.raining &&
    a.rainIntensityMmH === b.rainIntensityMmH &&
    a.cloudCover === b.cloudCover &&
    a.temperatureC === b.temperatureC &&
    a.humidity === b.humidity &&
    a.windSpeedMs === b.windSpeedMs &&
    a.windDirDeg === b.windDirDeg &&
    a.source === b.source &&
    a.rainingStations.length === b.rainingStations.length
  );
}

export function parseSyncHeader(header: string | null): { bootId: string; seq: number } | null {
  if (!header) return null;
  const colon = header.indexOf(':');
  if (colon <= 0) return null;
  const bootId = header.slice(0, colon);
  const seq = Number(header.slice(colon + 1));
  if (!Number.isInteger(seq) || seq < 0) return null;
  return { bootId, seq };
}

export function formatSyncHeader(bootId: string, seq: number): string {
  return `${bootId}:${seq}`;
}

export class WorldSyncTracker {
  readonly bootId: string;
  private currentSeq = 0;
  private initialized = false;
  private lastSyncedSimTimeSec = -1;
  private lastSyncedShakeCount = -1;
  private lastSyncedWeatherFetchedAtMs = -1;

  private readonly prevMoisture = new Uint8Array(CELL_COUNT);
  private readonly prevFertilizer = new Uint8Array(CELL_COUNT);
  private readonly prevBurrow = new Uint8Array(CELL_COUNT);
  private readonly prevRootDepletion = new Uint8Array(CELL_COUNT);
  private readonly patchScratch = new Uint8Array(CELL_COUNT * 3);

  private readonly trackedNodes = new Map<number, TrackedNode>();
  private prevHadWorms = false;
  private prevWeather: CzechWeather | null = null;
  private prevCounters: EcologyCounters | null = null;

  private readonly history: Array<{ prevSeq: number; seq: number; serialized: string }> = [];
  private readonly maxHistory: number;

  constructor(bootId = crypto.randomUUID().slice(0, 8), maxHistory = 30) {
    this.bootId = bootId;
    this.maxHistory = maxHistory;
  }

  get seq(): number {
    return this.currentSeq;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  isSyncedTo(state: WorldState): boolean {
    return (
      this.initialized &&
      this.lastSyncedSimTimeSec === state.simTimeSec &&
      this.lastSyncedShakeCount === state.mushroom.shakeCount &&
      this.lastSyncedWeatherFetchedAtMs === state.weather.fetchedAtMs
    );
  }

  invalidate(): void {
    this.initialized = false;
    this.history.length = 0;
  }

  resetBaseline(state: WorldState): number {
    this.currentSeq++;
    this.initialized = true;
    this.history.length = 0;
    this.syncBookkeeping(state);

    fillQuantized(state.moisture, this.prevMoisture);
    fillQuantized(state.fertilizer, this.prevFertilizer);
    fillQuantized(state.burrow, this.prevBurrow);
    fillQuantized(state.rootDepletion, this.prevRootDepletion);

    this.trackedNodes.clear();
    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i]!;
      this.trackedNodes.set(n.id, snapshotTrackedNode(n));
    }
    this.prevHadWorms = state.worms.length > 0;
    this.prevWeather = { ...state.weather, rainingStations: [...state.weather.rainingStations] };
    this.prevCounters = { ...state.counters };
    return this.currentSeq;
  }

  captureSnapshotMessage(state: WorldState): { seq: number; serialized: string } {
    if (!this.initialized) {
      this.resetBaseline(state);
    }
    const msg: WsServerMessage = {
      type: 'snapshot',
      bootId: this.bootId,
      seq: this.currentSeq,
      state: serializeWorld(state),
    };
    return { seq: this.currentSeq, serialized: JSON.stringify(msg) };
  }

  advance(state: WorldState): { prevSeq: number; seq: number; serialized: string } {
    if (!this.initialized) {
      const seq = this.resetBaseline(state);
      const { serialized } = this.captureSnapshotMessage(state);
      return { prevSeq: seq, seq, serialized };
    }

    const prevSeq = this.currentSeq;
    const seq = ++this.currentSeq;

    const mPatch = diffAndUpdateGrid(state.moisture, this.prevMoisture, this.patchScratch);
    const fPatch = diffAndUpdateGrid(state.fertilizer, this.prevFertilizer, this.patchScratch);
    const bPatch = diffAndUpdateGrid(state.burrow, this.prevBurrow, this.patchScratch);
    const rPatch = diffAndUpdateGrid(state.rootDepletion, this.prevRootDepletion, this.patchScratch);

    let grids: GridPatches | undefined;
    if (mPatch !== undefined || fPatch !== undefined || bPatch !== undefined || rPatch !== undefined) {
      grids = {};
      if (mPatch !== undefined) grids.m = mPatch;
      if (fPatch !== undefined) grids.f = fPatch;
      if (bPatch !== undefined) grids.b = bPatch;
      if (rPatch !== undefined) grids.r = rPatch;
    }

    const seenIds = new Set<number>();
    const addedNodes: MyceliumNode[] = [];
    const updatedNodes: NodePatch[] = [];

    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i]!;
      seenIds.add(n.id);
      const prev = this.trackedNodes.get(n.id);
      if (!prev) {
        addedNodes.push(n);
        this.trackedNodes.set(n.id, snapshotTrackedNode(n));
        continue;
      }

      const nextRadius = round4(n.radius);
      const nextDecay = round4(n.decayProgress);
      const nextFlow = round4(n.waterFlow);
      const nextMoist = round4(n.localMoisture);
      const nextNutr = round4(n.nutrientBoost);
      const nextSevered = round4(n.severedAtSec);

      const changed =
        n.alive !== prev.alive ||
        n.isTip !== prev.isTip ||
        nextSevered !== prev.severedAtSec ||
        Math.abs(nextRadius - prev.radius) >= 0.002 ||
        Math.abs(nextDecay - prev.decayProgress) >= 0.005 ||
        (nextDecay === 1 && prev.decayProgress !== 1) ||
        Math.abs(nextFlow - prev.waterFlow) >= 0.002 ||
        (nextFlow === 0) !== (prev.waterFlow === 0) ||
        Math.abs(nextMoist - prev.localMoisture) >= 0.005 ||
        Math.abs(nextNutr - prev.nutrientBoost) >= 0.005;

      if (changed) {
        const flags = (n.alive ? NODE_FLAG_ALIVE : 0) | (n.isTip ? NODE_FLAG_TIP : 0);
        updatedNodes.push([
          n.id,
          flags,
          nextRadius,
          nextDecay,
          nextFlow,
          nextMoist,
          nextNutr,
          nextSevered,
        ]);
        prev.alive = n.alive;
        prev.isTip = n.isTip;
        prev.severedAtSec = nextSevered;
        prev.radius = nextRadius;
        prev.decayProgress = nextDecay;
        prev.waterFlow = nextFlow;
        prev.localMoisture = nextMoist;
        prev.nutrientBoost = nextNutr;
      }
    }

    const removedNodeIds: number[] = [];
    for (const id of this.trackedNodes.keys()) {
      if (!seenIds.has(id)) {
        removedNodeIds.push(id);
        this.trackedNodes.delete(id);
      }
    }

    const delta: WorldDelta = {
      simTimeSec: state.simTimeSec,
      lastTickAtMs: state.lastTickAtMs,
      nextNodeId: state.nextNodeId,
      nextWormId: state.nextWormId,
      nextDropletId: state.nextDropletId,
      mushroom: state.mushroom,
    };

    const hasWorms = state.worms.length > 0;
    if (hasWorms || this.prevHadWorms) {
      delta.worms = state.worms;
      this.prevHadWorms = hasWorms;
    }

    if (!this.prevWeather || !weatherEqual(this.prevWeather, state.weather)) {
      delta.weather = state.weather;
      this.prevWeather = { ...state.weather, rainingStations: [...state.weather.rainingStations] };
    }

    if (!this.prevCounters || !countersEqual(this.prevCounters, state.counters)) {
      delta.counters = state.counters;
      this.prevCounters = { ...state.counters };
    }

    if (grids) delta.grids = grids;
    if (addedNodes.length > 0) delta.addedNodes = addedNodes;
    if (removedNodeIds.length > 0) delta.removedNodeIds = removedNodeIds;
    if (updatedNodes.length > 0) delta.updatedNodes = updatedNodes;

    this.syncBookkeeping(state);

    const msg: WsServerMessage = { type: 'delta', bootId: this.bootId, prevSeq, seq, delta };
    const serialized = JSON.stringify(msg);
    this.history.push({ prevSeq, seq, serialized });
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    return { prevSeq, seq, serialized };
  }

  getDeltasSince(clientSeq: number): string[] | null {
    if (!this.initialized) return null;
    if (clientSeq === this.currentSeq) return [];
    if (clientSeq > this.currentSeq || this.history.length === 0) return null;
    const earliestPrev = this.history[0]!.prevSeq;
    if (clientSeq < earliestPrev) return null;

    const out: string[] = [];
    let expected = clientSeq;
    for (let i = 0; i < this.history.length; i++) {
      const entry = this.history[i]!;
      if (entry.prevSeq === expected) {
        out.push(entry.serialized);
        expected = entry.seq;
      }
    }
    return expected === this.currentSeq ? out : null;
  }

  private syncBookkeeping(state: WorldState): void {
    this.lastSyncedSimTimeSec = state.simTimeSec;
    this.lastSyncedShakeCount = state.mushroom.shakeCount;
    this.lastSyncedWeatherFetchedAtMs = state.weather.fetchedAtMs;
  }
}

export function applyWorldDelta(
  state: WorldState,
  delta: WorldDelta,
): { gridsChanged: boolean; nodesChanged: boolean } {
  const dtSimSec = Math.max(0, delta.simTimeSec - state.simTimeSec);
  state.simTimeSec = delta.simTimeSec;
  state.lastTickAtMs = delta.lastTickAtMs;
  state.nextNodeId = delta.nextNodeId;
  state.nextWormId = delta.nextWormId;
  state.nextDropletId = delta.nextDropletId;
  state.mushroom = delta.mushroom;

  if (delta.worms !== undefined) state.worms = delta.worms;
  if (delta.weather !== undefined) state.weather = delta.weather;
  if (delta.counters !== undefined) state.counters = delta.counters;

  let gridsChanged = false;
  if (delta.grids) {
    if (delta.grids.m !== undefined) {
      applyGridPatch(state.moisture, delta.grids.m);
      gridsChanged = true;
    }
    if (delta.grids.f !== undefined) {
      applyGridPatch(state.fertilizer, delta.grids.f);
      gridsChanged = true;
    }
    if (delta.grids.b !== undefined) {
      applyGridPatch(state.burrow, delta.grids.b);
      gridsChanged = true;
    }
    if (delta.grids.r !== undefined) {
      applyGridPatch(state.rootDepletion, delta.grids.r);
      gridsChanged = true;
    }
  }

  let nodesChanged = false;
  if (delta.removedNodeIds && delta.removedNodeIds.length > 0) {
    const removed = new Set(delta.removedNodeIds);
    state.nodes = state.nodes.filter((n) => !removed.has(n.id));
    nodesChanged = true;
  }

  if (dtSimSec > 0) {
    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i]!;
      if (n.alive) n.ageSec += dtSimSec;
    }
  }

  if (delta.updatedNodes && delta.updatedNodes.length > 0) {
    const nodeById = new Map<number, MyceliumNode>();
    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i]!;
      nodeById.set(n.id, n);
    }
    for (let i = 0; i < delta.updatedNodes.length; i++) {
      const [id, flags, radius, decayProgress, waterFlow, localMoisture, nutrientBoost, severedAtSec] =
        delta.updatedNodes[i]!;
      const node = nodeById.get(id);
      if (!node) continue;
      node.alive = (flags & NODE_FLAG_ALIVE) !== 0;
      node.isTip = (flags & NODE_FLAG_TIP) !== 0;
      node.radius = radius;
      node.decayProgress = decayProgress;
      node.waterFlow = waterFlow;
      node.localMoisture = localMoisture;
      node.nutrientBoost = nutrientBoost;
      node.severedAtSec = severedAtSec;
    }
    nodesChanged = true;
  }

  if (delta.addedNodes && delta.addedNodes.length > 0) {
    for (let i = 0; i < delta.addedNodes.length; i++) {
      state.nodes.push(delta.addedNodes[i]!);
    }
    nodesChanged = true;
  }

  return { gridsChanged, nodesChanged };
}
