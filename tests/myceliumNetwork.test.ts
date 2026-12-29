import { describe, expect, test } from 'bun:test';
import { queryRockCollision } from '../src/shared/geology';
import {
  buildMyceliumStrands,
  MAX_MYCELIUM_STRANDS,
  STRAND_FLOATS,
  STRAND_KIND_ANASTOMOSIS,
  STRAND_KIND_CORD,
  STRAND_KIND_HYPHA,
} from '../src/shared/myceliumNetwork';
import { advanceWorldFast, createInitialWorld, DEFAULT_WORLD_SEED } from '../src/shared/simulation';

describe('Biological mycelium network generator', () => {
  test('generates C1 cords, rock-free anastomoses, and branching hyphal fans without NaN', () => {
    const { state, geology } = createInitialWorld(
      DEFAULT_WORLD_SEED,
      Date.parse('2026-12-28T12:00:00Z'),
    );
    advanceWorldFast(state, geology, 2 * 86400, 300);

    const buf = new Float32Array(MAX_MYCELIUM_STRANDS * STRAND_FLOATS);
    const count = buildMyceliumStrands(state, geology, buf, MAX_MYCELIUM_STRANDS);

    expect(count).toBeGreaterThan(state.nodes.length * 2);
    expect(count).toBeLessThanOrEqual(MAX_MYCELIUM_STRANDS);

    let cords = 0;
    let anastomoses = 0;
    let hyphae = 0;

    for (let i = 0; i < count; i++) {
      const off = i * STRAND_FLOATS;
      for (let f = 0; f < STRAND_FLOATS; f++) {
        expect(Number.isFinite(buf[off + f]!)).toBe(true);
      }
      const x0 = buf[off]!;
      const y0 = buf[off + 1]!;
      const cx = buf[off + 2]!;
      const cy = buf[off + 3]!;
      const x1 = buf[off + 4]!;
      const y1 = buf[off + 5]!;
      const r0 = buf[off + 6]!;
      const r1 = buf[off + 7]!;
      const kind = buf[off + 11]!;

      expect(r0).toBeGreaterThan(0);
      expect(r1).toBeGreaterThan(0);

      if (kind === STRAND_KIND_CORD) cords++;
      else if (kind === STRAND_KIND_ANASTOMOSIS) {
        anastomoses++;
        // Anastomosis midpoints must never cut through solid rocks
        const midX = 0.25 * x0 + 0.5 * cx + 0.25 * x1;
        const midY = 0.25 * y0 + 0.5 * cy + 0.25 * y1;
        expect(queryRockCollision(geology, midX, midY, 0.1).hit).toBe(false);
      } else if (kind === STRAND_KIND_HYPHA) {
        hyphae++;
        expect(queryRockCollision(geology, x1, y1, 0.1).hit).toBe(false);
      }
    }

    expect(cords).toBeGreaterThan(20);
    expect(anastomoses).toBeGreaterThan(10);
    expect(hyphae).toBeGreaterThan(100);
  });
});
