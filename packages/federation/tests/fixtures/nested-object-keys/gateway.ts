import {
  GraphQLError,
  isAbstractType,
  isObjectType,
  parse,
  print,
  stripIgnoredCharacters,
  validate,
  type GraphQLSchema,
} from 'graphql';
// eslint-disable-next-line import/no-extraneous-dependencies
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromSupergraphSdl } from '../../../src/supergraph';
import { composeLocalSchemasWithApollo } from '../../helpers/composeLocalSchemasWithApollo';
import { subgraphs } from './subgraphs';

type Entity = { __typename: string; n: number };
type Resolver = (parent: Entity) => unknown;

const one = (type: string, n: number): Entity => ({ __typename: type, n });
const many = (type: string, ...ns: number[]) => ns.map(n => one(type, n));
const thing = (n: number) => one(n % 2 ? 'Gear' : 'Tool', n);
const hits = (n: number) => [one('Part', n), one('Lot', n + 1), one('Tool', n + 2)];

/** Object fields. Every other field returns its own name and the number of the object. */
const links: Record<string, Record<string, Resolver>> = {
  Query: {
    me: () => one('User', 1),
    users: () => many('User', 1, 2),
    reviews: () => many('Review', 1, 2, 3),
    review: () => one('Review', 4),
    part: () => one('Part', 1),
    parts: () => many('Part', 1, 2, 5),
    shop: () => one('Shop', 2),
    things: () => [thing(1), thing(2), thing(3)],
    hits: () => hits(1),
    box: () => one('Box', 3),
    topPart: () => one('Part', 6),
    topLot: () => one('Lot', 5),
  },
  User: {
    part: ({ n }) => one('Part', n + 1),
    parts: ({ n }) => many('Part', n, n + 3),
    lot: ({ n }) => one('Lot', n + 1),
    shops: ({ n }) => many('Shop', n, n + 1),
    thing: ({ n }) => thing(n),
    hits: ({ n }) => hits(n + 1),
    box: ({ n }) => one('Box', n + 1),
    slot: ({ n }) => one('Slot', n + 2),
    reviews: ({ n }) => many('Review', n + 1, n + 2),
    fav: ({ n }) => one('Part', n + 2),
    favs: ({ n }) => many('Part', n + 2, n + 4),
  },
  Review: {
    author: ({ n }) => one('User', n),
    part: ({ n }) => one('Part', n),
    parts: ({ n }) => many('Part', n, n + 1),
    lot: ({ n }) => one('Lot', n),
    route: ({ n }) => one('Route', n),
    shop: ({ n }) => one('Shop', n),
    thing: ({ n }) => thing(n),
    things: ({ n }) => [thing(n), thing(n + 1)],
    hits: ({ n }) => hits(n),
  },
  Box: { part: ({ n }) => one('Part', n + 1), shop: ({ n }) => one('Shop', n + 1) },
  Gear: { depot: ({ n }) => one('Depot', n) },
  Tool: { depot: ({ n }) => one('Depot', n) },
  Part: {
    depot: ({ n }) => one('Depot', n),
    twin: ({ n }) => one('Part', n + 1),
    lot: ({ n }) => one('Lot', n + 2),
  },
  Depot: { boss: ({ n }) => one('User', n) },
  Lot: { site: ({ n }) => one('Site', n) },
  Site: { zone: ({ n }) => one('Zone', n) },
  Route: { from: ({ n }) => one('Depot', n), to: ({ n }) => one('Depot', n + 1) },
  Shop: { addr: ({ n }) => one('Addr', n) },
  Slot: { shelf: ({ n }) => one('Shelf', n) },
};

const keys: Record<string, string[][]> = {
  User: [['id']],
  Tool: [['id']],
  Shelf: [['id']],
  Part: [['num', 'depot.code']],
  Gear: [['serial', 'depot.code']],
  Lot: [['site.code', 'site.zone.id']],
  Route: [['from.code', 'to.code']],
  Shop: [['id'], ['addr.zip', 'name']],
  Slot: [['pos', 'shelf.id']],
};

/** Accepts only a complete key whose parts all name the same object. */
function loadReference(type: string, reference: object): Entity {
  for (const key of keys[type]!) {
    const values = key.map(path =>
      path.split('.').reduce<any>((value, name) => value?.[name], reference),
    );
    if (values.some(value => typeof value !== 'string')) {
      continue;
    }
    const [n, ...others] = values.map(value => Number(value.match(/\d+$/)![0]));
    // The second depot of a route is the next one.
    if (others.every(other => other === (type === 'Route' ? n! + 1 : n))) {
      return { ...reference, ...one(type, n!) };
    }
  }
  throw new Error(`Invalid key for ${type}: ${JSON.stringify(reference)}`);
}

function resolversFor(schema: GraphQLSchema) {
  const resolvers: Record<string, Record<string, any>> = {};
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('_')) {
      continue;
    }
    if (isAbstractType(type)) {
      resolvers[type.name] = { __resolveType: (value: Entity) => value.__typename };
    } else if (isObjectType(type)) {
      const fields: Record<string, any> = (resolvers[type.name] = {});
      for (const [name, field] of Object.entries(type.getFields())) {
        if (!name.startsWith('_')) {
          fields[name] =
            links[type.name]?.[name] ??
            (({ n }: Entity) => (String(field.type) === 'Int' ? n * 10 : `${name}${n}`));
        }
      }
      if (keys[type.name]) {
        fields.__resolveReference = (reference: object) => loadReference(type.name, reference);
      }
    }
  }
  if (resolvers.Lot?.tax) {
    resolvers.Lot.tax = ({ n, site }: Entity & { site?: { floor?: number } }) => {
      if (site?.floor !== n * 10) {
        throw new Error('Lot.tax needs the floor of its site');
      }
      return `tax${n}`;
    };
  }
  return resolvers;
}

export async function createGateway() {
  const schemas = Object.entries(subgraphs).map(([name, sdl]) => {
    const typeDefs = parse(sdl);
    return {
      name,
      schema: buildSubgraphSchema([
        { typeDefs, resolvers: resolversFor(buildSubgraphSchema([{ typeDefs }])) },
      ]),
    };
  });
  const requests: string[] = [];
  const gateway = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: await composeLocalSchemasWithApollo(schemas),
    onSubschemaConfig(config) {
      const { name, schema } = schemas.find(s => s.name === config.name.toLowerCase())!;
      const executor = createDefaultExecutor(schema);
      config.executor = request => {
        requests.push(name);
        const [error] = validate(schema, request.document);
        // GraphQL 17 accepts `site {}`, other servers do not.
        if (/{\s*}/.test(print(request.document))) {
          return { errors: [new GraphQLError('Empty selection')] };
        }
        return error ? { errors: [error] } : executor(request);
      };
    },
  });
  return async function execute(query: string, variableValues?: Record<string, boolean>) {
    requests.length = 0;
    const result = await normalizedExecutor({
      schema: gateway,
      document: parse(stripIgnoredCharacters(query)),
      variableValues,
    });
    return { result, requests: [...requests] };
  };
}
