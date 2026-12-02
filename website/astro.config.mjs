import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import { rehypeBasePath, remarkNormalizeCodeMeta } from './src/lib/markdown-plugins.mjs';
import {
  LEGACY_GUILD_BASE,
  resolveSiteConfig,
  SPECS_LLMS_URL,
  SPECS_ORIGIN,
} from './src/lib/site-url.mjs';

const { origin, basePath, astroBase } = resolveSiteConfig(process.env);

export default defineConfig({
  site: origin,
  base: astroBase,
  outDir: './out',
  trailingSlash: 'never',
  markdown: {
    processor: unified({
      remarkPlugins: [remarkNormalizeCodeMeta],
      rehypePlugins: [[rehypeBasePath, { basePath }]],
    }),
  },
  integrations: [
    starlight({
      title: 'GraphQL Mesh',
      description:
        'Federate any API into a GraphQL Supergraph. Build Federated GraphQL subgraphs, compose, and run with any Federation Gateway and Router.',
      favicon: '/favicon.svg',
      logo: {
        src: './src/assets/mesh-logo.svg',
        alt: 'GraphQL Mesh',
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/ardatan/graphql-mesh',
        },
      ],
      editLink: {
        baseUrl: 'https://github.com/ardatan/graphql-mesh/edit/master/website/',
      },
      routeMiddleware: './src/route-data.ts',
      customCss: ['./src/styles/custom.css'],
      components: {
        MarkdownContent: './src/components/starlight/MarkdownContent.astro',
      },
      sidebar: [
        {
          label: 'Mesh v2',
          items: [
            { label: 'Introduction', link: '/v2' },
            {
              label: 'Music Store Example',
              items: [
                { label: 'Overview', link: '/v2/examples/music-store' },
                { label: 'Reviews with feTS', link: '/v2/examples/music-store/reviews-fets' },
                {
                  label: 'Recommendations gRPC',
                  link: '/v2/examples/music-store/recommendations-grpc',
                },
              ],
            },
            {
              label: 'Migration',
              items: [
                { label: 'Overview', link: '/v2/guides/migration' },
                { label: 'From Mesh v0 / v1', link: '/v2/guides/migration/from-v0-v1' },
              ],
            },
          ],
        },
        {
          label: 'Directive Specs',
          items: [
            {
              label: 'specs.graphql-mesh.dev',
              link: `${SPECS_ORIGIN}/`,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
            {
              label: 'Specs llms.txt',
              link: SPECS_LLMS_URL,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
            {
              label: 'Core (@transport, @merge)',
              link: `${SPECS_ORIGIN}/core/v0.1`,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
            {
              label: 'SQL (@sql)',
              link: `${SPECS_ORIGIN}/sql/v0.1`,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
            {
              label: 'Protobuf / gRPC (@protobuf__rpc)',
              link: `${SPECS_ORIGIN}/protobuf/v0.1`,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
          ],
        },
        {
          label: 'Agent Resources',
          items: [
            { label: 'llms.txt', link: '/llms.txt' },
            {
              label: 'Skill: mesh-v2-directive-first',
              link: '/skills/mesh-v2-directive-first/SKILL.md',
            },
            {
              label: 'Skill: mesh-v2-migration',
              link: '/skills/mesh-v2-migration/SKILL.md',
            },
          ],
        },
        {
          label: 'Previous Versions',
          items: [
            {
              label: 'Mesh v1 docs',
              link: `${LEGACY_GUILD_BASE}/v1`,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
            {
              label: 'Mesh v0 docs',
              link: `${LEGACY_GUILD_BASE}/docs`,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
          ],
        },
      ],
    }),
    react(),
    sitemap(),
  ],
});
