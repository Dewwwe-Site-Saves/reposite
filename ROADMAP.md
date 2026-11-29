# Roadmap

The app is in production since 2026-09-06. This file tracks what is left to verify on the running instance and what comes next. Items move from "Ideas" to "Next" when they get a design, and out of this file when they ship (the README keeps the list of what the app does).

## Checks pending on the production instance

Everything below is code that exists and is covered by tests, but has not yet been exercised end to end on the deployed instance.

- [ ] One backup for the last remaining site: every other site has succeeded at least once (history of 2026-11-01). This one sits on a host where `exec()` is disabled, so the dump helper answers `exec_disabled` and the run stops before the file sync; it passes once the PHP dump fallback below exists
- [ ] A run with nothing changed on the remote: no commit, no tag, no Release, status `success`. Two runs in a row on 2026-11-29 downloaded 0 files but still committed, since the dump always differs: the `Dump completed on` footer of mysqldump (gone since the helper passes `--skip-dump-date`), then whatever WordPress writes on its own (transients, cron option, sessions), so on a live WordPress site this case may never occur
- [ ] A container restart during a run: the next scheduled run goes through after the sweep (the sweep itself passed locally on 2026-09-06: the backup was marked `error` "Interrupted by server restart" and the "interrupted" mail arrived)
- [ ] Inventory, alert: a site whose inventory fails (wrong password on a test site) sends one mail, and none the following day
- [ ] Notifications, partial refusal: a bogus recipient next to a valid one shows as refused in the test result and as a warning in the container log (not testable with the current SMTP relay: it accepts every recipient at submission time, `250 2.0.0 OK: queued as …`, and bounces later, so the test shows every address as accepted)
- [ ] Grist, push: a removed plugin gets `Status` `removed` and `RemovedAt` (the in-place version update and the day without write were seen working on 2026-11-29)
- [ ] Grist, failure: with the server unreachable, the run still succeeds, the Sync status card names the failing site, and the next job of that site clears it
- [ ] Storage, first deployment: the boot log says 14 default storage rules were added; the first backup of each site commits the managed `.gitignore` block and `.reposite-manifest`, the next one downloads nothing for an unchanged site; the Storage tab and the Large files page show the figures of that backup
- [ ] Snapshots, first backup after the fix: a site with a plugin or theme that ships its own `.gitignore` logs "Added despite a .gitignore inside the site: N files" once and commits them (a larger snapshot than usual, then nothing); a site with a folder deployed by `git clone` logs "Skipped …/.git/: git metadata", and a folder committed as an empty submodule so far comes back as its files
- [ ] Storage, file over 100 MB: the run succeeds with a warning naming the file, the file is in the `.gitignore` block and not in the repository, the Large files page flags it
- [ ] Grist, deletion: deleting a site empties its `RepositeUrl` and nothing else

## Next

Features with a rough design, in the order they are likely to be built.

- [ ] **SharePoint removal**. The Grist push now carries what the SharePoint step did, and more: once it has run in production for a while, the SharePoint section, `lib/engine/sharepoint.ts`, `Site.spListItemId`, the `sp*` settings and the `@pnp/*` dependencies (with MSAL) can go, by a migration.
- [ ] **Hack detection**. PHP in `wp-content/uploads`, suspicious patterns, core checksum verification via `api.wordpress.org`. Adds `hackAlert` / `hackDetails` columns by migration. Alerts go out through the notification mails, as a second switch next to "Errors". Scope, settled on 2026-11-29: the scan of a live site is a job kind of its own (like `inventory`) that lists the whole remote tree and never applies the backup exclusions, since caches and update folders are where malware hides; it flags suspects from the listing alone (PHP under `uploads/`, `cache/`, `upgrade/`, recent changes in core) and reads only those remotely. It can also run retroactively on an old snapshot (a tag), whose scope is then what that backup holds: excluded files and files kept out of GitHub are not part of it.
- [ ] **Multi-user and audit log**. Two halves of one feature: identity per person, then a trace of who did what. Identity comes from the SSO gateway in front of the app (Authelia forward-auth headers `Remote-User` / `Remote-Email` / `Remote-Groups`): the user row is created on first visit, the role derived from the group, the mode enabled explicitly by an env var and the headers trusted only behind a shared secret set by the reverse proxy, since the container port is reachable from the LAN. No OIDC client, no new dependency. The audit log is an `AuditEvent` table written from every mutating handler and from the queue (who queued or cancelled a backup), with a page in Settings. `viewer` role enforced through `requireRole`.
- [ ] **Password managers offer to save secrets**. Bitwarden still offers to save a password when the SMTP settings or a site form are saved with a password typed in (seen on 2026-11-29), despite `data-bwignore` on `SecretField` and `SecretInput`: the attribute seems to keep autofill out but not the save prompt, which is raised on the form submit (cause not confirmed). Candidates: no `<form>` submit (save through a button handler), or the masked field kept out of the form, to check against Bitwarden, 1Password and Chrome.
- [ ] **Retry on transient remote errors**. FTP hosts sometimes answer "temporarily unavailable" for a few seconds and the run fails on the first such error (issue #5). Connecting already retries (`openClient` in `lib/engine/remote/connect.ts`, added after a host closed the socket right after login on 2026-09-22); what remains is a retry of a listing or a download mid-transfer on a live connection, and a reconnection when the connection dies during the dump step, with the retries counted in the run stats.
- [ ] **Database dump without `exec()`**. `helpers/backup-wp.php` shells out to `mysqldump` and gives up with `exec_disabled` on hosts that disable `exec()`, which leaves such a site with no backup at all since the dump failure ends the run. Fallback in the helper itself: a dump written through `mysqli` (`SHOW CREATE TABLE`, rows read unbuffered and written as batched `INSERT`s), used when `exec()` is missing or `mysqldump` is not found, with a header the validation in `lib/engine/dump.ts` accepts and the method named in the run log.
- [ ] **Design pass on the UI, remaining screens**. The shell (sidebar, header, page header) and Settings now follow the Figma file; History follows it too, adapted to runs (its Security column waits for the hack detection, its Size column has no data behind it, and a Core column would show today's version on a past run); the dashboard, the sites table and the log modal still carry the prototype layout. The sites table is the natural next one: the design's History frame is in fact a list of sites, one row each with its last backup and its next run. Also left: phone layout, empty states, and the live log modal on small screens.
- [ ] **Breadcrumbs**. A trail above the header of every page that sits below another one, as the design draws it on a site (`← Sites / example.com`): a site and its tabs, its edit form, the settings sections, the two inventory views. One component fed by each layout, since the layouts already know where they are; the back arrow goes one level up, not to the previous page.
- [ ] **Real backup progress**. The sidebar card and the queue only know `pending` / `running`: its bar is indeterminate because no step and no percentage exist. Needs a step label and a count on the job (engine, `lib/jobs/queue.ts`, a `Job` column by migration) surfaced by `/api/status`.
- [ ] **Command palette (⌘K)**. The header carries the search field of the design, inert for now: no handler, no index. Should search sites, backups and schedules.
- [ ] **Notifications panel**. The header bell is drawn and disabled. Needs a feed of recent failures and swept runs, which the `Job` table already holds.
- [ ] **The settings sections the design has and the app does not**: Users and Security (both part of the multi-user item above), Preferences, and a Danger zone. The nav in `components/settings/SettingsNav.tsx` lists only the sections that exist, these are added to it as they land.
- [ ] **Repo history retention**. Keep the last N Releases per site and drop older snapshots. Deleting tags and Releases alone does not free space on GitHub; reclaiming it means re-rooting the branch (new orphan commit from the current tree, force push, GitHub runs gc later). Needs a setting per site and a dry-run report before the first real run.
- [ ] **Restore**. Pick a Release or tag, upload files over FTP/SFTP, `restore-db.php` with the same token scheme, automatic pre-restore backup.
- [ ] **CSP and origin checks**. The baseline headers are set in `next.config.js` (no `X-Powered-By`, `X-Frame-Options`, `nosniff`, `Referrer-Policy`) and the `next=` parameter of the login page only follows a local path (`safeNext`). Left: a Content-Security-Policy, which needs nonces for the inline scripts Next injects; `APP_URL` (already read by `lib/env.ts` for the mails) as the trusted origin, mutating API requests having to carry a matching `Origin` (CSRF); the cookie `Secure` flag derived from its scheme instead of `SESSION_COOKIE_SECURE`.

## Ideas

Not designed yet, kept so they are not forgotten.

- [ ] **More notification channels and events**: success digest (daily or per run), Discord and Slack webhooks, per-site recipients. Each event is one more switch in the Notifications block of Settings.
- [ ] **Inventory, next steps**: whether a plugin or a module is active (the `active_plugins` option is in the dump the backup already holds), PrestaShop 1.7 and 9 checked against real trees, the latest published version of each component next to the installed one, and a log modal that drops the backup statistics for an inventory run.
- [ ] **Per-site commit identity**: optional `Site.commitName` / `Site.commitEmail` overriding the global identity from Settings, for a client repo that must show the client's own author. Site form gets an "Override commit author" toggle; `lib/db.ts` merges site, then settings, then default when building the `GithubConfig`.
- [ ] **Repo auto-creation** from the site form through the GitHub API (private repo, README).
- [ ] **API tokens** for external triggers (webhooks, curl) without a browser session.
- [ ] **SSH remotes** as an alternative to the HTTPS token (app-generated key shown in Settings).
- [ ] **Restic backend** instead of git (deduplication, encryption, retention).
- [ ] **WP-CLI dump** for sites with SSH access (`wp db export`).
- [ ] **Prestashop / Drupal** dump scripts.
- [ ] **Multi-arch image** (`linux/arm64`) if the host ever changes.
- [ ] **Diff viewer** between two backups, size tracking and storage alerts.
- [ ] **File explorer**: browse the tree of a given backup (Release or tag) from the UI, view or download a single file, entry point for a per-file restore. Read from the local clone via `git ls-tree` / `git show`, no extra storage.
- [ ] **Structured logs**: log lines carry a level and a step (scan, download, dump, commit, push, sharepoint); the live log modal and the backup detail page get level filters and a per-step timeline with durations.
- [ ] **Backup integrity verification**: checksum of each downloaded file against the remote when the protocol allows it.
- [ ] **Integration tests** against a local FTP/SFTP container.
- [ ] **`apple-icon.png`**. `app/icon.svg` covers the browser tab; iOS wants a raster icon that Next does not derive from an SVG.
- [ ] **Tokens for the log panel**. `components/LogModal.tsx` keeps a hardcoded terminal palette (`bg-slate-950`, `text-red-400`) outside the token system. Deliberate for now; a `--terminal-*` set would bring it back in.
- [ ] **Rename the remote artifacts** (`dewwwe-backup.php`, `.dewwwe-backup-token`) to a product name. Only once no host carries leftovers under the old names, since the cleanup step at the start of each run looks for them.
