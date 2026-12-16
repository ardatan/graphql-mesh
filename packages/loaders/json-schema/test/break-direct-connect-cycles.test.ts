import { OperationTypeNode } from 'graphql';
import { printSchemaWithDirectives } from '@graphql-tools/utils';
import { loadGraphQLSchemaFromJSONSchemas } from '../src/loadGraphQLSchemaFromJSONSchemas.js';

/** True JSON Schema cycle: User.friends items $ref back to User. */
const userCycleSchema = {
  $id: 'https://example.com/user.json',
  title: 'User',
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    friends: {
      type: 'array',
      items: { $ref: 'https://example.com/user.json' },
    },
  },
};

describe('breakDirectConnectCycles', () => {
  it('rewrites User.friends: [User] to User_friends and maps friends in selection', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('users', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'user',
          path: '/users/{args.id}',
          method: 'GET',
          responseSchema: userCycleSchema as any,
        },
      ],
    });

    const user = schema.getType('User') as any;
    expect(user).toBeTruthy();
    const friendsTypeName = user.getFields().friends.type.toString();
    expect(friendsTypeName).toContain('User_friends');
    expect(friendsTypeName.replace(/[![\]]/g, '')).not.toBe('User');
    expect(schema.getType('User_friends')).toBeTruthy();

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toMatch(/friends\s*\{/);
    expect(sdl).toMatch(/@connect\([\s\S]*friends\s*\{[\s\S]*id/);
    // No vendor-specific wording in emitted SDL descriptions.
    expect(sdl).not.toMatch(/Apollo/);
  });

  it('skips rewrite when the type has no scalar/enum leaves', async () => {
    const nodeSchema = {
      $id: 'https://example.com/node.json',
      title: 'Node',
      type: 'object',
      properties: {
        next: { $ref: 'https://example.com/node.json' },
        payload: {
          title: 'Payload',
          type: 'object',
          properties: { value: { type: 'string' } },
        },
      },
    };

    const schema = await loadGraphQLSchemaFromJSONSchemas('nodes', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'node',
          path: '/nodes/{args.id}',
          method: 'GET',
          responseSchema: nodeSchema as any,
        },
      ],
    });

    const node = schema.getType('Node') as any;
    expect(
      node
        .getFields()
        .next.type.toString()
        .replace(/[![\]]/g, ''),
    ).toBe('Node');
    expect(schema.getType('Node_next')).toBeFalsy();
  });

  it('does not rewrite PubSub-only self-refs (no automatic Connect expand)', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('users', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.SUBSCRIPTION,
          field: 'userUpdated',
          pubsubTopic: 'user-updated',
          responseSchema: userCycleSchema as any,
        },
      ],
    });

    const user = schema.getType('User') as any;
    expect(
      user
        .getFields()
        .friends.type.toString()
        .replace(/[![\]]/g, ''),
    ).toBe('User');
    expect(schema.getType('User_friends')).toBeFalsy();
  });

  it('keeps User.parent: User when parentId enables an entity stub', async () => {
    const userParentSchema = {
      $id: 'https://example.com/user-parent.json',
      title: 'User',
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        parentId: { type: 'string' },
        parent: { $ref: 'https://example.com/user-parent.json' },
      },
    };

    const schema = await loadGraphQLSchemaFromJSONSchemas('users', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'user',
          path: '/users/{args.id}',
          method: 'GET',
          responseSchema: userParentSchema as any,
        },
      ],
    });

    const user = schema.getType('User') as any;
    expect(
      user
        .getFields()
        .parent.type.toString()
        .replace(/[![\]]/g, ''),
    ).toBe('User');
    expect(schema.getType('User_parent')).toBeFalsy();

    const sdl = printSchemaWithDirectives(schema);
    // Entity stub, not an embedded nest / wrapper selection.
    expect(sdl).toMatch(/parent:\s*\{\s*__typename:/);
    expect(sdl).not.toMatch(/type User_parent/);
  });

  it('skips rewrite when the field has meshEntityRef', async () => {
    const { SchemaComposer } = await import('graphql-compose');
    const { breakDirectConnectCycles } = await import('../src/breakDirectConnectCycles.js');

    const sc = new SchemaComposer();
    sc.createObjectTC({
      name: 'User',
      fields: {
        id: 'String',
        name: 'String',
        managerId: 'String',
        manager: {
          type: () => '[User]',
          extensions: { meshEntityRef: { id: 'managerId' } },
        },
      },
    });

    expect(breakDirectConnectCycles(sc)).toBe(0);
    const user = sc.getOTC('User');
    const managerType = String(
      (user.getField('manager').type as { getTypeName?: () => string }).getTypeName?.() ??
        user.getField('manager').type,
    );
    expect(managerType.replace(/[![\]]/g, '')).toBe('User');
    expect(sc.isObjectType('User_manager')).toBe(false);
  });

  it('traverses nested discriminator unions so member self-refs are wrapped', async () => {
    const { SchemaComposer } = await import('graphql-compose');
    const { breakDirectConnectCycles, collectObjectTypeClosure } =
      await import('../src/breakDirectConnectCycles.js');

    const sc = new SchemaComposer();
    sc.createObjectTC({
      name: 'User',
      fields: {
        id: 'String',
        name: 'String',
        friends: () => '[User]',
      },
    });
    sc.createObjectTC({
      name: 'Other',
      fields: { id: 'String', label: 'String' },
    });
    const utc = sc.createUnionTC({
      name: 'Result',
      types: [sc.getOTC('User'), sc.getOTC('Other')],
    });
    utc.setExtensions({
      directives: {
        discriminator: [
          {
            field: 'kind',
            mapping: [
              ['user', 'User'],
              ['other', 'Other'],
            ],
          },
        ],
      },
    } as any);
    sc.createObjectTC({
      name: 'Envelope',
      fields: {
        result: () => sc.getUTC('Result'),
      },
    });

    const closure = collectObjectTypeClosure(sc, ['Envelope']);
    expect(closure.has('User')).toBe(true);
    expect(closure.has('Other')).toBe(true);
    expect(breakDirectConnectCycles(sc, { typeNames: closure })).toBe(1);
    const friendsType = String(
      (
        sc.getOTC('User').getField('friends').type as { getTypeName?: () => string }
      ).getTypeName?.() ?? sc.getOTC('User').getField('friends').type,
    );
    expect(friendsType.replace(/[![\]]/g, '')).toBe('User_friends');
  });

  it('does not enqueue members of plain nested multi-member unions', async () => {
    const { SchemaComposer } = await import('graphql-compose');
    const { collectObjectTypeClosure } = await import('../src/breakDirectConnectCycles.js');

    const sc = new SchemaComposer();
    sc.createObjectTC({
      name: 'User',
      fields: {
        id: 'String',
        friends: () => '[User]',
      },
    });
    sc.createObjectTC({ name: 'Other', fields: { id: 'String' } });
    sc.createUnionTC({
      name: 'Result',
      types: [sc.getOTC('User'), sc.getOTC('Other')],
    });
    sc.createObjectTC({
      name: 'Envelope',
      fields: { result: () => sc.getUTC('Result') },
    });

    const closure = collectObjectTypeClosure(sc, ['Envelope']);
    expect(closure.has('User')).toBe(false);
    expect(closure.has('Envelope')).toBe(true);
  });

  it('traverses interface roots so reachable object self-refs are wrapped', async () => {
    const { SchemaComposer } = await import('graphql-compose');
    const { breakDirectConnectCycles, collectObjectTypeClosure } =
      await import('../src/breakDirectConnectCycles.js');

    const sc = new SchemaComposer();
    sc.createInterfaceTC({
      name: 'Asset',
      fields: {
        id: 'String',
        owner: () => sc.getOTC('User'),
      },
    });
    sc.createObjectTC({
      name: 'User',
      fields: {
        id: 'String',
        name: 'String',
        friends: () => '[User]',
      },
    });
    sc.createObjectTC({
      name: 'Photo',
      interfaces: ['Asset'],
      fields: {
        id: 'String',
        owner: () => sc.getOTC('User'),
        url: 'String',
      },
    });

    const closure = collectObjectTypeClosure(sc, ['Asset']);
    expect(closure.has('User')).toBe(true);
    expect(closure.has('Photo')).toBe(true);
    expect(closure.has('Asset')).toBe(false);

    expect(breakDirectConnectCycles(sc, { typeNames: closure })).toBe(1);
    const friendsType = String(
      (
        sc.getOTC('User').getField('friends').type as { getTypeName?: () => string }
      ).getTypeName?.() ?? sc.getOTC('User').getField('friends').type,
    );
    expect(friendsType.replace(/[![\]]/g, '')).toBe('User_friends');
  });

  it('does not rewrite when scoped to an empty closure (plain multi-member union path)', async () => {
    // Automatic Connect expand leaves plain multi-member unions on `$` and adds
    // no member roots. An empty typeNames set must leave self-refs untouched.
    const { SchemaComposer } = await import('graphql-compose');
    const { breakDirectConnectCycles, collectObjectTypeClosure } =
      await import('../src/breakDirectConnectCycles.js');

    const sc = new SchemaComposer();
    sc.createObjectTC({
      name: 'Alpha',
      fields: {
        id: 'String',
        next: () => sc.getOTC('Alpha'),
      },
    });
    const closure = collectObjectTypeClosure(sc, []);
    expect(closure.size).toBe(0);
    expect(breakDirectConnectCycles(sc, { typeNames: closure })).toBe(0);
    const nextType = String(
      (
        sc.getOTC('Alpha').getField('next').type as { getTypeName?: () => string }
      ).getTypeName?.() ?? sc.getOTC('Alpha').getField('next').type,
    );
    expect(nextType.replace(/[![\]]/g, '')).toBe('Alpha');
    expect(sc.isObjectType('Alpha_next')).toBe(false);
  });

  it('skips process-wide entity-ref lookup when the owning type is a cycle wrapper', async () => {
    const { buildSchema } = await import('graphql');
    const { buildSelectionForType, resolveConnectSelectionLimit } =
      await import('../src/connectAnnotations.js');
    const { clearMeshEntityRegistries, setMeshEntityRef } = await import('../src/entityRefs.js');
    const { MESH_CONNECT_CYCLE_WRAPPER_EXT } = await import('../src/breakDirectConnectCycles.js');

    clearMeshEntityRegistries();
    // Stale HATEOAS registry entry under the wrapper type name.
    setMeshEntityRef('User_friends', 'name', { id: 'nameId' });

    const schema = buildSchema(/* GraphQL */ `
      type User_friends {
        id: ID
        name: String
        nameId: ID
      }
      type Query {
        _empty: String
      }
    `);
    const wrapper = schema.getType('User_friends') as any;
    wrapper.extensions = {
      ...(wrapper.extensions || {}),
      [MESH_CONNECT_CYCLE_WRAPPER_EXT]: true,
    };

    const selection = buildSelectionForType(schema.getType('User_friends') as any, {
      limit: resolveConnectSelectionLimit(),
    });
    expect(selection).toMatch(/\bname\b/);
    expect(selection).not.toMatch(/name:\s*\{\s*__typename:/);
    clearMeshEntityRegistries();
  });

  it('skips inferred entity stub when the field type is a cycle wrapper', async () => {
    const { buildSchema } = await import('graphql');
    const { buildSelectionForType, resolveConnectSelectionLimit } =
      await import('../src/connectAnnotations.js');
    const { clearMeshEntityRegistries, registerMeshEntityType } =
      await import('../src/entityRefs.js');
    const { MESH_CONNECT_CYCLE_WRAPPER_EXT } = await import('../src/breakDirectConnectCycles.js');

    clearMeshEntityRegistries();
    // Stale process-wide registry entry that collides with the wrapper name.
    registerMeshEntityType('User_friends', ['id']);

    const schema = buildSchema(/* GraphQL */ `
      type User_friends {
        id: ID
        name: String
      }
      type User {
        id: ID
        name: String
        friendsId: ID
        friends: [User_friends]
      }
    `);
    const wrapper = schema.getType('User_friends') as any;
    wrapper.extensions = {
      ...(wrapper.extensions || {}),
      [MESH_CONNECT_CYCLE_WRAPPER_EXT]: true,
    };
    const friendsField = (schema.getType('User') as any).getFields().friends;
    friendsField.extensions = {
      ...(friendsField.extensions || {}),
      meshConnectCycleBroken: true,
    };

    const selection = buildSelectionForType(schema.getType('User') as any, {
      limit: resolveConnectSelectionLimit(),
    });
    expect(selection).toMatch(/friends\s*\{/);
    expect(selection).toMatch(/friends\s*\{[\s\S]*\bname\b/);
    expect(selection).not.toMatch(/friends:\s*\{\s*__typename:/);
    clearMeshEntityRegistries();
  });

  it('allocates a distinct wrapper name when User_friends already exists', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('users', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'user',
          path: '/users/{args.id}',
          method: 'GET',
          responseSchema: userCycleSchema as any,
        },
        {
          type: OperationTypeNode.QUERY,
          field: 'userFriendsCode',
          path: '/users/{args.id}/friends-code',
          method: 'GET',
          responseSchema: {
            title: 'User_friends',
            type: 'object',
            properties: { code: { type: 'string' } },
          } as any,
        },
      ],
    });

    const user = schema.getType('User') as any;
    const friendsTypeName = user
      .getFields()
      .friends.type.toString()
      .replace(/[![\]]/g, '');
    // Must not steal the unrelated User_friends { code } type.
    expect(friendsTypeName).not.toBe('User_friends');
    expect(friendsTypeName).toMatch(/^User_friends\d+$/);
    expect(schema.getType('User_friends')).toBeTruthy();
    expect((schema.getType('User_friends') as any).getFields().code).toBeTruthy();
    expect((schema.getType(friendsTypeName) as any).getFields().id).toBeTruthy();
  });
});
