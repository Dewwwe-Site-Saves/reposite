# Reposite

Self-hosted backup manager for WordPress websites. Downloads files via FTP/SFTP, dumps the database, and pushes everything to a GitHub repository. Web UI to manage sites, run backups, follow logs and schedule everything. It also keeps an inventory of what runs on each site: the CMS, its plugins and themes, and their versions, and raises an alert when something appears there or goes.

## Usage

```bash
npm install
cp .env.example .env   # fill in the secrets
npm run db:migrate     # create / update the database

# Dev
npm run dev

# Production
npm run build
npm run start

# Checks
npm run typecheck
npm test
```

First start opens a setup page to create the admin account (email + password, 12 characters minimum), then lands on Settings. Settings is split in sections, one route each: Account (`/settings`), GitHub, SharePoint, Grist, Schedule & queue, Notifications and Storage. Fill in the GitHub author and token first (`/settings/github`), the sites come next. The password is changed from the Account section. Lost password:

```bash
npx tsx scripts/reset-password.ts admin@example.com   # prints a generated password
```

## Config

Environment variables, see [.env.example](./.env.example):

- `DATA_DIR` — database, site clones and certificates
- `ENCRYPTION_KEY` — encrypts stored passwords and tokens
- `SESSION_SECRET` — signs the session cookie
- `SESSION_COOKIE_SECURE` — `false` to allow the session cookie over plain HTTP (production marks it Secure by default)
- `TZ` — timezone for cron schedules
- `APP_URL` — public URL of the instance, for the links in notification mails and in Grist (optional)

### GitHub

Fine-grained personal access token restricted to the backup repos, with `Contents: read/write` and `Metadata: read`. Stored encrypted, used for pushes and releases. The "Test token" button of the GitHub section checks the token against GitHub and the push access to every site's repository; the commit author name and email are configured next to it.

> Backup repos must be **private**: they contain `wp-config.php` and the full database dump.

### Schedule

The Schedule & queue section has three cards. "Backup schedule" carries the default cron expression for the sites without one and the retention of the backups in the history; "Inventory schedule" the same two for the inventory runs; "Queue" the number of jobs that run at the same time, backups and inventories together. Above each expression a strip shows the rule in plain English and the next firing, both computed in the container's `TZ`; a short reminder of the cron syntax sits under the first one. A site can override both expressions from its own form.

### Notifications

The Notifications section of Settings has an SMTP block (host, port, TLS / STARTTLS / none, credentials, sender, recipients) and three switches. With "Failure Alerts" on, every failed backup sends a mail with the error, the dates and the last lines of the log, and a restart that interrupts backups sends one mail listing them. With "Inventory Alerts" on, a site whose inventory starts failing sends one mail, and no other until an inventory of that site succeeds again: inventories run every day. With "Inventory Changes" on, what the inventories find changed (see [Inventory changes](#inventory-changes)) is sent as one mail for all the sites, once the queue is empty. "Send test mail" checks the block before saving. The password is stored encrypted, no switch can be turned on while the block is incomplete, and notifications never affect a backup: a mail that cannot be sent is logged in the container output and shown on its alert (see [Alerts](#alerts)). The switches decide about the mails only, the alerts are raised either way.

### Storage

The Storage section of Settings lists the rules every backup applies, grouped by category, with a filter. A rule is a path from the web root (`wp-content/cache/` a folder, `error_log` that name in any folder, `*` within one name) and one of two actions: **Don't download** (never fetched: faster backups, not in any snapshot) or **Don't push to GitHub** (fetched into the local copy on the Reposite server, left out of the repository, latest version only). The defaults (archives of other backup plugins, caches, update leftovers, logs) can be edited or switched off, not deleted, and "Restore defaults" brings them back as shipped. Adding or editing a rule shows what its path matches in the local copies today. Any file over GitHub's 100 MB limit is kept out of GitHub whatever the rules say. The Storage tab of a site shows what its local copy holds (size, what is not on GitHub, growth since the previous backup and over 30 days), its largest files as the last backup saw them, its own rules, and a switch to turn a rule of Settings off for that site alone. The Large files page of the sidebar lists the largest files of every site; "Exclude…" on a row adds a rule for that file or its folder, for its site or every site, from the next backup. The list shows the last backup, so the file stays in it until then, marked as excluded from the next one.

### SharePoint List update

The app can update a date field in a SharePoint list after each backup.

1. Go to https://portal.azure.com, App Registrations, "New Registration"
2. Under "API Permissions" add the application permission SharePoint/Sites.ReadWrite.All
3. Generate a certificate:
```bash
openssl req -x509 -newkey rsa:2048 -keyout keytmp.pem -out cert.pem -days 365 -passout pass:HereIsMySuperPass -subj '/CN=reposite'
openssl rsa -in keytmp.pem -out key.pem -passin pass:HereIsMySuperPass
```
4. Upload `cert.pem` to the App Registration under "Certificates & secrets" and copy the thumbprint
5. Put `key.pem` in `$DATA_DIR/sp-certificates/`
6. Fill in the SharePoint section in Settings, then set the list item ID on each site

> Certificates expire and you will have to regenerate it every year!!

### Grist

The app can keep a [Grist](https://www.getgrist.com) document up to date with what it knows of each site: one row per site, and one row per installed component. The Grist section of Settings takes the address of the server, an API key (stored encrypted), the document ID and the ids of the two tables; the components table is optional.

The tables are yours: Reposite matches the row of a site on a `Domain` column, adds the row when no site has that domain, and then only writes the columns below, only when they exist, and only the cells whose value changed. It never deletes a row and never empties a cell it has no value for. A column you do not want is a column you do not create.

| Table | Column | Type | Content |
|---|---|---|---|
| Sites | `Domain` | Text | **required**, the key: host name alone, with or without `www.` |
| Sites | `Title`, `Url` | Text | written once, when Reposite adds the row |
| Sites | `CMS` | Text or Choice | `WordPress` or `PrestaShop`, written only while the cell is empty |
| Sites | `CmsVersion` | Text | version of the core |
| Sites | `InventoryAt` | DateTime | last complete inventory |
| Sites | `LastBackupAt` | DateTime | last successful backup |
| Sites | `LastBackupStatus` | Text or Choice | outcome of the last backup that ran: `success`, `error`, `cancelled` |
| Sites | `LastBackupUrl` | Text | last Release created by a backup |
| Sites | `RepositeUrl` | Text | page of the site in Reposite (needs `APP_URL`), emptied when the site is deleted |
| Components | `Site` | Reference to the sites table | **required** |
| Components | `Type` | Text or Choice | **required**: `core`, `plugin`, `mu-plugin`, `module`, `theme` |
| Components | `Slug` | Text | **required**, folder name of the component |
| Components | `Name`, `Version` | Text | as read by the inventory |
| Components | `PreviousVersion`, `VersionChangedAt` | Text, DateTime | filled when the version changes |
| Components | `Status` | Text or Choice | `installed`, or `removed` once the inventory no longer finds it |
| Components | `RemovedAt` | DateTime | when it went missing; the row stays, and is revived if the component comes back |

The column ids are fixed, their labels are free. "Test connection" reads the document without writing: it lists the columns each table lacks and the sites that have no row yet. A site is pushed at the end of each of its backups and inventories, and "Sync all now" pushes them all, for the first fill. A push that fails is shown in the section and made up for by the next one; it never affects a run.

The API key must reach Grist itself. Behind a login proxy (Authelia, Authentik...) the public address answers with a redirect to the login page, which the section reports: use the internal address of the server instead.

## How it works

The app runs the following steps for each site:

1. **Git clone or fetch** the backup repo and reset it on the remote default branch
2. **Cleanup leftover artifacts** — removes the SQL dumps, tokens and PHP scripts left by previous runs on the remote server, recognised by the exact names the app gives them (`db_<database>_<16 hex>.sql` for a dump): a file of the site is never deleted
3. **Token authentication** — generates a unique token, uploads its hash via FTP/SFTP
4. **Database dump** — uploads `backup-wp.php` to the site, triggers it via HTTPS with the token in a header. The PHP script self-deletes after execution
5. **Dump download & validation** — downloads the SQL file right away to `db.sql` at the root of the repo, verifies it is not empty and contains valid SQL, deletes it from the remote server
6. **Incremental download** — scans remote files and only downloads those that changed (different size or modification date). FTP uses a pool of 5 parallel connections, SFTP 3
7. **Inventory** — reads the CMS, plugin and theme versions from the files just downloaded, when the site has the inventory switched on (see [Inventory](#inventory))
8. **Git commit, tag & push** — one commit per run with a UTC tag (`YYYYMMDD-HHmmss`); nothing is committed when nothing changed
9. **GitHub release** — one release per backup on the tag, with the run stats
10. **SharePoint update** — updates the last backup date in the SharePoint list (optional)

## Security

- The web UI and API are behind a login: one admin account created at first run, session in a signed `httpOnly` cookie (7 days), no default credentials
- Login attempts are throttled per address and per account (5 failures, 15 minutes lockout). The address is the one the reverse proxy adds to `X-Forwarded-For`, which assumes a single proxy in front of the app; the account lock holds on the container port too, where a caller writes its own headers
- Changing the password, from the Account section or with `reset-password.ts`, ends every session opened with the old one
- Passwords and tokens are encrypted at rest (AES-256-GCM)
- The PHP script (`backup-wp.php`) is protected by a unique token generated per run, only its hash is stored on the server
- The token is deleted from the server as soon as it's validated
- The PHP script self-deletes after execution
- The dump filename is unguessable and the dump is deleted from the server right after download
- MySQL password is passed through the environment, never on the command line
- Git commands run without a shell, the GitHub token is handed to git through the environment and never appears in URLs, in `.git/config` or in logs
- A safeguard automatically cleans up orphaned artifacts at the start of each run

## Incremental vs full mode

By default, backups run in **incremental** mode:
- Compares size and modification date of each remote file with what they were at the last backup, recorded in a `.reposite-manifest` file committed with each snapshot: any copy of the repository (a fresh clone, a second machine) downloads only what changed on the site
- Only downloads new or modified files
- Deletes local files that no longer exist on the remote (skipped if part of the remote listing failed)
- Writes each download next to its destination and renames it once complete: a transfer that fails leaves the copy of the previous backup untouched, is named in the run log and is tried again at the next run
- Leaves out git metadata found on the site (the `.git` folder of a theme deployed by `git clone`): the files of such a folder are backed up like any other
- FTP scanning uses a pool of 5 parallel connections for faster listing
- Skips what is regenerable or foreign to the site, without even listing it: archives left by backup plugins (UpdraftPlus, All-in-One WP Migration, Duplicator, BackWPup, WPvivid), page caches (WP Rocket, W3 Total Cache, LiteSpeed, Divi), update leftovers, `debug.log` and `error_log`. These are the default rules of the [Storage](#storage) section, where each can be edited or switched off. Excluded entries are named in the run log.
- Keeps any file over GitHub's 100 MB limit out of the repository instead of failing the push: it stays in the local copy on the Reposite server (latest version only, no history) and the run log warns about it. The `.gitignore` of each repository has a block rewritten at every backup that lists what the snapshots lack and why; lines written by hand outside that block are kept. Only that `.gitignore`, at the root of the repository, decides what a snapshot leaves out: one shipped inside the site (a plugin's, a theme's) is backed up as a file and hides nothing.

The "Full download" option clears the local tree and downloads every file again. It fails without committing when part of the remote listing failed or a file could not be downloaded, so a partial snapshot never replaces a complete one.

## Inventory

Reposite reads what runs on each site: the CMS and its version, and every plugin, module and theme with its version. WordPress and PrestaShop (8.x) are recognised, from files only: `wp-includes/version.php` and the plugin and theme headers for WordPress, `app/AppKernel.php`, the module classes and each theme's `theme.yml` for PrestaShop. Nothing is executed or written on the site. Whether a plugin or a module is active lives in the database, so everything present in the files is listed.

It is read in two ways. Every backup reads it from the files it has just downloaded, without one more request to the site; a backup that could not download a file, or list a folder, skips it and says so in its log ("Inventory skipped: the sync was incomplete"), since a component read from a stale file would be reported wrong. An inventory run reads the same files from the live site: on its own schedule (every day at 04:00 by default, or the site's own expression), from the "Run inventory" button of a site, or from "Run all inventories". The site form has a switch for the inventory, independent from the one for the scheduled backups: a site can have one without the other, which is how a PrestaShop site is followed while its backup is not supported.

An inventory is complete or it is not stored: one file that cannot be read fails the run, and the previous inventory stays. The Inventory tab of a site shows the last reading. The Inventory page compares the sites, by site or by component (which versions of a plugin are installed, and on which sites), and shows in the warning colour a version older than the newest one seen across the sites.

### Inventory changes

Each inventory is compared with the previous one of the site. A plugin, a module or a theme that appeared or went is a change; a new version is not, updates being the ordinary life of a site.

On a WordPress site, an inventory run also watches what is not a component and can still run code. In six folders and no deeper (the web root, `wp-content`, and the root of `plugins`, `mu-plugins`, `themes` and `uploads`), it lists every file a web server may run or obey: `.php` and its variants (`.php5`, `.phtml`, `.pht`, `.phar`), `.htaccess` and `.user.ini`. Under `plugins`, `mu-plugins` and `themes` it also lists every folder that is not a plugin or a theme. The stock files of WordPress are part of the list: no file is called suspicious, what counts is the day a path appears or goes.

The first inventory of a site is stored without being compared with anything, and so is its first list of watched paths. A path that was already there that day never raises anything: the Changes tab of the site is where to read the whole list.

The watched paths describe the live site, not the backups. Only the inventory runs read them, on the site itself. A backup still compares the plugins and themes it reads from its files, but leaves the watched paths alone: its copy lacks what the storage rules exclude, so a path would look removed, then added again by the next inventory.

An inventory that finds changes raises one alert. The Changes tab of a site lists its changes and its watched paths, the Changes tab of the Inventory page lists the changes of every site.

## Alerts

The Alerts page keeps what the app has to tell: a failed backup, an inventory that starts failing, a backup interrupted by a restart, an inventory that changed. An alert is written first and mailed second, so it is there whatever the notification switches say and whatever became of its mail. Each one shows where its mail stands: sent, not sent with the reason, waiting for the next recap, or not due because its notification was off. The sidebar counts the open alerts and the bell of the header leads to them.

An alert stays open until an administrator acknowledges it, one at a time or all at once. The acknowledgement is one state for everybody, not one per user, and keeps who did it. Acknowledged alerts are deleted once past the retention of the backups, with their inventory changes; an open alert is never deleted.

## Multi-site support

Backups and inventories run through one queue with limited concurrency (configurable in Settings). Each run has its own log, stored with it and streamed live in the UI. A site can't have two jobs running at the same time, whatever they are. The History page lists the backups, or the inventories through its type filter, and filters by site and status; the site form has a "Test connection" button that lists the web root before saving.

Every site with scheduled backups is scheduled with node-cron, on its own cron expression or the global default (the 1st and the 15th at 02:00 by default), in the `TZ` timezone; its inventory is scheduled the same way on its own expression. Old runs are pruned daily once past their retention period, 90 days for the backups and 14 for the inventories by default; the last 5 of each kind are always kept for each site.

## Error handling

- A backup never crashes the app — every run ends with a status (`success`, `error`, `cancelled`) and its log
- SharePoint, Grist, release and inventory errors are non-blocking (backup is still considered successful)
- A failed inventory run leaves the previous inventory of the site in place
- A mail that cannot be sent is recorded on its alert; the recap of the inventory changes goes again with the next one, a failure mail is sent once
- Git errors are reported, the backup is marked as error
- On dump failure, remote files (PHP, token) are cleaned up, and so is a dump the script wrote without getting to name it (request timed out, response lost). A dump that could not be removed is a warning in the log: the next run clears it
- Runs interrupted by a restart are marked as error at next boot

## Debug

If something goes wrong with a site, delete `$DATA_DIR/files/your-site` and re-run the backup. It will clone the repo and do a full download.

To look at what the sync would do without touching the remote or the clone:

```bash
npx tsx scripts/smoke-sync.ts your-site.com   # scan + plan, read-only
```

To read the inventory of a site without storing anything:

```bash
npx tsx scripts/smoke-inventory.ts your-site.com   # CMS, plugins, themes and versions, read-only
```

To try the Grist push against a throwaway Grist instead of a real document (the data lands under `data/`, which git and the image build ignore):

```bash
docker run -d --name grist-dev -p 127.0.0.1:8484:8484 \
  -v "$PWD/data/grist-dev:/persist" \
  -e GRIST_SESSION_SECRET=dev-only -e GRIST_DEFAULT_EMAIL=dev@example.com \
  gristlabs/grist:stable
```

Open `http://localhost:8484`, create a document with the two tables (or import a copy of a real one), create an API key in the profile settings, then fill the Grist section with `http://localhost:8484`, the key and the Document ID of that document. `docker stop grist-dev` and `docker start grist-dev` keep it across sessions; `docker rm -f grist-dev` and deleting `data/grist-dev` remove it.

## Deploy (Docker)

The image is built by GitHub Actions and published on GHCR as `ghcr.io/dewwwe-site-saves/reposite`: `staging` on every push to `main` that changes more than documentation, `latest` and `X.Y.Z` on version tags, `<branch>` when the workflow is run by hand. It runs as an Arcane project whose compose file is [docker-compose.yml](./docker-compose.yml), unchanged; any Compose-based manager works the same way. The project's `.env` carries everything host-specific:

- `ENCRYPTION_KEY`, `SESSION_SECRET` — `openssl rand -hex 32` each
- `REPOSITE_DATA` — host directory mounted on `/data`
- `REPOSITE_SUBNET` — a free `/29` for the stack network
- `REPOSITE_PORT` — host port (default `3000`), `PUID` / `PGID` (default `1000`), `TZ`, `REPOSITE_TAG` (default `latest`)
- `APP_URL` — public URL of the instance, optional, for the links in notification mails and in Grist

The container runs as `PUID:PGID`: the entrypoint makes the data directory theirs, applies the migrations and starts the server. Health is reported on `/api/health`. Updates follow the releases: when the repository has an `ARCANE_WEBHOOK_URL` secret (an Arcane webhook of type "redeploy", reachable from GitHub), the workflow calls it once the image of a version tag is pushed, and the project is pulled and redeployed. A push to `main` never touches the host. Without the secret, pull and redeploy from Arcane by hand. Put the app behind an HTTPS reverse proxy (an SSO gateway in front of it works, the app keeps its own login).

First run: open the app, create the admin on `/setup`, fill in Settings (commit author, GitHub token, SharePoint). To import the sites of a legacy `config.json`, copy it into the data volume, run the import in the container as the app user, then delete it (it holds cleartext passwords):

```bash
docker cp config.json Reposite-App:/data/config.json
docker exec -u 1000 Reposite-App npx tsx scripts/import-config.ts /data/config.json
docker exec Reposite-App rm /data/config.json
```

Lost password in Docker:

```bash
docker exec -u 1000 Reposite-App npx tsx scripts/reset-password.ts admin@example.com
```

Existing clones can be moved into `/data/files/<repo>` while the container is stopped: the entrypoint fixes their ownership at the next boot and the engine resets their remote URL at the next run.

Local build, to check the image before pushing:

```bash
docker build -t reposite:local .
docker run --rm -p 3000:3000 -v "$(mktemp -d):/data" -e ENCRYPTION_KEY=$(openssl rand -hex 32) -e SESSION_SECRET=$(openssl rand -hex 32) -e SESSION_COOKIE_SECURE=false reposite:local
```

## Versioning & Releases

Versions are git tags. Pushing an annotated `vX.Y.Z` tag makes GitHub Actions build the image with that version, tag it `latest`, and create a GitHub Release whose notes list the commits since the previous tag. A tag with a suffix (`v2.1.0-beta.1`) is a pre-release.

```bash
git tag -a v3.1.0 -m "v3.1.0 - Site inventory"
git push origin v3.1.0
```

## Roadmap

What comes next, and the checks still pending on the production instance, live in [ROADMAP.md](./ROADMAP.md).
