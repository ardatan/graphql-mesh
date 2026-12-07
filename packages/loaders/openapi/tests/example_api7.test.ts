import { GraphQLSchema } from 'graphql';
import { createYoga, type YogaServerInstance } from 'graphql-yoga';
import { loadGraphQLSchemaFromOpenAPI } from '../src/loadGraphQLSchemaFromOpenAPI.js';
import { exampleApi7, pubsub } from './example_api7_server.js';

let createdSchema: GraphQLSchema;

let yogaServer: YogaServerInstance<any, any>;

describe('OpenAPI Loader: example_api7', () => {
  // Set up the schema first and run example API servers
  beforeAll(async () => {
    createdSchema = await loadGraphQLSchemaFromOpenAPI('example_api7', {
      fetch: exampleApi7.fetch as any,
      endpoint: `http://127.0.0.1:3000/api`,
      source: './fixtures/example_oas7.json',
      cwd: __dirname,
      pubsub,
    });

    yogaServer = createYoga({
      schema: createdSchema,
      context: { pubsub },
      maskedErrors: false,
      logging: !!globalThis.process?.env?.DEBUG,
    });
  });

  it('keeps mutations executable without installing standalone subscription resolvers', async () => {
    const subscriptionField = createdSchema.getSubscriptionType().getFields().devicesEventListener;
    expect(subscriptionField.subscribe).toBeUndefined();
    expect(subscriptionField.resolve).toBeUndefined();

    const deviceInput = { name: 'Bot', userName: 'Carlos', status: false };
    const response = await yogaServer.fetch('http://127.0.0.1:4000/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: /* GraphQL */ `
          mutation triggerEvent($deviceInput: Device_Input!) {
            createDevice(input: $deviceInput) {
              ... on Device {
                name
                userName
                status
              }
            }
          }
        `,
        variables: { deviceInput },
      }),
    });
    expect(await response.json()).toEqual({
      data: { createDevice: deviceInput },
    });
  });
});
