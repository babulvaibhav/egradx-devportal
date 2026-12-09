'use client';

import type { ReactNode } from 'react';
import { LicenseBanner, LicenseGate } from '@babulvaibhav/egradx-react';

/** Screens open whatever the licence's state: signing in, and the Licence page, so an administrator can install one. */
const OPEN = ['/login', '/licence'];

/**
 * The licence around every screen: its banner (the development licence, warnings, messages from EGRADX) and, while the
 * licence isn't active, "Licence not found" (or expired, suspended...) with the next step instead of the screen. The
 * server refuses the calls anyway; this only decides what to show.
 */
export function LicenseFrame({ path, children }: { path: string; children: ReactNode }) {
  return (
    <>
      <LicenseBanner />
      <LicenseGate
        bypass={OPEN.some((open) => path === open || path.startsWith(`${open}/`))}
        licencePage={<a href="/licence">Open the Licence page</a>}
      >
        {children}
      </LicenseGate>
    </>
  );
}
