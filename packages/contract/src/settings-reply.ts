// The agent's answer when a message only changes the chips ("make it 16:9"), and its reading back.
// The server writes the sentence; the chat shows it as pills ("Aspect [16:9]"), so both live here.

import { STYLES } from './styles';
import type { ChatChips } from './views';

const MODEL_NAMES = { auto: 'Auto', fast: 'Fast', best: 'Best' } as const;

/** "Done: style Realistic, aspect 16:9 from now on." */
export function settingsReply(named: Partial<ChatChips>): string {
  const parts: string[] = [];
  if (named.styleId) parts.push(`style ${STYLES.find((s) => s.id === named.styleId)?.name ?? named.styleId}`);
  if (named.aspect) parts.push(`aspect ${named.aspect}`);
  if (named.model) parts.push(`model ${MODEL_NAMES[named.model]}`);
  return parts.length > 0 ? `Done: ${parts.join(', ')} from now on.` : "I couldn't tell which setting to change, so the chips stay as they are.";
}

export type SettingsChange = { label: 'Style' | 'Aspect' | 'Model'; value: string };

const LABELS = { style: 'Style', aspect: 'Aspect', model: 'Model' } as const;

/** The changes in a settingsReply sentence, or null for any other text. */
export function settingsChanges(text: string): SettingsChange[] | null {
  const m = /^Done: (.+) from now on\.$/.exec(text.trim());
  if (!m) return null;
  const out: SettingsChange[] = [];
  for (const part of m[1].split(', ')) {
    const p = /^(style|aspect|model) (.+)$/.exec(part);
    if (!p) return null;
    out.push({ label: LABELS[p[1] as keyof typeof LABELS], value: p[2] });
  }
  return out;
}
