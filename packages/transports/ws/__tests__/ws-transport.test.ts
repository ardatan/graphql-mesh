import {
  execute,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  parse,
  subscribe,
} from 'graphql';
import { useServer } from 'graphql-ws/use/ws';
// eslint-disable-next-line import/no-extraneous-dependencies
import { WebSocketServer } from 'ws';
import { dispose } from '@graphql-mesh/utils';
import { createDisposableServer } from '../../../testing/createDisposableServer.js';
import { dummyLogger } from '../../../testing/dummyLogger.js';
import wsTransport from '../src/index.js';

describe('transport-ws', () => {
  it('switches http to ws, forwards interpolated headers and connectionParams, and streams subscriptions', async () => {
    let seenUpgradeHeader: string | undefined;
    let seenConnectionParams: Record<string, unknown> | undefined;

    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          ok: {
            type: GraphQLString,
            resolve: () => 'ok',
          },
        },
      }),
      subscription: new GraphQLObjectType({
        name: 'Subscription',
        fields: {
          events: {
            type: GraphQLString,
            async *subscribe() {
              yield { events: 'first' };
              yield { events: 'second' };
            },
          },
        },
      }),
    });

    await using httpServer = await createDisposableServer();
    const wsServer = new WebSocketServer({
      server: httpServer.server,
      path: '/subscriptions',
    });
    wsServer.on('connection', (_socket, req) => {
      seenUpgradeHeader = req.headers['x-forwarded-auth'] as string | undefined;
    });
    const serverCleanup = useServer(
      {
        schema,
        execute,
        subscribe,
        onConnect(ctx) {
          seenConnectionParams = ctx.connectionParams;
          return true;
        },
      },
      wsServer,
    );

    const port = httpServer.address().port;
    const executor = wsTransport.getSubgraphExecutor({
      subgraphName: 'test',
      transportEntry: {
        subgraph: 'test',
        kind: 'ws',
        location: `http://127.0.0.1:${port}/subscriptions`,
        headers: [['x-forwarded-auth', '{context.auth}']],
        options: {
          connectionParams: {
            token: '{context.token}',
          },
        },
      },
      getTransportExecutor: () => {
        throw new Error('Not expected');
      },
      subgraph: schema,
      log: dummyLogger,
    });

    try {
      const subResult = await executor({
        document: parse('subscription { events }'),
        context: {
          auth: 'Bearer abc',
          token: 'conn-secret',
        },
      });

      const received: any[] = [];
      for await (const item of subResult as AsyncIterable<any>) {
        received.push(item);
      }

      expect(received).toEqual([{ data: { events: 'first' } }, { data: { events: 'second' } }]);
      expect(seenUpgradeHeader).toBe('Bearer abc');
      expect(seenConnectionParams).toEqual({ token: 'conn-secret' });
    } finally {
      await dispose(executor);
      await serverCleanup.dispose();
      wsServer.close();
    }
  });
});
