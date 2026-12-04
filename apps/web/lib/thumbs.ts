import { existsSync } from 'node:fs';
import path from 'node:path';
import { STYLES } from '@dream-study/contract/styles';

/** Styles that have a thumbnail in public/styles/ (made by scripts/style-thumbs.ts). */
export function styleThumbs(): string[] {
  return STYLES.filter((s) => existsSync(path.join(process.cwd(), 'public', 'styles', `${s.id}.webp`))).map((s) => s.id);
}
