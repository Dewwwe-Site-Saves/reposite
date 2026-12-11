import { PageHeader } from '@/components/PageHeader';
import { SettingsNav, type SettingsNavStatus } from '@/components/settings/SettingsNav';
import { countGlobalStorageRules, getSettings, toSettingsView, type SettingsView } from '@/lib/db';
import { SECRET_MASK } from '@/lib/constants';

export const dynamic = 'force-dynamic';

/** What the nav can tell without the client: whether each integration is set up, how many storage rules apply to every site. */
function navStatus(settings: SettingsView, storageRules: number): SettingsNavStatus {
    const sharepoint = Boolean(
        settings.spTenantId &&
        settings.spClientId &&
        settings.spCertThumbprint &&
        settings.spTenantName &&
        settings.spSiteName &&
        settings.spListName &&
        settings.spDateField,
    );

    const grist = Boolean(
        settings.gristUrl &&
        settings.gristApiKey === SECRET_MASK &&
        settings.gristDocId &&
        settings.gristSitesTable,
    );

    return {
        github:
            settings.githubToken === SECRET_MASK
                ? { text: 'Connected', tone: 'on' }
                : { text: 'Not set', tone: 'off' },
        sharepoint: sharepoint ? { text: 'On', tone: 'on' } : { text: 'Off', tone: 'off' },
        grist: grist ? { text: 'On', tone: 'on' } : { text: 'Off', tone: 'off' },
        notifications:
            settings.notifyOnError ||
            settings.notifyOnInventoryError ||
            settings.notifyOnInventoryChange
                ? { text: 'On', tone: 'on' }
                : { text: 'Off', tone: 'off' },
        storage: {
            text: `${storageRules} ${storageRules === 1 ? 'rule' : 'rules'}`,
            tone: storageRules > 0 ? 'on' : 'off',
        },
    };
}

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
    const [settings, storageRules] = await Promise.all([
        getSettings().then(toSettingsView),
        countGlobalStorageRules(),
    ]);

    return (
        <div className="space-y-3">
            <PageHeader
                title="Settings"
                subtitle="Configure GitHub repository integrations, SharePoint and Grist sync, alert triggers, credentials, and what the backups leave out."
            />
            <div className="flex flex-col gap-2.5 lg:flex-row">
                <SettingsNav status={navStatus(settings, storageRules)} />
                <div className="min-w-0 flex-1">{children}</div>
            </div>
        </div>
    );
}
