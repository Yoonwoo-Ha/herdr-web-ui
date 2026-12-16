#!/bin/bash

[ "$1" = remove ] || exit 0

# Run as the user. Stops the core of the hc session the app recorded as its own (<userData>/hc-session, written at
# each launch; packages/hc/app-session.ts), with the terminals in it, and nothing else (README.md "Removing the app").
# No record, an unusable one, one with no address, or the shared `default` session: nothing. A socket named in hc's
# config: nothing, as the address then no longer tells the session. Otherwise hc is asked only while a process listens
# on exactly the address the app recorded its core at (under the launch's own runtime folder too)
# and every process holding that listener serves the session there by its own environment (HC_SESSION, and HC_SOCKET
# or the socket hc derives from it, as core-socket.ts sessionSocket does: app-session.test.ts runs session_socket
# against the TypeScript). The stop goes over the same connection that proved its peer was one of those holders.
HAND="To stop it yourself: check which core listens on that session's socket, then run hc server stop with HC_SOCKET set to it."

# the record in hc-session $1, as app-session.ts readAppRecord reads it: the session on its first line, then the
# endpoint the app's core listened at where the record names one (an absolute socket path, or a pipe); nothing for a
# file that is no record
app_record() {
  local text session endpoint=""
  [ -f "$1" ] || return 0
  [ "$(wc -c < "$1")" -le 8192 ] 2>/dev/null || return 0
  # a NUL byte, which the shell would drop, makes it no record at all
  [ "$(wc -c < "$1")" -eq "$(tr -d '\000' < "$1" | wc -c)" ] 2>/dev/null || return 0
  text="$(cat -- "$1" 2>/dev/null)" || return 0
  session="${text%%$'\n'*}"
  if [ "$session" != "$text" ]; then
    endpoint="${text#*$'\n'}"
    case "$endpoint" in '' | *$'\n'*) return 0 ;; esac
    [ "${#endpoint}" -le 4096 ] || return 0
    case "$endpoint" in /* | '\\.\pipe\'*) ;; *) return 0 ;; esac
  fi
  case "$session" in '' | . | .. | *[!A-Za-z0-9_.-]*) return 0 ;; esac
  [ "${#session}" -le 64 ] || return 0
  printf '%s\n%s\n' "$session" "$endpoint"
}

app_session() {
  app_record "$1" | sed -n 1p
}

app_endpoint() {
  app_record "$1" | sed -n 2p
}

# the hc the app's next start of its core runs, as packages/hc/app-hc.ts selectedHc finds it: the set bin/hc-current
# names, else the copy in bin from before sets; nothing when neither is there
app_hc() {
  local bin="$1/bin" name
  if [ -f "$bin/hc-current" ] && [ ! -L "$bin/hc-current" ] && [ "$(wc -c < "$bin/hc-current")" -le 128 ] 2>/dev/null; then
    # only a name the app gives a set, and only a set and hc that are no links
    name="$(head -c 128 -- "$bin/hc-current" 2>/dev/null)"
    if [[ $name =~ ^hc-([0-9]+\.[0-9]+\.[0-9]+|unknown)-[0-9a-f]{8}$ ]] && [ -d "$bin/$name" ] && [ ! -L "$bin/$name" ] && [ -f "$bin/$name/herdr-core" ] && [ ! -L "$bin/$name/herdr-core" ]; then
      printf '%s\n' "$bin/$name/herdr-core"
      return 0
    fi
  fi
  [ -f "$bin/herdr-core" ] && [ ! -L "$bin/herdr-core" ] && printf '%s\n' "$bin/herdr-core"
  return 0
}

# the folder's trailing slashes dropped, as path.join leaves them
session_socket() {
  local session="$1" run="${XDG_RUNTIME_DIR:-}" dir
  [ -n "$run" ] || [ ! -d "/run/user/$(id -u)" ] || run="/run/user/$(id -u)"
  dir="${run:-${XDG_STATE_HOME:-$HOME/.local/state}}"
  while [ "$dir" != "${dir%/}" ]; do dir="${dir%/}"; done
  if [ -n "$run" ]; then printf '%s\n' "$dir/herdr-core/$session.sock"; else printf '%s\n' "$dir/herdr-core/$session/$session.sock"; fi
}

# whether hc's config at $1 may name a socket. It names none for certain only when it is not there, or when it passes
# line by line until its first table: each line blank, a comment, or `<bare key other than socket> = <scalar>`, the
# scalar whole on that line (a basic string with no unescaped quote, a literal string, a number, true or false) and
# maybe a comment after it. Any other line (an array, an inline table, a multiline string, a quoted or dotted key, a
# value going on to the next line, anything else) counts as naming a socket, as does a file that cannot be read; a
# table counts only once every line before it passed. stop-ovis-core.ps1's $plain is the same pattern.
config_names_socket() {
  local plain='^[[:space:]]*([A-Za-z0-9_-]+)[[:space:]]*=[[:space:]]*("([^"\\]|\\.)*"|'"'"'[^'"'"']*'"'"'|[+-]?[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9][0-9_]*)?|true|false)[[:space:]]*(#.*)?$'
  [ -e "$1" ] || return 1
  [ -f "$1" ] && [ -r "$1" ] || return 0
  PLAIN="$plain" awk '
    /^[[:space:]]*(#.*)?$/ { next }
    /^[[:space:]]*\[/ { exit }
    $0 ~ ENVIRON["PLAIN"] {
      match($0, /^[[:space:]]*[A-Za-z0-9_-]+/); key = substr($0, RSTART, RLENGTH); gsub(/[[:space:]]/, "", key)
      if (key == "socket") { maybe = 1; exit }
      next
    }
    { maybe = 1; exit }
    END { exit maybe }
  ' "$1" 2>/dev/null
  [ $? != 0 ]
}

# the inodes of the listening sockets bound at exactly $1, from /proc/net/unix: Num: RefCount Protocol Flags Type St
# Inode Path, the path being the rest of the line, spaces and all; Flags 00010000 is a listening socket
listening_inodes() {
  # the path through the environment: awk reads escapes such as \t in a -v value, never in ENVIRON
  LISTENING_PATH="$1" awk 'NR > 1 && match($0, /^ *[0-9A-Fa-f]+: [0-9A-Fa-f]+ [0-9A-Fa-f]+ [0-9A-Fa-f]+ [0-9A-Fa-f]+ [0-9A-Fa-f]+ +[0-9]+ /) {
    split(substr($0, 1, RLENGTH), field, " ")
    if (field[4] == "00010000" && substr($0, RLENGTH + 1) == ENVIRON["LISTENING_PATH"]) print field[7]
  }' /proc/net/unix
}

# the processes holding socket inode $1 open
socket_holders() {
  find /proc/[0-9]*/fd -lname "socket:\[$1\]" 2>/dev/null | cut -d/ -f3 | sort -u
}

# whether process $1 serves session $2 at socket $3 by its own environment, as hc works it out: HC_SESSION names the
# session, and HC_SOCKET is $3, or, without one, its hc config names no socket and its session's own socket is $3
peer_serves() {
  local pid="$1" session="$2" socket="$3" line peer_session="" peer_socket="" run="" state="" config="" home=""
  [ -r "/proc/$pid/environ" ] || return 1
  # one NUL-ended entry at a time: a line break inside a value stays part of that value
  while IFS= read -r -d '' line; do
    case "${line%%=*}" in
      HC_SESSION) peer_session="$(printf '%s' "${line#*=}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')" ;;
      HC_SOCKET) peer_socket="${line#*=}" ;;
      XDG_RUNTIME_DIR) run="${line#*=}" ;;
      XDG_STATE_HOME) state="${line#*=}" ;;
      XDG_CONFIG_HOME) config="${line#*=}" ;;
      HOME) home="${line#*=}" ;;
    esac
  done < "/proc/$pid/environ"
  [ "$peer_session" = "$session" ] || return 1
  if [ -n "$peer_socket" ]; then
    [ "$peer_socket" = "$socket" ]
    return
  fi
  [ -n "$home" ] || return 1
  ! config_names_socket "${config:-$home/.config}/herdr-core/config.toml" || return 1
  [ "$(XDG_RUNTIME_DIR="$run" XDG_STATE_HOME="$state" HOME="$home" session_socket "$session")" = "$socket" ]
}

# hc server stop opens a new connection by name. Keep the checked connection instead, even if the address
# is rebound during the exchange. Both calls fit hc's plain line protocol (scripts/hc-schema.json).
stop_connected() {
  python3 -I - "$1" "$2" "$(declare -f config_names_socket session_socket peer_serves)" <<'PY'
import json, os, socket, struct, subprocess, sys

inode, holders, checks = sys.argv[1:]
address = os.environ["HC_SOCKET"]

def holds_listener(pid):
    for fd in os.scandir(f"/proc/{pid}/fd"):
        try:
            if os.readlink(fd.path) == f"socket:[{inode}]":
                return True
        except FileNotFoundError:
            continue
    return False

def call(peer, stream, number, method, params):
    request = {"jsonrpc": "2.0", "id": number, "method": method, "params": params}
    peer.sendall(json.dumps(request).encode() + b"\n")
    line = stream.readline(1048577)
    if not line.endswith(b"\n"):
        sys.exit(1)
    message = json.loads(line)
    if type(message.get("id")) is not int or message["id"] != number or message.get("error") is not None:
        sys.exit(1)
    return message["result"]

with socket.socket(socket.AF_UNIX) as peer:
    peer.settimeout(4)
    peer.connect(address)
    pid, uid, _ = struct.unpack("iII", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != os.getuid() or str(pid) not in holders.split():
        sys.exit(1)
    if peer.getpeername() != address or not holds_listener(pid):
        sys.exit(1)
    subprocess.run(["/bin/bash", "-c", checks + '\npeer_serves "$1" "$HC_SESSION" "$HC_SOCKET"', "peer", str(pid)], check=True)

    with peer.makefile("rb") as stream:
        hello = call(peer, stream, 0, "hello", {"generation": 1})
        methods = hello.get("methods")
        if type(hello.get("generation")) is not int or hello["generation"] != 1 or hello.get("framed", False) is not False:
            sys.exit(1)
        if not isinstance(methods, list) or "server.stop" not in methods:
            sys.exit(1)
        stopped = call(peer, stream, 1, "server.stop", {})["stopped"]
        if type(stopped) is not bool:
            sys.exit(1)
        print("stopped" if stopped else "ended")
PY
}

stop_app_core() {
  local user="$1" data="$2" hc record session endpoint socket inodes holders pid out code
  # read once: the session and the address come from the same record, whatever the app writes meanwhile
  record="$(app_record "$data/hc-session")"
  session="$(printf '%s\n' "$record" | sed -n 1p)"
  endpoint="$(printf '%s\n' "$record" | sed -n 2p)"
  if [ -z "$session" ]; then
    echo "Ovis: this install records no hc session of its own ($data/hc-session), so nothing was stopped automatically for $user. If the app's core still runs, stop it yourself: find the address it listens at (the app's default session is ovis), then run hc server stop with HC_SOCKET set to that address. That also ends its terminals."
    return 0
  fi
  if [ "$session" = default ]; then
    echo "Ovis: this install runs on the shared default hc session, which is not the app's to stop, so no herdr-core server is stopped for $user."
    return 0
  fi
  if config_names_socket "$HOME/.config/herdr-core/config.toml"; then
    echo "Ovis: hc's config names a socket of its own, so the address no longer tells the session: the herdr-core server of session $session for $user is not stopped. $HAND"
    return 0
  fi
  # the app recorded where its core listened (under its launch's own runtime folder too): only a core there is looked
  # at, and only one whose every holder serves the session at that very address by its own environment (peer_serves)
  case "$endpoint" in
    /*) socket="$endpoint" ;;
    *)
      echo "Ovis: this install recorded no address for session $session, so no herdr-core server is stopped for $user. $HAND"
      return 0
      ;;
  esac
  if [ "$(readlink -f -- "$socket" 2>/dev/null)" != "$socket" ]; then
    echo "Ovis: the address this install recorded for session $session ($socket) goes through a link, so it may lead to another core now; no herdr-core server is stopped for $user. $HAND"
    return 0
  fi
  if ! inodes="$(listening_inodes "$socket" 2>/dev/null)"; then
    echo "Ovis: could not read the list of listening sockets, so the herdr-core server of session $session for $user is not stopped. $HAND"
    return 0
  fi
  if [ -z "$inodes" ]; then
    echo "Ovis: no herdr-core server listens on session $session for $user, so none is stopped. Cores on other sessions keep running."
    return 0
  fi
  if [ "$(printf '%s\n' "$inodes" | grep -c .)" -gt 1 ]; then
    echo "Ovis: more than one listener is bound at $socket, so the herdr-core server of session $session for $user is not stopped. $HAND"
    return 0
  fi
  holders="$(socket_holders "$inodes")"
  if [ -z "$holders" ]; then
    echo "Ovis: could not tell which process listens on session $session for $user, so nothing is stopped. $HAND"
    return 0
  fi
  for pid in $holders; do
    if ! peer_serves "$pid" "$session" "$socket"; then
      echo "Ovis: the server listening at $socket does not serve session $session by its own settings, so nothing is stopped for $user."
      return 0
    fi
  done
  hc="$(app_hc "$data")"
  if [ -z "$hc" ] || [ ! -x "$hc" ]; then
    echo "Ovis: this install has no copy of hc, so the herdr-core server of session $session for $user is not stopped. $HAND"
    return 0
  fi
  out="$(HC_SOCKET="$socket" HC_SESSION="$session" stop_connected "$inodes" "$holders" 2>/dev/null)"
  code=$?
  case "$code:$out" in
    0:stopped) echo "Ovis: the herdr-core server of session $session for $user is stopped, with the terminals in it. Cores on other sessions keep running." ;;
    0:ended) echo "Ovis: the herdr-core server of session $session for $user had already ended; nothing was stopped." ;;
    127:*) echo "Ovis: Python 3 is not available to check the connected core, so nothing is stopped for $user. $HAND" ;;
    *) echo "Ovis: could not stop the herdr-core server of session $session for $user (exit code $code); it may still run. $HAND" ;;
  esac
}

wanted="${PKEXEC_UID:-${SUDO_UID:-}}"
case "$wanted" in '' | *[!0-9]*) exit 0 ;; esac
entry="$(getent passwd "$wanted")" || exit 0
# the account's own numbers, not the variable's spelling (00 is root too): never root
user="$(printf '%s' "$entry" | cut -d: -f1)"
uid="$(printf '%s' "$entry" | cut -d: -f3)"
home="$(printf '%s' "$entry" | cut -d: -f6)"
[ "$uid" != 0 ] || exit 0
data="$home/.config/Ovis"
[ -n "$user" ] || exit 0
if [ ! -d "$data" ]; then
  echo "Ovis: this install has no data folder for $user ($data), so nothing was stopped automatically. If the app's core still runs, stop it yourself: find the address it listens at (the app's default session is ovis), then run hc server stop with HC_SOCKET set to that address. That also ends its terminals."
  exit 0
fi

runtime="/run/user/$uid"
[ -d "$runtime" ] || runtime=""
if ! command -v runuser >/dev/null 2>&1; then
  echo "Ovis: runuser is unavailable, so nothing is stopped for $user. $HAND"
  exit 0
fi
timeout 20 runuser -u "$user" -- env -i HOME="$home" USER="$user" LOGNAME="$user" PATH=/usr/local/bin:/usr/bin:/bin \
  ${runtime:+XDG_RUNTIME_DIR="$runtime"} HAND="$HAND" /bin/bash -c "$(declare -f app_record app_session app_endpoint app_hc session_socket config_names_socket listening_inodes socket_holders peer_serves stop_connected stop_app_core); stop_app_core \"\$@\"" \
  stop_app_core "$user" "$data" \
  || echo "Ovis: could not check the herdr-core server of this install for $user; it may still run. $HAND"
exit 0
