import { getVariableValues, graphql, GraphQLScalarType, Kind, parse, versionInfo } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { nodeVariableValue } from '../../src/backbone/execute/nodeVariableValue.js';
import {
  buildDualVariableBags,
  pickClientVariables,
  wireValuesFromCoerced,
} from '../../src/backbone/execute/variables.js';
import { getBackboneExecutorBySchema } from '../../src/backbone/index.js';
import type { BackboneExecutionContext } from '../../src/backbone/types.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';

/**
 * EpochMillis: serialize number → ISO string; parseValue accepts only strings.
 * Local Island roots must serialize before toGatewayInternalValue's parseValue
 * (CR finding on rootProxyingResolvers.toGatewayInternalValue).
 */
function epochMillisScalar() {
  return new GraphQLScalarType({
    name: 'EpochMillis',
    serialize(value) {
      if (typeof value !== 'number') {
        throw new TypeError('EpochMillis.serialize expects number');
      }
      return new Date(value).toISOString();
    },
    parseValue(value) {
      if (typeof value !== 'string') {
        throw new TypeError('EpochMillis.parseValue expects string');
      }
      return Date.parse(value);
    },
    parseLiteral(ast) {
      if (ast.kind !== Kind.STRING) {
        throw new TypeError('EpochMillis.parseLiteral expects string');
      }
      return Date.parse(ast.value);
    },
  });
}

describe('local root scalar leaf (CR toGatewayInternalValue)', () => {
  it('preserves local EpochMillis internal for graphql completion (serialize once)', async () => {
    const millis = 1700000000000;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar EpochMillis
        type Query {
          now: EpochMillis
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Query: { now: () => millis },
      },
    });

    const result = await graphql({ schema, source: '{ now ping }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      now: new Date(millis).toISOString(),
      ping: 'pong',
    });
  });

  it('applies the same conversion to list items of a local root leaf', async () => {
    const a = 1700000000000;
    const b = 1700000001000;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar EpochMillis
        type Query {
          nows: [EpochMillis]
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Query: { nows: () => [a, b] },
      },
    });

    const result = await graphql({ schema, source: '{ nows }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      nows: [new Date(a).toISOString(), new Date(b).toISOString()],
    });
  });

  it('still parseValues delegated EpochMillis root leaves once', async () => {
    const millis = 1700000000000;
    const iso = new Date(millis).toISOString();
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar EpochMillis
        type Query {
          now: EpochMillis
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Query: { now: () => millis },
      },
    });
    const schema = stitchSchemas({ subschemas: [{ schema: subgraph }] });

    const result = await graphql({ schema, source: '{ now }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ now: iso });
  });

  it('does not require local serialize output to pass parseValue (asymmetric scalar)', async () => {
    // serialize: number → string; parseValue accepts only numbers (rejects wire).
    const asymmetric = new GraphQLScalarType({
      name: 'AsymMillis',
      serialize(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymMillis.serialize expects number');
        }
        return String(value);
      },
      parseValue(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymMillis.parseValue expects number');
        }
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('AsymMillis.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    const millis = 1700000000000;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar AsymMillis
        type Query {
          now: AsymMillis
        }
      `,
      resolvers: {
        AsymMillis: asymmetric,
        Query: { now: () => millis },
      },
    });

    const result = await graphql({ schema, source: '{ now }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ now: String(millis) });
  });
});

describe('backbone dual-bag: asymmetric input scalar', () => {
  /** serialize → string; parseValue accepts only numbers (reject wire re-entry). */
  function asymInputScalar() {
    return new GraphQLScalarType({
      name: 'AsymInput',
      serialize(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymInput.serialize expects number');
        }
        return String(value);
      },
      parseValue(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymInput.parseValue expects number');
        }
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('AsymInput.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
  }

  it('retains proxy coerced bag; does not re-coerce from serialize-back wire', () => {
    const AsymInput = asymInputScalar();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar AsymInput
        type Query {
          f(x: AsymInput): String
        }
      `,
      resolvers: { AsymInput },
    });
    const document = parse(/* GraphQL */ `
      query ($x: AsymInput) {
        f(x: $x)
      }
    `);
    const operation = document.definitions[0] as any;
    // Info path: already coerced. Wire is the request variables the proxy
    // forwarded from Yoga. Re-coercing the coerced bag would throw.
    const request: any = {
      document,
      info: {
        schema,
        operation,
        variableValues: { x: 7 },
      },
      variables: { x: 7, unused: undefined },
    };
    const bags = buildDualVariableBags(schema, operation, request);
    expect(bags.ok).toBe(true);
    if (bags.ok !== true) {
      return;
    }
    expect(bags.coerced.x).toBe(7);
    expect(bags.wire?.x).toBe(7);
    expect(bags.wire?.unused).toBeUndefined();
  });

  it('Island local arg keeps runtime coerced value under root-proxy (no re-parse)', async () => {
    const AsymInput = asymInputScalar();
    let seenLocal: unknown;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar AsymInput
        type Query {
          local(x: AsymInput): String
        }
      `,
      resolvers: {
        AsymInput,
        Query: {
          local: (_: unknown, { x }: { x: unknown }) => {
            seenLocal = x;
            return 'ok';
          },
        },
      },
    });

    const result = await graphql({
      schema,
      source: /* GraphQL */ `
        query ($x: AsymInput) {
          local(x: $x)
        }
      `,
      variableValues: { x: 7 },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ local: 'ok' });
    expect(seenLocal).toBe(7);
  });

  it('GQL16 serialize-back keeps parseable wire for raw Fetch (not "7")', async () => {
    const AsymInput = asymInputScalar();
    let seenNode: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar AsymInput
        type Query {
          echo(x: AsymInput): String
        }
      `,
      resolvers: {
        AsymInput,
        Query: {
          echo: (_: unknown, { x }: { x: unknown }) => {
            seenNode = x;
            return `got:${x}`;
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: createDefaultExecutor(remote),
        },
      ],
    });

    const document = parse(/* GraphQL */ `
      query ($x: AsymInput) {
        echo(x: $x)
      }
    `);
    const operation = document.definitions[0] as any;
    // GQL16 path: serialize-back must not attach unparseable `"7"` for nodes.
    const wire = wireValuesFromCoerced(schema, operation, { x: 7 });
    expect(wire.x).toBe(7);

    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document,
      variables: { x: 7 },
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'got:7' });
    expect(seenNode).toBe(7);
  });

  it('GQL16 per-field wire keeps enum names when Mix also has asymmetric scalar', async () => {
    // Whole-variable round-trip fallback would send coerced enum internals (1)
    // alongside AsymInput 7; per-field keeps color:"RED" and x:7.
    const AsymInput = new GraphQLScalarType({
      name: 'AsymInput',
      serialize(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymInput.serialize expects number');
        }
        return String(value);
      },
      parseValue(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymInput.parseValue expects number');
        }
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('AsymInput.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    let seenMix: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar AsymInput
        enum Color {
          RED
          GREEN
        }
        input Mix {
          color: Color
          x: AsymInput
        }
        type Query {
          echo(m: Mix): String
        }
      `,
      resolvers: {
        AsymInput,
        // Custom enum internals (not name strings) — whole-object fallback would leak these.
        Color: {
          RED: 1,
          GREEN: 2,
        },
        Query: {
          echo: (_: unknown, { m }: { m: { color: unknown; x: unknown } }) => {
            seenMix = m;
            return `c:${m.color}:x:${m.x}`;
          },
        },
      },
    });
    // Use the subschema that owns custom enum internals — gateway merge may
    // collapse enum values to names; the GQL16 serialize-back path runs against
    // whichever schema has the asymmetric leaf + enum internals.
    const document = parse(/* GraphQL */ `
      query ($m: Mix) {
        echo(m: $m)
      }
    `);
    const operation = document.definitions[0] as any;
    const coerced = { m: { color: 1, x: 7 } };
    const wire = wireValuesFromCoerced(remote, operation, coerced);
    expect(wire.m).toEqual({ color: 'RED', x: 7 });

    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: createDefaultExecutor(remote),
        },
      ],
    });
    // No-info path treats request.variables as raw client input.
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document,
      variables: { m: { color: 'RED', x: 7 } },
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'c:1:x:7' });
    expect(seenMix).toEqual({ color: 1, x: 7 });
  });

  it('local Island parseValue once across execute + projection handoff', async () => {
    // buildDualVariableBags runs once in executeQueryPlan; executor projection
    // finalize projects with the same coerced bag (no second parseValue).
    let parseCount = 0;
    const Counted = new GraphQLScalarType({
      name: 'Counted',
      serialize(value) {
        return value;
      },
      parseValue(value) {
        parseCount += 1;
        return Number(value);
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('Counted.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar Counted
        type Query {
          local(x: Counted): Counted
        }
      `,
      resolvers: {
        Counted,
        Query: {
          local: (_: unknown, { x }: { x: unknown }) => x,
        },
      },
    });
    const document = parse(/* GraphQL */ `
      query ($x: Counted) {
        local(x: $x)
      }
    `);
    // Direct backbone executor (wire JSON) — coerce once, projection reuses bag.
    const executor = getBackboneExecutorBySchema(schema);
    parseCount = 0;
    const result = (await executor({
      document,
      variables: { x: 7 },
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ local: 7 });
    expect(parseCount).toBe(1);
  });

  it('coerce failure does not rebuild bags / re-parseValue valid scalars', async () => {
    // When another variable fails coerce, execute hands off an empty bag so
    // executor projection skips rebuild — Counted.parseValue stays at 1.
    let parseCount = 0;
    const Counted = new GraphQLScalarType({
      name: 'Counted',
      serialize(value) {
        return value;
      },
      parseValue(value) {
        parseCount += 1;
        return Number(value);
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('Counted.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar Counted
        enum Color {
          RED
          GREEN
        }
        type Query {
          local(x: Counted, color: Color): Counted
        }
      `,
      resolvers: {
        Counted,
        Query: {
          local: (_: unknown, { x }: { x: unknown }) => x,
        },
      },
    });
    const document = parse(/* GraphQL */ `
      query ($x: Counted, $color: Color!) {
        local(x: $x, color: $color)
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    parseCount = 0;
    const result = (await executor({
      document,
      variables: { x: 7, color: 'NOT_A_COLOR' },
      context: {},
    })) as ExecutionResult;
    expect('data' in result).toBe(false);
    expect(result.errors?.length).toBeGreaterThan(0);
    expect(result.errors?.[0]?.extensions?.http).toEqual({ status: 400 });
    expect(parseCount).toBe(1);
  });
});

describe('raw node variable wire vs coerced (Upload-like)', () => {
  /** Minimal graphql-upload Upload stand-in: class instance with `.promise`. */
  class UploadLike {
    promise: Promise<{ filename: string }>;
    constructor(filename: string) {
      this.promise = Promise.resolve({ filename });
    }
  }

  function uploadScalar() {
    return new GraphQLScalarType({
      name: 'Upload',
      serialize() {
        throw new TypeError('Upload is input-only');
      },
      parseValue(value) {
        if (value != null && typeof value === 'object' && 'promise' in (value as object)) {
          return (value as UploadLike).promise;
        }
        return value;
      },
      parseLiteral() {
        throw new TypeError('Upload literal is unsupported');
      },
    });
  }

  it('nodeVariableValue keeps JSON/enum wire and falls back for non-plain objects', () => {
    expect(nodeVariableValue('RED', 1)).toBe('RED');
    expect(nodeVariableValue('2020-01-01', new Date('2020-01-01'))).toBe('2020-01-01');
    expect(nodeVariableValue({ a: 1 }, { a: 1 })).toEqual({ a: 1 });
    expect(nodeVariableValue([1, 2], [1, 2])).toEqual([1, 2]);
    expect(nodeVariableValue(null, 'x')).toBeNull();
    expect(nodeVariableValue(undefined, 'coerced')).toBe('coerced');

    const upload = new UploadLike('a.txt');
    const coerced = upload.promise;
    expect(nodeVariableValue(upload, coerced)).toBe(coerced);
    expect(nodeVariableValue(Promise.resolve(1), 1)).toBe(1);
  });

  it('pickClientVariables forwards wire when coerced keys differ after remap', () => {
    const input = { name: 'Bot', userName: 'Carlos', status: false };
    const ctx = {
      wireVariableValues: { input },
      variableValues: { deviceInput: input },
    } as unknown as BackboneExecutionContext;
    expect(pickClientVariables(['input'], ctx)).toEqual({ input });
    expect(pickClientVariables(['deviceInput'], ctx)).toBeUndefined();
  });

  it('raw Fetch prefers coerced when GQL17-style wire is Upload-like', async () => {
    const upload = new UploadLike('doc.txt');
    const coercedFile = upload.promise;
    let seenNodeFile: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Upload
        type Query {
          read(file: Upload): String
        }
      `,
      resolvers: {
        Upload: uploadScalar(),
        Query: {
          read: () => 'ok',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async (req: ExecutionRequest) => {
            seenNodeFile = req.variables?.file;
            return { data: { read: 'ok' } };
          }) as any,
        },
      ],
      resolvers: {
        Upload: uploadScalar(),
      },
    });

    const document = parse(/* GraphQL */ `
      query ($file: Upload) {
        read(file: $file)
      }
    `);
    // No-info path coerces the raw Upload wrapper. Hop prefers the coerced
    // parseValue Promise so multipart still sees the runtime value.
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document,
      variables: { file: upload },
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ read: 'ok' });
    expect(seenNodeFile).toBe(coercedFile);
    expect(seenNodeFile).not.toBe(upload);
  });

  it('raw Fetch still prefers Date string / enum name wire over coerced', async () => {
    let seenNode: { when?: unknown; color?: unknown } | undefined;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Date
        enum Color {
          RED
          GREEN
        }
        type Query {
          echo(when: Date, color: Color): String
        }
      `,
      resolvers: {
        Date: new GraphQLScalarType({
          name: 'Date',
          serialize(value) {
            return value instanceof Date ? value.toISOString().slice(0, 10) : value;
          },
          parseValue(value) {
            if (typeof value !== 'string') {
              throw new TypeError('Date.parseValue expects string');
            }
            return new Date(`${value}T00:00:00.000Z`);
          },
          parseLiteral(ast) {
            if (ast.kind !== Kind.STRING) {
              throw new TypeError('Date.parseLiteral expects string');
            }
            return new Date(`${ast.value}T00:00:00.000Z`);
          },
        }),
        Color: { RED: 1, GREEN: 2 },
        Query: {
          echo: () => 'ok',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async (req: ExecutionRequest) => {
            seenNode = {
              when: req.variables?.when,
              color: req.variables?.color,
            };
            return { data: { echo: 'ok' } };
          }) as any,
        },
      ],
    });

    const document = parse(/* GraphQL */ `
      query ($when: Date, $color: Color) {
        echo(when: $when, color: $color)
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document,
      variables: { when: '2020-01-02', color: 'RED' },
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'ok' });
    expect(seenNode).toEqual({ when: '2020-01-02', color: 'RED' });
  });

  it('GraphQL 17 gateway root proxy forwards coerced Upload to the node', async () => {
    if (versionInfo.major < 17) {
      return;
    }
    const upload = new UploadLike('via-graphql.txt');
    const Upload = uploadScalar();
    let seenNodeFile: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Upload
        type Query {
          read(file: Upload): String
        }
      `,
      resolvers: {
        Upload,
        Query: { read: () => 'ok' },
      },
    });
    // Re-install Upload on the gateway so GraphQL 17 coerce uses parseValue
    // (Promise) while sources[].value stays the Upload wrapper.
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async (req: ExecutionRequest) => {
            seenNodeFile = req.variables?.file;
            return { data: { read: 'ok' } };
          }) as any,
        },
      ],
      resolvers: {
        Upload,
      },
    });
    expect((schema.getType('Upload') as GraphQLScalarType).parseValue(upload)).toBe(upload.promise);

    const result = await graphql({
      schema,
      source: /* GraphQL */ `
        query ($file: Upload) {
          read(file: $file)
        }
      `,
      variableValues: { file: upload },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ read: 'ok' });
    // Coerced parseValue Promise, not the raw Upload wrapper from sources.
    expect(seenNodeFile).toBe(upload.promise);
    expect(seenNodeFile).not.toBe(upload);
  });

  it('request.variables is the wire bag and does not iterate info sources', async () => {
    let seenHop: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
        }
        type Query {
          echo(color: Color): String
        }
      `,
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
        Query: { echo: () => 'ok' },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async (req: ExecutionRequest) => {
            seenHop = req.variables?.color;
            return { data: { echo: 'ok' } };
          }) as any,
        },
      ],
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
      },
    });
    const document = parse(/* GraphQL */ `
      query ($color: Color) {
        echo(color: $color)
      }
    `);
    const operation = document.definitions[0] as any;
    const coercedResult = getVariableValues(schema, operation.variableDefinitions ?? [], {
      color: 'RED',
    });
    expect('errors' in coercedResult ? coercedResult.errors : undefined).toBeUndefined();
    if ('errors' in coercedResult) {
      return;
    }
    // GraphQL 16 returns `{ coerced }`; GraphQL 17 returns `{ variableValues }`.
    const variableValues =
      'variableValues' in coercedResult
        ? coercedResult.variableValues
        : (coercedResult as { coerced: Record<string, unknown> }).coerced;

    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document,
      info: {
        schema,
        operation,
        variableValues,
      } as any,
      // Proxy forwards Yoga's uncoerced variables. Sources would say RED.
      variables: { color: 'GREEN', skipped: undefined },
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'ok' });
    expect(seenHop).toBe('GREEN');
  });

  it('info.variableValues without request variables supplies wire from sources or serialize-back', async () => {
    let seenHop: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
        }
        type Query {
          echo(color: Color): String
        }
      `,
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
        Query: { echo: () => 'ok' },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async (req: ExecutionRequest) => {
            seenHop = req.variables?.color;
            return { data: { echo: 'ok' } };
          }) as any,
        },
      ],
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
      },
    });
    const document = parse(/* GraphQL */ `
      query ($color: Color) {
        echo(color: $color)
      }
    `);
    const operation = document.definitions[0] as any;
    const coercedResult = getVariableValues(schema, operation.variableDefinitions ?? [], {
      color: 'RED',
    });
    expect('errors' in coercedResult ? coercedResult.errors : undefined).toBeUndefined();
    if ('errors' in coercedResult) {
      return;
    }
    // GraphQL 16 returns `{ coerced }`; GraphQL 17 returns `{ variableValues }`.
    const variableValues =
      'variableValues' in coercedResult
        ? coercedResult.variableValues
        : (coercedResult as { coerced: Record<string, unknown> }).coerced;

    const bags = buildDualVariableBags(schema, operation, {
      document,
      info: {
        schema,
        operation,
        variableValues,
      } as any,
      context: {},
    });
    expect(bags.ok).toBe(true);
    if (bags.ok === true) {
      if (bags.sources != null) {
        expect(bags.wire).toBeUndefined();
        expect((bags.sources.color as { value?: unknown } | undefined)?.value).toBe('RED');
      } else {
        expect(bags.wire?.color).toBe('RED');
      }
    }

    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document,
      info: {
        schema,
        operation,
        variableValues,
      } as any,
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'ok' });
    expect(seenHop).toBe('RED');
  });

  it('transform delegate hop receives raw enum wire values', async () => {
    const { RenameTypes } = await import('@graphql-tools/wrap');
    let seenHop: unknown;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
        }
        type Query {
          echo(color: Color): String
        }
      `,
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
        Query: { echo: () => 'ok' },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          transforms: [new RenameTypes(name => name)],
          executor: (async (req: ExecutionRequest) => {
            // Transforms may rewrite $color to a generated name (_echo_color).
            // Assert the hop still receives the wire enum name, not the
            // gateway-coerced internal value (1).
            const vars = req.variables ?? {};
            seenHop = 'color' in vars ? vars.color : Object.values(vars)[0];
            return { data: { echo: 'ok' } };
          }) as any,
        },
      ],
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
      },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($color: Color) {
          echo(color: $color)
        }
      `),
      variables: { color: 'RED' },
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'ok' });
    expect(seenHop).toBe('RED');
  });

  it('omitted operation default is not forwarded as a coerced hop value', async () => {
    let seenVars: Record<string, unknown> | undefined;
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
        }
        type Query {
          echo(color: Color = RED): String
        }
      `,
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
        Query: { echo: () => 'ok' },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async (req: ExecutionRequest) => {
            seenVars = { ...(req.variables ?? {}) };
            return { data: { echo: 'ok' } };
          }) as any,
        },
      ],
      resolvers: {
        Color: { RED: 1, GREEN: 2 },
      },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($color: Color = RED) {
          echo(color: $color)
        }
      `),
      variables: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ echo: 'ok' });
    expect(seenVars?.color).toBeUndefined();
  });
});
