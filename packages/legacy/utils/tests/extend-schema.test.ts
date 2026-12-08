import {
  buildSchema,
  extendSchema as graphqlExtendSchema,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  parse,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import {
  extendSchemaPreservingExtensions,
  omitDefinitionsAlreadyOnSchema,
} from '../src/extend-schema';
import { RESOLVE_TO_DIRECTIVE_DEF } from '../src/resolve-to-directive';

describe('extendSchemaPreservingExtensions', () => {
  it('keeps schema.extensions.directives after extend (graphql@16 drops them)', () => {
    const query = new GraphQLObjectType({
      name: 'Query',
      fields: { a: { type: GraphQLString } },
    });
    const schema = new GraphQLSchema({
      query,
      extensions: {
        directives: {
          source: [{ name: 'Example', http: { baseURL: 'https://example.com' } }],
          link: [{ url: 'https://specs.apollo.dev/connect/v0.4', import: ['@connect', '@source'] }],
        },
      },
    });

    const stock = graphqlExtendSchema(schema, parse(`extend type Query { b: String }`));
    // Document the graphql-js behavior this helper papers over on v16.
    if (Object.keys(stock.extensions || {}).length === 0) {
      expect(getDirectiveExtensions(stock)).toEqual({});
    }

    const preserved = extendSchemaPreservingExtensions(
      schema,
      parse(`extend type Query { b: String }`),
    );
    expect(getDirectiveExtensions(preserved)).toEqual({
      source: [{ name: 'Example', http: { baseURL: 'https://example.com' } }],
      link: [{ url: 'https://specs.apollo.dev/connect/v0.4', import: ['@connect', '@source'] }],
    });
    expect(preserved.getQueryType()?.getFields().b).toBeDefined();
  });

  it('omits companion scalars already stamped by Connectors when adding @resolveTo', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        """
        Connectors companion
        """
        scalar JSONSelection
        type Query {
          a: String
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );

    const filtered = omitDefinitionsAlreadyOnSchema(schema, RESOLVE_TO_DIRECTIVE_DEF);
    const names = filtered.definitions.map(d => ('name' in d && d.name ? d.name.value : d.kind));
    expect(names).toEqual(['ResolveToSourceArgs', 'resolveTo']);
    expect(names).not.toContain('JSONSelection');

    const extended = extendSchemaPreservingExtensions(schema, RESOLVE_TO_DIRECTIVE_DEF, {
      assumeValid: true,
      assumeValidSDL: true,
    });
    expect(extended.getType('JSONSelection')?.description).toBe('Connectors companion');
    expect(extended.getType('ResolveToSourceArgs')).toBeDefined();
    expect(extended.getDirective('resolveTo')).toBeDefined();
    expect(extended.getDirective('resolveTo')?.args.some(a => a.name === 'resultSelection')).toBe(
      true,
    );
  });

  it('returns the same schema when every definition already exists', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        scalar ResolveToSourceArgs
        scalar JSONSelection
        directive @resolveTo(sourceName: String, resultSelection: JSONSelection) on FIELD_DEFINITION
        type Query {
          a: String
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const next = extendSchemaPreservingExtensions(schema, RESOLVE_TO_DIRECTIVE_DEF, {
      assumeValid: true,
      assumeValidSDL: true,
    });
    expect(next).toBe(schema);
  });
});
