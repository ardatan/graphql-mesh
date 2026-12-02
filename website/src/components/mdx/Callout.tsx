import type { ReactNode } from 'react';

type CalloutType = 'info' | 'warning' | 'error' | 'tip';

export function Callout({ type = 'info', children }: { type?: CalloutType; children: ReactNode }) {
  return (
    <aside className={`mesh-callout mesh-callout--${type}`} data-callout-type={type}>
      {children}
    </aside>
  );
}
