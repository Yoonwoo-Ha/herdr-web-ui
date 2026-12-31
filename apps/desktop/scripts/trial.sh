#!/bin/bash
# Installs what `build.ts dist` left in dist/ and tries it as its user does (e2e.ts): somebody new sets Ovis up and takes it
# off again, somebody with the app of 0.5 goes on in this one, which that has fetched itself, and this one takes a newer one of
# itself. Only for a machine that is made for it (desktop-check.yml), and for a build that looks for updates (OVIS_UPDATE_FEED).
#
#   usage: trial.sh <x64|arm64>
set -euo pipefail
cpu=${1:?usage: trial.sh <x64|arm64>}
cd "$(dirname "$0")/.."
# the last release with an Ovis inside the app
former=https://github.com/ovis-sh/ovis/releases/download/v0.5.19
temp=$(mktemp -d)
tries() { bun scripts/e2e.ts "$@"; }
fetch() { curl -fsSL --retry 3 -o "$2" "$former/$1"; }
# A Mac puts only what the same hand has signed in the place of an app. Where nobody has signed this build, as in a pull request,
# it and the former app get a hand that is made up for this machine, and `offered` is this build so.
made_up_hand() {
  local keys=$temp/hand.keychain-db built=dist/Ovis-mac-$cpu.zip
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Ovis trial" -addext keyUsage=critical,digitalSignature -addext extendedKeyUsage=critical,codeSigning -keyout "$temp/hand.key" -out "$temp/hand.pem" 2> /dev/null
  /usr/bin/openssl pkcs12 -export -inkey "$temp/hand.key" -in "$temp/hand.pem" -out "$temp/hand.p12" -passout pass:trial
  security create-keychain -p trial "$keys"
  security set-keychain-settings "$keys"
  security unlock-keychain -p trial "$keys"
  security import "$temp/hand.p12" -k "$keys" -P trial -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k trial "$keys" > /dev/null
  security list-keychains -d user -s "$keys" login.keychain-db
  # by its number, as nobody trusts it, and by its name codesign finds only one that somebody does
  codesign --force --deep --sign "$(security find-identity -p codesigning "$keys" | sed -n 's/^ *1) \([0-9A-F]*\) .*/\1/p' | head -1)" "$temp/former/Ovis.app" "$temp/app/Ovis.app"
  mkdir "$temp/offered"
  offered=$temp/offered/Ovis-mac-$cpu.zip
  ditto -c -k --keepParent "$temp/app/Ovis.app" "$offered"
  sum() { /usr/bin/openssl dgst -sha512 -binary "$1" | /usr/bin/openssl base64 -A; }
  sed -e "s|$(sum "$built")|$(sum "$offered")|" -e "s|size: $(stat -f %z "$built")|size: $(stat -f %z "$offered")|" dist/latest-mac.yml > "$temp/offered/latest-mac.yml"
}
case "$(uname -s)" in
Linux)
  sudo apt-get update -qq
  # an AppImage mounts itself, as on a desktop: that of 0.5 by the older one of the two
  sudo apt-get install -y -qq xvfb fuse3 libfuse2t64 "./dist/Ovis-linux-$cpu.deb"
  # the systemd of this user, which a sign-in at a desktop has
  sudo loginctl enable-linger "$USER"
  XDG_RUNTIME_DIR="/run/user/$(id -u)"
  export XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  tries first /opt/Ovis/ovis
  sudo apt-get remove -y -qq ovis-desktop
  tries gone
  fetch "Ovis-linux-$cpu.AppImage" "$temp/Ovis.AppImage"
  chmod +x "$temp/Ovis.AppImage"
  # the app that another one starts goes on without that one, and needs the screen for as long
  xvfb-run -a bun scripts/e2e.ts moves "$temp/Ovis.AppImage" "dist/Ovis-linux-$cpu.AppImage"
  xvfb-run -a bun scripts/e2e.ts updates "$temp/Ovis.AppImage" "dist/Ovis-linux-$cpu.AppImage"
  ;;
Darwin)
  ditto -x -k "dist/Ovis-mac-$cpu.zip" "$temp/app"
  # Apple's processors run no program whose signature its own bytes do not match, and GitHub's machines do not look
  codesign --verify --deep --strict "$temp/app/Ovis.app"
  tries first "$temp/app/Ovis.app/Contents/MacOS/Ovis"
  # as the app does from its menu
  "$HOME/.local/share/ovis/bin/ovis-server" setup remove
  tries gone
  fetch "Ovis-mac-$cpu.zip" "$temp/former.zip"
  ditto -x -k "$temp/former.zip" "$temp/former"
  offered=dist/Ovis-mac-$cpu.zip
  case "$(codesign -dv "$temp/app/Ovis.app" 2>&1)" in *"TeamIdentifier=not set"*) made_up_hand ;; esac
  tries moves "$temp/former/Ovis.app/Contents/MacOS/Ovis" "$offered"
  tries updates "$temp/former/Ovis.app/Contents/MacOS/Ovis" "$offered"
  ;;
*)
  home="$(cygpath "$LOCALAPPDATA")/Programs/ovis-desktop"
  app="$(cygpath -w "$home/Ovis.exe")"
  # `//S` arrives as /S: Git's bash would make a path of that
  ./dist/Ovis-win-x64.exe //S
  tries first "$app"
  "$home/Uninstall Ovis.exe" //S
  tries gone
  fetch Ovis-win-x64.exe "$temp/former.exe"
  "$temp/former.exe" //S
  tries moves "$app" dist/Ovis-win-x64.exe
  tries updates "$app" dist/Ovis-win-x64.exe
  ;;
esac
