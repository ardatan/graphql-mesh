/**
 * Changesets changelog → GitHub Release markdown for Mesh.
 *
 * Replaces the default `@changesets/changelog-github` list nesting
 * (`- PR\n  commit\n  Thanks! - title\n  ### Why…`) with page- and
 * Release-friendly blocks so GitHub Releases and the Mesh website can
 * render the same notes without a CHANGELOG.md expand pass.
 *
 * Config (.changeset/config.json):
 *   "changelog": ["./scripts/changelog-github-mesh.mjs", { "repo": "ardatan/graphql-mesh" }]
 */
import { getCommitInfo, getPullRequestInfo } from '@changesets/get-github-info';

function mdLink(text, ...urlParts) {
  return `[${text}](${urlParts.join('/')})`;
}

function arrayify(x) {
  if (x == null) return undefined;
  return Array.isArray(x) ? x : [x];
}

function verifyMetadata(input) {
  if (input == null || typeof input !== 'object') return undefined;
  return input;
}

/**
 * @param {{ repo?: string }} [options]
 */
async function getRepo(options) {
  const repo =
    options && typeof options.repo === 'string' && options.repo
      ? options.repo
      : process.env.GITHUB_REPOSITORY;
  if (!repo) {
    throw new Error(
      'Please provide a repo to this changelog generator:\n' +
        '"changelog": ["./scripts/changelog-github-mesh.mjs", { "repo": "org/repo" }]',
    );
  }
  return repo;
}

/**
 * @param {string} summary
 */
function splitSummary(summary) {
  const lines = summary.split('\n').map(l => l.trimEnd());
  const first = (lines[0] ?? '').trim();
  const rest = lines.slice(1);
  // Authors often indent continuation lines under the changeset summary.
  const body = rest
    .map(l => l.replace(/^ {2}/, ''))
    .join('\n')
    .trim();
  const heading = first.replace(/^#+\s*/, '').trim() || 'Changes';
  return { heading, body };
}

const changelogFunctions = {
  getDependencyReleaseLine: async (changesets, dependenciesUpdated, options) => {
    if (dependenciesUpdated.length === 0) return '';
    const repo = await getRepo(options);
    const commitLinks = (
      await Promise.all(
        changesets.map(async cs => {
          verifyMetadata(cs.metadata);
          if (!cs.commit) return '';
          const info = await getCommitInfo({ commit: cs.commit, repo });
          return info?.commit?.markdownLink ?? `\`${cs.commit.slice(0, 7)}\``;
        }),
      )
    ).filter(Boolean);

    const meta = commitLinks.length ? commitLinks.join(' · ') : '';
    const deps = dependenciesUpdated
      .map(dependency => `- \`${dependency.name}@${dependency.newVersion}\``)
      .join('\n');

    return ['', '#### Updated dependencies', '', meta, meta ? '' : null, deps, '']
      .filter(line => line !== null)
      .join('\n');
  },

  getReleaseLine: async (changeset, _type, options) => {
    const metadata = verifyMetadata(changeset.metadata);
    const repo = await getRepo(options);
    const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
    const { heading, body } = splitSummary(changeset.summary);

    /** @type {{ commit?: string, pull?: string, user?: string }} */
    const links = {};

    if (metadata?.pr != null) {
      const info = await getPullRequestInfo({ pull: metadata.pr, repo });
      links.commit = info?.commit?.markdownLink;
      links.pull = info?.pull?.markdownLink;
      links.user = info?.author?.markdownLink;
      if (metadata?.commit != null) {
        links.commit = mdLink(
          `\`${metadata.commit.slice(0, 7)}\``,
          `${serverUrl}/${repo}/commit/${metadata.commit}`,
        );
      }
    } else if (metadata?.commit || changeset.commit) {
      const commitToFetchFrom = metadata?.commit || changeset.commit;
      const info = await getCommitInfo({ commit: commitToFetchFrom, repo });
      links.commit = info?.commit?.markdownLink;
      links.pull = info?.pull?.markdownLink;
      links.user = info?.author?.markdownLink;
    }

    const usersLinks = arrayify(metadata?.author)
      ?.map(user => mdLink(`@${user}`, serverUrl, user))
      .join(', ');
    const thanks = options?.disableThanks === true ? null : (usersLinks ?? links.user ?? null);

    const meta = [links.pull, links.commit, thanks ? `Thanks ${thanks}` : null]
      .filter(Boolean)
      .join(' · ');

    return ['', `#### ${heading}`, '', meta, meta ? '' : null, body, '']
      .filter(line => line !== null)
      .join('\n');
  },
};

export default changelogFunctions;
