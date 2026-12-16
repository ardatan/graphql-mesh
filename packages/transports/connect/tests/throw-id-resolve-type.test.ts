import {
  buildSchema,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLString,
  GraphQLUnionType,
  type GraphQLTypeResolver,
} from 'graphql';
import {
  getMeshGeneratedResolveTypeMemberKey,
  getTypeResolverForAbstractType,
  isMeshGeneratedResolveType,
  meshResolveTypeMemberKey,
} from '../src/directives/getTypeResolverForAbstractType.js';
import { processDirectives } from '../src/directives/process.js';

describe('abstract resolveType __throw_* discriminators', () => {
  const First = new GraphQLObjectType({
    name: 'First',
    fields: { message: { type: GraphQLString } },
  });
  const Second = new GraphQLObjectType({
    name: 'Second',
    fields: { message: { type: GraphQLString } },
  });
  const GoSuccess = new GraphQLObjectType({
    name: 'GoSuccess',
    fields: { value: { type: GraphQLString } },
  });

  it('prefers __throw_<Type>===true over shared field-name scoring', () => {
    const resolveType = getTypeResolverForAbstractType({
      possibleTypes: [GoSuccess, First, Second],
    });
    expect(
      resolveType(
        { message: 'x', __throw_Second: true, __throw_First: false },
        null as any,
        null as any,
        null as any,
      ),
    ).toBe('Second');
    expect(
      resolveType(
        { message: 'x', __throw_First: true, __throw_Second: false },
        null as any,
        null as any,
        null as any,
      ),
    ).toBe('First');
  });

  it('survives processDirectives overwriting union resolveType after SDL rebuild', () => {
    const sdl = `
      union GoResult = GoSuccess | First | Second
      type GoSuccess { value: String }
      type First { message: String }
      type Second { message: String }
      type Query { go: GoResult }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('GoResult') as GraphQLUnionType;
    const resolveType = union.resolveType!;
    expect(
      resolveType(
        { message: 'from-second', __throw_Second: true, __throw_First: false, field0: false },
        null as any,
        { schema } as any,
        union,
      ),
    ).toBe('Second');
  });

  it('treats Thrift field0 stamp as authoritative after processDirectives', () => {
    const sdl = `
      union GetStatusBagOrThrowResult = GetStatusBagOrThrowSuccess | Boom
      type GetStatusBagOrThrowSuccess { value: StatusBag }
      type StatusBag { left: Int }
      type Boom { message: String }
      type Query { getStatusBagOrThrow: GetStatusBagOrThrowResult }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('GetStatusBagOrThrowResult') as GraphQLUnionType;
    const resolveType = union.resolveType!;
    // Success with leftover message:undefined must not lose to Boom via scoring.
    expect(
      resolveType(
        { field0: true, value: { left: 1 }, message: undefined, __throw_Boom: false },
        null as any,
        { schema } as any,
        union,
      ),
    ).toBe('GetStatusBagOrThrowSuccess');
    expect(
      resolveType(
        {
          field0: false,
          value: { left: undefined },
          message: 'boom',
          __throw_Boom: true,
        },
        null as any,
        { schema } as any,
        union,
      ),
    ).toBe('Boom');
  });

  it('prefers success when Thrift __throw_* stamps are all false', () => {
    const resolveType = getTypeResolverForAbstractType({
      possibleTypes: [GoSuccess, First, Second],
    });
    // Leftover null exception fields must not beat `value` via scoring ties.
    expect(
      resolveType(
        { value: 'ok', message: null, __throw_First: false, __throw_Second: false },
        null as any,
        null as any,
        null as any,
      ),
    ).toBe('GoSuccess');
  });

  it('does not skip value members for ordinary REST field0:false payloads', () => {
    // Without `__throw_*` stamps, boolean field0 is not a Thrift union signal -
    // `{ field0: false, value: "ok" }` must still resolve to Value.
    const sdl = `
      union Result = Value | Other
      type Value { value: String }
      type Other { other: String }
      type Query { r: Result }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('Result') as GraphQLUnionType;
    const resolveType = union.resolveType!;
    expect(resolveType({ field0: false, value: 'ok' }, null as any, { schema } as any, union)).toBe(
      'Value',
    );
  });

  it('marks generated resolveType and rebuilds it when members change under preserveExisting', () => {
    const sdl = `
      union Result = Alpha | Beta
      type Alpha { a: String }
      type Beta { b: String }
      type Gamma { g: String }
      type Query { r: Result }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('Result') as GraphQLUnionType;
    const Alpha = schema.getType('Alpha') as GraphQLObjectType;
    const Beta = schema.getType('Beta') as GraphQLObjectType;
    const first = union.resolveType!;
    expect(isMeshGeneratedResolveType(first)).toBe(true);
    expect(getMeshGeneratedResolveTypeMemberKey(first)).toBe(
      meshResolveTypeMemberKey([Alpha, Beta]),
    );
    expect(first({ a: 'x' }, null as any, { schema } as any, union)).toBe('Alpha');
    expect(first({ g: 'x' }, null as any, { schema } as any, union)).not.toBe('Gamma');

    // Simulate additionalTypeDefs adding a union member (same GraphQLUnionType object).
    const Gamma = schema.getType('Gamma') as GraphQLObjectType;
    (union as any).getTypes = () => [Alpha, Beta, Gamma];

    processDirectives(schema, { preserveExistingFieldResolvers: true });
    const rebuilt = union.resolveType!;
    expect(rebuilt).not.toBe(first);
    expect(isMeshGeneratedResolveType(rebuilt)).toBe(true);
    expect(getMeshGeneratedResolveTypeMemberKey(rebuilt)).toBe(
      meshResolveTypeMemberKey([Alpha, Beta, Gamma]),
    );
    expect(rebuilt({ g: 'x' }, null as any, { schema } as any, union)).toBe('Gamma');
  });

  it('keeps application resolveType under preserveExisting even when members change', () => {
    const sdl = `
      union Result = Alpha | Beta
      type Alpha { a: String }
      type Beta { b: String }
      type Gamma { g: String }
      type Query { r: Result }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('Result') as GraphQLUnionType;
    const appResolveType: GraphQLTypeResolver<any, any> = () => 'Alpha';
    union.resolveType = appResolveType;

    const Gamma = schema.getType('Gamma') as GraphQLObjectType;
    (union as any).getTypes = () => [schema.getType('Alpha'), schema.getType('Beta'), Gamma];

    processDirectives(schema, { preserveExistingFieldResolvers: true });
    expect(union.resolveType).toBe(appResolveType);
    expect(isMeshGeneratedResolveType(union.resolveType)).toBe(false);
  });

  it('keeps generated resolveType when members are unchanged under preserveExisting', () => {
    const sdl = `
      union Result = Alpha | Beta
      type Alpha { a: String }
      type Beta { b: String }
      type Query { r: Result }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('Result') as GraphQLUnionType;
    const first = union.resolveType!;
    processDirectives(schema, { preserveExistingFieldResolvers: true });
    expect(union.resolveType).toBe(first);
  });

  it('open oneOf: skips NonNull fields that have their own @connect (#10198)', () => {
    const Foo = new GraphQLObjectType({
      name: 'FooLink',
      fields: { id: { type: GraphQLString } },
    });
    const A = new GraphQLObjectType({
      name: 'ConnectA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        link: {
          type: new GraphQLNonNull(Foo),
          extensions: {
            directives: {
              connect: [{ source: 'S', http: { GET: '/foo' }, selection: 'id' }],
            },
          },
        },
      },
    });
    const B = new GraphQLObjectType({
      name: 'ConnectB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    // Payload only has A's payload-backed required field; `link` is resolved later.
    const payload = { x: 'v' };
    const ab = getTypeResolverForAbstractType({ possibleTypes: [A, B] });
    expect(ab(payload, null as any, null as any, null as any)).toBe('ConnectA');
  });

  it('open oneOf: skips NonNull fields with application resolvers (#10198)', () => {
    const A = new GraphQLObjectType({
      name: 'AppResolveA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        computed: {
          type: new GraphQLNonNull(GraphQLString),
          resolve: () => 'from-app',
        },
      },
    });
    const B = new GraphQLObjectType({
      name: 'AppResolveB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    const payload = { x: 'v' };
    const ab = getTypeResolverForAbstractType({ possibleTypes: [A, B] });
    expect(ab(payload, null as any, null as any, null as any)).toBe('AppResolveA');
  });

  it('open oneOf: xmlScalarUnwrap still counts as payload-backed required (#10198)', () => {
    const sdl = `
      union Result = OpenA | OpenB
      type OpenA { x: String! name: String! aux: String }
      type OpenB { y: String! }
      type Query { r: Result }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const OpenA = schema.getType('OpenA') as GraphQLObjectType;
    const OpenB = schema.getType('OpenB') as GraphQLObjectType;
    // processDirectives installs xmlScalarUnwrap on ordinary scalar fields.
    expect(OpenA.getFields().name.resolve?.name).toBe('xmlScalarUnwrap');
    const resolveType = getTypeResolverForAbstractType({ possibleTypes: [OpenA, OpenB] });
    // Null-valued required `name` must still invalidate A despite xmlScalarUnwrap.
    const payload = { x: 'extra', name: null, aux: 'extra', y: 'B' };
    expect(resolveType(payload, null as any, null as any, null as any)).toBe('OpenB');
  });

  it('open oneOf: application resolver named xmlScalarUnwrap is not payload-backed (#10198)', () => {
    function xmlScalarUnwrap() {
      return 'app';
    }
    const A = new GraphQLObjectType({
      name: 'NameCollideA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        computed: {
          type: new GraphQLNonNull(GraphQLString),
          resolve: xmlScalarUnwrap,
        },
      },
    });
    const B = new GraphQLObjectType({
      name: 'NameCollideB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    // Unmarked app resolver keeps the same name but must not require payload keys.
    const payload = { x: 'v' };
    const ab = getTypeResolverForAbstractType({ possibleTypes: [A, B] });
    expect(ab(payload, null as any, null as any, null as any)).toBe('NameCollideA');
  });

  it('open oneOf: extra keys do not beat a valid member missing required fields (#10198)', () => {
    const A = new GraphQLObjectType({
      name: 'OpenA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        name: { type: new GraphQLNonNull(GraphQLString) },
        aux: { type: GraphQLString },
      },
    });
    const B = new GraphQLObjectType({
      name: 'OpenB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    // Valid only for B (A requires name). Extra keys match A's optional/required-but-present fields.
    const payload = { x: 'extra', aux: 'extra', y: 'B' };

    const ab = getTypeResolverForAbstractType({ possibleTypes: [A, B] });
    expect(ab(payload, null as any, null as any, null as any)).toBe('OpenB');

    // Reversed member order must still prefer the valid member (not last-with-same-score).
    const ba = getTypeResolverForAbstractType({ possibleTypes: [B, A] });
    expect(ba(payload, null as any, null as any, null as any)).toBe('OpenB');

    // Null-valued required field on A still invalidates A (key present is not enough).
    const nullName = { x: 'extra', name: null, aux: 'extra', y: 'B' };
    expect(ab(nullName, null as any, null as any, null as any)).toBe('OpenB');
    expect(ba(nullName, null as any, null as any, null as any)).toBe('OpenB');

    // Reverse direction: valid only for A (no B-required `y`).
    const aOnly = { x: 'ok', name: 'n', aux: 'extra' };
    expect(ab(aOnly, null as any, null as any, null as any)).toBe('OpenA');
    expect(ba(aOnly, null as any, null as any, null as any)).toBe('OpenA');
  });

  it('rebuilds generated resolveType when a member gains fields under preserveExisting', () => {
    const sdl = `
      union Result = Alpha | Beta
      type Alpha { a: String }
      type Beta { b: String }
      type Query { r: Result }
    `;
    const schema = processDirectives(buildSchema(sdl), {});
    const union = schema.getType('Result') as GraphQLUnionType;
    const first = union.resolveType!;
    expect(first({ c: 'x' }, null as any, { schema } as any, union)).not.toBe('Alpha');

    // additionalTypeDefs added a field on Alpha (same member names).
    const Alpha = schema.getType('Alpha') as GraphQLObjectType;
    const prevFields = Alpha.getFields();
    (Alpha as any).getFields = () => ({
      ...prevFields,
      c: { name: 'c', type: (schema.getType('String') as any) ?? prevFields.a.type },
    });

    processDirectives(schema, { preserveExistingFieldResolvers: true });
    const rebuilt = union.resolveType!;
    expect(rebuilt).not.toBe(first);
    expect(isMeshGeneratedResolveType(rebuilt)).toBe(true);
    expect(rebuilt({ c: 'x' }, null as any, { schema } as any, union)).toBe('Alpha');
  });
});
