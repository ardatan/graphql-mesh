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
    expect(friendsTypeName.replace(/[!\[\]]/g, '')).not.toBe('User');
    expect(schema.getType('User_friends')).toBeTruthy();

    const sdl = printSchemaWithDirectives(schema);
    // Parent @connect selection includes wrapper nest (cycle no longer omitted).
    expect(sdl).toMatch(/friends\s*\{/);
    expect(sdl).toMatch(/@connect\([\s\S]*friends\s*\{[\s\S]*id/);
  });

  it('opt-out connectSelection.breakCycles: false keeps self-ref and omits nest', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('users', {
      endpoint: 'http://localhost:3000',
      connectSelection: { breakCycles: false },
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
    const friendsTypeName = user.getFields().friends.type.toString();
    expect(friendsTypeName.replace(/[!\[\]]/g, '')).toBe('User');
    expect(schema.getType('User_friends')).toBeFalsy();

    const sdl = printSchemaWithDirectives(schema);
    // Cycle omit: selection should not nest friends { … }.
    expect(sdl).not.toMatch(/@connect\([\s\S]*friends\s*\{/);
  });
});
