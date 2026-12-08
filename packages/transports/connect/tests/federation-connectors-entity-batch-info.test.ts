import {
  buildSchema,
  GraphQLID,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLString,
  parse,
  type GraphQLResolveInfo,
} from 'graphql';
import { pickEntityBatchChunkInfo } from '../src/directives/entityBatch/loader.js';
import {
  collectIdKeyPaths,
  entityBatchIdentityKey,
} from '../src/directives/entityBatch/rematch.js';
import {
  buildODataSelectExpand,
  MESH_CONNECT_SKIP_ODATA_SELECT,
} from '../src/directives/odataConnectProfile.js';

function mockInfo(
  fieldName: string,
  selection: string,
  returnType: GraphQLObjectType,
): GraphQLResolveInfo {
  const doc = parse(`query { ${fieldName} ${selection} }`);
  const fieldNode = (doc.definitions[0] as any).selectionSet.selections[0];
  return {
    fieldName,
    fieldNodes: [fieldNode],
    returnType,
    parentType: returnType,
    path: { key: fieldName, typename: returnType.name },
    schema: buildSchema(
      `type Query { ${fieldName}: ${returnType.name} } type ${returnType.name} { id: ID }`,
    ),
    fragments: {},
    rootValue: null,
    operation: doc.definitions[0] as any,
    variableValues: {},
  } as unknown as GraphQLResolveInfo;
}

describe('entity batch info + identity helpers', () => {
  const Product = new GraphQLObjectType({
    name: 'Product',
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      code: { type: GraphQLString },
      name: { type: GraphQLString },
    },
  });

  it('pickEntityBatchChunkInfo keeps agreeing selections and skips OData when they differ', () => {
    const a = mockInfo('product', '{ id name }', Product);
    const b = mockInfo('product', '{ id name }', Product);
    expect(pickEntityBatchChunkInfo([a, b], a)).toBe(a);

    const otherField = mockInfo('item', '{ id name }', Product);
    const skipped = pickEntityBatchChunkInfo([a, otherField], a);
    expect(skipped).not.toBe(a);
    expect((skipped as any)[MESH_CONNECT_SKIP_ODATA_SELECT]).toBe(true);
    expect(skipped.fieldNodes).toEqual([]);

    const sameFieldDiffSel = mockInfo('product', '{ id }', Product);
    const skippedSel = pickEntityBatchChunkInfo([a, sameFieldDiffSel], a);
    expect((skippedSel as any)[MESH_CONNECT_SKIP_ODATA_SELECT]).toBe(true);
  });

  it('buildODataSelectExpand returns empty when skip symbol is set', () => {
    const info = mockInfo('product', '{ id name }', Product);
    (info as any)[MESH_CONNECT_SKIP_ODATA_SELECT] = true;
    expect(buildODataSelectExpand(info, 'id name')).toEqual({ select: [], expand: [] });
  });

  it('normalizes 1/"1" only for GraphQL ID key paths', () => {
    const idPaths = collectIdKeyPaths(Product, ['id', 'code']);
    expect([...idPaths]).toEqual(['id']);
    expect(entityBatchIdentityKey({ id: 1 }, ['id'], idPaths)).toBe(
      entityBatchIdentityKey({ id: '1' }, ['id'], idPaths),
    );
    expect(entityBatchIdentityKey({ code: 1 }, ['code'], idPaths)).not.toBe(
      entityBatchIdentityKey({ code: '1' }, ['code'], idPaths),
    );
  });
});
