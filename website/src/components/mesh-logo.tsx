import type { ImgHTMLAttributes } from 'react';
import { cn } from '@theguild/components';

type MeshLogoProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
  alt?: string;
};

/**
 * Full GraphQL Mesh horizontal logo (mark + outlined wordmark) from the brand asset kit.
 * Renders `/logo.svg` on light surfaces and `/logo-dark.svg` on dark surfaces.
 */
export function MeshLogo({ alt = 'GraphQL Mesh', className, ...props }: MeshLogoProps) {
  return (
    <>
      <img
        src="/logo.svg"
        alt={alt}
        className={cn('mesh-logo-light h-8 w-auto', className)}
        {...props}
      />
      <img
        src="/logo-dark.svg"
        alt={alt}
        className={cn('mesh-logo-dark h-8 w-auto', className)}
        {...props}
      />
    </>
  );
}

type MeshLogoIconProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  /** Force a light-surface or dark-surface mark, or adapt automatically to the active theme. */
  variant?: 'auto' | 'light' | 'dark';
  /** Mark the image as decorative (empty alt text and hidden from assistive technology). */
  decorative?: boolean;
};

/**
 * Standalone GraphQL Mesh mark from the brand asset kit (`/mark.svg` and `/mark-dark.svg`).
 */
export function MeshLogoIcon({
  variant = 'auto',
  decorative = false,
  alt = '',
  className,
  ...props
}: MeshLogoIconProps) {
  const resolvedAlt = decorative ? '' : alt;
  const ariaHidden = decorative ? true : undefined;

  if (variant === 'light') {
    return (
      <img
        src="/mark.svg"
        alt={resolvedAlt}
        aria-hidden={ariaHidden}
        className={className}
        {...props}
      />
    );
  }

  if (variant === 'dark') {
    return (
      <img
        src="/mark-dark.svg"
        alt={resolvedAlt}
        aria-hidden={ariaHidden}
        className={className}
        {...props}
      />
    );
  }

  return (
    <>
      <img
        src="/mark.svg"
        alt={resolvedAlt}
        aria-hidden={ariaHidden}
        className={cn('mesh-logo-light', className)}
        {...props}
      />
      <img
        src="/mark-dark.svg"
        alt={resolvedAlt}
        aria-hidden={ariaHidden}
        className={cn('mesh-logo-dark', className)}
        {...props}
      />
    </>
  );
}
