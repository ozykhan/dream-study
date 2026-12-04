import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // PGlite loads its WASM and data files from its own package folder at runtime.
  serverExternalPackages: ['@electric-sql/pglite'],
  poweredByHeader: false,
  // Uploads for Reimagine go through a route handler; this caps Server Action bodies too.
  experimental: { serverActions: { bodySizeLimit: '8mb' } },
};

export default nextConfig;
