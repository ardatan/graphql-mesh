import assert from 'node:assert/strict';
import test from 'node:test';
import { listReleases } from './aggregate-github-releases.mjs';
import { recoveryRecordBody } from './aggregate-pending-record.mjs';
import { createRecoveryGitMock, seedRecoveryRecord } from './aggregate-recovery-mock.mjs';
import { writeRecoveryRecord } from './aggregate-recovery-refs.mjs';
import { readRecoveryRecord, syncRecoveryRecord } from './aggregate-recovery-state.mjs';
import {
  confirmedPendingAggregateMarker,
  parsePendingAggregateMarker,
  pendingAggregateMarker,
} from './aggregate-release-body.mjs';
import { main } from './create-aggregate-github-release.mjs';

test('recovery ref keeps a published batch when Releases lookup and draft creation fail', async () => {
  const originalFetch = globalThis.fetch;
  const { fetchImpl } = createRecoveryGitMock({ releases: 'fail' });
  globalThis.fetch = fetchImpl;

  try {
    const batch = [{ name: '@a/pkg', version: '1.0.0' }];
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batch);
    await assert.rejects(
      () => listReleases('ardatan', 'graphql-mesh', 'token'),
      /GitHub list releases 503/,
    );
    const draft = await fetch('https://api.github.com/repos/ardatan/graphql-mesh/releases', {
      method: 'POST',
      body: JSON.stringify({ tag_name: 'mesh-pending-aggregate', draft: true }),
    });
    assert.equal(draft.status, 503);
    assert.deepEqual(await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'), batch);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('main keeps an unread recovery batch when a later publish cannot read it', async () => {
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
  const { store, fetchImpl } = createRecoveryGitMock({ failMatchingRefs: true, releases });
  globalThis.fetch = fetchImpl;

  try {
    const batchA = [{ name: '@a/pkg', version: '1.0.0' }];
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batchA);
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-1';
    process.env.GITHUB_RELEASE_NAME = 'Recovery test';
    await main();
    assert.equal(store.createdReleases.filter(release => !release.draft).length, 1);
    assert.deepEqual(await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'), batchA);
    assert.ok([...store.refs.keys()].some(name => name === 'heads/mesh-aggregate-recovery'));
    assert.equal(
      [...store.refs.keys()].some(name => name.startsWith('heads/mesh-aggregate-recovery-')),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('main publishes when recovery-ref writes fail and pending drafts still work', async () => {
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
  const { store, fetchImpl } = createRecoveryGitMock({ failGitWrites: true, releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-2';
    process.env.GITHUB_RELEASE_NAME = 'Recovery write failure';
    await assert.rejects(() => main(), /git data unavailable|GitHub .* 503/);
    assert.equal(releases.filter(release => release.draft).length, 1);
    assert.equal(store.createdReleases.filter(release => !release.draft).length, 1);
    assert.match(releases.find(release => release.draft).body, /mesh-pending-aggregate-confirmed:/);
    assert.equal(store.refs.size, 0);
    releases.splice(0, releases.length, ...releases.filter(release => release.draft));
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('recovery cleanup leaves a matching branch that has no recovery record', async () => {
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
    store.blobs.set('blob-foreign', 'not a recovery record');
    store.trees.set('tree-foreign', [{ path: 'README.md', sha: 'blob-foreign' }]);
    store.commits.set('commit-foreign', 'tree-foreign');
    store.refs.set('heads/mesh-aggregate-recovery-notes', 'commit-foreign');
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery-notes'), 'commit-foreign');
    assert.equal(store.createdReleases.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('mixed recovery record keeps confirmations when a pending delete fails', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [];
  const pendingRef = 'heads/mesh-aggregate-recovery-pending';
  const { store, fetchImpl } = createRecoveryGitMock({ releases, failDeleteRef: pendingRef });
  globalThis.fetch = fetchImpl;
  const published = [{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }];
  const skipped = [{ name: '@missing/pkg', version: '9.9.9' }];

  try {
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-mixed',
      recoveryRecordBody(skipped, false, published),
    );
    seedRecoveryRecord(store, pendingRef, 'commit-pending', recoveryRecordBody(published));
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await assert.rejects(() => main(), /recovery ref delete unavailable|GitHub .* 503/);
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-mixed');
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

test('fallback confirmation keeps skipped versions on the pending draft', async () => {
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
  const { fetchImpl } = createRecoveryGitMock({ failGitWrites: true, releases });
  globalThis.fetch = fetchImpl;
  const published = { name: '@graphql-mesh/compose-cli', version: '2.0.0' };
  const skipped = { name: '@mesh-test/missing-notes', version: '9.9.9' };

  try {
    releases.push({
      id: 7,
      html_url: 'https://example.test/pending',
      tag_name: 'mesh-pending-aggregate',
      body: `${pendingAggregateMarker([published, skipped])}\n`,
      draft: true,
    });
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([published]);
    process.env.GITHUB_RELEASE_TAG = 'release-5';
    process.env.GITHUB_RELEASE_NAME = 'Skipped fallback';
    await assert.rejects(() => main(), /git data unavailable|GitHub .* 503/);
    const pending = releases.find(
      release =>
        release.draft &&
        /^<!--\s*mesh-pending-aggregate:/.test(String(release.body || '').trimStart()),
    );
    assert.deepEqual(parsePendingAggregateMarker(pending?.body), [skipped]);
    assert.ok(
      releases.some(release =>
        String(release.body || '').startsWith(confirmedPendingAggregateMarker([published])),
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('confirmed draft stays while an unread pending recovery ref remains', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const published = [{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }];
  const releases = [
    {
      id: 8,
      html_url: 'https://example.test/confirmed',
      tag_name: 'mesh-pending-aggregate',
      body: `${confirmedPendingAggregateMarker(published)}\n`,
      draft: true,
    },
  ];
  const options = { releases, failMatchingRefs: true };
  const { store, fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-pending-a',
      recoveryRecordBody(published),
    );
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/cli', version: '0.104.4' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-6';
    process.env.GITHUB_RELEASE_NAME = 'Unread confirmation';
    await main();
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-pending-a');
    assert.ok(
      releases.some(release =>
        String(release.body || '').startsWith(confirmedPendingAggregateMarker(published)),
      ),
    );
    options.failMatchingRefs = false;
    releases.splice(0, releases.length, ...releases.filter(release => release.draft));
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('settled pending entry can leave a mixed recovery record', async () => {
  const originalFetch = globalThis.fetch;
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;
  const confirmed = [{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }];
  const pending = [{ name: '@graphql-mesh/cli', version: '0.104.4' }];

  try {
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-mixed-settled',
      recoveryRecordBody(pending, false, confirmed),
    );
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery-confirmed-b',
      'commit-confirmed-b',
      recoveryRecordBody(pending, true),
    );
    await syncRecoveryRecord('ardatan', 'graphql-mesh', 'token', []);
    assert.equal(store.refs.has('heads/mesh-aggregate-recovery'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('lost create response does not republish a withdrawn aggregate', async () => {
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
  const options = { releases, loseCreateResponse: true };
  const { fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-7';
    process.env.GITHUB_RELEASE_NAME = 'Lost create response';
    await assert.rejects(() => main());
    assert.equal(releases.filter(release => !release.draft).length, 1);
    releases.splice(0, releases.length, ...releases.filter(release => release.draft));
    options.loseCreateResponse = false;
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 0);
    assert.ok(
      releases.some(release =>
        String(release.body || '').startsWith('<!-- mesh-pending-aggregate-attempted:'),
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('definitive create rejection stays retryable', async () => {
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
  const options = { releases, rejectCreateStatus: 403 };
  const { fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-8';
    process.env.GITHUB_RELEASE_NAME = 'Rejected create';
    await assert.rejects(() => main(), /GitHub createRelease 403/);
    assert.equal(
      releases.some(release =>
        String(release.body || '').startsWith('<!-- mesh-pending-aggregate-attempted:'),
      ),
      false,
    );
    options.rejectCreateStatus = undefined;
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('failed rejection cleanup retries when the attempted tag is absent', async () => {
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
  const options = { releases, rejectCreateStatus: 403, failReleaseReadsAfterReject: true };
  const { fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-12';
    process.env.GITHUB_RELEASE_NAME = 'Rejected cleanup';
    await assert.rejects(() => main(), /GitHub createRelease 403/);
    assert.ok(
      releases.some(release =>
        String(release.body || '').startsWith('<!-- mesh-pending-aggregate-attempted:'),
      ),
    );
    options.rejectCreateStatus = undefined;
    options.failReleaseReads = false;
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('unrelated confirmation draft does not hide a later publication', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const published = { name: '@graphql-mesh/cli', version: '0.104.4' };
  const skipped = { name: '@mesh-test/missing-notes', version: '9.9.9' };
  const releases = [
    {
      id: 11,
      html_url: 'https://example.test/confirmed-a',
      tag_name: 'mesh-pending-aggregate',
      body: `${confirmedPendingAggregateMarker([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }])}\n`,
      draft: true,
    },
    {
      id: 12,
      html_url: 'https://example.test/pending-c',
      tag_name: 'mesh-pending-aggregate',
      body: `${pendingAggregateMarker([published, skipped])}\n`,
      draft: true,
    },
  ];
  const { fetchImpl } = createRecoveryGitMock({ failGitWrites: true, releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([published]);
    process.env.GITHUB_RELEASE_TAG = 'release-9';
    process.env.GITHUB_RELEASE_NAME = 'Unrelated confirmation';
    await assert.rejects(() => main(), /git data unavailable|GitHub .* 503/);
    assert.ok(
      releases.some(release =>
        String(release.body || '').startsWith(confirmedPendingAggregateMarker([published])),
      ),
    );
    assert.deepEqual(
      parsePendingAggregateMarker(
        releases.find(release =>
          /^<!--\s*mesh-pending-aggregate:/.test(String(release.body || '').trimStart()),
        )?.body,
      ),
      [skipped],
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('unresolved older attempt does not block a newer batch', async () => {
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
  const options = { releases, loseCreateResponse: true };
  const { fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-10';
    process.env.GITHUB_RELEASE_NAME = 'Older attempt';
    await assert.rejects(() => main());
    releases.splice(0, releases.length, ...releases.filter(release => release.draft));
    options.loseCreateResponse = false;
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/cli', version: '0.104.4' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-11';
    process.env.GITHUB_RELEASE_NAME = 'Newer batch';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 1);
    assert.ok(
      releases.some(release =>
        String(release.body || '').includes('mesh-pending-aggregate-attempted:release-10:'),
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('confirmed recovery record does not republish a withdrawn aggregate', async () => {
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
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-3';
    process.env.GITHUB_RELEASE_NAME = 'Confirmed recovery';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 1);
    releases.length = 0;
    store.blobs.set(
      'blob-confirmed',
      recoveryRecordBody([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }], true),
    );
    store.trees.set('tree-confirmed', [{ path: 'pending-aggregate.json', sha: 'blob-confirmed' }]);
    store.commits.set('commit-confirmed', 'tree-confirmed');
    store.refs.set('heads/mesh-aggregate-recovery', 'commit-confirmed');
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
