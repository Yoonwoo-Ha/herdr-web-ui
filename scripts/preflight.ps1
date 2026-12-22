$ErrorActionPreference = 'Stop'
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    throw "Ovis needs Bun, and 'bun' is not on the PATH. Install it from https://bun.sh, then retry from a terminal where 'bun --version' works."
}
# its version against package.json's engines.bun
$refusal = & bun (Join-Path $PSScriptRoot 'bun-floor.ts')
if ($LASTEXITCODE -ne 0) { throw "$refusal" }
# Windows uses herdr's screen mirror, so no Node terminal sidecar is needed.
