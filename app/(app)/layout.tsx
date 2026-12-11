import { redirect } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { countOpenAlerts, countSites } from '@/lib/db';
import { getCurrentUser } from '@/lib/session';
import packageJson from '@/package.json';

// Reads the database for the sidebar counters, so it cannot be prerendered.
export const dynamic = 'force-dynamic';

/** Everything behind the login: the proxy checked the cookie, this reads the user behind it. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
    const [user, siteCount, openAlertCount] = await Promise.all([
        getCurrentUser(),
        countSites(),
        countOpenAlerts(),
    ]);
    if (!user) redirect('/login');

    return (
        <AppShell
            user={{ email: user.email, role: user.role }}
            siteCount={siteCount}
            openAlertCount={openAlertCount}
            version={packageJson.version}
        >
            {children}
        </AppShell>
    );
}
