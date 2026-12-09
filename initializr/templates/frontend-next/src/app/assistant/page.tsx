'use client';

import { useRouter } from 'next/navigation';
import { AssistantSettingsPage } from '@/modules/assistant/AssistantSettingsPage';

export default function Assistant() {
  const router = useRouter();
  return <AssistantSettingsPage onBack={() => router.push('/')} />;
}
