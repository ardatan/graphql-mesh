'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Anchor } from '@theguild/components';
import { cn } from '@theguild/components/cn';
import { buildPrompt, getToolbarSkillHref } from './v2-copy-agent-prompt-builder.mjs';

const TASK_HINTS: Record<string, string> = {
  '/v2/ai/agent-flow':
    'Given OpenAPI and/or SQL and/or gRPC/proto and/or .graphql inputs plus a field list, assemble one GraphQL Mesh supergraph with selective Hand-write SDL (or Generate + filter for large specs), and validate with mesh-compose.',
  '/v2/ai/agent-skills':
    'Choose from the published GraphQL Mesh skills catalog (including selective-expose, migration, publish, and serve skills) and install or follow the skills that match this project.',
  '/v2/ai/copy-prompt':
    'Use or extend page-scoped agent prompts (path, title, section skills/task) for GraphQL Mesh docs.',
  '/v2/ai':
    'Orient on GraphQL Mesh Agent & AI docs: skills, agent flow, copy prompt, and AI-assisted authoring.',
  '/v2/guides/migration':
    'Migrate this project to Mesh v2 using the migration skill; selective .graphql or Generate + filter as appropriate.',
  '/v2/paths/hand-write':
    'Author selective Mesh subgraph SDL for the described upstreams and compose it.',
};

function resolveAbsoluteUrl(path: string): string {
  return new URL(path, window.location.origin).href;
}

function pageTitleFromDocument(): string | undefined {
  const title = document.title.replace(/\s+\|\s+GraphQL Mesh$/, '').trim();
  return title || undefined;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    try {
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      ta.parentNode?.removeChild(ta);
    }
  }
}

const itemClass =
  'hive-focus block w-full rounded-md px-3 py-2 text-left text-sm font-medium text-green-1000 hover:bg-beige-100 dark:text-neutral-100 dark:hover:bg-neutral-800';

export function ForAgentsMenu({ className }: { className?: string }) {
  const pathname = usePathname() || '/';
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const pathnameRef = useRef(pathname);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fallbackText, setFallbackText] = useState<string | null>(null);

  const hasPagePrompt = pathname === '/v2' || pathname.startsWith('/v2/');

  useEffect(() => {
    pathnameRef.current = pathname;
    setOpen(false);
    setFallbackText(null);
    setStatus('idle');
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const onCopy = useCallback(async () => {
    const startPath = pathname;
    const text = buildPrompt(
      pathname,
      pageTitleFromDocument(),
      TASK_HINTS[pathname],
      resolveAbsoluteUrl,
    );
    const ok = await copyText(text);
    if (startPath !== pathnameRef.current) return;
    if (ok) {
      setFallbackText(null);
      setStatus('copied');
      window.setTimeout(() => setStatus('idle'), 2000);
    } else {
      setFallbackText(text);
      setStatus('failed');
    }
  }, [pathname]);

  const copyLabel =
    status === 'copied' ? 'Copied' : status === 'failed' ? 'Copy failed' : 'Copy prompt for agent';

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        className="hive-focus inline-flex items-center gap-1 rounded-md p-3 text-sm font-medium text-green-800 hover:text-green-1000 dark:text-neutral-300 dark:hover:text-neutral-100"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(value => !value)}
      >
        For Agents
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" className="size-3">
          <path
            d="M2.5 4.5 6 8l3.5-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          className="absolute right-0 z-30 mt-1 w-64 rounded-xl border border-beige-200 bg-white p-2 shadow-[0px_16px_32px_-12px_rgba(14,18,27,0.10)] dark:border-neutral-800 dark:bg-neutral-900"
        >
          {hasPagePrompt ? (
            <button type="button" role="menuitem" className={itemClass} onClick={onCopy}>
              {copyLabel}
            </button>
          ) : null}
          <Anchor href="/v2/ai/copy-prompt" className={itemClass}>
            Per-page prompts
          </Anchor>
          <Anchor href={getToolbarSkillHref(pathname)} className={itemClass}>
            Skills
          </Anchor>
          <Anchor href="/llms.txt" className={itemClass}>
            llms.txt
          </Anchor>
          <Anchor href="/llms-full.txt" className={itemClass}>
            llms-full.txt
          </Anchor>
          {fallbackText ? (
            <textarea
              readOnly
              aria-label="Agent prompt for this page"
              value={fallbackText}
              rows={6}
              onFocus={event => event.currentTarget.select()}
              className="mt-2 w-full rounded-md border border-neutral-300 bg-white p-2 font-mono text-xs text-neutral-900 dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
