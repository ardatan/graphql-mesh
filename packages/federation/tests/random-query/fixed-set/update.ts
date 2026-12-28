import { relative } from 'node:path';
import { checkQuery, type CheckResult } from '../check/compare.js';
import { checkGenerated, findFailure, reduceFailures } from '../check/failure.js';
import { normalizeQuery, parseValid } from '../queries/generate.js';
import { SCHEMA_NAMES, type SchemaName } from '../subgraphs/schemas/index.js';
import { EXECUTORS, getWorld } from '../subgraphs/world.js';
import { readFixedSet, writeFixedSet, type FixedSet } from './fixedSet.js';
import { readKnownFailures, removeKnownFailure, writeKnownFailure } from './knownFailures.js';
import { PINNED } from './pinned.js';

/** Removes the known failures that are right now, and changes nothing else. */
export async function prune(): Promise<void> {
  const known = readKnownFailures();
  let removed = 0;
  for (const failure of known) {
    if (!(await findFailure(failure.schema, failure.query))) {
      removeKnownFailure(failure);
      console.log(`Removed ${relative(process.cwd(), failure.file)}`);
      removed++;
    }
  }
  console.log(`${removed} removed, ${known.length - removed} left`);
}

/**
 * Accepts what Mesh does now: writes the request counts, and lists every wrong query of the fixed
 * set as a known failure. With a seed and a count it starts over with new queries and an empty
 * list of known failures.
 */
export async function acceptCurrent(generate?: { seed: number; count: number }): Promise<void> {
  for (const schema of SCHEMA_NAMES) {
    if (generate) {
      readKnownFailures([schema]).forEach(removeKnownFailure);
    }
    const results = new Map<string, CheckResult>();
    for (const query of generate ? PINNED[schema] : readFixedSet(schema).keys()) {
      const { publicSchema } = getWorld(schema);
      const document = parseValid(publicSchema, query);
      if (!document) {
        throw new Error(`Not a valid query for ${schema}: ${query}`);
      }
      results.set(normalizeQuery(query), await checkQuery(getWorld(schema), document));
    }
    if (generate) {
      for await (const { query, ...result } of checkGenerated(
        schema,
        generate.seed,
        generate.count,
      )) {
        results.set(query, result);
      }
    }
    await acceptResults(schema, results);
  }
}

async function acceptResults(
  schema: SchemaName,
  results: ReadonlyMap<string, CheckResult>,
): Promise<void> {
  const previous = new Map(readKnownFailures([schema]).map(known => [known.query, known]));
  const set: FixedSet = new Map();
  let wrong = 0;
  for (const [query, { problems, requests }] of results) {
    const counts = EXECUTORS.map(executor => [
      executor,
      problems.some(problem => problem.executor === executor) ? null : requests[executor],
    ]);
    set.set(query, Object.fromEntries(counts));
    if (problems.length) {
      wrong++;
      await writeKnownFailure(
        schema,
        query,
        problems,
        await reduceFailures(schema, query, problems),
      );
    } else if (previous.has(query)) {
      removeKnownFailure(previous.get(query)!);
    }
  }
  await writeFixedSet(schema, set);
  console.log(`${schema}: ${set.size} queries, ${wrong} known failures`);
}
