import { andRunIf } from '../../../runIf.js';
import { RESOLVE_TO_RSS_ALIAS_PREFIX } from '../../resolveTo/config.js';
import { anyGate, gateCovers, type Gate } from './gates.js';
import { scopeCovers, type TypeScope } from './scopes.js';

export type Remaps = Record<string, string>;
/** Concrete types at each depth that varies. Types in one set share the same suppliers. */
export type Types = ReadonlyMap<number, ReadonlySet<string>>;
export type Entry = { types: Types; remaps: Remaps };

export type Occurrence = { id: number; name: string; scope: TypeScope; gate: Gate };
type Dep = { expected: string; suppliers: Occurrence[] };
/** A field of the fetch that has requirements. `selected` is absent when it is always there. */
export type Owner = { index: number; selected?: Occurrence[]; gate: Gate; deps: Dep[] };

/** Lower ranks win: the expected name, then an alias allocated for it, then any other alias. */
function rank(name: string, expected: string): string {
  if (name === expected) {
    return '0';
  }
  return (name.startsWith(RESOLVE_TO_RSS_ALIAS_PREFIX) ? '1' : '2') + name;
}

/** Drop occurrences that an earlier, preferred one covers in both types and gates. */
function uncovered(occurrences: Occurrence[]): Occurrence[] {
  const covers = (a: Occurrence, b: Occurrence) =>
    scopeCovers(a.scope, b.scope) && gateCovers(a.gate, b.gate);
  const kept: Occurrence[] = [];
  for (const occurrence of occurrences) {
    if (kept.some(k => covers(k, occurrence))) {
      continue;
    }
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i]!.name === occurrence.name && covers(occurrence, kept[i]!)) {
        kept.splice(i, 1);
      }
    }
    kept.push(occurrence);
  }
  return kept;
}

export function sortedSuppliers(suppliers: Occurrence[], expected: string): Occurrence[] {
  return suppliers
    .map(s => [rank(s.name, expected), s] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, s]) => s);
}

function suppliedName({ expected, suppliers }: Dep, consumer: Gate): string {
  const gates = new Map<string, Gate>();
  for (const { name, gate } of suppliers) {
    gates.set(name, gates.has(name) ? anyGate([gates.get(name), gate]) : gate);
  }
  for (const [name, gate] of gates) {
    if (gateCovers(gate, consumer)) {
      return name;
    }
  }
  return suppliers[0]?.name ?? expected;
}

function remapsOf(owners: Owner[]): Remaps {
  const remaps: Remaps = Object.create(null);
  const seen = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const { selected, gate, deps } of owners) {
    const consumer = selected ? andRunIf(gate, anyGate(selected.map(s => s.gate))) : gate;
    for (const dep of deps) {
      const supplied = suppliedName(dep, consumer);
      const previous = seen.get(dep.expected);
      if (previous != null && previous !== supplied) {
        ambiguous.add(dep.expected);
      }
      seen.set(dep.expected, supplied);
      if (supplied !== dep.expected) {
        remaps[dep.expected] = supplied;
      }
    }
  }
  for (const name of ambiguous) {
    delete remaps[name];
  }
  return remaps;
}

function occurrencesOf(owners: Owner[]): Occurrence[] {
  return owners.flatMap(o => [...(o.selected ?? []), ...o.deps.flatMap(d => d.suppliers)]);
}

function pruned(owners: Owner[], keep: (o: Occurrence) => boolean, depth: number): Owner[] {
  const strip = (list: Occurrence[]) =>
    uncovered(
      list.filter(keep).map(o => {
        if (!o.scope.has(depth)) {
          return o;
        }
        const scope = new Map(o.scope);
        scope.delete(depth);
        return { ...o, scope };
      }),
    );
  return owners.flatMap(owner => {
    const selected = owner.selected && strip(owner.selected);
    if (selected && !selected.length) {
      return [];
    }
    const deps = owner.deps.map(d => ({ expected: d.expected, suppliers: strip(d.suppliers) }));
    return [{ ...owner, selected, deps }];
  });
}

function stateKey(owners: Owner[]): string {
  return owners
    .map(
      o =>
        `${o.index}=${o.selected?.map(s => s.id).join(',') ?? '*'}:${o.deps.map(d => d.suppliers.map(s => s.id).join(',')).join(';')}`,
    )
    .join('|');
}

/**
 * Remaps for each combination of types along a path. Depths are decided one at a time, and a
 * depth whose types all lead to the same remaps adds no entries.
 */
export function decideRemaps(
  owners: Owner[],
  typesAt: (depth: number) => ReadonlySet<string> | undefined,
  depthCount: number,
): Entry[] {
  const memo = new Map<string, Entry[]>();
  const decide = (state: Owner[], from: number): Entry[] => {
    if (!state.length) {
      return [];
    }
    const key = `${from}#${stateKey(state)}`;
    const known = memo.get(key);
    if (known) {
      return known;
    }
    const occurrences = occurrencesOf(state);
    let result: Entry[] | undefined;
    for (let depth = from; depth <= depthCount && !result; depth++) {
      const scopes = occurrences.flatMap(({ scope }) => scope.get(depth) ?? []);
      if (!scopes.length) {
        continue;
      }
      const all = typesAt(depth);
      if (!all) {
        continue;
      }
      const candidates = all.size ? all : new Set(scopes.flatMap(scope => [...scope]));
      // Types that the same scopes admit behave alike, so they share one branch.
      const groups = new Map<string, Set<string>>();
      for (const type of candidates) {
        const admits = scopes.map(scope => (scope.has(type) ? '1' : '0')).join('');
        const group = groups.get(admits) ?? new Set<string>();
        group.add(type);
        groups.set(admits, group);
      }
      const branches = [...groups.values()].map(types => {
        const type = types.values().next().value!;
        const next = pruned(state, ({ scope }) => scope.get(depth)?.has(type) ?? true, depth);
        return { types, entries: decide(next, depth + 1) };
      });
      const first = branches[0]?.entries ?? [];
      const signature = (entries: Entry[]) =>
        JSON.stringify(entries.map(e => [[...e.types].map(([d, t]) => [d, [...t]]), e.remaps]));
      const same = signature(first);
      if (branches.every(b => b.entries === first || signature(b.entries) === same)) {
        result = first;
        break;
      }
      result = branches.flatMap(({ types, entries }) =>
        entries.map(e => ({ types: new Map(e.types).set(depth, types), remaps: e.remaps })),
      );
    }
    result ??= [{ types: new Map(), remaps: remapsOf(state) }];
    memo.set(key, result);
    return result;
  };
  return decide(
    pruned(owners, () => true, -1),
    1,
  );
}
