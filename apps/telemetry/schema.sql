-- One row per install, event and version: a replayed event is ignored (INSERT OR IGNORE).
-- No address, no time of day, nothing about the user's terminals or files. Of where an event
-- came from, only the country (two characters, as Cloudflare names it); NULL in rows from
-- before it was kept. settings is a complete, validated JSON snapshot or NULL until one is sent.
-- A table made before either column gets it from README.md's ALTERs, as does one made before
-- runtime (the terminal runtime the sender's server serves, NULL from senders before it).
CREATE TABLE IF NOT EXISTS events (
  day TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('install', 'update')),
  install_id TEXT NOT NULL,
  version TEXT NOT NULL,
  previous_version TEXT,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  install_method TEXT NOT NULL CHECK (install_method IN ('plugin', 'managed', 'source')),
  country TEXT,
  settings TEXT CHECK (settings IS NULL OR json_valid(settings)),
  runtime TEXT CHECK (runtime IS NULL OR runtime IN ('herdr', 'herdr-core')),
  UNIQUE (install_id, event, version)
);
CREATE INDEX IF NOT EXISTS events_day ON events (day);

-- One row per install and UTC day a browser visited (day is the visit's, even when the message
-- arrived later). A later message that day replaces version and harnesses (the kinds of coding
-- agents seen, a sorted JSON array from packages/protocol/telemetry.ts TELEMETRY_HARNESSES) and usage (the
-- day's TelemetryUsage as JSON: kinds of screen, ways in, and counts, and from newer senders the panes per kind of
-- agent by who started them, their major.minor versions and the answers per way; NULL from senders before it).
-- In usage, next_surfaces are the kinds of screen on which the screens of 0.6 were opened, and surfaces those of the screens before them.
CREATE TABLE IF NOT EXISTS active (
  day TEXT NOT NULL,
  install_id TEXT NOT NULL,
  version TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  install_method TEXT NOT NULL CHECK (install_method IN ('plugin', 'managed', 'source')),
  country TEXT,
  harnesses TEXT NOT NULL CHECK (json_valid(harnesses)),
  usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
  runtime TEXT CHECK (runtime IS NULL OR runtime IN ('herdr', 'herdr-core')),
  PRIMARY KEY (day, install_id)
);
CREATE INDEX IF NOT EXISTS active_day ON active (day);

-- One row per install and finished UTC day whose counts were sent (POST /v1/counts), kept as first
-- received. version is the app's that day. narrow and wide are each that width's counts as JSON
-- ({"counts": {name: bucket 1-4}, "shown": [name]}, names from packages/wire/counted.ts and
-- packages/protocol/telemetry.ts), or NULL when the app was not used at that width. host is the same of what ran without a page (SDK,
-- MCP, tasks between agents, the queue), empty when nothing did, or NULL from an app older than its count. A row
-- with only host is a day no page was open. No row: the day's counts are unknown. A table made before host gets it from README.md's ALTER.
-- next_narrow and next_wide are of the screens of 0.6, narrow and wide of the ones before them, each NULL where those were not
-- opened. A table made before next_narrow and next_wide gets them from README.md's ALTERs.
-- Join active on (day, install_id) for the day's agent kinds, screens and country.
CREATE TABLE IF NOT EXISTS counts (
  day TEXT NOT NULL,
  install_id TEXT NOT NULL,
  version TEXT NOT NULL,
  narrow TEXT CHECK (narrow IS NULL OR json_valid(narrow)),
  wide TEXT CHECK (wide IS NULL OR json_valid(wide)),
  host TEXT CHECK (host IS NULL OR json_valid(host)),
  next_narrow TEXT CHECK (next_narrow IS NULL OR json_valid(next_narrow)),
  next_wide TEXT CHECK (next_wide IS NULL OR json_valid(next_wide)),
  PRIMARY KEY (day, install_id)
);
CREATE INDEX IF NOT EXISTS counts_day ON counts (day);

-- One row per install (POST /v1/settings), replaced by each later day's: where every changed setting stood as day ended.
-- phone and computer are each that kind of device as JSON ({"list": n, "opened": "under_3" | "3_to_6" | "7_or_more",
-- "states": {setting: "kept" | "new" | "gave_up" | "tried"}, "values": {setting: word}, "before": [setting]}, names and words
-- from packages/wire/counted.ts and apps/host/services/telemetry-settings.ts), or NULL when the app was not opened on one in the last 30 days. A setting
-- not in states was never changed, if list knows it. No row: nothing is known of the install's settings.
CREATE TABLE IF NOT EXISTS setting_states (
  install_id TEXT NOT NULL PRIMARY KEY,
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  phone TEXT CHECK (phone IS NULL OR json_valid(phone)),
  computer TEXT CHECK (computer IS NULL OR json_valid(computer))
);
CREATE INDEX IF NOT EXISTS setting_states_day ON setting_states (day);
