#!/usr/bin/env bash
# Self-hosted jobs use the immutable runner image, never a download fallback.
set -euo pipefail

fail() {
  echo "::error::$* Rebuild scripts/self-hosted-runner/Dockerfile before retrying." >&2
  exit 1
}

[[ "${RUNNER_OS:-}" == Linux && "${RUNNER_ARCH:-}" == X64 ]] ||
  fail "The prepared CI image requires Linux x64."
: "${EXPECTED_BUN_VERSION:?EXPECTED_BUN_VERSION is required}"

# The image's own Bun, or another release it carries under /opt/bun/<version> (BUN_MORE_VERSIONS in
# scripts/self-hosted-runner/Dockerfile), put first on PATH for the job's later steps
if [[ "$(bun --version)" != "$EXPECTED_BUN_VERSION" ]]; then
  more="${CI_MORE_BUN_DIR:-/opt/bun}/$EXPECTED_BUN_VERSION"
  [[ -x "$more/bun" && "$("$more/bun" --version)" == "$EXPECTED_BUN_VERSION" ]] ||
    fail "The runner image must provide Bun $EXPECTED_BUN_VERSION."
  echo "$more" >> "${GITHUB_PATH:?GITHUB_PATH is required}"
  echo "Using Bun $EXPECTED_BUN_VERSION from $more"
fi

if [[ "${NEED_NODE:-false}" == true ]]; then
  [[ "$(node --version)" == v22.* ]] ||
    fail "The runner image must provide Node 22."
fi

if [[ "${NEED_HERDR:-false}" == true ]]; then
  herdr_path="$(command -v herdr)" || fail "The runner image must provide herdr 0.9.3."
  echo "18a8dc65f1c2fa485884344356dea1cfd911c6f06cf46fa78e193f4087f4dba7  $herdr_path" |
    sha256sum --check --status || fail "The runner image must provide the checksum-pinned herdr 0.9.3."
fi

# RUST_VERSION in scripts/self-hosted-runner/Dockerfile
EXPECTED_RUST_VERSION=1.100.0
if [[ "${NEED_RUST:-false}" == true ]]; then
  rust_version="$(rustc --version 2>/dev/null)" || fail "The runner image must provide Rust $EXPECTED_RUST_VERSION."
  [[ "$rust_version" == "rustc $EXPECTED_RUST_VERSION "* ]] && cargo --version >/dev/null 2>&1 ||
    fail "The runner image must provide Rust $EXPECTED_RUST_VERSION, not ${rust_version#rustc }."
  cargo fmt --version >/dev/null 2>&1 && cargo clippy --version >/dev/null 2>&1 ||
    fail "The runner image's Rust $EXPECTED_RUST_VERSION must include rustfmt and clippy: rebuild it (run.sh --build)."
fi

echo "Using verified tools from the self-hosted runner image"
