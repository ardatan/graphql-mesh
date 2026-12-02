import { visit } from 'unist-util-visit';
import { normalizeBasePath, withBasePath } from './site-url.mjs';

/**
 * Remark plugin that adapts existing Mesh MDX code fence metadata for Starlight Expressive Code:
 * - Converts `filename="..."` to `title="..."`
 * - Removes Nextra-only `npm2yarn` token cleanly (keeps shell syntax highlighting)
 */
export function remarkNormalizeCodeMeta() {
  return tree => {
    visit(tree, 'code', node => {
      if (!node.meta) return;
      let meta = node.meta;
      meta = meta.replace(/\bfilename=(["'][^"']+["'])/g, 'title=$1');
      meta = meta.replace(/(?:^|\s)npm2yarn(?=\s|$)/g, ' ').trim();
      node.meta = meta || null;
    });
  };
}

/**
 * Rehype plugin that prepends the configured Astro base path to root-relative
 * links (`<a href="/...">`) and images (`<img src="/...">`) in rendered Markdown/MDX.
 */
export function rehypeBasePath(options = {}) {
  const basePath = normalizeBasePath(options.basePath || '');
  return tree => {
    if (!basePath) return;
    visit(tree, 'element', node => {
      if (!node.properties) return;
      if (node.tagName === 'a' && typeof node.properties.href === 'string') {
        node.properties.href = withBasePath(node.properties.href, basePath);
      } else if (node.tagName === 'img' && typeof node.properties.src === 'string') {
        node.properties.src = withBasePath(node.properties.src, basePath);
      }
    });
  };
}
