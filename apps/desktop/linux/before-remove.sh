#!/bin/bash
# Where the package is removed, and not for a newer one, the Ovis that the app set up for somebody goes too. That Ovis does
# it itself, as whoever it belongs to and never as root (apps/cli/setup/remove.ts): settings, account and terminals stay.
[ "$1" = remove ] || exit 0
while IFS=: read -r user _ uid _ _ home _; do
  server="$home/.local/share/ovis/bin/ovis-server"
  { [ "$uid" -ge 1000 ] && [ -f "$home/.local/share/ovis/by-app" ] && [ -x "$server" ]; } 2>/dev/null || continue
  runuser -u "$user" -- env HOME="$home" XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" timeout 60 "$server" setup remove \
    || echo "Ovis: the one of $user was not removed. As $user, run: $server setup remove" >&2
done < <(getent passwd)
exit 0
