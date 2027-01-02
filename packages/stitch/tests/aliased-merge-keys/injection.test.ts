import { Kind, print, type FieldNode } from 'graphql';
import { parseSelectionSet } from '@graphql-tools/utils';
import { mergeKeyFieldForInjection } from '../../src/backbone/plan/selection/mergeKeyInject.js';
import {
  isMarkedPlannerStitchKeyInject,
  mergeKeyResponseName,
  readStitchedMergeKeyField,
  stampStitchKeyAliases,
} from '../../src/backbone/stitchKeyAlias.js';

function field(source: string): FieldNode {
  return parseSelectionSet(`{ ${source} }`).selections[0] as FieldNode;
}

describe('merge key injection', () => {
  it('keeps the key as it is when its response name is free', () => {
    const key = field('mergeKey: id');
    expect(mergeKeyFieldForInjection(key, parseSelectionSet('{ id }'))).toBe(key);
  });

  it('moves an aliased key whose response name holds another field', () => {
    const injected = mergeKeyFieldForInjection(
      field('mergeKey: id'),
      parseSelectionSet('{ mergeKey: name }'),
    );
    expect(isMarkedPlannerStitchKeyInject(injected)).toBe(true);
    expect(print(injected)).toBe('__stitch_key_mergeKey_0: id');
    expect(mergeKeyResponseName(injected)).toBe('mergeKey');

    const parent = { mergeKey: 'other', __stitch_key_mergeKey_0: 'o1' };
    stampStitchKeyAliases(parent, { kind: Kind.SELECTION_SET, selections: [injected] });
    expect(readStitchedMergeKeyField(parent, 'mergeKey')).toBe('o1');
  });

  it('moves a composite key when a nested response name holds another field', () => {
    const injected = mergeKeyFieldForInjection(
      field('depot { code }'),
      parseSelectionSet('{ depot { code: zone } }'),
    );
    expect(injected.alias?.value).toBe('__stitch_key_depot_0');
    expect(mergeKeyResponseName(injected)).toBe('depot');
  });
});
