import type { FC } from 'react';
import { FaDiscord, FaGithub, FaLinkedinIn, FaXTwitter, FaYoutube } from 'react-icons/fa6';
import { Anchor, CallToAction } from '@theguild/components';
import { MeshLogo } from './mesh-logo';
import { CONTACT_HREF, LEGAL_LINKS, SOCIAL_LINKS, SPONSOR_SECTION_ID } from './site-links';

const SOCIAL_ICONS = {
  github: FaGithub,
  x: FaXTwitter,
  linkedin: FaLinkedinIn,
  discord: FaDiscord,
  youtube: FaYoutube,
} as const;

export const SiteFooter: FC = () => {
  return (
    <footer className="relative flex justify-center px-4 pb-6 pt-16 xl:px-[120px]">
      <div className="flex w-full max-w-[90rem] flex-col gap-12 text-green-800 [body:has(#hive-l-widths)_&]:mx-4 [body:has(#hive-l-widths)_&]:max-w-[75rem] dark:text-neutral-400">
        <section
          id={SPONSOR_SECTION_ID}
          aria-labelledby="sponsor-heading"
          className="flex scroll-mt-24 flex-col gap-8 lg:flex-row lg:items-end lg:justify-between"
        >
          <div className="max-w-xl">
            <Anchor
              href="/"
              className="hive-focus -m-1.5 flex w-fit rounded p-1.5 text-green-1000 dark:text-white"
            >
              <MeshLogo className="h-8 w-auto" />
            </Anchor>
            <h2
              id="sponsor-heading"
              className="mt-8 text-2xl font-medium leading-8 text-green-1000 dark:text-white"
            >
              Sponsor GraphQL Mesh
            </h2>
            <p className="mt-3">
              GraphQL Mesh is open source. Sponsorship keeps maintenance, new protocol support, and
              the docs moving. Need hands-on help adopting it? Reach out for consulting and support.
            </p>
          </div>
          <CallToAction variant="primary" href={CONTACT_HREF} className="shrink-0">
            Contact for consulting and support
          </CallToAction>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-beige-400/60 pt-6 text-sm dark:border-neutral-700/60">
          <ul className="flex gap-6">
            {SOCIAL_LINKS.map(({ id, label, href }) => {
              const Icon = SOCIAL_ICONS[id];
              return (
                <li key={id}>
                  <Anchor
                    href={href}
                    newWindow
                    title={label}
                    aria-label={label}
                    className="hive-focus -m-1 block rounded-md p-1 hover:text-blue-700 dark:hover:text-blue-100"
                  >
                    <Icon className="size-5" aria-hidden="true" />
                  </Anchor>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <nav aria-label="Legal">
              <ul className="flex gap-4">
                {LEGAL_LINKS.map(({ label, href }) => (
                  <li key={label}>
                    <Anchor
                      href={href}
                      newWindow
                      className="hive-focus rounded text-xs hover:text-blue-700 hover:underline dark:hover:text-blue-100"
                    >
                      {label}
                    </Anchor>
                  </li>
                ))}
              </ul>
            </nav>
            <p>&copy; {new Date().getFullYear()} Arda TANRIKULU</p>
          </div>
        </div>
      </div>
    </footer>
  );
};
