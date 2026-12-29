import { describe, expect, test } from 'bun:test';
import {
  advanceWorldFast,
  createInitialWorld,
  DEFAULT_WORLD_SEED,
  deserializeWorld,
  serializeWorld,
  shakeMushroom,
  stepWorld,
} from '../src/shared/simulation';
import {
  applyWorldDelta,
  formatSyncHeader,
  parseSyncHeader,
  WorldSyncTracker,
  type WsServerMessage,
} from '../src/shared/sync';
import { GRID_H, GRID_W, type WorldState } from '../src/shared/types';

function assertGridsByteIdentical(a: WorldState, b: WorldState): void {
  const len = GRID_W * GRID_H;
  const pairs: Array<[Float32Array, Float32Array]> = [
    [a.moisture, b.moisture],
    [a.fertilizer, b.fertilizer],
    [a.burrow, b.burrow],
    [a.rootDepletion, b.rootDepletion],
  ];
  for (const [ga, gb] of pairs) {
    for (let i = 0; i < len; i++) {
      const qa = Math.round(Math.max(0, Math.min(1, ga[i]!)) * 255);
      const qb = Math.round(Math.max(0, Math.min(1, gb[i]!)) * 255);
      if (qa !== qb) {
        throw new Error(`Grid mismatch at index ${i}: ${qa} !== ${qb}`);
      }
    }
  }
}

describe('WorldSyncTracker delta protocol', () => {
  test('header format and parse roundtrip', () => {
    const header = formatSyncHeader('abc12345', 42);
    expect(parseSyncHeader(header)).toEqual({ bootId: 'abc12345', seq: 42 });
    expect(parseSyncHeader(null)).toBeNull();
    expect(parseSyncHeader('invalid')).toBeNull();
    expect(parseSyncHeader('abc:-1')).toBeNull();
  });

  test('deltas keep client grids byte-identical and nodes synchronized across growth, rain, worms, and shakes', () => {
    const { state: serverState, geology } = createInitialWorld(
      DEFAULT_WORLD_SEED,
      Date.parse('2026-12-28T12:00:00Z'),
    );
    advanceWorldFast(serverState, geology, 3 * 86400, 300);

    const tracker = new WorldSyncTracker('boot-test', 20);
    tracker.resetBaseline(serverState);

    const clientState = deserializeWorld(serializeWorld(serverState));
    let clientSeq = tracker.seq;

    // Trigger rain, add a foraging worm targeting a live root, and step through 30 ticks
    serverState.weather.raining = true;
    serverState.weather.rainIntensityMmH = 3.2;
    serverState.weather.humidity = 0.94;

    const targetNode = serverState.nodes.find((n) => n.alive && n.cumulativeLength > 35);
    expect(targetNode).toBeDefined();
    serverState.worms.push({
      id: serverState.nextWormId++,
      points: Array.from({ length: 14 }, (_, i) => ({
        x: targetNode!.x - 4 - i * 3.8,
        y: targetNode!.y,
      })),
      heading: 0,
      speedMmPerSec: 2.5,
      radiusMm: 3.0,
      phase: 0,
      state: 'foraging',
      ageSec: 15,
      maxLifeSec: 240,
      rootsEaten: 0,
      lengthCarvedMm: 0,
      targetDepthMm: targetNode!.y,
    });

    let totalDeltaBytes = 0;
    let totalFullBytes = 0;

    for (let tick = 0; tick < 30; tick++) {
      stepWorld(serverState, geology, 2, serverState.lastTickAtMs + 2000);
      if (tick === 10) {
        shakeMushroom(serverState, serverState.lastTickAtMs);
      }
      if (tick === 20) {
        serverState.weather.raining = false;
        serverState.weather.rainIntensityMmH = 0;
        serverState.weather.fetchedAtMs += 600_000;
      }

      const fullBytes = JSON.stringify({ type: 'snapshot', state: serializeWorld(serverState) }).length;
      const { serialized } = tracker.advance(serverState);
      totalFullBytes += fullBytes;
      totalDeltaBytes += serialized.length;

      const msg = JSON.parse(serialized) as WsServerMessage;
      expect(msg.type).toBe('delta');
      if (msg.type !== 'delta') throw new Error('expected delta');
      expect(msg.prevSeq).toBe(clientSeq);
      applyWorldDelta(clientState, msg.delta);
      clientSeq = msg.seq;

      assertGridsByteIdentical(serverState, clientState);
      expect(clientState.nodes.length).toBe(serverState.nodes.length);
      expect(clientState.mushroom.shakeCount).toBe(serverState.mushroom.shakeCount);
      expect(clientState.counters.totalRootsSevered).toBe(serverState.counters.totalRootsSevered);
    }

    for (let i = 0; i < serverState.nodes.length; i++) {
      const sNode = serverState.nodes[i]!;
      const cNode = clientState.nodes[i]!;
      expect(cNode.id).toBe(sNode.id);
      expect(cNode.alive).toBe(sNode.alive);
      expect(cNode.isTip).toBe(sNode.isTip);
      expect(Math.abs(cNode.radius - sNode.radius)).toBeLessThan(0.005);
      expect(Math.abs(cNode.decayProgress - sNode.decayProgress)).toBeLessThan(0.01);
      expect(Math.abs(cNode.waterFlow - sNode.waterFlow)).toBeLessThan(0.005);
      expect(Math.abs(cNode.localMoisture - sNode.localMoisture)).toBeLessThan(0.01);
    }

    // Verify massive bandwidth reduction (>50x smaller on average)
    expect(totalFullBytes / totalDeltaBytes).toBeGreaterThan(50);
  });

  test('reconnect catchup replays missed deltas within history window and falls back when expired', () => {
    const { state, geology } = createInitialWorld(
      DEFAULT_WORLD_SEED,
      Date.parse('2026-12-28T12:00:00Z'),
    );
    const tracker = new WorldSyncTracker('boot-catchup', 5);
    const startSeq = tracker.resetBaseline(state);
    const laggingClient = deserializeWorld(serializeWorld(state));

    for (let i = 0; i < 4; i++) {
      stepWorld(state, geology, 2, state.lastTickAtMs + 2000);
      tracker.advance(state);
    }

    const missed = tracker.getDeltasSince(startSeq);
    expect(missed).not.toBeNull();
    expect(missed!.length).toBe(4);
    for (const raw of missed!) {
      const msg = JSON.parse(raw) as WsServerMessage;
      if (msg.type === 'delta') applyWorldDelta(laggingClient, msg.delta);
    }
    assertGridsByteIdentical(state, laggingClient);
    expect(laggingClient.simTimeSec).toBe(state.simTimeSec);

    // Advance past ring buffer capacity -> requires fresh snapshot
    for (let i = 0; i < 6; i++) {
      stepWorld(state, geology, 2, state.lastTickAtMs + 2000);
      tracker.advance(state);
    }
    expect(tracker.getDeltasSince(startSeq)).toBeNull();
    expect(tracker.getDeltasSince(tracker.seq)).toEqual([]);
  });
});
