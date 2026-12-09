'use client';

import { useRouter } from 'next/navigation';
import { LicencePage } from '@/modules/license/LicencePage';

export default function Licence() {
  const router = useRouter();
  return <LicencePage onBack={() => router.push('/')} />;
}
