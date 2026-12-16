import { createTenv, type ServeRunner, type Service } from '@e2e/tenv';

/**
 * Direct OpenAPI $ref cycle (User.friends → User) must compose and execute on
 * Hive Gateway and Apollo Router via Connect cycle wrappers (`User_friends`).
 */
describe('OpenAPI Connect cycle wrappers', () => {
  jest.retryTimes(2);
  const { compose, serve, service } = createTenv(__dirname);

  let api: Service;

  beforeAll(async () => {
    api = await service('API');
  }, 60_000);

  it('composes with User_friends wrapper and friends nest in selection', async () => {
    const { result } = await compose({
      output: 'graphql',
      services: [api],
      maskServicePorts: true,
    });
    expect(result).toMatch(/type User_friends/);
    expect(result).toMatch(/friends:\s*\[User_friends/);
    expect(result).toMatch(/friends\s*\{/);
    // Must not keep a Direct circular GraphQL self-ref on friends.
    expect(result).not.toMatch(/friends:\s*\[User[\s!\]]/);
  });

  describe.each(['hive', 'apollo-router'] as ServeRunner[])('execute with %s', runner => {
    it('returns embedded friends via wrapper type', async () => {
      const composition = await compose({
        output: 'graphql',
        services: [api],
      });
      const { execute } = await serve({
        runner,
        supergraph: composition.output,
      });
      const queryResult = await execute({
        query: /* GraphQL */ `
          query {
            getUser(id: "u1") {
              id
              name
              friends {
                id
                name
              }
            }
          }
        `,
      });
      expect(queryResult.errors).toBeFalsy();
      expect(queryResult.data).toEqual({
        getUser: {
          id: 'u1',
          name: 'Ada',
          friends: [
            { id: 'u2', name: 'Grace' },
            { id: 'u3', name: 'Alan' },
          ],
        },
      });
    }, 120_000);
  });
});
