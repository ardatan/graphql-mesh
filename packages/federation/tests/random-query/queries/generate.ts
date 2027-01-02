import {
  getNamedType,
  isAbstractType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isObjectType,
  isRequiredArgument,
  parse,
  print,
  stripIgnoredCharacters,
  validate,
  type DocumentNode,
  type GraphQLField,
  type GraphQLInputType,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';
import type { Metadata } from '../subgraphs/metadata.js';
import type { World } from '../subgraphs/world.js';
import { createRandom, hash, type Random } from './random.js';

export interface GeneratedQuery {
  schema: string;
  seed: number;
  index: number;
  query: string;
  document: DocumentNode;
}

const MAX_LENGTH = 1200;

/** The query as a document, or `undefined` when it is not valid. */
export function parseValid(schema: GraphQLSchema, query: string): DocumentNode | undefined {
  let document: DocumentNode;
  try {
    document = parse(query, { noLocation: true });
  } catch {
    return undefined;
  }
  return validate(schema, document).length ? undefined : document;
}

/** One spelling per query, so that texts can be compared and hashed. */
export function normalizeQuery(query: string): string {
  return stripIgnoredCharacters(print(parse(query, { noLocation: true })));
}

/** The fields that Mesh reads for itself. An alias with such a name can pose as one of them. */
export function clashingNames({ keyNames, requiredNames }: Metadata): string[] {
  return ['__typename', ...keyNames, ...requiredNames];
}

/**
 * Query number `index` of a seed. Every query has its own random state, so one failure can be
 * repeated without generating the queries before it.
 */
export function generateQuery(
  { name, publicSchema: schema, metadata }: Pick<World, 'name' | 'publicSchema' | 'metadata'>,
  seed: number,
  index: number,
): GeneratedQuery {
  const clashing = clashingNames(metadata);
  for (let attempt = 0; attempt < 1000; attempt++) {
    const random = createRandom(hash(name, seed, index, attempt));
    const text = randomQuery(schema, clashing, random);
    if (text.length > MAX_LENGTH) {
      continue;
    }
    const document = parseValid(schema, text);
    if (document) {
      return { schema: name, seed, index, query: normalizeQuery(text), document };
    }
  }
  throw new Error(`No valid query for ${name}:${seed}:${index}`);
}

function randomQuery(schema: GraphQLSchema, clashing: readonly string[], random: Random): string {
  const fragments: { name: string; type: string; body: string }[] = [];
  const conditions = new Set<string>();

  const directive = () => {
    if (!random.chance(0.08)) {
      return '';
    }
    const variable = random.pick(['a', 'b']);
    conditions.add(variable);
    return ` @${random.pick(['include', 'skip'])}(if: $${variable})`;
  };

  const spread = (type: string, depth: number) => {
    const reused = fragments.filter(f => f.type === type);
    if (reused.length && random.chance(0.3)) {
      return `...${random.pick(reused).name}${directive()}`;
    }
    const body = selectionSet(schema.getType(type)!, depth);
    if (random.chance(0.3)) {
      const name = `F${fragments.length}`;
      fragments.push({ name, type, body });
      return `...${name}${directive()}`;
    }
    return `... on ${type}${directive()} ${body}`;
  };

  const randomAlias = (fieldName: string) =>
    `${random.pick(random.chance(0.6) ? clashing : ['x', 'y', `${fieldName}2`])}: `;

  const fieldSelection = (field: GraphQLField<unknown, unknown>, depth: number) => {
    const alias = random.chance(0.1) ? randomAlias(field.name) : '';
    const args = field.args.flatMap(arg =>
      isRequiredArgument(arg)
        ? [`${arg.name}: ${argument(arg.type, random)}`]
        : random.chance(0.4)
          ? [`${arg.name}: ${argument(arg.type, random)}`]
          : [],
    );
    const head = `${alias}${field.name}${args.length ? `(${args.join(', ')})` : ''}${directive()}`;
    const type = getNamedType(field.type);
    return isObjectType(type) || isAbstractType(type)
      ? `${head} ${selectionSet(type, depth - 1)}`
      : head;
  };

  const selectionSet = (type: GraphQLNamedType, depth: number): string => {
    const parts: string[] = [];
    if (random.chance(0.15)) {
      parts.push(`${random.chance(0.1) ? randomAlias('typename') : ''}__typename`);
    }
    const fields =
      'getFields' in type && !isInputObjectType(type)
        ? (Object.values(type.getFields()) as GraphQLField<unknown, unknown>[])
        : [];
    const composite = fields.filter(f => {
      const named = getNamedType(f.type);
      return isObjectType(named) || isAbstractType(named);
    });
    const id = fields.find(f => f.name === 'id' || f.name === 'upc');
    if (id && random.chance(0.3)) {
      parts.push(id.name);
    }
    // Asking twice for a plain field is not interesting, asking twice for an object is.
    const plain = fields.filter(
      f => !composite.includes(f) && (f !== id || !parts.includes(f.name)),
    );
    const usable = depth > 0 ? [...plain, ...composite, ...composite] : plain;
    const count = 1 + random.int(3);
    for (let i = 0; i < count; i++) {
      if (isAbstractType(type) && depth > -2 && (!usable.length || random.chance(0.65))) {
        const target = random.chance(0.15) ? type : random.pick(schema.getPossibleTypes(type));
        parts.push(spread(target.name, depth - 0.5));
      } else if (usable.length) {
        const field = random.pick(usable);
        if (plain.includes(field)) {
          usable.splice(usable.indexOf(field), 1);
        }
        parts.push(fieldSelection(field, depth));
      }
    }
    if (depth > 0 && random.chance(0.08)) {
      parts.push(
        random.chance(0.5)
          ? spread(type.name, depth - 1)
          : `...${directive()} ${selectionSet(type, depth - 1)}`,
      );
    }
    return `{ ${parts.length ? parts.join(' ') : '__typename'} }`;
  };

  const rootFields = Object.values(schema.getQueryType()!.getFields());
  const depth = 2 + random.int(4);
  const roots = Array.from({ length: random.chance(0.15) ? 2 : 1 }, () =>
    fieldSelection(random.pick(rootFields), depth),
  );
  const variables = [...conditions].sort().map(name => `$${name}: Boolean!`);
  return [
    `query${variables.length ? `(${variables.join(', ')})` : ''} { ${roots.join(' ')} }`,
    ...fragments.map(f => `fragment ${f.name} on ${f.type} ${f.body}`),
  ].join(' ');
}

function argument(type: GraphQLInputType, random: Random): string {
  if (isNonNullType(type)) {
    return argument(type.ofType, random);
  }
  if (isListType(type)) {
    return `[${argument(type.ofType, random)}]`;
  }
  if (isEnumType(type)) {
    return random.pick(type.getValues()).name;
  }
  if (isInputObjectType(type)) {
    const fields = Object.values(type.getFields()).filter(() => random.chance(0.6));
    return `{ ${fields.map(f => `${f.name}: ${argument(f.type, random)}`).join(', ')} }`;
  }
  switch (type.name) {
    case 'Int':
      return String(1 + random.int(3));
    case 'Boolean':
      return random.pick(['true', 'false']);
    default:
      return `"${random.pick(['one', 'two'])}"`;
  }
}
