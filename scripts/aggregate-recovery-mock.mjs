/**
 * In-memory Git Data API used by recovery-ref tests.
 * @param {{ failMatchingRefs?: boolean, failMatchingRefsAfter?: number, failGitWrites?: boolean, loseCreateResponse?: boolean, rejectCreateStatus?: number, failReleaseReads?: boolean, failReleaseReadsAfterReject?: boolean, failReleaseDelete?: boolean, failDeleteRef?: string, releases?: 'fail' | object[] }} [options]
 */
export function createRecoveryGitMock(options = {}) {
  /** @type {{ blobs: Map<string, string>, trees: Map<string, { path: string, sha: string }[]>, commits: Map<string, string>, refs: Map<string, string>, createdReleases: object[] }} */
  const store = {
    blobs: new Map(),
    trees: new Map(),
    commits: new Map(),
    refs: new Map(),
    tags: new Set(),
    createdReleases: [],
  };
  let nextId = 1;
  let matchingRefReads = 0;
  const json = (status, body) =>
    new Response(body == null ? '' : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const refNameFromPath = path => {
    const match =
      /\/git\/refs\/(heads\/[^/?]+)$/.exec(path) || /\/git\/ref\/(heads\/[^/?]+)$/.exec(path);
    return match ? match[1] : null;
  };

  const fetchImpl = async (url, init = {}) => {
    const path = String(url);
    const method = init.method || 'GET';
    if (path.includes('/releases') && !path.includes('/git/')) {
      if (options.releases === 'fail' || options.releases == null) {
        if (method !== 'GET') return new Response('releases unavailable', { status: 503 });
        return new Response('releases unavailable', { status: 503 });
      }
      if (method === 'GET') {
        if (options.failReleaseReads) {
          return new Response('releases unavailable', { status: 403 });
        }
        return json(200, options.releases);
      }
      if (method === 'POST') {
        const payload = JSON.parse(String(init.body || '{}'));
        if (options.rejectCreateStatus && !payload.draft) {
          if (options.failReleaseReadsAfterReject) options.failReleaseReads = true;
          return new Response('create rejected', { status: options.rejectCreateStatus });
        }
        const created = {
          id: nextId++,
          html_url: 'https://example.test/release',
          tag_name: payload.tag_name,
          body: payload.body,
          draft: Boolean(payload.draft),
        };
        store.createdReleases.push(created);
        options.releases.push(created);
        if (!payload.draft && payload.tag_name) store.tags.add(payload.tag_name);
        if (options.loseCreateResponse && !payload.draft) {
          return new Response('not json', { status: 201 });
        }
        return json(201, created);
      }
      const releaseId = /\/releases\/(\d+)$/.exec(path);
      if (releaseId && method === 'PATCH') {
        const payload = JSON.parse(String(init.body || '{}'));
        const release = options.releases.find(item => item.id === Number(releaseId[1]));
        if (!release) return json(404, { message: 'Not Found' });
        Object.assign(release, payload);
        return json(200, release);
      }
      if (releaseId && method === 'DELETE') {
        if (options.failReleaseDelete) {
          return new Response('draft delete unavailable', { status: 503 });
        }
        const index = options.releases.findIndex(item => item.id === Number(releaseId[1]));
        if (index >= 0) options.releases.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      return json(500, { message: `unexpected release ${method}` });
    }
    if (method === 'POST' && path.endsWith('/git/blobs')) {
      if (options.failGitWrites) {
        return new Response('git data unavailable', { status: 503 });
      }
      const payload = JSON.parse(String(init.body));
      const sha = `blob-${nextId++}`;
      store.blobs.set(sha, payload.content);
      return json(201, { sha });
    }
    if (method === 'POST' && path.endsWith('/git/trees')) {
      const payload = JSON.parse(String(init.body));
      const sha = `tree-${nextId++}`;
      store.trees.set(
        sha,
        payload.tree.map(entry => ({ path: entry.path, sha: entry.sha })),
      );
      return json(201, { sha });
    }
    if (method === 'POST' && path.endsWith('/git/commits')) {
      const payload = JSON.parse(String(init.body));
      const sha = `commit-${nextId++}`;
      store.commits.set(sha, payload.tree);
      return json(201, { sha });
    }
    if (method === 'GET' && path.includes('/git/matching-refs/heads/mesh-aggregate-recovery')) {
      matchingRefReads += 1;
      if (options.failMatchingRefs && matchingRefReads === 1) {
        return new Response('recovery ref unavailable', { status: 503 });
      }
      if (
        options.failMatchingRefsAfter != null &&
        matchingRefReads > options.failMatchingRefsAfter
      ) {
        return new Response('recovery ref unavailable', { status: 503 });
      }
      return json(
        200,
        [...store.refs.entries()].map(([name, sha]) => ({
          ref: `refs/${name}`,
          object: { sha },
        })),
      );
    }
    const tagRef = /\/git\/ref\/tags\/([^/?]+)$/.exec(path);
    if (method === 'GET' && tagRef) {
      if (!store.tags.has(tagRef[1])) return json(404, { message: 'Not Found' });
      return json(200, { ref: `refs/tags/${tagRef[1]}`, object: { sha: 'tag-sha' } });
    }
    const namedRef = refNameFromPath(path);
    if (method === 'GET' && namedRef) {
      const sha = store.refs.get(namedRef);
      if (!sha) return json(404, { message: 'Not Found' });
      return json(200, { object: { sha } });
    }
    if (method === 'PATCH' && namedRef) {
      const payload = JSON.parse(String(init.body));
      store.refs.set(namedRef, payload.sha);
      return json(200, { ref: `refs/${namedRef}` });
    }
    if (method === 'DELETE' && namedRef) {
      if (options.failDeleteRef && namedRef === options.failDeleteRef) {
        return new Response('recovery ref delete unavailable', { status: 503 });
      }
      store.refs.delete(namedRef);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && path.endsWith('/git/refs')) {
      const payload = JSON.parse(String(init.body));
      const name = String(payload.ref || '').replace(/^refs\//, '');
      if (store.refs.has(name)) return json(422, { message: 'Reference already exists' });
      store.refs.set(name, payload.sha);
      return json(201, { ref: payload.ref });
    }
    const commitMatch = /\/git\/commits\/([^/?]+)$/.exec(path);
    if (method === 'GET' && commitMatch) {
      const tree = store.commits.get(commitMatch[1]);
      if (!tree) return json(404, { message: 'Not Found' });
      return json(200, { tree: { sha: tree } });
    }
    const treeMatch = /\/git\/trees\/([^/?]+)$/.exec(path);
    if (method === 'GET' && treeMatch) {
      const tree = store.trees.get(treeMatch[1]);
      if (!tree) return json(404, { message: 'Not Found' });
      return json(200, { tree });
    }
    const blobMatch = /\/git\/blobs\/([^/?]+)$/.exec(path);
    if (method === 'GET' && blobMatch) {
      const content = store.blobs.get(blobMatch[1]);
      if (content == null) return json(404, { message: 'Not Found' });
      return json(200, { encoding: 'utf-8', content });
    }
    return json(500, { message: `unexpected ${method} ${path}` });
  };

  return { store, fetchImpl };
}

export function seedRecoveryRecord(store, refName, sha, body) {
  store.blobs.set(`blob-${sha}`, body);
  store.trees.set(`tree-${sha}`, [{ path: 'pending-aggregate.json', sha: `blob-${sha}` }]);
  store.commits.set(sha, `tree-${sha}`);
  store.refs.set(refName, sha);
}
