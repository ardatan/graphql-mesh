import { explains } from '../check/cause.js';
import { findFailure } from '../check/failure.js';
import { SCHEMA_NAMES, type SchemaName } from '../subgraphs/schemas/index.js';
import { renderGroup } from './markdown.js';
import { knownCauses, type FailureGroup, type FoundFailure, type NightlyReport } from './run.js';

export interface Issue {
  number: number;
  body: string;
  isOpen: boolean;
}

/** What the nightly run needs from GitHub. */
export interface IssueClient {
  /** The issue of this test, open or closed. There is at most one. */
  find(): Promise<Issue | undefined>;
  create(body: string): Promise<void>;
  update(number: number, change: { body: string; isOpen: boolean }): Promise<void>;
  comment(number: number, body: string): Promise<void>;
}

/** What Mesh does on the current commit. Tests replace it. */
export interface CurrentState {
  findFailure: typeof findFailure;
  knownCauses: typeof knownCauses;
}

/** What the issue remembers about a failure. Everything else is found by running it again. */
type StoredFailure = Pick<FoundFailure, 'schema' | 'query' | 'seed' | 'index'>;

export const MARKER = 'random-query-failures';

/** Groups that do not fit are not lost: while they still fail, later runs find them again. */
const MAX_GROUPS = 20;
/** GitHub rejects a body of more than 65,536 characters. */
const MAX_LENGTH = 60_000;

/**
 * Brings the issue up to date: failures that are right now leave it, new ones join it, and it
 * closes when none are left. Only new failures send a comment, because a comment notifies people
 * and an edit does not.
 */
export async function updateIssue(
  client: IssueClient,
  report: NightlyReport,
  runUrl: string,
  current: CurrentState = { findFailure, knownCauses },
): Promise<string> {
  const issue = await client.find();
  const kept = await recheck(issue ? readState(issue.body) : [], current);
  const isKept = (group: FailureGroup) =>
    kept.some(other => other.schema === group.schema && explains(other.cause, group.cause));
  const listed = [...kept];
  const added: FailureGroup[] = [];
  for (const group of report.schemas.flatMap(schema => schema.newGroups)) {
    if (
      !isKept(group) &&
      listed.length < MAX_GROUPS &&
      renderBody([...listed, group], runUrl).length < MAX_LENGTH
    ) {
      listed.push(group);
      added.push(group);
    }
  }

  const body = renderBody(listed, runUrl);
  if (!issue) {
    if (!added.length) {
      return 'No new failures';
    }
    await client.create(body);
    return `Opened the issue with ${added.length} new causes`;
  }
  if (!issue.isOpen && !added.length) {
    return 'No new failures';
  }
  // The comment goes first. If the edit then fails, the next run sends the comment again, which is
  // better than new failures that nobody hears about.
  if (added.length) {
    await client.comment(issue.number, renderComment(added, runUrl));
  }
  await client.update(issue.number, { body, isOpen: listed.length > 0 });
  return listed.length
    ? `Updated #${issue.number}: ${added.length} new causes, ${listed.length} in total`
    : `Closed #${issue.number}: all failures are right now`;
}

/** Runs the failures from the issue again and keeps those that fail and are not listed as known. */
async function recheck(
  stored: readonly StoredFailure[],
  current: CurrentState,
): Promise<FailureGroup[]> {
  const groups = new Map<string, FailureGroup>();
  const known = new Map<SchemaName, Set<string>>();
  for (const { schema, query, seed, index } of stored) {
    if (!SCHEMA_NAMES.includes(schema)) {
      continue;
    }
    if (!known.has(schema)) {
      known.set(schema, await current.knownCauses(schema));
    }
    const failure = await current.findFailure(schema, query);
    if (!failure || [...known.get(schema)!].some(name => explains(name, failure.cause))) {
      continue;
    }
    const key = `${schema} ${failure.cause}`;
    const group = groups.get(key) ?? { schema, cause: failure.cause, count: 0, examples: [] };
    groups.set(key, group);
    group.count++;
    group.examples.push({ ...failure, seed, index });
  }
  return [...groups.values()];
}

function renderBody(groups: readonly FailureGroup[], runUrl: string): string {
  const stored: StoredFailure[] = groups.flatMap(({ examples }) =>
    examples.map(({ schema, query, seed, index }) => ({ schema, query, seed, index })),
  );
  return [
    groups.length
      ? 'Mesh answers these random queries wrong, and they are not in the list of known failures.'
      : 'Every failure that was listed here is right now.',
    `The nightly run keeps this list up to date: it runs every query again, removes those that are right, and closes the issue when none are left. [Last run](${runUrl}).`,
    'See `packages/federation/tests/random-query/README.md` for how to work with it.',
    ...groups.map(renderGroup),
    // `>` could end the comment early.
    `<!-- ${MARKER} ${JSON.stringify(stored).replaceAll('>', '\\u003e')} -->`,
  ].join('\n\n');
}

function renderComment(groups: readonly FailureGroup[], runUrl: string): string {
  return [
    `The [last run](${runUrl}) found new failures. The description has the details.`,
    groups.map(({ schema, cause }) => `- \`${schema}\`: \`${cause}\``).join('\n'),
  ].join('\n\n');
}

function readState(body: string): StoredFailure[] {
  const state = new RegExp(`<!-- ${MARKER} (.*) -->`).exec(body)?.[1];
  if (!state) {
    throw new Error('The issue has lost its hidden list of failures. Restore it from the history.');
  }
  return JSON.parse(state);
}
