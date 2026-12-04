import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // PGlite loads its WASM and data files from its own package folder at runtime.
  serverExternalPackages: ['@electric-sql/pglite'],
  poweredByHeader: false,
  // Uploads for Reimagine go through a route handler; this caps Server Action bodies too.
  experimental: { serverActions: { bodySizeLimit: '8mb' } },
  // Files the server reads from disk at runtime: migrations, the seed comparison, the eval report
  // and style thumbnails. On Vercel each function only gets the files traced into it.
  outputFileTracingIncludes: {
    '/**': ['./drizzle/**', './seed/**', './compare/dream/*.jpg', './evals/results/latest.json', './public/styles/*.webp'],
  },
};

export default nextConfig;
