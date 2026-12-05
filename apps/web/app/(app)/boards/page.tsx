import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BoardStudio } from '@/components/BoardStudio';
import { api } from '@/lib/api';

export const metadata: Metadata = { title: 'Moodboard' };

/** The board changed last, or a first board to name when there is none. */
export default async function BoardsPage() {
  const { boards } = await api((c) => c.boards.list({ query: {} }));
  if (boards.length > 0) redirect(`/boards/${boards[0].id}`);
  return <BoardStudio boards={boards} board={null} />;
}
