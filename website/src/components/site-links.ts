export const CONTACT_EMAIL = 'ardatanrikulu@gmail.com';
export const CONTACT_HREF = `mailto:${CONTACT_EMAIL}`;
export const HELP_SECTION_ID = 'need-help';
export const HELP_SECTION_HREF = `#${HELP_SECTION_ID}`;
export const SPONSOR_SECTION_ID = 'sponsor';
export const SPONSOR_HREF = 'https://github.com/sponsors/ardatan';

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
