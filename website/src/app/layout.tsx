import type { FC, ReactNode } from 'react';
import localFont from 'next/font/local';
import '@theguild/components/style.css';
import { HiveLayout } from '@theguild/components/server';
import { JsonLd, softwareApplicationLd } from '../components/json-ld';
import { OldHostRedirect } from '../components/old-host-redirect';
import { SiteFooter } from '../components/site-footer';
import { SiteHeader } from '../components/site-header';
import { rootMetadata } from './metadata';
import { VersionDropdown } from './version-dropdown.client';
import './global.css';
import type { Metadata } from 'next';

export const metadata: Metadata = rootMetadata;

const neueMontreal = localFont({
  src: [
    { path: '../fonts/PPNeueMontreal-Regular.woff2', weight: '400' },
    { path: '../fonts/PPNeueMontreal-Medium.woff2', weight: '500' },
  ],
});

const RootLayout: FC<{
  children: ReactNode;
}> = async ({ children }) => {
  return (
    <HiveLayout
      className="[&>.light_#h-navmenu-container]:max-w-[1392px]"
      fontFamily={neueMontreal.style.fontFamily}
      docsRepositoryBase="https://github.com/ardatan/graphql-mesh/tree/master/website"
      head={<OldHostRedirect />}
      lightOnlyPages={['/', '/examples']}
      navbar={
        <SiteHeader>
          <VersionDropdown />
        </SiteHeader>
      }
      footer={<SiteFooter />}
    >
      <JsonLd data={softwareApplicationLd()} />
      {children}
    </HiveLayout>
  );
};

export default RootLayout;
