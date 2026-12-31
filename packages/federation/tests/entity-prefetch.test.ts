import { getOperationAST, parse, print } from 'graphql';
import { normalizedExecutor } from '@graphql-tools/executor';
import { buildQueryPlan } from '@graphql-tools/stitch';
import { exampleOperation } from '../../../bench/federation/fixtures/exampleOperation';
import { schema as accounts } from '../../../bench/federation/fixtures/services/accounts/server';
import { schema as inventory } from '../../../bench/federation/fixtures/services/inventory/server';
import { schema as products } from '../../../bench/federation/fixtures/services/products/server';
import { schema as reviews } from '../../../bench/federation/fixtures/services/reviews/server';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';

describe('inventory entity prefetch', () => {
  it('annotates prefetch, keeps 4 HTTP calls, and matches example data', async () => {
    const calls: string[] = [];
    const stitched = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { accounts, inventory, products, reviews },
      onSubgraphExecute(name, req) {
        calls.push(`${name}:${print(req.document).includes('_entities') ? 'ent' : 'root'}`);
      },
    });
    const doc = parse(exampleOperation.query);
    const operation = getOperationAST(doc, exampleOperation.operationName)!;
    const fragments = Object.fromEntries(
      doc.definitions.filter(d => d.kind === 'FragmentDefinition').map(d => [d.name.value, d]),
    );
    const plan = buildQueryPlan(stitched, operation, fragments as any);
    const inv = plan.plan!.nodes.find(
      h => h.kind === 'Fetch' && h.subschema.name === 'INVENTORY',
    ) as any;
    expect(inv?.prefetchDependsOn).toEqual(['f1']);
    expect(inv?.prefetchFlattenPaths).toEqual([['topProducts']]);
    expect(plan.plan!.nodes).toHaveLength(6);

    const result = await normalizedExecutor({
      schema: stitched,
      document: doc,
      operationName: exampleOperation.operationName,
    });
    expect((result as any).errors).toBeUndefined();
    expect((result as any).data).toEqual(exampleOperation.result.data);
    // Prefetch + reuse must not add an inventory HTTP call.
    expect(calls.filter(c => c.startsWith('inventory')).length).toBe(1);
    expect(calls.length).toBe(4);
  });

  it('keeps shippingEstimate data when the root products fetch already has price and weight', async () => {
    const calls: string[] = [];
    const stitched = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { accounts, inventory, products, reviews },
      onSubgraphExecute(name, req) {
        calls.push(`${name}:${print(req.document).includes('_entities') ? 'ent' : 'root'}`);
      },
    });
    const query = /* GraphQL */ `
      {
        topProducts {
          shippingEstimate
          reviews {
            product {
              shippingEstimate
            }
          }
        }
      }
    `;
    const result: any = await normalizedExecutor({
      schema: stitched,
      document: parse(query),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data.topProducts[0].shippingEstimate).toBe(50);
    expect(result.data.topProducts[0].reviews[0].product.shippingEstimate).toBe(50);
    expect(calls.filter(c => c.startsWith('inventory')).length).toBe(1);
    expect(calls.length).toBe(3);
  });
});
