import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SchemaName } from '../subgraphs/schemas/index.js';
import { EXECUTORS, type ExecutorName } from '../subgraphs/world.js';
import { writeFormatted } from './writeFormatted.js';

/**
 * The queries that every pull request runs, each with the number of requests that `execute` and
 * the backbone executor sent when it was added. The number is null where the answer was wrong.
 *
 * The queries are stored, so a change to the generator does not change what a pull request runs.
 */
export type FixedSet = Map<string, Record<ExecutorName, number | null>>;

const fileOf = (schema: SchemaName) =>
  fileURLToPath(new URL(`queries/${schema}.json`, import.meta.url));

export function readFixedSet(schema: SchemaName): FixedSet {
  if (!existsSync(fileOf(schema))) {
    return new Map();
  }
  const entries: Record<string, [number | null, number | null]> = JSON.parse(
    readFileSync(fileOf(schema), 'utf8'),
  );
  return new Map(
    Object.entries(entries).map(([query, [execute, backbone]]) => [query, { execute, backbone }]),
  );
}

export async function writeFixedSet(schema: SchemaName, set: FixedSet): Promise<void> {
  const entries = [...set].map(([query, counts]) => [query, EXECUTORS.map(name => counts[name])]);
  await writeFormatted(fileOf(schema), JSON.stringify(Object.fromEntries(entries)), 'json');
}
