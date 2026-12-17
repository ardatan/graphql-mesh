import type { Metadata } from 'next';
import { permanentRedirect } from 'next/navigation';

export const metadata: Metadata = {
  // String title only — Nextra pageMap cannot render `{ absolute }` title objects.
  title: 'Changelogs',
  description: 'Package changelogs for GraphQL Mesh and related packages.',
  robots: { index: false, follow: true },
};

/** Entry alias matching the old Guild Mesh `/changelogs` redirect. */
export default function ChangelogsIndexPage() {
  permanentRedirect('/changelogs/compose-cli');
}
