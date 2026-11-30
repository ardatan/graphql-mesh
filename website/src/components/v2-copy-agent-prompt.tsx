'use client';

import { useCallback, useState } from 'react';
import { addBasePath } from 'next/dist/client/add-base-path';

type Props = {
  /** Docs route without basePath, e.g. `/v2/paths/hand-write`. */
  route: string;
  /** Optional short page title for the prompt. */
  title?: string;
  /** Optional task hint appended to the copied prompt. */
  taskHint?: string;
};

function absoluteUrl(pathWithBase: string): string {
  if (typeof window === 'undefined') return pathWithBase;
  return `${window.location.origin}${pathWithBase}`;
}

function buildPrompt(
  route: string,
  title: string | undefined,
  taskHint: string | undefined,
): string {
  const mdPath = route === '/v2' ? '/v2.md' : `${route}.md`;
  const pageMd = absoluteUrl(addBasePath(mdPath));
  const skill = absoluteUrl(addBasePath('/skills/mesh-v2-directive-first/SKILL.md'));
  const migrationSkill = absoluteUrl(addBasePath('/skills/mesh-v2-migration/SKILL.md'));
  const llms = absoluteUrl(addBasePath('/llms.txt'));
  const pageLabel = title ? `"${title}"` : route;

  const lines = [
    'You are working with GraphQL Mesh v2.',
    '',
    'Prefer directive-first authoring: connect and expose selected fields via @connect / Mesh protocol directives in committed .graphql files, then compose. Do not default to expose-all Generate via mesh.config.ts unless the user is only bootstrapping.',
    '',
    'Read these in order:',
    `1. This docs page (${pageLabel}) as Markdown: ${pageMd}`,
    `2. Agent skill (directive-first + common setups): ${skill}`,
    `3. Migration skill (when cutting over from Mesh v0/v1 or stitching): ${migrationSkill}`,
    `4. Site index for LLMs only (navigation aid, not a substitute for skills): ${llms}`,
    '',
    'Follow the skills. Assemble subgraph SDL from public OpenAPI/Swagger and/or .graphql inputs; connect only the named fields into one supergraph. Validate with mesh-compose, then serve on Hive Gateway (full Mesh surface) or Apollo Router (Connect-compatible).',
  ];

  if (taskHint?.trim()) {
    lines.push('', `Task: ${taskHint.trim()}`);
  }

  return lines.join('\n');
}

/**
 * Per-page "Copy prompt for agent" control for Mesh v2 docs.
 * Skills are the agent lever; llms.txt / .md twins remain the site-for-LLMs index.
 */
export function V2CopyAgentPrompt({ route, title, taskHint }: Props) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const onCopy = useCallback(async () => {
    const text = buildPrompt(route, title, taskHint);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // Fallback for restricted clipboard
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setStatus(ok ? 'copied' : 'failed');
    window.setTimeout(() => setStatus('idle'), 2000);
  }, [route, title, taskHint]);

  const label =
    status === 'copied' ? 'Copied' : status === 'failed' ? 'Copy failed' : 'Copy prompt for agent';

  return (
    <div className="not-prose mb-6 flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900/40">
      <span className="text-neutral-600 dark:text-neutral-300">For agents:</span>
      <button
        type="button"
        onClick={onCopy}
        className="hive-focus rounded-md border border-neutral-300 bg-white px-2.5 py-1 font-medium text-neutral-900 hover:bg-neutral-100 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700"
      >
        {label}
      </button>
      {status === 'failed' ? (
        <span className="text-red-600 dark:text-red-400" role="status">
          Clipboard blocked. Select and copy from the page Markdown twin instead.
        </span>
      ) : null}
      <a
        href={addBasePath('/skills/mesh-v2-directive-first/SKILL.md')}
        className="hive-focus text-primary underline-offset-2 hover:underline"
      >
        Skills
      </a>
      <span className="text-neutral-400">·</span>
      <a
        href={addBasePath('/llms.txt')}
        className="hive-focus text-neutral-600 underline-offset-2 hover:underline dark:text-neutral-400"
      >
        llms.txt
      </a>
    </div>
  );
}
