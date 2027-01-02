import { createGitHubClient } from './github.js';
import { MARKER } from './issue.js';

const BODY = `text\n\n<!-- ${MARKER} [] -->`;
const BOT = { login: 'github-actions[bot]' };

function createClient(answer: (method: string, path: string) => { status?: number; body?: any }) {
  const calls: { method: string; path: string; body: any }[] = [];
  const client = createGitHubClient('owner/repo', 'secret', async (url, init) => {
    const path = String(url).replace('https://api.github.com/repos/owner/repo', '');
    calls.push({ method: init!.method!, path, body: init!.body && JSON.parse(String(init!.body)) });
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer secret');
    const { status = 200, body = {} } = answer(init!.method!, path);
    return new Response(JSON.stringify(body), { status });
  });
  return { client, calls };
}

describe('GitHub client', () => {
  it('finds only the issue that the workflow wrote, also when it is closed', async () => {
    const { client, calls } = createClient(() => ({
      body: [
        { number: 1, state: 'open', user: { login: 'someone' }, body: BODY },
        { number: 2, state: 'open', user: BOT, body: null },
        { number: 3, state: 'closed', user: BOT, body: BODY },
      ],
    }));
    expect(await client.find()).toEqual({ number: 3, body: BODY, isOpen: false });
    expect(calls[0]!.path).toContain('state=all');
  });

  it('creates the issue with its label, also when the label exists', async () => {
    const { client, calls } = createClient((_, path) =>
      path === '/labels' ? { status: 422 } : { status: 201 },
    );
    await client.create(BODY);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /labels',
      'POST /issues',
    ]);
    expect(calls[1]!.body).toMatchObject({ body: BODY, labels: [calls[0]!.body.name] });
  });

  it('closes and reopens the issue', async () => {
    const { client, calls } = createClient(() => ({}));
    await client.update(3, { body: BODY, isOpen: false });
    await client.update(3, { body: BODY, isOpen: true });
    expect(calls).toEqual([
      { method: 'PATCH', path: '/issues/3', body: { body: BODY, state: 'closed' } },
      { method: 'PATCH', path: '/issues/3', body: { body: BODY, state: 'open' } },
    ]);
  });

  it('fails when GitHub rejects a request', async () => {
    const { client } = createClient(() => ({ status: 403 }));
    await expect(client.comment(3, 'text')).rejects.toThrow('POST /issues/3/comments: 403');
  });
});
