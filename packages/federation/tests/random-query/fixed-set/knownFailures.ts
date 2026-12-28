import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROBLEM_KINDS, type Problem, type ProblemKind } from '../check/compare.js';
import { describeProblem, type Failure } from '../check/failure.js';
import { normalizeQuery } from '../queries/generate.js';
import { hash } from '../queries/random.js';
import { SCHEMA_NAMES, type SchemaName } from '../subgraphs/schemas/index.js';
import { EXECUTORS, type ExecutorName } from '../subgraphs/world.js';
import { writeFormatted } from './writeFormatted.js';

/**
 * A query that Mesh is known to answer wrong. Each one is a file of its own, so pull requests
 * that fix different queries, or the same one, delete files and never conflict.
 */
export interface KnownFailure {
  schema: SchemaName;
  query: string;
  file: string;
  kinds: Partial<Record<ExecutorName, ProblemKind>>;
  /** Smaller queries that fail for the same reason, or the query itself when it is small enough. */
  reduced: string[];
}

const directory = fileURLToPath(new URL('known-failures', import.meta.url));

const fileOf = (schema: SchemaName, query: string) =>
  join(directory, schema, `${hash(query).toString(16).padStart(8, '0')}.graphql`);

export function readKnownFailures(schemas: readonly SchemaName[] = SCHEMA_NAMES): KnownFailure[] {
  return schemas.flatMap(schema => {
    if (!existsSync(join(directory, schema))) {
      return [];
    }
    return readdirSync(join(directory, schema)).map(name => {
      const file = join(directory, schema, name);
      const text = readFileSync(file, 'utf8');
      const kinds = EXECUTORS.flatMap(executor => {
        const kind = new RegExp(
          `^# wrong (${PROBLEM_KINDS.join('|')}) from ${executor},`,
          'm',
        ).exec(text)?.[1];
        return kind ? [[executor, kind as ProblemKind]] : [];
      });
      const query = normalizeQuery(text);
      const smaller = [...text.matchAll(/^# smaller: (.*)$/gm)].map(([, reduced]) => reduced!);
      return {
        schema,
        query,
        file,
        kinds: Object.fromEntries(kinds),
        reduced: smaller.length ? smaller : [query],
      };
    });
  });
}

/**
 * @param problems of the query itself
 * @param failures the same failure with smaller queries, for the person who reads the file
 */
export async function writeKnownFailure(
  schema: SchemaName,
  query: string,
  problems: readonly Problem[],
  failures: readonly Failure[],
): Promise<void> {
  const smaller = failures.filter(failure => failure.query !== query);
  const comments = [
    ...problems.map(problem => `wrong ${problem.kind} from ${describeProblem(problem)}`),
    ...failures.map(failure => `cause: ${failure.cause}`),
    ...smaller.map(failure => `smaller: ${failure.query}`),
  ];
  // Error messages can have several lines.
  const lines = [...comments.map(comment => `# ${comment.replace(/\s+/g, ' ')}`), query];
  const file = fileOf(schema, query);
  mkdirSync(dirname(file), { recursive: true });
  await writeFormatted(file, lines.join('\n'), 'graphql');
}

export function removeKnownFailure({ file }: Pick<KnownFailure, 'file'>): void {
  rmSync(file, { force: true });
}
