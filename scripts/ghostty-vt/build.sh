#!/usr/bin/env bash
# Rebuilds packages/ghostty-wasm/ghostty-vt.wasm: libghostty-vt from ghostty (MIT) at a pinned commit, with
# kitty-on-wasm.patch, which turns the Kitty graphics protocol on for wasm32-freestanding (upstream
# leaves it off there: no file medium and no PNG decoder). The patch refuses the file, temporary
# file and shared memory media, which have no meaning in a browser, and links ghostty's bundled
# wuffs PNG decoder, so a PNG a program sends is decoded inside the module.
# screen-generation.patch exposes the selection lifetime at the native switch/reset sites.
# erase-ends-wrap.patch makes an erase from a row's first column (EL 0 there, EL 2, ED 0 there) and a line
# feed onto a row end the soft wrap that led into the row. ED 1 and DECSED 1 end the wrap into the
# next row when they clear the cursor's whole row, matching how xterm joins a pane's lines.
# cursor-hyperlink-page-replace.patch keeps an open OSC 8 hyperlink alive when a cursor move onto
# another page grows or splits that page during style migration (herdr e97c344, herdr#5296):
# upstream frees the link and leaves its id set, so the next endHyperlink traps.
# kitty-metadata-bound.patch bounds Kitty image and placement metadata maps at 4096 entries on wasm
# because linear memory cannot shrink, preventing unbounded metadata growth from tiny images.
# wasm-page-heap.patch replaces BrkAllocator for grown/compacted terminal pages on wasm with an
# exact-size coalescing whole-page heap shared with WasmPagePool so freed grown pages recycle into
# standard 512 KiB pages instead of stranding power-of-two linear memory buckets.
# kitty-direct-reserve.patch reserves the exact payload capacity up front for single-chunk direct
# Kitty transmissions to avoid a duplicate copy in complete().
#
#   ZIG=/path/to/zig-0.17.0/zig scripts/ghostty-vt/build.sh
#
# Expected output sha256 (zig 0.17.0, x86_64-linux):
#   b1d249606c140ab745de3df81b9599b00fcd3a1c6d6b9c845172777ce56b2d1a
set -euo pipefail
GHOSTTY_COMMIT=e95bed63330cc921f3cf2fe3d14e024396b09d43
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
zig="${ZIG:-zig}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$work" init -q ghostty
git -C "$work/ghostty" fetch -q --depth 1 https://github.com/ghostty-org/ghostty "$GHOSTTY_COMMIT"
git -C "$work/ghostty" checkout -q FETCH_HEAD
git -C "$work/ghostty" apply "$here/kitty-on-wasm.patch"
git -C "$work/ghostty" apply "$here/screen-generation.patch"
git -C "$work/ghostty" apply "$here/erase-ends-wrap.patch"
git -C "$work/ghostty" apply "$here/cursor-hyperlink-page-replace.patch"
git -C "$work/ghostty" apply "$here/kitty-metadata-bound.patch"
git -C "$work/ghostty" apply "$here/wasm-page-heap.patch"
git -C "$work/ghostty" apply "$here/kitty-direct-reserve.patch"
(cd "$work/ghostty" && "$zig" build -Demit-lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall --prefix "$work/out")
cp "$work/out/bin/ghostty-vt.wasm" "$repo/packages/ghostty-wasm/ghostty-vt.wasm"
sha256sum "$repo/packages/ghostty-wasm/ghostty-vt.wasm"
