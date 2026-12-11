/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'standalone',
    // Safety net behind the turbopackIgnore comments in lib/paths.ts: the build-time tracer turns every `path.join(x, 'name')` into a `**/name` glob over the project, and nothing under the data directory may ever land in the standalone output (dumps, wp-config.php, certificates).
    outputFileTracingExcludes: { '*': ['./data/**', './files/**', './sp-certificates/**'] },
    // Native modules and the Prisma runtime must not be bundled by Next.js. ssh2 loads its own native binding (sshcrypto.node), which Turbopack cannot place in a chunk.
    serverExternalPackages: [
        'better-sqlite3',
        '@prisma/client',
        '@prisma/adapter-better-sqlite3',
        'ssh2',
        'ssh2-sftp-client',
    ],
    poweredByHeader: false,
    // `next dev` would otherwise write an AGENTS.md at the project root at every start, one block per setting; the instructions of this project live in CLAUDE.md.
    agentRules: false,
    experimental: { agentUpgrade: false },
    // `next dev` logs every request: the status poll of `JobStatusProvider` (every 3 s per open tab) would bury everything else.
    logging: { incomingRequests: { ignore: [/^\/api\/status$/] } },
    // Baseline hardening on every response, whatever the reverse proxy in front adds. A Content-Security-Policy is left out: Next injects inline scripts, which needs nonces and a pass of its own.
    async headers() {
        return [
            {
                source: '/:path*',
                headers: [
                    // No page of the app may be framed: a framed page with a live session is a clickjacking target.
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    // Links out (GitHub Releases, Grist) do not carry the app's URL.
                    { key: 'Referrer-Policy', value: 'same-origin' },
                ],
            },
        ];
    },
};

export default nextConfig;
