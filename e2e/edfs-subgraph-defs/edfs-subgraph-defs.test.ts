import { setTimeout } from 'node:timers/promises';
import { createClient } from 'graphql-sse';
import { createTenv } from '@e2e/tenv';
import { connect as natsConnect } from '@nats-io/transport-node';
import { fetch } from '@whatwg-node/fetch';

const { container, serve, service, composeWithApollo } = createTenv(__dirname);

const natsEnv = {
  NATS_HOST: '',
  NATS_PORT: 0,
};
beforeAll(async () => {
  const nats = await container({
    name: 'nats',
    image: 'nats:2.11-alpine', // we want alpine for healtcheck
    containerPort: 4222,
    healthcheck: ['CMD-SHELL', 'wget --spider http://localhost:8222/healthz'],
  });
  natsEnv.NATS_HOST = '0.0.0.0';
  natsEnv.NATS_PORT = nats.port;
});

async function serveGateway(products: Awaited<ReturnType<typeof service>>) {
  const { output } = await composeWithApollo({ services: [products] });
  return serve({ supergraph: output, env: natsEnv });
}

async function connectNats() {
  const nats = await natsConnect({
    servers: [`0.0.0.0:${natsEnv.NATS_PORT}`],
  });
  return {
    nats,
    async [Symbol.asyncDispose]() {
      await nats.flush();
      await nats.close();
    },
  };
}

it('should receive subscription published event on all distributed gateways', async () => {
  const products = await service('products');
  const gws = await Promise.all(Array.from({ length: 3 }, () => serveGateway(products)));

  const clients = gws.map(gw =>
    createClient({
      url: `http://0.0.0.0:${gw.port}/graphql`,
      fetchFn: fetch,
      retryAttempts: 0,
    }),
  );

  const subs = clients.map(client =>
    client.iterate({
      query: /* GraphQL */ `
        subscription {
          productAdded {
            name
            price
          }
        }
      `,
    }),
  );

  const msgs: any[] = [];

  await Promise.all([
    (async () => {
      await setTimeout(1_000);
      await using natsHandle = await connectNats();
      natsHandle.nats.publish(
        'my-shared-gateways:product_added',
        JSON.stringify({
          id: '60',
        }),
      );
    })(),
    ...subs.map(sub =>
      (async () => {
        for await (const msg of sub) {
          msgs.push(msg);
          break;
        }
      })(),
    ),
  ]);

  expect(msgs).toHaveLength(3);
  for (const msg of msgs) {
    expect(msg).toMatchObject({
      data: {
        productAdded: {
          name: 'Roomba X60',
          price: 100,
        },
      },
    });
  }
});

it('should send a payload from a mutation to another gateway using NATS', async () => {
  const products = await service('products');
  const consumer = await serveGateway(products);
  const producer = await serveGateway(products);

  const client = createClient({
    url: `http://0.0.0.0:${consumer.port}/graphql`,
    fetchFn: fetch,
    retryAttempts: 0,
  });

  let msg: any = null;
  let createdId: string | undefined;
  await Promise.all([
    (async () => {
      const sub = client.iterate({
        query: /* GraphQL */ `
          subscription {
            productAdded {
              name
              price
            }
          }
        `,
      });
      for await (const _msg of sub) {
        msg = _msg;
        break;
      }
    })(),
    (async () => {
      await setTimeout(300);
      const mutRes = await producer.execute({
        query: /* GraphQL */ `
          mutation {
            createProduct(name: "Roomba X60") {
              id
              name
              price
            }
          }
        `,
      });
      // Gateway @pubsubPublish omits selection and publishes a key stub; subscribe
      // hydrate fills name via Product.__resolveReference (`Roomba X${id}`).
      createdId = mutRes.data?.createProduct?.id;
    })(),
  ]);

  expect(createdId).toEqual(expect.any(String));
  expect(msg).toMatchObject({
    data: {
      productAdded: {
        name: `Roomba X${createdId}`,
        price: 100,
      },
    },
  });
});

it('publishes a Product key stub and hydrates description on productAdded', async () => {
  const products = await service('products');
  const consumer = await serveGateway(products);
  const producer = await serveGateway(products);

  const client = createClient({
    url: `http://0.0.0.0:${consumer.port}/graphql`,
    fetchFn: fetch,
    retryAttempts: 0,
  });

  let subMsg: any = null;
  let busPayload: Record<string, unknown> | null = null;
  let mutRes: any = null;

  await Promise.all([
    (async () => {
      const sub = client.iterate({
        query: /* GraphQL */ `
          subscription {
            productAdded {
              description
            }
          }
        `,
      });
      for await (const msg of sub) {
        subMsg = msg;
        break;
      }
    })(),
    (async () => {
      await using natsHandle = await connectNats();
      const busSub = natsHandle.nats.subscribe('my-shared-gateways:product_added');
      await setTimeout(300);
      mutRes = await producer.execute({
        query: /* GraphQL */ `
          mutation {
            createProduct(name: "Gadget") {
              name
            }
          }
        `,
      });
      for await (const msg of busSub) {
        busPayload = msg.json();
        break;
      }
    })(),
  ]);

  expect(mutRes).toEqual({
    data: {
      createProduct: {
        name: 'Gadget',
      },
    },
  });
  expect(JSON.stringify(mutRes)).not.toContain('"id"');
  expect(busPayload).toEqual({ id: expect.any(String) });
  expect(Object.keys(busPayload!).sort()).toEqual(['id']);
  expect(subMsg).toMatchObject({
    data: {
      productAdded: {
        description: `Description for ${busPayload!.id}`,
      },
    },
  });
});

it('routes productUpdated by topic id without filterBy and hydrates description', async () => {
  const products = await service('products');
  const consumer = await serveGateway(products);
  const producer = await serveGateway(products);

  const client = createClient({
    url: `http://0.0.0.0:${consumer.port}/graphql`,
    fetchFn: fetch,
    retryAttempts: 0,
  });

  let matchingMsg: any = null;
  let otherMsg: any = null;
  let busOnOne: Record<string, unknown> | null = null;
  let busOnTwo: Record<string, unknown> | null = null;
  let mutRes: any = null;

  try {
    let resolveMatchingConnected!: () => void;
    let resolveOtherConnected!: () => void;
    const matchingConnected = new Promise<void>(resolve => {
      resolveMatchingConnected = resolve;
    });
    const otherConnected = new Promise<void>(resolve => {
      resolveOtherConnected = resolve;
    });

    const matchingSub = client.iterate({
      query: /* GraphQL */ `
        subscription {
          productUpdated(id: "1") {
            description
          }
        }
      `,
      on: {
        connected() {
          resolveMatchingConnected();
        },
      },
    });
    const otherSub = client.iterate({
      query: /* GraphQL */ `
        subscription {
          productUpdated(id: "2") {
            description
          }
        }
      `,
      on: {
        connected() {
          resolveOtherConnected();
        },
      },
    });

    const matchingWait = (async () => {
      for await (const msg of matchingSub) {
        matchingMsg = msg;
        break;
      }
    })();

    // Keep the wrong-topic read pending; start its timeout only after publish.
    let releaseOtherTimeout: (() => void) | undefined;
    const otherTimeoutGate = new Promise<void>(resolve => {
      releaseOtherTimeout = resolve;
    });
    const otherWait = (async () => {
      otherMsg = await Promise.race([
        (async () => {
          for await (const msg of otherSub) {
            return msg;
          }
          return null;
        })(),
        otherTimeoutGate.then(() => setTimeout(2_500)).then(() => null),
      ]);
    })();

    await using natsHandle = await connectNats();
    const busOne = natsHandle.nats.subscribe('my-shared-gateways:product_updated.1');
    const busTwo = natsHandle.nats.subscribe('my-shared-gateways:product_updated.2');
    // Wait until both SSE subscriptions are registered before publishing.
    await Promise.all([matchingConnected, otherConnected]);
    mutRes = await producer.execute({
      query: /* GraphQL */ `
        mutation {
          updateProduct(id: "1", name: "Gadget") {
            name
          }
        }
      `,
    });
    releaseOtherTimeout?.();

    await Promise.all([
      matchingWait,
      otherWait,
      (async () => {
        for await (const msg of busOne) {
          busOnOne = msg.json();
          break;
        }
      })(),
      (async () => {
        busOnTwo = await Promise.race([
          (async () => {
            for await (const msg of busTwo) {
              return msg.json();
            }
            return null;
          })(),
          setTimeout(1_500).then(() => null),
        ]);
      })(),
    ]);
  } finally {
    client.dispose();
  }

  expect(mutRes).toEqual({
    data: {
      updateProduct: {
        name: 'Gadget',
      },
    },
  });
  expect(JSON.stringify(mutRes)).not.toContain('"id"');
  expect(busOnOne).toEqual({ id: '1' });
  expect(Object.keys(busOnOne!).sort()).toEqual(['id']);
  expect(busOnTwo).toBeNull();
  expect(matchingMsg).toMatchObject({
    data: {
      productUpdated: {
        description: 'Description for 1',
      },
    },
  });
  expect(otherMsg).toBeNull();
});
