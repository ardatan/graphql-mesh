import type { SVGProps } from 'react';

type MeshLogoIconProps = SVGProps<SVGSVGElement> & {
  /** Render wireframe-only geometric silhouette for oversized background watermarks. */
  decorative?: boolean;
};

/**
 * GraphQL Mesh isometric cube-mesh hexagon mark with bold central "M"
 * and upper-right turquoise highlight cube. Adapts automatically to light and dark themes.
 */
export function MeshLogoIcon({ decorative = false, className, ...props }: MeshLogoIconProps) {
  if (decorative) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        className={className}
        {...props}
      >
        <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <polygon
            points="32,4.4 55.9,18.2 55.9,45.8 32,59.6 8.1,45.8 8.1,18.2"
            strokeWidth="1.6"
          />
          <polygon
            points="32,18.2 43.95,25.1 43.95,38.9 32,45.8 20.05,38.9 20.05,25.1"
            strokeWidth="1.2"
          />
          <line x1="32" y1="4.4" x2="32" y2="18.2" strokeWidth="1" />
          <line x1="55.9" y1="18.2" x2="43.95" y2="25.1" strokeWidth="1" />
          <line x1="55.9" y1="45.8" x2="43.95" y2="38.9" strokeWidth="1" />
          <line x1="32" y1="59.6" x2="32" y2="45.8" strokeWidth="1" />
          <line x1="8.1" y1="45.8" x2="20.05" y2="38.9" strokeWidth="1" />
          <line x1="8.1" y1="18.2" x2="20.05" y2="25.1" strokeWidth="1" />
        </g>
      </svg>
    );
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <g strokeLinecap="round" strokeLinejoin="round">
        <polygon
          points="32,4.4 55.9,18.2 55.9,45.8 32,59.6 8.1,45.8 8.1,18.2"
          className="fill-white dark:fill-[#06201E]"
        />
        <polygon
          points="32,4.4 43.95,11.3 32,18.2 20.05,11.3"
          className="fill-[#F0FAF9] stroke-[#042B29] dark:fill-[#0A302D] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="20.05,11.3 32,18.2 20.05,25.1 8.1,18.2"
          className="fill-[#D5ECEA] stroke-[#042B29] dark:fill-[#114945] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="8.1,18.2 20.05,25.1 20.05,38.9 8.1,32"
          className="fill-[#F0FAF9] stroke-[#042B29] dark:fill-[#0A302D] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="8.1,32 20.05,38.9 20.05,52.7 8.1,45.8"
          className="fill-[#035A56] stroke-[#042B29] dark:fill-[#0F5E59] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="20.05,38.9 32,45.8 32,59.6 20.05,52.7"
          className="fill-[#D5ECEA] stroke-[#042B29] dark:fill-[#114945] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="32,45.8 43.95,38.9 43.95,52.7 32,59.6"
          className="fill-[#043532] stroke-[#042B29] dark:fill-[#083E3B] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="43.95,38.9 55.9,32 55.9,45.8 43.95,52.7"
          className="fill-[#F0FAF9] stroke-[#042B29] dark:fill-[#0A302D] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="43.95,11.3 55.9,18.2 43.95,25.1 32,18.2"
          fill="#44ECD2"
          className="stroke-[#042B29] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="43.95,25.1 55.9,18.2 55.9,32 43.95,38.9"
          fill="#02D7B7"
          className="stroke-[#042B29] dark:stroke-[#EAF9F9]"
          strokeWidth="1.17"
        />
        <polygon
          points="32,18.2 43.95,25.1 43.95,38.9 32,45.8 20.05,38.9 20.05,25.1"
          className="fill-white stroke-[#042B29] dark:fill-[#06201E] dark:stroke-[#EAF9F9]"
          strokeWidth="1.45"
        />
        <polygon
          points="32,4.4 55.9,18.2 55.9,45.8 32,59.6 8.1,45.8 8.1,18.2"
          fill="none"
          className="stroke-[#042B29] dark:stroke-[#EAF9F9]"
          strokeWidth="2.07"
        />
        <path
          d="M24.55 39.73L24.55 24.27L27.03 24.27L32 32.93L36.97 24.27L39.45 24.27L39.45 39.73L36.97 39.73L36.97 29.37L32.99 36.64L31.01 36.64L27.03 29.37L27.03 39.73Z"
          className="fill-[#042B29] dark:fill-[#EAF9F9]"
        />
      </g>
    </svg>
  );
}
