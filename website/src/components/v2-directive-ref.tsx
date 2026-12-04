import type { ReactNode } from 'react';
import { API_TERMS, CONCEPTS, DIRECTIVES, PROTOCOLS } from './v2-directive-ref-terms.mjs';

/**
 * Reusable GraphQL Mesh directive / API / concept / protocol term link:
 * hover shows a short description, click jumps to the matching docs page,
 * definition anchor, or official upstream documentation.
 */

export type DirectiveName = keyof typeof DIRECTIVES;
export type ApiTermName = keyof typeof API_TERMS;
export type ConceptName = keyof typeof CONCEPTS;
export type ProtocolName = keyof typeof PROTOCOLS;

type RefProps = {
  children?: ReactNode;
  /** Override visible label */
  label?: string;
  className?: string;
};

function RefLink({
  href,
  description,
  children,
  className,
  code = false,
}: {
  href: string;
  description: string;
  children: ReactNode;
  className?: string;
  code?: boolean;
}) {
  const isExternal = href.startsWith('https://') || href.startsWith('http://');
  const body = code ? (
    <code className="rounded bg-transparent p-0 font-[inherit] text-[0.95em] text-inherit before:content-none after:content-none">
      {children}
    </code>
  ) : (
    children
  );

  return (
    <a
      href={href}
      title={description}
      target={isExternal ? '_blank' : undefined}
      rel={isExternal ? 'noreferrer' : undefined}
      className={[
        'group/ref relative inline rounded-sm font-medium text-sky-700 underline decoration-sky-700/30 underline-offset-2 transition-colors hover:decoration-sky-700 dark:text-sky-300 dark:decoration-sky-300/40 dark:hover:decoration-sky-300',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {body}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-[calc(100%+0.35rem)] left-1/2 z-20 hidden w-max max-w-[16rem] -translate-x-1/2 rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-left text-xs font-normal normal-case tracking-normal text-neutral-700 shadow-md group-hover/ref:block group-focus-visible/ref:block dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200"
      >
        {description}
      </span>
    </a>
  );
}

/** Link a Mesh / Connectors / Federation directive to the reference page. */
export function DirectiveRef({
  name,
  children,
  label,
  className,
}: RefProps & { name: DirectiveName }) {
  const entry = DIRECTIVES[name];
  return (
    <RefLink
      href={`/v2/directives#${entry.anchor}`}
      description={entry.description}
      className={className}
      code
    >
      {children ?? label ?? entry.label}
    </RefLink>
  );
}

/** Link a GraphQL Mesh API / product term to its docs page or official product docs. */
export function ApiRef({ name, children, label, className }: RefProps & { name: ApiTermName }) {
  const entry = API_TERMS[name];
  return (
    <RefLink href={entry.href} description={entry.description} className={className}>
      {children ?? label ?? entry.label}
    </RefLink>
  );
}

/** Link a GraphQL Mesh or Federation concept term to `/v2/concepts/...`. */
export function ConceptRef({ name, children, label, className }: RefProps & { name: ConceptName }) {
  const entry = CONCEPTS[name];
  return (
    <RefLink href={entry.href} description={entry.description} className={className}>
      {children ?? label ?? entry.label}
    </RefLink>
  );
}

/** Link a GraphQL Mesh protocol family to `/v2/protocols/{slug}`. */
export function ProtocolRef({
  name,
  children,
  label,
  className,
}: RefProps & { name: ProtocolName }) {
  const entry = PROTOCOLS[name];
  return (
    <RefLink
      href={`/v2/protocols/${entry.slug}`}
      description={entry.description}
      className={className}
    >
      {children ?? label ?? entry.label}
    </RefLink>
  );
}
