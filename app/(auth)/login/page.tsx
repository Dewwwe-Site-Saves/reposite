import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/LoginForm';
import { safeNext } from '@/lib/auth';
import { countUsers } from '@/lib/db';
import { getCurrentUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Sign in' };
// Reads the database before any request-bound API: keeps `next build` from prerendering it.
export const dynamic = 'force-dynamic';

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ next?: string }>;
}) {
    if ((await countUsers()) === 0) redirect('/setup');
    const next = safeNext((await searchParams).next);
    if (await getCurrentUser()) redirect(next);

    return <LoginForm next={next} />;
}
