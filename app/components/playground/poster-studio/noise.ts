// Seeded randomness for the brushes. Every random choice a stroke makes
// (grain, scatter, jitter) comes from its seed and its place along the
// path, so a stroke draws the same on screen, in a replay after an edit and
// in the exported PNG.

/** A well-mixed hash of a seed and an integer, as a number in [0, 1). */
export function hashUnit(seed: number, index: number): number {
  let h =
    Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index | 0, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** The same, for a point on an integer lattice. */
export function hash2(seed: number, x: number, y: number): number {
  return hashUnit(seed ^ Math.imul(x | 0, 0x27d4eb2d), y);
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * Value noise along a line: smooth, in [0, 1], one feature per unit. With
 * a period it repeats every `period` units, so it can go round a circle.
 */
export function noise1(seed: number, x: number, period = 0): number {
  const i = Math.floor(x);
  const wrap = (n: number) => (period ? ((n % period) + period) % period : n);
  const a = hashUnit(seed, wrap(i));
  const b = hashUnit(seed, wrap(i + 1));
  return a + (b - a) * smooth(x - i);
}

/** Value noise on a plane: smooth, in [0, 1], one feature per unit. */
export function noise2(seed: number, x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = smooth(x - i);
  const fy = smooth(y - j);
  const a = hash2(seed, i, j);
  const b = hash2(seed, i + 1, j);
  const c = hash2(seed, i, j + 1);
  const d = hash2(seed, i + 1, j + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** A seeded generator of numbers in [0, 1) (mulberry32). */
export function random(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh seed for a new stroke. */
export const newSeed = () => (Math.random() * 0x7fffffff) | 0;
