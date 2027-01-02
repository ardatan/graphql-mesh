import type { Failure } from '../check/failure.js';
import type { SchemaName } from '../subgraphs/schemas/index.js';
import { updateIssue, type CurrentState, type Issue, type IssueClient } from './issue.js';
import type { FailureGroup, NightlyReport } from './run.js';

const RUN_URL = 'https://github.com/ardatan/graphql-mesh/actions/runs/1';

/** GitHub with at most one issue, which also remembers the calls that change something. */
class FakeGitHub implements IssueClient {
  issue: Issue | undefined;
  calls: string[] = [];
  comments: string[] = [];

  async find() {
    return this.issue && { ...this.issue };
  }

  async create(body: string) {
    if (this.issue) {
      throw new Error('There is an issue already');
    }
    this.calls.push('create');
    this.issue = { number: 1, body, isOpen: true };
  }

  async update(number: number, change: { body: string; isOpen: boolean }) {
    this.calls.push(change.isOpen ? 'update' : 'close');
    this.issue = { number, ...change };
  }

  async comment(_number: number, body: string) {
    this.calls.push('comment');
    this.comments.push(body);
  }
}

function failureOf(query: string, cause: string, schema: SchemaName = 'shop'): Failure {
  return {
    schema,
    query,
    cause,
    problems: [
      {
        executor: 'execute',
        kind: 'data',
        data: 'full',
        path: 'me.name',
        expected: '"Ann"',
        actual: 'null',
      },
    ],
  };
}

function groupOf(query: string, cause: string, schema?: SchemaName): FailureGroup {
  const failure = failureOf(query, cause, schema);
  return {
    schema: failure.schema,
    cause,
    count: 1,
    examples: [{ ...failure, seed: 5, index: 12 }],
  };
}

function reportOf(...newGroups: FailureGroup[]): NightlyReport {
  return {
    seed: 5,
    count: 100,
    schemas: [{ schema: 'shop', unique: 100, wrong: newGroups.length, newGroups, fixedFiles: [] }],
  };
}

/** What Mesh does now: these queries are wrong, all others are right. */
function stateOf(failing: Record<string, string> = {}, known: string[] = []): CurrentState {
  return {
    findFailure: async (schema, query) =>
      failing[query] ? failureOf(query, failing[query], schema) : undefined,
    knownCauses: async () => new Set(known),
  };
}

const A = groupOf('{me{name}}', 'data: condition');
const B = groupOf('{toy{id}}', 'data: @provides');
const A_FAILS = { '{me{name}}': 'data: condition' };
const B_FAILS = { '{toy{id}}': 'data: @provides' };

describe('nightly issue', () => {
  let github: FakeGitHub;
  const run = (report: NightlyReport, state = stateOf()) => {
    github.calls = [];
    return updateIssue(github, report, RUN_URL, state);
  };

  beforeEach(() => {
    github = new FakeGitHub();
  });

  it('does nothing when there is no issue and nothing new', async () => {
    await run(reportOf());
    expect(github.calls).toEqual([]);
  });

  it('opens an issue with everything that is needed to work on a failure', async () => {
    await run(reportOf(A));
    expect(github.calls).toEqual(['create']);
    const { body } = github.issue!;
    expect(body).toContain('`data: condition`');
    expect(body).toContain('me.name: expected "Ann", got null');
    expect(body).toContain('Seed 5, query 12.');
    expect(body).toContain("yarn random-query check shop '{me{name}}'");
    expect(body).toContain(RUN_URL);
  });

  it('keeps a failure that the seed of tonight did not find, without a comment', async () => {
    await run(reportOf(A));
    await run(reportOf(), stateOf(A_FAILS));
    expect(github.calls).toEqual(['update']);
    expect(github.issue!.body).toContain('{me{name}}');
    expect(github.issue!.body).toContain('Seed 5, query 12.');
  });

  it('comments only on what is new, before it edits the issue', async () => {
    await run(reportOf(A));
    await run(reportOf(A, B), stateOf(A_FAILS));
    expect(github.calls).toEqual(['comment', 'update']);
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]).toContain('`data: @provides`');
    expect(github.comments[0]).not.toContain('`data: condition`');
    expect(github.issue!.body).toContain('{me{name}}');
    expect(github.issue!.body).toContain('{toy{id}}');
  });

  it('does not report another query with the cause of a listed one', async () => {
    await run(reportOf(A));
    const more = groupOf('{toy{id}}', 'data: condition + interface field');
    await run(reportOf(more), stateOf(A_FAILS));
    expect(github.calls).toEqual(['update']);
  });

  it('removes failures that are right now and closes the issue after the last one', async () => {
    await run(reportOf(A, B));
    await run(reportOf(), stateOf(B_FAILS));
    expect(github.calls).toEqual(['update']);
    expect(github.issue!.body).not.toContain('{me{name}}');
    await run(reportOf());
    expect(github.calls).toEqual(['close']);
    expect(github.issue!.isOpen).toBe(false);
  });

  it('removes failures that are listed as known now', async () => {
    await run(reportOf(A));
    await run(reportOf(), stateOf(A_FAILS, ['data: condition']));
    expect(github.calls).toEqual(['close']);
  });

  it('leaves a closed issue alone until there is something new, then reopens it', async () => {
    await run(reportOf(A));
    await run(reportOf());
    await run(reportOf());
    expect(github.calls).toEqual([]);
    await run(reportOf(B));
    expect(github.calls).toEqual(['comment', 'update']);
    expect(github.issue!.isOpen).toBe(true);
  });

  it('ignores a failure of a schema that no longer exists', async () => {
    await run(reportOf(groupOf('{me{name}}', 'data: condition', 'gone' as SchemaName)));
    await run(reportOf(), stateOf(A_FAILS));
    expect(github.calls).toEqual(['close']);
  });

  it('limits the list, and adds the rest once there is room', async () => {
    const groups = Array.from({ length: 30 }, (_, i) => groupOf(`{me{f${i}}}`, `data: part ${i}`));
    await run(reportOf(...groups));
    expect(github.issue!.body.match(/^### /gm)).toHaveLength(20);
    await run(reportOf(...groups.slice(20)));
    expect(github.issue!.body.match(/^### /gm)).toHaveLength(10);
  });

  it('stays below the size that GitHub accepts', async () => {
    const groups = Array.from({ length: 20 }, (_, i) =>
      groupOf(`{me{${'x'.repeat(5000)}${i}}}`, `data: part ${i}`),
    );
    await run(reportOf(...groups));
    expect(github.issue!.body.length).toBeLessThan(65_536);
    expect(github.issue!.body).toContain('### ');
  });

  it('keeps a query that contains the end of a comment', async () => {
    const query = '{me{friend(name:"-->"){name}}}';
    await run(reportOf(groupOf(query, 'data: condition')));
    await run(reportOf(), stateOf({ [query]: 'data: condition' }));
    expect(github.issue!.body).toContain(`check shop '${query}'`);
  });

  it('stops when the hidden list is gone, instead of forgetting the failures', async () => {
    await run(reportOf(A));
    github.issue!.body = 'edited by hand';
    await expect(run(reportOf(B))).rejects.toThrow('lost its hidden list');
    expect(github.calls).toEqual([]);
  });
});
