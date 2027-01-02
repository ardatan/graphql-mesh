import type { DocumentNode } from 'graphql';
import { DATA_SETS } from '../subgraphs/data.js';
import {
  EXECUTORS,
  type ExecutorName,
  type MeshResult,
  type RunResult,
  type World,
} from '../subgraphs/world.js';

/**
 * What is wrong, the least bad first:
 * - `errors`: the data is right, but the reported errors are not.
 * - `request`: the data is right, but a subgraph got a bad request, such as a wrong key. So the
 *   data is only right by luck, for example because the entity is null anyway.
 * - `data`: the data is wrong.
 */
export const PROBLEM_KINDS = ['errors', 'request', 'data'] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** What `expected` or `actual` say when that side has no error for the other one. */
export const NO_ERROR = 'no such error';

export interface Problem {
  executor: ExecutorName;
  kind: ProblemKind;
  /** Name of the data set. */
  data: string;
  /** Where the response differs, for example `items.0.title`. */
  path: string;
  expected: string;
  actual: string;
}

export interface CheckResult {
  /** The worst problem of each executor that gives a wrong answer. */
  problems: Problem[];
  /** How many subgraph requests each executor sent on all data sets together. */
  requests: Record<ExecutorName, number>;
}

export async function checkQuery(world: World, document: DocumentNode): Promise<CheckResult> {
  const worst = new Map<ExecutorName, Problem>();
  const requests = { execute: 0, backbone: 0 };
  for (const data of DATA_SETS) {
    const expected = await world.reference(document, data);
    for (const executor of EXECUTORS) {
      const actual = await world.mesh(executor, document, data);
      requests[executor] += actual.requests.length;
      const difference = compare(expected, actual);
      const known = worst.get(executor);
      if (difference && (!known || isWorse(difference.kind, known.kind))) {
        worst.set(executor, { executor, data: data.name, ...difference });
      }
    }
  }
  return { problems: [...worst.values()], requests };
}

export function isWorse(kind: ProblemKind, than: ProblemKind | undefined): boolean {
  return than === undefined || PROBLEM_KINDS.indexOf(kind) > PROBLEM_KINDS.indexOf(than);
}

type Difference = Pick<Problem, 'kind' | 'path' | 'expected' | 'actual'>;

export function compare(expected: RunResult, actual: MeshResult): Difference | undefined {
  const [mistake] = actual.mistakes;
  return (
    compareData(expected.data, actual.data, []) ??
    (mistake
      ? { kind: 'request', path: 'request', expected: 'valid requests', actual: mistake }
      : compareErrors(expected, actual))
  );
}

/** Object keys may come in any order. */
function compareData(expected: any, actual: any, path: PropertyKey[]): Difference | undefined {
  if (expected === actual) {
    return undefined;
  }
  const isObject = (value: any) => value !== null && typeof value === 'object';
  if (
    !isObject(expected) ||
    !isObject(actual) ||
    Array.isArray(expected) !== Array.isArray(actual) ||
    (Array.isArray(expected) && expected.length !== actual.length)
  ) {
    return {
      kind: 'data',
      path: path.map(String).join('.'),
      expected: show(expected),
      actual: show(actual),
    };
  }
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const difference = compareData(expected[key], actual[key], [
      ...path,
      Array.isArray(expected) ? Number(key) : key,
    ]);
    if (difference) {
      return difference;
    }
  }
  return undefined;
}

function compareErrors(expected: RunResult, actual: RunResult): Difference | undefined {
  const text = (error: RunResult['errors'][number]) =>
    `${error.message} at ${error.path?.join('.') ?? 'no path'}`;
  const wanted = new Set(expected.errors.map(text));
  const unexpected = actual.errors.find(error => !wanted.has(text(error)));
  if (unexpected) {
    return {
      kind: 'errors',
      path: 'errors',
      expected: NO_ERROR,
      actual: text(unexpected),
    };
  }
  const got = new Set(actual.errors.map(text));
  const missing = expected.errors.find(error => !got.has(text(error)));
  return (
    missing && {
      kind: 'errors',
      path: 'errors',
      expected: text(missing),
      actual: NO_ERROR,
    }
  );
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? 'missing';
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}
