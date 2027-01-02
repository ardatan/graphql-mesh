import { buildSchema, visit, type DocumentNode } from 'graphql';
import { createUnifiedGraphHandler } from '@graphql-hive/router-runtime';
import { ROUTER_QP_ENTITY_REUSE } from '../fixtures/routerQpOptions.js';
import { compare } from './check/compare.js';
import { clashingNames, generateQuery } from './queries/generate.js';
import { DATA_SETS } from './subgraphs/data.js';
import { SCHEMA_NAMES } from './subgraphs/schemas/index.js';
import { getWorld, type World } from './subgraphs/world.js';

const COUNT = Number(process.env.RANDOM_QUERY_COUNT ?? 25);

/** Router itself is wrong when an alias has the name of a field that a gateway reads. */
function hasClashingAlias({ metadata }: World, document: DocumentNode): boolean {
  const clashing = clashingNames(metadata);
  let found = false;
  visit(document, {
    Field({ alias }) {
      found ||= alias !== undefined && clashing.includes(alias.value);
    },
  });
  return found;
}

/**
 * All other tests trust the reference and the strict subgraphs. Hive Router plans queries without
 * any code from Mesh, so when it gets the reference answer with requests that the subgraphs
 * accept, both can be trusted.
 */
describe('reference answer', () => {
  it.each(SCHEMA_NAMES.filter(schema => getWorld(schema).supergraphSdl))(
    'agrees with Hive Router on %s',
    async schema => {
      const world = getWorld(schema);
      const supergraphSdl = world.supergraphSdl!;
      const { executor } = await createUnifiedGraphHandler({ entityReuse: ROUTER_QP_ENTITY_REUSE })(
        {
          unifiedGraph: buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true }),
          getUnifiedGraphSDL: () => supergraphSdl,
          onSubgraphExecute: (subgraph, request) =>
            world.subgraphs.get(subgraph.toLowerCase())!(request),
        },
      );

      const differences: unknown[] = [];
      let compared = 0;
      for (let index = 0; compared < COUNT; index++) {
        const { query, document } = generateQuery(world, 1, index);
        if (hasClashingAlias(world, document)) {
          continue;
        }
        compared++;
        for (const data of DATA_SETS) {
          const actual = await world.withData(data, () =>
            executor!({ document, variables: data.variables, context: {} }),
          );
          const difference = compare(await world.reference(document, data), actual);
          if (difference) {
            differences.push({ query, data: data.name, ...difference });
          }
        }
      }
      expect(differences).toEqual([]);
    },
    600_000,
  );
});
