export interface Random {
  /** A number in `[0, 1)`. */
  next(): number;
  int(max: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/** FNV-1a with a final mix, so that neighbouring inputs give unrelated outputs. */
export function hash(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const char of parts.join('\u0000')) {
    h = Math.imul(h ^ char.codePointAt(0)!, 16777619);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Mulberry32. */
export function createRandom(seed: number): Random {
  let state = seed | 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(next() * max);
  return {
    next,
    int,
    chance: probability => next() < probability,
    pick: items => items[int(items.length)]!,
  };
}
