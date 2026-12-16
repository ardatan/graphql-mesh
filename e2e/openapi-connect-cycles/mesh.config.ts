import { Opts } from '@e2e/opts';
import { defineConfig as defineComposeConfig } from '@graphql-mesh/compose-cli';
import { loadOpenAPISubgraph } from '@omnigraph/openapi';

const opts = Opts(process.argv);
const apiPort = opts.getServicePort('API');

/**
 * OpenAPI User.friends → User $ref (direct cycle). Loader rewrites to
 * `User_friends` wrapper when the Connect selection cycle/`visited` limit
 * would omit the nest — so Hive and Apollo Router both resolve friends.
 */
export const composeConfig = defineComposeConfig({
  subgraphs: [
    {
      sourceHandler: loadOpenAPISubgraph('Users', {
        source: './openapi.yaml',
        endpoint: `http://localhost:${apiPort}`,
        // Default breakCycles: true — only self-ref edges hit the cycle limit.
        connectSelection: { overLimit: 'leavesOnly' },
      }),
    },
  ],
});
