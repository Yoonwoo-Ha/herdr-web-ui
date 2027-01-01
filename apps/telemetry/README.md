# Telemetry receiver

The Cloudflare Worker that receives the app's anonymous install and update counts, its daily
active message, its daily control counts and where its settings stand. What the app sends and when is in
[the guide](../../docs/guide.md#anonymous-usage-counts); the sender is `apps/host/services/telemetry.ts`, the
tables are in `schema.sql`, and the message shapes are in `packages/protocol/telemetry.ts` and
`packages/protocol/telemetry-settings.ts`.

What it keeps:
- The settings snapshot, which apps before 0.6 send, holds only allowlisted enums, booleans and bounded numbers, never raw
  user-entered strings or account identifiers.
- The names of controls and settings are the app's: it sends only those of its own lists
  (`packages/wire/counted.ts` and `apps/host/services/telemetry-settings.ts`). The Worker takes each that is written as a
  name is and drops anything else, so a button or a setting that comes or goes needs no deploy.
- The country is the two characters Cloudflare works out from the sender's address
  (`request.cf.country`), and nothing finer (no city, region or network).
- The Worker never reads the sender's address or any header other than the content type, and
  Workers Logs are off (`wrangler.toml`), so no request log keeps the address either.

In `counts`, `next_narrow` and `next_wide` are what was used on the screens of 0.6 and what stood there, in a window at most
640 pixels wide and in a wider one. Each is `NULL` on a day Ovis was not opened at that width. `host` is what ran without
a page: the SDK and MCP, tasks between agents, the browser an agent drives, the visits of a device that may only watch, and
the messages that waited in Ovis's queue. An app that counts them always sends it, empty when nothing ran. A row with `host`
alone is a day nobody opened the app: leave it out when you count days of use of the app itself. `narrow` and `wide` are of the
screens before 0.6, which had other controls and other names, such as `open_by_account_key` for how a PC was opened; do not add
them to the others. In `active.usage`, `next_surfaces` and `surfaces` say in the same way on which kinds of screen each was opened.

`setting_states` holds one row per install: which settings were changed on a phone and on a computer,
and whether each stayed so. Apps from 0.6 on tell of them. The states:

- `tried`: changed, and back at its default before Ovis was looked at with it on 3 days
- `gave_up`: looked at with it on 3 days or more, and back at its default since
- `new`: away from its default, looked at with it on fewer than 7 days so far
- `kept`: away from its default, looked at with it on 7 days or more

A setting in no state was never changed. `before` names those that already differed when counting
began on that device: chosen earlier, or left over from an older default, so nobody knows when or why;
one of them that goes back to its default is `gave_up` however few days were counted. A setting shared
by all devices is one choice, told once for phones and once for computers. The days are of the setting
being away from its default, whichever value it had, and the one it was changed on is the first; `values` has the fixed word of
the last one.

In the report, `could` is the number of installs whose app knew the setting as it is meant now (their
`list` is at least the one the setting has counted from, `sinceOf`) and was opened on that kind of device in the last 28 days.
With none of those it says `not known`; a 0 means that they could have told of it and none did. The use
of what a setting offers is asked only of days sent by the app version that told of the settings.

## Deploy

Prepare the database before deploying the Worker, then release the app version that sends
something new only after the Worker is deployed. On a brand-new database, create it and apply the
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
because the one before refuses a message with a field it does not know. The new Worker takes everything the one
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
app version that needs it:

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
the last 7 finished days' button counts of the screens before 0.6, what became of every setting (`scripts/telemetry-settings-report.ts`)
and what of the screens is used (`scripts/telemetry-use-report.ts`), and writes them as one report; `--html <file.html>` also
writes them as one page with the shares drawn as bars. Under about ten installs a share is noise.

To find what could go, begin with **Every part of the screens**: what the fewest installs used in the last 28 days stands
first, and among those what the most of them saw. **Every control** has the same for each button, menu entry, field and
shortcut, and **Every setting** has the ones nobody keeps first. Of a setting that is on as it comes, a change is turning it off.

Settings list 2 adds the choices restored from 0.5.19. In **Every setting**, keep `already`
separate from new adoption. A user may have made that choice before the update. In **Every control**,
`preference_*` compares a row being shown with an explicit choice. A shared value arriving from
another device does not count as a press. For behavior after the choice, check `composer_held_followup`,
`composer_chat_key`, `list_background`, `list_helpers`, `chat_unfold_work` and `link_local_tab` or
`link_local_panel`. The picker has `settings_font_browse`, `settings_font_search` and `settings_font_pick`.
The report contains no font names, searches, key values, links, workspace names or message text.
Theme IDs are limited to built-in names. No report can distinguish an unchanged default from
a deliberate decision to keep it without ever touching the control.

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
