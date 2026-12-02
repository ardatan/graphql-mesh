import type { ReactNode } from 'react';
import {
  API_TERMS,
  CONCEPTS,
  DIRECTIVES,
  PROTOCOLS,
  type ApiTermName,
  type ConceptName,
  type DirectiveName,
  type ProtocolName,
} from '../lib/directive-specs.mjs';
import { withBasePath } from '../lib/site-url.mjs';

export type { ApiTermName, ConceptName, DirectiveName, ProtocolName };

type RefProps = {
  children?: ReactNode;
  label?: string;
  className?: string;
};

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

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
  const external = isExternalHref(href);
  const resolvedHref = external ? href : withBasePath(href, import.meta.env.BASE_URL);
  const body = code ? <code>{children}</code> : children;

  return (
    <a
      href={resolvedHref}
      title={description}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      className={['mesh-ref', className].filter(Boolean).join(' ')}
    >
      {body}
      <span role="tooltip" className="mesh-ref-tooltip">
        {description}
      </span>
    </a>
  );
}

/** Link a Mesh / Connectors / Federation directive to its specification on specs.graphql-mesh.dev or upstream. */
export function DirectiveRef({
  name,
  children,
  label,
  className,
}: RefProps & { name: DirectiveName }) {
  const entry = DIRECTIVES[name];
  return (
    <RefLink href={entry.href} description={entry.description} className={className} code>
      {children ?? label ?? entry.label}
    </RefLink>
  );
}

/** Link a Mesh v2 API / product term to its docs page. */
export function ApiRef({ name, children, label, className }: RefProps & { name: ApiTermName }) {
  const entry = API_TERMS[name];
  return (
    <RefLink href={entry.href} description={entry.description} className={className}>
      {children ?? label ?? entry.label}
    </RefLink>
  );
}

/** Link a Mesh v2 concept term to its target section or specification. */
export function ConceptRef({ name, children, label, className }: RefProps & { name: ConceptName }) {
  const entry = CONCEPTS[name];
  return (
    <RefLink href={entry.href} description={entry.description} className={className}>
      {children ?? label ?? entry.label}
    </RefLink>
  );
}

/** Link a Mesh v2 protocol family to its specification on specs.graphql-mesh.dev or upstream. */
export function ProtocolRef({
  name,
  children,
  label,
  className,
}: RefProps & { name: ProtocolName }) {
  const entry = PROTOCOLS[name];
  return (
    <RefLink href={entry.href} description={entry.description} className={className}>
      {children ?? label ?? entry.label}
    </RefLink>
  );
}
