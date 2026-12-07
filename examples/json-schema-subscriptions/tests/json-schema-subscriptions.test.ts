import { join } from 'path';
import { findAndParseConfig } from '@graphql-mesh/cli';
import { createMeshHTTPHandler, MeshHTTPHandler } from '@graphql-mesh/http';
import OpenAPIHandler from '@graphql-mesh/openapi';
import RAMLHandler from '@graphql-mesh/raml';
import { getMesh, MeshInstance } from '@graphql-mesh/runtime';
import { defaultImportFn } from '@graphql-mesh/utils';
import { isAsyncIterable, printSchemaWithDirectives } from '@graphql-tools/utils';
import { fetch, Response } from '@whatwg-node/fetch';
import { fakePromise } from '@whatwg-node/promise-helpers';
import { createApi } from '../api/app';

describe.each([
  { label: 'JSON Schema Subscriptions', Handler: undefined },
  { label: 'OpenAPI SDL Subscriptions', Handler: OpenAPIHandler },
  { label: 'RAML SDL Subscriptions', Handler: RAMLHandler },
])('$label', ({ Handler }) => {
  let mesh: MeshInstance;
  let resetTodos = () => {};
  let meshHttp: MeshHTTPHandler;
  const baseDir = join(__dirname, '..');
  beforeAll(async () => {
    const config = await findAndParseConfig({
      dir: baseDir,
    });
    const schemaUrl = 'http://example.test/events.graphql';
    let sourceSDL: string;
    if (Handler) {
      const source = await config.sources[0].handler.getMeshSource({ fetchFn: fetch });
      sourceSDL = printSchemaWithDirectives(source.schema);
      config.sources[0].handler = new Handler({
        ...config,
        name: 'Example',
        config: { source: schemaUrl },
        baseDir,
        importFn: defaultImportFn,
      });
    }
    mesh = await getMesh({
      ...config,
      async fetchFn(url, options) {
        if (String(url) === schemaUrl) {
          return new Response(sourceSDL);
        }
        return api.app.fetch(url, options);
      },
    });
    meshHttp = createMeshHTTPHandler({
      baseDir,
      getBuiltMesh: () => fakePromise(mesh),
    });
    const api = createApi(meshHttp.fetch as any);
  });
  afterEach(() => {
    resetTodos();
  });
  if (!Handler) {
    it('should generate correct schema', async () => {
      expect(printSchemaWithDirectives(mesh.schema)).toMatchSnapshot();
    });
  }
  it('subscriptions', async () => {
    const subscription = /* GraphQL */ `
      subscription todoAdded {
        todoAdded {
          name
          content
        }
      }
    `;
    setTimeout(async () => {
      await meshHttp.fetch('/');
      return mesh.execute(
        /* GraphQL */ `
          mutation addTodo($name: String!, $content: String!) {
            addTodo(input: { name: $name, content: $content }) {
              name
              content
            }
          }
        `,
        {
          name: 'Todo Subscription',
          content: 'Todo Subscription Content',
        },
      );
    }, 1000);
    const subscriptionResult = await mesh.subscribe(subscription);
    if (!isAsyncIterable(subscriptionResult)) {
      throw new Error('Subscription result is not an async iterable');
    }
    for await (const result of subscriptionResult) {
      expect(result).toMatchObject({
        data: {
          todoAdded: {
            name: 'Todo Subscription',
            content: 'Todo Subscription Content',
          },
        },
      });
      break;
    }
    const query = /* GraphQL */ `
      query todos {
        todos {
          name
          content
        }
      }
    `;

    const queryResult = await mesh.execute(query);
    expect(queryResult).toMatchObject({
      data: {
        todos: [
          {
            name: 'Todo Subscription',
            content: 'Todo Subscription Content',
          },
        ],
      },
    });
  });
  afterAll(() => mesh.destroy());
});
