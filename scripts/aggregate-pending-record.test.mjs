import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  aggregateRunMarker,
  packageCanSupplyNotes,
  packagesMissingAggregateNotes,
  parseRecoveryRecord,
  parseRecoveryRecordState,
  pendingAggregateDrafts,
  pendingPackagesFromReleases,
  pendingPackagesStillOpen,
  recoveryRecordBody,
  releasedPackageKeys,
  retainedPendingPackages,
  unionPublishedPackages,
} from './aggregate-pending-record.mjs';
import { parsePendingAggregateMarker, pendingAggregateMarker } from './aggregate-release-body.mjs';

test('packagesMissingAggregateNotes recovers current versions absent from dated Releases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-aggregate-'));
  writeFileSync(join(dir, 'CHANGELOG.md'), '## 2.0.0\n\nNew notes.\n\n## 1.0.0\n\nOld notes.\n');
  const releases = [
    {
      tag_name: 'release-1',
      draft: false,
      body: '<!-- mesh-aggregate:@a/pkg@1.0.0 -->\n\n## @a/pkg@1.0.0\n\nNote.\n',
    },
    {
      tag_name: 'release-2',
      draft: true,
      body: '<!-- mesh-aggregate:@a/pkg@2.0.0 -->\n',
    },
  ];
  assert.deepEqual([...releasedPackageKeys(releases)], ['@a/pkg@1.0.0']);
  assert.deepEqual(
    packagesMissingAggregateNotes(
      [{ dir, packageJson: { name: '@a/pkg', version: '2.0.0' } }],
      releases,
    ),
    [{ name: '@a/pkg', version: '2.0.0' }],
  );
  assert.deepEqual(
    parsePendingAggregateMarker(
      pendingAggregateMarker([{ name: '@b/pkg', version: '1.2.3-rc.1+build.1' }]),
    ),
    [{ name: '@b/pkg', version: '1.2.3-rc.1+build.1' }],
  );
  assert.deepEqual(
    unionPublishedPackages(
      [{ name: '@a/pkg', version: '1.0.0' }],
      [
        { name: '@a/pkg', version: '1.0.0' },
        { name: '@b/pkg', version: '2.0.0' },
      ],
    ),
    [
      { name: '@a/pkg', version: '1.0.0' },
      { name: '@b/pkg', version: '2.0.0' },
    ],
  );
});

test('releasedPackageKeys ignores quoted markers and fenced headings', () => {
  const releases = [
    {
      tag_name: 'release-1',
      draft: false,
      body: [
        '<!-- mesh-aggregate:@a/pkg@1.0.0 -->',
        '',
        '## @a/pkg@1.0.0',
        '',
        'See <!-- mesh-aggregate:@scope/b@2.0.0 --> later.',
        '',
        '```md',
        '## @scope/b@2.0.0',
        '```',
        '',
      ].join('\n'),
    },
    {
      tag_name: 'release-2',
      draft: false,
      body: [
        '```md',
        '## @scope/c@3.0.0',
        '```',
        '',
        '## @scope/d@4.0.0',
        '',
        'Historical.',
        '',
      ].join('\n'),
    },
  ];
  assert.deepEqual([...releasedPackageKeys(releases)].sort(), ['@a/pkg@1.0.0', '@scope/d@4.0.0']);
  const exitedFence = [
    '- item',
    '',
    '  ```md',
    '  still open',
    '## @scope/pkg@1.0.0',
    '',
    'Historical note.',
    '',
  ].join('\n');
  assert.deepEqual(
    [...releasedPackageKeys([{ tag_name: 'release-3', draft: false, body: exitedFence }])],
    ['@scope/pkg@1.0.0'],
  );
});

test('pendingPackagesStillOpen drops versions already on a public aggregate', () => {
  const releases = [
    {
      tag_name: 'release-1',
      draft: false,
      body: '<!-- mesh-aggregate:@a/pkg@1.0.0 -->\n\n## @a/pkg@1.0.0\n\nNote.\n',
    },
  ];
  assert.deepEqual(
    pendingPackagesStillOpen(
      [
        { name: '@a/pkg', version: '1.0.0' },
        { name: '@b/pkg', version: '2.0.0' },
      ],
      releases,
    ),
    [{ name: '@b/pkg', version: '2.0.0' }],
  );
  const dir = mkdtempSync(join(tmpdir(), 'mesh-aggregate-notes-'));
  writeFileSync(join(dir, 'CHANGELOG.md'), '## 2.0.0\n\nNotes.\n');
  assert.equal(
    packageCanSupplyNotes({ name: '@b/pkg', version: '2.0.0' }, [
      { dir, packageJson: { name: '@b/pkg' } },
    ]),
    true,
  );
  assert.equal(
    packageCanSupplyNotes({ name: '@missing/pkg', version: '1.0.0' }, [
      { dir, packageJson: { name: '@b/pkg' } },
    ]),
    false,
  );
  assert.equal(aggregateRunMarker('12', '3'), '<!-- mesh-aggregate-run:12:3 -->');
  assert.equal(aggregateRunMarker('', '1'), '');
});

test('pending drafts keep unavailable versions and union lookup-failure records', () => {
  const releases = [
    {
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: pendingAggregateMarker([
        { name: '@a/pkg', version: '1.0.0' },
        { name: '@b/pkg', version: '1.0.0' },
      ]),
    },
    {
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: pendingAggregateMarker([{ name: '@c/pkg', version: '1.0.0' }]),
    },
  ];
  assert.equal(pendingAggregateDrafts(releases).length, 2);
  assert.deepEqual(pendingPackagesFromReleases(releases), [
    { name: '@a/pkg', version: '1.0.0' },
    { name: '@b/pkg', version: '1.0.0' },
    { name: '@c/pkg', version: '1.0.0' },
  ]);
  assert.deepEqual(
    retainedPendingPackages(
      [{ name: '@c/pkg', version: '1.0.0' }],
      [{ name: '@a/pkg', version: '1.0.0' }],
    ),
    [
      { name: '@c/pkg', version: '1.0.0' },
      { name: '@a/pkg', version: '1.0.0' },
    ],
  );
  const recorded = recoveryRecordBody([
    { name: '@b/pkg', version: '2.0.0' },
    { name: '@a/pkg', version: '1.0.0' },
  ]);
  assert.deepEqual(parseRecoveryRecord(recorded), [
    { name: '@b/pkg', version: '2.0.0' },
    { name: '@a/pkg', version: '1.0.0' },
  ]);
  assert.deepEqual(parseRecoveryRecord('not json'), []);
  const mixed = parseRecoveryRecordState(
    recoveryRecordBody([{ name: '@missing/pkg', version: '9.9.9' }], false, [
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]),
  );
  assert.deepEqual(mixed.packages, [{ name: '@missing/pkg', version: '9.9.9' }]);
  assert.deepEqual(mixed.confirmedPackages, [
    { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
  ]);
});
