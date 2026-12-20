import assert from 'node:assert/strict';
import test from 'node:test';
import { recoveryRecordBody } from './aggregate-pending-record.mjs';
import { createRecoveryGitMock, seedRecoveryRecord } from './aggregate-recovery-mock.mjs';
import { writeRecoveryRecord } from './aggregate-recovery-refs.mjs';
import { readRecoveryRecord } from './aggregate-recovery-state.mjs';
import { parsePendingAggregateMarker, pendingAggregateMarker } from './aggregate-release-body.mjs';
import { main } from './create-aggregate-github-release.mjs';

test('recovery cleanup leaves a matching branch whose record is invalid JSON', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    store.blobs.set('blob-invalid', 'not json');
    store.trees.set('tree-invalid', [{ path: 'pending-aggregate.json', sha: 'blob-invalid' }]);
    store.commits.set('commit-invalid', 'tree-invalid');
    store.refs.set('heads/mesh-aggregate-recovery-notes', 'commit-invalid');
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery-notes'), 'commit-invalid');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('pending draft cleanup leaves an unrelated draft with the same tag', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [
    {
      id: 42,
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: 'Maintainer draft, not a recovery marker.\n',
      html_url: 'https://example.test/draft',
    },
  ];
  const { fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.length, 1);
    assert.equal(releases[0].id, 42);
    assert.equal(releases[0].body, 'Maintainer draft, not a recovery marker.\n');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('confirmed recovery record suppresses a leftover pending draft after withdrawal', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [
    {
      id: 7,
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: `${pendingAggregateMarker([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }])}\n`,
      html_url: 'https://example.test/pending',
    },
  ];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    store.blobs.set(
      'blob-confirmed',
      recoveryRecordBody([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }], true),
    );
    store.trees.set('tree-confirmed', [{ path: 'pending-aggregate.json', sha: 'blob-confirmed' }]);
    store.commits.set('commit-confirmed', 'tree-confirmed');
    store.refs.set('heads/mesh-aggregate-recovery', 'commit-confirmed');
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 0);
    assert.equal(store.refs.has('heads/mesh-aggregate-recovery'), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('skipped version stays pending after confirmation sync fails', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const releases = [];
  const options = { releases, failMatchingRefsAfter: 1 };
  const { fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;
  const published = { name: '@graphql-mesh/compose-cli', version: '2.0.0' };
  const skipped = { name: '@mesh-test/missing-notes', version: '9.9.9' };

  try {
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', [published, skipped]);
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    process.env.GITHUB_RELEASE_TAG = 'release-4';
    process.env.GITHUB_RELEASE_NAME = 'Skipped recovery';
    await assert.rejects(() => main(), /recovery ref unavailable|GitHub .* 503/);
    assert.equal(releases.filter(release => !release.draft).length, 1);
    options.failMatchingRefsAfter = undefined;
    await main();
    const pending = releases.find(
      release => release.draft && release.tag_name === 'mesh-pending-aggregate',
    );
    assert.deepEqual(parsePendingAggregateMarker(pending?.body), [skipped]);
    assert.deepEqual(await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'), [skipped]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('no-op cleanup keeps a confirmed recovery ref when draft deletion fails', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [
    {
      id: 9,
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: `${pendingAggregateMarker([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }])}\n`,
      html_url: 'https://example.test/pending',
    },
  ];
  const options = { releases, failReleaseDelete: true };
  const { store, fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-confirmed',
      recoveryRecordBody([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }], true),
    );
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await assert.rejects(() => main(), /delete pending Release 503/);
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-confirmed');
    assert.equal(releases.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('recovery write does not replace a recovery ref that already moved', async () => {
  const originalFetch = globalThis.fetch;
  const { store, fetchImpl } = createRecoveryGitMock({ releases: [] });
  globalThis.fetch = fetchImpl;

  try {
    const batchA = [{ name: '@a/pkg', version: '1.0.0' }];
    const batchB = [{ name: '@b/pkg', version: '2.0.0' }];
    const batchC = [{ name: '@c/pkg', version: '3.0.0' }];
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batchA);
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-concurrent',
      recoveryRecordBody(batchC),
    );
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batchB);
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-concurrent');
    assert.deepEqual(
      (await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'))
        .map(pkg => `${pkg.name}@${pkg.version}`)
        .sort(),
      ['@b/pkg@2.0.0', '@c/pkg@3.0.0'],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('pending recovery ref delete keeps the confirmation that suppresses it', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [];
  const pendingRef = 'heads/mesh-aggregate-recovery-pending';
  const options = { releases, failDeleteRef: pendingRef };
  const { store, fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;
  const published = [{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }];

  try {
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-confirmed',
      recoveryRecordBody(published, true),
    );
    seedRecoveryRecord(store, pendingRef, 'commit-pending', recoveryRecordBody(published));
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await assert.rejects(() => main(), /recovery ref delete unavailable|GitHub .* 503/);
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-confirmed');
    assert.equal(store.refs.get(pendingRef), 'commit-pending');
    assert.equal(releases.filter(release => !release.draft).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
