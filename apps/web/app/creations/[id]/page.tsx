import type { Metadata } from 'next';
import { CreationDetail } from '@/components/CreationDetail';
import { api } from '@/lib/api';

export const metadata: Metadata = { title: 'Creation' };

export default async function CreationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The backend answers 404 for a creation that is missing or belongs to another browser.
  const { creation } = await api((c) => c.creations.get({ params: { id } }));
  return <CreationDetail initial={creation} />;
}
