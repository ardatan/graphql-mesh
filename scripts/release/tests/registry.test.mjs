import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertPublishedFromCommit,
  registryVersionUrl,
  waitForRegistryVersions,
} from '../registry.mjs';

test('waitForRegistryVersions resolves after a staged version becomes readable', async () => {
  let calls = 0;
  const fetchImpl = async url => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 404, json: async () => ({}) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ version: '0.109.4', _id: '@graphql-mesh/plugin-mock@0.109.4' }),
    };
  };
  await waitForRegistryVersions([{ name: '@graphql-mesh/plugin-mock', version: '0.109.4' }], {
    fetchImpl,
    timeoutMs: 50,
    intervalMs: 1,
    sleep: async () => {},
  });
  assert.equal(calls, 2);
  assert.equal(
    registryVersionUrl('@graphql-mesh/plugin-mock', '0.109.4'),
    'https://registry.npmjs.org/%40graphql-mesh%2Fplugin-mock/0.109.4',
  );
});

test('assertPublishedFromCommit reads provenance when the manifest has no gitHead', async () => {
  const commit = 'bcd40f84820295d6b56754405cb8b5abd98aa659';
  const statement = {
    predicate: { buildDefinition: { resolvedDependencies: [{ digest: { gitCommit: commit } }] } },
  };
  const attestations = [
    { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1' },
    {
      predicateType: 'https://slsa.dev/provenance/v1',
      bundle: {
        dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') },
      },
    },
  ];
  const fetchFrom = provenance => async url => {
    if (!url.includes('/attestations/')) {
      return { ok: true, status: 200, json: async () => ({ version: '1.0.0' }) };
    }
    assert.ok(url.endsWith('/attestations/%40scope%2Fpkg%401.0.0'));
    if (!provenance) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => ({ attestations }) };
  };
  const packages = [{ name: '@scope/pkg', version: '1.0.0' }];
  await assertPublishedFromCommit(packages, commit, fetchFrom(true));
  await assert.rejects(
    assertPublishedFromCommit(packages, 'other', fetchFrom(true)),
    /published from commit bcd40f84/,
  );
  await assert.rejects(
    assertPublishedFromCommit(packages, commit, fetchFrom(false)),
    /does not say which commit/,
  );
});
