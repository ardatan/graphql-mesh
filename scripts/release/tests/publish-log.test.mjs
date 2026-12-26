import assert from 'node:assert/strict';
import test from 'node:test';
import { isStagedVersionConflict, parseChangesetsPublishLog } from '../publish-log.mjs';
import { CHANGESETS3_E409 } from './fake-release.mjs';

const CHANGESETS3_SUCCESS = `
These packages will be published as they were not found in the registry:
@graphql-mesh/cli@0.104.7
@graphql-mesh/plugin-mock@0.109.4
69 packages are already published.
Successfully published:
@graphql-mesh/cli@0.104.7
@graphql-mesh/plugin-mock@0.109.4
Created git tags.
`;

test('parseChangesetsPublishLog reads Changesets 3 Successfully published lines', () => {
  const parsed = parseChangesetsPublishLog(CHANGESETS3_SUCCESS);
  assert.deepEqual(parsed.published, [
    { name: '@graphql-mesh/cli', version: '0.104.7' },
    { name: '@graphql-mesh/plugin-mock', version: '0.109.4' },
  ]);
  assert.equal(parsed.failed.length, 0);
});

test('parseChangesetsPublishLog reads headings that follow progress output', () => {
  const parsed = parseChangesetsPublishLog(
    CHANGESETS3_SUCCESS.replace(
      'Successfully published:',
      '◒  Publishing packages (1/2)...◇  Successfully published:',
    ),
  );
  assert.equal(parsed.published.length, 2);
});

test('parseChangesetsPublishLog reads E409 staged-version failures', () => {
  const parsed = parseChangesetsPublishLog(CHANGESETS3_E409);
  assert.deepEqual(parsed.published, [{ name: '@graphql-mesh/cli', version: '0.104.7' }]);
  assert.equal(parsed.failed.length, 1);
  assert.equal(parsed.failed[0].name, '@graphql-mesh/plugin-mock');
  assert.equal(parsed.failed[0].code, 'E409');
  assert.equal(isStagedVersionConflict(parsed.failed[0]), true);
});

test('isStagedVersionConflict ignores other registry errors', () => {
  assert.equal(
    isStagedVersionConflict({
      code: 'E409',
      message: 'Cannot publish over previously published versions',
    }),
    false,
  );
  assert.equal(
    isStagedVersionConflict({
      code: 'E500',
      message: 'Cannot publish over previously staged version "1.0.0"',
    }),
    false,
  );
});
