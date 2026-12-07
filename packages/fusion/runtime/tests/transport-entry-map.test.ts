import { buildSchema } from 'graphql';
import { handleFederationSupergraph } from '../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../src/utils.js';
import { buildPubSubSupergraph } from './transport-entry-map-helpers.js';

describe('getTransportEntryMapUsingFusionAndFederationDirectives', () => {
  it('does not write resolved transport entries onto the input schema extensions', () => {
    const schema = buildSchema(`
      type Query {
        hello: String
      }
    `);
    const before = schema.extensions;
    getTransportEntryMapUsingFusionAndFederationDirectives(schema, {
      '*': { kind: 'http', location: 'http://example.com/graphql' },
    });
    expect(schema.extensions).toBe(before);
    expect((schema.extensions as any)?.directives?.transport).toBeUndefined();
  });

  it('accepts specs.graphql-mesh.dev @link URLs (v0.1)', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])

        directive @link(
          url: String
          as: String
          for: link__Purpose
          import: [link__Import]
        ) repeatable on SCHEMA

        directive @transport(subgraph: String, kind: String, location: String) on SCHEMA

        scalar link__Import

        enum link__Purpose {
          SECURITY
          EXECUTION
        }

        type Query {
          hello: String
        }
      `,
      { assumeValid: true },
    );

    expect(() =>
      getTransportEntryMapUsingFusionAndFederationDirectives(schema, {
        '*': { kind: 'http', location: 'http://example.com/graphql' },
      }),
    ).not.toThrow();
  });

  it('rejects unsupported specs.graphql-mesh.dev versions', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema @link(url: "https://specs.graphql-mesh.dev/core/v9.9", import: ["@transport"])

        directive @link(
          url: String
          as: String
          for: link__Purpose
          import: [link__Import]
        ) repeatable on SCHEMA

        scalar link__Import

        enum link__Purpose {
          SECURITY
          EXECUTION
        }

        type Query {
          hello: String
        }
      `,
      { assumeValid: true },
    );

    expect(() => getTransportEntryMapUsingFusionAndFederationDirectives(schema)).toThrow(
      /unsupported Mesh spec "core" version v9\.9/,
    );
  });

  it('rejects older supergraphs importing pubsub directives from core/v0.1', () => {
    const { supergraphSdl, unifiedGraph } = buildPubSubSupergraph(
      'https://specs.graphql-mesh.dev/core/v0.1',
    );

    expect(() => getTransportEntryMapUsingFusionAndFederationDirectives(unifiedGraph)).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() =>
      handleFederationSupergraph({
        unifiedGraph,
        getUnifiedGraphSDL: () => supergraphSdl,
        onSubgraphExecute() {
          return { data: {} };
        },
      }),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    const singleImportGraph = buildSchema(/* GraphQL */ `
      type Query {
        hello: String
      }
    `);
    (singleImportGraph.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: '@pubsubPublish' }],
      },
    };
    expect(() => getTransportEntryMapUsingFusionAndFederationDirectives(singleImportGraph)).toThrow(
      /@pubsubPublish belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    const aliasedImportGraph = buildSchema(/* GraphQL */ `
      type Query {
        hello: String
      }
    `);
    (aliasedImportGraph.extensions as any) = {
      directives: {
        link: [
          {
            url: 'https://specs.graphql-mesh.dev/core/v0.1',
            import: [{ name: '@pubsubOperation', as: '@mySub' }],
          },
        ],
      },
    };
    expect(() =>
      getTransportEntryMapUsingFusionAndFederationDirectives(aliasedImportGraph),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
  });
});
