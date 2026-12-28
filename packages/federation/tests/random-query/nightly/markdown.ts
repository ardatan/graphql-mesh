import { relative } from 'node:path';
import { describeProblem, reproduceCommand } from '../check/failure.js';
import type { FailureGroup, NightlyReport } from './run.js';

export function renderGroup({ schema, cause, count, examples }: FailureGroup): string {
  // Causes can contain names like `@requires`, which outside of code would mention a person.
  const found = count > examples.length ? `, found ${count} times` : '';
  return [
    `### \`${schema}\`: \`${cause}\`${found}`,
    ...examples.map(example =>
      [
        code('graphql', example.query),
        code('text', example.problems.map(describeProblem).join('\n')),
        `Seed ${example.seed}, query ${example.index}. Reproduce with:`,
        code('bash', reproduceCommand(example)),
      ].join('\n\n'),
    ),
  ].join('\n\n');
}

export function renderSummary({ seed, count, schemas }: NightlyReport): string {
  const newGroups = schemas.flatMap(schema => schema.newGroups);
  const fixedFiles = schemas.flatMap(schema => schema.fixedFiles);
  return [
    '## Random queries',
    `Seed ${seed}, ${count} queries per schema. Repeat this run with:`,
    code('bash', `yarn random-query nightly --seed ${seed} --count ${count}`),
    [
      '| Schema | Unique queries | Wrong | New causes |',
      '| --- | --- | --- | --- |',
      ...schemas.map(s => `| ${s.schema} | ${s.unique} | ${s.wrong} | ${s.newGroups.length} |`),
    ].join('\n'),
    ...(fixedFiles.length
      ? [
          `${fixedFiles.length} known failures are right now. Remove them with \`yarn random-query prune\`:`,
          code('text', fixedFiles.map(file => relative(process.cwd(), file)).join('\n')),
        ]
      : []),
    ...(newGroups.length ? ['## New failures', ...newGroups.map(renderGroup)] : []),
  ].join('\n\n');
}

function code(language: string, text: string): string {
  return `\`\`\`${language}\n${text}\n\`\`\``;
}
