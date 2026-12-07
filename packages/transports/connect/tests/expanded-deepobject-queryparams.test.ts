import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';

const CONNECTOR_DIRECTIVES = /* GraphQL */ `
  directive @source(name: String!, http: SourceHTTP) on SCHEMA
  directive @connect(source: String, http: ConnectHTTP, selection: String!) on FIELD_DEFINITION
  input SourceHTTP {
    baseURL: String
  }
  input ConnectHTTP {
    GET: String
    queryParams: String
  }
`;

describe('expanded deepObject queryParams (loader emit shape)', () => {
  it('resolves filter[gt]/filter[lt] from $args.filter.* and omits nulls', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }
      type Query {
        nested(filter: FilterInput): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/products"
              queryParams: """
              {
                "filter[gt]": $args.filter.gt
                "filter[lt]": $args.filter.lt
              }
              """
            }
            selection: "name"
          )
      }
      input FilterInput {
        gt: Int
        lt: Int
      }
      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'x' }]);
      }) as any,
    });
    await execute({
      schema,
      document: parse(`{ nested(filter: { gt: 1, lt: 9 }) { name } }`),
    });
    expect(decodeURIComponent(urls[0])).toContain('filter[gt]=1');
    expect(decodeURIComponent(urls[0])).toContain('filter[lt]=9');

    urls.length = 0;
    await execute({
      schema,
      document: parse(`{ nested(filter: { gt: 1 }) { name } }`),
    });
    const onlyGt = decodeURIComponent(urls[0]);
    expect(onlyGt).toContain('filter[gt]=1');
    expect(onlyGt).not.toMatch(/filter\[lt\]/);
  });

  it('rejects cyclic deepObject values past the unroll sentinel path', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }
      type Query {
        nested(russianDoll: DollInput): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/dolls"
              queryParams: """
              {
                "russianDoll[name]": $args.russianDoll.name
                "russianDoll[nestedDoll][name]": $args.russianDoll.nestedDoll.name
                "russianDoll[nestedDoll][nestedDoll][name]": $args.russianDoll.nestedDoll.nestedDoll.name
                "russianDoll[nestedDoll][nestedDoll][nestedDoll][name]": $args.russianDoll.nestedDoll.nestedDoll.nestedDoll.name
                "russianDoll[nestedDoll][nestedDoll][nestedDoll][nestedDoll][name]": $args.russianDoll.nestedDoll.nestedDoll.nestedDoll.nestedDoll.name
                "russianDoll[nestedDoll][nestedDoll][nestedDoll][nestedDoll][nestedDoll]": $args.russianDoll.nestedDoll.nestedDoll.nestedDoll.nestedDoll.nestedDoll
              }
              """
            }
            selection: "name"
          )
      }
      input DollInput {
        name: String
        nestedDoll: DollInput
      }
      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async () => Response.json([{ name: 'x' }])) as any,
    });
    const withinLimit = await execute({
      schema,
      document: parse(`{
        nested(russianDoll: {
          name: "a"
          nestedDoll: {
            name: "b"
            nestedDoll: {
              name: "c"
              nestedDoll: {
                name: "d"
                nestedDoll: { name: "e" }
              }
            }
          }
        }) { name }
      }`),
    });
    expect(withinLimit.errors).toBeUndefined();

    const overLimit = await execute({
      schema,
      document: parse(`{
        nested(russianDoll: {
          name: "a"
          nestedDoll: {
            name: "b"
            nestedDoll: {
              name: "c"
              nestedDoll: {
                name: "d"
                nestedDoll: {
                  name: "e"
                  nestedDoll: { name: "f" }
                }
              }
            }
          }
        }) { name }
      }`),
    });
    expect(overLimit.errors?.[0]?.message).toMatch(
      /http\.queryParams value at "russianDoll\[nestedDoll\]\[nestedDoll\]\[nestedDoll\]\[nestedDoll\]\[nestedDoll\]" evaluated to an object/,
    );
  });
});
