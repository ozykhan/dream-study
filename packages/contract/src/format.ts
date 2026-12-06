/** Dates render the same on the server and in the browser (no hydration mismatch), so they are in UTC. */
export function formatWhen(iso: string): string {
  return `${new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`;
}

/**
 * The note under an image whose prompt names fictional characters or brands, or null when it names
 * none: "Names Mickey Mouse and Nike. Check the rights before client use."
 */
export function namedNote(names: ReadonlyArray<string> | null | undefined): string | null {
  const list = (names ?? []).filter(Boolean);
  if (list.length === 0) return null;
  const said = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return `Names ${said}. Check the rights before client use.`;
}
