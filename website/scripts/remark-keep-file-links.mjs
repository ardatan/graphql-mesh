import { visit } from 'unist-util-visit';

const ABSOLUTE_PATH_FILE_RE = /^\/(?!\/)[^?#]*\.mdx?(?=[?#]|$)/;

/**
 * Nextra runs a built-in remark plugin that strips `.md` and `.mdx` from every non-external
 * Markdown link, so links to static files such as `/skills/<name>/SKILL.md` lose their suffix and
 * point at a missing route. This plugin runs before it (user remark plugins come first) and pins
 * the original href through `data.hProperties`, which the Markdown-to-HTML step applies after
 * `node.url` was rewritten. Relative links such as `./page.md` still get Nextra's page rewrite.
 */
export function remarkKeepFileLinks() {
  return tree => {
    visit(tree, 'link', node => {
      if (typeof node.url !== 'string' || !ABSOLUTE_PATH_FILE_RE.test(node.url)) {
        return;
      }
      node.data = {
        ...node.data,
        hProperties: { ...node.data?.hProperties, href: node.url },
      };
    });
  };
}
