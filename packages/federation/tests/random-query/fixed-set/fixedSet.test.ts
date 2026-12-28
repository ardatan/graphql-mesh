import { checkQuery, isWorse, type Problem } from '../check/compare.js';
import { describeProblem, reproduceCommand } from '../check/failure.js';
import { parseValid } from '../queries/generate.js';
import { SCHEMA_NAMES } from '../subgraphs/schemas/index.js';
import { EXECUTORS, getWorld } from '../subgraphs/world.js';
import { readFixedSet } from './fixedSet.js';
import { readKnownFailures } from './knownFailures.js';

describe('fixed set of random queries', () => {
  it.each(SCHEMA_NAMES)(
    'gets no new wrong answer on %s',
    async schema => {
      const world = getWorld(schema);
      const known = new Map(readKnownFailures([schema]).map(failure => [failure.query, failure]));
      const newlyWrong: string[] = [];
      const right: string[] = [];
      const slower: string[] = [];

      for (const [query, baseline] of readFixedSet(schema)) {
        const { problems, requests } = await checkQuery(
          world,
          parseValid(world.publicSchema, query)!,
        );
        const command = reproduceCommand({ schema, query });
        const isNew = ({ executor, kind }: Problem) =>
          isWorse(kind, known.get(query)?.kinds[executor]);
        if (problems.some(isNew)) {
          newlyWrong.push([command, ...problems.filter(isNew).map(describeProblem)].join('\n  '));
        }
        if (!problems.length && known.has(query)) {
          right.push(command);
        }
        for (const executor of EXECUTORS) {
          const before = baseline[executor];
          const isRight = !problems.some(problem => problem.executor === executor);
          if (isRight && before !== null && requests[executor] > before) {
            slower.push(`${command} (${executor}: ${before} -> ${requests[executor]})`);
          }
        }
      }

      if (right.length) {
        notify(
          `${right.length} known failures on ${schema} are right now. Remove them with: yarn random-query prune`,
          right,
        );
      }
      if (slower.length) {
        notify(
          `${slower.length} queries on ${schema} send more subgraph requests than before. If that is intended, run: yarn random-query accept`,
          slower,
        );
      }
      expect(newlyWrong).toEqual([]);
    },
    120_000,
  );
});

/** Shows something that is worth a look but fails nothing. On GitHub it becomes an annotation. */
function notify(title: string, lines: readonly string[]) {
  const text = [title, ...lines.slice(0, 20)].join('\n');
  process.stderr.write(
    process.env.GITHUB_ACTIONS
      ? `\n::warning::${text.replaceAll('%', '%25').replaceAll('\n', '%0A')}\n`
      : `\n${text}\n`,
  );
}
