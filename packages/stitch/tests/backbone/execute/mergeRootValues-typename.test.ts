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

  it('keeps a richer payload id when a later key-only payload disagrees', () => {
    const owning = { __typename: 'Chat', id: 'c1', text: 'c1-text' };
    const keyOnly = { __typename: 'Chat', id: 'never' };
    expect(mergeRootValues(owning, keyOnly)).toMatchObject({
      id: 'c1',
      text: 'c1-text',
    });
    expect(mergeRootValues(keyOnly, owning)).toMatchObject({
      id: 'c1',
      text: 'c1-text',
    });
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

  it('preserves nested runtime metadata when recursively merging client __typename', () => {
    const leftNested = stampClientOwned(stampRuntime({ a: 'A' }, 'User'), 'u1');
    const rightNested = stampClientOwned(stampRuntime({ b: 'B' }, 'User'), 'u1');
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      nested: leftNested,
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      nested: rightNested,
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    const nested = (parent.__typename as { nested: Record<string, unknown> }).nested;
    expect(nested).toEqual({ a: 'A', b: 'B', __typename: 'u1' });
    expect(readRuntimeTypename(nested)).toBe('User');
    expect((nested as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_KEY]).toBe(true);
  });

  it('skips dangerous keys when recursively merging client __typename objects', () => {
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      safe: 'ok',
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {});
    Object.defineProperty(entity.__typename as object, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    expect(Object.prototype.hasOwnProperty.call(parent.__typename as object, '__proto__')).toBe(
      false,
    );
    expect(parent.__typename).toEqual({ safe: 'ok' });
    expect(({} as any).polluted).toBeUndefined();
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

  it('preserves runtime metadata on recursively merged array elements', () => {
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      children: [stampClientOwned(stampRuntime({ a: 'A' }, 'User'), 'u1')],
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      children: [stampClientOwned(stampRuntime({ b: 'B' }, 'User'), 'u1')],
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    const child = (parent.__typename as { children: Array<Record<string, unknown>> }).children[0]!;
    expect(child).toEqual({ a: 'A', b: 'B', __typename: 'u1' });
    expect(readRuntimeTypename(child)).toBe('User');
    expect((child as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_KEY]).toBe(true);
  });

  it('does not promote an unmarked __typename string onto RUNTIME_TYPENAME', () => {
    const target: Record<string, unknown> = { id: 'n1' };
    mergeRuntimeTypenameFrom(target, { __typename: 'Admin', id: 'n1' });
    expect((target as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME]).toBeUndefined();
    expect(target.__typename).toBeUndefined();
  });

  it('keeps a nested client-owned __typename when the other side has the canonical name', () => {
    const leftNested = stampClientOwned(stampRuntime({ a: 'A' }, 'User'), 'u1');
    const rightNested = stampRuntime({ b: 'B', __typename: 'User' }, 'User');
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      nested: leftNested,
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Book'), {
      nested: rightNested,
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Book');
    const nested = (parent.__typename as { nested: Record<string, unknown> }).nested;
    expect(nested).toEqual({ a: 'A', b: 'B', __typename: 'u1' });
    expect(readRuntimeTypename(nested)).toBe('User');
    expect((nested as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_KEY]).toBe(true);
  });

  it('keeps the first list element when client-owned nested runtime types disagree', () => {
    const parent = stampClientOwned(stampRuntime({ id: '1' }, 'Node'), {
      items: [stampRuntime({ a: 'A', __typename: 'User' }, 'User')],
    });
    const entity = stampClientOwned(stampRuntime({ id: '1' }, 'Node'), {
      items: [stampRuntime({ b: 'B', __typename: 'Admin' }, 'Admin')],
    });
    mergeRuntimeTypenameFrom(parent, entity, 'Node');
    const items = (parent.__typename as { items: Array<Record<string, unknown>> }).items;
    expect(items[0]).toMatchObject({ a: 'A', __typename: 'User' });
    expect(items[0]!.b).toBeUndefined();
    expect(readRuntimeTypename(items[0]!)).toBe('User');
  });
});
