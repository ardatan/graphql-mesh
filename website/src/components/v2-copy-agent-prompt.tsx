import { useCallback, useState } from 'react';
import { buildAgentPrompt } from '../lib/agent-prompt.mjs';
import { SPECS_LLMS_URL, withBasePath } from '../lib/site-url.mjs';

type Props = {
  /** Docs route without basePath, e.g. `/v2/examples/music-store`. */
  route: string;
  /** Optional short page title for the prompt. */
  title?: string;
  /** Optional task hint overrides the page-derived default. */
  taskHint?: string;
};

/**
 * Per-page "Copy prompt for agent" control for Mesh v2 docs.
 * Builds base-path-aware absolute URLs matching the host serving the page.
 */
export function V2CopyAgentPrompt({ route, title, taskHint }: Props) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const baseUrl = import.meta.env.BASE_URL;

  const onCopy = useCallback(async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const text = buildAgentPrompt({
      route,
      title,
      taskHint,
      origin,
      basePath: baseUrl,
    });

    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement('textarea');
      try {
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      } finally {
        if (ta.parentNode) {
          ta.parentNode.removeChild(ta);
        }
      }
    }

    if (ok) {
      setFallbackText(null);
      setStatus('copied');
      window.setTimeout(() => setStatus('idle'), 2000);
    } else {
      setFallbackText(text);
      setStatus('failed');
    }
  }, [baseUrl, route, title, taskHint]);

  const label =
    status === 'copied' ? 'Copied' : status === 'failed' ? 'Copy failed' : 'Copy prompt for agent';

  const mdHref = withBasePath(route === '/v2' ? '/v2.md' : `${route}.md`, baseUrl);
  const skillHref = withBasePath('/skills/mesh-v2-directive-first/SKILL.md', baseUrl);
  const migrationSkillHref = withBasePath('/skills/mesh-v2-migration/SKILL.md', baseUrl);
  const llmsHref = withBasePath('/llms.txt', baseUrl);

  return (
    <div className="mesh-agent-bar not-content" data-agent-prompt-route={route}>
      <div className="mesh-agent-bar-row">
        <span className="mesh-agent-label">For agents:</span>
        <button type="button" onClick={onCopy} className="mesh-agent-button">
          {label}
        </button>
        {status === 'failed' ? (
          <span className="mesh-agent-error" role="status">
            Clipboard blocked. Select and copy the prompt below.
          </span>
        ) : null}
        <span className="mesh-agent-links">
          <a href={mdHref}>Markdown</a>
          <span aria-hidden="true">/</span>
          <a href={skillHref}>Directive skill</a>
          <span aria-hidden="true">/</span>
          <a href={migrationSkillHref}>Migration skill</a>
          <span aria-hidden="true">/</span>
          <a href={llmsHref}>llms.txt</a>
          <span aria-hidden="true">/</span>
          <a href={SPECS_LLMS_URL} target="_blank" rel="noopener noreferrer">
            Specs llms.txt
          </a>
        </span>
      </div>
      {fallbackText ? (
        <div className="mesh-agent-fallback">
          <textarea
            readOnly
            aria-label="Agent prompt for this page"
            value={fallbackText}
            rows={10}
            onFocus={e => e.currentTarget.select()}
            className="mesh-agent-textarea"
          />
        </div>
      ) : null}
    </div>
  );
}
