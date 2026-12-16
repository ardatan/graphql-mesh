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
