import type { Metadata } from 'next';
import { DarkroomStudio } from '@/components/DarkroomStudio';
import { api } from '@/lib/api';

export const metadata: Metadata = { title: 'Darkroom' };

/** Slow images on the mesh: a prompt box, and the browser's Darkroom images as they wait, develop and finish. */
export default async function DarkroomPage() {
  const view = await api((c) => c.darkroom.list());
  return <DarkroomStudio initial={view} />;
}
