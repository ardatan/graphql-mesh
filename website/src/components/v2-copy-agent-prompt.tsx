'use client';

import { useCallback, useState } from 'react';
import { addBasePath } from 'next/dist/client/add-base-path';

type Props = {
  /** Docs route without basePath, e.g. `/v2/paths/hand-write`. */
  route: string;
  /** Optional short page title for the prompt. */
  title?: string;
  /** Optional task hint overrides the page-derived default. */
  taskHint?: string;
};

type SkillRef = { label: string; href: string };

type PagePromptContext = {
  pageLabel: string;
  pageMd: string;
  section: string;
  focus: string;
  skills: SkillRef[];
  related: SkillRef[];
  task: string;
};

function absoluteUrl(pathWithBase: string): string {
  if (typeof window === 'undefined') return pathWithBase;
  return `${window.location.origin}${pathWithBase}`;
}

function mdUrl(route: string): string {
  const mdPath = route === '/v2' ? '/v2.md' : `${route}.md`;
  return absoluteUrl(addBasePath(mdPath));
}

function skillUrl(name: 'mesh-v2-directive-first' | 'mesh-v2-migration'): string {
  return absoluteUrl(addBasePath(`/skills/${name}/SKILL.md`));
}

function llmsUrl(): string {
  return absoluteUrl(addBasePath('/llms.txt'));
}

function docLink(route: string, label: string): SkillRef {
  return { label, href: mdUrl(route) };
}

/**
 * Derive a page-scoped agent prompt: path, title, section focus, relevant skills,
 * and a task that matches this page -- not one global boilerplate for every route.
 */
export function buildPagePromptContext(
  route: string,
  title: string | undefined,
  taskHint: string | undefined,
): PagePromptContext {
  const pageLabel = title?.trim() || route;
  const pageMd = mdUrl(route);
  const directiveSkill: SkillRef = {
    label: 'mesh-v2-directive-first (selective expose / common setups)',
    href: skillUrl('mesh-v2-directive-first'),
  };
  const migrationSkill: SkillRef = {
    label: 'mesh-v2-migration (v0/v1 / stitching cutover)',
    href: skillUrl('mesh-v2-migration'),
  };

  const parts = route
    .replace(/^\/v2\/?/, '')
    .split('/')
    .filter(Boolean);
  const root = parts[0] || 'index';
  const leaf = parts[parts.length - 1] || 'index';

  let section = 'Mesh v2 docs';
  let focus =
    'Selective Mesh subgraph SDL (Hand-write or Generate-then-edit). Generate + filter is also valid, especially for large specs. REST/OpenAPI, SQL, gRPC/Protobuf, GraphQL, and other protocols have equal weight.';
  let skills: SkillRef[] = [directiveSkill];
  let related: SkillRef[] = [
    docLink('/v2/ai/agent-flow', 'Agent flow'),
    docLink('/v2/ai/agent-skills', 'Agent skills'),
  ];
  let task =
    taskHint?.trim() ||
    `Use this page (${pageLabel}) as the primary reference. Produce Mesh v2 subgraph SDL and Compose config appropriate to this topic; prefer selective expose, or Generate-then-filter when the upstream is large.`;

  if (
    root === 'ai' ||
    (root === 'guides' &&
      (leaf === 'agent-flow' || leaf === 'agent-skills' || leaf === 'ai-assisted-authoring'))
  ) {
    section = 'Agent & AI';
    skills = [directiveSkill, migrationSkill];
    related = [
      docLink('/v2/ai', 'Agent & AI hub'),
      docLink('/v2/ai/agent-skills', 'Agent skills'),
      docLink('/v2/ai/agent-flow', 'Agent flow'),
      docLink('/v2/ai/copy-prompt', 'Copy prompt'),
      docLink('/v2/ai/ai-assisted-authoring', 'AI-assisted authoring'),
    ];
    if (leaf === 'agent-flow' || route.endsWith('/agent-flow')) {
      focus =
        'Multi-protocol agent assembly: OpenAPI/Swagger, SQL, gRPC/Protobuf, and GraphQL inputs into one supergraph with selective field connect/expose.';
      task =
        taskHint?.trim() ||
        'Given the attached upstream specs (OpenAPI and/or SQL and/or proto and/or .graphql) and a field list, assemble one Mesh v2 supergraph with selective expose. Protocols have equal weight.';
    } else if (leaf === 'agent-skills' || route.endsWith('/agent-skills')) {
      focus = 'Install and follow Mesh agent skills (SKILL.md); llms.txt is only the site index.';
      task =
        taskHint?.trim() ||
        'Install or follow the Mesh v2 selective-expose and migration skills for this project.';
    } else if (leaf === 'ai-assisted-authoring' || route.endsWith('/ai-assisted-authoring')) {
      focus = 'AI-assisted Hand-write: same SDL contract as humans; validate with mesh-compose.';
      task =
        taskHint?.trim() ||
        'Draft or refine Mesh subgraph SDL for the described upstreams using the Hand-write contract; validate composition.';
    } else if (leaf === 'copy-prompt' || route.endsWith('/copy-prompt')) {
      focus = 'Per-page copy-prompt affordance: prompts are scoped to the current docs page.';
      task =
        taskHint?.trim() ||
        'Explain or extend page-scoped agent prompts for Mesh v2 docs; keep prompts tied to path, title, and relevant skills.';
    } else {
      focus = 'Agent & AI hub for Mesh v2: skills, agent flow, copy prompt, AI-assisted authoring.';
    }
  } else if (root === 'guides' && (parts[1] === 'migration' || leaf === 'migration')) {
    section = 'Migration';
    skills = [migrationSkill, directiveSkill];
    related = [
      docLink('/v2/guides/migration', 'Migration hub'),
      docLink('/v2/ai/agent-skills', 'Agent skills'),
    ];
    focus = 'Cut over from Mesh v0/v1 or Schema Stitching into Mesh v2 selective SDL ownership.';
    task =
      taskHint?.trim() ||
      'Migrate this project to Mesh v2 using the migration skill; prefer selective .graphql ownership, with Generate + filter allowed for large sources.';
  } else if (root === 'paths') {
    section = 'Build your Subgraph';
    related = [
      docLink('/v2/paths/hand-write', 'Hand-write'),
      docLink('/v2/paths/generate', 'Generate'),
      docLink('/v2/paths/generate-then-edit', 'Generate-then-edit'),
    ];
    if (leaf === 'generate') {
      focus =
        'Generate from loaders (OpenAPI, SQL, protobuf, …). Valid starting path especially for large specs; filter with transforms or Generate-then-edit.';
      task =
        taskHint?.trim() ||
        'Set up mesh.config.ts Generate for the described source(s), then outline how to filter or edit down to the fields that belong in the supergraph.';
    } else if (leaf === 'generate-then-edit') {
      focus = 'Generate once, trim/own the .graphql, re-compose -- same contract as Hand-write.';
      task =
        taskHint?.trim() ||
        'Emit subgraph SDL, then edit it to selective expose and wire schema: Compose entries.';
    } else {
      focus =
        'Hand-write selective .graphql (good starting path for selective expose). Equal peer to Generate for large catalogs.';
      task =
        taskHint?.trim() ||
        'Author selective Mesh subgraph SDL for the described upstreams and compose it.';
    }
  } else if (root === 'protocols') {
    section = 'Protocols';
    const protocol = !leaf || leaf === 'index' || parts.length === 1 ? 'overview' : leaf;
    related = [
      docLink('/v2/protocols', 'Protocols overview'),
      docLink('/v2/directives', 'Directives'),
    ];
    if (protocol !== 'overview') {
      related.splice(1, 0, docLink(`/v2/protocols/${protocol}`, `${protocol} protocol`));
    }
    focus = `Protocol page (${protocol}): Mesh loaders and hand-written directives for this transport. Protocols have equal weight with REST/OpenAPI Connect.`;
    task =
      taskHint?.trim() ||
      `Produce Mesh v2 subgraph SDL for the ${protocol} upstream using selective expose (or Generate + filter if the catalog is large). Note Hive Gateway vs Apollo Router limits.`;
  } else if (root === 'directives') {
    section = 'Directives';
    related = [docLink('/v2/directives', 'Directives'), docLink('/v2/ai/agent-flow', 'Agent flow')];
    focus = 'Mesh / Connect / Federation directive reference for subgraph SDL.';
    task =
      taskHint?.trim() ||
      'Use the directives on this page to author or fix Mesh subgraph SDL for the described fields.';
  } else if (root === 'serve' || root === 'serve-subgraph') {
    section = 'Serve';
    related = [
      docLink('/v2/serve', 'Serve Supergraph'),
      docLink('/v2/serve/hive-gateway', 'Hive Gateway'),
      docLink('/v2/serve/apollo-router', 'Apollo Router'),
    ];
    focus =
      'Serving Mesh Compose output on Hive Gateway (full surface) or Apollo Router (Connect-compatible).';
    task =
      taskHint?.trim() ||
      'Wire compose + serve for the described supergraph/subgraph using the runtime guidance on this page.';
  } else if (root === 'compose') {
    section = 'Composition';
    related = [
      docLink('/v2/compose', 'Composition'),
      docLink('/v2/paths/hand-write', 'Hand-write'),
    ];
    focus = 'Mesh Compose: schema: / sourceHandler subgraphs, transforms, registry publish.';
    task =
      taskHint?.trim() ||
      'Write composeConfig for the described subgraphs (schema: and/or loaders) and produce a supergraph.';
  } else if (root === 'examples') {
    section = 'Examples';
    related = [docLink('/v2/examples', 'Examples'), docLink('/v2/ai/agent-flow', 'Agent flow')];
    focus = `Example walkthrough (${parts.slice(1).join('/') || 'hub'}). Mirror shapes; keep selective expose.`;
    task =
      taskHint?.trim() ||
      `Adapt this example to the user's sources; keep only the fields they need in the supergraph.`;
  } else if (root === 'index' || route === '/v2') {
    section = 'Introduction';
    related = [
      docLink('/v2/ai', 'Agent & AI'),
      docLink('/v2/paths/hand-write', 'Hand-write'),
      docLink('/v2/paths/generate', 'Generate'),
    ];
    focus =
      'Mesh v2 overview: selective expose is a good starting path; Generate + filter is valid for large specs; protocols at equal weight.';
  }

  // Always include this page first in related if not already
  if (!related.some(r => r.href === pageMd)) {
    related = [{ label: `This page (${pageLabel})`, href: pageMd }, ...related];
  }

  return {
    pageLabel,
    pageMd,
    section,
    focus,
    skills,
    related: related.slice(0, 6),
    task,
  };
}

function buildPrompt(
  route: string,
  title: string | undefined,
  taskHint: string | undefined,
): string {
  const ctx = buildPagePromptContext(route, title, taskHint);
  const lines = [
    'You are working with GraphQL Mesh v2.',
    '',
    `Current docs page: ${ctx.pageLabel}`,
    `Path: ${route}`,
    `Section: ${ctx.section}`,
    `Markdown twin: ${ctx.pageMd}`,
    '',
    `Page focus: ${ctx.focus}`,
    '',
    'Selective connect/expose in committed .graphql is a good starting path. Generate + filter (transforms or Generate-then-edit) is also valid, especially for large specs. REST/OpenAPI, SQL, gRPC/Protobuf, GraphQL, and other protocols have equal weight.',
    '',
    'Read these (skills first, then this page and related docs):',
    ...ctx.skills.map((s, i) => `${i + 1}. Skill -- ${s.label}: ${s.href}`),
    ...ctx.related.map((r, i) => `${ctx.skills.length + i + 1}. ${r.label}: ${r.href}`),
    `${ctx.skills.length + ctx.related.length + 1}. Site index for LLMs only (not a substitute for skills): ${llmsUrl()}`,
    '',
    `Task: ${ctx.task}`,
    '',
    'Validate with mesh-compose, then serve on Hive Gateway (full Mesh surface) or Apollo Router (Connect-compatible).',
  ];
  return lines.join('\n');
}

/**
 * Per-page "Copy prompt for agent" control for Mesh v2 docs.
 * Prompt text is scoped to the current route (path, title, skills, task).
 */
export function V2CopyAgentPrompt({ route, title, taskHint }: Props) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fallbackText, setFallbackText] = useState<string | null>(null);

  const onCopy = useCallback(async () => {
    const text = buildPrompt(route, title, taskHint);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement('textarea');
      try {
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      } finally {
        if (ta.parentNode) {
          ta.parentNode.removeChild(ta);
        }
      }
    }
    if (ok) {
      setFallbackText(null);
      setStatus('copied');
      window.setTimeout(() => setStatus('idle'), 2000);
    } else {
      setFallbackText(text);
      setStatus('failed');
    }
  }, [route, title, taskHint]);

  const label =
    status === 'copied' ? 'Copied' : status === 'failed' ? 'Copy failed' : 'Copy prompt for agent';

  return (
    <div className="not-prose mb-6 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900/40">
      <div className="flex flex-wrap items-center gap-2">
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
            Clipboard blocked. Select and copy the prompt below.
          </span>
        ) : null}
        <a
          href={addBasePath('/v2/ai/copy-prompt')}
          className="hive-focus text-primary underline-offset-2 hover:underline"
        >
          Per-page prompts
        </a>
        <span className="text-neutral-400">·</span>
        <a
          href={addBasePath('/skills/mesh-v2-directive-first/SKILL.md')}
          className="hive-focus text-neutral-600 underline-offset-2 hover:underline dark:text-neutral-400"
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
      {fallbackText ? (
        <div className="mt-2">
          <textarea
            readOnly
            aria-label="Agent prompt for this page"
            value={fallbackText}
            rows={8}
            onFocus={e => e.currentTarget.select()}
            className="w-full rounded-md border border-neutral-300 bg-white p-2 font-mono text-xs text-neutral-900 dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100"
          />
        </div>
      ) : null}
    </div>
  );
}
