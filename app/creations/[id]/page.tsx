import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CreationDetail } from '@/components/CreationDetail';
import { getCreation } from '@/lib/queries';
import { getSession } from '@/lib/session';
import { canSee, creationView } from '@/lib/views';
import { runApp } from '@/lib/runtime';

export const metadata: Metadata = { title: 'Creation' };

export default async function CreationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { visitorId } = await getSession();
  const c = await runApp(getCreation(id));
  if (!c || !canSee(c, visitorId)) notFound();
  return <CreationDetail initial={await runApp(creationView(c, visitorId))} />;
}
