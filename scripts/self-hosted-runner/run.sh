#!/usr/bin/env bash
# Host launcher: keeps N ephemeral runner containers alive, one job per container.
#
# Usage: scripts/self-hosted-runner/run.sh [--repo OWNER/NAME] [--count N] [--labels ovis-linux]
#          [--reserved N] [--reserved-labels LABELS] [--env-file FILE] [--build] [--once]
#          [--cache-dir DIR [--cache-wait SECONDS] | --no-cache] [--build-cache DIR [--build-cache-mb N] [--build-cache-writer LOGIN]]
#          [--cpuset-cpus LIST] [--cgroup-parent SLICE] [--work-tmpfs SIZE] [--offer-when-room]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="herdr-ci-runner:local"

REPO=""
COUNT=1
# the label ci.yml's route asks for (scripts/ci-runner-route.sh)
LABELS="ovis-linux"
RESERVED=0
RESERVED_LABELS=""
ENV_FILE=""
BUILD=0
ONCE=0
CACHE=1
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/ovis-ci-runner"
CACHE_WAIT=120
BUILD_CACHE=""
BUILD_CACHE_MB=2048
BUILD_CACHE_WRITER=""
CPUSET=""
CGROUP_PARENT=""
WORK_TMPFS=""
# A runner container is an offer to GitHub: GitHub hands it any job whose labels it matches, so a
# host that is already busy keeps taking work. --offer-when-room makes a slot that is not reserved
# wait until this host has room (README "Offering a runner only when there is room").
OFFER=0
# The gate's poll interval and its quiet time after a start, in seconds. The tests set them.
OFFER_POLL="${OVIS_RUNNER_OFFER_POLL:-5}"
OFFER_PAUSE="${OVIS_RUNNER_OFFER_PAUSE:-30}"

usage() {
  # the header: every comment line after the shebang, up to the first line that is not one
  sed -n '2,/^[^#]/{/^#/!d;s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:?--repo needs a value}"; shift 2 ;;
    --count) COUNT="${2:?--count needs a value}"; shift 2 ;;
    --labels) LABELS="${2:?--labels needs a value}"; shift 2 ;;
    --reserved) RESERVED="${2:?--reserved needs a value}"; shift 2 ;;
    --reserved-labels) RESERVED_LABELS="${2:?--reserved-labels needs a value}"; shift 2 ;;
    --env-file) ENV_FILE="${2:?--env-file needs a value}"; shift 2 ;;
    --build) BUILD=1; shift ;;
    --once) ONCE=1; shift ;;
    --cache-dir) CACHE_DIR="${2:?--cache-dir needs a value}"; shift 2 ;;
    --cache-wait) CACHE_WAIT="${2:?--cache-wait needs a value}"; shift 2 ;;
    --no-cache) CACHE=0; shift ;;
    --build-cache) BUILD_CACHE="${2:?--build-cache needs a value}"; shift 2 ;;
    --build-cache-mb) BUILD_CACHE_MB="${2:?--build-cache-mb needs a value}"; shift 2 ;;
    --build-cache-writer) BUILD_CACHE_WRITER="${2:?--build-cache-writer needs a value}"; shift 2 ;;
    --cpuset-cpus) CPUSET="${2:?--cpuset-cpus needs a value}"; shift 2 ;;
    --cgroup-parent) CGROUP_PARENT="${2:?--cgroup-parent needs a value}"; shift 2 ;;
    --work-tmpfs) WORK_TMPFS="${2:?--work-tmpfs needs a value}"; shift 2 ;;
    --offer-when-room) OFFER=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$COUNT" in ''|*[!0-9]*|0) echo "--count must be a positive integer" >&2; exit 2 ;; esac
# The first --reserved slots of --count register with --reserved-labels, where given, instead of --labels, and
# skip the --offer-when-room gate. They mount the check slots of every other runner: same check.ts slots.
# at most four digits: a longer number could wrap around in shell arithmetic and pass as a small one
case "$RESERVED" in ''|*[!0-9]*|?????*) echo "--reserved must be a whole number up to --count" >&2; exit 2 ;; esac
if [ "$((10#$RESERVED))" -gt "$((10#$COUNT))" ]; then echo "--reserved must not exceed --count" >&2; exit 2; fi
case "$CACHE_WAIT" in ''|*[!0-9]*|?????*) echo "--cache-wait must be a whole number of seconds" >&2; exit 2 ;; esac
case "$BUILD_CACHE_MB" in ''|*[!0-9]*|??????*) echo "--build-cache-mb must be a positive whole number of MiB" >&2; exit 2 ;; esac
if [ "$((10#$BUILD_CACHE_MB))" -eq 0 ]; then echo "--build-cache-mb must be a positive whole number of MiB" >&2; exit 2; fi
case "$BUILD_CACHE_WRITER" in *[!A-Za-z0-9-]*|-*|??????????????????????????????????????*) echo "--build-cache-writer must be a GitHub login" >&2; exit 2 ;; esac
PLACE_ARGS=()
if [ -n "$CPUSET" ]; then PLACE_ARGS+=(--cpuset-cpus "$CPUSET"); fi
if [ -n "$CGROUP_PARENT" ]; then PLACE_ARGS+=(--cgroup-parent "$CGROUP_PARENT"); fi
# The job's checkout (/w) and /tmp in RAM: a job's files die with its container anyway, and on disk
# its browser profiles and installs are most of the host's writes. SIZE caps each mount; only what
# a job writes takes memory.
WORK_TMPFS_ARGS=()
if [ -n "$WORK_TMPFS" ]; then
  case "$WORK_TMPFS" in [1-9]*[mg]) ;; *) echo "--work-tmpfs must be a size like 4g or 4096m" >&2; exit 2 ;; esac
  case "${WORK_TMPFS%?}" in *[!0-9]*|??????*) echo "--work-tmpfs must be a size like 4g or 4096m" >&2; exit 2 ;; esac
  WORK_TMPFS_ARGS=(--tmpfs "/w:rw,exec,nosuid,size=$WORK_TMPFS,uid=1001,gid=1001,mode=0755"
    --tmpfs "/tmp:rw,exec,nosuid,size=$WORK_TMPFS,mode=1777")
fi
# Every slot's docker network is a /28 of this block (README "Run"), never a range docker
# picks from its own pools: with those used up docker goes on to 192.168.0.0/20, and a network made
# at boot, before the LAN's route was there, took 192.168.0.1, the home router's address.
NETWORK_BLOCK="${OVIS_CI_NETWORK_BLOCK:-10.213.0.0/16}"
# docker's gateway (the first address), the runner container, and room to spare
NETWORK_PREFIX=28
NETWORK_SIZE=$(( 1 << (32 - NETWORK_PREFIX) ))
ip_number() {
  local part='(0|[1-9][0-9]?|1[0-9][0-9]|2[0-4][0-9]|25[0-5])'
  [[ $1 =~ ^$part\.$part\.$part\.$part$ ]] || return 1
  echo "$(( BASH_REMATCH[1] << 24 | BASH_REMATCH[2] << 16 | BASH_REMATCH[3] << 8 | BASH_REMATCH[4] ))"
}
cidr_range() {
  local bits=32 number size
  case "$1" in */*) bits="${1#*/}" ;; esac
  case "$bits" in [0-9]|[12][0-9]|3[0-2]) ;; *) return 1 ;; esac
  number="$(ip_number "${1%/*}")" || return 1
  size=$(( 1 << (32 - bits) ))
  echo "$(( number - number % size )) $(( number - number % size + size - 1 ))"
}
inside() {
  local outer
  outer="$(cidr_range "$2")" && [ "${1% *}" -ge "${outer% *}" ] && [ "${1#* }" -le "${outer#* }" ]
}
network_block_refused() {
  echo "OVIS_CI_NETWORK_BLOCK=$NETWORK_BLOCK $1" >&2
  exit 2
}
case "$NETWORK_BLOCK" in */[89]|*/1[0-9]|*/2[0-4]) ;; *) network_block_refused "must be a network address from /8 to /24, like 10.213.0.0/16" ;; esac
if ! BLOCK_RANGE="$(cidr_range "$NETWORK_BLOCK")" || [ "${BLOCK_RANGE% *}" != "$(ip_number "${NETWORK_BLOCK%/*}")" ]; then
  network_block_refused "must be a network address from /8 to /24, like 10.213.0.0/16"
fi
# Private: inside 10.0.0.0/8, or inside 172.16.0.0/16 for a host that routes all of 10.0.0.0/8 (a
# VPN). Never where home networks (192.168.0.0/16), carrier-grade NAT and Tailscale (100.64.0.0/10)
# or docker's own pools (172.17.0.0/16 to 172.31.0.0/16) are.
if ! inside "$BLOCK_RANGE" 10.0.0.0/8 && ! inside "$BLOCK_RANGE" 172.16.0.0/16; then
  network_block_refused "must be inside 10.0.0.0/8 or 172.16.0.0/16: never 192.168.0.0/16, 100.64.0.0/10, docker's 172.17.0.0/16 to 172.31.0.0/16 or a public range"
fi
# What this host can take (CHECK_HOST_* in scripts/check.ts), for every runner container: read now,
# so a missing file stops the launcher instead of every container failing to start.
ENV_ARGS=()
if [ -n "$ENV_FILE" ]; then
  # a path starting with - (even "-" itself, which grep reads as stdin after --) is the file of that name
  case "$ENV_FILE" in -*) ENV_FILE="./$ENV_FILE" ;; esac
  [ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ] || { echo "--env-file: cannot read $ENV_FILE" >&2; exit 2; }
  # Only CHECK_HOST_* numbers: docker copies a bare NAME line from this launcher's own environment
  # (GH_TOKEN, say) into every container, where any job could read it. A refused line is named by its
  # number only: its value may be a credential, and stderr ends up in the journal.
  status=0
  # -a: a NUL byte would make grep call the file binary and name no line; -- : a path may start with -
  bad="$(grep -anvE -e '^[[:space:]]*(#.*)?$|^CHECK_HOST_(MAX_RUNS|TEST_SHARDS|BROWSER_WORKERS|UNIT_WORKERS|OFFER_CPU_PSI|OFFER_MEMORY_PSI)=[0-9]+$' -- "$ENV_FILE")" || status=$?
  case "$status" in
    0) echo "--env-file: $ENV_FILE may hold only CHECK_HOST_*=<number> lines; refused line(s): $(printf '%s\n' "$bad" | cut -d: -f1 | paste -sd, -)" >&2
       exit 2 ;;
    1) ;;
    *) echo "--env-file: could not read $ENV_FILE to check it" >&2; exit 2 ;;
  esac
  ENV_ARGS=(--env-file "$ENV_FILE")
fi
# Where a job's scripts/check.ts takes its slots (README "Check slots"), and the host's run limit for
# it, as the env file names it. CHECK_HOST_MAX_RUNS itself reaches the containers as a sentence (-e
# outranks --env-file): a check.ts from before the slots were files reads that variable as its run
# limit and takes loopback ports, which are its own container's here, so it would count only itself.
# On the sentence it stops before it starts any herdr, and says it.
SLOTS_ENV=(-e CHECK_SLOTS_DIR=/check-slots
  -e "CHECK_HOST_MAX_RUNS=taken from /check-slots on this runner, which this commit's scripts/check.ts does not read: merge main into the branch and push")
if [ -n "$ENV_FILE" ]; then
  max_runs="$(sed -n 's/^CHECK_HOST_MAX_RUNS=//p' "$ENV_FILE" | tail -n 1)"
  if [ -n "$max_runs" ]; then SLOTS_ENV+=(-e "CHECK_SLOTS_MAX_RUNS=$max_runs"); fi
fi
# The offer gate's thresholds: whole percents, read here and by no job (a job's CHECK_MAX_RUNS is what
# bounds the host's heavy jobs). Unset: that half of the pressure gate does not exist.
OFFER_CPU_PSI=""
OFFER_MEMORY_PSI=""
if [ -n "$ENV_FILE" ]; then
  OFFER_CPU_PSI="$(sed -n 's/^CHECK_HOST_OFFER_CPU_PSI=//p' "$ENV_FILE" | tail -n 1)"
  OFFER_MEMORY_PSI="$(sed -n 's/^CHECK_HOST_OFFER_MEMORY_PSI=//p' "$ENV_FILE" | tail -n 1)"
fi

if [ -z "$REPO" ]; then
  REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
fi
HOST="$(hostname -s)"
PREFIX="herdr-ci-${HOST}-"
# Every slot has a docker network of its own, and its runner container is the only one on it: a job
# reaches nothing another job listens on, on its loopback or on any address. The tests of a job keep
# Ovis servers there with no token, and whoever reaches one drives its panes, which are shells in that
# job's container. Docker keeps its networks apart; not the host's network either, so a job still
# cannot reach the host's own loopback services.
# What the runners of this PC share is scripts/check.ts's slots, which bound the herdr-backed lanes of
# all of them together, as they bound the runs of one PC: lock files in this volume (RAM, 1 MiB),
# which every runner mounts. Its directory is root's, so a job locks the files and writes in them,
# and can neither remove nor replace one. What a job wrote there takes no room from the jobs after
# it: a run that finds none empties every file no run holds (holdFile in scripts/check.ts). A
# container of the same name keeps the volume (start_slots).
SLOTS="${PREFIX}check-slots"
SLOT_FILES=()
# scripts/check.ts's slots, its ticket desk and tickets from DEFAULT_LOCK_PORT: MAX_RUNS_LIMIT + 1 + QUEUE_TICKETS + 1
for port in $(seq 41737 41774); do SLOT_FILES+=("$port"); done

# Runner containers of every launcher on this host, whatever a copy's own PREFIX says.
PEER_PREFIX="herdr-ci-${HOST}-"
# The gate's state, host-wide so that the slot loops of every launcher copy decide one at a time: a
# lock file and the time this host last started a runner container.
# Not under XDG_RUNTIME_DIR: a launcher started outside a login session has none, and would decide alone.
OFFER_STATE="${OVIS_RUNNER_OFFER_DIR:-$HOME/.cache/ovis-ci-runner}"
OFFER_LOCK="$OFFER_STATE/offer-$HOST.lock"
OFFER_STAMP="$OFFER_STATE/offer-$HOST.started"
# /proc/pressure per resource, "some avg10" in percent. The tests point this elsewhere.
PSI_DIR="${OVIS_RUNNER_PSI_DIR:-/proc/pressure}"
if [ "$OFFER" = 1 ]; then
  case "$OFFER_POLL" in ''|*[!0-9]*|0) echo "OVIS_RUNNER_OFFER_POLL must be a whole number of seconds from 1" >&2; exit 2 ;; esac
  case "$OFFER_PAUSE" in ''|*[!0-9]*) echo "OVIS_RUNNER_OFFER_PAUSE must be a whole number of seconds" >&2; exit 2 ;; esac
  for threshold in CPU:"$OFFER_CPU_PSI" MEMORY:"$OFFER_MEMORY_PSI"; do
    case "${threshold#*:}" in ''|*[!0]*) ;; *) echo "--env-file: CHECK_HOST_OFFER_${threshold%%:*}_PSI must be 1 or more: no pressure is under 0, so 0 would hold every slot" >&2; exit 2 ;; esac
  done
  if ! command -v flock >/dev/null 2>&1; then
    echo "--offer-when-room: flock (util-linux) is needed to decide between this host's slot loops" >&2
    exit 2
  fi
  if ! mkdir -p "$OFFER_STATE"; then
    echo "--offer-when-room: cannot use $OFFER_STATE for the state that keeps this host's slot loops apart (OVIS_RUNNER_OFFER_DIR names another directory)" >&2
    exit 2
  fi
  psi_skipped=()
  if [ -n "$OFFER_CPU_PSI" ] && [ ! -r "$PSI_DIR/cpu" ]; then psi_skipped+=(CPU); fi
  if [ -n "$OFFER_MEMORY_PSI" ] && [ ! -r "$PSI_DIR/memory" ]; then psi_skipped+=(memory); fi
  if [ "${#psi_skipped[@]}" -gt 0 ]; then
    echo "[offer] PSI is off on this host (no $PSI_DIR/${psi_skipped[0]}): the offer gate skips the ${psi_skipped[*]} pressure" >&2
  fi
fi

if [ "$BUILD" = 1 ] || ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker build ${CGROUP_PARENT:+--cgroup-parent "$CGROUP_PARENT"} -t "$IMAGE" "$SCRIPT_DIR"
fi
# A CPU list or cgroup parent docker cannot use fails every container, and every slot would then ask for
# a token every few seconds: refuse it now, with one throwaway container, before anything starts.
if [ "${#PLACE_ARGS[@]}" -gt 0 ] && ! docker run --rm "${PLACE_ARGS[@]}" --network none --entrypoint true "$IMAGE" >/dev/null 2>&1; then
  echo "${PLACE_ARGS[*]}: docker cannot start a container there" >&2
  exit 2
fi

# The keeper of the check slots: an idle container that holds the volume, so its files stay between
# jobs (docker unmounts a RAM volume no container uses), and in which they are made, as root with no
# capability, each time a runner is about to start: making a file that is there changes nothing.
# Fails unless the volume is in RAM and its directory is root's and closed to everyone else (a
# volume of this name made otherwise: docker keeps the one it has, and makes a plain one on disk
# for a container that names a volume that is not there) and every file is there: without them a
# job's check.ts stops rather than count only its own container, so no runner is started.
start_slots() {
  local try
  if [ "$(docker container inspect -f '{{.State.Running}}' "$SLOTS" 2>/dev/null || true)" != true ]; then
    docker rm "$SLOTS" >/dev/null 2>&1 || true
    docker run ${PLACE_ARGS[@]+"${PLACE_ARGS[@]}"} -d --rm \
      --name "$SLOTS" \
      --network none \
      --security-opt no-new-privileges \
      --cap-drop ALL \
      --user 0:0 \
      -v "$SLOTS:/check-slots" \
      --entrypoint sleep \
      "$IMAGE" infinity >/dev/null 2>&1 || true
    # Several slot loops get here in one moment when the keeper is gone (docker restarted, the keeper
    # killed): one start wins, and the others fail on its name or remove what it had only created
    # and start their own. Whichever keeper it is, the files are made in it once it runs: up to
    # five seconds for that.
    for try in $(seq 1 25); do
      [ "$(docker container inspect -f '{{.State.Running}}' "$SLOTS" 2>/dev/null || true)" = true ] && break
      sleep 0.2
    done
  fi
  docker exec "$SLOTS" sh -c 'cd /check-slots && [ "$(stat -c %u:%a .)" = 0:755 ] && [ "$(stat -f -c %T .)" = tmpfs ] || exit 1
    for file; do : >> "$file" || exit 1; done; chmod 0666 "$@"' sh "${SLOT_FILES[@]}" </dev/null >/dev/null 2>&1
}
if ! docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=1m,mode=0755,uid=0,gid=0 "$SLOTS" >/dev/null || ! start_slots; then
  echo "cannot set up the check slots (the volume and the container $SLOTS): no runner starts without them, since its jobs would not count against one run limit. A volume of that name that is not in RAM, or whose directory is not root's alone, must be removed first." >&2
  docker rm -f "$SLOTS" >/dev/null 2>&1 || true
  exit 2
fi

# Host caches (README "Host caches"): a bare mirror of the repository's branches and tags, and Bun's
# install cache for the default branch's lockfiles. Only this launcher writes them: the mirror from
# GitHub, the Bun cache from the downloads Bun checks against those lockfiles. Every runner container
# gets them read-only at /cache, so no job can change what a later one checks out or installs.
MIRROR=""
BUN_CACHES=""
REPO_CACHE=""
CACHE_CONTAINER="${PREFIX}cache"
# Each repository has its own caches: a launcher moved to another --repo never hands its runners the
# old one's packages. GitHub's names never hold a slash or start with a dot.
case "$REPO" in
  .*|*/.*|*/*/*|*[!A-Za-z0-9._/-]*|*/|/*) [ "$CACHE" = 1 ] && echo "[cache] $REPO is not an OWNER/NAME this launcher can keep caches for: running without them" >&2; CACHE=0 ;;
  */*) ;;
  *) [ "$CACHE" = 1 ] && echo "[cache] $REPO is not an OWNER/NAME this launcher can keep caches for: running without them" >&2; CACHE=0 ;;
esac
if [ "$CACHE" = 1 ]; then
  if REPO_CACHE="$(umask 022 && mkdir -p "$CACHE_DIR/$REPO" && cd "$CACHE_DIR/$REPO" && pwd -P)"; then
    MIRROR="$REPO_CACHE/git/repo.git"
    BUN_CACHES="$REPO_CACHE/bun"
  else
    echo "[cache] cannot use $CACHE_DIR/$REPO: running without host caches" >&2
    CACHE=0
  fi
fi
# The client build cache (README "Build cache"): the jobs of a run after the first restore its
# dist/ instead of building it (scripts/build-cache.ts). Runners read it only; a job's build goes to its
# slot's own outbox, and this launcher moves it in (build-cache-promote.sh) only for a trusted run,
# under that run (entries/<run id>/<key>), where only that run's jobs read.
BUILD_CACHE_ROOT=""
BUILD_CACHE_OUTBOXES=""
BUILD_CACHE_LABEL=""
# which job of a run builds it: a volume of its own in RAM, capped, so a job filling it fills nothing else
BUILD_CACHE_LOCKS="${PREFIX}build-cache-locks"
if [ -n "$BUILD_CACHE" ]; then
  case "$REPO" in
    .*|*/.*|*/*/*|*[!A-Za-z0-9._/-]*|*/|/*) echo "[build-cache] $REPO is not an OWNER/NAME: running without it" >&2 ;;
    */*)
      # The cache (entries/, used/) only this user writes. Each slot's outbox the runners' user writes too:
      # on disk, not in RAM, as the job's own workspace is, so a job filling it costs what that already can.
      outboxes="${XDG_STATE_HOME:-$HOME/.local/state}/ovis-ci-runner/build-outbox/$REPO"
      if BUILD_CACHE_ROOT="$(umask 022 && mkdir -p "$BUILD_CACHE/$REPO/entries" "$BUILD_CACHE/$REPO/used" && cd "$BUILD_CACHE/$REPO" && pwd -P)" &&
        BUILD_CACHE_OUTBOXES="$(umask 022 && mkdir -p "$outboxes" && cd "$outboxes" && pwd -P)" &&
        docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=16m,mode=1777 "$BUILD_CACHE_LOCKS" >/dev/null; then
        # Under SELinux a container reads and writes only what is labelled container_file_t, and a new file
        # takes its directory's label: without this, no job could hand in a build or read the cache. The
        # cache holds only this user's files; an outbox may hold an earlier job's, which this user may not
        # relabel, so each slot's outbox is labelled once it is emptied (build_cache_args).
        # Only directories this user owns are relabelled (a path through a link elsewhere is not), and at
        # level s0, which every container may use: a level a `:Z` mount once gave stays one container's.
        if command -v selinuxenabled >/dev/null 2>&1 && selinuxenabled; then
          if [ -O "$BUILD_CACHE_ROOT" ] && [ -O "$BUILD_CACHE_OUTBOXES" ] &&
            chcon -R -t container_file_t -l s0 "$BUILD_CACHE_ROOT" && chcon -t container_file_t -l s0 "$BUILD_CACHE_OUTBOXES"; then
            BUILD_CACHE_LABEL=1
          else
            echo "[build-cache] cannot label $BUILD_CACHE_ROOT and its outboxes container_file_t for SELinux: running without it" >&2
            BUILD_CACHE_ROOT=""
          fi
        fi
      else
        echo "[build-cache] cannot use $BUILD_CACHE/$REPO, its outboxes or the $BUILD_CACHE_LOCKS volume: running without it" >&2
        BUILD_CACHE_ROOT=""
      fi ;;
    *) echo "[build-cache] $REPO is not an OWNER/NAME: running without it" >&2 ;;
  esac
fi

# Set when each runner starts: its slot's outbox, emptied of what an earlier job left. Emptied
# before the slot's next container exists: the promoter takes what is in the outbox while a
# container is the slot's for that container's job's (build-cache-promote.sh).
build_cache_args() {
  local outbox="$BUILD_CACHE_OUTBOXES/$1"
  BUILD_CACHE_ARGS=()
  [ -n "$BUILD_CACHE_ROOT" ] || return 0
  # a file the runners' user made in it is this user's to delete (sticky directory); a directory's contents
  # are that user's only, so a throwaway container of the image, as that user, empties what is left
  if [ -d "$outbox" ]; then
    find "$outbox" -mindepth 1 -maxdepth 1 ! -type d -delete 2>/dev/null || true
    find "$outbox" -mindepth 1 -maxdepth 1 -type d -name 'judged-*' -user "$(id -u)" -empty -delete 2>/dev/null || true
    if [ -n "$(find "$outbox" -mindepth 1 -print -quit 2>/dev/null)" ]; then
      docker run ${PLACE_ARGS[@]+"${PLACE_ARGS[@]}"} --rm --network none --security-opt no-new-privileges --cap-drop ALL --user 1001:1001 \
        -v "$outbox:/outbox" --entrypoint sh "$IMAGE" -c 'chmod -R u+rwX /outbox 2>/dev/null; find /outbox -mindepth 1 -delete' </dev/null >/dev/null 2>&1 || true
    fi
    # A file that is still there would be read as this runner's own claim or build: the runner starts
    # without the build cache, and its job builds. (A directory is no claim to the promoter, which
    # also refuses a file older than the runner's container.)
    if [ -n "$(find "$outbox" -mindepth 1 -maxdepth 1 ! -type d -print -quit 2>/dev/null)" ]; then
      echo "[$1] its build cache outbox could not be emptied: starting it without the build cache" >&2
      return 0
    fi
  fi
  mkdir -p "$outbox" && chmod 1777 "$outbox" || return 0
  if [ -n "$BUILD_CACHE_LABEL" ] && ! chcon -t container_file_t -l s0 "$outbox"; then
    echo "[$1] cannot label its build cache outbox container_file_t for SELinux: starting it without the build cache" >&2
    return 0
  fi
  BUILD_CACHE_ARGS=(-v "$BUILD_CACHE_ROOT/entries:/build-cache:ro" -v "$BUILD_CACHE_LOCKS:/build-cache-locks"
    -v "$outbox:/build-cache-outbox" -e OVIS_BUILD_CACHE_DIR=/build-cache -e OVIS_BUILD_CACHE_LOCKS=/build-cache-locks
    -e OVIS_BUILD_CACHE_OUTBOX=/build-cache-outbox ${BUILD_CACHE_WRITER:+-e "OVIS_BUILD_CACHE_WRITER=$BUILD_CACHE_WRITER"})
}

# What the promoter could not delete (a directory of the runners' user that a job swapped in): a
# throwaway container of the image, no network, allowed only past file permissions, removes it.
clean_taken() {
  [ -n "$(find "$BUILD_CACHE_OUTBOXES/.taken" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ] || return 0
  docker run ${PLACE_ARGS[@]+"${PLACE_ARGS[@]}"} --rm --network none --security-opt no-new-privileges --cap-drop ALL --cap-add DAC_OVERRIDE --user 0:0 \
    -v "$BUILD_CACHE_OUTBOXES/.taken:/taken" --entrypoint find "$IMAGE" /taken -mindepth 1 -delete </dev/null >/dev/null 2>&1 || true
}

promote_loop() {
  trap 'exit 143' TERM
  local names=() slot
  for slot in $(seq 1 "$COUNT"); do names+=("${PREFIX}${slot}"); done
  while true; do
    bash "$SCRIPT_DIR/build-cache-promote.sh" "$REPO" "$BUILD_CACHE_ROOT" "$BUILD_CACHE_OUTBOXES" "$BUILD_CACHE_WRITER" "$((10#$BUILD_CACHE_MB))" "${names[@]}" || true
    clean_taken
    sleep 1
  done
}

STATE_DIR=""
# The containers whose registration a refresh removed (swap_idle_runners), kept across launchers: never stopped.
RETIRING_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/ovis-ci-runner/retiring"
# Git over a saturated or stalled link: give up on a transfer slower than 1 KB/s for a minute, and on
# any command after its deadline, rather than hold every refresh (and, at start, every runner).
# timeout without --foreground runs git in a process group of its own and signals all of it at the
# deadline, transport helpers included. That group is outside the cache loop's, which cleanup stops:
# the trap passes the stop on, then waits for timeout, which kills a git that ignores it 5 s later,
# and kills what is left of the group, so the launcher outlives every part of it. A signal is handled between commands, so once `&` has started
# timeout, $! names it: before its setpgid the process itself, after it the whole group.
# A subshell, so its trap never replaces the caller's.
git_net() (
  limit="$1" status=0; shift
  # a no-op job first, so a stop before timeout starts never signals an older job's reused pid
  : &
  # every step may fail (set -e applies inside a trap too): wait reports timeout's status
  trap 'kill -TERM "$!" 2>/dev/null || true; kill -TERM -- "-$!" 2>/dev/null || true; wait "$!" || true
    kill -KILL -- "-$!" 2>/dev/null || true; exit 143' TERM
  GIT_TERMINAL_PROMPT=0 timeout -k 5 "$limit" \
    git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 "$@" &
  wait "$!" || status=$?
  # timeout ends with git; a transport helper that ignored the signal is still in its group
  kill -KILL -- "-$!" 2>/dev/null || true
  exit "$status"
)

# Sets DEFAULT_REF to the default branch GitHub names on this refresh, once the mirror holds it; it
# stays empty (and this fails) when GitHub's answer is missing, so no other branch is ever taken.
refresh_mirror() {
  local tmp head dir url="https://github.com/$REPO.git"
  DEFAULT_REF=""
  # a mirror of anything else (set up by hand, say) is not this repository's: start again
  if [ -d "$MIRROR/objects" ] && [ "$(git -C "$MIRROR" config remote.origin.url)" != "$url" ]; then
    echo "[cache] $MIRROR does not mirror $url: setting it up again" >&2
    rm -rf "$MIRROR" || return 1
  fi
  for dir in "$REPO_CACHE"/git/.new-*; do
    if [ -d "$dir" ] && [ -n "$(find "$dir" -maxdepth 0 -mmin +60)" ]; then rm -rf "$dir"; fi
  done
  if [ ! -d "$MIRROR/objects" ]; then
    # set up under another name, so a half-configured mirror never takes the real one's
    mkdir -p "$REPO_CACHE/git" && tmp="$(mktemp -d "$REPO_CACHE/git/.new-XXXXXX")" || return 1
    # gc.pruneExpire never: a job reads objects from the mirror without copying them, so an object
    # of a deleted or force-pushed branch must stay while a job may still need it
    if ! { git -c init.defaultBranch=main init -q --bare "$tmp" &&
      git -C "$tmp" config remote.origin.url "$url" &&
      git -C "$tmp" config remote.origin.fetch '+refs/heads/*:refs/heads/*' &&
      git -C "$tmp" config --add remote.origin.fetch '+refs/tags/*:refs/tags/*' &&
      git -C "$tmp" config gc.pruneExpire never &&
      git -C "$tmp" config gc.auto 0 &&
      git -C "$tmp" config maintenance.auto false &&
      git -C "$tmp" config fetch.unpackLimit 1 &&
      chmod 0755 "$tmp" && mv -T "$tmp" "$MIRROR"; }; then
      rm -rf "$tmp"
      [ -d "$MIRROR/objects" ] || return 1
    fi
  fi
  # no pull request refs: only this repository's own branches and tags
  git_net 900 -C "$MIRROR" fetch --quiet --prune --no-write-fetch-head origin || return 1
  # The default branch, whose lockfiles alone the Bun cache follows: asked of GitHub every time, never
  # taken from the mirror's own HEAD (a new mirror's names main, whatever the repository's is).
  # Into a file, not a pipe: git_net runs right under this shell, which a stop then waits for.
  git_net 120 -C "$MIRROR" ls-remote --symref origin HEAD > "$STATE_DIR/default-branch" || return 1
  head="$(sed -n 's|^ref: \(refs/heads/[^[:space:]]*\)[[:space:]]*HEAD$|\1|p' "$STATE_DIR/default-branch")"
  case "$head" in refs/heads/?*) ;; *) return 1 ;; esac
  git -C "$MIRROR" rev-parse --verify -q "$head^{commit}" >/dev/null || return 1
  # the commit GitHub names as that branch's head in the same answer: the runner image follows that one, not whatever
  # the mirror held under the name before this fetch
  DEFAULT_COMMIT="$(sed -n 's|^\([0-9a-f]\{40,64\}\)[[:space:]]*HEAD$|\1|p' "$STATE_DIR/default-branch")"
  # GitHub has answered from here on: the runner image's fallback no longer applies, even if the mirror lacks the commit
  [ -z "$DEFAULT_COMMIT" ] || : > "$STATE_DIR/runner-tree-answered"
  git -C "$MIRROR" rev-parse --verify -q "$DEFAULT_COMMIT^{commit}" >/dev/null || return 1
  if [ "$(git -C "$MIRROR" symbolic-ref -q HEAD)" != "$head" ]; then
    git -C "$MIRROR" symbolic-ref HEAD "$head" || return 1
  fi
  # With automatic maintenance off, every fetch adds a pack (fetch.unpackLimit 1): join them now and
  # then, keeping every object (--keep-unreachable), so none a job still reads goes away.
  if [ "$(find "$MIRROR/objects/pack" -name '*.pack' | wc -l)" -gt 50 ]; then
    git -C "$MIRROR" repack -q -a -d --keep-unreachable || return 1
  fi
  DEFAULT_REF="$head"
}

refresh_bun_cache() {
  local lock tools commit version tmp failed old dir status
  [ -n "$DEFAULT_REF" ] || return 1
  lock="$(git -C "$MIRROR" rev-parse --verify -q "$DEFAULT_REF:bun.lock")" || return 0
  # the model checker's packages, which scripts/verify-tla.ts installs from a lockfile of their own
  tools="$(git -C "$MIRROR" rev-parse --verify -q "$DEFAULT_REF:.claude/tla-tools/bun.lock")" && lock="$lock-$tools"
  commit="$(git -C "$MIRROR" rev-parse --verify -q "$DEFAULT_REF^{commit}")" || return 1
  version="$BUN_CACHES/$lock"
  failed="$BUN_CACHES/.failed-$lock"
  mkdir -p "$BUN_CACHES" || return 1
  if [ ! -d "$version" ]; then
    # a build that failed is retried after 30 minutes, not every refresh: each try downloads it all
    [ -n "$(find "$failed" -mmin -30 2>/dev/null)" ] && return 1
    tmp="$(mktemp -d "$BUN_CACHES/.new-XXXXXX")" || return 1
    docker rm -f "$CACHE_CONTAINER" >/dev/null 2>&1 || true
    # The runner's hardening, the host user's files, no package scripts, and only what the lockfiles
    # pin: --frozen-lockfile refuses to resolve anything else and Bun checks every download's
    # integrity against them. On docker's default network, not a slot's, and without the check slots.
    # --foreground keeps it in this process group, which the launcher's exit stops whole; --init gives
    # the container a PID 1 that passes the deadline's SIGTERM on (a bare PID 1 ignores it), and -k
    # ends the client if it still waits. Whatever ended it, docker rm -f below ends the container.
    status=0
    timeout --foreground -k 5 900 docker run ${PLACE_ARGS[@]+"${PLACE_ARGS[@]}"} --rm --init \
      --name "$CACHE_CONTAINER" \
      --security-opt no-new-privileges \
      --cap-drop ALL \
      --pids-limit 8192 \
      --user "$(id -u):$(id -g)" \
      -e HOME=/tmp \
      -e BUN_INSTALL_CACHE_DIR=/cache/bun \
      -e COMMIT="$commit" \
      -v "$MIRROR:/cache/git/repo.git:ro" \
      -v "$tmp:/cache/bun" \
      --entrypoint bash \
      "$IMAGE" -c 'set -e
        git clone -q --shared --no-checkout /cache/git/repo.git /tmp/src
        cd /tmp/src
        git checkout -q --detach "$COMMIT"
        bun install --frozen-lockfile --ignore-scripts
        if [ -e .claude/tla-tools/bun.lock ]; then
          cd .claude/tla-tools
          bun install --frozen-lockfile --ignore-scripts
        fi' </dev/null >/dev/null || status=$?
    if [ "$status" != 0 ]; then
      docker rm -f "$CACHE_CONTAINER" >/dev/null 2>&1 || true
      rm -rf "$tmp"
      # Every failure waits 30 minutes (a crash or the OOM killer as well): only the launcher's own
      # stop is no reason to wait before the next start's build.
      if [ ! -e "$STATE_DIR/stopping" ]; then touch "$failed"; fi
      return 1
    fi
    rm -f "$failed"
    # mktemp's 0700, or a package's own modes, would keep the runner's own user out
    chmod -R a+rX "$tmp"
    mv -T "$tmp" "$version" 2>/dev/null || rm -rf "$tmp"
  fi
  old="$(readlink "$BUN_CACHES/current" 2>/dev/null || true)"
  if [ "$old" != "$lock" ]; then
    if [ -n "$old" ] && [ -d "$BUN_CACHES/$old" ]; then touch "$BUN_CACHES/$old"; fi
    ln -sfn "$lock" "$BUN_CACHES/.current-new" && mv -T "$BUN_CACHES/.current-new" "$BUN_CACHES/current"
  fi
  # A replaced version stays an hour, so a job copying it when it was replaced finishes first.
  for dir in "$BUN_CACHES"/* "$BUN_CACHES"/.new-*; do
    [ -d "$dir" ] && [ ! -L "$dir" ] && [ "${dir##*/}" != "$lock" ] || continue
    if [ -n "$(find "$dir" -maxdepth 0 -mmin +60)" ]; then rm -rf "$dir"; fi
  done
  find "$BUN_CACHES" -maxdepth 1 -name '.failed-*' -mmin +60 -delete 2>/dev/null || true
}

# The runner image follows the default branch's scripts/self-hosted-runner: an image built from an older one lacks
# what that branch's jobs expect of it (a toolchain, a target) and fails them in ways that read as their own bugs.
# publish_runner_tree names the tree the image must be built from in runner-tree (absent: the branch has no such
# folder, and any image will do), before anything else of the refresh; until it has, and while the image's label
# org.ovis.runner-tree names another tree, no slot starts a runner. refresh_image builds the image of that tree, bounded
# by IMAGE_BUILD_SECONDS, and says in runner-image whether a build runs or failed.
IMAGE_BUILD_SECONDS=1800
publish_runner_tree() {
  local tree
  # once a refresh has had GitHub's answer the fallback below never names a tree: should this one fail to write it,
  # slots wait for the next refresh rather than start on an image of no known tree
  : > "$STATE_DIR/runner-tree-answered" || return 1
  tree="$(git -C "$MIRROR" rev-parse --verify -q "$DEFAULT_COMMIT:scripts/self-hosted-runner")" || tree=absent
  # a file only ever whole: a slot never reads a half-written one, and one that cannot be written is no answer
  if ! { printf '%s\n' "$tree" > "$STATE_DIR/runner-tree.refresh" && mv -f "$STATE_DIR/runner-tree.refresh" "$STATE_DIR/runner-tree"; }; then
    rm -f "$STATE_DIR/runner-tree" "$STATE_DIR/runner-tree.refresh"
    return 1
  fi
}
# Runners start on the image there is, until a refresh names a tree: written only where no tree is named yet (noclobber
# creates the file or fails), so it never replaces one a refresh published in between, and a later refresh replaces it.
runner_tree_fallback() {
  [ -e "$STATE_DIR/runner-tree-answered" ] && return 0
  if ( set -C; printf 'none\n' > "$STATE_DIR/runner-tree" ) 2>/dev/null; then
    echo "[image] no default branch to build the runner image from yet: the runners start on the image there is" >&2
  fi
}
image_state() { printf '%s\n' "$1" > "$STATE_DIR/runner-image.new" && mv -f "$STATE_DIR/runner-image.new" "$STATE_DIR/runner-image"; }
# the build, bounded; a stop reaches it as git_net's reaches git: timeout runs it in a group of its own
image_build() (
  status=0
  : &
  trap 'kill -TERM "$!" 2>/dev/null || true; kill -TERM -- "-$!" 2>/dev/null || true; wait "$!" || true
    kill -KILL -- "-$!" 2>/dev/null || true; exit 143' TERM
  timeout -k 5 "$IMAGE_BUILD_SECONDS" docker build -q ${CGROUP_PARENT:+--cgroup-parent "$CGROUP_PARENT"} \
    --label "org.ovis.runner-tree=$1" -t "$IMAGE" - < "$STATE_DIR/runner-context.tar" >/dev/null &
  wait "$!" || status=$?
  kill -KILL -- "-$!" 2>/dev/null || true
  exit "$status"
)
refresh_image() {
  local tree have status
  tree="$(cat "$STATE_DIR/runner-tree" 2>/dev/null)" || return 1
  case "$tree" in none|absent) return 0 ;; esac
  have="$(docker image inspect -f '{{index .Config.Labels "org.ovis.runner-tree"}}' "$IMAGE" 2>/dev/null || true)"
  [ "$have" = "$tree" ] && { image_state ready; return 0; }
  echo "[image] building $IMAGE from the default branch's scripts/self-hosted-runner ($tree); built from ${have:-an unknown tree}" >&2
  image_state building
  if ! git -C "$MIRROR" archive --format=tar "$tree" > "$STATE_DIR/runner-context.tar"; then
    rm -f "$STATE_DIR/runner-context.tar"; image_state failed; return 1
  fi
  image_build "$tree"
  status=$?
  rm -f "$STATE_DIR/runner-context.tar"
  if [ "$status" = 0 ]; then image_state ready; else image_state failed; fi
  return "$status"
}

# git and Docker write with the umask: the runner containers read the caches as another user.
# The Bun cache is built only after this refresh confirmed the default branch: never from a stale or
# initial HEAD. On a stop, the trap waits for the command running now (bash runs it after that
# command ends), so the launcher's own wait outlives every git and docker client of the refresh.
refresh_caches() (
  umask 022
  trap 'exit 143' TERM
  if ! refresh_mirror; then
    echo "[cache] could not refresh the git mirror $MIRROR from github.com/$REPO, or GitHub named no default branch it holds" >&2
    # with no default branch to follow yet, the runners start on the image there is, as without the host caches
    runner_tree_fallback
    return 0
  fi
  if ! publish_runner_tree; then
    echo "[image] could not record which tree the runner image follows: no runner starts until it can" >&2
  elif ! refresh_image; then
    echo "[image] could not build $IMAGE from the default branch's scripts/self-hosted-runner: no runner starts on the old image" >&2
  else
    swap_idle_runners
  fi
  if ! refresh_bun_cache; then
    echo "[cache] could not build the Bun cache in $BUN_CACHES for the default branch's lockfiles" >&2
  fi
  return 0
)

cache_loop() {
  trap 'exit 143' TERM
  refresh_caches
  : > "$STATE_DIR/warm"
  [ "$ONCE" = 1 ] && return 0
  while true; do
    sleep 60
    refresh_caches
  done
}

# The merge queue groups this host's runners may run (job-started.sh): every QUEUE_HEADS_SECONDS, the head commits of
# the queue's entries by position, from the first on with exactly one entry at each and no gap, up to the first whose
# pull request comes from another repository (or does not say),
# written whole to queue-heads in the cache mount under the time they were read. One launcher of the repository on
# this host writes it (a lock); a failed read leaves it to grow stale, and the guard then refuses a queue job.
QUEUE_HEADS_SECONDS=15
queue_heads_loop() {
  local owner="${REPO%%/*}" name="${REPO#*/}" heads
  trap 'exit 143' TERM
  umask 022
  exec 8>"$REPO_CACHE/queue-heads.lock"
  # another launcher of the repository writes the list: this one has nothing to wait for
  until flock -n 8; do : > "$STATE_DIR/queue-heads-read"; sleep "$QUEUE_HEADS_SECONDS"; done
  while true; do
    if heads="$(timeout 60 gh api graphql -f owner="$owner" -f name="$name" -f query='query($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { mergeQueue { entries(first: 100) { nodes { position headCommit { oid } pullRequest { isCrossRepository } } } } } }' \
        --jq '[.data.repository.mergeQueue.entries.nodes // [] | .[]] | group_by(.position)
          | reduce .[] as $g ({stop: false, next: 1, heads: []};
              .stop = (.stop or ($g | length) != 1 or $g[0].position != .next or ($g[0].pullRequest.isCrossRepository != false))
              | .next += 1
              | if .stop or ($g[0].headCommit.oid | type) != "string" then . else .heads += [$g[0].headCommit.oid] end)
          | .heads[]')"; then
      { date +%s; [ -z "$heads" ] || printf '%s\n' "$heads"; } > "$REPO_CACHE/queue-heads.new" && mv -f "$REPO_CACHE/queue-heads.new" "$REPO_CACHE/queue-heads"
    fi
    # the launcher waits for the first read as for the first cache refresh (--cache-wait)
    : > "$STATE_DIR/queue-heads-read"
    sleep "$QUEUE_HEADS_SECONDS"
  done
}

cache_args() {
  CACHE_ARGS=()
  [ "$CACHE" = 1 ] || return 0
  CACHE_ARGS=(-v "$REPO_CACHE:/cache:ro")
  # actions/checkout and every other git command of the job read objects from the mirror first and
  # fetch only what it lacks; an object is named by its hash, so the head checked out is the same
  if [ -d "$MIRROR/objects" ]; then
    CACHE_ARGS+=(-e GIT_ALTERNATE_OBJECT_DIRECTORIES=/cache/git/repo.git/objects)
  fi
}

# The ranges this host has now, each "<first> <last>" in HOST_RANGES: its routes in every table and
# its own addresses. A route broader than /8 is no network but a default (`default`, 0.0.0.0/0, or a
# full-tunnel VPN's /1 pair or four /2s): a runner network inside it takes those few addresses from
# it, as it does from a default route. /8 and narrower count.
host_ranges() {
  local routes addrs words dest range
  routes="$(ip -4 route show table all)" && addrs="$(ip -4 -o addr show)" || return 1
  HOST_RANGES=()
  while read -r -a words; do
    [ "${#words[@]}" -gt 0 ] || continue
    case "${words[0]}" in
      broadcast|multicast) continue ;;
      # local: an address of the host, as a /32 (one with a peer has no network in `ip -o addr`)
      local|unicast|anycast|unreachable|blackhole|prohibit|throw|nat) words=("${words[@]:1}") ;;
    esac
    dest="${words[0]:-}"
    case "$dest" in default|0.0.0.0/0|*/[0-7]) continue ;; esac
    if range="$(cidr_range "$dest")"; then HOST_RANGES+=("$range"); fi
  done <<< "$routes"
  # "<index>: <device> inet <address>[/<bits>] ...": an address with a peer has no /<bits>, a /32
  while read -r -a words; do
    [ "${words[2]:-}" = inet ] || continue
    if range="$(cidr_range "${words[3]:-}")"; then HOST_RANGES+=("$range"); fi
  done <<< "$addrs"
}

host_overlap() {
  local range
  for range in ${HOST_RANGES[@]+"${HOST_RANGES[@]}"}; do
    if [ "${range% *}" -le "${1#* }" ] && [ "${range#* }" -ge "${1% *}" ]; then
      OVERLAP_END="${range#* }"
      return 0
    fi
  done
  return 1
}

# Whether the kernel would route a packet to the internet now, as it decides: `ip route get` follows
# policy routing, every table and a VPN's split default, and fails where there is no route or an
# unreachable, prohibit or blackhole one. At boot, before the LAN is up, it fails. So does a host with
# no IPv4 route to the internet at all (IPv6 only, or a proxy only) and one without `ip`: their
# slots report "no default route yet" and start no runner.
host_routed() {
  ip -4 route get 1.1.1.1 >/dev/null 2>&1
}

# The slot's own docker network "$1", for slot "$2": a /28 of NETWORK_BLOCK. One that is there is kept
# when its only IPv4 range is a /28 of the block, and made again otherwise, unless a container is on
# it. One that is kept is not checked against the host's ranges again: a host that later joins a
# network inside the block needs another block (README "Run"). Nothing is removed or made while the
# host has no route to the internet: at boot, before the LAN's route is there, any range could be
# the LAN's. On failure, NETWORK_PROBLEM says why.
slot_network() {
  local name="$1" slot="$2" found fields subnet range ranges=() first last start candidate refused=0 wrapped=0
  local unrouted="this host has no default route yet: not making a docker network ($name)"
  NETWORK_PROBLEM="could not make the docker network $name"
  if ! host_routed; then NETWORK_PROBLEM="$unrouted"; return 1; fi
  if found="$(docker network inspect -f '{{len .Containers}}{{range .IPAM.Config}} {{.Subnet}}{{end}}' "$name" 2>/dev/null)"; then
    read -r -a fields <<< "$found"
    for subnet in ${fields[@]+"${fields[@]:1}"}; do
      case "$subnet" in *:*) ;; *) ranges+=("$subnet") ;; esac
    done
    if [ "${#ranges[@]}" = 1 ] && [ "${ranges[0]#*/}" = "$NETWORK_PREFIX" ] && range="$(cidr_range "${ranges[0]}")" &&
      inside "$range" "$NETWORK_BLOCK"; then
      return 0
    fi
    # Made by docker from its own pools (by a launcher from before the block), or by hand: a
    # container on it would lose its network, so it stays until none is.
    if [ "${fields[0]:-}" != 0 ]; then
      found="${fields[*]:1}"
      NETWORK_PROBLEM="the docker network $name (${found:-no address range}) is not a /28 of $NETWORK_BLOCK, and a container is on it: leaving it as it is"
      return 1
    fi
    docker network rm "$name" >/dev/null 2>&1 || return 1
    if ! host_routed; then NETWORK_PROBLEM="$unrouted"; return 1; fi
  fi
  if ! host_ranges; then
    NETWORK_PROBLEM="could not read this host's routes and addresses (ip -4) to choose a range for the docker network $name"
    return 1
  fi
  # Slot N first tries the block's Nth /28, so the slots of one launcher never race for one, or the
  # one where its last search stopped, so its retries walk the whole block; then the ones after it,
  # and on from the block's start. A range the host has is passed whole. Docker refuses a /28 that
  # another of its networks overlaps: the next is tried, up to 16 refusals a search.
  read -r first last <<< "$BLOCK_RANGE"
  start=${SEARCH_FROM:-$(( first + (slot - 1) % ((last - first + 1) / NETWORK_SIZE) * NETWORK_SIZE ))}
  candidate=$start
  while [ "$refused" -lt 16 ]; do
    if [ "$candidate" -gt "$last" ]; then
      [ "$wrapped" = 0 ] || break
      candidate=$first wrapped=1
    fi
    if [ "$wrapped" = 1 ] && [ "$candidate" -ge "$start" ]; then break; fi
    if host_overlap "$candidate $(( candidate + NETWORK_SIZE - 1 ))"; then
      candidate=$(( (OVERLAP_END / NETWORK_SIZE + 1) * NETWORK_SIZE ))
      continue
    fi
    subnet="$(( candidate >> 24 & 255 )).$(( candidate >> 16 & 255 )).$(( candidate >> 8 & 255 )).$(( candidate & 255 ))/$NETWORK_PREFIX"
    if docker network create --driver bridge --subnet "$subnet" "$name" >/dev/null 2>&1; then
      unset SEARCH_FROM
      return 0
    fi
    refused=$(( refused + 1 ))
    candidate=$(( candidate + NETWORK_SIZE ))
  done
  if [ "$refused" -ge 16 ]; then
    if [ "$candidate" -gt "$last" ]; then SEARCH_FROM=$first; else SEARCH_FROM=$candidate; fi
    return 1
  fi
  unset SEARCH_FROM
  NETWORK_PROBLEM="no /28 of $NETWORK_BLOCK is free for the docker network $name: this host's routes and addresses, or docker's networks, cover all of it (OVIS_CI_NETWORK_BLOCK names another block, inside 10.0.0.0/8 or 172.16.0.0/16)"
  return 1
}

# ---------------------------------------------------------------- the offer gate
# One idle runner per host and pool (a repository and a label set: a runner of another repository never
# takes this one's jobs, whatever its labels), at least $OFFER_PAUSE s after this host started a runner, and only
# while this host's CPU and memory pressure are under its thresholds. A runner counts as running a job
# while a Runner.Worker process is in it: one still registering is an offer already on its way.
psi_avg10() {
  sed -n 's/^some avg10=\([0-9][0-9.]*\).*/\1/p' "$PSI_DIR/$1" 2>/dev/null
}

psi_under() {
  awk -v value="$1" -v limit="$2" 'BEGIN { exit !(value + 0 < limit + 0) }'
}

# Sets OFFER_HOLD to the reason to wait when this host has no room right now.
# The seconds a Runner.Worker (a job) has run in the container $1, nothing while it has none; fails when its processes
# cannot be read. docker top needs the pid column ("Couldn't find PID field in ps output" without it).
worker_age() {
  local procs
  procs="$(docker top "$1" -eo pid,etimes,args 2>/dev/null)" || return 1
  # awk reads the whole listing: one that ended at the first Runner.Worker would leave printf a SIGPIPE on a listing
  # longer than a pipe holds (64 KiB), and with pipefail this look would fail while a job runs
  printf '%s\n' "$procs" | awk 'NR > 1 && age == "" && $3 ~ /Runner\.Worker/ && $2 ~ /^[0-9]+$/ { age = $2 } END { if (age != "") print age }'
}

offer_room() {
  local name slot pool youngest="" age value started claim
  OFFER_HOLD=""
  # a slot that claimed room and has not started its container yet (token, network): an offer on its way.
  # Once that container runs, docker ps below counts it. Claims are removed only under the lock ($3), so
  # a look outside it never deletes a claim a slot has just made again.
  for claim in "$OFFER_STATE/offer-$HOST.claim."*; do
    [ -f "$claim" ] || continue
    name="${claim##*.claim.}"
    [ "$name" = "$1" ] && continue
    if [ "$(docker container inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" = true ] || [ -n "$(find "$claim" -mmin +10 2>/dev/null)" ]; then
      if [ "${3:-}" = locked ]; then rm -f "$claim" || true; fi
      continue
    fi
    if [ "$(cat "$claim" 2>/dev/null)" = "$2" ]; then
      OFFER_HOLD="the slot $name of this pool is starting its runner"
      return 1
    fi
  done
  for name in $(docker ps --filter "name=$PEER_PREFIX" --format '{{.Names}}' 2>/dev/null || true); do
    # <prefix><slot> or a launcher copy's <prefix><word>-<slot> (pr-3, main-1, appb-2)
    slot="${name#"$PEER_PREFIX"}"
    slot="${slot##*-}"
    case "$slot" in ''|*[!0-9]*) continue ;; esac
    # seconds since it started, and the command line: a Runner.Worker is a job; one still registering
    # has none, so the container counts as idle and an offer of this pool is already on its way. A
    # container whose processes cannot be read may run a job: no offer while that lasts.
    if ! age="$(worker_age "$name")"; then
      OFFER_HOLD="the processes of $name cannot be read, so it may run a job"
      return 1
    fi
    if [ -n "$age" ]; then
      if [ -z "$youngest" ] || [ "$age" -lt "$youngest" ]; then youngest="$age"; fi
      continue
    fi
    [ "$name" = "$1" ] && continue
    pool="$(docker container inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$name" 2>/dev/null \
      | awk -F= '$1 == "RUNNER_URL" { url = substr($0, 12) } $1 == "RUNNER_LABELS" { labels = substr($0, 15) } END { print url " " labels }' || true)"
    [ "$pool" = "$2" ] || continue
    OFFER_HOLD="the runner $name of this pool is idle and waiting for a job"
    return 1
  done
  # a job started this host over again: its pressure shows up late, so the next offer waits it out
  if [ "$OFFER_PAUSE" -gt 0 ] && [ -n "$youngest" ] && [ "$youngest" -lt "$OFFER_PAUSE" ]; then
    OFFER_HOLD="a job started on this host ${youngest}s ago, less than ${OFFER_PAUSE}s"
    return 1
  fi
  if [ "$OFFER_PAUSE" -gt 0 ] && [ -r "$OFFER_STAMP" ]; then
    started="$(cat "$OFFER_STAMP" 2>/dev/null || true)"
    case "$started" in
      ''|*[!0-9]*) ;;
      *)
        age=$(( $(date +%s) - started ))
        if [ "$age" -lt 0 ]; then age=0; fi
        if [ "$age" -lt "$OFFER_PAUSE" ]; then
          OFFER_HOLD="this host started a runner ${age}s ago, less than ${OFFER_PAUSE}s"
          return 1
        fi ;;
    esac
  fi
  if [ -n "$OFFER_CPU_PSI" ]; then
    value="$(psi_avg10 cpu)"
    if [ -n "$value" ] && ! psi_under "$value" "$OFFER_CPU_PSI"; then
      OFFER_HOLD="CPU pressure is ${value}% (this host's limit is under ${OFFER_CPU_PSI}%)"
      return 1
    fi
  fi
  if [ -n "$OFFER_MEMORY_PSI" ]; then
    value="$(psi_avg10 memory)"
    if [ -n "$value" ] && ! psi_under "$value" "$OFFER_MEMORY_PSI"; then
      OFFER_HOLD="memory pressure is ${value}% (this host's limit is under ${OFFER_MEMORY_PSI}%)"
      return 1
    fi
  fi
  return 0
}

# Host-wide, so that the next slot's gate sees this start even before the container shows up.
offer_record() {
  printf '%s\n' "$(date +%s)" > "$OFFER_STAMP.new.$$" && mv -f "$OFFER_STAMP.new.$$" "$OFFER_STAMP"
}

# The slot's claim stays until its container shows up (another slot's gate then removes it) or for ten
# minutes; the slot removes it itself when it gives up this try.
offer_claim() {
  printf '%s\n' "$2" > "$OFFER_STATE/.new-claim.$1" && mv -f "$OFFER_STATE/.new-claim.$1" "$OFFER_STATE/offer-$HOST.claim.$1" && offer_record
}

# Waits for room, then claims it under the host-wide lock and records the start before releasing it.
offer_wait() {
  local name="$1" pool="$2" claimed reason=""
  while true; do
    if offer_room "$name" "$pool"; then
      claimed=0
      # >> and never >: the lock lives in the file's inode, which a truncation keeps. A lock file that
      # cannot be opened holds the slot instead of ending its loop.
      if ! {
        if flock -w 60 9; then
          if offer_room "$name" "$pool" locked; then
            if offer_claim "$name" "$pool"; then claimed=1; else OFFER_HOLD="the gate cannot write its state in $OFFER_STATE"; fi
          fi
        else
          OFFER_HOLD="another slot of this host has held the gate's lock for 60s"
        fi
      } 2>/dev/null 9>>"$OFFER_LOCK"; then
        OFFER_HOLD="the gate cannot open its lock $OFFER_LOCK"
      fi
      if [ "$claimed" = 1 ]; then
        [ -z "$reason" ] || echo "[$name] there is room on this host: starting a runner" >&2
        return 0
      fi
    fi
    if [ "$OFFER_HOLD" != "$reason" ]; then
      echo "[$name] waiting for room on this host: $OFFER_HOLD" >&2
      reason="$OFFER_HOLD"
    fi
    sleep "$OFFER_POLL"
  done
}

# Whether this slot may start a runner on the image there is now: with the host caches, only on one built from the tree
# runner-tree names (or any, where it names none), and not before a refresh has named one. Sets IMAGE_ID, the image the
# container then starts from (not the tag, which a build may move in between), IMAGE_TREE and IMAGE_PROBLEM.
image_ready() {
  local have=""
  IMAGE_ID="$IMAGE" IMAGE_TREE="" IMAGE_PROBLEM=""
  [ -n "$STATE_DIR" ] || return 0
  IMAGE_TREE="$(cat "$STATE_DIR/runner-tree" 2>/dev/null || true)"
  read -r IMAGE_ID have < <(docker image inspect -f '{{.Id}} {{index .Config.Labels "org.ovis.runner-tree"}}' "$IMAGE" 2>/dev/null || true)
  if [ -z "$IMAGE_TREE" ]; then IMAGE_PROBLEM="the default branch's scripts/self-hosted-runner is not known yet"
  elif [ -z "$IMAGE_ID" ]; then IMAGE_PROBLEM="there is no image $IMAGE"
  # none is the fallback's (no answer from GitHub yet): taken only while no refresh has had one, so one written after
  # an answer, in whatever order the two ran, never lets a runner start; absent is a refresh's (no such folder)
  elif [ "$IMAGE_TREE" = none ] && [ -e "$STATE_DIR/runner-tree-answered" ]; then
    IMAGE_PROBLEM="the default branch's scripts/self-hosted-runner is not known yet"
  elif [ "$IMAGE_TREE" != none ] && [ "$IMAGE_TREE" != absent ] && [ "$have" != "$IMAGE_TREE" ]; then
    case "$(cat "$STATE_DIR/runner-image" 2>/dev/null)" in
      building) IMAGE_PROBLEM="the runner image is being built from the default branch's scripts/self-hosted-runner" ;;
      *) IMAGE_PROBLEM="the runner image is not built from the default branch's scripts/self-hosted-runner yet" ;;
    esac
  fi
  [ -z "$IMAGE_PROBLEM" ]
}

# Whether the tree this slot checked its image against still stands, by image_ready's rule: the same tree named, and the
# fallback's none not yet overtaken by a refresh's answer
image_still_chosen() {
  [ -n "$STATE_DIR" ] || return 0
  [ "$(cat "$STATE_DIR/runner-tree" 2>/dev/null)" = "$IMAGE_TREE" ] || return 1
  ! { [ "$IMAGE_TREE" = none ] && [ -e "$STATE_DIR/runner-tree-answered" ]; }
}

# Whether the runner $1 in the container $2 is idle: GitHub lists it as not busy (RUNNER_ID: its id there), and then
# no Runner.Worker runs in the container. A read that fails or finds no such runner is no answer, and so not idle.
runner_idle() {
  local row age
  RUNNER_ID=""
  row="$(timeout 120 gh api "repos/$REPO/actions/runners" --paginate \
    --jq ".runners[] | select(.name == \"$1\") | \"\\(.id) \\(.busy)\"" 2>/dev/null)" || return 1
  case "$row" in *[!0-9a-z\ ]*|'') return 1 ;; esac
  RUNNER_ID="${row%% *}"
  [ "${row#* }" = false ] || return 1
  age="$(worker_age "$2")" || return 1
  [ -z "$age" ]
}

# The one rule for runner containers: the launcher never stops, kills or force-removes one, since a runner that is or
# may be registered can be handed a job at any moment after any look from outside, and that job must run to its end. It
# only retires a runner (retire_runner) and leaves its container to end on its own; the only runner container it ever
# removes is one docker reports as exited (slot_loop), by its id.
#
# retire_runner: the runner $1 in the container $2, GitHub id $3. First the record, RETIRING_DIR/<container id> (when),
# which outlives the launcher, so every launcher after it, its refresh and its cleanup know the container; no record,
# no removal asked. Then GitHub is asked to remove the registration: a runner without one is given no job and ends its
# listener, and its container with it. GitHub refuses that (a 4xx such as 422, "is still running a job") for a runner
# it has given a job: when a follow-up GET still returns it by that id, the record goes, the runner stays registered and
# its job runs to the end (--ephemeral). Any other failure (a timeout, a 5xx, the network: GitHub may have removed it
# with its answer lost) keeps the record. True when the container stays recorded as retiring.
retire_runner() {
  local answer
  if ! { mkdir -p "$RETIRING_DIR" && date +%s > "$RETIRING_DIR/$2"; }; then
    echo "[image] $1: could not record it as retiring in $RETIRING_DIR: its registration stays" >&2
    return 1
  fi
  if answer="$(timeout 120 gh api -X DELETE "repos/$REPO/actions/runners/$3" 2>&1 >/dev/null)"; then
    date +%s > "$RETIRING_DIR/$2" || true
    echo "[image] $1: GitHub removed its registration, so it takes no job; the slot waits for it to end on its own" >&2
    return 0
  fi
  if [[ $answer == *"(HTTP 4"[0-9][0-9]")"* ]] &&
    [ "$(timeout 120 gh api "repos/$REPO/actions/runners/$3" --jq .id 2>/dev/null)" = "$3" ]; then
    rm -f "$RETIRING_DIR/$2"
    echo "[image] $1: GitHub kept its registration (a job of its): it keeps running to the end of that job" >&2
    return 1
  fi
  echo "[image] $1: no clear answer from GitHub to the removal of its registration (${answer:-none}): it is kept as retiring and left to end on its own" >&2
}

# A runner started before the image was built again waits for its next job on the old image, however long that takes
# (a slot reserved for main can wait for hours), and the job it then takes misses what the new image has. Each refresh
# retires such a runner once it is seen idle (retire_runner); its slot starts the next runner on the image image_ready
# chose once the container has ended, and retiring_note warns once it has run RETIRE_WARN_SECONDS past the removal,
# whichever launcher is running then. A runner that could not be looked at keeps its registration and its labels and
# goes on taking jobs: the next refresh looks again.
RETIRE_WARN_SECONDS=1800
swap_idle_runners() {
  local slot name id have
  prune_retiring
  image_ready || return 0
  for slot in $(seq 1 "$COUNT"); do
    name="${PREFIX}${slot}"
    retiring_note "$name"
    id="" have=""
    # no container in the slot: nothing to read, and read's failure ends no refresh
    read -r id have < <(docker container inspect -f '{{.Id}} {{.Image}}' "$name" 2>/dev/null) || true
    [ -n "$id" ] && [ -n "$have" ] && [ "$have" != "$IMAGE_ID" ] && [ ! -e "$RETIRING_DIR/$id" ] || continue
    runner_idle "$name" "$id" || continue
    echo "[image] $name is idle on another image ($have): retiring it" >&2
    retire_runner "$name" "$id" "$RUNNER_ID" || true
  done
}

# Drops the record of each retiring container docker says has ended: exited, or gone (with --rm), which only docker's
# own word for that exact id proves ("No such container: <id>", "No such object: <id>"). Any other failed look, a
# "No such" about a network or image included, keeps the record.
prune_retiring() {
  local file id status
  for file in "$RETIRING_DIR"/*; do
    [ -f "$file" ] || continue
    id="${file##*/}"
    case "$id" in *.warned) continue ;; esac
    if status="$(docker container inspect -f '{{.State.Status}}' "$id" 2>&1)"; then
      case "$status" in exited|dead) ;; *) continue ;; esac
    else
      case "$status" in *"No such container: $id"|*"No such object: $id") ;; *) continue ;; esac
    fi
    rm -f "$file" "$file.warned"
  done
}

# The registrations of this launcher's own slots, <prefix>1 to <prefix><count>, that docker says hold no container, so
# have no listener: removed at the start, before any runner container of this launcher runs, since at its stop a slot
# that holds no container may be about to (its docker run in flight) and then registers. A launcher copy's prefix starts
# with this one's (herdr-ci-<host>-main-) and a slot past the count may be another launcher's that still runs, so
# neither is touched; a slot docker cannot answer for keeps its registration.
remove_stale_registrations() {
  local slot name answer
  for slot in $(seq 1 "$COUNT"); do
    name="${PREFIX}${slot}"
    answer="$(docker container inspect -f '{{.Id}}' "$name" 2>&1)" && continue
    case "$answer" in *"No such container: $name"|*"No such object: $name") ;; *) continue ;; esac
    runner_id_at_stop "$name" || continue
    gh api -X DELETE "repos/$REPO/actions/runners/$RUNNER_ID" >/dev/null 2>&1 || true
  done
  # the stop reads the runners again: those of this moment are stale by then
  RUNNERS_AT_STOP="" RUNNERS_AT_STOP_READ=""
}

# The GitHub id of the runner $1, from this repository's runners read once (RUNNERS_AT_STOP), at the start and again at
# the launcher's stop; fails when they cannot be read or do not list it.
RUNNERS_AT_STOP="" RUNNERS_AT_STOP_READ=""
runner_id_at_stop() {
  if [ -z "$RUNNERS_AT_STOP_READ" ]; then
    if RUNNERS_AT_STOP="$(timeout 60 gh api "repos/$REPO/actions/runners" --paginate \
      --jq '.runners[] | "\(.name) \(.id)"' 2>/dev/null)"; then RUNNERS_AT_STOP_READ=ok; else RUNNERS_AT_STOP_READ=failed; fi
  fi
  [ "$RUNNERS_AT_STOP_READ" = ok ] || return 1
  RUNNER_ID="$(printf '%s\n' "$RUNNERS_AT_STOP" | awk -v n="$1" '$1 == n { print $2; exit }')"
  case "$RUNNER_ID" in ''|*[!0-9]*) return 1 ;; esac
}

# The id of the slot's container $1 when it is one recorded as retiring, in RETIRING_ID.
retiring() {
  local have
  RETIRING_ID=""
  # no container retiring at all: nothing to ask docker
  compgen -G "$RETIRING_DIR/*" >/dev/null || return 1
  read -r RETIRING_ID have < <(docker container inspect -f '{{.Id}} {{.Image}}' "$1" 2>/dev/null) || return 1
  [ -n "$RETIRING_ID" ] && [ -e "$RETIRING_DIR/$RETIRING_ID" ]
}

# Says once that the slot's retiring container $1 still runs RETIRE_WARN_SECONDS after its registration was removed,
# by its record, so also when an earlier launcher removed it; never stops it.
retiring_note() {
  local since
  retiring "$1" || return 0
  [ ! -e "$RETIRING_DIR/$RETIRING_ID.warned" ] || return 0
  since="$(cat "$RETIRING_DIR/$RETIRING_ID" 2>/dev/null)" || return 0
  case "$since" in ''|*[!0-9]*) return 0 ;; esac
  [ "$(( $(date +%s) - since ))" -ge "$RETIRE_WARN_SECONDS" ] || return 0
  : > "$RETIRING_DIR/$RETIRING_ID.warned" || true
  echo "[image] $1 still runs $(( ($(date +%s) - since) / 60 )) minutes after GitHub removed its registration: a job runs in it, or its listener did not end. It is left to end on its own." >&2
}

slot_loop() {
  local slot="$1" name token container_status held problem labels="$LABELS"
  name="${PREFIX}${slot}"
  if [ "$slot" -le "$((10#$RESERVED))" ]; then labels="${RESERVED_LABELS:-$LABELS}"; fi
  delay=30
  while true; do
    # A container of this slot that an earlier launcher started may still run its job: a new one would
    # register the same runner name (--replace) and take that job's registration, so wait for it to end.
    # One that is not running (created, or stopped without --rm's removal) would hold the name forever.
    # It is looked at by id and state together, and only an exited one is removed, by that id and without force: docker
    # refuses to remove a running container, so a new one that took the name in between, or this one started again, is
    # never touched; the loop then looks again. Any other state is waited for.
    while held="$(docker container inspect -f '{{.Id}} {{.State.Status}}' "$name" 2>/dev/null)"; do
      case "${held##* }" in
        exited|dead)
          echo "[$name] removing a container left in this slot's name that has exited" >&2
          docker rm "${held%% *}" >/dev/null 2>&1 || sleep 5 ;;
        *) retiring_note "$name"; sleep 5 ;;
      esac
    done
    # Two seconds before every container of the slot, the first one after this launcher started
    # included. The promoter (build-cache-promote.sh) tells a container's own job from a job of an
    # earlier container of the slot by when it started, to the second, and the container before may
    # have ended in this very second: killed with the launcher that started it, or one of an
    # earlier launcher that the loop above waited for.
    sleep 2
    # The check slots and the slot's network first: without the first a job's check.ts stops, without
    # the second no container starts, and neither is worth a registration token.
    problem=""
    # the pool: this runner's repository and labels, as its container's RUNNER_URL and RUNNER_LABELS say
    if [ "$OFFER" = 1 ] && [ "$slot" -gt "$((10#$RESERVED))" ]; then offer_wait "$name" "https://github.com/$REPO $labels"; fi
    if ! start_slots; then problem="could not make the check slots in $SLOTS"
    elif ! slot_network "$name-net" "$slot"; then problem="$NETWORK_PROBLEM"
    elif ! image_ready; then problem="$IMAGE_PROBLEM"
    # bounded, so an offer claim (ten minutes) always outlives the attempt that made it
    elif ! token="$(timeout 120 gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token)"; then problem="could not fetch a registration token"
    fi
    if [ -n "$problem" ]; then
      rm -f "$OFFER_STATE/offer-$HOST.claim.$name" || true
      echo "[$name] $problem; retrying in ${delay}s" >&2
      # a build of the image still running ends in this refresh: wait for it, also for one runner
      [ "$ONCE" = 1 ] && { [[ $problem != "the runner image is being built"* ]] || ! kill -0 "$CACHE_PID" 2>/dev/null; } && return 1
      sleep "$delay"
      # every slot asks for a token, and GitHub limits these POSTs per hour: a fixed 30 s keeps the
      # account over that limit for as long as it lasts, so back off to 10 minutes
      delay=$(( delay * 2 > 600 ? 600 : delay * 2 ))
      continue
    fi
    delay=30
    # No docker socket, no host mount but the read-only caches and the slot's build cache outbox, no privileges.
    # tini is already the entrypoint.
    # No core dumps: with the host's relative core_pattern ("core") a crash writes one into the
    # checkout, which scripts/check.ts then counts as a source change of the run. A hard limit of 1 byte, under which
    # the kernel writes none either, lets apps/host/pty/host.test.ts check that it lowers a crashing command's to 1.
    # The token goes in on stdin (entrypoint.sh), so it is never in the container's environment.
    cache_args
    build_cache_args "$name"
    [ "$OFFER" = 1 ] && { offer_record || true; }
    # the tree may have moved while the token came and the caches were prepared: the image checked before is then not
    # the one to run, and this slot starts again from the top
    if ! image_still_chosen; then
      rm -f "$OFFER_STATE/offer-$HOST.claim.$name" || true
      echo "[$name] the default branch's scripts/self-hosted-runner changed while this slot got ready; starting again" >&2
      continue
    fi
    # --sig-proxy=false: a signal to the launcher, or to its whole process group (Ctrl+C, a group TERM), ends at this
    # client and never reaches the runner, whose job runs to its end (the one rule above retire_runner)
    if printf '%s\n' "$token" | docker run ${PLACE_ARGS[@]+"${PLACE_ARGS[@]}"} --rm -i --sig-proxy=false \
      --name "$name" \
      --network "$name-net" \
      --security-opt no-new-privileges \
      --cap-drop ALL \
      --pids-limit 8192 \
      --shm-size 2g \
      --ulimit core=0:1 \
      -v "$SLOTS:/check-slots" \
      -e RUNNER_URL="https://github.com/$REPO" \
      -e RUNNER_NAME="$name" \
      -e RUNNER_LABELS="$labels" \
      ${CACHE_ARGS[@]+"${CACHE_ARGS[@]}"} \
      ${BUILD_CACHE_ARGS[@]+"${BUILD_CACHE_ARGS[@]}"} \
      ${WORK_TMPFS_ARGS[@]+"${WORK_TMPFS_ARGS[@]}"} \
      "${SLOTS_ENV[@]}" \
      ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} \
      "$IMAGE_ID"; then
      container_status=0
    else
      container_status=$?
      echo "[$name] container exited with status $container_status" >&2
    fi
    token=""
    rm -f "$OFFER_STATE/offer-$HOST.claim.$name" || true
    [ "$ONCE" = 1 ] && return "$container_status"
  done
}

PIDS=()
CACHE_PID=""
QUEUE_HEADS_PID=""
PROMOTE_PID=""
cleaned=0
cleanup() {
  [ "$cleaned" = 1 ] && return
  cleaned=1
  trap '' INT TERM
  echo "stopping runner slots..." >&2
  if [ -n "$STATE_DIR" ]; then : > "$STATE_DIR/stopping"; fi
  if [ -n "$CACHE_PID" ]; then kill -TERM -- "-$CACHE_PID" 2>/dev/null || true; fi
  if [ -n "$QUEUE_HEADS_PID" ]; then kill -TERM -- "-$QUEUE_HEADS_PID" 2>/dev/null || true; fi
  if [ -n "$PROMOTE_PID" ]; then kill -TERM -- "-$PROMOTE_PID" 2>/dev/null || true; fi
  docker stop -t 5 "$CACHE_CONTAINER" >/dev/null 2>&1 || true
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  for slot in $(seq 1 "$COUNT"); do
    slot_name="${PREFIX}${slot}"
    # The one rule (retire_runner): no runner container is stopped here. A slot's container is retired and left to end
    # on its own (its job, if one reached it, runs to the end), and the next launcher's slot waits for it as for any
    # container an earlier launcher left. A slot that holds no container now may hold one in a moment (its docker run
    # in flight), which then registers: its registration is left too, for the next launcher's start
    # (remove_stale_registrations). One docker or GitHub cannot answer for is left as it is.
    if ! slot_container="$(docker container inspect -f '{{.Id}}' "$slot_name" 2>&1)"; then
      case "$slot_container" in
        *"No such container: $slot_name"|*"No such object: $slot_name") ;;
        *) echo "[$slot_name] could not tell which container holds this slot (${slot_container:-no answer}): leaving it and its registration as they are" >&2 ;;
      esac
      continue
    fi
    [ -n "$slot_container" ] && [ ! -e "$RETIRING_DIR/$slot_container" ] || continue
    if runner_id_at_stop "$slot_name"; then
      retire_runner "$slot_name" "$slot_container" "$RUNNER_ID" || true
    else
      echo "[$slot_name] its registration could not be read, or it has none yet: leaving it as it is" >&2
    fi
  done
  wait 2>/dev/null || true
  # a build client killed while its container still ran left the container behind
  docker rm -f "$CACHE_CONTAINER" >/dev/null 2>&1 || true
  for slot in $(seq 1 "$COUNT"); do
    docker network rm "${PREFIX}${slot}-net" >/dev/null 2>&1 || true
  done
  docker stop -t 5 "$SLOTS" >/dev/null 2>&1 || true
  docker stop -t 5 "${PREFIX}net" >/dev/null 2>&1 || true
  if [ -n "$STATE_DIR" ]; then rm -rf "$STATE_DIR"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ "$CACHE" = 1 ]; then
  STATE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ovis-ci-runner.XXXXXX")"
  set -m
  cache_loop &
  CACHE_PID="$!"
  queue_heads_loop &
  QUEUE_HEADS_PID="$!"
  set +m
  deadline=$((SECONDS + 10#$CACHE_WAIT))
  while { [ ! -e "$STATE_DIR/warm" ] && kill -0 "$CACHE_PID" 2>/dev/null; } || { [ ! -e "$STATE_DIR/queue-heads-read" ] && kill -0 "$QUEUE_HEADS_PID" 2>/dev/null; }; do
    [ "$SECONDS" -lt "$deadline" ] || break
    sleep 0.1
  done
  if [ ! -e "$STATE_DIR/warm" ]; then
    echo "[cache] the caches are not ready after ${CACHE_WAIT}s: starting the runners without waiting for them" >&2
    # no answer about the default branch in that time either: the runners start on the image there is, as when the
    # mirror cannot be refreshed, until a refresh names a tree
    runner_tree_fallback
  fi
fi

if [ -n "$BUILD_CACHE_ROOT" ]; then
  clean_taken
  set -m
  promote_loop &
  PROMOTE_PID="$!"
  set +m
fi

remove_stale_registrations
for slot in $(seq 1 "$COUNT"); do
  slot_loop "$slot" &
  PIDS+=("$!")
done

if [ "$ONCE" = 1 ]; then
  rc=0
  for pid in "${PIDS[@]}"; do
    wait "$pid" || rc=$?
  done
  exit "$rc"
fi

wait
