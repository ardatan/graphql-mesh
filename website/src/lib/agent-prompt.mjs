import { normalizeBasePath, SPECS_LLMS_URL, SPECS_ORIGIN, withBasePath } from './site-url.mjs';

export const AGENT_TASK_HINTS = {
  '/v2':
    'Orient on Mesh v2: choose between Hand-write selective SDL, Generate + filter, or Generate-then-edit, then compose and run a first GraphQL query.',
  '/v2/examples/music-store':
    'Walk through the three-stage Music Store supergraph (Chinook SQL generate, Reviews OpenAPI Connect generate-then-edit, Recommendations gRPC hand-write) and adapt it to your sources.',
  '/v2/examples/music-store/reviews-fets':
    'Stand up an OpenAPI REST service (feTS or existing API), generate @source/@connect SDL, edit it to selective fields, and compose.',
  '/v2/examples/music-store/recommendations-grpc':
    'Hand-write a gRPC/Protobuf Mesh subgraph with @transport and @protobuf__rpc, compose it, and serve it on Hive Gateway or as a Federation subgraph peer.',
  '/v2/guides/migration':
    'Plan a cutover from Mesh v0 YAML, Mesh v1 generate-first Compose, or Schema Stitching into Mesh v2 selective SDL ownership.',
  '/v2/guides/migration/from-v0-v1':
    'Migrate an existing Mesh v0 (.meshrc) or v1 (mesh.config.ts) project into Mesh v2 subgraph SDL, Compose, and Hive Gateway.',
};

function makeUrl(origin, basePath, path) {
  const rel = withBasePath(path, basePath);
  if (!origin) return rel;
  return `${origin.replace(/\/$/, '')}${rel}`;
}

export function mdTwinPath(route) {
  const clean = route === '/v2/' ? '/v2' : route.replace(/\/+$/, '');
  return clean === '/v2' ? '/v2.md' : `${clean}.md`;
}

/**
 * Derive a page-scoped agent prompt whose URLs are all base-path-aware and resolve
 * to published twins, skills, llms.txt, and directive specs.
 */
export function buildPagePromptContext({ route, title, taskHint, origin = '', basePath = '' }) {
  const cleanRoute = route === '/v2/' ? '/v2' : route.replace(/\/+$/, '') || '/v2';
  const normalizedBase = normalizeBasePath(basePath);
  const pageLabel = title?.trim() || cleanRoute;
  const pageMd = makeUrl(origin, normalizedBase, mdTwinPath(cleanRoute));
  const llms = makeUrl(origin, normalizedBase, '/llms.txt');

  const directiveSkill = {
    label: 'mesh-v2-directive-first (selective expose / common setups)',
    href: makeUrl(origin, normalizedBase, '/skills/mesh-v2-directive-first/SKILL.md'),
  };
  const migrationSkill = {
    label: 'mesh-v2-migration (v0/v1 / stitching cutover)',
    href: makeUrl(origin, normalizedBase, '/skills/mesh-v2-migration/SKILL.md'),
  };

  const docLink = (targetRoute, label) => ({
    label,
    href: makeUrl(origin, normalizedBase, mdTwinPath(targetRoute)),
  });

  const parts = cleanRoute
    .replace(/^\/v2\/?/, '')
    .split('/')
    .filter(Boolean);
  const root = parts[0] || 'index';
  const leaf = parts[parts.length - 1] || 'index';

  let section = 'Mesh v2 docs';
  let focus =
    'Selective Mesh subgraph SDL (Hand-write or Generate-then-edit). Generate + filter is also valid, especially for large specs. REST/OpenAPI, SQL, gRPC/Protobuf, GraphQL, and other protocols have equal weight.';
  let skills = [directiveSkill];
  let related = [
    docLink('/v2', 'Mesh v2 introduction'),
    docLink('/v2/examples/music-store', 'Music Store Example'),
    { label: 'Mesh directive specs (llms.txt)', href: SPECS_LLMS_URL },
  ];
  let task =
    taskHint?.trim() ||
    AGENT_TASK_HINTS[cleanRoute] ||
    `Use this page (${pageLabel}) as the primary reference. Produce Mesh v2 subgraph SDL and Compose config appropriate to this topic; prefer selective expose, or Generate-then-filter when the upstream is large.`;

  if (root === 'guides' && (parts[1] === 'migration' || leaf === 'migration')) {
    section = 'Migration';
    skills = [migrationSkill, directiveSkill];
    related = [
      docLink('/v2/guides/migration', 'Migration hub'),
      docLink('/v2/guides/migration/from-v0-v1', 'From Mesh v0 / v1'),
      docLink('/v2/examples/music-store', 'Music Store Example'),
      { label: 'Mesh core directive spec', href: `${SPECS_ORIGIN}/core/v0.1` },
    ];
    focus = 'Cut over from Mesh v0/v1 or Schema Stitching into Mesh v2 selective SDL ownership.';
  } else if (root === 'examples') {
    section = 'Examples';
    if (leaf === 'reviews-fets') {
      related = [
        docLink('/v2/examples/music-store', 'Music Store Example'),
        docLink('/v2/examples/music-store/recommendations-grpc', 'Recommendations gRPC'),
        { label: 'HTTP/REST Connectors spec', href: 'https://specs.apollo.dev/connect/v0.4' },
      ];
      focus =
        'Stage 2 of Music Store: OpenAPI Reviews API with feTS, generate @source/@connect SDL, edit to selective fields, and compose.';
    } else if (leaf === 'recommendations-grpc') {
      related = [
        docLink('/v2/examples/music-store', 'Music Store Example'),
        docLink('/v2/examples/music-store/reviews-fets', 'Reviews with feTS'),
        { label: 'Protobuf directive spec', href: `${SPECS_ORIGIN}/protobuf/v0.1` },
        { label: 'Mesh core directive spec (@transport)', href: `${SPECS_ORIGIN}/core/v0.1` },
      ];
      focus =
        'Stage 3 of Music Store: hand-written gRPC/Protobuf subgraph SDL with @transport and @protobuf__rpc.';
    } else {
      related = [
        docLink('/v2/examples/music-store/reviews-fets', 'Reviews with feTS'),
        docLink('/v2/examples/music-store/recommendations-grpc', 'Recommendations gRPC'),
        docLink('/v2/guides/migration', 'Migration hub'),
        { label: 'SQL directive spec', href: `${SPECS_ORIGIN}/sql/v0.1` },
        { label: 'Protobuf directive spec', href: `${SPECS_ORIGIN}/protobuf/v0.1` },
      ];
      focus =
        'Music Store three-stage example: Chinook SQL Generate, Reviews REST/OpenAPI Generate-then-edit, and Recommendations gRPC Hand-write.';
    }
  } else if (root === 'index' || cleanRoute === '/v2') {
    section = 'Introduction';
    related = [
      docLink('/v2/examples/music-store', 'Music Store Example'),
      docLink('/v2/guides/migration', 'Migration hub'),
      docLink('/v2/guides/migration/from-v0-v1', 'From Mesh v0 / v1'),
      { label: 'Mesh directive specs (llms.txt)', href: SPECS_LLMS_URL },
    ];
    focus =
      'Mesh v2 overview: selective expose is a good starting path; Generate + filter is valid for large specs; protocols have equal weight.';
  }

  if (!related.some(item => item.href === pageMd)) {
    related = [{ label: `This page (${pageLabel})`, href: pageMd }, ...related];
  }

  return {
    route: cleanRoute,
    pageLabel,
    pageMd,
    llms,
    section,
    focus,
    skills,
    related: related.slice(0, 6),
    task,
  };
}

export function buildAgentPrompt(options) {
  const ctx = buildPagePromptContext(options);
  const lines = [
    'You are working with GraphQL Mesh v2.',
    '',
    `Current docs page: ${ctx.pageLabel}`,
    `Path: ${ctx.route}`,
    `Section: ${ctx.section}`,
    `Markdown twin: ${ctx.pageMd}`,
    '',
    `Page focus: ${ctx.focus}`,
    '',
    'Selective connect/expose in committed .graphql is a good starting path. Generate + filter (transforms or Generate-then-edit) is also valid, especially for large specs. REST/OpenAPI, SQL, gRPC/Protobuf, GraphQL, and other protocols have equal weight.',
    '',
    'Read these (skills first, then this page and related docs):',
    ...ctx.skills.map((skill, index) => `${index + 1}. Skill - ${skill.label}: ${skill.href}`),
    ...ctx.related.map(
      (item, index) => `${ctx.skills.length + index + 1}. ${item.label}: ${item.href}`,
    ),
    `${ctx.skills.length + ctx.related.length + 1}. Site index for LLMs only (not a substitute for skills): ${ctx.llms}`,
    '',
    `Task: ${ctx.task}`,
    '',
    'Validate with mesh-compose, then serve on Hive Gateway (full Mesh surface) or Apollo Router (Connect-compatible).',
  ];
  return lines.join('\n');
}
