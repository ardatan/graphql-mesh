import type { ReactNode } from 'react';
import { withBasePath } from '../../lib/site-url.mjs';

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function CardItem({
  title,
  href,
  arrow = false,
}: {
  title: string;
  href: string;
  arrow?: boolean;
}) {
  const external = isExternalHref(href);
  const resolvedHref = external ? href : withBasePath(href, import.meta.env.BASE_URL);

  return (
    <a
      href={resolvedHref}
      className="mesh-card"
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
    >
      <span>{title}</span>
      {arrow ? (
        <span className="mesh-card-arrow" aria-hidden="true">
          -&gt;
        </span>
      ) : null}
    </a>
  );
}

function CardsGrid({ children }: { children: ReactNode }) {
  return <div className="mesh-cards not-content">{children}</div>;
}

export const Cards = Object.assign(CardsGrid, {
  Card: CardItem,
});
