import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateGeology, type GeologyProfile } from '../shared/geology';
import {
  advanceWorldFast,
  createInitialWorld,
  DEFAULT_WORLD_SEED,
  deserializeWorld,
  serializeWorld,
  WORLD_VERSION,
} from '../shared/simulation';
import type { SerializedWorldState, WorldState } from '../shared/types';

export function getStateFilePath(dataDir: string): string {
  return join(dataDir, 'world.json');
}

export function loadOrCreateWorld(
  dataDir: string,
  nowMs = Date.now(),
): { state: WorldState; geology: GeologyProfile } {
  const filePath = getStateFilePath(dataDir);
  if (existsSync(filePath)) {
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as SerializedWorldState;
      if (raw && raw.version === WORLD_VERSION && Array.isArray(raw.nodes)) {
        const state = deserializeWorld(raw);
        const geology = generateGeology(state.seed);
        // Catch up any offline gap smoothly while preserving realistic biology
        const offlineSec = Math.min(72 * 3600, Math.max(0, (nowMs - state.lastTickAtMs) / 1000));
        if (offlineSec > 2) {
          advanceWorldFast(state, geology, offlineSec, 120);
          state.lastTickAtMs = nowMs;
        }
        return { state, geology };
      }
    } catch (err) {
      console.warn('[store] Failed to load persisted world, creating fresh world:', err);
    }
  }

  return createInitialWorld(DEFAULT_WORLD_SEED, nowMs);
}

export function saveWorldAtomic(dataDir: string, state: WorldState): void {
  const filePath = getStateFilePath(dataDir);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  const payload = JSON.stringify(serializeWorld(state));
  writeFileSync(tmpPath, payload, 'utf8');
  renameSync(tmpPath, filePath);
}
