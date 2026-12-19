$ErrorActionPreference = 'Stop'
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    throw "Ovis needs Bun 1.5 or newer. Install it from https://bun.sh, then retry from a terminal where 'bun --version' works."
}
$bunVersion = (& bun --version) -replace '-.*$', ''
if ($LASTEXITCODE -ne 0 -or [version]$bunVersion -lt [version]'1.5.0') {
    throw "Ovis needs Bun 1.5 or newer; this is $bunVersion. Update Bun and run this again."
}
# Windows uses herdr's screen mirror, so no Node terminal sidecar is needed.
