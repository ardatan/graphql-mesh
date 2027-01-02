import { GraphQLError, type GraphQLResolveInfo } from 'graphql';
import { relocateBatchResultErrors } from '../src/relocateBatchResultErrors.js';

function infoWithPath(path: Array<string | number>): GraphQLResolveInfo {
  let current: GraphQLResolveInfo['path'] | undefined;
  for (const key of path) {
    current = { key, prev: current, typename: undefined };
  }
  return { path: current } as GraphQLResolveInfo;
}

describe('relocateBatchResultErrors', () => {
  it('keeps the list index when one key returns a list', () => {
    const error = new GraphQLError('bad title', { path: ['booksByUserIds', 1, 'title'] });
    const books = [{ title: 'A' }, { title: null }];
    (books[1] as any).title = error;
    const relocated = relocateBatchResultErrors(books, infoWithPath(['books']), false);
    expect((relocated[1].title as GraphQLError).path).toEqual(['books', 1, 'title']);
  });

  it('adds the loadMany index for each key', () => {
    const error = new GraphQLError('bad title', { path: ['booksByUserIds', 0, 'title'] });
    const relocated = relocateBatchResultErrors(
      [[{ title: error }]],
      infoWithPath(['books']),
      true,
    );
    expect((relocated[0][0].title as GraphQLError).path).toEqual(['books', 0, 0, 'title']);
  });

  it('relocates each error of a rejected aggregate', () => {
    const aggregate = new AggregateError(
      [
        new GraphQLError('a', { path: ['users', 'a'] }),
        new GraphQLError('b', { path: ['users', 'b'] }),
      ],
      'failed',
    );
    const relocated = relocateBatchResultErrors(aggregate, infoWithPath(['aliased']), false);
    expect(relocated.errors.map((error: GraphQLError) => error.path)).toEqual([
      ['aliased', 'a'],
      ['aliased', 'b'],
    ]);
  });

  it('gives each repeated loadMany key its own error path', () => {
    const error = new GraphQLError('bad', { path: ['users', 'name'] });
    const user = { name: error };
    const relocated = relocateBatchResultErrors([user, user], infoWithPath(['authors']), true);
    expect((relocated[0].name as GraphQLError).path).toEqual(['authors', 0, 'name']);
    expect((relocated[1].name as GraphQLError).path).toEqual(['authors', 1, 'name']);
  });

  it('does not recurse forever on a cyclic scalar value', () => {
    const cyclic: { self?: unknown; ok: string } = { ok: 'ok' };
    cyclic.self = cyclic;
    expect(relocateBatchResultErrors(cyclic, infoWithPath(['value']), false)).toBe(cyclic);
    const error = new GraphQLError('bad', { path: ['users', 'name'] });
    const withError: { self?: unknown; name: GraphQLError } = { name: error };
    withError.self = withError;
    const relocated = relocateBatchResultErrors(withError, infoWithPath(['user']), false);
    expect((relocated.name as GraphQLError).path).toEqual(['user', 'name']);
    expect(relocated.self).toBe(withError);
  });
});
