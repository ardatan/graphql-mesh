import { generateQuery, parseValid } from '../queries/generate.js';
import type { SchemaName } from '../subgraphs/schemas/index.js';
import { getWorld } from '../subgraphs/world.js';
import { describeCause } from './cause.js';
import { checkQuery, type Problem } from './compare.js';
import { reduceQuery } from './reduce.js';

/** A small query that Mesh answers wrong. */
export interface Failure {
  schema: SchemaName;
  query: string;
  cause: string;
  problems: Problem[];
}

/** The failure of a query as it is, or `undefined` when it is right or no longer valid. */
export async function findFailure(schema: SchemaName, query: string): Promise<Failure | undefined> {
  const world = getWorld(schema);
  const document = parseValid(world.publicSchema, query);
  const problems = document ? (await checkQuery(world, document)).problems : [];
  return problems.length
    ? { schema, query, problems, cause: describeCause(world, query, problems) }
    : undefined;
}

/**
 * The failures of a query, reduced. Both executors can fail for their own reason, so this gives
 * a second failure when the first one does not show the problem of both.
 */
export async function reduceFailures(
  schema: SchemaName,
  query: string,
  problems: readonly Problem[],
): Promise<Failure[]> {
  const failures: Failure[] = [];
  for (const problem of problems) {
    const isCovered = failures.some(failure =>
      failure.problems.some(p => p.executor === problem.executor && p.kind === problem.kind),
    );
    if (!isCovered) {
      const reduced = await reduceQuery(getWorld(schema), query, problem);
      failures.push((await findFailure(schema, reduced))!);
    }
  }
  return failures;
}

/** Generates queries and checks every new one. */
export async function* checkGenerated(schema: SchemaName, seed: number, count: number) {
  const world = getWorld(schema);
  const seen = new Set<string>();
  for (let index = 0; index < count; index++) {
    const { query, document } = generateQuery(world, seed, index);
    if (!seen.has(query)) {
      seen.add(query);
      yield { index, query, ...(await checkQuery(world, document)) };
    }
  }
}

export function reproduceCommand({ schema, query }: Pick<Failure, 'schema' | 'query'>): string {
  return `yarn random-query check ${schema} '${query}'`;
}

export function describeProblem({ executor, data, path, expected, actual }: Problem): string {
  return `${executor}, data set ${data}, ${path || 'data'}: expected ${expected}, got ${actual}`;
}
