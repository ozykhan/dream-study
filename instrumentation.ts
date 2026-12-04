export async function register() {
  // Only in the running server: not during `next build`, which has no database on Railway.
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
  const { startup } = await import('./lib/startup');
  await startup();
}
