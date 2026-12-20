/**
 * True when a Markdown `##` line is a complete package version heading
 * (e.g. `## 1.2.3`, `## 0.1.0-alpha.1`), not a numbered content heading
 * such as `## 1. Upgrade steps`. Indented code examples (indent >= 4) do
 * not count.
 * @param {string} line
 */
export function isChangelogVersionHeading(line) {
  if (leadingIndentColumns(line) > 3) return false;
  const trimmed = line.trim();
  // Semver-like: major.minor(.patch)? with optional prerelease / build.
  return /^##\s+\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\s*$/.test(trimmed);
}

/**
 * Column width of a string; a tab advances to the next multiple of four.
 * @param {string} text
 */
export function indentColumns(text) {
  let cols = 0;
  for (const ch of text) {
    if (ch === '\t') cols += 4 - (cols % 4);
    else cols += 1;
  }
  return cols;
}

/**
 * Count leading spaces; a tab counts as four columns (CommonMark).
 * @param {string} line
 */
export function leadingIndentColumns(line) {
  const m = /^[ \t]*/.exec(line);
  return indentColumns(m ? m[0] : '');
}

/**
 * Parse a CommonMark fence line. Rejects inline code spans such as
 * ```` ```example``` ```` (backtick fence info cannot contain backticks).
 * Indent is not discarded: callers pass the raw line and a max indent.
 * @param {string} line
 * @param {number} [maxIndent]
 * @returns {{ char: string, len: number, infoEmpty: boolean, indent: number } | null}
 */
export function parseFenceLine(line, maxIndent = 3) {
  const indent = leadingIndentColumns(line);
  if (indent > maxIndent) return null;
  const trimmed = line.slice(line.match(/^[ \t]*/)[0].length);
  const fence = /^(```+|~~~+)(.*)$/.exec(trimmed);
  if (!fence) return null;
  const marker = fence[1];
  const rest = fence[2];
  const char = marker[0];
  const len = marker.length;
  const infoEmpty = /^\s*$/.test(rest);
  // Opening backtick fences cannot put backticks in the info string (CommonMark).
  if (char === '`' && !infoEmpty && rest.includes('`')) return null;
  return { char, len, infoEmpty, indent };
}

/**
 * @param {string} line
 * @param {number | null} [currentListIndent]
 * @returns {number | null} content indent of a list item, or null
 */
export function listItemContentIndent(line, currentListIndent = null) {
  return listItemMarker(line, currentListIndent)?.contentIndent ?? null;
}

/**
 * @param {string} line
 * @param {number | null} [currentListIndent]
 * @returns {{ markerIndent: number, contentIndent: number } | null}
 */
export function listItemMarker(line, currentListIndent = null) {
  const m = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)/.exec(line);
  if (!m) return null;
  const markerIndent = indentColumns(m[1]);
  // Top-level lists: marker indent 0-3. Nested/continuation: within the
  // current list content indent + 3. Four-space indented code is not a list.
  const maxMarkerIndent = currentListIndent == null ? 3 : currentListIndent + 3;
  if (markerIndent > maxMarkerIndent) return null;
  const markerEndCols = indentColumns(line.slice(0, m[1].length + m[2].length));
  const paddedCols = indentColumns(m[0]);
  // CommonMark: padding wider than four columns is code indentation. Only one
  // column belongs to the list marker.
  const contentIndent = paddedCols - markerEndCols > 4 ? markerEndCols + 1 : paddedCols;
  return { markerIndent, contentIndent };
}

/**
 * Text of a line starting at a CommonMark column.
 * @param {string} line
 * @param {number} column
 */
function sliceFromColumn(line, column) {
  let cols = 0;
  for (let i = 0; i < line.length; i++) {
    if (cols >= column) return line.slice(i);
    const width = line[i] === '\t' ? 4 - (cols % 4) : 1;
    if (cols + width > column) {
      return `${' '.repeat(cols + width - column)}${line.slice(i + 1)}`;
    }
    cols += width;
  }
  return '';
}

/**
 * Apply one changelog line to fence/list scan state.
 * @param {{
 *   openFence: {
 *     char: string,
 *     len: number,
 *     maxCloseIndent: number,
 *     listIndent: number | null,
 *     indentText: string,
 *   } | null,
 *   listIndent: number | null,
 *   listStack?: { markerIndent: number, contentIndent: number }[],
 * }} state
 * @param {string} line
 */
export function advanceChangelogScan(state, line) {
  const blank = line.trim() === '';
  const indent = leadingIndentColumns(line);
  if (!state.listStack) {
    state.listStack =
      state.listIndent == null ? [] : [{ markerIndent: 0, contentIndent: state.listIndent }];
  }

  const syncListIndent = () => {
    state.listIndent = state.listStack.length
      ? state.listStack[state.listStack.length - 1].contentIndent
      : null;
  };
  const popListsBelow = contentIndent => {
    while (
      state.listStack.length &&
      contentIndent < state.listStack[state.listStack.length - 1].contentIndent
    ) {
      state.listStack.pop();
    }
    syncListIndent();
  };

  if (state.openFence) {
    // List-scoped fences end when their containing list ends. Process the
    // exiting line again as ordinary block context (e.g. a version heading).
    if (state.openFence.listIndent != null && !blank && indent < state.openFence.listIndent) {
      state.openFence = null;
      popListsBelow(indent);
    } else {
      // Closing indent is frozen at open time so fence contents cannot raise it.
      const closer = parseFenceLine(line, state.openFence.maxCloseIndent);
      if (
        closer &&
        closer.infoEmpty &&
        closer.char === state.openFence.char &&
        closer.len >= state.openFence.len
      ) {
        state.openFence = null;
      }
      return;
    }
  }

  const item = listItemMarker(line, state.listIndent);
  if (item != null) {
    // Keep a parent only when the new marker reaches that parent's content
    // indent. A marker between the parent marker and content indent, such as
    // ` - Next` after `- First`, is a sibling.
    while (
      state.listStack.length &&
      item.markerIndent < state.listStack[state.listStack.length - 1].contentIndent
    ) {
      state.listStack.pop();
    }
    const top = state.listStack[state.listStack.length - 1];
    if (top && top.markerIndent === item.markerIndent) {
      state.listStack[state.listStack.length - 1] = item;
    } else {
      state.listStack.push(item);
    }
    syncListIndent();
  } else if (!blank) {
    popListsBelow(indent);
  }

  // Top-level fences: 0-3 spaces. List-item fences: up to content indent + 3.
  // A fence can also start on the list marker line, as in "- ```js".
  const maxIndent = state.listIndent == null ? 3 : state.listIndent + 3;
  const fenceLine = item != null ? sliceFromColumn(line, item.contentIndent) : line;
  const fence = parseFenceLine(fenceLine, item != null ? 3 : maxIndent);
  if (!fence) return;
  state.openFence = {
    char: fence.char,
    len: fence.len,
    maxCloseIndent: maxIndent,
    listIndent: state.listIndent,
    indentText: item != null ? ' '.repeat(item.contentIndent) : (/^[ \t]*/.exec(line)?.[0] ?? ''),
  };
}

/**
 * Resolve the aggregate Release tag. Overrides must match `release-<digits>`
 * so recovery lookup and the website can recognize the published Release.
 * @param {string | undefined} override
 * @param {number} [now]
 */
export function resolveReleaseTag(override, now = Date.now()) {
  if (override) {
    if (!/^release-\d+$/.test(override)) {
      throw new Error(
        `GITHUB_RELEASE_TAG must match release-<digits> (got ${JSON.stringify(override)})`,
      );
    }
    return override;
  }
  return `release-${now}`;
}

/**
 * @param {string} changelog
 * @param {string} version
 * @returns {{ content: string } | null}
 */
export function getChangelogEntry(changelog, version) {
  const heading = `## ${version}`;
  const lines = changelog.split(/\r?\n/);
  /** @type {{
   *   openFence: {
   *     char: string,
   *     len: number,
   *     maxCloseIndent: number,
   *     listIndent: number | null,
   *     indentText: string,
   *   } | null,
   *   listIndent: number | null,
   * }} */
  const state = { openFence: null, listIndent: null };
  let start = -1;
  // Scan from line 0 so a fenced or indented `## x.y.z` example is not the heading.
  for (let i = 0; i < lines.length; i++) {
    advanceChangelogScan(state, lines[i]);
    if (
      state.openFence == null &&
      state.listIndent == null &&
      leadingIndentColumns(lines[i]) <= 3 &&
      lines[i].trim() === heading
    ) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    advanceChangelogScan(state, lines[i]);
    if (
      state.openFence == null &&
      state.listIndent == null &&
      isChangelogVersionHeading(lines[i])
    ) {
      end = i;
      break;
    }
  }
  return { content: trimBlankEdges(lines.slice(start, end).join('\n')) };
}

/**
 * Drop surrounding blank lines and keep the first content line's indentation.
 * @param {string} content
 */
function trimBlankEdges(content) {
  return String(content)
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '');
}
