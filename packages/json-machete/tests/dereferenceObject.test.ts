// eslint-disable-next-line import/no-nodejs-modules
import { readFileSync } from 'fs';
import { copyJson } from '@graphql-tools/executor-common';
import type { JSONSchemaObject } from '@json-schema-tools/meta-schema';
import { dereferenceObject, getAbsolutePath, normalizeFsPath } from '../src/dereferenceObject.js';

describe('dereferenceObject', () => {
  it('should resolve all $ref', async () => {
    const schema = {
      $ref: '#/definitions/Container',
      definitions: {
        Container: {
          type: 'object',
          title: 'Container',
          properties: {
            authors: {
              type: 'array',
              items: {
                $ref: '#/definitions/Author',
              },
            },
            posts: {
              type: 'array',
              items: {
                $ref: '#/definitions/Post',
              },
            },
          },
        },
        Author: {
          type: 'object',
          title: 'Author',
          properties: {
            id: {
              type: 'string',
            },
            name: {
              type: 'string',
            },
          },
        },
        Post: {
          type: 'object',
          title: 'Post',
          properties: {
            id: {
              type: 'string',
            },
            title: {
              type: 'string',
            },
            content: {
              type: 'string',
            },
            author: {
              $ref: '#/definitions/Author',
            },
          },
        },
      },
    };
    const result = await dereferenceObject<JSONSchemaObject>(schema, { readFileOrUrl: () => null });
    expect(result.title).toBe('Container');
    expect(result.properties.posts.items.title).toBe('Post');
    expect(result.properties.posts.items.properties.author.title).toBe('Author');
    expect(
      result.properties.posts.items.properties.author === result.properties.authors.items,
    ).toBeTruthy();
  });
  it('should dereference external references', async () => {
    const result = await dereferenceObject<JSONSchemaObject>(
      {
        $ref: './fixtures/PostsResponse.json',
      },
      {
        cwd: __dirname,
        readFileOrUrl: path => JSON.parse(readFileSync(path, 'utf8')),
      },
    );
    expect(result.title).toBe('PostsResponse');
    expect(result.properties.items.items.title).toBe('Post');
    expect(result.properties.items.items.properties.author.title).toBe('Author');
  });
  it('normalizes relative paths so the same file is loaded once', async () => {
    expect(normalizeFsPath('/api/rest/types/extension/../../utils.json')).toBe(
      '/api/rest/utils.json',
    );
    expect(getAbsolutePath('../../utils.json', '/api/rest/types/extension')).toBe(
      '/api/rest/utils.json',
    );
    expect(getAbsolutePath('utils.json', '/api/rest')).toBe('/api/rest/utils.json');
    expect(getAbsolutePath('C:/api/utils.json', 'C:/other')).toBe('C:/api/utils.json');
    expect(getAbsolutePath('C:\\api\\utils.json', 'C:\\other')).toBe('C:/api/utils.json');
    expect(getAbsolutePath('a&b.json', 'https://example.com/schemas')).toBe(
      'https://example.com/schemas/a&b.json',
    );
    expect(getAbsolutePath('a&b.json?v=1&raw=1', 'https://example.com/schemas')).toBe(
      'https://example.com/schemas/a&b.json?v=1&raw=1',
    );
  });
  it('reuses the same object for one definition reached via different relative $refs', async () => {
    const files: Record<string, any> = {
      '/api/rest/utils.json': {
        definitions: {
          SingleMediaSelection: {
            $ref: 'types/singleMediaSelection.json',
          },
        },
      },
      '/api/rest/types/singleMediaSelection.json': {
        title: 'SingleMediaSelection',
        type: 'object',
        properties: {
          id: { type: 'integer' },
        },
      },
    };
    const result = await dereferenceObject<JSONSchemaObject>(
      {
        title: 'Root',
        type: 'object',
        properties: {
          image: { $ref: 'utils.json#/definitions/SingleMediaSelection' },
          icon: {
            type: 'array',
            items: { $ref: 'types/extension/../../utils.json#/definitions/SingleMediaSelection' },
          },
        },
      },
      {
        cwd: '/api/rest',
        readFileOrUrl: path => {
          const file = files[path];
          if (!file) {
            throw new Error('unexpected path ' + path);
          }
          return copyJson(file);
        },
      },
    );
    expect(result.properties.image).toBe(result.properties.icon.items);
    expect(result.properties.image.title).toBe('SingleMediaSelection');
  });
  it('should dereference OpenAPI schemas', async () => {
    const openapiSchema = {
      openapi: '3.0.0',
      info: {
        version: '1.0.0',
        title: 'Swagger Petstore',
        license: {
          name: 'MIT',
        },
      },
      servers: [
        {
          url: 'http://petstore.swagger.io/v1',
        },
      ],
      paths: {
        '/pets': {
          get: {
            summary: 'List all pets',
            operationId: 'listPets',
            tags: ['pets'],
            parameters: [
              {
                name: 'limit',
                in: 'query',
                description: 'How many items to return at one time (max 100)',
                required: false,
                schema: {
                  type: 'integer',
                  format: 'int32',
                },
              },
            ],
            responses: {
              '200': {
                description: 'A paged array of pets',
                headers: {
                  'x-next': {
                    description: 'A link to the next page of responses',
                    schema: {
                      type: 'string',
                    },
                  },
                },
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/Pets',
                    },
                  },
                },
              },
              default: {
                description: 'unexpected error',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/Error',
                    },
                  },
                },
              },
            },
          },
          post: {
            summary: 'Create a pet',
            operationId: 'createPets',
            tags: ['pets'],
            responses: {
              '201': {
                description: 'Null response',
              },
              default: {
                description: 'unexpected error',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/Error',
                    },
                  },
                },
              },
            },
          },
        },
        '/pets/{petId}': {
          get: {
            summary: 'Info for a specific pet',
            operationId: 'showPetById',
            tags: ['pets'],
            parameters: [
              {
                name: 'petId',
                in: 'path',
                required: true,
                description: 'The id of the pet to retrieve',
                schema: {
                  type: 'string',
                },
              },
            ],
            responses: {
              '200': {
                description: 'Expected response to a valid request',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/Pet',
                    },
                  },
                },
              },
              default: {
                description: 'unexpected error',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/Error',
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Pet: {
            type: 'object',
            required: ['id', 'name'],
            properties: {
              id: {
                type: 'integer',
                format: 'int64',
              },
              name: {
                type: 'string',
              },
              tag: {
                type: 'string',
              },
            },
          },
          Pets: {
            type: 'array',
            items: {
              $ref: '#/components/schemas/Pet',
            },
          },
          Error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: {
                type: 'integer',
                format: 'int32',
              },
              message: {
                type: 'string',
              },
            },
          },
        },
      },
    };
    const dereferencedObject = await dereferenceObject(openapiSchema, {
      readFileOrUrl: () => null,
    });
    expect(
      dereferencedObject.paths['/pets/{petId}'].get.responses[200].content['application/json']
        .schema,
    ).toBe(openapiSchema.components.schemas.Pet);
    expect(
      dereferencedObject.paths['/pets'].get.responses[200].content['application/json'].schema,
    ).toBe(openapiSchema.components.schemas.Pets);
  });
  describe('JSON Schema 2020-12 $id and $anchor resolution', () => {
    const noFetch: (path: string, opts: { cwd: string }) => any = path => {
      throw new Error(`readFileOrUrl should not be called, but was called with: ${path}`);
    };

    it('should resolve $ref against a $id URI (§8.2.1)', async () => {
      const schema = {
        definitions: {
          Category: {
            $id: '/schemas/category',
            type: 'object',
            title: 'Category',
            properties: {
              name: { type: 'string' },
            },
          },
          Item: {
            type: 'object',
            title: 'Item',
            properties: {
              name: { type: 'string' },
              category: {
                $ref: '/schemas/category',
              },
            },
          },
        },
      };
      const result = await dereferenceObject<JSONSchemaObject>(schema, {
        readFileOrUrl: noFetch,
      });
      expect(result.definitions.Item.properties.category.title).toBe('Category');
      expect(result.definitions.Item.properties.category).toBe(schema.definitions.Category);
    });

    it('should resolve $ref with $id#anchor fragment (§8.2.2)', async () => {
      const schema = {
        definitions: {
          Details: {
            $id: '/schemas/details',
            type: 'object',
            properties: {
              id: {
                type: 'integer',
                $anchor: 'details_id',
              },
            },
          },
          Item: {
            type: 'object',
            title: 'Item',
            properties: {
              detailsId: {
                $ref: '/schemas/details#details_id',
              },
            },
          },
        },
      };
      const result = await dereferenceObject<JSONSchemaObject>(schema, {
        readFileOrUrl: noFetch,
      });
      expect(result.definitions.Item.properties.detailsId.type).toBe('integer');
      expect(result.definitions.Item.properties.detailsId).toBe(
        schema.definitions.Details.properties.id,
      );
    });

    it('should resolve fragment-only $ref against $anchor (§9.2)', async () => {
      const schema = {
        $id: 'https://example.com/root.json',
        type: 'object' as const,
        properties: {
          item: { $ref: '#item' },
        },
        $defs: {
          single: {
            $anchor: 'item',
            type: 'object',
            title: 'SingleItem',
            properties: {
              name: { type: 'string' },
            },
          },
        },
      };
      const result = await dereferenceObject<JSONSchemaObject>(schema, {
        readFileOrUrl: noFetch,
      });
      expect(result.properties.item.title).toBe('SingleItem');
      expect(result.properties.item).toBe(schema.$defs.single);
    });

    it('should resolve $ref when $id is declared later in the document', async () => {
      const schema = {
        definitions: {
          Item: {
            type: 'object',
            title: 'Item',
            properties: {
              category: {
                $ref: '/schemas/category',
              },
            },
          },
          Category: {
            $id: '/schemas/category',
            type: 'object',
            title: 'Category',
            properties: {
              name: { type: 'string' },
            },
          },
        },
      };
      const result = await dereferenceObject<JSONSchemaObject>(schema, {
        readFileOrUrl: noFetch,
      });
      expect(result.definitions.Item.properties.category.title).toBe('Category');
      expect(result.definitions.Item.properties.category).toBe(schema.definitions.Category);
    });

    it('preserves sibling default when resolving a $ref', async () => {
      const schema: any = {
        definitions: {
          Limit: { type: 'integer' },
        },
        properties: {
          limit: { $ref: '#/definitions/Limit', default: 10 },
        },
      };
      const result = await dereferenceObject<JSONSchemaObject>(schema, {
        readFileOrUrl: noFetch,
      });
      expect(result.properties.limit).toMatchObject({ type: 'integer', default: 10 });
      // Shared definition stays free of the per-site default.
      expect(result.definitions.Limit.default).toBeUndefined();
    });

    it('should resolve all $id and $anchor refs in PetStore OpenAPI 3.1', async () => {
      const schema = JSON.parse(readFileSync(__dirname + '/fixtures/petstore-3.1.json', 'utf8'));

      const categorySchema = schema.components.schemas.Category;
      const petDetailsSchema = schema.components.schemas.PetDetails;
      const petDetailsIdSchema = schema.components.schemas.PetDetails.properties.id;
      const tagSchema = schema.components.schemas.Tag;

      const result = await dereferenceObject(schema, { readFileOrUrl: noFetch });
      const pet = result.components.schemas.Pet;

      // $id URI ref (Pet.petDetails → /api/v31/components/schemas/petdetails)
      expect(pet.properties.petDetails).toBe(petDetailsSchema);

      // $id#anchor ref (Pet.petDetailsId → /api/v31/components/schemas/petdetails#pet_details_id)
      expect(pet.properties.petDetailsId).toBe(petDetailsIdSchema);

      // $id refs from a schema that was itself resolved via $id
      expect(petDetailsSchema.properties.category).toBe(categorySchema);
      expect(petDetailsSchema.properties.tag).toBe(tagSchema);

      // JSON Pointer refs and $id refs to the same schema yield the same object
      expect(pet.properties.category).toBe(categorySchema);
      expect(pet.properties.tags.items).toBe(tagSchema);
    });
  });
});
