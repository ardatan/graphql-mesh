import { fork } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { print } from 'graphql';
import { compare } from './check/compare.js';
import { writeKnownFailure } from './fixed-set/knownFailures.js';
import { acceptCurrent, prune } from './fixed-set/update.js';
import { createGitHubClient } from './nightly/github.js';
import { updateIssue } from './nightly/issue.js';
import { renderSummary } from './nightly/markdown.js';
import { runSchema, type NightlyReport, type SchemaReport } from './nightly/run.js';
import { parseValid } from './queries/generate.js';
import { DATA_SETS } from './subgraphs/data.js';
import { SCHEMA_NAMES, type SchemaName } from './subgraphs/schemas/index.js';
import { EXECUTORS, getWorld } from './subgraphs/world.js';

const USAGE = `Usage: yarn random-query <command>

  check <schema> '<query>'       Show what each executor answers and which requests it sends
  prune                          Remove the known failures that are right now
  accept [--seed N --count N]    Accept the current results of the fixed set as its baseline.
                                 With a seed and a count, generate its queries anew
  nightly [--seed N] [--count N] [--output FILE] [--record]
                                 Check new queries. --record lists new failures as known
  report FILE                    Bring the GitHub issue up to date with a nightly report

Schemas: ${SCHEMA_NAMES.join(', ')}`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: 'string' },
    count: { type: 'string' },
    output: { type: 'string' },
    record: { type: 'boolean' },
    /** Used by `nightly` to run each schema in a process of its own. */
    'only-schema': { type: 'string' },
  },
});
const [command, ...args] = positionals;

async function main() {
  switch (command) {
    case 'check':
      return check(toSchemaName(args[0]), args[1] ?? '');
    case 'prune':
      return prune();
    case 'accept':
      return acceptCurrent(
        values.seed || values.count
          ? { seed: toNumber('seed', values.seed), count: toNumber('count', values.count) }
          : undefined,
      );
    case 'nightly':
      return nightly();
    case 'report':
      return report(args[0]!);
    default:
      throw new Error(USAGE);
  }
}

async function check(schema: SchemaName, query: string) {
  const world = getWorld(schema);
  const document = parseValid(world.publicSchema, query);
  if (!document) {
    throw new Error(`Not a valid query for ${schema}`);
  }
  console.log(print(document));
  for (const data of DATA_SETS) {
    const expected = await world.reference(document, data);
    console.log(`\nData set ${data.name}, variables ${JSON.stringify(data.variables)}`);
    for (const executor of EXECUTORS) {
      const actual = await world.mesh(executor, document, data);
      const difference = compare(expected, actual);
      console.log(`  ${executor}: ${difference ? `wrong ${difference.kind}` : 'right'}`);
      if (difference) {
        process.exitCode = 1;
        const { data, errors, mistakes } = actual;
        console.log(`    expected ${JSON.stringify(expected)}`);
        console.log(`    got      ${JSON.stringify({ data, errors })}`);
        mistakes.forEach(mistake => console.log(`    bad request: ${mistake}`));
        for (const { subgraph, query, variables = {} } of actual.requests) {
          const text = query.replace(/\s+/g, ' ');
          console.log(`    ${subgraph}: ${text} ${JSON.stringify(variables)}`);
        }
      }
    }
  }
}

async function nightly() {
  const seed = values.seed ? toNumber('seed', values.seed) : Date.now() % 2 ** 31;
  const count = toNumber('count', values.count ?? '3000');
  const onlySchema = values['only-schema'];
  if (onlySchema) {
    const result = await runSchema(toSchemaName(onlySchema), seed, count);
    await new Promise(resolve => process.send!(result, resolve));
    return;
  }

  console.log(`Seed ${seed}, ${count} queries per schema`);
  const result: NightlyReport = {
    seed,
    count,
    schemas: await Promise.all(SCHEMA_NAMES.map(schema => runInProcess(schema, seed, count))),
  };
  const summary = renderSummary(result);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (values.output) {
    writeFileSync(values.output, JSON.stringify(result));
  }
  if (values.record) {
    for (const { examples } of result.schemas.flatMap(schema => schema.newGroups)) {
      const [example] = examples;
      await writeKnownFailure(example!.schema, example!.query, example!.problems, [example!]);
    }
  }
}

function runInProcess(schema: SchemaName, seed: number, count: number): Promise<SchemaReport> {
  return new Promise((resolve, reject) => {
    const child = fork(process.argv[1]!, [
      'nightly',
      `--only-schema=${schema}`,
      `--seed=${seed}`,
      `--count=${count}`,
    ]);
    let result: SchemaReport | undefined;
    child.on('message', message => {
      result = message as SchemaReport;
    });
    child.on('error', reject);
    child.on('exit', code =>
      result ? resolve(result) : reject(new Error(`${schema} stopped with exit code ${code}`)),
    );
  });
}

async function report(file: string) {
  const { GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_RUN_ID } = process.env;
  if (!GITHUB_REPOSITORY || !GITHUB_TOKEN || !GITHUB_RUN_ID) {
    throw new Error('This command runs in the nightly workflow only');
  }
  const message = await updateIssue(
    createGitHubClient(GITHUB_REPOSITORY, GITHUB_TOKEN),
    JSON.parse(readFileSync(file, 'utf8')),
    `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  );
  console.log(message);
}

function toSchemaName(name: string | undefined): SchemaName {
  const schema = SCHEMA_NAMES.find(other => other === name);
  if (!schema) {
    throw new Error(`Unknown schema ${name}\n\n${USAGE}`);
  }
  return schema;
}

function toNumber(name: string, value: string | undefined): number {
  const number = Number(value);
  if (!value || !Number.isSafeInteger(number) || number < 0) {
    throw new Error(`--${name} must be a whole number`);
  }
  return number;
}

main().then(
  () => process.exit(),
  error => {
    console.error(error);
    process.exit(1);
  },
);
