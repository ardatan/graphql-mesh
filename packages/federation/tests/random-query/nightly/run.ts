import { explains } from '../check/cause.js';
import { checkGenerated, findFailure, reduceFailures, type Failure } from '../check/failure.js';
import { readKnownFailures } from '../fixed-set/knownFailures.js';
import type { SchemaName } from '../subgraphs/schemas/index.js';

export interface FoundFailure extends Failure {
  seed: number;
  /** Number of the generated query that this one was reduced from. */
  index: number;
}

/** Failures of one schema that look like they have the same cause. */
export interface FailureGroup {
  schema: SchemaName;
  cause: string;
  count: number;
  /** The smallest ones. */
  examples: FoundFailure[];
}

export interface SchemaReport {
  schema: SchemaName;
  unique: number;
  wrong: number;
  /** Failures that no listed known failure explains. */
  newGroups: FailureGroup[];
  /** Files of known failures that are right now. */
  fixedFiles: string[];
}

export interface NightlyReport {
  seed: number;
  count: number;
  schemas: SchemaReport[];
}

const EXAMPLES = 3;

/**
 * The causes of the known failures that still fail. A fixed one explains nothing any more, so
 * when its cause shows up again later, that is reported as new.
 */
export async function knownCauses(schema: SchemaName): Promise<Set<string>> {
  const causes = new Set<string>();
  for (const { reduced } of readKnownFailures([schema])) {
    for (const query of reduced) {
      const failure = await findFailure(schema, query);
      if (failure) {
        causes.add(failure.cause);
      }
    }
  }
  return causes;
}

export async function runSchema(
  schema: SchemaName,
  seed: number,
  count: number,
): Promise<SchemaReport> {
  const known = await knownCauses(schema);
  const groups = new Map<string, FailureGroup>();
  let unique = 0;
  let wrong = 0;
  for await (const { index, query, problems } of checkGenerated(schema, seed, count)) {
    unique++;
    if (!problems.length) {
      continue;
    }
    wrong++;
    for (const failure of await reduceFailures(schema, query, problems)) {
      const { cause } = failure;
      if ([...known].some(name => explains(name, cause))) {
        continue;
      }
      const group = groups.get(cause) ?? { schema, cause, count: 0, examples: [] };
      groups.set(cause, group);
      group.count++;
      if (!group.examples.some(example => example.query === failure.query)) {
        group.examples = [...group.examples, { ...failure, seed, index }]
          .sort((a, b) => a.query.length - b.query.length)
          .slice(0, EXAMPLES);
      }
    }
  }

  const fixedFiles: string[] = [];
  for (const { query, file } of readKnownFailures([schema])) {
    if (!(await findFailure(schema, query))) {
      fixedFiles.push(file);
    }
  }
  return { schema, unique, wrong, newGroups: mergeGroups([...groups.values()]), fixedFiles };
}

/** Joins groups that another group explains, the most frequent ones first. */
function mergeGroups(groups: readonly FailureGroup[]): FailureGroup[] {
  const merged: FailureGroup[] = [];
  for (const group of [...groups].sort((a, b) => a.cause.length - b.cause.length)) {
    const other = merged.find(({ cause }) => explains(cause, group.cause));
    if (other) {
      other.count += group.count;
    } else {
      merged.push({ ...group });
    }
  }
  return merged.sort((a, b) => b.count - a.count);
}
