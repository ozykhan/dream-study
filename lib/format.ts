/** Dates render the same on the server and in the browser (no hydration mismatch), so they are in UTC. */
export function formatWhen(iso: string): string {
  return `${new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`;
}
