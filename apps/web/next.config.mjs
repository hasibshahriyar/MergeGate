/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ['@electric-sql/pglite', 'pg', 'ioredis', 'pino'],
  transpilePackages: [
    '@mergegate/core',
    '@mergegate/verifier',
    '@mergegate/mcp-git-forensics',
    '@mergegate/mcp-ci-telemetry',
    '@mergegate/voice-dsp',
    '@mergegate/worker',
  ],
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
