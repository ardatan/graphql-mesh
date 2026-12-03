import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { print } from 'graphql';
import type { DocumentNode } from 'graphql';
import { getStitchedSchemaFromSupergraphSdl } from '../src/index';

it('split subgraphs correctly', () => {
  const supergraphSdl = readFileSync(
    join(__dirname, 'fixtures/connectors/supergraph.graphql'),
    'utf-8',
  );
  const subgraphAstMap: Record<string, DocumentNode> = {};
  getStitchedSchemaFromSupergraphSdl({
    supergraphSdl,
    onSubgraphAST(name, subgraphAST) {
      subgraphAstMap[name] = subgraphAST;
      return subgraphAST;
    },
  });
  expect(Object.keys(subgraphAstMap).sort()).toEqual(['LISTINGS', 'PRODUCTS']);
  for (const subgraphName of Object.keys(subgraphAstMap).sort()) {
    const subgraphAst = subgraphAstMap[subgraphName]!;
    expect(print(subgraphAst)).toMatchSnapshot(subgraphName);
  }
});
