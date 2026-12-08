import { print } from 'graphql';
import { parseSelectionSet } from '@graphql-tools/utils';

describe('resolveTo JSONSelection helpers (#10023)', () => {
  const {
    applyResolveToJsonSelection,
    argsFromParentFromJsonSelection,
    isResolveToDottedResultSelection,
    joinKeyFieldFromBatchSourceArgs,
    parentPathsFromJsonSelection,
    remapJsonSelectionParentRefs,
    resolveToJsonSourceArgsUsesBatch,
  } = jest.requireActual('../../../src/backbone/plan/resolveTo/jsonSelection/index.js');
  const {
    batchFieldPathsFromJsonSelection,
    deepGetPath: sharedDeepGetPath,
    projectBatchVar,
    stableBatchArgsIdentity: sharedStableBatchArgsIdentity,
  } = jest.requireActual('@graphql-mesh/json-selection');
  const {
    deepGetPath,
    jsonBatchParentIdentity,
    peelJsonResultSelectionListEnvelope,
    stableBatchArgsIdentity,
  } = jest.requireActual('../../../src/backbone/execute/resolveTo/batch/index.js');
  const { validateResolveToConfig } = jest.requireActual(
    '../../../src/backbone/plan/resolveTo/arg/index.js',
  );

  it('treats quoted $batch as a literal, not a namespace', () => {
    expect(resolveToJsonSourceArgsUsesBatch('label: "$batch"')).toBe(false);
    expect(resolveToJsonSourceArgsUsesBatch('ids: $batch.authorId')).toBe(true);
  });

  it('collects every $batch field path for plan deps', () => {
    expect(batchFieldPathsFromJsonSelection('ids: $batch.authorId regions: $batch.region')).toEqual(
      ['authorId', 'region'],
    );
    expect(batchFieldPathsFromJsonSelection('inputs: $batch { authorId locale }').sort()).toEqual([
      'authorId',
      'locale',
    ]);
    expect(batchFieldPathsFromJsonSelection('inputs: $batch.author { id name }').sort()).toEqual([
      'author',
      'author.id',
      'author.name',
    ]);
  });

  it('collects nested $this.<path> { … } leaves for plan deps', () => {
    expect(parentPathsFromJsonSelection('input: $this.authorObj { id name }')).toEqual([
      ['authorObj'],
      ['authorObj', 'id'],
      ['authorObj', 'name'],
    ]);
    expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch { authorId }')).toBe('authorId');
    expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch { authorId locale }')).toBeUndefined();
    expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch.author { id }')).toBe('author.id');
    expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch.author { id name }')).toBeUndefined();
  });

  it('routes alias resultSelection through JSONSelection, not dotted extract', () => {
    expect(isResolveToDottedResultSelection('name: displayName')).toBe(false);
    expect(isResolveToDottedResultSelection('items.0.name')).toBe(true);
  });

  it('evaluates whole-array $batch inline selections without throwing', () => {
    const parents = [{ authorId: 'a1' }, { authorId: 'a2' }];
    const batch = projectBatchVar(parents);
    expect(typeof batch.map).toBe('function');
    const mapped = applyResolveToJsonSelection(
      'inputs: $batch { authorId }',
      { root: {}, args: {}, context: {}, env: {} },
      {},
      parents,
    );
    expect(mapped).toEqual({ inputs: [{ authorId: 'a1' }, { authorId: 'a2' }] });
  });

  it('remaps $this/$batch parent heads onto requiredSelectionSet aliases', () => {
    const remaps = { profile: '__mesh_rss_profile' };
    expect(remapJsonSelectionParentRefs('id: $this.profile.id', remaps)).toBe(
      'id: $this.__mesh_rss_profile.id',
    );
    expect(remapJsonSelectionParentRefs('ids: $batch.profile.id', remaps)).toBe(
      'ids: $batch.__mesh_rss_profile.id',
    );
    expect(remapJsonSelectionParentRefs('id: $this["profile"].id', remaps)).toBe(
      'id: $this["__mesh_rss_profile"].id',
    );
    expect(remapJsonSelectionParentRefs('input: $this { profile { id } }', remaps)).toBe(
      'input: $this { profile: __mesh_rss_profile { id } }',
    );
    expect(remapJsonSelectionParentRefs('input: $this { profile: profile { id } }', remaps)).toBe(
      'input: $this { profile: __mesh_rss_profile { id } }',
    );
    expect(remapJsonSelectionParentRefs('label: "$this.profile"', remaps)).toBe(
      'label: "$this.profile"',
    );
    expect(argsFromParentFromJsonSelection('id: $this.__mesh_rss_profile.id')).toEqual({
      id: '__mesh_rss_profile.id',
    });
  });

  it('builds a composite batch identity when multiple $batch fields are read', () => {
    const selection = 'ids: $batch.authorId locales: $batch.locale';
    const en = jsonBatchParentIdentity({ authorId: 'a1', locale: 'en' }, 'authorId', selection);
    const fr = jsonBatchParentIdentity({ authorId: 'a1', locale: 'fr' }, 'authorId', selection);
    expect(stableBatchArgsIdentity(en)).not.toBe(stableBatchArgsIdentity(fr));
    expect(en).toEqual({ authorId: 'a1', locale: 'en' });
    expect(jsonBatchParentIdentity({ authorId: 'a1' }, 'authorId', 'ids: $batch.authorId')).toBe(
      'a1',
    );
    expect(stableBatchArgsIdentity).toBe(sharedStableBatchArgsIdentity);
    expect(deepGetPath({ a: { b: 1 } }, 'a.b')).toBe(sharedDeepGetPath({ a: { b: 1 } }, 'a.b'));
  });

  it('peels $.rows envelopes before valueKeyField capture', () => {
    const peeled = peelJsonResultSelectionListEnvelope(
      { rows: [{ id: 'a1', displayName: 'A' }] },
      '$.rows { id name: displayName }',
    );
    expect(peeled?.rows).toEqual([{ id: 'a1', displayName: 'A' }]);
    expect(peeled?.body.replace(/\s+/g, ' ').trim()).toBe('id name: displayName');
    expect(peelJsonResultSelectionListEnvelope([{ id: 'a1' }], '$.rows { id }')).toBeUndefined();
  });

  it('rejects $this in resultSelection on batch hops', () => {
    const errors = validateResolveToConfig(
      {
        sourceName: 'Authors',
        sourceTypeName: 'Query',
        sourceFieldName: 'authors',
        sourceArgs: 'ids: $batch.authorId',
        resultSelection: 'label: $this.locale',
      },
      'Book.author',
    );
    expect(errors.some((e: string) => e.includes('$this in resultSelection'))).toBe(true);
  });

  it('projects parent length fields through $batch instead of array length', () => {
    const batch = projectBatchVar([{ length: 10 }, { length: 20 }]);
    expect(batch.length).toEqual([10, 20]);
    expect(projectBatchVar([{ id: 'a' }, { id: 'b' }]).length).toBe(2);
  });

  it('keeps $batch->size as batch cardinality when parents own length', () => {
    const parents = [
      { length: 10, id: 'a' },
      { length: 20, id: 'b' },
    ];
    expect(
      applyResolveToJsonSelection(
        'n: $batch->size',
        { root: {}, args: {}, context: {}, env: {} },
        {},
        parents,
      ),
    ).toEqual({ n: 2 });
    expect(
      applyResolveToJsonSelection(
        'ids: $batch { id }',
        { root: {}, args: {}, context: {}, env: {} },
        {},
        parents,
      ),
    ).toEqual({ ids: [{ id: 'a' }, { id: 'b' }] });
  });

  it('collects remote fields read by JSON resultSelection', () => {
    const {
      remoteFieldPathsFromResultJsonSelection,
      topLevelResultFieldMappings,
      nestedResultSelectionForField,
      parentPathsFromJsonSelection,
    } = jest.requireActual('../../../src/backbone/plan/resolveTo/jsonSelection/index.js');
    expect(remoteFieldPathsFromResultJsonSelection('name: displayName')).toEqual([['displayName']]);
    expect(
      remoteFieldPathsFromResultJsonSelection('profile: account { name: displayName }'),
    ).toEqual([['account', 'displayName']]);
    expect(remoteFieldPathsFromResultJsonSelection('profile: { name: displayName }')).toEqual([
      ['displayName'],
    ]);
    expect(remoteFieldPathsFromResultJsonSelection('name: $.displayName')).toEqual([
      ['displayName'],
    ]);
    expect(remoteFieldPathsFromResultJsonSelection('name: $args.label')).toEqual([]);
    // Whitespace-separated `$` mappings must not swallow the next sibling.
    expect(
      remoteFieldPathsFromResultJsonSelection('label: $args.label\nname: $.displayName'),
    ).toEqual([['displayName']]);
    expect(
      remoteFieldPathsFromResultJsonSelection('id: key\nprofile: account { name: displayName }'),
    ).toEqual([['key'], ['account', 'displayName']]);
    expect(remoteFieldPathsFromResultJsonSelection('flag: active->and($.enabled)')).toEqual([
      ['active'],
      ['enabled'],
    ]);
    // `$` inside `->map` / `->filter` stays the enclosing payload; `@` is the
    // element and does not add an outer remote field.
    expect(remoteFieldPathsFromResultJsonSelection('names: items->map($.name)')).toEqual([
      ['items'],
      ['name'],
    ]);
    expect(remoteFieldPathsFromResultJsonSelection('names: $.items->map($.name)')).toEqual([
      ['items'],
      ['name'],
    ]);
    expect(remoteFieldPathsFromResultJsonSelection('names: items->map(@.name)')).toEqual([
      ['items'],
    ]);
    expect(remoteFieldPathsFromResultJsonSelection('kept: users->filter($.active)')).toEqual([
      ['users'],
      ['active'],
    ]);
    expect(remoteFieldPathsFromResultJsonSelection('kept: users->filter(@.active)')).toEqual([
      ['users'],
    ]);
    expect(
      remoteFieldPathsFromResultJsonSelection('pairs: items->map({ n: @.name, t: $.title })'),
    ).toEqual([['items'], ['title']]);
    expect(
      remoteFieldPathsFromResultJsonSelection('label: title->and($.items->map($.name))'),
    ).toEqual([['title'], ['items'], ['name']]);
    expect(topLevelResultFieldMappings('name profile { name: displayName displayName }')).toEqual(
      {},
    );
    expect(topLevelResultFieldMappings('name: displayName')).toEqual({
      name: 'displayName',
    });
    const nestedSel = 'id: key\nprofile: account { name: displayName }';
    expect(nestedResultSelectionForField(nestedSel, 'id')).toBeUndefined();
    expect(nestedResultSelectionForField(nestedSel, 'profile')?.replace(/\s+/g, ' ').trim()).toBe(
      'name: displayName',
    );
    expect(parentPathsFromJsonSelection('locale: $this.preferences.locale')).toEqual([
      ['preferences', 'locale'],
    ]);
    expect(parentPathsFromJsonSelection('marker: "$this.preferences.locale"')).toEqual([]);
    expect(
      parentPathsFromJsonSelection('locale: $this.preferences.locale marker: "$this.ignored.path"'),
    ).toEqual([['preferences', 'locale']]);
    // Bracket keys are quoted; blanking must not drop the live `$this[...]` dep.
    expect(parentPathsFromJsonSelection('id: $this["profile"]')).toEqual([['profile']]);
    expect(parentPathsFromJsonSelection("id: $this['profile']")).toEqual([['profile']]);
    expect(parentPathsFromJsonSelection('id: $this["profile"].id')).toEqual([['profile', 'id']]);
    expect(parentPathsFromJsonSelection("id: $this['profile'].nested.id")).toEqual([
      ['profile', 'nested', 'id'],
    ]);
    expect(parentPathsFromJsonSelection('marker: "$this[\'profile\']"')).toEqual([]);
    expect(
      parentPathsFromJsonSelection('id: $this["profile"] marker: "$this[\'ignored\']"'),
    ).toEqual([['profile']]);
  });

  it('keeps raw valueKeyField after JSON resultSelection rewrite', () => {
    const { resolveToSourceSelection } = jest.requireActual(
      '../../../src/backbone/plan/resolveTo/config.js',
    );
    const client = parseSelectionSet('{ name }');
    const printed = print(
      resolveToSourceSelection(client, {
        resultSelection: 'id: publicId name: displayName',
        valueKeyField: 'id',
      }),
    );
    // Raw join key must remain `id` (not rewritten to `publicId`).
    expect(printed).toMatch(/\bid\b/);
    expect(printed).toMatch(/\bdisplayName\b/);
  });

  it('rewrites nested mappings under shorthand resultSelection parents', () => {
    const { resolveToSourceSelection } = jest.requireActual(
      '../../../src/backbone/plan/resolveTo/config.js',
    );
    const client = parseSelectionSet('{ profile { name } }');
    const printed = print(
      resolveToSourceSelection(client, {
        resultSelection: 'profile { name: displayName }',
      }),
    );
    expect(printed).toMatch(/profile/);
    expect(printed).toMatch(/displayName/);
    expect(printed).not.toMatch(/\bname\b/);
  });

  it('ignores nested aliases inside braces for argsFromParent', () => {
    expect(
      argsFromParentFromJsonSelection(`input: {
id: $this.authorId
}`),
    ).toEqual({});
    expect(
      argsFromParentFromJsonSelection(`{
id: $this.authorId
locale: $this.locale
}`),
    ).toEqual({ id: 'authorId', locale: 'locale' });
  });

  it('clones $batch arrays without calling a projected map field', () => {
    const { clonePlainBatchArgs } = jest.requireActual(
      '../../../src/backbone/execute/resolveTo/batch/index.js',
    );
    const parents = [{ map: 'x' }, { map: 'y' }];
    const batch = projectBatchVar(parents);
    const cloned = clonePlainBatchArgs({ inputs: batch });
    expect(cloned.inputs).toEqual([{ map: 'x' }, { map: 'y' }]);
    expect(cloned.inputs).not.toBe(batch);
  });

  it('projects parent map fields while array sub-selections still iterate', () => {
    const parents = [{ map: 'a' }, { map: 'b' }];
    const batch = projectBatchVar(parents);
    expect(batch.map).toEqual(['a', 'b']);
    const mapped = applyResolveToJsonSelection(
      'inputs: $batch { map }',
      { root: {}, args: {}, context: {}, env: {} },
      {},
      parents,
    );
    expect(mapped).toEqual({ inputs: [{ map: 'a' }, { map: 'b' }] });
  });
});
