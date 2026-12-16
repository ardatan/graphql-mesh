import { printSchemaWithDirectives } from '@graphql-tools/utils';
import { loadGraphQLSchemaFromOpenAPI } from '../src/loadGraphQLSchemaFromOpenAPI.js';

describe('Docusign', () => {
  it('should generate correct schema', async () => {
    // Load inside the test so the enlarged cycle-wrapper schema is not retained
    // on the suite for --detectLeaks.
    const createdSchema = await loadGraphQLSchemaFromOpenAPI('test', {
      source: './fixtures/docusign.json',
      ignoreErrorResponses: true,
      cwd: __dirname,
      // It is not possible to provide a union type with File scalar
    });
    expect(printSchemaWithDirectives(createdSchema)).toMatchSnapshot('docusign-schema');
  });
});
