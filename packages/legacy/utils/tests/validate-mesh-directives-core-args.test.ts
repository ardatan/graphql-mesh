import { buildSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

describe('validateMeshDirectives: core args', () => {
  describe('core directive args and Neo4j', () => {
    it('validates @pubsubOperation/@pubsubPublish pubsubTopic and @hoist.pathConfig items', () => {
      const pubsubSchema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
        type Subscription {
          events: String
        }
      `);
      (pubsubSchema.extensions as any) = {
        directives: {
          link: [
            { url: 'https://specs.graphql-mesh.dev/pubsub/v0.1', import: ['@pubsubOperation'] },
          ],
        },
      };
      (pubsubSchema.getType('Subscription') as any).getFields().events.extensions = {
        directives: { pubsubOperation: [{}] },
      };
      expect(() => validateMeshDirectives(pubsubSchema)).toThrow(
        /@pubsubOperation\.pubsubTopic is required and must be a non-empty string on field "Subscription\.events"/,
      );

      const hoistSchema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
      `);
      (hoistSchema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@hoist'] }],
        },
      };
      (hoistSchema.getType('Query') as any).getFields().ok.extensions = {
        directives: { hoist: [{ pathConfig: [] }] },
      };
      expect(() => validateMeshDirectives(hoistSchema)).toThrow(
        /@hoist\.pathConfig must not be empty on field "Query\.ok"/,
      );
    });

    it('validates Neo4j directive args and locations on Neo4j subgraphs', () => {
      const schema = buildSchema(/* GraphQL */ `
        type Query {
          movies: [Movie]
        }
        type Movie {
          title: String
          actors: [String]
        }
      `);
      (schema.extensions as any) = {
        directives: {
          link: [
            { url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] },
            {
              url: 'https://specs.graphql-mesh.dev/neo4j/v0.1',
              import: ['@node', '@relationship', '@cypher'],
            },
          ],
          transport: [{ subgraph: 'Movies', kind: 'neo4j' }],
        },
      };
      const movie = schema.getType('Movie') as any;
      movie.extensions = { directives: { node: [{}] } };
      movie.getFields().actors.extensions = {
        directives: { relationship: [{ type: 'ACTED_IN', direction: 'SIDEWAYS' }] },
      };
      expect(() => validateMeshDirectives(schema)).toThrow(
        /@relationship\.direction "SIDEWAYS" is invalid on field "Movie\.actors"/,
      );

      movie.getFields().actors.extensions = {
        directives: { cypher: [{ statement: 'RETURN 1' }] },
      };
      expect(() => validateMeshDirectives(schema)).toThrow(
        /@cypher\.columnName is required and must be a non-empty string on field "Movie\.actors"/,
      );
    });
  });
});
