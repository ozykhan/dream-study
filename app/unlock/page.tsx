import type { Metadata } from 'next';
import { UnlockForm } from '@/components/UnlockForm';

export const metadata: Metadata = { title: 'Unlock' };

export default function UnlockPage() {
  return <UnlockForm />;
}
