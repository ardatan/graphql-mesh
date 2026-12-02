'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { addBasePath } from 'next/dist/client/add-base-path';
import {
  buildPagePromptContext as buildContext,
  buildPrompt as formatPrompt,
  type PagePromptContext,
} from './v2-copy-agent-prompt-builder.mjs';

type Props = {
  /** Docs route without basePath, e.g. `/v2/paths/hand-write`. */
  route: string;
  /** Optional short page title for the prompt. */
  title?: string;
  /** Optional task hint overrides the page-derived default. */
  taskHint?: string;
};

function resolveDocsUrl(pathWithoutBase: string): string {
  const pathWithBase = addBasePath(pathWithoutBase);
  if (typeof window === 'undefined') return pathWithBase;
  return `${window.location.origin}${pathWithBase}`;
}

export function buildPagePromptContext(
  route: string,
  title: string | undefined,
  taskHint: string | undefined,
): PagePromptContext {
  return buildContext(route, title, taskHint, resolveDocsUrl);
}

export function buildPrompt(
  route: string,
  title: string | undefined,
  taskHint: string | undefined,
): string {
  return formatPrompt(route, title, taskHint, resolveDocsUrl);
}

/**
 * Per-page "Copy prompt for agent" control for Mesh v2 docs.
 * Prompt text is scoped to the current route (path, title, specs, skills, task).
 */
export function V2CopyAgentPrompt({ route, title, taskHint }: Props) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearResetTimer, [clearResetTimer]);

  const onCopy = useCallback(async () => {
    const text = buildPrompt(route, title, taskHint);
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
    clearResetTimer();
    if (ok) {
      setFallbackText(null);
      setStatus('copied');
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        setStatus('idle');
      }, 2000);
    } else {
      setFallbackText(text);
      setStatus('failed');
    }
  }, [clearResetTimer, route, title, taskHint]);

  const label =
    status === 'copied' ? 'Copied' : status === 'failed' ? 'Copy failed' : 'Copy prompt for agent';

  return (
    <div className="not-prose mb-6 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900/40">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-neutral-600 dark:text-neutral-300">For agents:</span>
        <button
          type="button"
          onClick={onCopy}
          className="hive-focus rounded-md border border-neutral-300 bg-white px-2.5 py-1 font-medium text-neutral-900 hover:bg-neutral-100 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700"
        >
          {label}
        </button>
        {status === 'failed' ? (
          <span className="text-red-600 dark:text-red-400" role="status">
            Clipboard blocked. Select and copy the prompt below.
          </span>
        ) : null}
        <a
          href={addBasePath('/v2/ai/copy-prompt')}
          className="hive-focus text-primary underline-offset-2 hover:underline"
        >
          Per-page prompts
        </a>
        <span className="text-neutral-400">·</span>
        <a
          href={addBasePath('/skills/mesh-v2-directive-first/SKILL.md')}
          className="hive-focus text-neutral-600 underline-offset-2 hover:underline dark:text-neutral-400"
        >
          Skills
        </a>
        <span className="text-neutral-400">·</span>
        <a
          href={addBasePath('/llms.txt')}
          className="hive-focus text-neutral-600 underline-offset-2 hover:underline dark:text-neutral-400"
        >
          llms.txt
        </a>
      </div>
      {fallbackText ? (
        <div className="mt-2">
          <textarea
            readOnly
            aria-label="Agent prompt for this page"
            value={fallbackText}
            rows={8}
            onFocus={e => e.currentTarget.select()}
            className="w-full rounded-md border border-neutral-300 bg-white p-2 font-mono text-xs text-neutral-900 dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100"
          />
        </div>
      ) : null}
    </div>
  );
}
