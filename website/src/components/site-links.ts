export const CONTACT_EMAIL = 'ardatanrikulu@gmail.com';
export const CONTACT_HREF = `mailto:${CONTACT_EMAIL}`;
export const SPONSOR_SECTION_ID = 'sponsor';

export const SOCIAL_LINKS = [
  { id: 'github', label: 'GitHub', href: 'https://github.com/ardatan' },
  { id: 'x', label: 'X', href: 'https://x.com/ardatanrikulu' },
  { id: 'linkedin', label: 'LinkedIn', href: 'https://www.linkedin.com/in/ardatan/' },
  { id: 'discord', label: 'Discord', href: 'https://discord.gg/jJYhCs6ju' },
  {
    id: 'youtube',
    label: 'YouTube',
    href: 'https://www.youtube.com/results?search_query=graphql+mesh',
  },
] as const;

export const LEGAL_LINKS = [
  {
    label: 'Privacy Policy',
    href: 'https://the-guild.dev/graphql/hive/privacy-policy.pdf',
  },
  {
    label: 'Terms of Use',
    href: 'https://the-guild.dev/graphql/hive/terms-of-use.pdf',
  },
] as const;
