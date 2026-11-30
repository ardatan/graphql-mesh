
import { parse } from 'graphql';
import { getStitchingOptionsFromSupergraphSdl } from '../src/supergraph';

const SUPERGRAPH_SDL = /* GraphQL */ `
  schema
    @link(url: "https://specs.apollo.dev/link/v1.0")
    @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
    @link(url: "https://specs.apollo.dev/context/v0.1", for: SECURITY) {
    query: Query
  }
  directive @link(url: String, as: String, for: link__Purpose, import: [link__Import]) repeatable on SCHEMA
  directive @join__graph(name: String!, url: String!) on ENUM_VALUE
  directive @join__field(graph: join__Graph, requires: join__FieldSet, provides: join__FieldSet, type: String, external: Boolean, override: String, overrideLabel: String, usedOverridden: Boolean, contextArguments: [join__ContextArgument!]) on FIELD_DEFINITION
  directive @join__type(graph: join__Graph!, key: join__FieldSet, extension: Boolean! = false, resolvable: Boolean! = true, isInterfaceObject: Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
  directive @join__unionMember(graph: join__Graph!, member: String!) repeatable on UNION
  directive @join__implements(graph: join__Graph!, interface: String!) repeatable on OBJECT | INTERFACE
  directive @join__enumValue(graph: join__Graph!) repeatable on ENUM_VALUE
  directive @join__context(name: String!, type: String!) on SCHEMA
  directive @context(name: String!) on OBJECT | INTERFACE | UNION
  directive @fromContext(field: String!) on ARGUMENT_DEFINITION
  scalar join__FieldSet
  scalar join__FieldValue
  scalar link__Import
  enum link__Purpose { SECURITY EXECUTION }
  enum join__Graph { ACCOUNTS @join__graph(name: "accounts", url: "http://localhost/accounts") }
  input join__ContextArgument { name: String!, type: String!, context: String!, selection: join__FieldValue! }
  type Query @join__type(graph: ACCOUNTS) { users: [User] @join__field(graph: ACCOUNTS) }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int @join__field(graph: ACCOUNTS, type: "Int", contextArguments: [{ name: "code", type: "String", context: "accounts__userContext", selection: " { currency }" }])
  }
`;

test('opts', () => {
  // Patch: use the real SUPERGRAPH from the from-context test by reading createGateway
  const opts = getStitchingOptionsFromSupergraphSdl({ supergraphSdl: SUPERGRAPH_SDL });
  console.error('providers', opts.contextProviders);
  const sub = opts.subschemas?.[0] as any;
  console.error('amount', JSON.stringify(sub?.merge?.Transaction?.fields?.amount));
  console.error('merge keys', Object.keys(sub?.merge?.Transaction?.fields || {}));
  expect(opts.contextProviders).toBeDefined();
});
