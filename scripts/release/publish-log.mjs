/**
 * Parse Changesets 2 and 3 publish logs, including npm E409 staged-version
 * failures.
 */

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const PACKAGE_ID_PATTERN = /^(@[^/\s]+\/[^@\s]+|[^@\s]+)@([^\s]+)$/;
const FAILURE_DETAIL_PATTERN = /^(?:└|\\u2514)\s*(?:(E\d+|ERR_[A-Z0-9_]+):\s*)?(.*)$/;

/**
 * @param {string} text
 */
export function stripAnsi(text) {
  return String(text || '').replace(ANSI_PATTERN, '');
}

/**
 * @param {string} line
 * @returns {{ name: string, version: string } | null}
 */
export function parsePackageId(line) {
  const match = stripAnsi(line).trim().match(PACKAGE_ID_PATTERN);
  if (!match) return null;
  return { name: match[1], version: match[2] };
}

/**
 * @param {{ name: string, version: string }} pkg
 */
export function packageKey(pkg) {
  return `${pkg.name}@${pkg.version}`;
}

/**
 * @param {{ name: string, version: string }[][]} groups
 * @returns {{ name: string, version: string }[]}
 */
export function unionPackages(...groups) {
  const byKey = new Map();
  for (const group of groups) {
    for (const pkg of group || []) {
      if (!pkg?.name || !pkg?.version) continue;
      byKey.set(packageKey(pkg), { name: pkg.name, version: pkg.version });
    }
  }
  return [...byKey.values()].sort((a, b) => packageKey(a).localeCompare(packageKey(b)));
}

/**
 * @param {string} output
 * @returns {{
 *   attempted: { name: string, version: string }[],
 *   published: { name: string, version: string }[],
 *   failed: { name: string, version: string, code: string, message: string }[],
 * }}
 */
export function parseChangesetsPublishLog(output) {
  const lines = stripAnsi(output).split(/\r?\n/);
  /** @type {{ name: string, version: string }[]} */
  const attempted = [];
  /** @type {{ name: string, version: string }[]} */
  const published = [];
  /** @type {{ name: string, version: string, code: string, message: string }[]} */
  const failed = [];
  /** @type {'attempted' | 'published' | 'failed' | null} */
  let section = null;
  /** @type {{ name: string, version: string, code: string, message: string } | null} */
  let pendingFailure = null;

  const flushFailure = () => {
    if (pendingFailure) failed.push(pendingFailure);
    pendingFailure = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/These packages will be published as they were not found in the registry:$/.test(line)) {
      flushFailure();
      section = 'attempted';
      continue;
    }
    // Progress output can precede these headings on the same line.
    if (/Successfully published:$/.test(line) || /^🦋?\s*New tag:/.test(line)) {
      flushFailure();
      section = 'published';
      const tagged = line.match(/New tag:\s+(.+)$/);
      if (tagged) {
        const pkg = parsePackageId(tagged[1]);
        if (pkg) published.push(pkg);
      }
      continue;
    }
    if (/Some packages failed to publish:$/.test(line)) {
      flushFailure();
      section = 'failed';
      continue;
    }
    if (
      /^Created git tags/.test(line) ||
      /^Skipped tags/.test(line) ||
      /packages are already published/.test(line) ||
      /^No unpublished projects to publish/.test(line)
    ) {
      flushFailure();
      section = null;
      continue;
    }

    if (section === 'failed') {
      const pkg = parsePackageId(line);
      if (pkg) {
        flushFailure();
        pendingFailure = { ...pkg, code: '', message: '' };
        continue;
      }
      const detail = line.match(FAILURE_DETAIL_PATTERN);
      if (detail && pendingFailure) {
        pendingFailure.code = detail[1] || pendingFailure.code;
        pendingFailure.message = [pendingFailure.message, detail[2]].filter(Boolean).join(' ');
      }
      continue;
    }

    const pkg = parsePackageId(line);
    if (!pkg) continue;
    if (section === 'attempted') attempted.push(pkg);
    if (section === 'published') published.push(pkg);
  }
  flushFailure();

  return {
    attempted: unionPackages(attempted),
    published: unionPackages(published),
    failed,
  };
}

/**
 * npm rejects a version that another publish already uploaded with E409
 * `Cannot publish over previously staged version` while it is not readable yet.
 * @param {{ code?: string, message?: string }} failure
 */
export function isStagedVersionConflict(failure) {
  const text = `${failure?.code || ''} ${failure?.message || ''}`;
  return /E409/.test(text) && /previously staged version/i.test(text);
}
