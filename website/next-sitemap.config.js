/** @type {import('next-sitemap').IConfig} */
export default {
  siteUrl: process.env.SITE_URL || 'https://graphql-mesh.dev',
  generateIndexSitemap: false,
  exclude: ['*/_meta'],
  output: 'export',
};
