import { queryRockCollision, sampleSurfaceY, type GeologyProfile } from './geology';
import { clamp, lerp } from './noise';
import {
  WORLD_DEPTH_MM,
  WORLD_HALF_WIDTH_MM,
  type MyceliumNode,
  type WorldState,
} from './types';

export const STRAND_FLOATS = 16;
export const MAX_MYCELIUM_STRANDS = 24000;

export const STRAND_KIND_CORD = 0;
export const STRAND_KIND_ANASTOMOSIS = 1;
export const STRAND_KIND_HYPHA = 2;

export const CAP_BIT_START_MITER = 1;
export const CAP_BIT_END_MITER = 2;

function hashU32(x: number): number {
  let v = x >>> 0;
  v ^= v >>> 16;
  v = Math.imul(v, 0x7feb352d) >>> 0;
  v ^= v >>> 15;
  v = Math.imul(v, 0x846ca68b) >>> 0;
  v ^= v >>> 16;
  return v >>> 0;
}

function hash01(a: number, b: number, c: number): number {
  const h = hashU32(Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 17, 0xc2b2ae35) ^ c);
  return h / 4294967296;
}

function mapCordRadius(nodeRadius: number, branchOrder: number): number {
  const orderScale = branchOrder === 0 ? 1.0 : branchOrder === 1 ? 0.82 : 0.66;
  return clamp((0.10 + Math.pow(Math.max(0.05, nodeRadius), 0.78) * 0.25) * orderScale, 0.085, 0.58);
}

interface StrandEmitter {
  buf: Float32Array;
  count: number;
  maxCount: number;
  emit(
    x0: number,
    y0: number,
    cx: number,
    cy: number,
    x1: number,
    y1: number,
    r0: number,
    r1: number,
    alive: number,
    decay: number,
    flow: number,
    kind: number,
    cumLen0: number,
    cumLen1: number,
    capFlags: number,
    strandSeed: number,
  ): void;
}

function createEmitter(buf: Float32Array, maxCount: number): StrandEmitter {
  return {
    buf,
    count: 0,
    maxCount,
    emit(
      x0,
      y0,
      cx,
      cy,
      x1,
      y1,
      r0,
      r1,
      alive,
      decay,
      flow,
      kind,
      cumLen0,
      cumLen1,
      capFlags,
      strandSeed,
    ) {
      if (this.count >= this.maxCount) return;
      const off = this.count * STRAND_FLOATS;
      this.buf[off] = x0;
      this.buf[off + 1] = y0;
      this.buf[off + 2] = cx;
      this.buf[off + 3] = cy;
      this.buf[off + 4] = x1;
      this.buf[off + 5] = y1;
      this.buf[off + 6] = r0;
      this.buf[off + 7] = r1;
      this.buf[off + 8] = alive;
      this.buf[off + 9] = decay;
      this.buf[off + 10] = flow;
      this.buf[off + 11] = kind;
      this.buf[off + 12] = cumLen0;
      this.buf[off + 13] = cumLen1;
      this.buf[off + 14] = capFlags;
      this.buf[off + 15] = strandSeed;
      this.count++;
    },
  };
}

function isValidSoilPoint(geology: GeologyProfile, x: number, y: number, marginMm = 0.6): boolean {
  if (x <= -WORLD_HALF_WIDTH_MM + 4 || x >= WORLD_HALF_WIDTH_MM - 4) return false;
  if (y >= WORLD_DEPTH_MM - 6) return false;
  const surf = sampleSurfaceY(x, geology.seed);
  if (y <= surf + 1.8) return false;
  return !queryRockCollision(geology, x, y, marginMm).hit;
}

function emitBranchingHyphaTree(
  emitter: StrandEmitter,
  geology: GeologyProfile,
  startX: number,
  startY: number,
  parentTangent: number,
  targetAngle: number,
  baseLen: number,
  baseRadius: number,
  depth: number,
  maxDepth: number,
  seedKey: number,
  flow: number,
  cumBase: number,
  branchProb: number,
): void {
  if (depth > maxDepth || emitter.count >= emitter.maxCount) return;

  const h0 = hash01(seedKey, depth * 31 + 3, geology.seed);
  const h1 = hash01(seedKey, depth * 31 + 7, geology.seed);
  const h2 = hash01(seedKey, depth * 31 + 11, geology.seed);
  const h3 = hash01(seedKey, depth * 31 + 19, geology.seed);

  const len = baseLen * (0.74 + h0 * 0.52);
  const angle = targetAngle + (h1 - 0.5) * 0.28;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let endX = startX + dx * len;
  let endY = startY + dy * len;

  if (!isValidSoilPoint(geology, endX, endY, 0.5)) {
    const altAngle = angle + (h2 < 0.5 ? 0.52 : -0.52);
    endX = startX + Math.cos(altAngle) * len * 0.72;
    endY = startY + Math.sin(altAngle) * len * 0.72;
    if (!isValidSoilPoint(geology, endX, endY, 0.5)) return;
  }

  const segDx = endX - startX;
  const segDy = endY - startY;
  const segLen = Math.hypot(segDx, segDy);
  if (segLen < 0.6) return;

  // Tangent-aligned Bezier control point: forks peel off smoothly along parentTangent (zero lightning-bolt kinks!)
  const pull = segLen * (0.42 + h2 * 0.16);
  const perpX = -segDy / segLen;
  const perpY = segDx / segLen;
  const organicSway = (h3 - 0.5) * segLen * 0.24;
  const cx = startX + Math.cos(parentTangent) * pull + perpX * organicSway;
  const cy = startY + Math.sin(parentTangent) * pull + perpY * organicSway;

  if (!isValidSoilPoint(geology, cx, cy, 0.35)) return;

  const r0 = baseRadius;
  const r1 = depth === maxDepth ? Math.max(0.014, baseRadius * 0.30) : Math.max(0.020, baseRadius * 0.66);
  const isTerminal = depth === maxDepth;

  emitter.emit(
    startX,
    startY,
    cx,
    cy,
    endX,
    endY,
    r0,
    r1,
    1,
    0,
    flow * 0.55,
    STRAND_KIND_HYPHA,
    cumBase,
    cumBase + segLen,
    isTerminal ? 0 : CAP_BIT_END_MITER,
    h3,
  );

  if (depth >= maxDepth) return;

  const forks = h0 < branchProb ? 2 : 1;
  const endTangent = Math.atan2(endY - cy, endX - cx);

  if (forks === 2) {
    const spread = 0.28 + h1 * 0.36;
    emitBranchingHyphaTree(
      emitter,
      geology,
      endX,
      endY,
      endTangent,
      endTangent - spread * (0.72 + h2 * 0.48),
      len * 0.78,
      r1,
      depth + 1,
      maxDepth,
      seedKey * 3 + 11,
      flow * 0.75,
      cumBase + segLen,
      branchProb * 0.85,
    );
    emitBranchingHyphaTree(
      emitter,
      geology,
      endX,
      endY,
      endTangent,
      endTangent + spread * (0.72 + h3 * 0.48),
      len * 0.74,
      r1,
      depth + 1,
      maxDepth,
      seedKey * 3 + 29,
      flow * 0.75,
      cumBase + segLen,
      branchProb * 0.85,
    );
  } else {
    emitBranchingHyphaTree(
      emitter,
      geology,
      endX,
      endY,
      endTangent,
      endTangent + (h2 - 0.5) * 0.38,
      len * 0.80,
      r1,
      depth + 1,
      maxDepth,
      seedKey * 3 + 17,
      flow * 0.8,
      cumBase + segLen,
      branchProb * 0.82,
    );
  }
}

export function buildMyceliumStrands(
  state: WorldState,
  geology: GeologyProfile,
  outBuf: Float32Array,
  maxStrands = MAX_MYCELIUM_STRANDS,
): number {
  const emitter = createEmitter(outBuf, maxStrands);
  const nodes = state.nodes;
  if (nodes.length === 0) return 0;

  const nodeById = new Map<number, MyceliumNode>();
  const childrenById = new Map<number, MyceliumNode[]>();

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    nodeById.set(n.id, n);
    if (n.parentId >= 0) {
      let arr = childrenById.get(n.parentId);
      if (!arr) {
        arr = [];
        childrenById.set(n.parentId, arr);
      }
      arr.push(n);
    }
  }

  // Choose one primary continuation child per node so chains form seamless C1 quadratic Beziers
  const primaryChildOf = new Map<number, MyceliumNode>();
  const isPrimaryChild = new Set<number>();

  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i]!;
    if (p.parentId < 0) continue; // root node spawns independent primary cords
    const kids = childrenById.get(p.id);
    if (!kids || kids.length === 0) continue;
    let best: MyceliumNode | null = null;
    for (let k = 0; k < kids.length; k++) {
      const c = kids[k]!;
      if (c.alive !== p.alive) continue;
      if (!best || (c.branchOrder === p.branchOrder && best.branchOrder !== p.branchOrder)) {
        best = c;
      }
    }
    if (best) {
      primaryChildOf.set(p.id, best);
      isPrimaryChild.add(best.id);
    }
  }

  const rootNode = nodes.find((n) => n.parentId < 0) ?? nodes[0]!;

  // 1. CONTINUOUS C1 MIDPOINT QUADRATIC BEZIER CORDS (decaying first, then alive)
  for (let pass = 0; pass < 2; pass++) {
    const wantAlive = pass === 1;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (n.alive !== wantAlive || n.parentId < 0) continue;
      const p = nodeById.get(n.parentId);
      if (!p) continue;

      const rP = mapCordRadius(p.radius, p.branchOrder);
      const rN = mapCordRadius(n.radius, n.branchOrder);
      const rMid = (rP + rN) * 0.5;
      const cumMid = (p.cumulativeLength + n.cumulativeLength) * 0.5;
      const aliveF = n.alive ? 1 : 0;
      const flow = n.waterFlow;
      const seedF = hash01(n.id, p.id, geology.seed);

      const isSeveredGap = p.alive && !n.alive;
      const contChild = primaryChildOf.get(n.id);
      const hasMidStart = isPrimaryChild.has(n.id) && !isSeveredGap;

      // Start half-segment for chain roots / side branches / severed gaps (p -> midpoint(p, n))
      if (!hasMidStart) {
        const startT = isSeveredGap ? 0.28 : 0.0;
        const sx = lerp(p.x, n.x, startT);
        const sy = lerp(p.y, n.y, startT);
        const mx = contChild ? (p.x + n.x) * 0.5 : n.x;
        const my = contChild ? (p.y + n.y) * 0.5 : n.y;

        // Curve organically out of parent's direction
        const segLen = Math.hypot(mx - sx, my - sy);
        const bend = (seedF - 0.5) * Math.min(segLen * 0.26, 2.2);
        const perpX = segLen > 0.01 ? -(my - sy) / segLen : 0;
        const perpY = segLen > 0.01 ? (mx - sx) / segLen : 0;
        let cx = (sx + mx) * 0.5 + perpX * bend;
        let cy = (sy + my) * 0.5 + perpY * bend;

        if (p.parentId < 0) {
          // Taper cords softly at the crown nexus so no bulbous white blob forms
          const rStart = Math.min(rP * 0.72, 0.24);
          const rEnd = contChild ? rMid : n.isTip ? Math.max(0.06, rN * 0.35) : rN;
          emitter.emit(
            sx,
            sy,
            cx,
            cy,
            mx,
            my,
            rStart,
            rEnd,
            aliveF,
            n.decayProgress,
            flow,
            STRAND_KIND_CORD,
            p.cumulativeLength,
            contChild ? cumMid : n.cumulativeLength,
            contChild ? CAP_BIT_END_MITER : 0,
            seedF,
          );
        } else {
          // Side branch smoothly departing from parent cord
          const tangentPull = Math.min(segLen * 0.35, 2.0);
          cx = sx + p.dirX * tangentPull * 0.55 + (mx - sx) * 0.45 + perpX * bend * 0.5;
          cy = sy + p.dirY * tangentPull * 0.55 + (my - sy) * 0.45 + perpY * bend * 0.5;
          const rStart = Math.min(rP * 0.85, rN * 1.12);
          const rEnd = contChild ? rMid : n.isTip ? Math.max(0.055, rN * 0.35) : rN;
          emitter.emit(
            sx,
            sy,
            cx,
            cy,
            mx,
            my,
            rStart,
            rEnd,
            aliveF,
            n.decayProgress,
            flow,
            STRAND_KIND_CORD,
            lerp(p.cumulativeLength, n.cumulativeLength, startT),
            contChild ? cumMid : n.cumulativeLength,
            (isSeveredGap ? 0 : CAP_BIT_START_MITER) | (contChild ? CAP_BIT_END_MITER : 0),
            seedF,
          );
        }
      }

      // Main C1-continuous quadratic Bezier spanning midpoint(p, n) -> control(n) -> midpoint(n, contChild)
      if (contChild) {
        const m0x = (p.x + n.x) * 0.5;
        const m0y = (p.y + n.y) * 0.5;
        const m1x = (n.x + contChild.x) * 0.5;
        const m1y = (n.y + contChild.y) * 0.5;
        const rNext = mapCordRadius(contChild.radius, contChild.branchOrder);
        const rMidNext = (rN + rNext) * 0.5;
        const cumNext = (n.cumulativeLength + contChild.cumulativeLength) * 0.5;

        emitter.emit(
          m0x,
          m0y,
          n.x,
          n.y,
          m1x,
          m1y,
          rMid,
          rMidNext,
          aliveF,
          n.decayProgress,
          flow,
          STRAND_KIND_CORD,
          cumMid,
          cumNext,
          CAP_BIT_START_MITER | CAP_BIT_END_MITER,
          seedF,
        );
      } else if (hasMidStart) {
        // Terminal half-segment: midpoint(p, n) -> tip n
        const m0x = (p.x + n.x) * 0.5;
        const m0y = (p.y + n.y) * 0.5;
        const segLen = Math.hypot(n.x - m0x, n.y - m0y);
        const perpX = segLen > 0.01 ? -(n.y - m0y) / segLen : 0;
        const perpY = segLen > 0.01 ? (n.x - m0x) / segLen : 0;
        const bend = (seedF - 0.5) * Math.min(segLen * 0.25, 1.4);
        const cx = (m0x + n.x) * 0.5 + perpX * bend;
        const cy = (m0y + n.y) * 0.5 + perpY * bend;
        const rTip = n.isTip ? Math.max(0.045, rN * 0.32) : rN * 0.65;

        emitter.emit(
          m0x,
          m0y,
          cx,
          cy,
          n.x,
          n.y,
          rMid,
          rTip,
          aliveF,
          n.decayProgress,
          flow,
          STRAND_KIND_CORD,
          cumMid,
          n.cumulativeLength,
          CAP_BIT_START_MITER,
          seedF,
        );
      }
    }
  }

  // 2. BIOLOGICAL ANASTOMOSES (cross-linking bridges between nearby non-adjacent cords)
  const cellSize = 24;
  const grid = new Map<number, MyceliumNode[]>();
  const aliveNodes: MyceliumNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (!n.alive || n.parentId < 0) continue;
    aliveNodes.push(n);
    const gx = Math.floor((n.x + WORLD_HALF_WIDTH_MM) / cellSize);
    const gy = Math.floor(n.y / cellSize);
    const key = (gx + 512) * 2048 + (gy + 512);
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(n);
  }

  const areCloseInTree = (a: MyceliumNode, b: MyceliumNode): boolean => {
    if (a.id === b.id || a.parentId === b.id || b.parentId === a.id) return true;
    if (a.parentId === b.parentId && a.parentId > 1) return true;
    const pa = nodeById.get(a.parentId);
    const pb = nodeById.get(b.parentId);
    if (pa && (pa.parentId === b.id || (pb && pa.id === pb.parentId))) return true;
    if (pb && pb.parentId === a.id) return true;
    return false;
  };

  const emittedPairs = new Set<number>();
  const bridgeBudget = Math.min(700, Math.max(24, Math.floor(aliveNodes.length * 1.4)));
  let bridgeCount = 0;

  for (let i = 0; i < aliveNodes.length && bridgeCount < bridgeBudget; i++) {
    const a = aliveNodes[i]!;
    const gx = Math.floor((a.x + WORLD_HALF_WIDTH_MM) / cellSize);
    const gy = Math.floor(a.y / cellSize);
    let localLinks = 0;

    for (let dy = -1; dy <= 1 && localLinks < 2; dy++) {
      for (let dx = -1; dx <= 1 && localLinks < 2; dx++) {
        const bucket = grid.get((gx + dx + 512) * 2048 + (gy + dy + 512));
        if (!bucket) continue;
        for (let j = 0; j < bucket.length && localLinks < 2; j++) {
          const b = bucket[j]!;
          if (b.id <= a.id) continue;
          if (areCloseInTree(a, b)) continue;

          const d = Math.hypot(b.x - a.x, b.y - a.y);
          if (d < 3.2 || d > 22.0) continue;

          const pairHash = hash01(a.id, b.id, geology.seed ^ 0x51a7);
          const acceptProb = d < 10 ? 0.52 : d < 16 ? 0.30 : 0.16;
          if (pairHash > acceptProb) continue;

          const pairKey = a.id * 100003 + b.id;
          if (emittedPairs.has(pairKey)) continue;

          const perpX = -(b.y - a.y) / d;
          const perpY = (b.x - a.x) / d;
          const arch = (hash01(b.id, a.id, geology.seed ^ 0x1337) - 0.5) * d * 0.42;
          const cx = (a.x + b.x) * 0.5 + perpX * arch;
          const cy = (a.y + b.y) * 0.5 + perpY * arch;

          if (!isValidSoilPoint(geology, cx, cy, 0.5)) continue;
          const q1x = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
          const q1y = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
          if (!isValidSoilPoint(geology, q1x, q1y, 0.45)) continue;

          emittedPairs.add(pairKey);
          const bridgeR = clamp(Math.min(mapCordRadius(a.radius, a.branchOrder), mapCordRadius(b.radius, b.branchOrder)) * 0.46, 0.055, 0.14);
          const flow = (a.waterFlow + b.waterFlow) * 0.45;

          emitter.emit(
            a.x,
            a.y,
            cx,
            cy,
            b.x,
            b.y,
            bridgeR * 1.15,
            bridgeR * 0.95,
            1,
            0,
            flow,
            STRAND_KIND_ANASTOMOSIS,
            a.cumulativeLength,
            a.cumulativeLength + d,
            0,
            pairHash,
          );

          // Tiny delicate offshoot hypha sprouting off the anastomosis bridge
          if (pairHash < 0.22 && emitter.count < maxStrands - 12) {
            const bridgeTan = Math.atan2(b.y - a.y, b.x - a.x);
            const shootAngle = Math.atan2(perpY, perpX) + (pairHash < 0.11 ? 0 : Math.PI);
            emitBranchingHyphaTree(
              emitter,
              geology,
              cx,
              cy,
              bridgeTan,
              shootAngle,
              4.2,
              bridgeR * 0.65,
              0,
              1,
              a.id * 97 + b.id * 13,
              flow,
              a.cumulativeLength + d * 0.5,
              0.55,
            );
          }

          localLinks++;
          bridgeCount++;
        }
      }
    }
  }

  // 3. DELICATE LATERAL HUMUS COLONIZATION MAT AROUND THE CROWN
  // Spread origins organically across the upper humus pad (no pointy A-frame apex!)
  const crownScale = clamp(0.68 + Math.log2(1 + aliveNodes.length) * 0.18, 0.72, 1.45);
  const crownRays = 16;
  for (let r = 0; r < crownRays; r++) {
    const side = r % 2 === 0 ? -1 : 1;
    const idx = Math.floor(r / 2);
    const h = hash01(r + 101, 777, geology.seed);
    const hY = hash01(r + 313, 557, geology.seed);
    const baseSlope = 0.04 + (idx / (crownRays / 2)) * 0.68 + (h - 0.5) * 0.14;
    const angle = side < 0 ? Math.PI - baseSlope : baseSlope;
    // Anchor origins smoothly along the upper neck and flanks of the humus plexus
    const sx = rootNode.x + side * (1.2 + idx * 1.15 + h * 2.2);
    const sy = rootNode.y + 1.2 + idx * 1.4 + hY * 3.5;
    if (!isValidSoilPoint(geology, sx, sy, 0.3)) continue;

    emitBranchingHyphaTree(
      emitter,
      geology,
      sx,
      sy,
      angle + (h - 0.5) * 0.15,
      angle,
      (6.4 + (idx % 3) * 2.1) * crownScale,
      0.075,
      0,
      3,
      9001 + r * 53,
      rootNode.waterFlow * 0.6,
      0,
      0.72,
    );
  }

  // 4. FINE BRANCHING HYPHAL FANS AT GROWING TIPS & ALONG CORD MARGINS
  const tipCount = aliveNodes.filter((n) => n.isTip).length;
  const fanDensityScale = clamp(1.0 - Math.max(0, tipCount - 40) / 260, 0.45, 1.0);

  for (let i = 0; i < aliveNodes.length; i++) {
    if (emitter.count >= maxStrands - 32) break;
    const n = aliveNodes[i]!;
    const heading = Math.atan2(n.dirY, n.dirX);
    const cordR = mapCordRadius(n.radius, n.branchOrder);

    if (n.isTip) {
      // Feathery multi-generation hyphal fan fanning out from every active growing front
      const fanBranches = tipCount > 90 ? 3 : 4;
      const maxGen = tipCount > 110 ? 1 : 2;
      for (let f = 0; f < fanBranches; f++) {
        const frac = (f / (fanBranches - 1)) * 2 - 1;
        const spread = frac * (0.62 + hash01(n.id, f, geology.seed) * 0.26);
        const len = (5.2 + (1 - Math.abs(frac) * 0.35) * 3.8) * (0.75 + 0.35 * fanDensityScale);
        emitBranchingHyphaTree(
          emitter,
          geology,
          n.x,
          n.y,
          heading,
          heading + spread,
          len,
          clamp(cordR * 0.36, 0.036, 0.095),
          0,
          maxGen,
          n.id * 193 + f * 37,
          n.waterFlow,
          n.cumulativeLength,
          0.68,
        );
      }
    } else {
      // Delicate lateral absorbing micro-hyphae radiating from cord sides into surrounding soil
      const hSide = hash01(n.id, 409, geology.seed);
      const lateralProb = (n.branchOrder === 0 ? 0.82 : n.branchOrder === 1 ? 0.58 : 0.35) * fanDensityScale;
      if (hSide < lateralProb) {
        const count = hSide < lateralProb * 0.45 ? 2 : 1;
        const firstSign = hash01(n.id, 19, geology.seed) < 0.5 ? -1 : 1;
        for (let s = 0; s < count; s++) {
          const sign = s === 0 ? firstSign : -firstSign;
          const outAngle = heading + sign * (0.72 + hash01(n.id, 61 + s, geology.seed) * 0.62);
          const maxGen = aliveNodes.length > 260 ? 1 : 2;
          emitBranchingHyphaTree(
            emitter,
            geology,
            n.x,
            n.y,
            heading + sign * 0.28,
            outAngle,
            4.8 + hash01(n.id, 83 + s, geology.seed) * 4.4,
            clamp(cordR * 0.30, 0.032, 0.082),
            0,
            maxGen,
            n.id * 257 + s * 71,
            n.waterFlow * 0.7,
            n.cumulativeLength,
            0.62,
          );
        }
      }
    }
  }

  return emitter.count;
}
