# Telemetry receiver

The Cloudflare Worker that receives the app's anonymous install and update counts, its daily
active message, its daily control counts and where its settings stand. What the app sends and when is in
[the guide](../../docs/guide.md#anonymous-usage-counts); the sender is `apps/host/services/telemetry.ts`, the
tables are in `schema.sql`, and the message shapes are in `packages/protocol/telemetry.ts` and
`packages/protocol/telemetry-settings.ts`.

What it keeps:
- The settings snapshot holds only allowlisted enums, booleans and bounded numbers, never raw
  user-entered strings or account identifiers.
- The country is the two characters Cloudflare works out from the sender's address
  (`request.cf.country`), and nothing finer (no city, region or network).
- The Worker never reads the sender's address or any header other than the content type, and
  Workers Logs are off (`wrangler.toml`), so no request log keeps the address either.

The `narrow` and `wide` maps also take one bucket per successful PC open way: `open_by_account_key`,
`open_by_saved_pairing`, `open_by_saved_fallback` (the saved pairing worked after the PC refused the
account key) and `open_by_join` (a new pairing), counted per session opened. Before removing a way,
both widths in `counts` must show zero use for versions that record it; missing rows are not zero.
`open_by_saved_fallback` happens mostly on old PCs that send no such counts, so it also needs every
install below 0.5.7 (the first that takes the account key) gone from `active`.

`host`, beside `narrow` and `wide`, is what ran without a page: the SDK and MCP, tasks between agents, the browser an
agent drives, the visits of a device that may only watch, and the messages that waited in Ovis's queue. An app that counts the features always sends it, empty when nothing
ran, so a row where it is `NULL` is from an older app and says nothing of any of them. A row with `host` alone is a day
nobody opened the app: leave it out when you count days of use of the app itself. Which counter belongs to which feature
is in `scripts/telemetry-features-report.ts`.

`next_narrow` and `next_wide` are the same as `narrow` and `wide`, of the new client (`next/`, at `/next`): `narrow` and `wide`
stay today's client, so they compare with every earlier release. Each is `NULL` on a day that client was not opened at that
width. In `active.usage`, `next_surfaces` beside `surfaces` says which kinds of screen the new client was opened on; an app
that sends no `next_surfaces` did not count the new client. `to_next` and `to_today` count how often somebody went from one
client's page to the other's, on the side of the page they came to. Neither says why.

`setting_states` holds one row per install: which settings were changed on a phone and on a computer,
and whether each stayed so. Every setting has a name in
`packages/protocol/telemetry-settings.ts`. Apps up to 0.5.19 tell of them. The states:

- `tried`: changed, and back at its default before the app was opened with it on 3 days
- `gave_up`: opened with it on 3 days or more, and back at its default since
- `new`: away from its default, opened with it on fewer than 7 days so far
- `kept`: away from its default, opened with it on 7 days or more

A setting in no state was never changed. `before` names those that already differed when counting
began on that device: chosen earlier, or left over from an older default, so nobody knows when or why;
one of them that goes back to its default is `gave_up` however few days were counted. A setting shared
by all devices is one choice, told once for phones and once for computers. The days are of the setting
being away from its default, whichever value it had; `values` has the fixed word of the last one.

In the report, `could` is the number of installs whose app knew the setting as it is meant now (their
`list` is at least the setting's `since`) and was opened on that kind of device in the last 28 days.
With none of those it says `not known`; a 0 means that they could have told of it and none did. The use
of what a setting offers is asked only of days sent by the app version that told of the settings.

## Deploy

Prepare the database before deploying the Worker, then release the app version that sends
snapshots only after the Worker is deployed. On a brand-new database, create it and apply the
schema:

```sh
cd apps/telemetry
bunx wrangler login
bunx wrangler d1 create herdr-web-ui-telemetry   # done once: its database_id is in wrangler.toml; only a new account repeats it
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --file schema.sql
```

`schema.sql` does not add columns to an existing table. On an existing database, add what is
missing, in this order, before deploying a Worker that writes it (`worker.test.ts` runs these exact
statements, so keep them in step with `schema.sql`):

```sh
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE events ADD COLUMN country TEXT"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE events ADD COLUMN settings TEXT"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "CREATE TABLE IF NOT EXISTS active (day TEXT NOT NULL, install_id TEXT NOT NULL, version TEXT NOT NULL, os TEXT NOT NULL, arch TEXT NOT NULL, install_method TEXT NOT NULL CHECK (install_method IN ('plugin','managed','source')), country TEXT, harnesses TEXT NOT NULL CHECK (json_valid(harnesses)), PRIMARY KEY (day, install_id)); CREATE INDEX IF NOT EXISTS active_day ON active (day);"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE active ADD COLUMN usage TEXT CHECK (usage IS NULL OR json_valid(usage))"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE events ADD COLUMN runtime TEXT CHECK (runtime IS NULL OR runtime IN ('herdr', 'herdr-core'))"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE active ADD COLUMN runtime TEXT CHECK (runtime IS NULL OR runtime IN ('herdr', 'herdr-core'))"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL, install_id TEXT NOT NULL, version TEXT NOT NULL, narrow TEXT CHECK (narrow IS NULL OR json_valid(narrow)), wide TEXT CHECK (wide IS NULL OR json_valid(wide)), PRIMARY KEY (day, install_id)); CREATE INDEX IF NOT EXISTS counts_day ON counts (day);"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "CREATE TABLE IF NOT EXISTS setting_states (install_id TEXT NOT NULL PRIMARY KEY, day TEXT NOT NULL, version TEXT NOT NULL, phone TEXT CHECK (phone IS NULL OR json_valid(phone)), computer TEXT CHECK (computer IS NULL OR json_valid(computer))); CREATE INDEX IF NOT EXISTS setting_states_day ON setting_states (day);"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE counts ADD COLUMN host TEXT CHECK (host IS NULL OR json_valid(host))"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE counts ADD COLUMN next_narrow TEXT CHECK (next_narrow IS NULL OR json_valid(next_narrow))"
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE counts ADD COLUMN next_wide TEXT CHECK (next_wide IS NULL OR json_valid(next_wide))"
```

The ALTERs keep existing rows; a new column reads `NULL` on them.

For 0.6 the order is: the last four statements above (`setting_states`, `host`, `next_narrow`, `next_wide`) on the staging
database, the Worker on staging, one message of each kind there and read back, the same four on production, the Worker on
production, then the release. The database first, because the new Worker writes the new columns; the Worker before the app,
because the one deployed today refuses a message with a field it does not know. The new Worker takes everything the one
before it took: `worker.test.ts` sends it what 0.5.17 to 0.5.19 send. An app released too early loses its counts only after
14 days, but its daily active message after two.

A Worker change goes to staging first: the `staging` environment in `wrangler.toml` is the same
Worker with a database of its own, `herdr-web-ui-telemetry-staging`, at
`https://herdr-web-ui-telemetry-staging.<account>.workers.dev`, which no app sends to. Post the new
message there and read it back before deploying to production. A new table or column goes to the staging
database first too: the same statement with `herdr-web-ui-telemetry-staging --env staging`. On a new account, create that
database once, put its `database_id` in `[[env.staging.d1_databases]]` in `wrangler.toml`, and apply
the schema; then deploy:

```sh
bunx wrangler d1 create herdr-web-ui-telemetry-staging   # a new account only
bunx wrangler d1 execute herdr-web-ui-telemetry-staging --env staging --remote --file schema.sql   # a new staging database only
bunx wrangler deploy --env staging
```

After the database is ready and staging took the change, deploy the Worker and then release the
app version that sends snapshots:

```sh
bunx wrangler deploy
```

Then record the deploy with `bun scripts/release-guards.ts --worker-deployed` and commit
`apps/telemetry/deployed.json`: a release whose Worker sources differ from the recorded ones fails. Any
edit to `apps/telemetry/worker.ts`, `packages/protocol/telemetry.ts` or `packages/protocol/telemetry-settings.ts` counts,
comments included, so a redeploy that changes nothing is sometimes the price.

The Worker answers at `https://herdr-web-ui-telemetry.<account>.workers.dev/v1/events`, and
`TELEMETRY_URL` in `apps/host/services/telemetry-records.ts` must name that address, and `ACTIVE_URL`, `COUNTS_URL` and `SETTINGS_URL`
beside it the same Worker's `/v1/active`, `/v1/counts` and `/v1/settings`: a Worker on another account changes all four. `OVIS_TELEMETRY_URL` does not
exist on purpose: an install cannot be pointed elsewhere by its environment.

The Worker and its D1 database keep the `herdr-web-ui-telemetry` name they had before Ovis took its
name: installs already send to that address, and a D1 database cannot be renamed.

## Reading the counts

After `bunx wrangler login` from `apps/telemetry/`, run
`bun scripts/telemetry-report.ts --out ~/telemetry-report.md` from the repository root (write it outside the tree:
it holds counts no one has published; `telemetry-report*.md` and `*.html` at the root are ignored by git for a
slip). It runs the installs, active installs, agent kinds, screens, ways in, prompt answers, countries,
the last 7 finished days' button counts, how each feature was used in the last 28 (`scripts/telemetry-features-report.ts`), the new screens beside today's (`scripts/telemetry-screens-report.ts`) and what became of every setting (`scripts/telemetry-settings-report.ts`), and writes them as one report; `--html <file.html>` also
writes them as one page with the shares drawn as bars. Under about ten installs a share is noise.

The queries below are for reading by hand; `worker.test.ts` runs the share, country, settings and
theme queries against a real table. Run each from `apps/telemetry/`:

```sh
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "<query>"
```

```sql
-- active installs per calendar month
SELECT strftime('%Y-%m', day) AS month, COUNT(DISTINCT install_id) FROM active GROUP BY month ORDER BY month;
-- panes per kind of agent an Ovis server started and the others, summed over each install's most at once per day,
-- the last 7 days (rows from newer apps only)
SELECT kind.key AS agent, SUM(json_extract(kind.value, '$.ovis')) AS ovis, SUM(json_extract(kind.value, '$.other')) AS other
FROM active CROSS JOIN json_each(active.usage, '$.agents') AS kind
WHERE active.day >= date('now', '-6 days') AND json_type(active.usage, '$.agents') IS NOT NULL
GROUP BY kind.key ORDER BY ovis + other DESC;
-- installs per kind of agent and major.minor version in the last 30 days
SELECT kind.key AS agent, version.value AS version, COUNT(DISTINCT active.install_id) AS installs
FROM active CROSS JOIN json_each(active.usage, '$.agents') AS kind CROSS JOIN json_each(kind.value, '$.versions') AS version
WHERE active.day >= date('now', '-29 days')
GROUP BY kind.key, version.value ORDER BY agent, installs DESC;
-- install-days per answer way and bucket in the last 7 days (1: 1-2, 2: 3-9, 3: 10-29, 4: 30 or more)
SELECT way.key AS way, way.value AS bucket, COUNT(*) AS install_days
FROM active CROSS JOIN json_each(active.usage, '$.answers') AS way
WHERE active.day >= date('now', '-6 days')
GROUP BY way.key, way.value ORDER BY way, bucket;
-- share of installs that used each counter at least once in the last 7 finished days, per width, among
-- installs that sent counts at that width; a bucket's lower bound is 1, 3, 10 or 30 uses that day
SELECT width, item.key AS counter, COUNT(DISTINCT c.install_id) AS installs,
  ROUND(100.0 * COUNT(DISTINCT c.install_id) / (SELECT COUNT(DISTINCT install_id) FROM counts WHERE day >= date('now', '-7 days') AND day < date('now') AND (CASE width WHEN 'narrow' THEN narrow ELSE wide END) IS NOT NULL), 1) AS percent
FROM (SELECT 'narrow' AS width UNION ALL SELECT 'wide') AS w
JOIN counts c ON (CASE w.width WHEN 'narrow' THEN c.narrow ELSE c.wide END) IS NOT NULL
CROSS JOIN json_each(CASE w.width WHEN 'narrow' THEN c.narrow ELSE c.wide END, '$.counts') AS item
WHERE c.day >= date('now', '-7 days') AND c.day < date('now')
GROUP BY width, counter ORDER BY width, installs DESC, counter;
-- installs per country, each counted once under the last country it was seen in; NULL is an
-- install never seen with one (heard from only before the country was kept, or never named one)
SELECT country, COUNT(*) FROM (
  SELECT (SELECT country FROM events WHERE install_id = e.install_id AND country IS NOT NULL ORDER BY rowid DESC LIMIT 1) AS country
  FROM events e GROUP BY install_id
) GROUP BY country ORDER BY 2 DESC;
-- installs per version they last reported
SELECT version, COUNT(*) FROM (SELECT install_id, MAX(version) AS version FROM events GROUP BY install_id) GROUP BY version ORDER BY version;
-- OS, architecture and install method
SELECT os, arch, install_method, COUNT(DISTINCT install_id) FROM events GROUP BY os, arch, install_method;
-- active installs per terminal runtime and install method, the last 7 days
SELECT runtime, install_method, COUNT(DISTINCT install_id) FROM active WHERE day >= date('now', '-6 days') GROUP BY runtime, install_method;
-- values of every setting in the last non-NULL snapshot per install; installs with no snapshot
-- are excluded, and a later event with settings=NULL does not replace a prior snapshot
WITH latest_settings AS (
  SELECT install_id, settings,
    ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY rowid DESC) AS recency
  FROM events
  WHERE settings IS NOT NULL
)
SELECT setting.key, setting.type, setting.value, COUNT(*) AS installs
FROM latest_settings
CROSS JOIN json_each(latest_settings.settings) AS setting
WHERE latest_settings.recency = 1
GROUP BY setting.key, setting.type, setting.value
ORDER BY setting.key, installs DESC, setting.type, setting.value;
-- a focused distribution using json_extract: theme in each install's last non-NULL snapshot
WITH latest_settings AS (
  SELECT install_id, settings,
    ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY rowid DESC) AS recency
  FROM events
  WHERE settings IS NOT NULL
)
SELECT json_extract(settings, '$.theme') AS theme, COUNT(*) AS installs
FROM latest_settings
WHERE recency = 1
GROUP BY theme
ORDER BY installs DESC, theme;
```

`MAX(version)` compares text, which orders `0.10.0` before `0.9.0`; read the version table with
that in mind once a part reaches two digits.

Anyone can post an event that passes the checks, so the counts are a trend, not an audit.
