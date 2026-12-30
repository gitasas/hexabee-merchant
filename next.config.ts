import type { NextConfig } from 'next';

// Pages with a button that gives an assistant access or emails a customer must
// not be drawn inside somebody else's page.
const noFrames = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ['pdf-parse'],
  async headers() {
    return [
      { source: '/merchant/connect-ai/:path*', headers: noFrames },
      { source: '/merchant/ai/:path*', headers: noFrames },
    ];
  },
};

export default nextConfig;
