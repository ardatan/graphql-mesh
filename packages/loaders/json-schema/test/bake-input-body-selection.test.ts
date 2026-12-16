import {
  buildSchema,
  GraphQLEnumType,
  GraphQLInputObjectType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLString,
  type GraphQLArgument,
} from 'graphql';
import { applySelection } from '@graphql-mesh/json-selection';
import { bakeInputBodySelection } from '../src/connectAnnotations.js';

describe('bakeInputBodySelection', () => {
  const ResolveRootField = /* GraphQL */ `
    directive @resolveRootField(field: String) on INPUT_FIELD_DEFINITION
  `;

  it('expands ...$args.input with @resolveRootField remaps when requestBaseBody is present', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${ResolveRootField}
      input CreateInput {
        product_name: String @resolveRootField(field: "product-name")
        quantity: Int
      }
      type Query {
        _: Boolean
      }
    `);
    const inputType = schema.getType('CreateInput') as GraphQLInputObjectType;
    // GraphQL 17's GraphQLArgument is a class; tests only need name/type for baking.
    const args = [
      {
        name: 'input',
        type: new GraphQLNonNull(inputType),
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];
    const body = `{
  api_key: $("secret")
  ...$args.input
}`;
    const baked = bakeInputBodySelection(body, args);
    expect(baked).toContain('api_key: $("secret")');
    expect(baked).toContain('"product-name": $args.input.product_name');
    expect(baked).toContain('quantity: $args.input.quantity');
    expect(baked).not.toContain('...$args.input');
  });

  it('leaves ...$args.input when there are no remaps', () => {
    const schema = buildSchema(/* GraphQL */ `
      input CreateInput {
        name: String
      }
      type Query {
        _: Boolean
      }
    `);
    const inputType = schema.getType('CreateInput') as GraphQLInputObjectType;
    const args = [
      {
        name: 'input',
        type: inputType,
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];
    const body = `{
  api_key: $("secret")
  ...$args.input
}`;
    expect(bakeInputBodySelection(body, args)).toBe(body);
  });

  it('still wraps bare $args.input with remapped subselection', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${ResolveRootField}
      input CreateInput {
        product_name: String @resolveRootField(field: "product-name")
      }
      type Query {
        _: Boolean
      }
    `);
    const inputType = schema.getType('CreateInput') as GraphQLInputObjectType;
    const args = [
      {
        name: 'input',
        type: inputType,
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];
    expect(bakeInputBodySelection('$args.input', args)).toMatch(
      /^\$args\.input\s*\{\s*"product-name":\s*product_name\s*\}$/,
    );
  });

  it('bakes GraphQL-to-JSON enum ->match into $args.input body (#10198)', () => {
    // Remap via enum `.value` (JSON int), not `@enum(value:)`; same as loader bake path.
    const Terms = new GraphQLEnumType({
      name: 'Terms',
      values: {
        _0: { value: 0 },
        _30: { value: 30 },
        _60: { value: 60 },
      },
    });
    const inputType = new GraphQLInputObjectType({
      name: 'CustomerInput',
      fields: {
        name: { type: GraphQLString },
        terms: { type: Terms },
      },
    });
    const args = [
      {
        name: 'input',
        type: inputType,
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];
    const baked = bakeInputBodySelection('$args.input', args);
    expect(baked).toMatch(/^\$args\.input\s*\{/);
    expect(baked).toContain('name');
    expect(baked).toMatch(
      /terms:\s*terms->match\(\["_0",\s*0\],\s*\["_30",\s*30\],\s*\["_60",\s*60\],\s*\[@,\s*@\]\)/,
    );
  });

  it('remaps enum leaves on baked $args.input body (#10198)', () => {
    const Terms = new GraphQLEnumType({
      name: 'TermsBodyNull',
      values: {
        _30: { value: 30 },
      },
    });
    const inputType = new GraphQLInputObjectType({
      name: 'BodyNullInput',
      fields: {
        terms: { type: Terms },
      },
    });
    const args = [
      {
        name: 'input',
        type: inputType,
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];
    const baked = bakeInputBodySelection('$args.input', args)!;
    expect(baked).toMatch(/^\$args\.input\s*\{/);
    const emptyVars = { thisValue: {}, env: {}, context: {} };
    expect(
      applySelection(
        baked,
        {},
        {
          vars: { args: { input: { terms: '_30' } }, ...emptyVars },
        },
      ),
    ).toEqual({ terms: 30 });
  });

  it('maps top-level list input bodies element-wise (#10198)', () => {
    const Terms = new GraphQLEnumType({
      name: 'TermsListBody',
      values: {
        _30: { value: 30 },
        _60: { value: 60 },
      },
    });
    const inputType = new GraphQLInputObjectType({
      name: 'ListBodyItem',
      fields: {
        terms: { type: Terms },
      },
    });
    const args = [
      {
        name: 'input',
        type: new GraphQLList(new GraphQLNonNull(inputType)),
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];
    const baked = bakeInputBodySelection('$args.input', args)!;
    expect(baked).toMatch(/^\$args\.input->map\(/);
    expect(baked).not.toMatch(/^\$args\.input\s*\{/);
    const emptyVars = { thisValue: {}, env: {}, context: {} };
    expect(
      applySelection(
        baked,
        {},
        {
          vars: {
            args: { input: [{ terms: '_30' }, { terms: '_60' }] },
            ...emptyVars,
          },
        },
      ),
    ).toEqual([{ terms: 30 }, { terms: 60 }]);
  });

  it('preserves null / omits missing / remaps nested enum via generated body (#10198)', () => {
    // Nested remapped enum alone triggers hasRemap + wrapNullableObjectBodyField.
    // (No @resolveRootField: that directive is compose-time only and stripped from
    // published SDL after body bake; key-remap cases are covered by the tests above.)
    const Terms = new GraphQLEnumType({
      name: 'TermsNested',
      values: {
        _0: { value: 0 },
        _30: { value: 30 },
        _60: { value: 60 },
      },
    });
    const Settings = new GraphQLInputObjectType({
      name: 'SettingsInput',
      fields: {
        terms: { type: Terms },
      },
    });
    const inputType = new GraphQLInputObjectType({
      name: 'OrderInput',
      fields: {
        settings: { type: Settings },
      },
    });
    const args = [
      {
        name: 'input',
        type: inputType,
        description: null,
        defaultValue: undefined,
        deprecationReason: null,
        extensions: {},
        astNode: undefined,
      },
    ] as unknown as GraphQLArgument[];

    const bakedBare = bakeInputBodySelection('$args.input', args);
    expect(bakedBare).toMatch(/^\$args\.input\s*\{/);
    expect(bakedBare).toMatch(/settings:\s*settings->match\(\[null,\s*null\],\s*\[@,\s*\{/);
    expect(bakedBare).toMatch(
      /terms:\s*terms->match\(\["_0",\s*0\],\s*\["_30",\s*30\],\s*\["_60",\s*60\],\s*\[@,\s*@\]\)/,
    );

    // Strip outer `$args.input { … }`; evaluate nested remap against a plain object root.
    const nestedSel = bakedBare.replace(/^\$args\.input\s*\{/, '').replace(/\}\s*$/, '');
    const extras = {};

    expect(applySelection(nestedSel, { settings: null }, extras)).toEqual({ settings: null });
    expect(applySelection(nestedSel, {}, extras)).toStrictEqual({});
    expect(applySelection(nestedSel, { settings: { terms: '_30' } }, extras)).toEqual({
      settings: { terms: 30 },
    });

    const bakedBase = bakeInputBodySelection(
      `{
  api_key: $("secret")
  ...$args.input
}`,
      args,
    );
    expect(bakedBase).toContain('api_key: $("secret")');
    expect(bakedBase).toMatch(/settings:\s*\$args\.input\.settings->match\(\[null,\s*null\]/);
    expect(bakedBase).not.toContain('...$args.input');

    // Evaluate the generated requestBaseBody selection (not only its text).
    expect(
      applySelection(
        bakedBase,
        {},
        {
          vars: { args: { input: { settings: null } }, thisValue: {}, env: {}, context: {} },
        },
      ),
    ).toEqual({ api_key: 'secret', settings: null });
    expect(
      applySelection(
        bakedBase,
        {},
        {
          vars: { args: { input: {} }, thisValue: {}, env: {}, context: {} },
        },
      ),
    ).toEqual({ api_key: 'secret' });
    expect(
      applySelection(
        bakedBase,
        {},
        {
          vars: {
            args: { input: { settings: { terms: '_30' } } },
            thisValue: {},
            env: {},
            context: {},
          },
        },
      ),
    ).toEqual({ api_key: 'secret', settings: { terms: 30 } });
  });
});
