'use client';

import type { FC, MouseEvent, ReactNode } from 'react';
import { setMenu, useMenu } from 'nextra-theme-docs';
import { FaHeart } from 'react-icons/fa6';
import { Anchor, CallToAction, Search } from '@theguild/components';
import { MeshLogo } from './mesh-logo';
import { CONTACT_HREF, SPONSOR_SECTION_ID } from './site-links';

const HamburgerButton: FC = () => {
  const open = useMenu();
  return (
    <button
      type="button"
      aria-label="Menu"
      aria-expanded={open}
      className="-m-1 rounded-lg bg-transparent p-1 text-green-1000 focus-visible:outline-none focus-visible:ring active:bg-beige-200 md:hidden dark:text-neutral-200 dark:active:bg-neutral-800"
      onClick={() => setMenu(prev => !prev)}
    >
      <svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
        className="size-6"
      >
        {open ? (
          <path d="M6 6l12 12M18 6L6 18" />
        ) : (
          <>
            <path d="M4 6h16" />
            <path d="M4 12h16" />
            <path d="M4 18h16" />
          </>
        )}
      </svg>
    </button>
  );
};

// Doc pages lazy-load content below the article (comments), which grows the page right after a
// jump to the footer. Keep the sponsor block aligned until the layout settles or the reader scrolls.
function scrollToSponsor(event: MouseEvent<HTMLAnchorElement>) {
  const target = document.getElementById(SPONSOR_SECTION_ID);
  if (!target) return;
  event.preventDefault();
  window.history.pushState(null, '', `#${SPONSOR_SECTION_ID}`);

  const align = () => target.scrollIntoView({ block: 'start' });
  align();

  const observer = new ResizeObserver(align);
  observer.observe(document.body);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const type of ['wheel', 'touchstart', 'keydown'] as const) {
      window.removeEventListener(type, stop);
    }
  };
  const timer = setTimeout(stop, 3000);
  for (const type of ['wheel', 'touchstart', 'keydown'] as const) {
    window.addEventListener(type, stop, { passive: true });
  }
}

export const SiteHeader: FC<{ children?: ReactNode }> = ({ children }) => {
  return (
    <header className="sticky top-0 z-20 border-b border-beige-400/60 bg-[rgb(var(--nextra-bg))] px-6 py-4 text-green-1000 md:mb-[7px] md:mt-2 dark:border-neutral-700/60 dark:text-neutral-200">
      <div
        id="h-navmenu-container"
        className="mx-auto flex max-w-[90rem] items-center gap-3 [body:has(#hive-l-widths)_&]:max-w-[1392px]"
      >
        <Anchor href="/" className="hive-focus -m-2 flex shrink-0 items-center rounded-md p-2">
          <MeshLogo className="h-8 w-auto" />
        </Anchor>
        <CallToAction
          variant="tertiary"
          href={CONTACT_HREF}
          className="max-sm:px-3 max-sm:py-2 max-sm:text-sm"
          title="Contact us by email"
        >
          Contact us
        </CallToAction>
        <CallToAction
          variant="primary"
          href={`#${SPONSOR_SECTION_ID}`}
          onClick={scrollToSponsor}
          className="max-sm:px-3 max-sm:py-2 max-sm:text-sm"
          title="Jump to the sponsor section"
        >
          <FaHeart className="size-4" aria-hidden="true" />
          Sponsor
        </CallToAction>
        <div className="flex-1" />
        <div className="hidden items-center gap-3 md:flex">
          {children}
          <Search className="[&_input]:transition-none" />
        </div>
        <HamburgerButton />
      </div>
    </header>
  );
};
