import { describe, expect, test } from 'bun:test';
import { computePragueAstronomy } from '../src/shared/astronomy';
import { queryRockCollision } from '../src/shared/geology';
import { computeWorldMetrics } from '../src/shared/metrics';
import {
  advanceWorldFast,
  createInitialWorld,
  DEFAULT_WORLD_SEED,
  deserializeWorld,
  serializeWorld,
  shakeMushroom,
  stepWorld,
} from '../src/shared/simulation';
import { GRID_H, GRID_W, SoilMaterial } from '../src/shared/types';

describe('Czech astronomy', () => {
  test('Prague midday vs midnight altitude and lunar illumination', () => {
    const noonPrague = Date.parse('2026-06-21T10:30:00Z'); // ~12:30 CEST
    const midnightPrague = Date.parse('2026-12-28T23:00:00Z'); // 00:00 CET

    const dayAstro = computePragueAstronomy(noonPrague);
    const nightAstro = computePragueAstronomy(midnightPrague);

    expect(dayAstro.sunAltitudeDeg).toBeGreaterThan(55);
    expect(dayAstro.daylight).toBeGreaterThan(0.95);
    expect(nightAstro.sunAltitudeDeg).toBeLessThan(-45);
    expect(nightAstro.daylight).toBe(0);
    expect(nightAstro.moonIllumination).toBeGreaterThan(0.5);
    expect(nightAstro.moonAltitudeDeg).toBeGreaterThan(5);
  });
});

describe('Biological & hydrological invariants', () => {
  test('Day 0 starts invisible above ground with nascent subterranean mycelium', () => {
    const { state, geology } = createInitialWorld(DEFAULT_WORLD_SEED, Date.parse('2026-12-28T12:00:00Z'));
    const metrics = computeWorldMetrics(state, geology, state.lastTickAtMs);

    expect(state.mushroom.heightMm).toBe(0);
    expect(state.mushroom.capRadiusMm).toBe(0);
    expect(metrics.fruitingBody.visibleAboveGround).toBe(false);
    expect(state.nodes.length).toBe(5);
    expect(geology.rocks.length).toBeGreaterThan(35);
    expect(geology.stats.sandPct).toBeGreaterThan(1);
    expect(geology.stats.clayPct).toBeGreaterThan(10);
    expect(geology.stats.granitePct + geology.stats.sandstonePct).toBeGreaterThan(5);
  });

  test('Mushroom grows realistically over 6 days, consumes real soil water, and never penetrates granite rocks', () => {
    const { state, geology } = createInitialWorld(DEFAULT_WORLD_SEED, Date.parse('2026-12-28T12:00:00Z'));

    // After 10 hours: still subterranean colonization, roots starting to spread
    advanceWorldFast(state, geology, 10 * 3600, 300);
    expect(state.mushroom.heightMm).toBe(0);
    expect(state.nodes.length).toBeGreaterThan(8);

    // After 3 days: clearly visible growing button/bell mushroom + branching root system
    advanceWorldFast(state, geology, 62 * 3600, 300);
    expect(state.mushroom.heightMm).toBeGreaterThan(12);
    expect(state.mushroom.capRadiusMm).toBeGreaterThan(4);
    expect(state.mushroom.totalWaterConsumedMl).toBeGreaterThan(0.5);

    // After 6 days: mature lush fruiting body + wild deep branching roots!
    advanceWorldFast(state, geology, 72 * 3600, 300);
    const metrics = computeWorldMetrics(state, geology, state.lastTickAtMs);

    expect(state.mushroom.heightMm).toBeGreaterThan(80);
    expect(state.mushroom.capRadiusMm).toBeGreaterThan(38);
    expect(state.mushroom.capOpenness).toBeGreaterThan(0.75);
    expect(metrics.mycelium.totalLengthMm).toBeGreaterThan(1000);
    expect(metrics.mycelium.branchCount).toBeGreaterThan(30);
    expect(metrics.mycelium.maxDepthMm).toBeGreaterThan(120);
    expect(metrics.mycelium.absorptionZoneAreaCm2).toBeGreaterThan(10);

    // Strict geology invariant: NO mycelium node penetrates inside a solid rock!
    for (const node of state.nodes) {
      const hit = queryRockCollision(geology, node.x, node.y, 0.2);
      expect(hit.hit).toBe(false);
    }
  });

  test('Rain wets soil top-down progressively and forms shakeable droplets on mushroom cap', () => {
    const { state, geology } = createInitialWorld(DEFAULT_WORLD_SEED, Date.parse('2026-12-28T12:00:00Z'));
    advanceWorldFast(state, geology, 5 * 86400, 300);

    const beforeMetrics = computeWorldMetrics(state, geology, state.lastTickAtMs);
    const beforeTop = beforeMetrics.hydrology.topsoilMoisturePct;

    state.weather.raining = true;
    state.weather.rainIntensityMmH = 3.5;
    state.weather.humidity = 0.94;
    advanceWorldFast(state, geology, 3600, 60);

    const afterMetrics = computeWorldMetrics(state, geology, state.lastTickAtMs);
    expect(afterMetrics.hydrology.topsoilMoisturePct).toBeGreaterThan(beforeTop + 3);
    expect(state.mushroom.droplets.length).toBeGreaterThan(3);

    const initialDrops = state.mushroom.droplets.length;
    const detached = shakeMushroom(state, state.lastTickAtMs + 1000);
    expect(detached.length).toBeGreaterThan(0);
    expect(state.mushroom.droplets.length).toBeLessThan(initialDrops);
    expect(state.mushroom.shakeCount).toBe(1);
  });

  test('Earthworms carve collapsing tunnels, chew roots, and severed roots decay into organic fertilizer', () => {
    const { state, geology } = createInitialWorld(DEFAULT_WORLD_SEED, Date.parse('2026-12-28T12:00:00Z'));
    advanceWorldFast(state, geology, 4 * 86400, 300);

    // Pick a live root node well below the protected crown
    const targetNode = state.nodes.find((n) => n.alive && n.cumulativeLength > 45);
    expect(targetNode).toBeDefined();

    // Place a foraging worm aimed right across that live root
    const pts = Array.from({ length: 14 }, (_, i) => ({
      x: targetNode!.x - 5 - i * 3.8,
      y: targetNode!.y,
    }));
    state.worms.push({
      id: 777,
      points: pts,
      heading: 0,
      speedMmPerSec: 2.5,
      radiusMm: 3.0,
      phase: 0,
      state: 'foraging',
      ageSec: 20,
      maxLifeSec: 200,
      rootsEaten: 0,
      lengthCarvedMm: 0,
      targetDepthMm: targetNode!.y,
    });

    const fertBefore = state.counters.totalFertilizerGeneratedMg;
    const severedBefore = state.counters.totalRootsSevered;

    // Step 10 seconds so worm burrows right through the root
    stepWorld(state, geology, 10, state.lastTickAtMs + 10000);
    expect(state.counters.totalRootsSevered).toBeGreaterThan(severedBefore);

    // Verify burrow was carved
    let maxBurrow = 0;
    for (let i = 0; i < state.burrow.length; i++) {
      if (state.burrow[i]! > maxBurrow) maxBurrow = state.burrow[i]!;
    }
    expect(maxBurrow).toBeGreaterThan(0.5);

    // Advance 7 hours: severed roots decay into fertilizer & tunnels backfill naturally
    advanceWorldFast(state, geology, 7 * 3600, 300);
    expect(state.counters.totalFertilizerGeneratedMg).toBeGreaterThan(fertBefore);
    expect(state.counters.totalRootsComposted).toBeGreaterThan(0);

    // Verify serialization roundtrip preserves state cleanly
    const roundtrip = deserializeWorld(serializeWorld(state));
    expect(roundtrip.nodes.length).toBe(state.nodes.length);
    expect(roundtrip.moisture.length).toBe(GRID_W * GRID_H);
    expect(roundtrip.mushroom.heightMm).toBeCloseTo(state.mushroom.heightMm, 4);
    expect(geology.materials[0]).toBe(SoilMaterial.Air);
  });
});
