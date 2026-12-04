import type { NextConfig } from 'next';

// The backend. Pages call it from the server, and the browser reaches it through the rewrite
// below, so its cookies stay on this site's domain. Set in .env.production for Vercel.
const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The contract package is TypeScript source; Next compiles it with the app.
  transpilePackages: ['@dream-study/contract'],
  // Edit is part of the chat now (attach a photo with +). The Edit page stays in the code, unlinked.
  async redirects() {
    return [{ source: '/edit', destination: '/', permanent: false }];
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
