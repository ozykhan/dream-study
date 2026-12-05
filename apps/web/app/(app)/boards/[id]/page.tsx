import type { Metadata } from 'next';
import { BoardStudio } from '@/components/BoardStudio';
import { api } from '@/lib/api';

export const metadata: Metadata = { title: 'Moodboard' };

export default async function BoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The backend answers 404 for a board that is missing or belongs to another browser.
  const [{ board }, { boards }] = await Promise.all([api((c) => c.boards.get({ params: { id } })), api((c) => c.boards.list({ query: {} }))]);
  return <BoardStudio key={board.id} boards={boards} board={board} />;
}
