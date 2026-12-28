#!/usr/bin/env bash
# CI only: apt on the runners has sat on an Ubuntu mirror until the job's own timeout, past
# apt's own timers (a stall they do not see). Each attempt gets a wall-clock limit; one that
# fails or runs past it is ended with everything it started, and the command runs again, with
# apt pointed at another Ubuntu mirror: the same slow mirror three times only failed three times.
# One that was ended while it installed leaves dpkg in the middle of a package, and apt refuses
# every run after it ("dpkg was interrupted"), so what it left is finished first.
# usage: ci-bounded-retry.sh <seconds per attempt> <command...>
set -uo pipefail
limit=$1
shift
apt="${CI_APT_DIR:-/etc/apt}"
mirrors=(http://archive.ubuntu.com/ubuntu/ https://mirrors.edge.kernel.org/ubuntu/)

# A hosted runner reads its Ubuntu archive from a mirror list (mirror+file:/etc/apt/apt-mirrors.txt);
# an image without one names the archive in its sources.
point_apt_at() {
  if [ -f "$apt/apt-mirrors.txt" ]; then
    printf '%s\n' "$1" > "$apt/apt-mirrors.txt"
  else
    sed -i -E "s#https?://[a-z0-9.-]*archive\.ubuntu\.com/ubuntu/?#$1#g" "$apt/sources.list" "$apt"/sources.list.d/*.sources 2>/dev/null
  fi
  echo "ci-bounded-retry: apt now reads the Ubuntu archive from $1" >&2
}

finish_packages() {
  command -v dpkg >/dev/null || return 0
  DEBIAN_FRONTEND=noninteractive timeout --kill-after=15 "$limit" dpkg --force-confdef --force-confold --configure -a </dev/null >&2 \
    || echo "ci-bounded-retry: dpkg could not finish the packages an ended attempt left" >&2
}

for attempt in 1 2 3; do
  if [ "$attempt" -gt 1 ]; then finish_packages; fi
  if [ "$attempt" -gt 1 ] && [ -w "$apt" ]; then point_apt_at "${mirrors[$((attempt - 2))]}"; fi
  timeout --kill-after=15 "$limit" "$@" && exit 0
  echo "ci-bounded-retry: attempt $attempt of 3 failed or ran past ${limit}s: $*" >&2
done
exit 1
