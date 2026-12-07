const SPEC_INDEX = {
  label: 'Mesh directive specs index',
  href: 'https://specs.graphql-mesh.dev/',
};

const CORE_SPEC = {
  label: 'Mesh core spec (@transport, @merge, @resolveTo, @hoist)',
  href: 'https://specs.graphql-mesh.dev/core/v0.1',
};

const CONNECT_SPEC = {
  label: 'HTTP/REST Connectors spec (@connect, @source)',
  href: 'https://specs.apollo.dev/connect',
};

const FEDERATION_SPEC = {
  label: 'GraphQL Federation spec (entity resolution, @key, @lookup)',
  href: 'https://graphql.github.io/graphql-federation-spec/',
};

const APOLLO_FEDERATION_AUTH_SPEC = {
  label: 'Apollo Federation auth directives (@authenticated, @requiresScopes, @policy)',
  href: 'https://specs.apollo.dev/federation/v2.6',
};

const MESH_FAMILY_SPECS = {
  sql: {
    label: 'Mesh SQL spec (@sql)',
    href: 'https://specs.graphql-mesh.dev/sql/v0.1',
  },
  protobuf: {
    label: 'Mesh Protobuf spec (@protobuf__rpc)',
    href: 'https://specs.graphql-mesh.dev/protobuf/v0.1',
  },
  thrift: {
    label: 'Mesh Thrift spec (@thrift__rpc)',
    href: 'https://specs.graphql-mesh.dev/thrift/v0.1',
  },
  mongo: {
    label: 'Mesh Mongo spec (@mongo__*)',
    href: 'https://specs.graphql-mesh.dev/mongo/v0.1',
  },
  neo4j: {
    label: 'Mesh Neo4j spec (@node, @relationship)',
    href: 'https://specs.graphql-mesh.dev/neo4j/v0.1',
  },
  pubsub: {
    label: 'Mesh PubSub spec (@pubsubOperation, @pubsubPublish)',
    href: 'https://specs.graphql-mesh.dev/pubsub/v0.1',
  },
  cache: {
    label: 'Mesh Cache spec (@cacheControl)',
    href: 'https://specs.graphql-mesh.dev/cache/v0.1',
  },
  auth: {
    label: 'Mesh Auth spec (@skipAuth)',
    href: 'https://specs.graphql-mesh.dev/auth/v0.1',
  },
  'rate-limit': {
    label: 'Mesh Rate Limit spec (@rateLimit)',
    href: 'https://specs.graphql-mesh.dev/rate-limit/v0.1',
  },
};

const SHARED_INTRO_PARAGRAPH =
  'GraphQL Mesh docs cover three authoring paths (Generate, Hand-write, Generate-then-edit). As an agent, prefer Hand-write selective .graphql subgraph SDL first; use Generate + filter (Compose transforms or Generate-then-edit) for large upstream specs (big OpenAPI, wide SQL schemas, protobuf).';

const VALIDATION_LINE =
  'Validate with mesh-compose, then serve on Hive Gateway (full Mesh surface) or Apollo Router (Connect-compatible).';

const PROTOCOL_CONFIG = {
  sql: {
    specs: [MESH_FAMILY_SPECS.sql, CORE_SPEC],
    focus:
      'SQL subgraphs with @sql (ROW, ROWS, CONNECTION, COUNT, INSERT, UPDATE, DELETE), @omnigraph/sql, and @graphql-mesh/transport-sql on Hive Gateway (or Serve Subgraph behind Apollo Router).',
    task: 'Author selective GraphQL Mesh SQL subgraph SDL using @link federation/v2.6, @sql, and @transport(kind: "sql") from the specs above (include @composeDirective + local directive definitions, GraphQLField: SQLColumn selection aliases, and type-level $this entity resolvers). Compose with mesh-compose and serve on Hive Gateway with @graphql-mesh/transport-sql (or Serve Subgraph behind Apollo Router).',
  },
  protobuf: {
    specs: [MESH_FAMILY_SPECS.protobuf, CORE_SPEC],
    focus:
      'Protobuf / gRPC subgraphs with @protobuf__rpc field-number args/selection mapping and @graphql-mesh/transport-protobuf on Hive Gateway (or Serve Subgraph behind Apollo Router).',
    task: 'Author selective GraphQL Mesh Protobuf/gRPC subgraph SDL using @link federation/v2.6, @protobuf__rpc, and @transport(kind: "protobuf") from the specs above (include @composeDirective + local directive definitions). Compose with mesh-compose and serve on Hive Gateway with @graphql-mesh/transport-protobuf (or Serve Subgraph behind Apollo Router).',
  },
  thrift: {
    specs: [MESH_FAMILY_SPECS.thrift, CORE_SPEC],
    focus:
      'Binary Thrift RPC subgraphs with @thrift__rpc (CALL/ONEWAY) and @graphql-mesh/transport-thrift on Hive Gateway; TJSON over HTTP uses HTTP/REST Connectors (@connect).',
    task: 'Author selective GraphQL Mesh Thrift subgraph SDL using @link federation/v2.6, @thrift__rpc, and @transport(kind: "thrift") from the specs above (include @composeDirective + local directive definitions). Compose with mesh-compose and serve on Hive Gateway with @graphql-mesh/transport-thrift.',
  },
  mongo: {
    specs: [MESH_FAMILY_SPECS.mongo, CORE_SPEC],
    focus:
      'MongoDB subgraphs with @mongo__* operation directives (@mongo__findOne, @mongo__find, CRUD) and @graphql-mesh/transport-mongo on Hive Gateway (or Serve Subgraph behind Apollo Router).',
    task: 'Author selective GraphQL Mesh MongoDB subgraph SDL using @link federation/v2.6, @mongo__*, and @transport(kind: "mongo") from the specs above (include @composeDirective + local directive definitions). Compose with mesh-compose and serve on Hive Gateway with @graphql-mesh/transport-mongo.',
  },
  neo4j: {
    specs: [MESH_FAMILY_SPECS.neo4j, CORE_SPEC],
    focus:
      'Neo4j subgraphs using Neo4j GraphQL directives (@node, @relationship, @relationshipProperties) with @transport(kind: "neo4j") and @graphql-mesh/transport-neo4j on Hive Gateway.',
    task: 'Author GraphQL Mesh Neo4j subgraph SDL using @link federation/v2.6, the Neo4j spec, and @transport(kind: "neo4j") above (include @composeDirective + local directive definitions). Compose with mesh-compose and serve on Hive Gateway with @graphql-mesh/transport-neo4j.',
  },
  'http-rest': {
    specs: [CONNECT_SPEC],
    focus:
      'HTTP/REST Connectors (@connect / @source) for OpenAPI, JSON Schema, OData, and SOAP-as-Connect (@graphql-mesh/transport-connect on Hive Gateway; native on Apollo Router for stock Connect).',
    task: 'Author selective GraphQL Mesh HTTP/REST subgraph SDL using @link connect/v0.4 (@source and @connect, no @composeDirective needed). Connect v0.4 needs Federation v2.14 (2.14.1+) and Apollo Router 2.15.0+ (set connectors.preview_connect_v0_4: true on Router 2.15.x; Router 2.16+ and Hive Gateway do not need the flag). Validate with mesh-compose and serve on Hive Gateway with @graphql-mesh/transport-connect (or Apollo Router for stock Connect).',
  },
  odata: {
    specs: [CONNECT_SPEC],
    focus:
      'OData subgraphs emitted or hand-written as HTTP/REST Connectors (@connect / @source) with $this entity paths and @odata.type selection mapping.',
    task: 'Author selective GraphQL Mesh OData subgraph SDL using @link connect/v0.4 (@source and @connect) per the Connect spec above. Validate with mesh-compose and serve on Hive Gateway or Apollo Router (when Connect-compatible).',
  },
  graphql: {
    specs: [FEDERATION_SPEC, CORE_SPEC],
    focus:
      'GraphQL HTTP and existing Federation subgraphs loaded via loadGraphQLHTTPSubgraph with @transport(kind: "http"), Federation entity resolution, and optional Mesh @merge for list/batch hops.',
    task: 'Configure loadGraphQLHTTPSubgraph or compose an existing GraphQL/Federation subgraph alongside other Mesh subgraphs using the specs above, then validate with mesh-compose.',
  },
};

function defaultResolveUrl(pathWithoutBase) {
  return pathWithoutBase;
}

/**
 * Derive a page-scoped agent prompt context: path, title, section focus,
 * matching spec URLs, only the skills/links this page needs, and a page-specific task.
 */
export function buildPagePromptContext(route, title, taskHint, resolveUrl = defaultResolveUrl) {
  const mdUrl = targetRoute => resolveUrl(targetRoute === '/v2' ? '/v2.md' : `${targetRoute}.md`);
  const skillUrl = name => resolveUrl(`/skills/${name}/SKILL.md`);
  const docLink = (targetRoute, label) => ({ label, href: mdUrl(targetRoute) });

  const pageLabel = title?.trim() || route;
  const pageMd = mdUrl(route);
  const directiveSkill = {
    label: 'mesh-v2-directive-first (selective expose / common setups)',
    href: skillUrl('mesh-v2-directive-first'),
  };
  const migrationSkill = {
    label: 'mesh-v2-migration (v0/v1 / stitching cutover)',
    href: skillUrl('mesh-v2-migration'),
  };
  const publishGraphosSkill = {
    label: 'mesh-v2-publish-apollo-graphos (publish subgraphs to Apollo GraphOS)',
    href: skillUrl('mesh-v2-publish-apollo-graphos'),
  };
  const publishHiveSkill = {
    label: 'mesh-v2-publish-hive-console (publish subgraphs to Hive Console)',
    href: skillUrl('mesh-v2-publish-hive-console'),
  };
  const hiveExtCompSkill = {
    label: 'mesh-v2-hive-external-composition (deploy Hive external composition)',
    href: skillUrl('mesh-v2-hive-external-composition'),
  };
  const serveRouterSkill = {
    label: 'mesh-v2-serve-apollo-router (serve supergraph on Apollo Router)',
    href: skillUrl('mesh-v2-serve-apollo-router'),
  };
  const serveHiveGatewaySkill = {
    label: 'mesh-v2-serve-hive-gateway (serve supergraph on Hive Gateway)',
    href: skillUrl('mesh-v2-serve-hive-gateway'),
  };

  const parts = route
    .replace(/^\/v2\/?/, '')
    .split('/')
    .filter(Boolean);
  const root = parts[0] || 'index';
  const leaf = parts[parts.length - 1] || 'index';

  let section = 'GraphQL Mesh docs';
  let focus = `GraphQL Mesh reference page: ${pageLabel}.`;
  let specs = [];
  let skills = [];
  let related = [];
  let introParagraph = null;
  let validationLine = null;
  let task =
    taskHint?.trim() ||
    `Use this page (${pageLabel}) as the primary reference to complete the user's GraphQL Mesh task.`;

  if (root === 'index' || route === '/v2') {
    section = 'Introduction';
    focus =
      'GraphQL Mesh overview: GraphQL Federation subgraphs from REST, SQL, gRPC, GraphQL, and more via Generate, Hand-write, or Generate-then-edit.';
    introParagraph = SHARED_INTRO_PARAGRAPH;
    specs = [SPEC_INDEX];
    skills = [directiveSkill];
    related = [
      docLink('/v2/paths/generate', 'Generate'),
      docLink('/v2/paths/hand-write', 'Hand-write'),
      docLink('/v2/paths/generate-then-edit', 'Generate-then-edit'),
      docLink('/v2/ai', 'Agent & AI'),
    ];
    task =
      taskHint?.trim() ||
      `Use this page (${pageLabel}) as the primary reference. Produce GraphQL Mesh subgraph SDL and Compose config appropriate to this topic; prefer selective Hand-write first, or Generate + filter when the upstream spec is large.`;
  } else if (root === 'protocols') {
    section = 'Protocols';
    const protocol = !leaf || leaf === 'index' || parts.length === 1 ? 'overview' : leaf;
    if (protocol === 'overview') {
      specs = [SPEC_INDEX];
      related = [docLink('/v2/directives', 'Directives')];
      focus =
        'Overview of GraphQL Mesh protocol families (HTTP/REST Connect, SQL, Protobuf/gRPC, Thrift, Mongo, Neo4j, GraphQL HTTP) and their transports.';
      task =
        taskHint?.trim() ||
        'Pick the GraphQL Mesh protocol family that matches the upstream and outline the subgraph SDL and transport setup using the matching protocol doc and spec.';
    } else if (PROTOCOL_CONFIG[protocol]) {
      const cfg = PROTOCOL_CONFIG[protocol];
      specs = cfg.specs;
      related = [
        docLink('/v2/protocols', 'Protocols overview'),
        docLink('/v2/directives', 'Directives'),
      ];
      focus = cfg.focus;
      task = taskHint?.trim() || cfg.task;
    } else {
      specs = [SPEC_INDEX, CORE_SPEC];
      related = [
        docLink('/v2/protocols', 'Protocols overview'),
        docLink('/v2/directives', 'Directives'),
      ];
      focus = `GraphQL Mesh ${protocol} protocol subgraph SDL and transport configuration.`;
      task =
        taskHint?.trim() ||
        `Produce selective GraphQL Mesh subgraph SDL for the ${protocol} upstream using this page and the specs above, then validate with mesh-compose.`;
    }
  } else if (root === 'paths') {
    section = 'Build your Subgraph';
    validationLine = VALIDATION_LINE;
    if (leaf === 'generate') {
      related = [
        docLink('/v2/paths/generate-then-edit', 'Generate-then-edit'),
        docLink('/v2/compose', 'Composition'),
      ];
      focus =
        'Generate subgraph SDL from Mesh loaders in mesh.config.ts (OpenAPI, SQL, protobuf, Mongo, Thrift, Neo4j, GraphQL), then filter with transforms or Generate-then-edit.';
      task =
        taskHint?.trim() ||
        'Set up mesh.config.ts Generate for the described source(s), emit subgraph SDL with mesh-compose --subgraph, and outline how to filter down to the required fields.';
    } else if (leaf === 'generate-then-edit') {
      skills = [directiveSkill];
      related = [
        docLink('/v2/paths/hand-write', 'Hand-write'),
        docLink('/v2/compose', 'Composition'),
      ];
      focus =
        'Generate subgraph SDL once, trim/edit the checked-in .graphql file, and switch mesh.config.ts from sourceHandler to schema:.';
      task =
        taskHint?.trim() ||
        'Emit subgraph SDL, trim and edit it to the fields needed, and wire schema: entries in mesh.config.ts.';
    } else {
      specs = [SPEC_INDEX];
      skills = [directiveSkill];
      related = [docLink('/v2/directives', 'Directives'), docLink('/v2/compose', 'Composition')];
      focus =
        'Hand-write committed .graphql subgraph SDL with selective Connect or Mesh protocol directives, then compose with schema: entries.';
      task =
        taskHint?.trim() ||
        'Author selective Mesh subgraph SDL for the described upstreams (use federation/v2.6 for non-Connect Mesh directives with @composeDirective + local definitions; when the SDL uses Connect v0.4, link Federation v2.14.1+ instead) and compose it.';
    }
  } else if (root === 'compose') {
    section = 'Composition';
    validationLine = VALIDATION_LINE;
    related = [
      docLink('/v2/paths/generate', 'Generate'),
      docLink('/v2/paths/hand-write', 'Hand-write'),
    ];
    focus =
      'Mesh Compose (composeConfig in mesh.config.ts): schema: and sourceHandler subgraphs, routingUrl, transforms, and subgraph/supergraph emit.';
    task =
      taskHint?.trim() ||
      'Write composeConfig for the described subgraphs (schema: and/or loaders) and emit the subgraph or supergraph SDL.';
  } else if (root === 'registry') {
    section = 'Publish to a registry';
    specs = [CONNECT_SPEC, FEDERATION_SPEC];
    if (leaf === 'apollo-graphos') {
      skills = [publishGraphosSkill];
      related = [
        docLink('/v2/serve/apollo-router', 'Apollo Router'),
        docLink('/v2/serve/hive-gateway', 'Hive Gateway'),
        docLink('/v2/serve-subgraph', 'Serve Subgraph'),
      ];
      focus =
        'Publish GraphQL Mesh subgraph SDL to Apollo GraphOS with Rover (matching routing URLs for Apollo Router) and serve the composed supergraph.';
      task =
        taskHint?.trim() ||
        'Use the skill mesh-v2-publish-apollo-graphos and publish my Mesh subgraphs to Apollo GraphOS with these inputs: APOLLO_GRAPH_REF, APOLLO_KEY (from env), subgraph names/schema paths, and matching --routing-url values.';
    } else if (leaf === 'external-composition') {
      skills = [hiveExtCompSkill];
      related = [
        docLink('/v2/registry/hive-console', 'Publish to Hive Console'),
        docLink('/v2/serve/hive-gateway', 'Hive Gateway'),
        docLink('/v2/serve/apollo-router', 'Apollo Router'),
      ];
      focus =
        'Deploy and register @graphql-mesh/hive-external-composition (temporary workaround until Hive Console supports Connectors natively; package and Docker image not released yet) for Hive Console external composition.';
      task =
        taskHint?.trim() ||
        'Use the skill mesh-v2-hive-external-composition to deploy @graphql-mesh/hive-external-composition (temporary workaround; package/image not released yet) and register its /compose endpoint in Hive Console with these inputs: target runtime, public HTTPS base URL, and SECRET (from env).';
    } else if (leaf === 'hive-console') {
      skills = [publishHiveSkill];
      related = [
        docLink(
          '/v2/registry/hive-console/external-composition',
          'Hive Console external composition',
        ),
        docLink('/v2/serve/hive-gateway', 'Hive Gateway'),
        docLink('/v2/serve/apollo-router', 'Apollo Router'),
      ];
      focus =
        'Publish GraphQL Mesh subgraph SDL to Hive Console with @graphql-hive/cli (using external composition when Connectors are present) and serve on Hive Gateway or Apollo Router.';
      task =
        taskHint?.trim() ||
        'Use the skill mesh-v2-publish-hive-console to check and publish my Mesh subgraphs to Hive Console with these inputs: HIVE_TARGET, HIVE_TOKEN (from env), target gateway, subgraph names/schema paths, and matching --url values (if Connectors are present, register external composition first with mesh-v2-hive-external-composition).';
    } else {
      related = [
        docLink('/v2/serve/hive-gateway', 'Hive Gateway'),
        docLink('/v2/serve/apollo-router', 'Apollo Router'),
      ];
      focus =
        'Publish GraphQL Mesh subgraph SDL to Apollo GraphOS or Hive Console (with external composition when Hive subgraphs use Connectors) and serve on Hive Gateway or Apollo Router.';
      task =
        taskHint?.trim() ||
        'Pick the matching Publish skill (mesh-v2-publish-apollo-graphos, mesh-v2-publish-hive-console, or mesh-v2-hive-external-composition) and Serve skill (mesh-v2-serve-hive-gateway or mesh-v2-serve-apollo-router) for my registry, gateway, and subgraph kinds.';
    }
  } else if (root === 'serve' || root === 'serve-subgraph') {
    section = 'Serve';
    validationLine = VALIDATION_LINE;
    if (root === 'serve-subgraph') {
      related = [
        docLink('/v2/guides/build-subgraph-schema', 'buildSubgraphSchema'),
        docLink('/v2/serve', 'Serve Supergraph'),
      ];
      focus =
        'Serve a single Mesh subgraph SDL as a Federation subgraph endpoint via hive-gateway subgraph or buildSubgraphSchema.';
      task =
        taskHint?.trim() ||
        'Configure standalone Federation subgraph serving for the described Mesh subgraph SDL (hive-gateway subgraph or a GraphQL server using buildSubgraphSchema). Validate that the process exposes a Federation subgraph endpoint Apollo Router or Hive Gateway can call; do not treat this as serving a supergraph.';
      validationLine =
        'Validate the standalone Federation subgraph endpoint (introspection / _service.sdl), then point Router or Hive Gateway at that URL.';
    } else if (leaf === 'hive-gateway') {
      skills = [serveHiveGatewaySkill];
      related = [
        docLink('/v2/serve', 'Serve Supergraph'),
        docLink('/v2/serve-subgraph', 'Serve Subgraph'),
      ];
      focus =
        'Serve Mesh-composed supergraphs on Hive Gateway (full Mesh transport surface: Connect, SQL, Protobuf, Thrift, Mongo, Neo4j).';
      task =
        taskHint?.trim() ||
        'Use the skill mesh-v2-serve-hive-gateway to set up Hive Gateway with these inputs: supergraph source (local file, Hive CDN, or Apollo GraphOS), runtime target (node-cli or serverless-bundled), required Mesh transports, and registry env vars.';
    } else if (leaf === 'apollo-router') {
      specs = [CONNECT_SPEC];
      skills = [serveRouterSkill];
      related = [
        docLink('/v2/serve', 'Serve Supergraph'),
        docLink('/v2/serve-subgraph', 'Serve Subgraph'),
      ];
      focus =
        'Serve Connect-compatible Mesh supergraphs on Apollo Router; run non-Connect Mesh protocols as Serve Subgraph peers behind Router.';
      task =
        taskHint?.trim() ||
        'Use the skill mesh-v2-serve-apollo-router to set up Apollo Router with these inputs: supergraph source (GraphOS, Hive Console, or local file), listen address, subgraph kinds and live URLs, and registry env vars.';
    } else {
      related = [
        docLink('/v2/serve/hive-gateway', 'Hive Gateway'),
        docLink('/v2/serve/apollo-router', 'Apollo Router'),
      ];
      focus =
        'Serving Mesh Compose output on Hive Gateway (full Mesh transport surface) or Apollo Router (Connect-compatible supergraphs).';
      task =
        taskHint?.trim() ||
        'Use mesh-v2-serve-hive-gateway or mesh-v2-serve-apollo-router depending on the directives in my composed SDL.';
    }
  } else if (root === 'guides' && (parts[1] === 'migration' || leaf === 'migration')) {
    section = 'Migration';
    skills = [migrationSkill];
    if (leaf === 'from-stitching') {
      specs = [FEDERATION_SPEC, CORE_SPEC];
      related = [
        docLink('/v2/guides/migration', 'Migration hub'),
        docLink('/v2/directives', 'Directives'),
      ];
      focus =
        'Cut over from programmatic stitchSchemas / legacy Mesh stitching to Federation subgraph SDL (@key, @lookup, or Mesh @merge for list/batch).';
      task =
        taskHint?.trim() ||
        'Migrate the described Schema Stitching setup to Mesh v2 Federation subgraph SDL using the migration skill and specs above.';
    } else if (leaf === 'from-v0-v1') {
      related = [docLink('/v2/guides/migration', 'Migration hub')];
      focus =
        'Cut over from Mesh v0 (.meshrc) or Mesh v1 into Mesh v2 mesh.config.ts and owned subgraph SDL.';
      task =
        taskHint?.trim() ||
        'Migrate the described Mesh v0/v1 project to Mesh v2 using the migration skill.';
    } else {
      related = [
        docLink('/v2/guides/migration/from-v0-v1', 'From Mesh v0 / v1'),
        docLink('/v2/guides/migration/from-stitching', 'From Schema Stitching'),
      ];
      focus = 'Cut over from Mesh v0/v1 or Schema Stitching into Mesh v2 subgraph SDL.';
      task =
        taskHint?.trim() ||
        'Plan and execute the Mesh v2 migration using the migration skill and the matching cutover guide.';
    }
  } else if (
    root === 'ai' ||
    (root === 'guides' &&
      (leaf === 'agent-flow' || leaf === 'agent-skills' || leaf === 'ai-assisted-authoring'))
  ) {
    section = 'Agent & AI';
    if (leaf === 'agent-flow' || route.endsWith('/agent-flow')) {
      specs = [SPEC_INDEX];
      skills = [directiveSkill];
      related = [
        docLink('/v2/paths/hand-write', 'Hand-write'),
        docLink('/v2/ai/agent-skills', 'Agent skills'),
      ];
      focus =
        'Multi-protocol agent assembly: turn upstream specs (OpenAPI, SQL, gRPC/Protobuf, GraphQL) and a field list into one GraphQL Mesh supergraph.';
      task =
        taskHint?.trim() ||
        'Given the attached upstream specs and field list, assemble one GraphQL Mesh supergraph with selective Hand-write SDL (or Generate + filter for large specs), and validate with mesh-compose.';
    } else if (leaf === 'agent-skills' || route.endsWith('/agent-skills')) {
      skills = [directiveSkill, migrationSkill];
      related = [docLink('/v2/ai', 'Agent & AI hub')];
      focus =
        'Install and use GraphQL Mesh Agent Skills (SKILL.md); llms.txt is only the site index.';
      task =
        taskHint?.trim() ||
        'Choose from the published GraphQL Mesh skills catalog (including selective-expose, migration, publish, and serve skills) and install or follow the skills that match this project.';
    } else if (leaf === 'ai-assisted-authoring' || route.endsWith('/ai-assisted-authoring')) {
      skills = [directiveSkill];
      related = [
        docLink('/v2/paths/hand-write', 'Hand-write'),
        docLink('/v2/directives', 'Directives'),
      ];
      focus =
        'AI-assisted Hand-write: same committed .graphql contract as humans; validate composition.';
      task =
        taskHint?.trim() ||
        'Draft or refine Mesh subgraph SDL for the described upstreams using the Hand-write contract; validate with mesh-compose.';
    } else if (leaf === 'copy-prompt' || route.endsWith('/copy-prompt')) {
      related = [
        docLink('/v2/ai', 'Agent & AI hub'),
        docLink('/v2/ai/agent-skills', 'Agent skills'),
      ];
      focus = 'Per-page Copy prompt for agent: prompts are scoped to the current docs route.';
      task =
        taskHint?.trim() ||
        'Explain or extend page-scoped agent prompts for GraphQL Mesh docs; keep prompts tied to the page, its specs, and its task.';
    } else {
      skills = [directiveSkill, migrationSkill];
      related = [
        docLink('/v2/ai/agent-skills', 'Agent skills'),
        docLink('/v2/ai/agent-flow', 'Agent flow'),
        docLink('/v2/ai/copy-prompt', 'Copy prompt'),
      ];
      focus =
        'Agent & AI hub for GraphQL Mesh: skills, agent flow, copy prompt, AI-assisted authoring.';
    }
  } else if (root === 'directives') {
    section = 'Directives';
    specs = [SPEC_INDEX, CONNECT_SPEC, FEDERATION_SPEC];
    related = [
      docLink('/v2/guides/selection-mapping', 'Selection mapping'),
      docLink('/v2/guides/interpolation', 'Variables and methods'),
      docLink('/v2/protocols', 'Protocols overview'),
    ];
    focus = 'Mesh, HTTP/REST Connectors, and Federation directive reference for subgraph SDL.';
    task =
      taskHint?.trim() ||
      'Use the directives on this page and the specs above to author or fix Mesh subgraph SDL for the described fields.';
  } else if (root === 'examples') {
    section = 'Examples';
    const exampleSlug = parts.slice(1).join('/');
    if (!exampleSlug) {
      related = [
        docLink('/v2/examples/music-store', 'Music Store Example'),
        docLink('/v2/examples/community-connectors', 'Community Connectors'),
      ];
      focus =
        'GraphQL Mesh worked examples across SQL, HTTP/REST Connect, gRPC/Protobuf, and GraphQL.';
      task =
        taskHint?.trim() ||
        'Pick the closest GraphQL Mesh example and adapt its subgraph SDL and Compose config to the described sources.';
    } else {
      related = [docLink('/v2/examples', 'Examples')];
      if (exampleSlug.includes('recommendations-grpc')) {
        specs = [MESH_FAMILY_SPECS.protobuf, CORE_SPEC];
      } else if (
        exampleSlug.includes('community-connectors') ||
        exampleSlug.includes('reviews-fets') ||
        exampleSlug.includes('fhir') ||
        exampleSlug.includes('microsoft-graph')
      ) {
        specs = [CONNECT_SPEC];
      }
      focus = `Example walkthrough (${exampleSlug}): mirror the subgraph SDL and Compose structure selectively.`;
      task =
        taskHint?.trim() ||
        `Adapt the ${exampleSlug} example to the user's sources, exposing only the fields they need.`;
    }
  } else if (root === 'transforms') {
    section = 'Transform Subgraph';
    if (leaf === 'automatic') {
      related = [
        docLink('/v2/transforms', 'Transform Subgraph'),
        docLink('/v2/compose', 'Composition'),
      ];
      focus = 'Automatic Compose transforms (rename, filter, prune, federation) in mesh.config.ts.';
      task =
        taskHint?.trim() ||
        'Configure Compose transforms in mesh.config.ts to reshape or filter the subgraph SDL.';
    } else if (leaf === 'by-hand') {
      related = [
        docLink('/v2/transforms', 'Transform Subgraph'),
        docLink('/v2/paths/generate-then-edit', 'Generate-then-edit'),
      ];
      focus = 'Manual SDL edits: reshape names, binders, and keys directly in committed .graphql.';
      task =
        taskHint?.trim() ||
        'Apply the requested schema edits directly in the subgraph .graphql file, keeping binders and @key directives consistent.';
    } else {
      related = [
        docLink('/v2/transforms/automatic', 'Automatic transforms'),
        docLink('/v2/transforms/by-hand', 'Manual edits'),
      ];
      focus = 'Reshape subgraph SDL via Automatic Compose transforms or Manual .graphql edits.';
      task =
        taskHint?.trim() ||
        'Choose between automatic Compose transforms and manual SDL edits for the described schema changes.';
    }
  } else if (root === 'guides') {
    section = 'Guides';
    if (parts[1] === 'subscriptions') {
      specs = [MESH_FAMILY_SPECS.pubsub];
      related = [docLink('/v2/directives', 'Directives')];
      if (leaf === 'pubsub-engines') {
        focus =
          'Shared pubsub engines (memory, Redis, NATS, JetStream) and matching prefixes across Hive Gateway or subgraph replicas.';
        task =
          taskHint?.trim() ||
          'Select a shared pubsub engine and configure the same broker and topic prefix on every participating Hive Gateway or subgraph process.';
      } else {
        focus =
          'Event-driven subscriptions and webhooks with @pubsubOperation / @pubsubPublish on Hive Gateway.';
        task =
          taskHint?.trim() ||
          'Author GraphQL Mesh subscription/webhook SDL using the PubSub spec above and configure Hive Gateway pubsub/webhooks.';
      }
    } else if (leaf === 'auth') {
      specs = [MESH_FAMILY_SPECS.auth, APOLLO_FEDERATION_AUTH_SPEC, FEDERATION_SPEC];
      related = [docLink('/v2/directives', 'Directives')];
      focus =
        'Gateway auth directives (@authenticated, @requiresScopes, @policy, and Mesh @skipAuth).';
      task =
        taskHint?.trim() ||
        'Annotate the subgraph SDL with Apollo Federation auth directives (@authenticated, @requiresScopes, @policy) and Mesh @skipAuth per the auth specs above (use the Federation draft link only for entity lookup).';
    } else if (leaf === 'response-caching') {
      specs = [MESH_FAMILY_SPECS.cache];
      related = [docLink('/v2/directives', 'Directives')];
      focus =
        'Response caching on Hive Gateway with @cacheControl TTL and scope hints on subgraph SDL.';
      task =
        taskHint?.trim() ||
        'Add @cacheControl directives per the spec above (including @composeDirective and local directive definition) and enable responseCaching on Hive Gateway.';
    } else if (leaf === 'rate-limit') {
      specs = [MESH_FAMILY_SPECS['rate-limit']];
      related = [docLink('/v2/directives', 'Directives')];
      focus = 'Field-level rate limiting with @rateLimit on subgraph SDL and Hive Gateway.';
      task =
        taskHint?.trim() ||
        'Add @rateLimit directives per the spec above (including @composeDirective and local directive definition) and enable rate limiting on Hive Gateway.';
    } else if (leaf === 'entities-across-subgraphs') {
      specs = [FEDERATION_SPEC, CORE_SPEC];
      related = [docLink('/v2/directives', 'Directives')];
      focus =
        'Federation entity resolution (@key, @lookup, @is, @internal) and Mesh @merge for list/batch hops.';
      task =
        taskHint?.trim() ||
        'Wire entity resolution across the described subgraphs using Federation directives (or Mesh @merge for list/batch hops).';
    } else if (leaf === 'build-subgraph-schema') {
      related = [docLink('/v2/serve-subgraph', 'Serve Subgraph')];
      focus =
        'Execute Mesh subgraph SDL inside your own GraphQL server (Yoga, ...) with buildSubgraphSchema from @graphql-mesh/subgraph.';
      task =
        taskHint?.trim() ||
        'Wire buildSubgraphSchema from @graphql-mesh/subgraph for the described subgraph SDL and custom resolvers.';
    } else if (leaf === 'interpolation') {
      related = [
        docLink('/v2/guides/selection-mapping', 'Selection mapping'),
        docLink('/v2/directives', 'Directives'),
      ];
      focus =
        'Shared Mesh $ variables and -> methods across string interpolation, JSONSelection, @resolveTo, and Connect templates (JSONSelection ?? / ?! / ->match fallbacks).';
      task =
        taskHint?.trim() ||
        'Choose the correct $ binders and -> methods for the described Mesh mapping; use ?? / ?! / ->match for JSONSelection fallbacks.';
    } else if (leaf === 'selection-mapping') {
      related = [
        docLink('/v2/guides/interpolation', 'Variables and methods'),
        docLink('/v2/directives', 'Directives'),
      ];
      focus =
        'How selection and args map GraphQL fields to HTTP, SQL, Mongo, and RPC payloads in Mesh SDL.';
      task =
        taskHint?.trim() ||
        'Trace $args / $this binders and selection maps for the described Mesh protocol fields.';
    } else {
      related = [docLink('/v2/directives', 'Directives')];
      focus = `GraphQL Mesh guide: ${pageLabel}.`;
    }
  } else if (root === 'concepts') {
    section = 'Concepts';
    if (leaf === 'connectors') {
      specs = [CONNECT_SPEC];
    } else if (leaf === 'federation') {
      specs = [FEDERATION_SPEC, CORE_SPEC];
    }
    related = leaf === 'index' ? [] : [docLink('/v2/concepts', 'Concepts overview')];
    focus = `GraphQL Mesh concept: ${pageLabel}.`;
  } else if (root === 'architecture') {
    section = 'Architecture';
    related = [docLink('/v2/compose', 'Composition'), docLink('/v2/serve', 'Serve Supergraph')];
    focus =
      'GraphQL Mesh architecture: sources, loaders/authored SDL, Composition, optional registry, and gateway transports.';
  } else if (root === 'faq') {
    section = 'FAQ';
    related = [docLink('/v2', 'Introduction')];
    focus =
      'GraphQL Mesh FAQ: gateway choice, Serve Subgraph vs Serve Supergraph, transforms, migration.';
  }

  // Deduplicate related links against this page's .md twin so this page is always #1 alone.
  const dedupedRelated = [];
  const seenHrefs = new Set([pageMd]);
  for (const ref of related) {
    if (!seenHrefs.has(ref.href)) {
      seenHrefs.add(ref.href);
      dedupedRelated.push(ref);
    }
  }

  return {
    pageLabel,
    pageMd,
    section,
    focus,
    introParagraph,
    specs,
    skills,
    related: dedupedRelated.slice(0, 5),
    task,
    validationLine,
  };
}

/**
 * Format the page-scoped agent prompt text.
 * Every page lists its own .md twin first and llms.txt last.
 */
export function buildPrompt(route, title, taskHint, resolveUrl = defaultResolveUrl) {
  const ctx = buildPagePromptContext(route, title, taskHint, resolveUrl);
  const readItems = [
    `This page (${ctx.pageLabel}): ${ctx.pageMd}`,
    ...ctx.specs.map(s => `Spec -- ${s.label}: ${s.href}`),
    ...ctx.skills.map(s => `Skill -- ${s.label}: ${s.href}`),
    ...ctx.related.map(r => `${r.label}: ${r.href}`),
    `Site index for LLMs: ${resolveUrl('/llms.txt')}`,
  ];

  const lines = [
    'You are working with GraphQL Mesh.',
    '',
    `Current docs page: ${ctx.pageLabel}`,
    `Path: ${route}`,
    `Section: ${ctx.section}`,
    `Markdown twin: ${ctx.pageMd}`,
    '',
    `Page focus: ${ctx.focus}`,
  ];

  if (ctx.introParagraph) {
    lines.push('', ctx.introParagraph);
  }

  lines.push(
    '',
    'Read these:',
    ...readItems.map((item, i) => `${i + 1}. ${item}`),
    '',
    `Task: ${ctx.task}`,
  );

  if (ctx.validationLine) {
    lines.push('', ctx.validationLine);
  }

  return lines.join('\n');
}

/**
 * Resolve the toolbar "Skills" link destination for a given docs route:
 * when the page context targets a single skill (for example migration pages ->
 * mesh-v2-migration, or directive-first pages -> mesh-v2-directive-first), link
 * directly to that SKILL.md; otherwise link to the skills hub at /v2/ai/agent-skills.
 */
export function getToolbarSkillHref(route) {
  const ctx = buildPagePromptContext(route);
  if (ctx.skills.length === 1) {
    return ctx.skills[0].href;
  }
  return '/v2/ai/agent-skills';
}
