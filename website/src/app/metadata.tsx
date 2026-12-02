import { PRODUCTS } from '@theguild/components/products';
import { getDefaultMetadata } from '@theguild/components/server';

export const websiteName = 'GraphQL Mesh';
export const websiteDescription = PRODUCTS.MESH.title;

export const rootMetadata = getDefaultMetadata({
  description: websiteDescription,
  websiteName,
  productName: 'MESH',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    images: [
      {
        url: '/og-image.png',
        width: 1200,
        height: 630,
        alt: 'GraphQL Mesh -- Federate any API into a GraphQL Supergraph',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    images: ['/og-image.png'],
  },
});
