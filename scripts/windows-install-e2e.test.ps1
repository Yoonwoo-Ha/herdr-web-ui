$ErrorActionPreference = 'Stop'
$previous = 'v1.9.0'
$latest = 'v1.10.0'
function git { "aaa`trefs/tags/$previous"; "bbb`trefs/tags/$latest" }
function herdr {
    switch ($args -join ' ') {
        'status server --json' { '{"running":true}' }
        'plugin list --json' {
            $plugins = @(if ($state.version) { @{ plugin_id = 'devswha.ovis'; plugin_root = $state.root } })
            @{ result = @{ plugins = $plugins } } | ConvertTo-Json -Depth 4 -Compress
        }
        'plugin log list' { }
        default { throw "Unexpected herdr command: $args" }
    }
}
function Start-Sleep { throw "Unexpected wait after installing $($state.version): a compiled Windows release never offers an in-app update" }
function Invoke-RestMethod {
    @'
$state.installs += "$env:OVIS_REF"
if ($env:OVIS_REF) { $state.version = $env:OVIS_REF }
elseif (-not $state.stuck) { $state.version = $latest }
'@
}
function Invoke-WebRequest($Uri, $Method, $Body) {
    switch (([Uri]$Uri).AbsolutePath) {
        '/api/updates' {
            $status = @{ current_version = $state.version.Substring(1); managed = $state.source; phase = 'idle' }
            if ($state.source -and $state.version -eq $previous) {
                $status += @{ latest_version = $latest.Substring(1); latest_revision = 'bbb'; available = $true }
            }
            @{ Content = ($status | ConvertTo-Json -Compress) }
        }
        '/api/updates/install' {
            if (-not $state.source -or $Method -ne 'POST' -or ($Body | ConvertFrom-Json).expected_revision -ne 'bbb') {
                throw 'Only the source updater can install the offered revision'
            }
            $state.version = $latest
        }
        '/api/health' {
            $revision = if ($state.version -eq $latest) { 'bbb' } else { 'aaa' }
            @{ Content = (@{ ok = $true; web_ui = @{ revision = $revision } } | ConvertTo-Json -Compress) }
        }
        # the release before the new screens has its files at the root, the one with them under /next
        '/' { @{ StatusCode = 200; Content = if ($state.version -eq $latest) { '<script type="module" crossorigin src="/next/assets/index-b.js"></script>' } else { '<script src="/assets/index-a.js"></script>' } } }
        '/assets/index-a.js' { if ($state.version -eq $latest) { throw 'The new page has no such script' }; @{ StatusCode = 200 } }
        '/next/assets/index-b.js' { @{ StatusCode = 200 } }
        '/api/session' {
            $state.checked += $state.version
            @{ Content = '{"snapshot":{"version":"0.9.5"}}' }
        }
        default { throw "Unexpected URL: $Uri" }
    }
}

$saved = @{}
foreach ($name in 'PATH', 'OVIS_NO_OPEN', 'OVIS_REF', 'APPDATA', 'LOCALAPPDATA') { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
try {
    $env:APPDATA = $env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) "ovis-e2e-check-$PID"
    foreach ($case in 'compiled', 'source', 'unchanged') {
        $root = if ($case -eq 'source') { 'checkout' } else { 'ovis\plugin' }
        $state = @{ source = $case -eq 'source'; stuck = $case -eq 'unchanged'; root = Join-Path $env:LOCALAPPDATA $root; installs = @(); checked = @() }
        $failure = $null
        try { & (Join-Path $PSScriptRoot 'windows-install-e2e.ps1') -Installer 'https://test.invalid/install.ps1' -Update 6>$null }
        catch { $failure = $_.Exception.Message }
        if ($state.stuck) {
            if ($failure -notlike "*runs 1.9.0, not $latest*") { throw "The e2e accepted a stale release or failed for another reason: $failure" }
        } else {
            if ($failure) { throw $failure }
            if (($state.checked -join ',') -ne "$previous,$latest") { throw "Missing app smoke check ($case): $($state.checked)" }
        }
        $expected = if ($state.source) { $previous } else { "$previous," }
        if (($state.installs -join ',') -ne $expected) { throw "Wrong installer calls ($case): $($state.installs)" }
    }
    Write-Host 'PASS Windows upgrade check reruns the installer for binaries, rejects an unchanged version and keeps the source update path'
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
}
