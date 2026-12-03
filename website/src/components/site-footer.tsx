import type { FC } from 'react';
import { FaDiscord, FaGithub, FaHeart, FaLinkedinIn, FaXTwitter, FaYoutube } from 'react-icons/fa6';
import { Anchor, CallToAction } from '@theguild/components';
import { MeshLogo } from './mesh-logo';
import {
  CONTACT_HREF,
  HELP_SECTION_ID,
  SOCIAL_LINKS,
  SPONSOR_HREF,
  SPONSOR_SECTION_ID,
} from './site-links';

const SOCIAL_ICONS = {
  github: FaGithub,
  x: FaXTwitter,
  linkedin: FaLinkedinIn,
  discord: FaDiscord,
  youtube: FaYoutube,
} as const;

export const SiteFooter: FC = () => {
  return (
    <footer className="relative flex justify-center px-4 pb-6 pt-[72px] xl:px-[120px]">
      <div className="grid w-full grid-cols-1 gap-x-6 gap-y-12 text-green-800 max-lg:gap-y-16 sm:grid-cols-4 lg:gap-x-8 xl:gap-x-10 dark:text-neutral-400 max-w-[90rem] [body:has(#hive-l-widths)_&]:mx-4 [body:has(#hive-l-widths)_&]:max-w-[75rem]">
        <div className="max-lg:col-span-full">
          <Anchor
            href="/"
            className="hive-focus -m-1.5 flex w-fit rounded p-1.5 text-green-1000 dark:text-white"
          >
            <MeshLogo className="h-8 w-auto" />
          </Anchor>
          <p className="mt-6 lg:mt-8">A fully-featured GraphQL federation framework</p>
        </div>

        <div className="col-span-full grid gap-10 md:grid-cols-2 md:gap-0 lg:col-span-3">
          <section
            id={SPONSOR_SECTION_ID}
            aria-labelledby="sponsor-heading"
            className="flex flex-col md:pr-12"
          >
            <h2
              id="sponsor-heading"
              className="text-2xl font-medium leading-8 text-green-1000 dark:text-white"
            >
              Support GraphQL Mesh
            </h2>
            <p className="mt-3 max-w-md">
              GraphQL Mesh is built and maintained in the open for everyone who wants to federate
              GraphQL and non-GraphQL APIs into a Supergraph. If GraphQL Mesh helps you or your team
              ship with more confidence, consider sponsoring the project. Your support funds ongoing
              maintenance, new protocol support, and the docs.
            </p>
            <div className="mt-auto pt-6">
              <CallToAction variant="primary" href={SPONSOR_HREF} newWindow>
                <FaHeart className="size-4" aria-hidden="true" />
                Sponsor the project
              </CallToAction>
            </div>
          </section>

          <section
            id={HELP_SECTION_ID}
            aria-labelledby="help-heading"
            className="flex scroll-mt-28 flex-col border-t border-beige-400/60 pt-10 md:border-t-0 md:border-l md:pt-0 md:pl-12 dark:border-neutral-700/60"
          >
            <h2
              id="help-heading"
              className="text-2xl font-medium leading-8 text-green-1000 dark:text-white"
            >
              Need Help?
            </h2>
            <p className="mt-3 max-w-md">
              Need help? Using GraphQL Mesh, or thinking about it? Have a question? Get in touch for
              collaboration, feedback, consulting, and support.
            </p>
            <div className="mt-auto pt-6">
              <CallToAction variant="tertiary" href={CONTACT_HREF}>
                Contact
              </CallToAction>
            </div>
          </section>
        </div>

        <div className="col-span-full flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-beige-400/60 pt-6 text-sm dark:border-neutral-700/60">
          <p>&copy; {new Date().getFullYear()} Arda TANRIKULU</p>
          <ul className="ml-auto flex gap-6">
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
        </div>
      </div>
    </footer>
  );
};
