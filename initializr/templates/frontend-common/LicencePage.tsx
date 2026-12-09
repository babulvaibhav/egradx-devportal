'use client';

import { Can } from '@babulvaibhav/egradx-react';
import { LicensePage } from '@/components/egradx/license/license-page';

/**
 * Administration → Licence: this deployment's licence, from the SDK's copy-in screen (components/egradx/license). With
 * none installed it offers an activation code from the EGRADX licensing portal, or a licence file. Reading needs
 * egradx.license.read and changing egradx.license.manage: the platform administrator's.
 */
export function LicencePage({ onBack }: { onBack: () => void }) {
  return (
    <main className="card egradx-ui" style={{ maxWidth: 960 }}>
      <header className="top">
        <div>
          <h1>Licence</h1>
          <p className="muted">This deployment's licence: what it includes, its limits, and its link to the licensing portal.</p>
        </div>
        <button className="secondary" onClick={onBack}>
          Back
        </button>
      </header>
      <Can
        authority={['egradx.license.read', 'egradx.license.manage']}
        fallback={<p className="muted">Only the platform administrator sees the licence. Ask them if you need it.</p>}
      >
        <LicensePage />
      </Can>
    </main>
  );
}
