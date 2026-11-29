import type { Metadata } from 'next';
import { StorageSection } from '@/components/settings/StorageSection';
import { listGlobalStorageRules } from '@/lib/db';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Storage settings' };

export default async function Page() {
    return <StorageSection rules={await listGlobalStorageRules()} />;
}
