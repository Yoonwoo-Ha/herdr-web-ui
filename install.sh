#!/bin/sh
# Ovis in one line, from a PC that may have none of it yet:
#
#   curl -fsSL https://ovis.sh/install.sh | sh
#
# 1. Installs what is missing, for this user only and without sudo: herdr (its own installer, into
#    ~/.local/bin) where herdr or an earlier Ovis plugin is, or the Herdr app with no herdr-core answering, and the
#    release's compiled server into
#    ~/.local/share/ovis: ovis-server for this
#    platform and the built client (ovis-dist.tar.gz), taken only once the release's ovis-server.json
#    carries a valid signature by the key pinned below (RELEASE_PUBLIC_KEY) and each file has the size
#    and SHA-256 it names, then made the one that runs by a single rename (install_binary). No Bun or
#    Node is installed or needed. Terminals run on the release's Rust PTY host, checked against its
#    SHA-256; where it cannot run, they are mirrored.
# 2. Installs Ovis as a herdr plugin (a small plugin folder, ~/.local/share/ovis/plugin, that herdr
#    links and that runs the binary), so it starts with herdr, and starts it now when herdr is running.
#    When herdr is not running (just installed, or installed and stopped), starts herdr's server headless,
#    and the app with it, and has a user service start it again: on a Linux PC used without a desktop,
#    ovis-herdr.service, where lingering is on or can be turned on without a password, so at boot and past
#    every logout; on a Mac, at the screen or over SSH, the Mac app's LaunchAgent sh.ovis.herdr-server, at
#    login, inside the person's login session. Elsewhere (a Linux desktop, no lingering, --no-service) herdr
#    is started once and outlives a logout. No service stops herdr.
#
# A release from before the compiled server, a branch (OVIS_REF), an install from source that is
# already here, or OVIS_FROM_SOURCE=1 keep the earlier way instead: Bun (its own installer, into
# ~/.bun) and herdr's plugin checkout built from source, which Settings → Updates keeps current, with
# the release's Rust PTY host beside it.
# 3. When Tailscale runs on this PC, serves the app to your tailnet (`tailscale serve`, on the first
#    free HTTPS port, or only the one OVIS_TAILSCALE_HTTPS_PORT names) and prints the address
#    a phone opens as a QR code (apps/cli/plugin.ts phone).
# 4. On a first install, mentions a GitHub star once. When the gh CLI is signed in and has not
#    starred the repository, it asks at the terminal, for 20 seconds, and stars only on "y"; it
#    never stars by itself.
#
# It also puts an `ovis` command into ~/.local/bin, which runs the installed Ovis's own command line
# (apps/cli/plugin.ts): `ovis login` (also `ovis add`) adds this PC to your Ovis account from its terminal,
# `ovis pair` shows a pairing code, `ovis status` says whether the app runs, `ovis --help` lists the rest. To end the install with `ovis add`:
#
#   curl -fsSL https://ovis.sh/install.sh | sh -s -- --add
#
# That step needs a terminal to sign in and answer at; without one the installer says what to run. With
# the account named, it needs none, so a script or a coding agent can run it, and the installer then exits
# non-zero when the PC was not added:
#
#   curl -fsSL https://ovis.sh/install.sh | sh -s -- --add --account <id>
#
# On a PC with no trace of herdr and no earlier Ovis plugin (pick_runtime), steps 1 and 2 are instead:
# herdr-core (hc), the one already here (the Herdr app's included; the Herdr app with none answering keeps herdr
# and downloads nothing) or the pinned one (HC_VERSION, checked against its SHA-256) installed into ~/.local/bin,
# and the compiled server alone (from source: Bun, and Ovis in its own checkout, ~/.local/share/ovis/app), started
# once by this install and then as a user service that starts again at login (systemd's on Linux, launchd's on
# macOS; none with --no-service). On supported releases (FIRST_RUNTIME_SINCE on) that first start has the server
# save herdr-core as Settings > Runtime's choice (OVIS_FIRST_RUNTIME, core_first_start), which Settings changes; an
# earlier release is told OVIS_RUNTIME=herdr-core, as before. A PC set up on herdr-core by an earlier install stays on
# it when a herdr trace appears later: the traces are the fresh-install rule.
#
#   OVIS_REF=<branch or tag>   install that ref instead of the latest release (a branch: from source)
#   OVIS_RELEASES_URL=<https:// address or file:// folder>   where releases are downloaded from,
#     laid out as GitHub's (<url>/v<version>/<file>); the pinned key checks the server, its client and the
#     Rust PTY host from any of them the same
#   OVIS_FROM_SOURCE=1   install from source as before the compiled server
#   OVIS_RUNTIME=herdr|herdr-core   pick the runtime instead of going by what is installed
#   OVIS_TAILSCALE_HTTPS_PORT=<port>   serve the app on that HTTPS port only, keeping 443 free
#   OVIS_ADD=1   the same as --add, for where the installer's arguments cannot be given
#   OVIS_ADD_ACCOUNT=<id>   the same as --account <id>
#   OVIS_NO_SERVICE=1   the same as --no-service: start herdr (where it is not running) or Ovis on herdr-core once and
#     set up no service or lingering, so it starts again only when you open it
set -eu

REPO="ovis-sh/ovis"
PLUGIN="devswha.ovis"
MIN_HERDR_VERSION="0.9.3"
LEGACY_PLUGIN="devswha.herdr-web-ui"
BIN_DIR="$HOME/.local/bin"
# where an earlier install put Ovis's own Node: still on PATH here, for a signature check that has no openssl 3
NODE_DIR="$HOME/.local/share/ovis/node"
LEGACY_NODE_DIR="$HOME/.local/share/herdr-web-ui/node"
APP_DIR="$HOME/.local/share/ovis/app"
SERVICE="ovis"
AGENT_LABEL="sh.ovis.server"
HERDR_SERVICE="ovis-herdr"
# the unit's own line, which tells a unit this installer wrote from one of the same name that is someone else's
HERDR_UNIT_DESCRIPTION="herdr for Ovis: herdr's server, headless, which starts Ovis"
# the Mac app's (apps/mobile/mac/Sources/OvisMac/Run.swift, Ovis.agentLabel): one LaunchAgent, whichever of the two set it up
HERDR_AGENT_LABEL="sh.ovis.herdr-server"
# the first release whose `ovis add` takes --account (apps/cli/plugin-link.ts): an older one would not check the account
ACCOUNT_SINCE="0.5.10"
# the Node a signature check fetches where it has neither openssl 3 nor node (pick_checker); official digests from
# nodejs.org/dist/v22.23.2/SHASUMS256.txt
NODE_VERSION="v22.23.2"
# the second line of the `ovis` launcher this installer writes: a file of that name without it is not ours
LAUNCHER_MARK="# ovis launcher, written by install.sh"
USAGE="usage: curl -fsSL https://ovis.sh/install.sh | sh -s -- [--add] [--account <id>] [--no-service] [--help]"
OVIS_HOME="$HOME/.local/share/ovis"
# The public half of the key every release's ovis-server.json is signed with: scripts/server-manifest.ts
# RELEASE_PUBLIC_KEY, which the release jobs check against too. Nothing else can stand in for it.
RELEASE_PUBLIC_KEY="C8+dOD0gpFHoy008ZqHO89vXutaLqlt5uWyIh250OiY="
# RFC 8032's Ed25519 test vector 2 (the message "r"): a signature checker is used only once it accepts this
# and refuses the same signature over another message, so one that says yes to everything is never trusted
VECTOR_KEY="PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw="
VECTOR_SIG="kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA=="
INSTALL_LOCK_WAIT_SECONDS=600
# the herdr-core a PC with no herdr gets (hc_pin), the one Ovis's own install pins: apps/host/herdr-core/install.ts HC_RELEASE
HC_VERSION="0.1.23"
# The minimum a PC with its own core needs. Keep it in step with packages/protocol/hc-version.ts.
MIN_HC_VERSION="0.1.23"
# the first release whose server saves OVIS_FIRST_RUNTIME as Settings' choice (core_first_start); one before it is told OVIS_RUNTIME
FIRST_RUNTIME_SINCE="0.5.17"

say() { printf '%s\n' "Ovis: $*"; }

# shellcheck disable=SC2016 # JavaScript, not shell
plugin_root() { herdr plugin list --json | bun -e 'const d = JSON.parse(await Bun.stdin.text()); console.log(d.result.plugins.find((p) => p.plugin_id === process.argv[1])?.plugin_root ?? "")' "$1"; }

# herdr keeps a plugin's config by its id: the old id's env files (the token among them) go to
# the new id's dir unless it has its own, with their owner-only mode
adopt_legacy_config() {
  old=$(herdr plugin config-dir "$LEGACY_PLUGIN" 2>/dev/null </dev/null) || return 0
  new=$(herdr plugin config-dir "$PLUGIN" 2>/dev/null </dev/null) || return 0
  [ ! -e "$new/env" ] && [ ! -e "$new/.env" ] || return 0
  for name in env .env; do
    [ -e "$old/$name" ] || continue
    mkdir -p "$new"
    cp -p "$old/$name" "$new/$name"
  done
}
# a clickable address in a terminal (OSC 8); $terminal is set once, since $(link …) runs in a pipe
# shellcheck disable=SC1003 # the backslashes end OSC 8 escapes (ESC \\), no quote is escaped
link() { if [ "$terminal" = 1 ]; then printf '\033]8;;%s\033\\%s\033]8;;\033\\' "$1" "$1"; else printf '%s' "$1"; fi; }
fail() { printf '%s\n' "Ovis: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "needs '$1', which is not installed. Install it and run this again."; }
latest_release() {
  git ls-remote --tags --refs "https://github.com/$REPO.git" 'v*' 2>/dev/null |
    sed -n 's|.*refs/tags/\(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$|\1|p' |
    sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1
}
# The plugin id a ref installs under, or nothing when it cannot be told. Releases before the rename
# (0.4.13 and older) name the old id. Its manifest says so; raw.githubusercontent.com can be blocked
# where github.com is not, and then a release tag's version tells it.
ref_plugin_id() {
  ref_id=$(curl -fsSL --max-time 10 "https://raw.githubusercontent.com/$REPO/$1/herdr-plugin.toml" 2>/dev/null </dev/null |
    sed -n '/^id *=/{s/^id *= *"\([^"]*\)".*/\1/p;q;}') || ref_id=""
  if [ -z "$ref_id" ] && printf '%s\n' "$1" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
    if at_least 0.4.14 "${1#v}"; then ref_id=$PLUGIN; else ref_id=$LEGACY_PLUGIN; fi
  fi
  printf '%s' "$ref_id"
}
at_least() {
  awk -v want="$1" -v have="$2" 'BEGIN { split(want, w, "."); split(have, h, ".");
    for (i = 1; i <= 3; i++) { if (h[i] + 0 > w[i] + 0) exit 0; if (h[i] + 0 < w[i] + 0) exit 1 } exit 0 }'
}
require_herdr_version() {
  herdr_version=$(herdr --version 2>/dev/null | awk '{ print $2 }')
  at_least "$MIN_HERDR_VERSION" "${herdr_version:-0}" \
    || fail "needs herdr $MIN_HERDR_VERSION or newer. Found ${herdr_version:-unknown}. Update it (https://herdr.dev/docs/install/), restart herdr, and run this again."
}
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | awk '{ print $1 }'; }

# gh api, given 10 seconds: a gh that does not answer must not hold up an install that is done.
# The watcher looks once a second, so it is gone soon after gh is; a gh that ignores TERM is killed.
# OVIS_STAR_GH_TIMEOUT_SECONDS, OVIS_STAR_GH_KILL_GRACE_SECONDS and OVIS_STAR_READ_TIMEOUT_SECONDS
# (offer_star) only let scripts/install-star.test.ts shorten these waits.
gh_api() {
  gh api --hostname github.com "$@" </dev/null &
  gh_pid=$!
  (
    waited=0
    while [ "$waited" -lt "${OVIS_STAR_GH_TIMEOUT_SECONDS:-10}" ]; do sleep 1; kill -0 "$gh_pid" 2>/dev/null || exit 0; waited=$((waited + 1)); done
    kill -TERM "$gh_pid" 2>/dev/null || exit 0
    sleep "${OVIS_STAR_GH_KILL_GRACE_SECONDS:-2}"
    kill -KILL "$gh_pid" 2>/dev/null || true
  ) >/dev/null 2>&1 &
  watch_pid=$!
  gh_status=0
  wait "$gh_pid" || gh_status=$?
  kill "$watch_pid" 2>/dev/null || true
  wait "$watch_pid" 2>/dev/null || true
  return "$gh_status"
}
# Whether the account the gh CLI is signed in to has starred the repository, by the status GitHub
# answers with: yes (204), no (404), or unknown (no gh, no sign-in, no answer, or any other status).
starred() {
  command -v gh >/dev/null 2>&1 || { echo unknown; return 0; }
  # into a file, not a pipe: a gh that left a child holding its output would hold a pipe's reader
  # past the deadline, where a file is read once gh_api has returned
  answer=$(mktemp 2>/dev/null) || { echo unknown; return 0; }
  gh_api --include "user/starred/$REPO" >"$answer" 2>/dev/null || true
  status=$(sed -n '1s/^HTTP[^ ]* \([0-9][0-9][0-9]\).*/\1/p' "$answer" 2>/dev/null || true)
  rm -f "$answer"
  case "$status" in
    204) echo yes ;;
    404) echo no ;;
    *) echo unknown ;;
  esac
}
# Asks once, and stars only on "y". Only at a terminal: a script that runs this has nobody to
# answer. A terminal can have nobody at it either (an agent's), so the question waits 20 seconds
# and then goes on; POSIX read cannot give up, bash's can. Under `curl | sh` stdin is the script,
# so the answer is read from the terminal itself.
offer_star() {
  [ "$terminal" = 1 ] && [ -z "${CI:-}" ] || return 0
  command -v bash >/dev/null 2>&1 || return 0
  command -v perl >/dev/null 2>&1 || return 0
  (exec </dev/tty) 2>/dev/null || return 0
  # Only in the foreground: a background job that reached for the terminal would be stopped, with no
  # 20 seconds to end that. Then what was typed before the question is not an answer to it: it is
  # discarded, and when it cannot be, there is no question (tcflush is "0 but true", undef on failure).
  perl -MPOSIX -e 'exit 1 unless POSIX::tcgetpgrp(0) == POSIX::getpgrp(); POSIX::tcflush(0, POSIX::TCIFLUSH) or exit 1' </dev/tty >/dev/null 2>&1 || return 0
  # the question and its answer go through the terminal itself, not stdout: under `curl | sh` stdin
  # is the script, and a stdout sent elsewhere must not leave the question unseen where it is read
  # the install is done: leaving the question with Ctrl-C is an answer, not a failure. The trap
  # comes before the question: a Ctrl-C the moment it shows must not end the script with 130
  trap 'echo; exit 0' INT
  printf '%s' "Ovis: star it now with the GitHub account gh is signed in to? [y/N] " >/dev/tty 2>/dev/null || { trap - INT; return 0; }
  # shellcheck disable=SC2016 # bash's variable, not this shell's
  answer=$(bash -c 'read -r -t "$1" answer </dev/tty && printf %s "$answer"' ovis-star "${OVIS_STAR_READ_TIMEOUT_SECONDS:-20}" 2>/dev/null) || { answer=""; echo; }
  trap - INT
  case "$answer" in
    y | Y | yes | Yes | YES) ;;
    *) return 0 ;;
  esac
  if gh_api --method PUT "user/starred/$REPO" >/dev/null 2>&1; then
    say "starred. Thank you!"
  else
    say "gh could not star it; the page above can"
  fi
}

open_app() {
  [ "$new_install" = 1 ] || return 0
  if [ "${binary:-0}" = 1 ]; then
    origin=$(ovis_cli status </dev/null | awk '$1 == "running" { print $2 }')
  else
    origin=$(bun "$root/scripts/plugin.ts" status </dev/null | awk '$1 == "running" { print $2 }')
  fi
  [ -n "$origin" ] || return 0
  hostport=${origin#*://}
  hostport=${hostport%%/*}
  host=${hostport%:*}
  case "$hostport" in *:*) port=${hostport##*:} ;; *) port=80 ;; esac
  loopback=0
  case "$host" in 127.0.0.1 | localhost) loopback=1 ;; esac
  opener=""
  if [ -z "${CI:-}" ] && [ -z "${OVIS_NO_OPEN:-${HERDR_WEB_NO_OPEN:-}}" ] && [ -z "${SSH_CONNECTION:-}" ] && [ -z "${SSH_TTY:-}" ] && [ "$loopback" = 1 ]; then
    if [ "$os" = darwin ]; then
      ! command -v open >/dev/null 2>&1 || opener=open
    elif [ -n "${BROWSER:-}" ] && command -v "$BROWSER" >/dev/null 2>&1; then
      opener=$BROWSER
    elif command -v xdg-open >/dev/null 2>&1 && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
      opener=xdg-open
    fi
  fi
  echo
  if [ -n "$opener" ]; then
    "$opener" "$origin" </dev/null >/dev/null 2>&1 &
    say "opened $origin in your browser: click Install in the address bar to add the app"
  elif [ -n "${SSH_CONNECTION:-}${SSH_TTY:-}" ]; then
    say "from your own PC, tunnel to this one and open the app there: ssh -L $port:127.0.0.1:$port <this-pc>"
    say "the phone address above also opens it"
  elif [ "$loopback" = 1 ]; then
    say "open $origin in your browser and click Install in the address bar to add the app"
  else
    say "open $origin in your browser"
  fi
}

# JavaScript, with no single quote in it, since the launcher keeps it in one. It finds what
# apps/cli/plugin.ts finds, the same way:
# - the settings: the shell's own, then the plugin's `env` and `.env` files (KEY=value lines, read and
#   never run; `.env` wins, and a file wins over the shell), and the state dir under its name from before
#   the rename where the new one is set nowhere (apps/host/platform/legacy-env.ts: the plugin's first start renames it).
#   The files are in HERDR_PLUGIN_CONFIG_DIR, else the folder herdr
#   names for the plugin, else ~/.config/ovis;
# - the release: updates/<the first 16 of sha256("<checkout>:<port>")>/current.json and no other
#   folder, taken only while it names the checkout's commit and a release-* folder of its own
#   (updateStateDir, activePluginScript). Another port's folder, or another checkout's at the same
#   commit, is some other server's release.
release_js() {
  cat <<'EOF'
  const { createHash } = await import("node:crypto");
  const { existsSync, readFileSync, readdirSync, realpathSync, statSync } = await import("node:fs");
  const { homedir } = await import("node:os");
  const { basename, dirname, join, resolve, sep } = await import("node:path");
  const root = process.argv[1];
  let found = root;
  try {
    const FILES = ["env", ".env"];
    const IDS = ["devswha.ovis", "devswha.herdr-web-ui"];
    const holds = (dir) => FILES.some((name) => existsSync(join(dir, name)));
    const own = (parent) => existsSync(join(parent, "ovis")) || !existsSync(join(parent, "herdr-web-ui")) ? join(parent, "ovis") : join(parent, "herdr-web-ui");
    const asked = () => {
      const herdr = Bun.which("herdr");
      if (herdr === null) return null;
      for (const id of IDS) {
        try {
          const run = Bun.spawnSync([herdr, "plugin", "config-dir", id], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000 });
          const dir = run.exitCode === 0 ? run.stdout.toString().trim() : "";
          if (dir !== "" && holds(dir)) return dir;
        } catch { return null; }
      }
      return null;
    };
    let config = process.env.HERDR_PLUGIN_CONFIG_DIR ?? asked() ?? own(join(homedir(), ".config"));
    // the new id has no settings yet: apps/cli/plugin.ts copies the old id there and reads them
    if (basename(config) === IDS[0] && !holds(config)) config = join(dirname(config), IDS[1]);
    const read = (file) => {
      const vars = {};
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq <= 0) continue;
        vars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^["\x27]|["\x27]$/g, "");
      }
      return vars;
    };
    const env = Object.assign({}, process.env, ...FILES.map((name) => join(config, name)).filter((file) => existsSync(file)).map(read));
    // an install the plugin has not started since the rename keeps the old name (apps/host/platform/legacy-env.ts); the new one wins
    env.OVIS_STATE_DIR = env.OVIS_STATE_DIR ?? env.HERDR_WEB_STATE_DIR;
    const isDir = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
    const same = (left, right) => { try { return readFileSync(left).equals(readFileSync(right)); } catch { return false; } };
    const COPIES = ["devices.json", "preferences.json", "muted-panes.json", "preferences-id.json", "state-merge.json", "state-merge-devices-incomplete.json"];
    const SHARED = ["account-pending.json", "account-move.json", "account-move-abort.json", "tailnet-nodes.json"];
    // the dir under the old name holds state of its own: more than the bridge registry and the merge copies
    const ownState = (legacy, next) => {
      try {
        if (!isDir(legacy)) return false;
        const entries = readdirSync(legacy);
        if (entries.length === 0 || isDir(next) && realpathSync(legacy) === realpathSync(next)) return false;
        const merged = [legacy, next].every((dir) => existsSync(join(dir, "state-merge.json")));
        const copy = (entry) => merged ? [...COPIES, ...SHARED].some((name) => entry === name || entry.startsWith(name + ".") && entry.endsWith(".tmp")) || entry === "account-move.json.lock"
          : COPIES.includes(entry) && same(join(legacy, entry), join(next, entry));
        return !entries.every((entry) => entry === "bridges" || entry === "state-merge-backups" || copy(entry));
      } catch { return false; }
    };
    const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
    const state = env.OVIS_STATE_DIR || (ownState(join(base, "herdr-web-ui"), join(base, "ovis")) ? join(base, "herdr-web-ui") : join(base, "ovis"));
    const saved = () => {
      try {
        const port = Number(readFileSync(join(state, "plugin-port"), "utf8").trim());
        return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
      } catch { return null; }
    };
    const port = (env.PORT ?? "") !== "" ? Number(env.PORT) : saved() ?? 7317;
    const updates = join(resolve(state), "updates", createHash("sha256").update(`${resolve(root)}:${port}`).digest("hex").slice(0, 16));
    const current = JSON.parse(readFileSync(join(updates, "current.json"), "utf8"));
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000 });
    if (head.exitCode === 0 && current.source_revision === head.stdout.toString().trim() && typeof current.directory === "string") {
      const directory = realpathSync(current.directory);
      const file = join(directory, "scripts", "plugin.ts");
      if (dirname(directory) === realpathSync(updates) && basename(directory).startsWith("release-") && existsSync(file) && realpathSync(file).startsWith(directory + sep)) found = directory;
    }
  } catch {}
  console.log(found);
EOF
}

# herdr's checkout stays at the version first installed while Settings → Updates runs newer releases, so
# the launcher finds the release that runs, as running_code does below (release_js, which the launcher
# carries), and runs every command but start and stop there: status and the usage then name that
# release, and a checkout from before `link` or `join` still has them. start and stop stay with
# the checkout, which starts that release's server and finds it by its own path. Where the release that
# runs lacks a command too, the launcher says to update.
# The launcher's own function stays indented: a closing brace in column 0 would end launcher_text for the tests
# that cut this file's functions out (scripts/install-ovis-command.test.ts).
launcher_text() {
  printf '%s\n' '#!/bin/sh' "$LAUNCHER_MARK"
  cat <<'EOF'
# Runs the installed Ovis's command line (apps/cli/plugin.ts): ovis add, ovis pair, ovis status.
set -eu
# the settings and state dirs a herdr-core service gives Ovis, unless already set; the old names' dirs where only they exist
  set_core_dirs() {
    if [ -z "${HERDR_PLUGIN_CONFIG_DIR:-}" ]; then
      HERDR_PLUGIN_CONFIG_DIR="$HOME/.config/ovis"
      [ -d "$HERDR_PLUGIN_CONFIG_DIR" ] || [ ! -d "$HOME/.config/herdr-web-ui" ] || HERDR_PLUGIN_CONFIG_DIR="$HOME/.config/herdr-web-ui"
      export HERDR_PLUGIN_CONFIG_DIR
    fi
    if [ -z "${HERDR_PLUGIN_STATE_DIR:-}" ]; then
      HERDR_PLUGIN_STATE_DIR="$HOME/.local/state/ovis"
      [ -d "$HERDR_PLUGIN_STATE_DIR" ] || [ ! -d "$HOME/.local/state/herdr-web-ui" ] || HERDR_PLUGIN_STATE_DIR="$HOME/.local/state/herdr-web-ui"
      export HERDR_PLUGIN_STATE_DIR
    fi
  }
# the release's compiled server, as install.sh installs it: it needs no Bun. On herdr-core it gets the
# settings and state dirs its service gives it.
ovis_home="$HOME/.local/share/ovis"
if [ -x "$ovis_home/bin/ovis-server" ]; then
  if [ "$(cat "$ovis_home/runtime" 2>/dev/null || true)" = herdr-core ]; then
    set_core_dirs
  fi
  # herdr where the installer puts it, for a shell whose PATH lacks it: the plugin finds its config dir through herdr
  PATH="$PATH:$HOME/.local/bin"
  export PATH
  exec "$ovis_home/bin/ovis-server" plugin "$@"
fi
EOF
  # shellcheck disable=SC2016 # the launcher's own words
  printf '%s\n' '# JavaScript: prints the folder of the release that runs for the checkout it is given (install.sh, release_js)' "release_js='"
  release_js
  printf '%s\n' "'"
  cat <<'EOF'
# where the installer puts herdr and Bun, for a shell whose PATH has neither
PATH="$PATH:$HOME/.local/bin:$HOME/.bun/bin"
export PATH
command -v bun >/dev/null 2>&1 || { echo "ovis: needs Bun, which is not on the PATH. Run the installer again: curl -fsSL https://ovis.sh/install.sh | sh" >&2; exit 1; }
root=""
app="$HOME/.local/share/ovis/app"
if command -v herdr >/dev/null 2>&1; then
  plugins=$(herdr plugin list --json 2>/dev/null </dev/null) || plugins=""
  for id in devswha.ovis devswha.herdr-web-ui; do
    root=$(printf '%s' "$plugins" | bun -e 'try { const d = JSON.parse(await Bun.stdin.text()); console.log(d.result.plugins.find((p) => p.plugin_id === process.argv[1])?.plugin_root ?? "") } catch { console.log("") }' "$id" 2>/dev/null) || root=""
    [ -z "$root" ] || break
  done
fi
if [ -z "$root" ] && [ -f "$app/scripts/plugin.ts" ]; then
  root=$app
  set_core_dirs
fi
if [ -z "$root" ] || [ ! -f "$root/scripts/plugin.ts" ]; then
  echo "ovis: Ovis is not installed on this PC. Install it with: curl -fsSL https://ovis.sh/install.sh | sh" >&2
  exit 1
fi
code=$root
case "${1:-}" in
  start | stop) ;;
  *)
    # --no-env-file: a .env in the folder it runs in is some project's, not Ovis's settings
    code=$(bun --no-env-file -e "$release_js" "$root" 2>/dev/null </dev/null) || code=$root
    [ -n "$code" ] || code=$root
    ;;
esac
case "${1:-}" in
  add | login | link)
    if grep -qs COMMAND_ALIASES "$code/scripts/plugin.ts"; then
      :
    elif grep -qs '"link"' "$code/scripts/plugin.ts"; then
      shift
      set -- link "$@"
    else
      echo "ovis: this Ovis is from before it could add a PC to an account. Update it in Settings → Updates, then run this again" >&2
      exit 1
    fi
    ;;
esac
exec bun "$code/scripts/plugin.ts" "$@"
EOF
}

find_other_ovis() {
  other_ovis=""
  other_ovis_hidden=0
  other_saved_ifs=$IFS
  IFS=:
  set -f
  for other_dir in ${original_path:-}; do
    # shellcheck disable=SC3013 # -ef: the same folder under another spelling; dash, bash and busybox have it
    if [ "$other_dir" = "$BIN_DIR" ] || [ "$other_dir" -ef "$BIN_DIR" ]; then
      other_ovis_hidden=1
    elif [ -n "$other_dir" ] && [ -f "$other_dir/ovis" ] && [ -x "$other_dir/ovis" ]; then
      other_ovis="$other_dir/ovis"
      break
    fi
  done
  set +f
  IFS=$other_saved_ifs
  [ -n "$other_ovis" ] || other_ovis_hidden=0
}

# A file of that name the installer did not write (no mark on its second line, or a link) is someone's
# own: it stays, and the installer says so. So does another ovis elsewhere on the PATH: where BIN_DIR
# comes first, a new launcher would take its name, so none is written; where it comes first, the
# launcher is written and the installer says which one the name runs, and that it is the launcher's once
# BIN_DIR comes first (a profile that puts ~/.local/bin first does that at the next login).
write_launcher() {
  launcher="$BIN_DIR/ovis"
  launcher_ours=0
  launcher_there=0
  if [ -e "$launcher" ] || [ -L "$launcher" ]; then
    if [ -L "$launcher" ] || [ ! -f "$launcher" ] || [ "$(sed -n 2p "$launcher" 2>/dev/null || true)" != "$LAUNCHER_MARK" ]; then
      say "$launcher is there already and is not this installer's, so it is left as it is and no ovis command was installed"
      return 0
    fi
    launcher_there=1
  fi
  find_other_ovis
  if [ -n "$other_ovis" ] && [ "$other_ovis_hidden" = 1 ] && [ "$launcher_there" = 0 ]; then
    say "$other_ovis is another ovis on your PATH, and $BIN_DIR comes before it there: an ovis command of this installer's would take its name, so none was installed"
    return 0
  fi
  # written beside it under a name of its own (mktemp never follows a link or reuses a file that is
  # there) and moved over it: an interrupted run leaves no half-written command
  launcher_new=""
  if mkdir -p "$BIN_DIR" 2>/dev/null && launcher_new=$(mktemp "$BIN_DIR/.ovis.XXXXXX" 2>/dev/null) \
    && launcher_text >"$launcher_new" && chmod 755 "$launcher_new" && mv -f "$launcher_new" "$launcher"; then
    launcher_ours=1
  else
    [ -z "$launcher_new" ] || rm -f "$launcher_new" 2>/dev/null || true
    say "could not write $launcher, so no ovis command was installed"
    return 0
  fi
  if [ -n "$other_ovis" ] && [ "$other_ovis_hidden" = 1 ]; then
    say "$other_ovis is another ovis on your PATH: $launcher, this installer's, comes before it there"
  elif [ -n "$other_ovis" ]; then
    say "ovis on your PATH runs $other_ovis, another program: this installer's is $launcher, which takes the name once $BIN_DIR comes before it on your PATH"
  fi
}

# A path as a command line takes it: as it is, or in single quotes where it holds a space or anything
# else a shell reads (a home directory called "John Smith").
quoted() {
  case $1 in
    *[!A-Za-z0-9_./+:@%,=-]*) printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
    *) printf '%s' "$1" ;;
  esac
}

ovis_command() {
  if [ "$launcher_ours" != 1 ] && [ "${binary:-0}" = 1 ]; then
    printf '%s plugin' "$(quoted "$OVIS_HOME/bin/ovis-server")"
  elif [ "$launcher_ours" != 1 ]; then
    printf 'bun %s' "$(quoted "${add_code:-${code:-$root}}/scripts/plugin.ts")"
  elif [ "$(PATH="${original_path:-}"; command -v ovis 2>/dev/null || true)" = "$BIN_DIR/ovis" ]; then
    printf '%s' "ovis"
  else
    quoted "$BIN_DIR/ovis"
  fi
}

find_add_name() {
  if [ "${binary:-0}" = 1 ]; then
    add_code=$OVIS_HOME
    add_name=add
    return 0
  fi
  add_code=$root
  grep -qs '"link"' "$root/scripts/plugin.ts" || add_code=${code:-$root}
  if grep -qs 'COMMAND_ALIASES' "$add_code/scripts/plugin.ts"; then
    add_name=add
  elif grep -qs '"link"' "$add_code/scripts/plugin.ts"; then
    add_name=link
  else
    add_name=""
  fi
}

# Whether the add step that would run tells a line typed ahead from an answer. A release up to v0.5.2
# asks about a device with [y/N] and takes the next line the terminal hands it, so a "y" and Enter
# typed during the minutes of its sign-in would approve the first device that asks: nothing this
# installer discards before the add starts covers those. The reader that takes a line only when it
# was typed under the request shown, and approves only with that request's own digits, is `answerOf`
# (apps/cli/plugin-link-answers.ts), a name only releases with that reader have.
add_reads_answers() {
  [ "${binary:-0}" != 1 ] || return 0
  grep -qs 'export function answerOf' "${code:-$root}/scripts/plugin-link.ts"
}

add_command() {
  if [ "$launcher_ours" = 1 ]; then
    printf '%s' "$(ovis_command) add"
  else
    printf '%s' "$(ovis_command) $add_name"
  fi
  [ -z "${account:-}" ] || printf ' --account %s' "$(quoted "$account")"
}

# Whether the add step that would run checks the account --account names: one from before it would not check it, so
# it is not started for --account. From source that is the release that runs, as add_reads_answers reads it: the
# checkout's script hands the add on to it (apps/cli/plugin.ts, linkCommand), and Settings → Updates may have made it
# newer, or the checkout newer than it.
add_takes_account() {
  if [ "${binary:-0}" = 1 ]; then
    at_least "$ACCOUNT_SINCE" "$version"
  else
    grep -qs '"--account"' "${code:-$root}/scripts/plugin-link.ts"
  fi
}

# Whether this install holds the terminal's foreground: a background job that read from the terminal
# would be stopped by it (SIGTTIN) until someone brought it forward.
in_foreground() {
  if command -v perl >/dev/null 2>&1; then
    perl -MPOSIX -e 'exit 1 unless POSIX::tcgetpgrp(0) == POSIX::getpgrp()' </dev/tty >/dev/null 2>&1
  else
    foreground_ids=$(ps -o tpgid= -o pgid= -p $$ 2>/dev/null) || return 1
    set -- $foreground_ids
    [ $# = 2 ] && [ "$1" = "$2" ]
  fi
}

# Discards what is typed at the terminal and not read yet: lines typed while the installer worked, or
# pasted after its command, would otherwise be read by the add step as the answer to what it asks
# later (a "y" and Enter would approve the next device that asks). With perl, as the star question
# does it; else with stty and dd: with no line editing and no waiting, a read takes what is there
# and ends when nothing is. Fails where neither can, and the caller then reads nothing from the terminal.
discard_typed() {
  if command -v perl >/dev/null 2>&1; then
    # tcflush is "0 but true", undef on failure
    perl -MPOSIX -e 'POSIX::tcflush(0, POSIX::TCIFLUSH) or exit 1' </dev/tty >/dev/null 2>&1
    return
  fi
  command -v stty >/dev/null 2>&1 && command -v dd >/dev/null 2>&1 || return 1
  typed_settings=$(stty -g </dev/tty 2>/dev/null) || return 1
  stty -icanon min 0 time 0 </dev/tty 2>/dev/null || return 1
  typed_discarded=0
  dd bs=4096 of=/dev/null </dev/tty 2>/dev/null || typed_discarded=1
  stty "$typed_settings" </dev/tty 2>/dev/null || return 1
  return "$typed_discarded"
}

# It signs in and asks questions, so it runs only with someone to answer: at a terminal that shows what it
# prints and can be read from (under `curl | sh` stdin is the script, so the answers come from /dev/tty
# itself), and never under OVIS_NO_OPEN, which an install run for someone else sets (the app's own SSH
# installer), and only in the terminal's foreground: the add reads its answer there, and a background
# job that did would be stopped. What was typed at the terminal before the add starts is discarded first
# (discard_typed), and where it cannot be, the add does not run: nothing typed for something else
# answers it. Nor does it run on a release whose add step would take a line typed ahead for its answer
# (add_reads_answers; $add_old says so): the closing lines then say to update first.
# With the account named ($account: --account, OVIS_ADD_ACCOUNT) nothing is asked, so it runs anywhere, reading nothing,
# on a release whose add checks that account (add_takes_account; $add_old says so otherwise).
# Who counts as this PC is said before it starts, while the token can still be set first ($token_said).
add_pc() {
  add_result=none
  token_said=0
  add_waits=0
  add_old=0
  find_add_name
  [ "$add" = 1 ] || return 0
  [ -n "$add_name" ] || return 0
  if { [ -n "${account:-}" ] && ! add_takes_account; } || { [ -z "${account:-}" ] && ! add_reads_answers; }; then
    add_old=1
    return 0
  fi
  if ! { if [ "${binary:-0}" = 1 ]; then ovis_cli status; else bun "$root/scripts/plugin.ts" status; fi; } </dev/null 2>/dev/null | grep -q '^running'; then
    add_waits=1
    return 0
  fi
  if [ -n "${account:-}" ]; then
    echo
    token_line
    token_said=1
    add_result=done
    # Ctrl-C ends the add, not the install, as at a terminal below
    trap ':' INT
    if [ "${binary:-0}" = 1 ]; then
      ovis_cli "$add_name" --account "$account" </dev/null || add_result=failed
    else
      bun "$add_code/scripts/plugin.ts" "$add_name" --account "$account" </dev/null || add_result=failed
    fi
    trap - INT
    return 0
  fi
  [ "$terminal" = 1 ] && [ -z "${OVIS_NO_OPEN:-${HERDR_WEB_NO_OPEN:-}}" ] || return 0
  (exec 3<>/dev/tty) 2>/dev/null || return 0
  in_foreground || return 0
  trap ':' INT
  # what is typed from here on is the add step's own to tell from an answer (apps/cli/plugin-link-answers.ts)
  if ! discard_typed; then
    trap - INT
    return 0
  fi
  echo
  token_line
  token_said=1
  add_result=done
  if [ "${binary:-0}" = 1 ]; then
    ovis_cli "$add_name" </dev/tty || add_result=failed
  else
    bun "$add_code/scripts/plugin.ts" "$add_name" </dev/tty || add_result=failed
  fi
  trap - INT
}

# Who counts as this PC while it has no token: said before the PC is added, by whichever adds it.
token_line() {
  say "on a PC other people log in to, set OVIS_TOKEN first: without it any local user counts as this PC ($(link "https://github.com/$REPO/blob/main/docs/relay.md#a-pc-with-no-screen"))"
}

# What runs now, how to see it and how to stop it, as the install leaves it ($herdr_kept: how start_herdr kept herdr).
running_lines() {
  running_at=$(ovis_cli status </dev/null 2>/dev/null | awk '$1 == "running" { print $2 }') || running_at=""
  [ -n "$running_at" ] || return 0
  if [ "${runtime:-herdr}" != herdr ]; then
    say "Ovis runs now at $(link "$running_at"). See it: $(ovis_command) status. Stop it: $(ovis_command) stop"
    return 0
  fi
  herdr_again=""
  case "${herdr_kept:-}" in
    systemd)
      herdr_way="the user service $HERDR_SERVICE starts whenever this PC starts, with nobody logged in"
      herdr_again="until this PC starts again"
      ;;
    launchd)
      herdr_way="launchd starts at your login ($HOME/Library/LaunchAgents/$HERDR_AGENT_LABEL.plist)"
      herdr_again="until your next login"
      ;;
    login) herdr_way="was started in the background, and launchd starts from your next login at this Mac's screen ($HOME/Library/LaunchAgents/$HERDR_AGENT_LABEL.plist)" ;;
    linger-off) herdr_way="was started in the background and keeps running after you log out. Nothing starts it after a restart: lingering is off for $(id -un), and turning it on needs an administrator (sudo loginctl enable-linger $(id -un)); then run this installer again and herdr starts whenever this PC starts" ;;
    desktop) herdr_way="was started for now: this PC has ${desktop_found:-a desktop session}, so after a restart herdr starts when you open it there, as before" ;;
    declined) herdr_way="was started for now, with no service (--no-service): after a restart herdr starts when you open it" ;;
    once) herdr_way="was started in the background: this PC has no user service manager, so after a restart run this installer again" ;;
    *) herdr_way="" ;;
  esac
  if [ -z "$herdr_way" ]; then
    say "Ovis runs now at $(link "$running_at"), and starts whenever herdr does. See it: $(ovis_command) status. Stop it: $(ovis_command) stop"
    [ "${herdr_doomed:-0}" != 1 ] || say "this herdr was started at this login by the user service $HERDR_SERVICE, inside your service manager, and lingering is off for $(id -un): it ends when you log out, with every terminal in it. The installer removed that service. To have herdr outlive the logout, stop it ($(herdr_command) server stop) and run this installer again; to have it start whenever this PC starts, an administrator turns lingering on (sudo loginctl enable-linger $(id -un)), then run this installer again"
    [ "${herdr_doomed:-0}" = 1 ] || unit_gone_line
    mac_agent_line
    return 0
  fi
  say "Ovis runs now at $(link "$running_at"), in herdr, which $herdr_way"
  say "see them: $(ovis_command) status, $(herdr_command) status server. Stop Ovis: $(ovis_command) stop (it starts again with herdr). Stop herdr and every terminal in it: $(herdr_command) server stop"
  # the service starts herdr; it does not watch it
  [ -z "$herdr_again" ] || say "a herdr that stops or crashes is not started again $herdr_again, or until this installer runs again"
  [ "${lingering:-}" != turned-on ] || say "lingering is on for $(id -un) now, so herdr runs with nobody logged in; the guide's Uninstall turns it off again"
  unit_gone_line
  mac_agent_line
}

# Why the unit an earlier run wrote is gone ($herdr_unit_gone: forget_herdr_unit's reason).
unit_gone_line() {
  case "${herdr_unit_gone:-}" in
    linger-off) say "removed the user service $HERDR_SERVICE an earlier run set up: lingering is off for $(id -un) now, so it would start herdr at each login inside your service manager, which ends herdr with that login" ;;
    declined) say "removed the user service $HERDR_SERVICE an earlier run set up, as --no-service asks: nothing starts herdr at boot now; herdr runs on until you stop it" ;;
    desktop) say "removed the user service $HERDR_SERVICE an earlier run set up: this PC has ${desktop_found:-a desktop session}, and herdr started at boot would give its terminals no display; herdr runs on until you stop it" ;;
  esac
}

# --no-service sets up no LaunchAgent, and leaves one that is there: the Mac app sets up the same one, and nothing tells
# whose it is, so the person removes it, with the guide's Uninstall line.
mac_agent_line() {
  [ "${no_service:-0}" = 1 ] && [ "${os:-}" = darwin ] && [ -f "$HOME/Library/LaunchAgents/$HERDR_AGENT_LABEL.plist" ] || return 0
  say "the LaunchAgent $HERDR_AGENT_LABEL is still there and starts herdr at your login: --no-service leaves it, since the Mac app sets up the same one. To have none: launchctl disable gui/$(id -u)/$HERDR_AGENT_LABEL; rm $(quoted "$HOME/Library/LaunchAgents/$HERDR_AGENT_LABEL.plist")"
}

# herdr as a command typed here runs it: by its name where the user's PATH finds this one, else by its path
herdr_command() {
  if [ "$(PATH="${original_path:-}"; command -v herdr 2>/dev/null || true)" = "$herdr_bin" ]; then printf herdr; else quoted "$herdr_bin"; fi
}

closing_lines() {
  echo
  running_lines
  if [ "$add_result" = done ]; then
    :
  elif [ -z "$add_name" ]; then
    say "this Ovis is from before it could add a PC to an account from its terminal: update it in Settings → Updates, then run this installer again"
  elif [ "$add" = 1 ] && [ "${add_old:-0}" = 1 ] && [ -n "${account:-}" ]; then
    say "this Ovis release does not check the account --account names, so the installer does not add this PC with it. Update Ovis in Settings → Updates, then run on this PC: $(add_command)"
  elif [ "$add" = 1 ] && [ "${add_old:-0}" = 1 ]; then
    say "this Ovis release would take a line typed ahead as its answer about the device that adds this PC, so the installer does not start that step for it. Update Ovis in Settings → Updates, then run in a terminal on this PC: $(add_command)"
  elif [ "$add_result" = failed ] && [ -n "${account:-}" ]; then
    say "this PC was not added to your Ovis account; what the add said is above. To try again: $(add_command)"
  elif [ "$add" = 1 ] && [ "${add_waits:-0}" = 1 ]; then
    say "the app is not running yet, so this PC was not added to your Ovis account. Once it runs, run in a terminal on this PC: $(add_command)"
  elif [ "$add" = 1 ] && [ "$add_result" = none ]; then
    say "to add this PC to your Ovis account, run in a terminal on this PC: $(add_command)"
  else
    say "to add this PC to your Ovis account: $(add_command)"
  fi
  [ "${token_said:-0}" = 1 ] || token_line
}

# kills a process and everything it started (ps -A -o pid= -o ppid= reads the same on Linux and macOS)
kill_tree() {
  # stopped before its children are listed, so it starts none between that list and its own kill. A fork already under
  # way when the stop comes ends first, so its child is in the list once the process shows as stopped (or gone); where
  # ps cannot say, the list is taken at once
  kill -STOP "$1" 2>/dev/null || true
  kill_tries=0
  while [ "$kill_tries" -lt 50 ] && ps -o stat= -p "$1" 2>/dev/null | grep -q '^ *[^T ]'; do kill_tries=$((kill_tries + 1)); done
  for kill_child in $(ps -A -o pid= -o ppid= 2>/dev/null | awk -v parent="$1" '$2 == parent { print $1 }'); do
    kill_tree "$kill_child"
  done
  kill -KILL "$1" 2>/dev/null || true
}

bounded() {
  bounded_limit=$1
  shift
  "$@" &
  bounded_pid=$!
  (
    waited=0
    while [ "$waited" -lt "$bounded_limit" ]; do sleep 1; kill -0 "$bounded_pid" 2>/dev/null || exit 0; waited=$((waited + 1)); done
    # past the bound: the kill of the tree is not cut short by the stop below, and says it timed out, so a
    # command that still exits 0 meanwhile (a host waiting on the child killed first) is not taken as finished
    trap '' TERM
    kill_tree "$bounded_pid"
    exit 124
  ) >/dev/null 2>&1 &
  bounded_watch=$!
  bounded_status=0
  wait "$bounded_pid" || bounded_status=$?
  kill "$bounded_watch" 2>/dev/null || true
  bounded_watched=0
  wait "$bounded_watch" 2>/dev/null || bounded_watched=$?
  [ "$bounded_watched" = 124 ] && bounded_status=124
  return "$bounded_status"
}

answers_usage() {
  [ -x "$1" ] || return 1
  probe_err=$(mktemp) || return 1
  probe_status=0
  bounded 3 "$1" </dev/null >/dev/null 2>"$probe_err" || probe_status=$?
  probe_first=$(sed -n 1p "$probe_err" 2>/dev/null)
  rm -f "$probe_err"
  [ "$probe_status" = 2 ] || return 1
  case "$probe_first" in "$2"*) return 0 ;; *) return 1 ;; esac
}

rust_host_runs() {
  answers_usage "$1" "pty-sidecar: usage:" || return 1
  bounded 3 "$1" 1 1 true </dev/null >/dev/null 2>&1
}

launcher_runs() {
  answers_usage "$1" "Usage: ovis-launcher "
}

# the published SHA-256 of the official Node build for $platform, in $node_sha
node_sha_for() {
  case "$platform" in
    linux-x64) node_sha=b294a556e639d64338823920e5866c21c02741742d2e1529ee1a225c1ec9252a ;;
    linux-arm64) node_sha=013b59cfd2819703a6f4a14ab891fc46fc2a4e3f5bcd92de3fb4929b43e35b30 ;;
    darwin-x64) node_sha=58e99022c2ff89395576cc7fd4d98cea24bb68081475d5f88b801ee8729fb026 ;;
    darwin-arm64) node_sha=61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6 ;;
  esac
}

# The architecture the server runs on: that of the Bun that runs it. Bun's installer picks arm64 on
# an arm64 Mac even from a Rosetta shell, where uname -m says x86_64, so the native helpers follow Bun,
# not uname.
server_arch() {
  # into a file, not $( ): a bun that left a child holding its output would hold a pipe's reader
  # past the bound, where a file is read once bounded has returned (as in starred)
  server_file=$(mktemp 2>/dev/null) || return 0
  bounded 5 bun -p process.arch </dev/null >"$server_file" 2>/dev/null || true
  # all of it, not a first line: a preload that prints before Bun's answer must not stand in for it
  server=$(cat "$server_file" 2>/dev/null || true)
  rm -f "$server_file"
  case "$server" in
    x64 | arm64) arch=$server; platform="$os-$arch" ;;
  esac
}

# herdr's checkout stays at the version first installed: Settings → Updates builds each newer release
# in the app's state dir and runs it from there (apps/host/services/updates/updater.ts, current.json).
running_code() {
  running_found=$(bun --no-env-file -e "$(release_js)" "$1" 2>/dev/null </dev/null) || running_found=""
  printf '%s\n' "${running_found:-$1}"
}

# Where releases come from, in $releases: OVIS_RELEASES_URL (an https:// address, or a file:// folder for
# tests), else GitHub's downloads; each version's files are in <releases>/v<version>/. Plain http, or
# anything else, is refused before anything is downloaded.
releases_base() {
  releases=${OVIS_RELEASES_URL:-https://github.com/$REPO/releases/download}
  while :; do case "$releases" in */) releases=${releases%/} ;; *) break ;; esac; done
  case "$releases" in
    https://?* | file:///*) ;;
    *) fail "OVIS_RELEASES_URL must be an https:// address or a file:// folder (file:///path); $releases is neither" ;;
  esac
}

# fetch <url> <file> <most bytes>: curl over https (a redirect to anything else is refused) or from a
# file:// folder, stopped past the size it is given. Its exit code is curl's: 63 for a file too large.
fetch() {
  curl -fsSL --proto '=https,file' --proto-redir '=https' --max-filesize "$3" --retry 3 -o "$2" "$1" </dev/null
}

# A signature checker: <checker> <public key, base64> <message file> <signature file, one base64 line>.
# openssl (3.0 or newer: Ed25519 over raw bytes) builds the key from its 32 bytes behind the SPKI prefix
# of an Ed25519 key, MCowBQYDK2VwAyEA in base64; node does the same with its crypto module.
verify_openssl() {
  printf '%s\n%s\n%s\n' '-----BEGIN PUBLIC KEY-----' "MCowBQYDK2VwAyEA$1" '-----END PUBLIC KEY-----' >"$verify_dir/key.pem"
  openssl base64 -d -A -in "$3" -out "$verify_dir/signature.bin" 2>/dev/null || return 1
  openssl pkeyutl -verify -pubin -inkey "$verify_dir/key.pem" -rawin -in "$2" -sigfile "$verify_dir/signature.bin" >/dev/null 2>&1
}
verify_node() {
  # shellcheck disable=SC2016 # JavaScript, not shell
  "$node_bin" -e 'const c = require("crypto"), f = require("fs"); const key = c.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(process.argv[1], "base64")]), format: "der", type: "spki" }); process.exit(c.verify(null, f.readFileSync(process.argv[2]), key, Buffer.from(f.readFileSync(process.argv[3], "utf8").trim(), "base64")) ? 0 : 1)' "$1" "$2" "$3" </dev/null >/dev/null 2>&1
}
# Whether checker $1 tells RFC 8032's vector from the same signature over another message
checker_works() {
  printf r >"$verify_dir/vector-good"
  printf s >"$verify_dir/vector-bad"
  printf '%s\n' "$VECTOR_SIG" >"$verify_dir/vector.sig"
  "$1" "$VECTOR_KEY" "$verify_dir/vector-good" "$verify_dir/vector.sig" && ! "$1" "$VECTOR_KEY" "$verify_dir/vector-bad" "$verify_dir/vector.sig"
}
# The signature checker for this run, in $checker and $checker_name: openssl where it can, else the
# node on the PATH, else the official Node build fetched into the run's own folder (checked against its
# published SHA-256, and deleted with that folder: nothing of it stays installed).
pick_checker() {
  checker=""
  if command -v openssl >/dev/null 2>&1 && checker_works verify_openssl; then
    checker=verify_openssl
    checker_name=openssl
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node_bin=$(command -v node)
    if checker_works verify_node; then
      checker=verify_node
      checker_name=node
      return 0
    fi
  fi
  node_sha_for
  node_archive="$verify_dir/node.tar.gz"
  fetch "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-$platform.tar.gz" "$node_archive" 200000000 || return 1
  [ "$(sha256 "$node_archive")" = "$node_sha" ] || return 1
  tar -xzf "$node_archive" -C "$verify_dir" "node-$NODE_VERSION-$platform/bin/node" || return 1
  node_bin="$verify_dir/node-$NODE_VERSION-$platform/bin/node"
  checker_works verify_node || return 1
  checker=verify_node
  checker_name="Node $NODE_VERSION, fetched for this check"
}

# The entry for $2 (a platform, or dist for the client) in the checked manifest $1, as scripts/server-manifest.ts
# writes it (two-space JSON, which the signature vouches for byte for byte): $entry_file, $entry_sha, $entry_size.
manifest_entry() {
  # by section: the PTY hosts' keys repeat platform names
  case "$2" in
    dist) entry=$(sed -n '/^  "dist": {$/,/^  }/p' "$1") ;;
    pty-*) entry=$(sed -n '/^  "pty": {$/,/^  }/p' "$1" | sed -n "/^    \"${2#pty-}\": {\$/,/^    }/p") ;;
    *) entry=$(sed -n '/^  "assets": {$/,/^  }/p' "$1" | sed -n "/^    \"$2\": {\$/,/^    }/p") ;;
  esac
  entry_file=$(printf '%s\n' "$entry" | sed -n 's/^ *"file": "\([^"]*\)",$/\1/p')
  entry_sha=$(printf '%s\n' "$entry" | sed -n 's/^ *"sha256": "\([0-9a-f]\{64\}\)",$/\1/p')
  entry_size=$(printf '%s\n' "$entry" | sed -n 's/^ *"size": \([0-9]\{1,15\}\)$/\1/p')
}

refuse() {
  [ -z "${stage:-}" ] || rm -rf "$stage"
  fail "$*; nothing was changed"
}

# take <name> <file in stage> <section of the manifest>: the release's file, downloaded into the stage
# and kept only with the name, size and SHA-256 the checked manifest gives it
take() {
  manifest_entry "$stage/ovis-server.json" "$3"
  [ "$entry_file" = "$1" ] && [ -n "$entry_sha" ] && [ -n "$entry_size" ] || refuse "ovis-server.json names no $1 with its SHA-256 and size"
  take_status=0
  fetch "$at/$1" "$stage/$2" "$entry_size" || take_status=$?
  [ "$take_status" != 63 ] || refuse "$1 is larger than the $entry_size bytes ovis-server.json names"
  [ "$take_status" = 0 ] || refuse "could not download $at/$1 (curl exit $take_status)"
  got_size=$(wc -c <"$stage/$2" | tr -d ' ')
  [ "$got_size" -le "$entry_size" ] || refuse "$1 is larger than the $entry_size bytes ovis-server.json names"
  [ "$got_size" = "$entry_size" ] || refuse "$1 is $got_size bytes, not the $entry_size ovis-server.json names"
  got_sha=$(sha256 "$stage/$2")
  [ "$got_sha" = "$entry_sha" ] || refuse "$1 does not match its SHA-256 in ovis-server.json (got $got_sha)"
}

# Reconstruct the exact signed format using only fixed file names, decimal sizes and lowercase digests.
# A byte comparison rejects duplicates, extra fields, noncanonical JSON and a different server release.
# canonical_companion <document> <binary name> <builds...>: the companion each build's file (`<name>-<build>`, .exe on
# Windows) is named in, in that order.
canonical_companion() {
  companion_doc=$1 companion_prefix=$2
  shift 2
  for last_key in "$@"; do :; done
  server_sha=$(sha256 "$stage/ovis-server.json") || return 1
  printf '{\n  "schema": 1,\n  "version": "%s",\n  "serverSha256": "%s",\n  "assets": {\n' "$version" "$server_sha"
  for asset_key in "$@"; do
    manifest_entry "$companion_doc" "$asset_key"
    suffix=
    [ "$asset_key" != windows-x64 ] || suffix=.exe
    [ "$entry_file" = "$companion_prefix-$asset_key$suffix" ] && [ -n "$entry_sha" ] || return 1
    case "$entry_size" in ''|0[0-9]*) return 1 ;; esac
    comma=,
    [ "$asset_key" != "$last_key" ] || comma=
    printf '    "%s": {\n      "file": "%s",\n      "sha256": "%s",\n      "size": %s\n    }%s\n' "$asset_key" "$entry_file" "$entry_sha" "$entry_size" "$comma"
  done
  printf '  }\n}\n'
}

# A companion binary is optional: all its transfers share the same clock, including redirects and the identity probe.
companion_fetch() {
  left=$((companion_end - $(date +%s)))
  [ "$left" -gt 0 ] && [ "$3" -le 33554432 ] || return 1
  case "$1" in
    file:///*)
      # Decode the local file URL before checking its type; never open a pipe, device or symlink.
      path=$(printf '%s\n' "${1#file://}" | LC_ALL=C awk '
        function hex(c) { return index("0123456789abcdef", tolower(c))-1 }
        { for (i=1;i<=length;i++) { c=substr($0,i,1); if (c=="%") {
          a=hex(substr($0,i+1,1)); b=hex(substr($0,i+2,1)); n=16*a+b;
          if (a<0 || b<0 || n<32) exit 1; printf "%c",n; i+=2
        } else { if (c=="?" || c=="#") exit 1; printf "%s",c } } }') || return 1
      [ -f "$path" ] && [ ! -L "$path" ] || return 1 ;;
  esac
  curl -gfsSL --path-as-is --proto '=https,file' --proto-redir '=https' --max-time "$left" --max-filesize "$3" -o "$2" "$1" </dev/null
}

# checked_companion_manifest <binary name> <builds...>: <name>-server.json, signed and bound to this ovis-server.json
checked_companion_manifest() {
  doc="$verify_dir/$1-server.json"
  companion_fetch "$at/$1-server.json" "$doc" 65536 && [ "$(wc -c <"$doc")" -le 65536 ] &&
    companion_fetch "$at/$1-server.json.sig" "$doc.sig" 1024 &&
    [ "$(wc -c <"$doc.sig")" -eq 89 ] && [ "$(wc -l <"$doc.sig")" -eq 1 ] && LC_ALL=C grep -Eqx '[A-Za-z0-9+/]{85}[AQgw]==' "$doc.sig" &&
    "$checker" "$RELEASE_PUBLIC_KEY" "$doc" "$doc.sig" &&
    canonical_companion "$doc" "$@" >"$verify_dir/expected-companion.json" && cmp -s "$doc" "$verify_dir/expected-companion.json"
}

# Each optional native binary gets its own probe and record. Never remove its sibling on failure.
binary_helper() {
  helper_dir="${2:-$stage/bin}"
  case "$1" in
    pty) helper_name=ovis-pty-sidecar helper_label="Rust PTY host" helper_probe=rust_host_runs helper_fetch=fetch without="terminals are mirrored" ;;
    launcher) helper_name=ovis-launcher helper_label="Ovis launcher" helper_probe=launcher_runs helper_fetch=companion_fetch without="the plugin keeps Ovis running with its Bun launcher" helper_builds="linux-x64 linux-arm64 darwin-universal windows-x64" ;;
    *) return 1 ;;
  esac
  case "$platform" in
    linux-x64 | linux-arm64) build=$platform ;;
    darwin-*) build=darwin-universal ;;
    *) return 1 ;;
  esac
  if [ "$1" = pty ]; then
    native_manifest=ovis-server.json
    manifest_entry "$stage/$native_manifest" "pty-$build"
  else
    native_manifest="$helper_name-server.json"
    # shellcheck disable=SC2086 # the builds, one word each
    if ! checked_companion_manifest "$helper_name" $helper_builds; then
      say "no verified $native_manifest for this release, so $without"
      return 1
    fi
    manifest_entry "$verify_dir/$native_manifest" "$build"
  fi
  target="$helper_dir/$helper_name"
  if [ "$entry_file" != "$helper_name-$build" ] || [ -z "$entry_sha" ] || [ -z "$entry_size" ]; then
    say "the signed $native_manifest names no $helper_label for $platform, so $without"
    return 1
  fi
  local_pty=
  if [ "$helper_dir" != "$stage/bin" ] && [ "$entry_size" -le 33554432 ]; then
    present="$stage/bin/$helper_name"
    if [ -f "$present" ] && [ ! -L "$present" ] &&
      [ "$(wc -c <"$present" | tr -d ' ')" = "$entry_size" ] && [ "$(sha256 "$present")" = "$entry_sha" ]; then
      if [ -x "$present" ] && [ -f "$present.json" ] && [ ! -L "$present.json" ] &&
        printf '{"sha256":"%s","version":"%s"}\n' "$entry_sha" "$version" | cmp -s - "$present.json"; then
        say "verified $helper_label already installed"
        return 0
      fi
      # Its signed bytes can restore a PTY host with a missing record or execute bit, even offline.
      [ "$1" != pty ] || local_pty=$present
    fi
  fi
  stage_helper_bytes() {
    if [ -n "$local_pty" ]; then cp "$local_pty" "$target"; else "$helper_fetch" "$at/$entry_file" "$target" "$entry_size"; fi
  }
  if ! mkdir -p "$helper_dir" || ! stage_helper_bytes || [ "$(wc -c <"$target" | tr -d ' ')" != "$entry_size" ] ||
    [ "$(sha256 "$target")" != "$entry_sha" ]; then
    rm -f "$target"
    say "the $helper_label did not download or does not match its SHA-256 and size in $native_manifest, so it is not run and $without"
    return 1
  fi
  if ! chmod 755 "$target" || ! "$helper_probe" "$target"; then
    rm -f "$target"
    say "the $helper_label does not run on this PC, so $without"
    return 1
  fi
  if ! printf '{"sha256":"%s","version":"%s"}\n' "$entry_sha" "$version" >"$target.json"; then
    rm -f "$target" "$target.json"
    say "could not record the $helper_label, so $without"
    return 1
  fi
}

# A failed or interrupted optional download is never inside the release being activated.
# stage_companion <pty|launcher> [repair]
stage_companion() (
  case "$1" in
    pty) companion_name=ovis-pty-sidecar companion_label="Rust PTY host" companion_kind=pty ;;
    launcher) companion_name=ovis-launcher companion_label="Ovis launcher" companion_kind=launcher ;;
    *) return 0 ;;
  esac
  companion_work=$(mktemp -d "$OVIS_HOME/releases/.$companion_kind-XXXXXX") || { say "could not stage the optional $companion_kind"; return 0; }
  verify_dir=$companion_work
  companion_end=$(($(date +%s) + 12))
  prepare_companion() {
    if [ "$2" = repair ]; then
      pick_checker && "$checker" "$RELEASE_PUBLIC_KEY" "$stage/ovis-server.json" "$stage/ovis-server.json.sig" || return 1
    fi
    binary_helper "$1" "$companion_work"
  }
  if bounded 12 prepare_companion "$1" "${2:-install}"; then
    if [ -f "$companion_work/$companion_name.json" ]; then
      if mkdir -p "$stage/bin" && mv -f "$companion_work/$companion_name.json" "$stage/bin/$companion_name.json" &&
        mv -f "$companion_work/$companion_name" "$stage/bin/$companion_name"; then
        [ "$1" != pty ] || say "repaired the Rust PTY host; restart Ovis to attach to live terminals"
      else
        say "could not install the optional $companion_kind"
      fi
    fi
  else
    say "no verified $companion_label installed"
  fi
  rm -rf "$companion_work" || say "could not clean optional $companion_kind files at $companion_work"
)

# One install at a time in OVIS_HOME: $OVIS_HOME/.install.lock, a folder whose pid file, created only where none is,
# holds this shell's pid. Released on every exit, a signal's included; only kill -9 leaves it, stale.
install_lock() {
  lock="$OVIS_HOME/.install.lock"
  mkdir -p "$OVIS_HOME"
  lock_waited=0
  # The claim is the pid file, created only where none is (noclobber opens it O_EXCL in the shell itself): mkdir's
  # exit alone does not exclude, as some mkdir commands report success to two callers at once (uutils coreutils)
  while ! { mkdir "$lock" 2>/dev/null; (set -C; printf '%s\n' "$$" >"$lock/pid") 2>/dev/null; }; do
    if (set -C; printf '%s\n' "$$" >"$lock.break") 2>/dev/null; then
      lock_holder=$(cat "$lock/pid" 2>/dev/null || true)
      lock_stale=0
      if [ -n "$lock_holder" ] && ! kill -0 "$lock_holder" 2>/dev/null; then
        lock_stale=1
      elif [ -z "$lock_holder" ] && [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
        lock_stale=1
      fi
      # removed only while it still holds the record judged stale: a fresh holder's lock is never taken
      if [ "$lock_stale" = 1 ] && [ "$(cat "$lock/pid" 2>/dev/null || true)" = "$lock_holder" ]; then install_lock_drop || true; fi
      rm -rf "$lock.break" 2>/dev/null || true
      [ -e "$lock" ] || continue
    elif [ -n "$(find "$lock.break" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
      rm -rf "$lock.break" 2>/dev/null || true
    fi
    if [ "$lock_waited" -ge "$INSTALL_LOCK_WAIT_SECONDS" ]; then
      fail "another install is running in $OVIS_HOME (pid $(cat "$lock/pid" 2>/dev/null || echo unknown)); run this again once it ends. Nothing was changed"
    fi
    [ "$lock_waited" != 0 ] || say "another install is running in $OVIS_HOME; waiting for it"
    sleep 1
    lock_waited=$((lock_waited + 1))
  done
  trap 'install_unlock' EXIT
  trap 'install_unlock; exit 129' HUP
  trap 'install_unlock; exit 130' INT
  trap 'install_unlock; exit 143' TERM
  # a run cut off between its lock's rename and its removal left that folder: the holder removes it, before its own
  # rename may need the same name. A run releasing its lock may be removing the same folder at that moment, and
  # busybox rm then fails on what the other removed (No such file or directory): neither removal has to succeed, as
  # whatever is left is the next holder's to remove
  rm -rf "$lock".gone-* 2>/dev/null || true
}
install_unlock() {
  if [ -n "${lock:-}" ] && [ "$(cat "$lock/pid" 2>/dev/null || true)" = "$$" ]; then install_lock_drop; fi
  trap - EXIT HUP INT TERM
}
# rm -rf in place unlinks the pid a moment before the folder: a waiter could claim the lock in that moment (its pid
# file is created wherever none is), and the folder it holds would then not be removed (Directory not empty), failing
# the run that let it go
install_lock_drop() {
  mv "$lock" "$lock.gone-$$" && { rm -rf "$lock.gone-$$" 2>/dev/null || true; }
}

# Whether the release of $version runs in OVIS_HOME already: its manifest there names it, and the binary
# has the SHA-256 that manifest gives it
binary_current() {
  [ "$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$OVIS_HOME/bin/ovis-server.json" 2>/dev/null)" = "$version" ] || return 1
  manifest_entry "$OVIS_HOME/bin/ovis-server.json" "$platform"
  [ -n "$entry_sha" ] && [ -f "$OVIS_HOME/bin/ovis-server" ] && [ "$(sha256 "$OVIS_HOME/bin/ovis-server")" = "$entry_sha" ] &&
    [ -f "$OVIS_HOME/bin/dist/index.html" ]
}

# In order, and nothing in OVIS_HOME changes before the last step: the manifest and its signature, checked
# against RELEASE_PUBLIC_KEY and for this very version (a valid signature alone would let an older release
# through); the binary and the client archive, each with the size and SHA-256 the manifest names; the
# archive's listing, only plain files and folders inside it; then releases/<version>-<id> takes its name
# and bin, a link to it, is swapped by one rename.
install_binary() {
  version=$1
  binary_changed=0
  releases_base
  at="$releases/v$version"
  if [ -e "$OVIS_HOME/bin" ] && [ ! -L "$OVIS_HOME/bin" ]; then
    fail "$OVIS_HOME/bin is there and is not this installer's link; move it away and run this again. Nothing was changed"
  fi
  install_lock
  if binary_current; then
    (stage="$OVIS_HOME/bin"; stage_companion pty repair; stage_companion launcher repair)
    install_unlock
    say "Ovis $version is installed already in $OVIS_HOME; nothing to do for the server"
    return 0
  fi
  mkdir -p "$OVIS_HOME/releases"
  rm -rf "$OVIS_HOME"/releases/.stage-* "$OVIS_HOME"/.bin-*
  stage=$(mktemp -d "$OVIS_HOME/releases/.stage-XXXXXX") || fail "could not make a folder in $OVIS_HOME/releases"
  verify_dir="$stage/.check"
  mkdir "$verify_dir"
  fetch "$at/ovis-server.json" "$stage/ovis-server.json" 65536 || refuse "could not download $at/ovis-server.json"
  fetch "$at/ovis-server.json.sig" "$stage/ovis-server.json.sig" 1024 || refuse "could not download $at/ovis-server.json.sig"
  [ "$(wc -l <"$stage/ovis-server.json.sig" | tr -d ' ')" = 1 ] && grep -Eqx '[A-Za-z0-9+/]{86}==' "$stage/ovis-server.json.sig" \
    || refuse "ovis-server.json.sig is not one line of base64 holding a signature"
  pick_checker || refuse "found no way to check the release's signature here (openssl 3, or Node), and could not fetch Node for it"
  "$checker" "$RELEASE_PUBLIC_KEY" "$stage/ovis-server.json" "$stage/ovis-server.json.sig" \
    || refuse "ovis-server.json.sig is not a valid signature of the release's ovis-server.json by the key $RELEASE_PUBLIC_KEY"
  manifest_version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$stage/ovis-server.json")
  [ "$manifest_version" = "$version" ] || refuse "ovis-server.json is for version $manifest_version, not $version"
  grep -qx '  "schema": 1,' "$stage/ovis-server.json" || refuse "ovis-server.json is of a schema this installer does not know; a newer install.sh reads it"
  say "checked the signature with $checker_name"
  take "ovis-server-$platform" ovis-server "$platform"
  take ovis-dist.tar.gz ovis-dist.tar.gz dist
  chmod 755 "$stage/ovis-server"
  dist_names=$(tar -tzf "$stage/ovis-dist.tar.gz" 2>/dev/null) || refuse "could not read ovis-dist.tar.gz"
  if printf '%s\n' "$dist_names" | grep -Eq '^/|(^|/)\.\.(/|$)'; then refuse "ovis-dist.tar.gz holds a path outside its folder"; fi
  dist_list=$(tar -tzvf "$stage/ovis-dist.tar.gz" 2>/dev/null) || refuse "could not read ovis-dist.tar.gz"
  if printf '%s\n' "$dist_list" | grep -q '^[^-d]'; then refuse "ovis-dist.tar.gz holds something other than files and folders"; fi
  mkdir "$stage/dist"
  tar -xzf "$stage/ovis-dist.tar.gz" -C "$stage/dist" --no-same-owner 2>/dev/null || refuse "could not unpack ovis-dist.tar.gz"
  [ -z "$(find "$stage/dist" ! -type f ! -type d)" ] || refuse "ovis-dist.tar.gz unpacked something other than files and folders"
  [ -f "$stage/dist/index.html" ] || refuse "ovis-dist.tar.gz holds no index.html"
  rm -f "$stage/ovis-dist.tar.gz"
  binary_helper pty || :
  stage_companion launcher
  rm -rf "$verify_dir"
  release_name="$version-${stage##*.stage-}"
  mv "$stage" "$OVIS_HOME/releases/$release_name" || refuse "could not move the checked release into place"
  stage=""
  # the release bin names now: a server started from it may still run, so it stays until the next install
  previous="$OVIS_HOME/$(readlink "$OVIS_HOME/bin" 2>/dev/null || true)"
  link="$OVIS_HOME/.bin-$$"
  ln -s "releases/$release_name" "$link" || fail "could not link $OVIS_HOME/bin; nothing was changed"
  # one rename over the old link: -T (GNU) and -h (BSD) keep mv from moving the link into the folder bin names
  if [ "$os" = darwin ]; then swap_flag=-fh; else swap_flag=-fT; fi
  mv "$swap_flag" "$link" "$OVIS_HOME/bin" || { rm -f "$link"; fail "could not swap $OVIS_HOME/bin; nothing was changed"; }
  for old in "$OVIS_HOME"/releases/*; do
    case "$old" in "$OVIS_HOME/releases/$release_name" | "$previous") ;; *) rm -rf "$old" ;; esac
  done
  install_unlock
  binary_changed=1
  say "installed Ovis $version (ovis-server-$platform, checked against the signed ovis-server.json) in $OVIS_HOME"
}

# Whether $1 is herdr-core: it exits 0 from `--version` within 5 s and its first line is `hc X.Y.Z...`, a full version as
# the server's hcVersion (apps/host/herdr-core/discovery.ts) takes it. Only `--version` is run: any other hc command
# starts a core, and other programs are called hc too.
is_core() {
  [ -n "$1" ] && [ -f "$1" ] && [ -x "$1" ] || return 1
  # into a file for the same reason as server_arch's
  core_file=$(mktemp 2>/dev/null) || return 1
  core_status=0
  bounded 5 "$1" --version </dev/null >"$core_file" 2>/dev/null || core_status=$?
  core_version=$(awk 'NR == 1 && /^hc [0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?([[:space:]]|$)/ { print $2 }' "$core_file")
  rm -f "$core_file"
  [ "$core_status" = 0 ] && [ -n "$core_version" ] || return 1
  # An old hc is installed. Do not treat it as absent and install or choose a different runtime.
  core_release=${core_version%%+*}
  if ! at_least "$MIN_HC_VERSION" "${core_release%%-*}" || { [ "${core_release%%-*}" = "$MIN_HC_VERSION" ] && [ "$core_release" != "$MIN_HC_VERSION" ]; }; then
    fail "needs herdr-core $MIN_HC_VERSION or newer. Found hc $core_version. Update it and restart the core when it is safe to interrupt its terminals."
  fi
  return 0
}

core_dirs() {
  settings_dir="$HOME/.config/ovis"
  [ -d "$settings_dir" ] || [ ! -d "$HOME/.config/herdr-web-ui" ] || settings_dir="$HOME/.config/herdr-web-ui"
  state_dir="$HOME/.local/state/ovis"
  [ -d "$state_dir" ] || [ ! -d "$HOME/.local/state/herdr-web-ui" ] || state_dir="$HOME/.local/state/herdr-web-ui"
}

saved_setting() {
  core_dirs
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$settings_dir/env" "$settings_dir/.env" 2>/dev/null \
    | tail -n 1 | sed -e 's/[[:space:]]*$//' -e "s/^[\"']//" -e "s/[\"']\$//"
}

# Where herdr-core gets installed, as the server's usualHcDirs lists it: its own installer, Homebrew, mise, Nix, cargo.
usual_hc_dirs() {
  printf '%s\n' "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin "$HOME/.local/share/mise/shims" "$HOME/.nix-profile/bin" \
    /run/current-system/sw/bin "$HOME/.cargo/bin"
}

# The hc Ovis would run, as the server's findHc looks for it: the one named or saved, then in the usual folders and in
# every PATH folder after them, `herdr-core` before `hc` in each, the first that answers (some window managers ship
# an unrelated `hc`, which a folder later on the PATH does not hide).
find_core() {
  core=""
  for core_candidate in "${OVIS_HC_BIN:-}" "$(saved_setting OVIS_HC_BIN)"; do
    if is_core "$core_candidate"; then core=$core_candidate; return 0; fi
  done
  core_folders=$(usual_hc_dirs; printf '%s\n' "$PATH" | tr ':' '\n')
  core_ifs=$IFS
  IFS='
'
  for core_dir in $core_folders; do
    [ -n "$core_dir" ] || continue
    for core_name in herdr-core hc; do
      if is_core "$core_dir/$core_name"; then IFS=$core_ifs; core="$core_dir/$core_name"; return 0; fi
    done
  done
  IFS=$core_ifs
  return 1
}

# Whether a regular file named $1 is in a folder on the PATH: its existence, not whether it runs, as the server reads it.
on_path() {
  path_ifs=$IFS
  IFS=:
  for path_dir in $PATH; do
    if [ -n "$path_dir" ] && [ -f "$path_dir/$1" ]; then IFS=$path_ifs; return 0; fi
  done
  IFS=$path_ifs
  return 1
}

# Whether herdr's TUI left a trace on this PC: the traces the server reads to keep herdr
# (apps/host/herdr-core/runtime-choice.ts runtimeTraces, tuiInstalled or tuiRunning), a file's existence being one.
herdr_here() {
  on_path herdr && return 0
  [ -f "$HOME/.local/bin/herdr" ] && return 0
  case "${OVIS_HERDR_BIN:-}" in
    "") ;;
    */*) [ -f "$OVIS_HERDR_BIN" ] && return 0 ;;
    *) on_path "$OVIS_HERDR_BIN" && return 0 ;;
  esac
  [ -n "${HERDR_CONFIG_PATH:-}" ] && [ -f "$HERDR_CONFIG_PATH" ] && return 0
  [ -n "${HERDR_SOCKET:-}" ] && [ -e "$HERDR_SOCKET" ] && return 0
  [ -n "${HERDR_SOCKET_PATH:-}" ] && [ -e "$HERDR_SOCKET_PATH" ] && return 0
  for herdr_dir in "${XDG_CONFIG_HOME:-$HOME/.config}/herdr" "$HOME/.config/herdr"; do
    { [ -f "$herdr_dir/config.toml" ] || [ -e "$herdr_dir/herdr.sock" ]; } && return 0
    for herdr_sock in "$herdr_dir"/sessions/*/herdr.sock; do
      [ -e "$herdr_sock" ] && return 0
    done
  done
  return 1
}

# where macOS keeps apps for every user
system_apps() { echo /Applications; }

# Whether the Herdr app is installed, where the server looks for it (runtimeTraces, appInstalled).
herdr_app_here() {
  for app_dir in "$HOME/.local/share/herdr-app" "$HOME/Applications/Herdr.app" "${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app"; do
    [ -e "$app_dir" ] && return 0
  done
  [ "${os:-}" = darwin ] && [ -e "$(system_apps)/Herdr.app" ] && return 0
  return 1
}

# Whether Ovis ran here as a herdr plugin (runtimeTraces, pluginInstalled): the compiled plugin's folder, or the state
# folder herdr keeps for it under either id, which a source plugin has too and which outlives herdr.
ovis_plugin_here() {
  [ -e "$OVIS_HOME/plugin" ] && return 0
  for plugin_id in "$PLUGIN" "$LEGACY_PLUGIN"; do
    [ -e "${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/$plugin_id" ] && return 0
  done
  return 1
}

# herdr-core's release for this platform, "<archive name> <SHA-256>" (releases.herdr.dev/core/<version>/manifest.json),
# equal to HC_RELEASE's; nothing (and status 1) where it has no build.
hc_pin() {
  case "$platform" in
    linux-x64) echo "linux-x86_64 c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d" ;;
    linux-arm64) echo "linux-aarch64 7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d" ;;
    darwin-x64) echo "macos-x86_64 e0fb56a1ed6209bfff082ad78344e2b5847fbe3122db55df355d5bbb4c2a8e33" ;;
    darwin-arm64) echo "macos-aarch64 42627cb9328d181b80aaa82f64e4f404fd7df12f9f8c723269d7208d5ea76d09" ;;
    *) return 1 ;;
  esac
}

# herdr-core for a PC with no herdr, as Settings installs it (apps/host/herdr-core/install.ts): the pinned release,
# checked against its SHA-256, its herdr-core asked --version and linked into BIN_DIR where nothing has that name,
# and hc linked to it where no hc is. Sets core.
install_hc() {
  hc_archive=$(hc_pin | awk '{ print $1 }')
  hc_sha=$(hc_pin | awk '{ print $2 }')
  hc_dest="$BIN_DIR/herdr-core"
  if [ -e "$hc_dest" ] || [ -L "$hc_dest" ]; then
    fail "$hc_dest is there but does not answer as herdr-core; move it away and run this again, or run it with OVIS_RUNTIME=herdr"
  fi
  say "no herdr on this PC, so Ovis runs on herdr-core: installing herdr-core $HC_VERSION into $BIN_DIR"
  hc_work=$(mktemp -d) || fail "could not make a folder to download herdr-core into"
  if ! curl -fsSL --max-time 120 "https://releases.herdr.dev/core/$HC_VERSION/herdr-core-$hc_archive.tar.gz" -o "$hc_work/hc.tar.gz"; then
    rm -rf "$hc_work"
    fail "could not download herdr-core $HC_VERSION from releases.herdr.dev. Check the connection and run this again, or run it with OVIS_RUNTIME=herdr"
  fi
  if [ "$(sha256 "$hc_work/hc.tar.gz")" != "$hc_sha" ]; then
    rm -rf "$hc_work"
    fail "the herdr-core download does not match its pinned checksum, so nothing was installed"
  fi
  # the member named, nothing else: the archive's other files are its license and notices
  if ! (cd "$hc_work" && tar -xzf hc.tar.gz herdr-core) </dev/null >/dev/null 2>&1; then
    rm -rf "$hc_work"
    fail "the herdr-core download could not be unpacked, so nothing was installed"
  fi
  [ -d "$BIN_DIR" ] && hc_bin_was=1 || hc_bin_was=0
  mkdir -p "$BIN_DIR"
  # asked only where it will run, beside its place (a temporary folder mounted noexec runs nothing), then linked: never
  # over one; a folder made for it goes again with a refusal
  hc_staged="$BIN_DIR/.herdr-core.ovis-$$"
  cp "$hc_work/herdr-core" "$hc_staged" && chmod 755 "$hc_staged" || { rm -rf "$hc_work" "$hc_staged"; fail "could not copy herdr-core into $BIN_DIR"; }
  rm -rf "$hc_work"
  if ! hc_is "$hc_staged"; then
    rm -f "$hc_staged"
    [ "$hc_bin_was" = 1 ] || rmdir "$BIN_DIR" 2>/dev/null || true
    fail "the downloaded herdr-core is not herdr-core $HC_VERSION that runs from $BIN_DIR on this PC, so nothing was installed"
  fi
  if ! ln "$hc_staged" "$hc_dest" 2>/dev/null; then
    rm -f "$hc_staged"
    fail "another herdr-core appeared in $BIN_DIR, so nothing was installed"
  fi
  rm -f "$hc_staged"
  if [ ! -e "$BIN_DIR/hc" ] && [ ! -L "$BIN_DIR/hc" ] && ! command -v hc >/dev/null 2>&1; then
    ln -s herdr-core "$BIN_DIR/hc" 2>/dev/null || true
  fi
  core=$hc_dest
}

# Whether $1 is herdr-core HC_VERSION: asked `--version` once, bounded, it exits 0 and its first line is `hc HC_VERSION`.
hc_is() {
  [ -n "$1" ] && [ -f "$1" ] && [ -x "$1" ] || return 1
  hc_answer=$(mktemp) || return 1
  hc_status=0
  bounded 5 "$1" --version </dev/null >"$hc_answer" 2>/dev/null || hc_status=$?
  hc_first=$(sed -n 1p "$hc_answer")
  rm -f "$hc_answer"
  [ "$hc_status" = 0 ] || return 1
  case "$hc_first" in "hc $HC_VERSION" | "hc $HC_VERSION "*) return 0 ;; *) return 1 ;; esac
}

# The runtime: OVIS_RUNTIME, else herdr-core for an earlier install on it; herdr wherever herdr left a trace or Ovis ran
# as a herdr plugin, whether or not hc answers; herdr-core where an hc answers (the Herdr app's included); herdr with
# the Herdr app and no answering hc, whose hc this never installs; and elsewhere on Linux and macOS the pinned
# herdr-core installed (install_hc). The server picks the same by itself (runtime-choice.ts detectRuntime), except that
# it installs nothing: where no hc answers it keeps herdr.
pick_runtime() {
  case "${OVIS_RUNTIME:-}" in
    herdr) runtime=herdr; return 0 ;;
    herdr-core) runtime=herdr-core ;;
    "")
      if [ -d "$APP_DIR/.git" ] || [ "$(cat "$OVIS_HOME/runtime" 2>/dev/null || true)" = herdr-core ]; then
        runtime=herdr-core
      elif herdr_here || ovis_plugin_here; then
        runtime=herdr
        return 0
      elif find_core; then
        runtime=herdr-core
      elif ! herdr_app_here && hc_pin >/dev/null; then
        runtime=herdr-core
        install_hc
      else
        runtime=herdr
        return 0
      fi
      ;;
    *) fail "OVIS_RUNTIME=$OVIS_RUNTIME is not a runtime Ovis knows: use herdr or herdr-core" ;;
  esac
  [ -n "${core:-}" ] || find_core \
    || fail "Ovis here runs on herdr-core (OVIS_RUNTIME, or the install in $APP_DIR), but no herdr-core (hc) answers on this PC. Install it (https://herdr.dev/core), or set OVIS_HC_BIN to it, and run this again."
  if command -v herdr >/dev/null 2>&1 && herdr plugin list 2>/dev/null | grep -q -e "$PLUGIN " -e "$LEGACY_PLUGIN "; then
    fail "Ovis already runs here as a herdr plugin. To show herdr-core's terminals with it, put OVIS_RUNTIME=herdr-core in the .env file in the folder 'herdr plugin config-dir $PLUGIN' prints and restart it (Stop and Start Ovis); or remove the plugin first (herdr plugin uninstall $PLUGIN)."
  fi
}

# The settings file of Ovis on herdr-core (core_dirs), which its service hands apps/cli/plugin.ts as
# HERDR_PLUGIN_CONFIG_DIR, so a herdr plugin's settings found later are not read in its place; owner-only,
# as the token in it needs. It names the hc found. For a release that saves the first runtime (reads_first_runtime) the
# runtime is Settings' choice the first start saves, and an OVIS_RUNTIME an earlier install wrote here is left as it
# is; for one from before, OVIS_RUNTIME=herdr-core in place of any runtime a file named, as before.
core_settings() {
  core_dirs
  mkdir -p "$settings_dir"
  [ -e "$settings_dir/env" ] || (umask 077 && : >"$settings_dir/env")
  settings_lines='OVIS_HC_BIN|HERDR_WEB_HC_BIN'
  settings_runtime=""
  reads_first_runtime || { settings_lines='OVIS_RUNTIME|OVIS_HC_BIN|HERDR_WEB_RUNTIME|HERDR_WEB_HC_BIN'; settings_runtime=OVIS_RUNTIME=herdr-core; }
  for settings_file in "$settings_dir/env" "$settings_dir/.env"; do
    if [ -z "$settings_runtime" ] && grep -Eqs '^[[:space:]]*(OVIS_RUNTIME|HERDR_WEB_RUNTIME)[[:space:]]*=' "$settings_file"; then
      say "$settings_file names OVIS_RUNTIME, which decides the runtime, so Settings > Runtime cannot change it while it is there"
    elif [ -n "$settings_runtime" ] && grep -Es '^[[:space:]]*(OVIS_RUNTIME|HERDR_WEB_RUNTIME)[[:space:]]*=' "$settings_file" | grep -qv '=[[:space:]]*["'\'']*herdr-core["'\'']*[[:space:]]*$'; then
      say "$settings_file named another runtime; Ovis runs on herdr-core now"
    fi
    grep -Eqs "^[[:space:]]*($settings_lines)[[:space:]]*=" "$settings_file" || continue
    # a copy with the file's own mode, then moved over it: an interrupted run leaves the file whole
    cp -p "$settings_file" "$settings_file.new" || fail "could not write $settings_file"
    grep -Ev "^[[:space:]]*($settings_lines)[[:space:]]*=" "$settings_file" >"$settings_file.new" || true
    mv -f "$settings_file.new" "$settings_file" || fail "could not write $settings_file"
  done
  # a last line without its newline would run into the new one
  if [ -s "$settings_dir/env" ] && [ -n "$(tail -c 1 "$settings_dir/env")" ]; then echo >>"$settings_dir/env"; fi
  [ -z "$settings_runtime" ] || (umask 077 && printf '%s\n' "$settings_runtime" >>"$settings_dir/env")
  [ -z "${core:-}" ] || printf '%s\n' "OVIS_HC_BIN=$core" >>"$settings_dir/env"
  for settings_name in HC_SESSION HC_SOCKET; do
    eval "settings_value=\${${settings_name}:-}"
    [ -n "$settings_value" ] || continue
    ! grep -qs "^[[:space:]]*${settings_name}[[:space:]]*=" "$settings_dir/env" "$settings_dir/.env" || continue
    printf '%s=%s\n' "$settings_name" "$settings_value" >>"$settings_dir/env"
  done
}

# Whether the Ovis this installs saves OVIS_FIRST_RUNTIME as Settings' choice (runtime-choice.ts firstRuntime): the
# release downloaded, or the checkout's package.json, against the first release that does.
reads_first_runtime() {
  if [ "${binary:-0}" = 1 ]; then
    first_version=${version:-}
  else
    first_version=$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "${root:-$APP_DIR}/package.json" 2>/dev/null | head -n 1)
  fi
  [ -n "$first_version" ] && at_least "$FIRST_RUNTIME_SINCE" "$first_version"
}

# Ovis's first start on herdr-core, made by this install itself before any service is set up: a server that reads
# OVIS_FIRST_RUNTIME saves herdr-core as Settings' choice in its own state folder for the port it serves on, where none
# is saved, so the service's starts after it find the choice. One from before is told OVIS_RUNTIME instead (core_settings).
core_first_start() {
  if reads_first_runtime; then
    (OVIS_FIRST_RUNTIME=herdr-core; export OVIS_FIRST_RUNTIME; "$@" start </dev/null)
  else
    "$@" start </dev/null
  fi
}

# A value for a plist <string>, with &, < and > as XML entities.
xml_text() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
# A value inside a double-quoted systemd unit word: \ and " escaped, % (its specifier sign) doubled, and
# for an Exec line ($2 = exec) $ doubled too, since systemd expands $NAME there.
unit_text() {
  if [ "${2:-}" = exec ]; then
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g'
  else
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g'
  fi
}

core_service() {
  # one line each in the unit: a newline in a value would start a directive of its own
  case "$PATH$settings_dir$state_dir$APP_DIR$OVIS_HOME" in *'
'*) fail "a newline in PATH or HOME cannot go into a service file; remove it and run this again" ;; esac
  bun_bin=${1:-$(command -v bun)}
  service_entry=${2:-$APP_DIR/scripts/plugin.ts}
  start_line="HERDR_PLUGIN_CONFIG_DIR=$settings_dir HERDR_PLUGIN_STATE_DIR=$state_dir ${1:-bun} $service_entry start"
  if [ "${no_service:-0}" = 1 ]; then
    say "--no-service: Ovis starts now and sets up no service, so after a restart it starts only with: $start_line"
    return 0
  fi
  if [ "$os" = darwin ]; then
    agent="$HOME/Library/LaunchAgents/$AGENT_LABEL.plist"
    mkdir -p "$(dirname "$agent")" "$HOME/Library/Logs/Ovis"
    # AbandonProcessGroup: the server the start leaves running is not launchd's to end when the start exits
    cat >"$agent" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$AGENT_LABEL</string>
  <key>ProgramArguments</key><array><string>$(xml_text "$bun_bin")</string><string>$(xml_text "$service_entry")</string><string>start</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(xml_text "$PATH")</string>
    <key>HERDR_PLUGIN_CONFIG_DIR</key><string>$(xml_text "$settings_dir")</string>
    <key>HERDR_PLUGIN_STATE_DIR</key><string>$(xml_text "$state_dir")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$(xml_text "$HOME/Library/Logs/Ovis/start.log")</string>
  <key>StandardErrorPath</key><string>$(xml_text "$HOME/Library/Logs/Ovis/start.log")</string>
</dict>
</plist>
EOF
    launchctl bootout "gui/$(id -u)/$AGENT_LABEL" >/dev/null 2>&1 || true
    if launchctl bootstrap "gui/$(id -u)" "$agent" >/dev/null 2>&1; then
      say "Ovis starts at login (launchd: $agent)"
    else
      say "launchd did not take $agent, so Ovis does not start by itself at login; start it with: $start_line"
    fi
  elif command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$SERVICE.service"
    mkdir -p "$(dirname "$unit")"
    # oneshot that stays active: the server the start leaves running stays in the unit, and stop ends it
    cat >"$unit" <<EOF
[Unit]
Description=Ovis on herdr-core

[Service]
Type=oneshot
RemainAfterExit=yes
CPUWeight=10000
IOWeight=10000
Environment="PATH=$(unit_text "$PATH")"
Environment="HERDR_PLUGIN_CONFIG_DIR=$(unit_text "$settings_dir")"
Environment="HERDR_PLUGIN_STATE_DIR=$(unit_text "$state_dir")"
ExecStart="$(unit_text "$bun_bin" exec)" "$(unit_text "$service_entry" exec)" start
ExecStop="$(unit_text "$bun_bin" exec)" "$(unit_text "$service_entry" exec)" stop
TimeoutStartSec=120

[Install]
WantedBy=default.target
EOF
    if systemctl --user daemon-reload </dev/null >/dev/null 2>&1 && systemctl --user enable --now "$SERVICE.service" </dev/null >/dev/null 2>&1; then
      say "Ovis starts at login (systemd: systemctl --user status $SERVICE)"
      if loginctl show-user "$(id -un)" -p Linger 2>/dev/null | grep -q '=no$'; then
        say "to keep it running while nobody is logged in to this PC, run: loginctl enable-linger $(id -un)"
      fi
    else
      say "systemd did not take $unit, so Ovis does not start by itself at login; start it with: $start_line"
    fi
  else
    say "this PC has no user service manager (systemd), so Ovis does not start by itself after a restart; start it with: $start_line"
  fi
}

herdr_running() { herdr status server --json 2>/dev/null </dev/null | grep -q '"running":true'; }

# Lingering keeps this user's service manager, and so herdr, running with nobody logged in, and starts it at boot. It
# is turned on only after an explicit "no" and only where no password is asked; the installer notes that it did
# ($OVIS_HOME/lingering), so the guide's Uninstall turns it off again. $lingering: on, turned-on, off or unknown.
keep_lingering() {
  linger_user=$(id -un)
  lingering=$(loginctl show-user "$linger_user" -p Linger --value 2>/dev/null </dev/null) || lingering=""
  case "$lingering" in
    yes) lingering=on ;;
    no)
      lingering=off
      if loginctl --no-ask-password enable-linger "$linger_user" </dev/null >/dev/null 2>&1; then
        mkdir -p "$OVIS_HOME"
        printf '%s\n' "$linger_user" >"$OVIS_HOME/lingering"
        lingering=turned-on
      fi
      ;;
    *) lingering=unknown ;;
  esac
}

# Whether this PC is used with a desktop: there herdr is the person's to open, as before, and a login service would
# start it at boot, before the desktop gives the person's session its display, so its terminals would lack it. Told from
# this login (XDG_SESSION_TYPE x11, wayland or mir; where no session type is set, an X or Wayland display: forwarded X
# alone, in an SSH login's tty session, does not count) and from the machine, for an SSH login into a desktop PC: a
# display manager is enabled, or this user has a graphical session. systemd's default target says nothing: Debian and
# Ubuntu ship graphical.target as the default on servers too. $desktop_found names what was found.
desktop_pc() {
  case "${XDG_SESSION_TYPE:-}" in
    x11 | wayland | mir) desktop_found="a desktop session"; return 0 ;;
    "") if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then desktop_found="a desktop session"; return 0; fi ;;
  esac
  if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled --quiet display-manager.service </dev/null 2>/dev/null; then
    desktop_found="a display manager (a desktop's login screen)"
    return 0
  fi
  command -v loginctl >/dev/null 2>&1 || return 1
  desktop_found="a graphical session of yours"
  [ -z "$(loginctl show-user "$(id -un)" -p Display --value 2>/dev/null </dev/null || true)" ] || return 0
  for desktop_id in $(loginctl list-sessions --no-legend 2>/dev/null </dev/null | awk '{ print $1 }'); do
    case "$(loginctl show-session "$desktop_id" -p Type --value 2>/dev/null </dev/null || true)" in
      x11 | wayland | mir) desktop_found="a graphical session"; return 0 ;;
    esac
  done
  return 1
}

# The PATH a service gives herdr, and so its terminals: the user's own, in its order, with the folders this installer
# puts herdr and Bun in added at the end where it lacks them.
service_path() {
  service_path=${original_path:-$PATH}
  for service_dir in "$BIN_DIR" "$HOME/.bun/bin"; do
    case ":$service_path:" in *":$service_dir:"*) ;; *) service_path="$service_path:$service_dir" ;; esac
  done
}

# A locale's name that says UTF-8 (en_US.UTF-8, C.utf8, ko_KR.UTF-8@euro).
utf8_locale() { case "$1" in *.[Uu][Tt][Ff]-8 | *.[Uu][Tt][Ff]8 | *.[Uu][Tt][Ff]-8@* | *.[Uu][Tt][Ff]8@*) return 0 ;; esac; return 1; }

# Whether the unit at its fixed path is the one this installer writes (its description), not someone else's.
herdr_unit_ours() {
  herdr_unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$HERDR_SERVICE.service"
  grep -qsxF "Description=$HERDR_UNIT_DESCRIPTION" "$herdr_unit"
}

# The unit an earlier run wrote, where none is wanted now ($1, said in the closing lines as $herdr_unit_gone): lingering
# is off (turned off since, or refused), so at every login it would start herdr inside the user's service manager, which
# logind ends with that login and every terminal with it, and a herdr the person starts would attach to that one instead
# of starting one that outlives the logout; --no-service; or this PC has a desktop. It is disabled and removed, never
# stopped (a stop would end nothing anyway). The note that the installer turned lingering on goes only when lingering is
# off: otherwise it is still on, and the guide's Uninstall turns it off. Fails where there is no such unit of ours.
forget_herdr_unit() {
  herdr_unit_ours || return 1
  systemctl --user disable "$HERDR_SERVICE.service" </dev/null >/dev/null 2>&1 || true
  rm -f "$herdr_unit"
  [ "$1" != linger-off ] || rm -f "$OVIS_HOME/lingering"
  systemctl --user daemon-reload </dev/null >/dev/null 2>&1 || true
  herdr_unit_gone=$1
}

# herdr runs (nothing is started or stopped then), but the unit an earlier run wrote goes where none is wanted now:
# --no-service, a desktop, or lingering off (forget_herdr_unit). With lingering off and the unit run at this login, the
# herdr that runs is most likely the one it started, inside the service manager: $herdr_doomed says so, and the closing
# lines say what that means.
unit_not_wanted() {
  [ "$os" = linux ] && herdr_unit_ours || return 0
  herdr_bin=$(command -v herdr)
  if [ "${no_service:-0}" = 1 ]; then
    forget_herdr_unit declined || true
  elif desktop_pc; then
    forget_herdr_unit desktop || true
  elif [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null </dev/null || true)" != yes ]; then
    herdr_unit_ran=$(systemctl --user is-active "$HERDR_SERVICE.service" 2>/dev/null </dev/null || true)
    forget_herdr_unit linger-off || return 0
    [ "$herdr_unit_ran" != active ] || herdr_doomed=1
  fi
}

# herdr's server, started headless where none runs (herdr just installed, or installed and stopped): the plugin starts
# with it (its startup hook), so the app runs now. The user's service manager starts it again: on macOS the Mac app's
# LaunchAgent (apps/mobile/mac/README.md) at login; on a Linux PC used without a desktop ovis-herdr.service, only where
# lingering is on (turned on here when no password is asked), so at boot and past every logout. Without lingering a
# user service would run herdr inside the user's manager, which logind stops with the last session, and every terminal
# with it: there, as on a PC with a desktop (desktop_pc), with --no-service, or without a service manager, herdr is
# started once in a session of its own, which outlives a logout as a herdr started by hand does, and nothing starts it
# after a restart; a unit an earlier run wrote goes (forget_herdr_unit). On a Mac the agent is set up at the screen too:
# launchd runs it inside the person's login, with that login's window server and keychain, as the Mac app's does.
# Neither service ever stops herdr: herdr's own update hands its terminals to a new server and exits, and a service that
# took that exit for the end of herdr would stop the new server with them; disabling it (the guide's Uninstall) leaves
# herdr running. herdr's output (as the services') stays away from this installer's, which a script may be reading to
# its end. $herdr_kept says how: systemd, launchd, login (launchd from the next login), linger-off, desktop, declined or
# once. Fails when herdr does not answer within 20 s.
start_herdr() {
  herdr_bin=$(command -v herdr)
  service_path
  case "$service_path$HOME$herdr_bin${HERDR_SESSION:-}${LANG:-}${LC_ALL:-}${LC_CTYPE:-}" in *'
'*) fail "a newline in PATH, HOME, HERDR_SESSION or the locale cannot go into a service file; remove it and run this again" ;; esac
  if [ "${no_service:-0}" = 1 ]; then
    herdr_kept=declined
  elif [ "$os" = darwin ]; then
    herdr_kept=login
    herdr_agent="$HOME/Library/LaunchAgents/$HERDR_AGENT_LABEL.plist"
    mkdir -p "$(dirname "$herdr_agent")" "$HOME/Library/Logs/Ovis"
    # the Mac app's keys: launchd gives a job no locale, and the panes' shells read Korean and emoji as bytes without
    # LC_CTYPE; AbandonProcessGroup, or launchd would end the server herdr hands its terminals to when herdr exits
    {
      printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' '<plist version="1.0">' '<dict>'
      printf '  <key>Label</key><string>%s</string>\n' "$HERDR_AGENT_LABEL"
      printf '  <key>ProgramArguments</key><array><string>%s</string><string>server</string></array>\n' "$(xml_text "$herdr_bin")"
      printf '%s\n' '  <key>RunAtLoad</key><true/>'
      printf '  <key>WorkingDirectory</key><string>%s</string>\n' "$(xml_text "$HOME")"
      printf '%s\n' '  <key>EnvironmentVariables</key><dict>'
      printf '    <key>PATH</key><string>%s</string>\n' "$(xml_text "$service_path")"
      printf '    <key>HOME</key><string>%s</string>\n' "$(xml_text "$HOME")"
      printf '%s\n' '    <key>LC_CTYPE</key><string>UTF-8</string>'
      [ -z "${HERDR_SESSION:-}" ] || printf '    <key>HERDR_SESSION</key><string>%s</string>\n' "$(xml_text "$HERDR_SESSION")"
      printf '%s\n' '  </dict>' '  <key>AbandonProcessGroup</key><true/>'
      printf '  <key>StandardOutPath</key><string>%s</string>\n' "$(xml_text "$HOME/Library/Logs/Ovis/herdr-server.log")"
      printf '  <key>StandardErrorPath</key><string>%s</string>\n' "$(xml_text "$HOME/Library/Logs/Ovis/herdr-server.log")"
      printf '%s\n' '  <key>ProcessType</key><string>Interactive</string>' '</dict>' '</plist>'
    } >"$herdr_agent.new"
    mv -f "$herdr_agent.new" "$herdr_agent"
    herdr_job="gui/$(id -u)/$HERDR_AGENT_LABEL"
    # an agent the Mac app's Remove disabled stays off until enabled; a loaded one is kicked, never booted out
    launchctl enable "$herdr_job" </dev/null >/dev/null 2>&1 || true
    if launchctl print "$herdr_job" </dev/null >/dev/null 2>&1; then
      ! launchctl kickstart "$herdr_job" </dev/null >/dev/null 2>&1 || herdr_kept=launchd
    elif launchctl bootstrap "gui/$(id -u)" "$herdr_agent" </dev/null >/dev/null 2>&1; then
      herdr_kept=launchd
    fi
    # otherwise no login at this Mac's screen (reached over SSH alone): launchd loads the agent at the next one
  elif desktop_pc; then
    herdr_kept=desktop
  elif ! { command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }; then
    herdr_kept=once
  elif keep_lingering; [ "$lingering" != on ] && [ "$lingering" != turned-on ]; then
    herdr_kept=linger-off
  else
    herdr_kept=once
    herdr_unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$HERDR_SERVICE.service"
    mkdir -p "$(dirname "$herdr_unit")"
    # a UTF-8 locale, as the Mac app gives launchd's job: the installer's own when it has one, else C.UTF-8
    herdr_ctype=C.UTF-8
    for herdr_locale in "${LC_ALL:-}" "${LC_CTYPE:-}" "${LANG:-}"; do
      if utf8_locale "$herdr_locale"; then herdr_ctype=$herdr_locale; break; fi
    done
    # oneshot that stays active and starts herdr in the background: systemd follows no process of it, and with
    # KillMode=process and no ExecStop a stop or restart of the unit ends nothing that runs. herdr runs in the home
    # folder, as from a login, not in systemd's /, and its output goes to the journal (journalctl --user -u ovis-herdr)
    {
      printf '%s\n' '[Unit]' "Description=$HERDR_UNIT_DESCRIPTION" '' '[Service]' 'Type=oneshot' 'RemainAfterExit=yes' 'KillMode=process' 'WorkingDirectory=~' 'CPUWeight=10000' 'IOWeight=10000'
      printf 'Environment="PATH=%s"\n' "$(unit_text "$service_path")"
      printf 'Environment="LC_CTYPE=%s"\n' "$(unit_text "$herdr_ctype")"
      ! utf8_locale "${LANG:-}" || printf 'Environment="LANG=%s"\n' "$(unit_text "$LANG")"
      [ -z "${HERDR_SESSION:-}" ] || printf 'Environment="HERDR_SESSION=%s"\n' "$(unit_text "$HERDR_SESSION")"
      # shellcheck disable=SC2016 # $$0 is systemd's escape for the $0 of sh -c
      printf 'ExecStart=/bin/sh -c '\''"$$0" server </dev/null &'\'' "%s"\n' "$(unit_text "$herdr_bin" exec)"
      printf '%s\n' '' '[Install]' 'WantedBy=default.target'
    } >"$herdr_unit.new"
    mv -f "$herdr_unit.new" "$herdr_unit"
    # restart, not start: a unit still active from an earlier start whose herdr was stopped since would start nothing
    if systemctl --user daemon-reload </dev/null >/dev/null 2>&1 && systemctl --user enable "$HERDR_SERVICE.service" </dev/null >/dev/null 2>&1 \
      && systemctl --user restart "$HERDR_SERVICE.service" </dev/null >/dev/null 2>&1; then
      herdr_kept=systemd
    else
      say "systemd did not take $herdr_unit, so herdr does not start by itself"
    fi
  fi
  # a unit an earlier run wrote, where none is wanted now (lingering off, --no-service, a desktop)
  case "$os:$herdr_kept" in linux:linger-off | linux:declined | linux:desktop) forget_herdr_unit "$herdr_kept" || true ;; esac
  herdr_pid=""
  if [ "$herdr_kept" != systemd ] && [ "$herdr_kept" != launchd ]; then
    if command -v setsid >/dev/null 2>&1; then herdr_detach=setsid; elif command -v nohup >/dev/null 2>&1; then herdr_detach=nohup; else herdr_detach=""; fi
    # shellcheck disable=SC2086 # no word when there is neither
    (cd "$HOME" && exec $herdr_detach "$herdr_bin" server </dev/null >/dev/null 2>&1) &
    herdr_pid=$!
  fi
  herdr_waited=0
  until herdr_running; do
    # a herdr started here that ended (a zombie until this shell reaps it) answers no more: said at once, not after the bound
    if [ -n "$herdr_pid" ] && { ! kill -0 "$herdr_pid" 2>/dev/null || ps -o stat= -p "$herdr_pid" 2>/dev/null | grep -q '^Z'; }; then
      herdr_running && break
      return 1
    fi
    herdr_waited=$((herdr_waited + 1))
    [ "$herdr_waited" -lt 20 ] || return 1
    sleep 1
  done
}

# Why herdr did not start, where to read it.
herdr_failed() {
  case "${herdr_kept:-once}" in
    systemd) herdr_log="journalctl --user -u $HERDR_SERVICE" ;;
    launchd) herdr_log="$HOME/Library/Logs/Ovis/herdr-server.log" ;;
    *) herdr_log="run $(quoted "$herdr_bin") server" ;;
  esac
  say "herdr did not start, so neither did the app; to see why: $herdr_log"
}

ref_not_moved() {
  [ -n "${OVIS_REF:-${HERDR_WEB_UI_REF:-}}" ] || return 0
  # What git answers, by the rule apps/cli/plugin-launch.ts (checkoutCommit) and install.ps1 read the installed commit
  # by: a checkout's top level has its commit; a folder inside another repository (--show-prefix names its path there:
  # git would read that repository's commit, not the plugin's) or one git says is no repository has none; anything else
  # is git failing, which is said with git's first line (untranslated: LC_ALL=C). Only git's stdout is the prefix and
  # the commit: a warning it prints on stderr while it succeeds is neither. With no checkout to read (herdr did not name
  # the plugin's root), git -C "" would read the current directory's. With no file for git's stderr (mktemp failed), the
  # commit is still read, git's stderr discarded, and git's failures, which can no longer be told apart, are not said.
  ref_not_moved_at=""
  if [ -n "$1" ]; then
    ref_not_moved_err=$(mktemp 2>/dev/null) || ref_not_moved_err=""
    if ref_not_moved_git=$(LC_ALL=C git -C "$1" rev-parse --show-prefix 2>"${ref_not_moved_err:-/dev/null}" </dev/null); then
      if [ -z "$ref_not_moved_git" ]; then
        if ref_not_moved_git=$(LC_ALL=C git -C "$1" rev-parse --short=12 HEAD 2>"${ref_not_moved_err:-/dev/null}" </dev/null); then
          ref_not_moved_at="the installed checkout is at commit $ref_not_moved_git; "
        elif [ -n "$ref_not_moved_err" ]; then
          ref_not_moved_at="git could not read the installed checkout's commit ($(sed -n 1p "$ref_not_moved_err")); "
        fi
      fi
    elif [ -n "$ref_not_moved_err" ] && ! grep -q "not a git repository" "$ref_not_moved_err"; then
      ref_not_moved_at="git could not read the installed checkout's commit ($(sed -n 1p "$ref_not_moved_err")); "
    fi
    [ -z "$ref_not_moved_err" ] || rm -f "$ref_not_moved_err"
  fi
  say "${ref_not_moved_at}OVIS_REF does not move an installed Ovis (INSTALL.md, Update)"
}

install_native_helpers() {
  [ ! -f "$1/scripts/pty-sidecar.ts" ] || (cd "$1" && bun scripts/pty-sidecar.ts install </dev/null) || true
}

export_core_settings() {
  core_settings
  HERDR_PLUGIN_CONFIG_DIR=$settings_dir
  HERDR_PLUGIN_STATE_DIR=$state_dir
  export HERDR_PLUGIN_CONFIG_DIR HERDR_PLUGIN_STATE_DIR
}

# start_plugin_via_herdr binary|source: starts the plugin's app through herdr (or starts herdr, whose startup hook starts
# it) and waits until the app's status says running; source also shows the plugin log's reason when it does not
start_plugin_via_herdr() {
  start_mode=$1
  ovis_wait=25
  if herdr_running; then
    unit_not_wanted
    herdr plugin action invoke "$PLUGIN.start" >/dev/null </dev/null
  elif start_herdr; then
    ovis_wait=60
  else
    herdr_failed
    return 0
  fi
  tries=0
  while :; do
    if [ "$start_mode" = binary ]; then
      ovis_cli status </dev/null 2>/dev/null | grep -q '^running' && break
    else
      bun "$root/scripts/plugin.ts" status </dev/null | grep -q '^running' && break
    fi
    tries=$((tries + 1))
    if [ "$tries" -ge "$ovis_wait" ]; then
      say "did not start within $ovis_wait s; see: herdr plugin log list"
      if [ "$start_mode" != binary ]; then
        # the start ran inside herdr, so what it said is in herdr's plugin log, not on this terminal
        # shellcheck disable=SC2016 # JavaScript, not shell
        herdr plugin log list 2>/dev/null </dev/null | bun -e 'const logs = JSON.parse(await Bun.stdin.text()).result.logs.filter((log) => log.plugin_id === process.argv[1] && log.stderr); if (logs.length > 0) console.error(logs.at(-1).stderr.trim())' "$PLUGIN" || true
      fi
      break
    fi
    sleep 1
  done
}

# Ovis on herdr-core, without herdr or its plugin: its own checkout in APP_DIR, its native helpers,
# settings and service, and a start now.
install_core() {
  if [ -d "$APP_DIR/.git" ]; then
    say "already installed in $APP_DIR, on herdr-core; Settings → Updates keeps it current"
    ref_not_moved "$APP_DIR"
  elif [ -e "$APP_DIR" ]; then
    fail "$APP_DIR is there but is not an Ovis checkout; move it away and run this again"
  else
    ref=${OVIS_REF:-${HERDR_WEB_UI_REF:-$(latest_release)}}
    [ -n "$ref" ] || fail "could not look up the latest release on github.com. Check the connection and run this again."
    say "found herdr-core ($core), so Ovis runs on it: no herdr or herdr plugin needed"
    say "installing Ovis $ref into $APP_DIR (about a minute)"
    rm -rf "$APP_DIR.new"
    mkdir -p "$(dirname "$APP_DIR")"
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$ref" "https://github.com/$REPO.git" "$APP_DIR.new" </dev/null \
      || { rm -rf "$APP_DIR.new"; fail "could not download Ovis $ref from github.com. Check the connection and run this again."; }
    git -C "$APP_DIR.new" checkout --quiet -B main </dev/null || { rm -rf "$APP_DIR.new"; fail "could not set up the checkout in $APP_DIR.new"; }
    log=$(mktemp)
    if ! (cd "$APP_DIR.new" && sh scripts/preflight.sh && sh scripts/with-bun.sh install && sh scripts/with-bun.sh run build) </dev/null >"$log" 2>&1; then
      cat "$log" >&2
      rm -rf "$log" "$APP_DIR.new"
      fail "could not build Ovis $ref; its output is above"
    fi
    rm -f "$log"
    mv "$APP_DIR.new" "$APP_DIR"
    new_install=1
  fi
  root=$APP_DIR
  export_core_settings
  code=$(running_code "$root")
  install_native_helpers "$code"
  core_started=0
  core_first_start bun "$root/scripts/plugin.ts" || core_started=1
  core_service
  [ "$core_started" = 0 ] || say "Ovis did not start; what it said is above. Start it again with: $start_line"
}

install_plugin() {
  ref=""
  move=1
  if ! herdr plugin list 2>/dev/null | grep -q "$PLUGIN "; then
    need git
    ref=${OVIS_REF:-${HERDR_WEB_UI_REF:-$(latest_release)}}
    [ -n "$ref" ] || fail "could not look up the latest release on github.com. Check the connection and run this again."
    case "$(ref_plugin_id "$ref")" in
      "$LEGACY_PLUGIN") PLUGIN=$LEGACY_PLUGIN ;;
      "") move=0 ;;
    esac
  fi

  legacy_root=""
  if [ "$move" = 0 ] && herdr plugin list 2>/dev/null | grep -q "$LEGACY_PLUGIN "; then
    say "could not read the plugin id at $ref, so the install under $LEGACY_PLUGIN is left as it is; run this again to move it"
  elif [ "$PLUGIN" != "$LEGACY_PLUGIN" ] && herdr plugin list 2>/dev/null | grep -q "$LEGACY_PLUGIN "; then
    legacy_root=$(plugin_root "$LEGACY_PLUGIN")
    say "moving the installed plugin to its Ovis id; its settings and token come along"
    # stopped first: removed with its server up, the old checkout would keep serving, and the new
    # id's start would find the port answering and leave it
    if [ -n "$legacy_root" ] && ! bun "$legacy_root/scripts/plugin.ts" stop </dev/null >/dev/null 2>&1; then
      fail "could not stop the server of the old id, so nothing was moved. Stop it (herdr plugin action invoke $LEGACY_PLUGIN.stop, or restart herdr), then run this again."
    fi
  fi

  if herdr plugin list 2>/dev/null | grep -q "$PLUGIN "; then
    say "already installed as a herdr plugin; Settings → Updates keeps it current"
    ref_not_moved "$(plugin_root "$PLUGIN")"
  else
    say "installing the herdr plugin at $ref (herdr clones and builds it: about a minute)"
    # a branch builds its own sources: the plugin's launcher (apps/cli/plugin-launch.ts) would otherwise run the
    # release binary of the branch's package.json version; a release tag takes its binary, or its sources without one
    plugin_source=${OVIS_FROM_SOURCE:-}
    case "$ref" in v[0-9]*.[0-9]*.[0-9]*) ;; *) plugin_source=1 ;; esac
    # herdr previews the whole manifest first; on success its last word is enough, on failure all of it
    log=$(mktemp)
    installed=0
    if OVIS_FROM_SOURCE=$plugin_source herdr plugin install "$REPO" --ref "$ref" --yes </dev/null >"$log" 2>&1; then
      installed=1
    fi
    if [ "$installed" = 1 ]; then
      grep '^Installed ' "$log" || true
      rm -f "$log"
      new_install=1
    else
      cat "$log" >&2
      rm -f "$log"
      fail "herdr could not install the plugin; its output is above"
    fi
  fi

  root=$(plugin_root "$PLUGIN")
  if [ -z "$root" ] && [ "$move" = 0 ]; then
    PLUGIN=$LEGACY_PLUGIN
    root=$(plugin_root "$PLUGIN")
  fi
  [ -n "$root" ] || fail "herdr does not list the plugin after installing it; see: herdr plugin list"

  if [ "$PLUGIN" != "$LEGACY_PLUGIN" ] && [ "$move" = 1 ] && herdr plugin list 2>/dev/null | grep -q "$LEGACY_PLUGIN "; then
    adopt_legacy_config
    herdr plugin uninstall "$LEGACY_PLUGIN" </dev/null >/dev/null || fail "could not remove the plugin's old id; run: herdr plugin uninstall $LEGACY_PLUGIN"
  fi

  # the Rust PTY host of the release that runs, checked against its SHA-256: herdr's build step and
  # Settings → Updates fetch it too, so this is for an install from before it shipped, or one whose
  # download failed. Without it, herdr's terminals are mirrored.
  code=$(running_code "$root")
  install_native_helpers "$code"
  rust_host_runs "$code/bin/ovis-pty-sidecar" || rust_host_runs "$code/crates/pty-sidecar/target/release/ovis-pty-sidecar" || say "the Rust PTY host does not run on this PC ($code/bin/ovis-pty-sidecar: missing, or in a folder that cannot run programs), so herdr's terminals are mirrored: run this again later, or build one with cargo build --release --manifest-path crates/pty-sidecar/Cargo.toml in $code"

  # the action only queues the start (its output goes to herdr's plugin log), and a herdr started here starts the app
  # itself once it is up (the plugin's startup hook): either way, wait for it here
  start_plugin_via_herdr source
}

# old_shape_valid <manifest>: the release's ovis-server.json.sig is a valid signature of it by RELEASE_PUBLIC_KEY, and
# it names $version (a checker needs a folder of its own: made and removed here)
old_shape_valid() {
  verify_dir=$(mktemp -d) || return 1
  old_ok=1
  if fetch "$releases/$ref/ovis-server.json.sig" "$verify_dir/manifest.sig" 1024 2>/dev/null &&
    grep -Eqx '[A-Za-z0-9+/]{86}==' "$verify_dir/manifest.sig" && pick_checker &&
    "$checker" "$RELEASE_PUBLIC_KEY" "$1" "$verify_dir/manifest.sig" &&
    [ "$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$1")" = "$version" ]; then
    old_ok=0
  fi
  rm -rf "$verify_dir"
  verify_dir=""
  return "$old_ok"
}

# A source install asked for over the release's binary would find the plugin this installer linked "already
# installed", build nothing and report a start that never came: say before anything is installed how to move instead.
refuse_source_over_binary() {
  fail "$1, but Ovis is installed here as the release's binary ($OVIS_HOME). To move it to source, remove that first: ovis stop; herdr plugin uninstall $PLUGIN; rm -rf $OVIS_HOME/bin $OVIS_HOME/releases $OVIS_HOME/plugin; then run this again"
}

pick_install() {
  binary=0
  ref=${OVIS_REF:-${HERDR_WEB_UI_REF:-}}
  binary_home=0
  [ ! -e "$OVIS_HOME/bin/ovis-server" ] || binary_home=1
  if [ "${OVIS_FROM_SOURCE:-}" = 1 ]; then
    [ "$binary_home" = 0 ] || refuse_source_over_binary "OVIS_FROM_SOURCE=1 asks for a source install"
    return 0
  fi
  [ ! -d "$APP_DIR/.git" ] || return 0
  if command -v herdr >/dev/null 2>&1 && herdr plugin list 2>/dev/null </dev/null | grep -q -e "$PLUGIN " -e "$LEGACY_PLUGIN "; then
    [ -f "$OVIS_HOME/plugin/herdr-plugin.toml" ] || return 0
  fi
  releases_base
  if [ -z "$ref" ]; then
    case "$releases" in
      file://*) ref=$(find "${releases#file://}" -mindepth 1 -maxdepth 1 -type d -name 'v*' 2>/dev/null | sed -n 's|.*/\(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$|\1|p' | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1) ;;
      *) need git; ref=$(latest_release) ;;
    esac
    [ -n "$ref" ] || fail "could not find the latest release in $releases. Check the connection and run this again."
  fi
  case "$ref" in
    v[0-9]*.[0-9]*.[0-9]*) version=${ref#v} ;;
    *)
      [ "$binary_home" = 0 ] || refuse_source_over_binary "OVIS_REF=$ref asks for a source install of a branch"
      return 0
      ;;
  esac
  probe=$(mktemp) || fail "could not make a temporary file"
  probe_status=0
  fetch "$releases/$ref/ovis-server.json" "$probe" 65536 2>/dev/null || probe_status=$?
  old_shape=0
  if [ "$probe_status" = 0 ] && ! grep -q '^  "schema": ' "$probe"; then
    # a manifest without a schema is of the shape releases had before this installer (todo 5's): signed, for this
    # version, it ships no compiled server this installer runs, as a release without one; the signature comes first
    old_shape_valid "$probe" || { rm -f "$probe"; fail "$releases/$ref/ovis-server.json is not signed by the key $RELEASE_PUBLIC_KEY for version $version; nothing was changed"; }
    old_shape=1 probe_status=37
  fi
  rm -f "$probe"
  case "$probe_status" in
    0) binary=1 ;;
    # any HTTP error (curl -f's 22) or no such file (37) reads as a release from before the compiled server: the source
    # of the same tag over TLS. Todo 7 (the updater) narrows this to 404 only, as apps/cli/plugin-launch.ts has it
    22 | 37)
      [ "$old_shape" = 0 ] || say "Ovis $ref's signed ovis-server.json has the shape from before this installer"
      if [ "$binary_home" = 1 ]; then
        [ -z "${OVIS_REF:-${HERDR_WEB_UI_REF:-}}" ] || refuse_source_over_binary "Ovis $ref ships no compiled server, so it would be a source install"
        say "could not check the release $ref ($releases, curl exit $probe_status); the installed Ovis stays as it is, nothing was changed"
        exit 0
      fi
      say "Ovis $ref ships no compiled server, so it is installed from source"
      ;;
    *) fail "could not reach $releases/$ref (curl exit $probe_status). Check the connection and run this again." ;;
  esac
}

# The machine's platform, which the binaries this installs (herdr-core, the compiled server) are for: also from a
# Rosetta shell on an arm64 Mac, where uname -m says x86_64. Set before the runtime is picked, so hc and the server
# are for one platform; a source install's helpers follow Bun's arch instead (server_arch).
native_platform() {
  if [ "$os" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
  platform="$os-$arch"
}

ovis_cli() {
  if [ "${binary:-0}" = 1 ]; then "$OVIS_HOME/bin/ovis-server" plugin "$@"; else bun "$code/scripts/plugin.ts" "$@"; fi
}

write_plugin() {
  mkdir -p "$OVIS_HOME/plugin"
  cat >"$OVIS_HOME/plugin/.run.sh.new" <<'EOF'
#!/bin/sh
# herdr's way into the Ovis that install.sh installed: the release's server, as `ovis-server plugin <command>`
exec "$(cd "$(dirname "$0")" && pwd -P)/../bin/ovis-server" plugin "$@"
EOF
  {
    printf 'id = "%s"\nname = "Ovis"\nversion = "%s"\nmin_herdr_version = "%s"\n' "$PLUGIN" "$version" "$MIN_HERDR_VERSION"
    printf '%s\n' 'description = "Ovis, the browser and phone client for herdr, installed by install.sh as the release'\''s compiled server"' 'platforms = ["linux", "macos"]' ''
    printf '%s\n' '[[startup]]' 'command = ["sh", "run.sh", "start"]' ''
    for action in start:Start stop:Stop status:status; do
      case "${action#*:}" in status) title="Ovis status" ;; *) title="${action#*:} Ovis" ;; esac
      printf '[[actions]]\nid = "%s"\ntitle = "%s"\ncontexts = ["workspace"]\ncommand = ["sh", "run.sh", "%s"]\n\n' "${action%%:*}" "$title" "${action%%:*}"
    done
    printf '%s\n' '[[panes]]' 'id = "phone"' 'title = "Phone setup"' 'placement = "zoomed"' 'command = ["sh", "run.sh", "phone-setup"]' ''
    printf '%s\n' '[[actions]]' 'id = "phone"' 'title = "Phone setup"' 'contexts = ["workspace"]'
    printf 'command = ["herdr", "plugin", "pane", "open", "--plugin", "%s", "--entrypoint", "phone", "--placement", "zoomed", "--focus"]\n' "$PLUGIN"
  } >"$OVIS_HOME/plugin/.herdr-plugin.toml.new"
  chmod 755 "$OVIS_HOME/plugin/.run.sh.new"
  mv -f "$OVIS_HOME/plugin/.run.sh.new" "$OVIS_HOME/plugin/run.sh"
  mv -f "$OVIS_HOME/plugin/.herdr-plugin.toml.new" "$OVIS_HOME/plugin/herdr-plugin.toml"
}

# The plugin's own Ovis, by the state dir herdr gives the plugin (apps/cli/plugin-state.ts): without it, `stop` takes
# ~/.local/state/ovis whenever a live server is recorded there, which is Ovis on herdr-core's, or one started by hand.
stop_plugin_server() {
  (
    HERDR_PLUGIN_STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/$PLUGIN"
    export HERDR_PLUGIN_STATE_DIR
    ovis_cli stop </dev/null >/dev/null 2>&1
  ) || true
}

install_plugin_binary() {
  install_binary "$version"
  write_plugin
  root=$OVIS_HOME
  code=$OVIS_HOME
  if ! herdr plugin list 2>/dev/null </dev/null | grep -q "$PLUGIN "; then
    log=$(mktemp)
    if herdr plugin link "$OVIS_HOME/plugin" </dev/null >"$log" 2>&1; then
      rm -f "$log"
      new_install=1
    else
      cat "$log" >&2
      rm -f "$log"
      fail "herdr could not link the plugin in $OVIS_HOME/plugin; its output is above"
    fi
  fi
  # the release's server outlives a stopped herdr: one from the binary before keeps serving unless stopped first
  [ "$binary_changed" = 0 ] || stop_plugin_server
  start_plugin_via_herdr binary
}

install_core_binary() {
  say "found herdr-core ($core), so Ovis runs on it: no herdr or herdr plugin needed"
  install_binary "$version"
  printf '%s\n' herdr-core >"$OVIS_HOME/runtime"
  root=$OVIS_HOME
  code=$OVIS_HOME
  export_core_settings
  if [ "$binary_changed" = 1 ]; then ovis_cli stop </dev/null >/dev/null 2>&1 || true; fi
  [ "$binary_changed" = 0 ] || new_install=1
  core_started=0
  core_first_start ovis_cli || core_started=1
  core_service "$OVIS_HOME/bin/ovis-server" plugin
  [ "$core_started" = 0 ] || say "Ovis did not start; what it said is above. Start it again with: $start_line"
}

# How to put BIN_DIR on the PATH where the shell that ran this has none of it: on herdr for what this run installed
# there (herdr, Bun), on herdr-core for the ovis command (and hc), which a shell otherwise does not find.
path_advice() {
  case ":$original_path:" in *":$BIN_DIR:"*) return 0 ;; esac
  if [ "$runtime" = herdr-core ]; then
    path_what="the ovis command is in $BIN_DIR"
  elif [ -n "$installed_here" ]; then
    path_what="installed$installed_here into $BIN_DIR"
  else
    return 0
  fi
  echo
  if grep -qs '\.local/bin' "$HOME/.profile" "$HOME/.bash_profile" "$HOME/.bashrc" "$HOME/.zprofile" "$HOME/.zshrc"; then
    if [ "$runtime" = herdr-core ]; then say "$path_what. Open a new terminal, so your shell finds it."; else say "$path_what. Open a new terminal before running herdr, so it finds them."; fi
    return 0
  fi
  say "$path_what, which your shell does not put on its PATH. Add it, for example:"
  # shellcheck disable=SC2016 # the line to paste, $HOME and $PATH unexpanded
  printf '    echo '\''export PATH="$HOME/.local/bin:$PATH"'\'' >> ~/.profile\n'
  # a herdr started here has them on its PATH already
  if [ "$runtime" = herdr-core ] || [ -n "$herdr_kept" ]; then say "then open a new terminal, so your shell finds them."; else say "and start herdr from a new terminal, so it and the app find them."; fi
}

usage_help() {
  cat <<EOF
$USAGE

Installs Ovis for this user, and leaves it running: on herdr where herdr or an earlier Ovis plugin is;
elsewhere on herdr-core (the Herdr app's, or installed where none is). Settings > Runtime changes it.

  --add               end with \`ovis add\`: this PC signs in to your Ovis account, at a terminal you answer at
  --account <id>      your Ovis account's id (ovis status on a PC already in it shows it): the add asks nothing
                      (alone, it means --add)
  --no-service        start herdr (where it is not running) or Ovis on herdr-core once, and set up no service
  --help              this text

Where arguments cannot be given, the same as variables: OVIS_ADD=1, OVIS_ADD_ACCOUNT=<id>,
OVIS_NO_SERVICE=1. Also OVIS_REF=<branch or tag>, OVIS_FROM_SOURCE=1, OVIS_RUNTIME=herdr|herdr-core and
OVIS_TAILSCALE_HTTPS_PORT=<port>. More: https://github.com/$REPO/blob/main/docs/guide.md#quick-start
EOF
}

main() {
  # before anything is installed: a misspelt option must not install without what it asked for
  add=0
  [ "${OVIS_ADD:-}" != 1 ] || add=1
  account=${OVIS_ADD_ACCOUNT:-}
  case "$account" in -*) fail "OVIS_ADD_ACCOUNT takes your Ovis account's id (ovis status on a PC already in it shows it). $USAGE" ;; esac
  no_service=0
  [ "${OVIS_NO_SERVICE:-}" != 1 ] || no_service=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --add) add=1 ;;
      --account | --account=*)
        if [ "$1" = --account ]; then account=${2:-}; [ $# -lt 2 ] || shift; else account=${1#--account=}; fi
        case "$account" in "" | -*) fail "--account takes your Ovis account's id (ovis status on a PC already in it shows it). $USAGE" ;; esac
        ;;
      --no-service) no_service=1 ;;
      --help | -h)
        usage_help
        exit 0
        ;;
      *) fail "does not know the option '$1'. $USAGE" ;;
    esac
    shift
  done
  # the account named is the add asked for
  [ -z "$account" ] || add=1
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "runs on Linux and macOS; this is $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "runs on x64 and arm64; this is $(uname -m)" ;;
  esac
  native_platform
  terminal=0
  [ ! -t 1 ] || terminal=1
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    fail "the terminal addon has no build for musl (Alpine); use a glibc distribution"
  fi
  need curl
  need tar

  original_path="$PATH"
  installed_here=""
  new_install=0
  herdr_kept=""
  lingering=""
  herdr_unit_gone=""
  herdr_doomed=0
  PATH="$BIN_DIR:$HOME/.bun/bin:$NODE_DIR/bin:$LEGACY_NODE_DIR/bin:$PATH"
  export PATH

  pick_install
  [ "$binary" = 1 ] || need git
  pick_runtime
  if [ "$runtime" = herdr ]; then
    if [ -d "$APP_DIR/.git" ]; then
      say "Ovis also runs on herdr-core from $APP_DIR (an earlier install); to keep only the plugin, stop that one: bun $APP_DIR/scripts/plugin.ts stop, and remove its service. The ovis command runs the plugin"
    fi
    if ! command -v herdr >/dev/null 2>&1; then
      say "installing herdr (https://herdr.dev) into $BIN_DIR"
      curl -fsSL https://herdr.dev/install.sh | sh
      command -v herdr >/dev/null 2>&1 || fail "herdr did not install; see https://herdr.dev/docs/install/"
      installed_here="$installed_here herdr"
    fi
    require_herdr_version
  fi

  if [ "$binary" = 0 ] && command -v bun >/dev/null 2>&1; then
    bun_version=$(bun --version)
    if ! at_least 1.5.0 "$bun_version"; then
      say "updating Bun $bun_version to the latest"
      bun upgrade </dev/null || fail "could not update Bun $bun_version; update it to 1.5 or newer and run this again"
    fi
  elif [ "$binary" = 0 ]; then
    need unzip
    say "installing Bun (https://bun.sh) into ~/.bun"
    curl -fsSL https://bun.sh/install | bash
    command -v bun >/dev/null 2>&1 || fail "Bun did not install; see https://bun.sh"
    # Bun's installer adds ~/.bun/bin to a shell's rc file only when it can tell which shell, and
    # herdr runs the app with the PATH it was started with: next to herdr, it is found either way
    mkdir -p "$BIN_DIR"
    [ -e "$BIN_DIR/bun" ] || ln -s "$HOME/.bun/bin/bun" "$BIN_DIR/bun"
    installed_here="$installed_here bun"
  fi
  [ "$binary" = 1 ] || server_arch

  if [ "$runtime" = herdr-core ]; then
    if [ "$binary" = 1 ]; then install_core_binary; else install_core; fi
  elif [ "$binary" = 1 ]; then
    install_plugin_binary
  else
    install_plugin
  fi
  write_launcher

  echo
  if [ "$binary" = 1 ]; then
    ovis_cli phone </dev/null || true
  elif grep -q '"phone"' "$code/scripts/plugin.ts" 2>/dev/null; then
    bun "$code/scripts/plugin.ts" phone </dev/null || true
  else
    origin=$(bun "$root/scripts/plugin.ts" status </dev/null | awk '$1 == "running" { print $2 }')
    url=""
    [ -z "$origin" ] || url=$(curl -fsS --max-time 5 "$origin/api/access" 2>/dev/null | bun -e 'try { console.log(JSON.parse(await Bun.stdin.text()).tailscale?.serving_url ?? "") } catch { console.log("") }')
    [ -z "$origin" ] || say "on this PC: $(link "$origin")"
    if [ -n "$url" ]; then
      say "on your phone: $(link "$url")"
      if [ -d "$code/node_modules/qrcode-generator" ]; then
        # shellcheck disable=SC2016 # JavaScript, not shell
        (cd "$code" && bun -e 'const { default: qr } = await import("qrcode-generator"); const c = qr(0, "M"); c.addData(process.argv[1]); c.make(); console.log(c.createASCII(1, 1))' "$url") || true
      fi
    else
      say "no phone address yet, and this version cannot set one up: update it in Settings → Updates, then run this again"
    fi
  fi

  open_app
  add_pc

  path_advice

  closing_lines

  if [ "$new_install" = 1 ]; then
    star=$(starred)
    if [ "$star" != yes ]; then
      echo
      say "if it helps you, a GitHub star helps other herdr users find it: $(link "https://github.com/$REPO")"
      [ "$star" != no ] || offer_star
    fi
  fi
  # --account is a script's add, or an agent's: the exit status tells whether this PC was added
  [ -z "$account" ] || [ "$add_result" = done ] || exit 1
}

# the whole script is read before anything runs: under `curl | sh`, a command that reads stdin
# must not swallow the rest of it
main "$@"
