import { defineConfig } from '@graphql-mesh/compose-cli';
import { loadOpenAPISubgraph } from '@omnigraph/openapi';

export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadOpenAPISubgraph('Pets', {
        source: './swagger/pets.json',
        endpoint: `http://localhost:{$request.headers['x-upstream-port']->first ?? 4001}`,
      }),
    },
  ],
});
