import { buildSchema, execute, parse, type GraphQLScalarType } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { processDirectives } from '../src/directives/process.js';
import { processScalarType } from '../src/directives/scalars.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors scalars / @regexp', () => {
  it('processScalarType enforces @regexp on executable / subgraph schemas', () => {
    // Lean SG strips `@regexp` for Apollo Router carry-over; subgraph and
    // executable schemas keep it for processScalarType (here, not composition).
    const schema = buildSchema(/* GraphQL */ `
      directive @regexp(pattern: String!) on SCALAR
      scalar Code @regexp(pattern: "^[A-Z]{2}$")
      type Query {
        code: Code
      }
    `);
    const Code = schema.getType('Code') as GraphQLScalarType;
    processScalarType(Code);
    expect(Code.serialize('AB')).toBe('AB');
    expect(() => Code.serialize('abc')).toThrow(/must match/);
  });

  it('@regexp via processDirectives match/reject on execute', async () => {
    // Moved from fusion-composition: composition must not depend on transport-connect /
    // Gateway. processDirectives applies @regexp then Connect resolvers.
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      directive @regexp(pattern: String!) on SCALAR
      schema @source(name: "api", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      scalar Code @regexp(pattern: "^[A-Z]{2}$")
      type Query {
        code: Code @connect(source: "api", http: { GET: "/code" }, selection: "$")
      }
    `;
    const run = async (body: string) => {
      const schema = processDirectives(buildSchema(sdl), {
        globalFetch: (async () => Response.json(body)) as any,
      });
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          {
            code
          }
        `),
      });
    };
    await expect(run('AB')).resolves.toMatchObject({ data: { code: 'AB' } });
    const bad = await run('abc');
    expect(bad.data?.code ?? null).toBeNull();
    expect(bad.errors?.some(e => /must match/i.test(String(e.message)))).toBe(true);
  });
});
