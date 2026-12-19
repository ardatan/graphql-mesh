import { PRODUCTS } from '@theguild/components/products';
import { getDefaultMetadata } from '@theguild/components/server';

export const websiteName = 'GraphQL Mesh';
export const websiteDescription = PRODUCTS.MESH.title;

// Always the production URL, also for PR previews, so shared links never depend on a preview host.
export const ogImageUrl = 'https://graphql-mesh.dev/graphql-mesh-og.png';

const canonicalOrigin = process.env.SITE_URL || 'https://graphql-mesh.dev';

export const rootMetadata = getDefaultMetadata({
  description: websiteDescription,
  websiteName,
  productName: 'MESH',
  // Prefer graphql-mesh.dev even if a local build omits SITE_URL.
  metadataBase: new URL(canonicalOrigin),
  icons: {
    icon: [
      {
        url: '/favicon.svg',
        type: 'image/svg+xml',
        sizes: 'any',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/favicon-dark.svg',
        type: 'image/svg+xml',
        sizes: 'any',
        media: '(prefers-color-scheme: dark)',
      },
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48', media: '(prefers-color-scheme: light)' },
      {
        url: '/favicon-16.png',
        sizes: '16x16',
        type: 'image/png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/favicon-32.png',
        sizes: '32x32',
        type: 'image/png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/favicon-48.png',
        sizes: '48x48',
        type: 'image/png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/favicon-64.png',
        sizes: '64x64',
        type: 'image/png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/favicon-dark-32.png',
        sizes: '32x32',
        type: 'image/png',
        media: '(prefers-color-scheme: dark)',
      },
      {
        url: '/mark-192.png',
        sizes: '192x192',
        type: 'image/png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/mark-512.png',
        sizes: '512x512',
        type: 'image/png',
        media: '(prefers-color-scheme: light)',
      },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    images: [
      {
        url: ogImageUrl,
        width: 1200,
        height: 630,
        alt: 'GraphQL Mesh -- Federate any API into a GraphQL Supergraph',
      },
    ],
  },
  twitter: {
    site: '@ardatanrikulu',
    creator: '@ardatanrikulu',
    card: 'summary_large_image',
    images: [ogImageUrl],
  },
});
