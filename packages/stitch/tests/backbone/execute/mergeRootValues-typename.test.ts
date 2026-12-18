import { mergeRootValues } from '../../../src/backbone/execute/mergeResults.js';
import {
  CLIENT_OWNED_TYPENAME_KEY,
  mergeRuntimeTypenameFrom,
  readRuntimeTypename,
  RUNTIME_TYPENAME,
} from '../../../src/backbone/execute/runtimeTypename.js';

function stampRuntime(obj: Record<string, unknown>, typename: string): Record<string, unknown> {
  Object.defineProperty(obj, RUNTIME_TYPENAME, {
    value: typename,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  return obj;
}

function stampClientOwned(
  obj: Record<string, unknown>,
  typenameValue: unknown,
): Record<string, unknown> {
  obj.__typename = typenameValue as any;
  Object.defineProperty(obj, CLIENT_OWNED_TYPENAME_KEY, {
    value: true,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  return obj;
}

describe('mergeRootValues typename restore', () => {
  it('preserves per-element metadata when mergeDeep concatenates unequal arrays', () => {
    const left = {
      items: [stampRuntime({ id: 'a' }, 'A')],
    };
    const right = {
      items: [stampRuntime({ id: 'b' }, 'B'), stampRuntime({ id: 'c' }, 'B')],
    };
    const merged = mergeRootValues(left, right) as {
      items: Array<Record<string, unknown>>;
    };
    expect(merged.items).toHaveLength(3);
    expect(readRuntimeTypename(merged.items[0]!)).toBe('A');
    expect(readRuntimeTypename(merged.items[1]!)).toBe('B');
    expect(readRuntimeTypename(merged.items[2]!)).toBe('B');
  });

  it('keeps merged object-valued client __typename when restoring metadata', () => {
    const left = stampClientOwned({}, { a: 'A' });
    const right = stampClientOwned({}, { b: 'B' });
    mergeRuntimeTypenameFrom(left, stampRuntime({ __typename: 'Left' }, 'Left'));
    mergeRuntimeTypenameFrom(right, stampRuntime({ __typename: 'Right' }, 'Right'));

    const merged = mergeRootValues(left, right) as Record<string, unknown>;
    expect(merged.__typename).toEqual({ a: 'A', b: 'B' });
  });

  it('merges object-valued client __typename children on the entity path', () => {
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), { a: 'A' });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), { b: 'B' });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    expect(parent.__typename).toEqual({ a: 'A', b: 'B' });
    expect(readRuntimeTypename(parent)).toBe('Book');
  });

  it('recursively merges nested object children under client __typename', () => {
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      nested: { a: 'A' },
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      nested: { b: 'B' },
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    expect(parent.__typename).toEqual({ nested: { a: 'A', b: 'B' } });
  });

  it('recursively merges array children under client __typename', () => {
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      children: [{ a: 'A' }],
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      children: [{ b: 'B' }],
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    expect(parent.__typename).toEqual({ children: [{ a: 'A', b: 'B' }] });
    expect(Array.isArray((parent.__typename as { children: unknown }).children)).toBe(true);
  });
});
