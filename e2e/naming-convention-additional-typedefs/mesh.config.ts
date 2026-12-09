import { Opts } from '@e2e/opts';
import { createNamingConventionTransform, defineConfig } from '@graphql-mesh/compose-cli';
import { loadOpenAPISubgraph } from '@omnigraph/openapi';

const opts = Opts(process.argv);
const authorsPort = opts.getServicePort('authors');
const booksPort = opts.getServicePort('books');

export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadOpenAPISubgraph('authors', {
        source: './authors.openapi.yaml',
        endpoint: `http://localhost:${authorsPort}`,
        ignoreErrorResponses: true,
      }),
      transforms: [
        createNamingConventionTransform({
          fieldNames: 'camelCase',
          fieldArgumentNames: 'camelCase',
        }),
      ],
    },
    {
      sourceHandler: loadOpenAPISubgraph('books', {
        source: './books.openapi.yaml',
        endpoint: `http://localhost:${booksPort}`,
        ignoreErrorResponses: true,
      }),
      transforms: [
        createNamingConventionTransform({
          fieldNames: 'camelCase',
          fieldArgumentNames: 'camelCase',
        }),
      ],
    },
  ],
  additionalTypeDefs: /* GraphQL */ `
    extend type Book {
      author: Author
        @resolveTo(
          sourceName: "authors"
          sourceTypeName: "Query"
          sourceFieldName: "getAuthor"
          requiredSelectionSet: "{ authorId }"
          sourceArgs: { authorId: "{root.authorId}" }
        )
    }
  `,
});
