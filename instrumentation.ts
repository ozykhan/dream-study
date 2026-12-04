export async function register() {
  // Only in the running server: not during `next build`, which has no database on Railway.
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
  const [{ runApp }, { startup }] = await Promise.all([import('./lib/runtime'), import('./lib/startup')]);
  await runApp(startup);
}
