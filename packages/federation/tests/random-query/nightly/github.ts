import { MARKER, type Issue, type IssueClient } from './issue.js';

const TITLE = 'Random queries: Mesh gives wrong answers';
const LABEL = 'random-query-failures';

export function createGitHubClient(
  repository: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): IssueClient {
  const request = async (method: string, path: string, body?: unknown, allowed?: number) => {
    const response = await fetchFn(`https://api.github.com/repos/${repository}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok && response.status !== allowed) {
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    }
    return response.json() as Promise<any>;
  };

  return {
    async find(): Promise<Issue | undefined> {
      const issues: any[] = await request('GET', `/issues?labels=${LABEL}&state=all&per_page=100`);
      // The label alone is not enough: people can put it on other issues and pull requests.
      const issue = issues.find(
        ({ user, body }) =>
          user?.login === 'github-actions[bot]' && body?.includes(`<!-- ${MARKER} `),
      );
      return issue && { number: issue.number, body: issue.body, isOpen: issue.state === 'open' };
    },
    async create(body) {
      // An issue without the label would not be found again, and every night would open another.
      await request(
        'POST',
        '/labels',
        { name: LABEL, color: 'd93f0b', description: 'Kept up to date by the nightly run' },
        422,
      );
      await request('POST', '/issues', { title: TITLE, body, labels: [LABEL] });
    },
    async update(number, { body, isOpen }) {
      await request('PATCH', `/issues/${number}`, { body, state: isOpen ? 'open' : 'closed' });
    },
    async comment(number, body) {
      await request('POST', `/issues/${number}/comments`, { body });
    },
  };
}
