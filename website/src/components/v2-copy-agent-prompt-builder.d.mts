export type LinkRef = {
  label: string;
  href: string;
};

export type PagePromptContext = {
  pageLabel: string;
  pageMd: string;
  section: string;
  focus: string;
  introParagraph: string | null;
  specs: LinkRef[];
  skills: LinkRef[];
  related: LinkRef[];
  task: string;
  validationLine: string | null;
};

export type UrlResolver = (pathWithoutBase: string) => string;

export function buildPagePromptContext(
  route: string,
  title?: string,
  taskHint?: string,
  resolveUrl?: UrlResolver,
): PagePromptContext;

export function buildPrompt(
  route: string,
  title?: string,
  taskHint?: string,
  resolveUrl?: UrlResolver,
): string;

export function getToolbarSkillHref(route: string): string;
