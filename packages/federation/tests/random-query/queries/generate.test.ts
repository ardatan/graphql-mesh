import { SCHEMA_NAMES, type SchemaName } from '../subgraphs/schemas/index.js';
import { getWorld } from '../subgraphs/world.js';
import { clashingNames, generateQuery } from './generate.js';
import { hash } from './random.js';

const COUNT = 100;

function generate(schema: SchemaName, seed: number): string[] {
  const world = getWorld(schema);
  return Array.from({ length: COUNT }, (_, index) => generateQuery(world, seed, index).query);
}

const queriesOf = Object.fromEntries(SCHEMA_NAMES.map(schema => [schema, generate(schema, 7)]));

describe('query generator', () => {
  it('gives the same queries for a seed with every GraphQL and Node version', () => {
    const hashes = SCHEMA_NAMES.map(schema => [schema, hash(...queriesOf[schema]!)]);
    // Changes with the generator and the schemas. Update it when that was on purpose.
    expect(Object.fromEntries(hashes)).toMatchInlineSnapshot(`
{
  "library": 3865031004,
  "market": 2492486192,
  "shop": 3876748671,
  "travel": 2436885482,
}
`);
  });

  it('gives other queries for another seed', () => {
    const queries = new Set(queriesOf.shop);
    // Short queries can come up under both seeds.
    const repeated = generate('shop', 8).filter(query => queries.has(query));
    expect(repeated.length).toBeLessThan(COUNT / 10);
  });

  it.each(SCHEMA_NAMES)('rarely repeats a query on %s', schema => {
    expect(new Set(queriesOf[schema]).size).toBeGreaterThan(COUNT * 0.9);
  });

  it.each(SCHEMA_NAMES)(
    'uses fragments, conditions and aliases that clash with fields Mesh reads on %s',
    schema => {
      const text = queriesOf[schema]!.join('\n');
      expect(text).toMatch(/\.\.\.F\d/);
      expect(text).toMatch(/@include\(if:\$/);
      expect(text).toMatch(/@skip\(if:\$/);
      const missing = clashingNames(getWorld(schema).metadata).filter(
        name => !text.includes(`${name}:`),
      );
      expect(missing).toEqual([]);
    },
  );
});
