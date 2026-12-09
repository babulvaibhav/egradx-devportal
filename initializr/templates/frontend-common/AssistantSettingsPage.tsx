'use client';

import { useAuth } from '@babulvaibhav/egradx-react';
import { AssistantSettings } from '@/components/egradx/assistant/assistant-settings';

/**
 * Administration → Assistant: the organization's provider, model, own key and budget, from the SDK's copy-in screen
 * (components/egradx/assistant). There is no default model: the assistant says it isn't set up until one is chosen here.
 */
export function AssistantSettingsPage({ onBack }: { onBack: () => void }) {
  const { hasAnyAuthority } = useAuth();
  const canManage = hasAnyAuthority(['egradx.assistant.manage']);
  const canManageKeys = hasAnyAuthority(['egradx.assistant.keys.manage']);
  return (
    <main className="card egradx-ui" style={{ maxWidth: 820 }}>
      <header className="top">
        <div>
          <h1>Assistant</h1>
          <p className="muted">Choose a provider and a model for your organization, and add your organization's own key.</p>
        </div>
        <button className="secondary" onClick={onBack}>
          Back
        </button>
      </header>
      {canManage || canManageKeys ? (
        <AssistantSettings canManage={canManage} canManageKeys={canManageKeys} />
      ) : (
        <p className="muted">Your role does not include the assistant's settings. Ask your organization's administrator.</p>
      )}
    </main>
  );
}
