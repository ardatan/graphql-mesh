export interface PromptLinkRef {
  label: string;
  href: string;
}

export interface PagePromptOptions {
  route: string;
  title?: string;
  taskHint?: string;
  origin?: string;
  basePath?: string;
}

export interface PagePromptContext {
  route: string;
  pageLabel: string;
  pageMd: string;
  llms: string;
  section: string;
  focus: string;
  skills: PromptLinkRef[];
  related: PromptLinkRef[];
  task: string;
}

export declare const AGENT_TASK_HINTS: Record<string, string>;
export declare function mdTwinPath(route: string): string;
export declare function buildPagePromptContext(options: PagePromptOptions): PagePromptContext;
export declare function buildAgentPrompt(options: PagePromptOptions): string;
