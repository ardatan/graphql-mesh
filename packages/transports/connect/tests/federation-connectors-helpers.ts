import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, type GraphQLSchema } from 'graphql';
import { processConnectDirectives } from '../src/directives/connect.js';

/**
 * Directive SDL required by graphql-js `buildSchema` for Federation Connectors examples
 * (community schemas only @link the specs; they don't inline the directive defs).
 */
export const CONNECTOR_DIRECTIVES = /* GraphQL */ `
  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @key(fields: String!, resolvable: Boolean) repeatable on OBJECT | INTERFACE
  directive @shareable on FIELD_DEFINITION | OBJECT
  directive @external on FIELD_DEFINITION | OBJECT
  directive @source(
    name: String!
    http: SourceHTTP!
    errors: ConnectorErrors
    isSuccess: String
  ) repeatable on SCHEMA
  directive @connect(
    source: String
    http: ConnectHTTP
    selection: String!
    entity: Boolean
    errors: ConnectorErrors
    isSuccess: String
    batch: BatchSettings
  ) repeatable on FIELD_DEFINITION | OBJECT

  input ConnectHTTP {
    GET: String
    HEAD: String
    POST: String
    PUT: String
    PATCH: String
    DELETE: String
    headers: [HTTPHeaderMapping!]
    body: String
    queryParams: String
  }

  input SourceHTTP {
    baseURL: String!
    headers: [HTTPHeaderMapping!]
    queryParams: String
    errors: ConnectorErrors
    isSuccess: String
  }

  input HTTPHeaderMapping {
    name: String!
    value: String
    from: String
  }

  input ConnectorErrors {
    message: String
    extensions: String
  }

  input BatchSettings {
    maxSize: Int
  }
`;

export function loadApolloExample(relativePath: string): string {
  return readFileSync(join(__dirname, 'fixtures/apollo', relativePath), 'utf8');
}

/**
 * Community examples use `extend schema @link @source`. graphql-js needs a full
 * schema definition that keeps those schema directives (especially `@source`).
 */
export function normalizeCommunitySchema(sdl: string): string {
  const match = sdl.match(
    /extend\s+schema([\s\S]*?)(?=\n\s*(?:type|enum|interface|input|scalar)\b)/,
  );
  if (!match) {
    return sdl;
  }
  // Drop comment-only lines inside the schema extension so `@source` stays attached.
  const directives = match[1]
    .split('\n')
    .filter(line => !/^\s*#/.test(line))
    .join('\n')
    .trim();
  const rest = sdl.slice(match.index! + match[0].length);
  const rootOps = [/\btype\s+Query\b/.test(rest) ? '  query: Query' : null]
    .concat(/\btype\s+Mutation\b/.test(rest) ? ['  mutation: Mutation'] : [])
    .filter(Boolean)
    .join('\n');
  return `schema ${directives} {\n${rootOps}\n}\n${rest}`;
}

export function buildConnectorsSchema(exampleSdl: string, fetchImpl: typeof fetch): GraphQLSchema {
  const sdl = `${CONNECTOR_DIRECTIVES}\n${normalizeCommunitySchema(exampleSdl)}`;
  const schema = buildSchema(sdl);
  return processConnectDirectives(schema, { globalFetch: fetchImpl as any });
}
