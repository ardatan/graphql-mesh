/** @type {import('next-sitemap').IConfig} */
export default {
  siteUrl: process.env.SITE_URL || 'https://graphql-mesh.dev',
  generateIndexSitemap: false,
  generateRobotsTxt: true,
  outDir: 'out',
  exclude: [
    '*/_meta',
    '/codesandbox-iframe',
    '/codesandbox-iframe.html',
  ],
  output: 'export',
  robotsTxtOptions: {
    policies: [{ userAgent: '*', allow: '/' }],
  },
};
