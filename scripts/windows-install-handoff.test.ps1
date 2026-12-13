$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '..\install.ps1'
$scratch = Join-Path ([IO.Path]::GetTempPath()) "ovis-install-handoff-$PID"
$variables = 'OS', 'PROCESSOR_ARCHITECTURE', 'CI', 'PATH', 'USERPROFILE', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
    'XDG_STATE_HOME', 'OVIS_REF', 'OVIS_RUNTIME', 'OVIS_HC_BIN', 'OVIS_ADD', 'OVIS_ADD_ACCOUNT',
    'OVIS_FROM_SOURCE', 'OVIS_RELEASES_URL', 'OVIS_STATE_DIR', 'OVIS_UPDATE_CHANNEL',
    'HERDR_PLUGIN_CONFIG_DIR', 'HERDR_PLUGIN_STATE_DIR'
$saved = @{}
foreach ($name in $variables) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }

function herdr {
    $global:LASTEXITCODE = 0
    switch ($args -join ' ') {
        '--version' { 'herdr 0.9.3' }
        'plugin list --json' {
            @{ result = @{ plugins = @(if ($state.plugin) { @{ plugin_id = 'devswha.ovis'; plugin_root = $state.plugin } }) } } |
                ConvertTo-Json -Depth 4 -Compress
        }
        'plugin config-dir devswha.ovis' { $config }
        'plugin uninstall devswha.ovis' { $state.plugin = $null }
        'status server --json' { '{"running":true}' }
        { $_ -eq "plugin link $compiledRoot" } { $state.plugin = $compiledRoot }
        'plugin action invoke devswha.ovis.start-windows' {
            $state.startAttempted = $true
            if ($state.plugin -eq $compiledRoot) { $state.old = $true; return }
            if ($case -eq 'wrong birth') {
                $state.births[4303] = [DateTime]::UtcNow
                (Get-Item (Join-Path $pluginState 'server.pid')).LastWriteTimeUtc = $state.births[4303]
            }
            if (-not $state.old -and -not $state.foreign) {
                $state.new = $true
                Write-ServerRecord $pluginState 4202 ([DateTime]::UtcNow)
            }
        }
        'plugin install ovis-sh/ovis --ref beta/v0.5.14-beta.8 --yes' {
            $state.buildSawOld = $state.old
            if ($state.failBuild) { $global:LASTEXITCODE = 1; return }
            $state.plugin = $sourceRoot
        }
        default { throw "Unexpected herdr command: $args" }
    }
}
function bun {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq '--version') { return '1.4.4' }
    if ($args[-1] -eq 'stop' -and $env:HERDR_PLUGIN_STATE_DIR -eq $pluginState -and $state.new) {
        $state.new = $false
        $state.births.Remove(4202)
        Remove-Item -LiteralPath (Join-Path $pluginState 'server.pid')
        return
    }
    if ($args[-1] -ne 'status') { throw "Unexpected Bun command: $args" }
    if ($state.old) { 'running http://127.0.0.1:7317 (pid 4101)' }
    elseif ($state.new -and -not $state.unhealthy) { 'running http://127.0.0.1:7317 (pid 4202)' }
    elseif ($state.foreign) {
        $recorded = Get-Content -LiteralPath (Join-Path $pluginState 'server.pid') -ErrorAction SilentlyContinue
        if ($recorded) { "running http://127.0.0.1:7317 (pid $recorded)" }
        else { 'running http://127.0.0.1:7317' }
    }
}
function Invoke-OldOvis {
    $global:LASTEXITCODE = 0
    switch ($args -join ' ') {
        'plugin stop' {
            if ($state.refuseStop) { $global:LASTEXITCODE = 1 }
            elseif ($env:HERDR_PLUGIN_STATE_DIR -eq $oldState) {
                $state.old = $false
                $state.births.Remove(4101)
                if ($oldState -ne $pluginState) { Remove-Item -LiteralPath (Join-Path $oldState 'server.pid') -ErrorAction SilentlyContinue }
            }
        }
        'plugin status' { if ($state.old) { 'running http://127.0.0.1:7317 (pid 4101)' } }
        default { throw "Unexpected compiled Ovis command: $args" }
    }
}
function Write-ServerRecord($Dir, [int]$ProcessId, [DateTime]$Birth) {
    $state.births[$ProcessId] = $Birth
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    Set-Content -LiteralPath (Join-Path $Dir 'server.pid') -Value $ProcessId
    @{ pid = $ProcessId; birth = @{ platform = 'win32'; value = ([DateTimeOffset]$Birth).ToUnixTimeMilliseconds() } } |
        ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $Dir 'server.owner')
}
# 'cim hour off': the handle gives the time the start recorded (StartTime) and CIM one an hour off, as for a process
# started in the hour repeated as daylight saving time ends; elsewhere only CIM answers, as for an older record
function Get-Process {
    param([int]$Id)
    if ($state.births.ContainsKey($Id)) { if ($state.cimHourOff) { @{ Id = $Id; StartTime = $state.births[$Id] } } else { @{ Id = $Id } } }
}
function Get-CimInstance {
    param($Class, $Filter)
    if ($Filter -match '^ProcessId=(\d+)$') {
        $birth = $state.births[[int]$Matches[1]]
        if ($birth) { return @{ CreationDate = $(if ($state.cimHourOff) { $birth.AddHours(1) } else { $birth }) } }
    }
    if ($Filter -eq 'SessionId <> 0') { @{ Name = 'explorer.exe'; SessionId = 1 } }
}
function Invoke-CimMethod { @{ Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value } }
function New-ScheduledTaskAction { @{} }
function New-ScheduledTaskPrincipal { @{} }
function New-ScheduledTaskSettingsSet { @{} }
function Register-ScheduledTask {}
function Start-ScheduledTask { Restart-TestCore }
function Unregister-ScheduledTask {}
function Restart-TestCore {
    if ($state.new) { throw 'The failed replacement still owns the port' }
    $state.old = $true
    $global:LASTEXITCODE = 0
    Write-ServerRecord $oldState 4101 ([DateTime]::UtcNow)
}
function git {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq '-C' -and $args[-1] -eq 'HEAD') { return $sourceRevision }
    if ($args[0] -eq 'ls-remote') { throw 'The plain installer tried to select a stable release over the beta plugin' }
    throw "Unexpected git command: $args"
}
function Invoke-WebRequest {
    if ("$($args[-1])" -like 'https://raw.githubusercontent.com/ovis-sh/ovis/*/herdr-plugin.toml') {
        return @{ Content = 'id = "devswha.ovis"' }
    }
    throw "Unexpected download: $args"
}
function Get-ItemProperty {
    param($Path, $Name)
    $value = if ($Name -eq 'Ovis on herdr-core') { $state.signIn } elseif ($Name -eq 'Ovis') { $state.pluginSignIn }
    if ($value) { [pscustomobject]@{ $Name = $value } }
}
function Remove-ItemProperty {
    param($Path, $Name)
    if ($Name -eq 'Ovis on herdr-core') { $state.signIn = $null }
    if ($Name -eq 'Ovis') { $state.pluginSignIn = $null }
}
function Start-Sleep { param($Seconds) }

try {
    foreach ($name in $variables) { [Environment]::SetEnvironmentVariable($name, $null) }
    $env:OS = 'Windows_NT'; $env:PROCESSOR_ARCHITECTURE = 'AMD64'; $env:CI = '1'
    $env:PATH = $scratch
    $env:USERPROFILE = Join-Path $scratch 'profile'
    $env:LOCALAPPDATA = Join-Path $scratch 'local'
    $env:XDG_STATE_HOME = Join-Path $scratch 'state'
    $pluginState = Join-Path $env:XDG_STATE_HOME 'herdr\plugins\devswha.ovis'
    $homeDir = Join-Path $env:LOCALAPPDATA 'ovis'
    $config = Join-Path $scratch 'plugin config'
    $sourceRoot = Join-Path $scratch 'source plugin'
    $compiledRoot = Join-Path $homeDir 'plugin'
    $exe = Join-Path $homeDir 'bin\ovis-server.exe'
    $marker = Join-Path $homeDir 'runtime'
    $appState = Join-Path $env:USERPROFILE '.config\ovis'
    New-Item -ItemType Directory -Force -Path $compiledRoot, (Split-Path $exe), $config, (Join-Path $sourceRoot 'scripts'), $appState | Out-Null
    Set-Content -LiteralPath (Join-Path $sourceRoot 'scripts\plugin.ps1') -Value ''
    Set-Content -LiteralPath $exe -Value ''
    Set-Alias -Name $exe -Value Invoke-OldOvis
    Set-Alias -Name "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Value Restart-TestCore
    $hc = Join-Path $scratch 'hc.exe'
    if ([Environment]::OSVersion.Platform -eq 'Win32NT') {
        Add-Type -OutputType ConsoleApplication -OutputAssembly $hc -TypeDefinition @'
public static class HandoffTestCore {
    public static void Main() { System.Console.WriteLine("hc 0.1.21"); }
}
'@
    } else {
        Set-Content -LiteralPath $hc -Value "#!/bin/sh`nprintf 'hc 0.1.21\n'"
        & /bin/chmod +x $hc
    }
    $env:OVIS_HC_BIN = $hc

    $releaseManifest = Join-Path (Split-Path $exe) 'ovis-server.json'
    $releases = Join-Path $scratch 'releases'
    New-Item -ItemType Directory -Path (Join-Path $releases 'v0.5.13') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $releases 'v0.5.13\ovis-server.json') -Value '{"schema":1,"version":"0.5.13"}'
    $betaBuild = Join-Path $sourceRoot 'dist\build.json'
    New-Item -ItemType Directory -Path (Split-Path $betaBuild) | Out-Null
    $sourceRevision = '1' * 40
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $updateKey = ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes("${sourceRoot}:7400")))).Replace('-', '').ToLowerInvariant().Substring(0, 16) }
    finally { $hash.Dispose() }
    $updates = Join-Path $appState "updates\$updateKey"
    $active = Join-Path $updates 'release-active'
    $shim = Join-Path $homeDir 'cmd\ovis.cmd'
    $standaloneShim = @'
@echo off
setlocal
set "HERDR_PLUGIN_CONFIG_DIR=%USERPROFILE%\.config\ovis"
set "HERDR_PLUGIN_STATE_DIR=%USERPROFILE%\.local\state\ovis"
"%~dp0..\bin\ovis-server.exe" plugin %*
'@
    $failures = @(foreach ($case in 'compiled plugin', 'standalone core', 'custom shim', 'foreign listener', 'stale record', 'wrong birth',
        'refused stop', 'build fails', 'compiled build fails', 'start fails', 'unhealthy start', 'beta channel', 'beta build', 'active beta', 'inactive beta',
        'plugin no service', 'core no service', 'shell stable', 'shell beta', 'newer compiled release', 'cim hour off') {
        Remove-Item -LiteralPath $marker, $releaseManifest, $betaBuild, (Join-Path $appState 'update-channel'),
            (Join-Path $config 'env'), (Join-Path $pluginState 'server.pid'), (Join-Path $updates 'current.json'), $shim -Force -ErrorAction SilentlyContinue
        $state = @{ old = $true; new = $false; foreign = $case -in 'foreign listener', 'stale record', 'wrong birth', 'start fails'
            refuseStop = $case -eq 'refused stop'; failBuild = $case -in 'build fails', 'compiled build fails'; unhealthy = $case -eq 'unhealthy start'
            plugin = $compiledRoot; births = @{}; cimHourOff = $case -eq 'cim hour off' }
        $oldState = $pluginState
        $env:OVIS_RUNTIME = 'herdr'
        $env:OVIS_REF = 'beta/v0.5.14-beta.8'
        $env:OVIS_RELEASES_URL = $env:OVIS_UPDATE_CHANNEL = $null
        $noService = $case -in 'plugin no service', 'core no service'
        if ($case -in 'standalone core', 'custom shim', 'build fails', 'start fails', 'unhealthy start', 'stale record', 'wrong birth', 'core no service') {
            $state.plugin = $null
            $state.signIn = '"C:\Windows\powershell.exe" -File "C:\test\ovis\start-ovis.ps1"'
            $oldState = Join-Path $env:USERPROFILE '.local\state\ovis'
            Set-Content -LiteralPath $marker -Value 'herdr-core'
            Write-ServerRecord $oldState 4101 ([DateTime]::UtcNow.AddHours(-1))
            New-Item -ItemType Directory -Force -Path (Split-Path $shim) | Out-Null
            Set-Content -LiteralPath $shim -Value $(if ($case -eq 'custom shim') { '@echo off & echo custom' } else { $standaloneShim })
        }
        if ($case -in 'stale record', 'wrong birth') {
            $oldBirth = [DateTime]::UtcNow.AddHours(-1)
            Write-ServerRecord $pluginState 4303 $oldBirth
            if ($case -eq 'stale record') {
                (Get-Item (Join-Path $pluginState 'server.pid')).LastWriteTimeUtc = $oldBirth
                (Get-Item (Join-Path $pluginState 'server.owner')).LastWriteTimeUtc = $oldBirth
            }
        }
        if ($case -in 'beta channel', 'beta build', 'active beta', 'inactive beta', 'plugin no service', 'shell stable', 'shell beta') {
            $state.plugin = $sourceRoot
            $env:OVIS_RUNTIME = $env:OVIS_REF = $null
            Set-Content -LiteralPath (Join-Path $config 'env') -Value 'OVIS_RUNTIME=herdr-core'
            if ($case -in 'beta channel', 'plugin no service', 'shell stable') { Set-Content -LiteralPath (Join-Path $appState 'update-channel') -Value 'beta' }
            if ($case -eq 'beta build') { Set-Content -LiteralPath $betaBuild -Value '{"version":"0.5.14-beta.8"}' }
            if ($case -eq 'plugin no service') { $state.pluginSignIn = '"C:\Windows\powershell.exe" -File "C:\test\ovis\start-herdr.ps1"' }
            if ($case -eq 'shell stable') { $env:OVIS_UPDATE_CHANNEL = 'stable' }
            if ($case -eq 'shell beta') {
                $env:OVIS_RUNTIME = 'herdr'
                $env:OVIS_UPDATE_CHANNEL = 'beta'
                Set-Content -LiteralPath (Join-Path $appState 'update-channel') -Value 'stable'
            }
            if ($case -in 'active beta', 'inactive beta') {
                Add-Content -LiteralPath (Join-Path $config 'env') -Value 'PORT=7400'
                Set-Content -LiteralPath $betaBuild -Value '{"version":"0.5.13"}'
                New-Item -ItemType Directory -Force -Path (Join-Path $active 'dist'), (Join-Path $active 'scripts') | Out-Null
                Set-Content -LiteralPath (Join-Path $active 'scripts\plugin.ts') -Value ''
                Set-Content -LiteralPath (Join-Path $active 'dist\build.json') -Value '{"version":"0.5.14-beta.8"}'
                $at = if ($case -eq 'active beta') { $sourceRevision } else { '2' * 40 }
                @{ source_revision = $at; directory = $active } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $updates 'current.json')
                if ($case -eq 'inactive beta') { $env:OVIS_RUNTIME = 'herdr' }
            }
        }
        if ($case -eq 'core no service') {
            $env:OVIS_RUNTIME = $env:OVIS_REF = $null
            Set-Content -LiteralPath (Join-Path $appState 'update-channel') -Value 'beta'
        }
        if ($case -eq 'newer compiled release') {
            $env:OVIS_REF = $null
            $env:OVIS_RELEASES_URL = ([UriBuilder]@{ Scheme = 'file'; Host = ''; Path = $releases }).Uri.AbsoluteUri
            Set-Content -LiteralPath $releaseManifest -Value '{"version":"0.5.14"}'
        }
        $errorText = ''
        $said = try { & $installer -NoService:$noService 6>&1 | Out-String } catch { $errorText = $_.Exception.Message; '' }
        $ok = switch ($case) {
            { $_ -in 'beta channel', 'beta build', 'active beta', 'shell stable', 'plugin no service' } {
                -not $errorText -and $state.old -and $state.plugin -eq $sourceRoot -and -not $state.pluginSignIn -and -not (Test-Path $marker)
            }
            'core no service' { -not $errorText -and $state.old -and -not $state.signIn -and (Test-Path $marker) }
            { $_ -in 'inactive beta', 'shell beta' } { -not $errorText -and $state.startAttempted -and $state.plugin -eq $sourceRoot }
            'newer compiled release' { -not $errorText -and $state.old -and $state.plugin -eq $compiledRoot }
            'foreign listener' { $errorText -and $state.startAttempted -and -not $state.old -and -not $state.new }
            'refused stop' { $errorText -and $state.old -and $state.plugin -eq $compiledRoot -and -not $state.new }
            'build fails' { $errorText -and $state.old -and $state.buildSawOld -and -not $state.startAttempted -and (Test-Path $marker) }
            'compiled build fails' { $errorText -and $state.old -and $state.plugin -eq $compiledRoot }
            { $_ -in 'start fails', 'unhealthy start', 'stale record', 'wrong birth' } {
                $errorText -and $state.old -and -not $state.new -and $state.buildSawOld -and $state.startAttempted -and -not $state.plugin -and $state.signIn -and (Test-Path $shim)
            }
            'standalone core' { -not $errorText -and $state.buildSawOld -and -not $state.old -and $state.new -and -not $state.signIn -and -not (Test-Path $marker) -and -not (Test-Path $shim) }
            'custom shim' { -not $errorText -and $state.new -and (Get-Content -LiteralPath $shim) -eq '@echo off & echo custom' }
            default { -not $errorText -and -not $state.old -and $state.new -and $said -match '\(pid 4202\)' -and -not $state.signIn -and -not (Test-Path $marker) }
        }
        if ($ok) { Write-Host "PASS Windows installer handoff: $case" }
        else { "${case}: old server=$($state.old), new server=$($state.new); $errorText $said" }
    })
    if ($failures.Count) { throw ($failures -join "`n") }
} finally {
    foreach ($name in $variables) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    Remove-Item -LiteralPath $scratch -Recurse -Force
}
