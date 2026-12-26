<#
.SYNOPSIS
  Compare visible and tray idle consumption of Mirlo on Windows.
.DESCRIPTION
  PowerShell 7.4+. Uses a fresh profile per run, loads the official home page,
  plays nothing and checks the actual player window, including restoration.
  Add -Extended to compare CPU over the last 30 seconds of two minutes in the tray.
  -Playback exercises a muted, synthetic media element in an isolated copy
  of the renderer. Supply the matching -BaselineRendererPath for comparisons.
  Run with no personal Mirlo instance open. Do not interact with the test window.
#>
#Requires -Version 7.4
[CmdletBinding()]
param(
    [string]$ExePath = (Join-Path $env:TEMP 'mirlo-target\debug\mirlo.exe'),
    [string]$BaselinePath,
    [ValidateRange(1,10)][int]$Rounds = 1,
    [string]$RendererPath,
    [string]$BaselineRendererPath,
    [switch]$Playback,
    [switch]$DisableSavings,
    [switch]$Breakdown,
    [switch]$Extended
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) {throw 'This check needs Windows and WebView2.'}
if (!('MirloBenchmarkWindow' -as [type])) {
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices;
        public static class MirloBenchmarkWindow {
            [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        }'
}
$measure = Join-Path $PSScriptRoot 'measure-memory.ps1'
$builds = [ordered]@{ Current = (Resolve-Path -LiteralPath $ExePath).Path }
if ($BaselinePath) { $builds['Baseline'] = (Resolve-Path -LiteralPath $BaselinePath).Path }
$names = @('mirlo') + @($builds.Values | ForEach-Object {[IO.Path]::GetFileNameWithoutExtension($_)})

if ($Playback -and !$RendererPath) {
    $RendererPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../app/src-tauri')).Path
}
# Use a disposable renderer copy for synthetic playback. Each executable
# gets the matching bridge and extensions. A normal idle run stays embedded.
function Get-MirloBenchmarkRenderer([string]$Build, [string]$Profile) {
    $source = if ($Build -eq 'Current') { $RendererPath } else { $BaselineRendererPath }
    if (!$Playback) {
        if (!$source) {return $null}
        return (Resolve-Path -LiteralPath $source).Path
    }
    if (!$source) { throw 'Specify -BaselineRendererPath for synthetic playback with a baseline.' }
    $source = (Resolve-Path -LiteralPath $source).Path
    $bridge = [IO.File]::ReadAllText((Join-Path $source 'src/bridge.js'))
    $marker = 'const findVideo = () => '
    if ($bridge.Split($marker, [StringSplitOptions]::None).Length -ne 2) {
        throw 'The renderer does not have the expected active video selector.'
    }
    $fixture = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'tests/silent-playback.js'))
    $root = Join-Path $Profile 'renderer'
    $null = [IO.Directory]::CreateDirectory((Join-Path $root 'src'))
    Copy-Item -LiteralPath (Join-Path $source 'plugins') -Destination $root -Recurse
    $bridge = $bridge.Replace($marker, ($marker + 'mirloTestMedia || '))
    [IO.File]::WriteAllText((Join-Path $root 'src/bridge.js'), "let mirloTestMedia;`n$bridge`n$fixture")
    return $root
}

function Invoke-MirloIdleRun([string]$Build, [int]$Round) {
    if (Get-Process -Name $names -ErrorAction SilentlyContinue) {
        throw 'Close other instances of Mirlo before running the idle benchmark.'
    }
    $profile = [IO.Directory]::CreateTempSubdirectory('mirlo-idle-')
    $process = $null
    $second = $null
    try {
        $log = Join-Path $profile.FullName 'logs\mirlo.log'
        $config = @{
            version = 4
            reduce_background_usage = !$DisableSavings
            update_check = $false
            hotkeys_enabled = $false
            notifications = $false
            discord_rpc = $false
            resume_playback = $false
            close_to_tray = $true
        }
        if ($Playback) {
            $config.plugins = @{
                'disable-autoplay' = @{enabled=$false}
                'synced-lyrics' = @{onDemand=$true}
            }
        }
        $renderer = Get-MirloBenchmarkRenderer $Build $profile.FullName
        [IO.File]::WriteAllText((Join-Path $profile.FullName 'config.json'), ($config | ConvertTo-Json -Depth 5))
        $launch = @{
            FilePath = $builds[$Build]
            Environment = @{MIRLO_DATA_DIR=$profile.FullName; MIRLO_DEV_SRC=$renderer; MIRLO_DEBUG_PORT=$null}
            PassThru = $true
            WindowStyle = 'Hidden'
        }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $process = Start-Process @launch
        do {
            Start-Sleep -Milliseconds 50
            if ($process.HasExited -or $clock.Elapsed.TotalSeconds -gt 30) {
                throw 'The player bridge did not start within 30 seconds.'
            }
        } until ((Test-Path -LiteralPath $log) -and (Select-String -LiteralPath $log -SimpleMatch 'state: bridge-ready' -Quiet))
        $ready = $clock.ElapsedMilliseconds
        if ($Playback) {
            do {
                Start-Sleep -Milliseconds 100
                if ($process.HasExited -or $clock.Elapsed.TotalSeconds -gt 45 -or
                    (Select-String -LiteralPath $log -SimpleMatch 'benchmark-failed' -Quiet)) {
                    throw 'The synthetic media clock did not start.'
                }
            } until (Select-String -LiteralPath $log -SimpleMatch 'benchmark-playing-1' -Quiet)
        }
        $visible = & $measure -ProcessId $process.Id -SampleSeconds 15,25 -Scenario Visible -PassThru -IncludeProcesses:$Breakdown
        if ($Playback -and !(Select-String -LiteralPath $log -SimpleMatch 'benchmark-playing-22' -Quiet)) {
            throw 'Playback did not advance with the window visible.'
        }
        $process.Refresh()
        $handle = $process.MainWindowHandle
        if (![MirloBenchmarkWindow]::IsWindowVisible($handle) -or !$process.CloseMainWindow()) {
            throw 'Failed to hide the test player.'
        }
        Start-Sleep -Seconds 2
        if ($process.HasExited -or [MirloBenchmarkWindow]::IsWindowVisible($handle)) {
            throw 'The test player did not stay in the tray.'
        }
        $samples = if ($Extended) { 38,53,88,118 } else { 38,53 }
        $hidden = & $measure -ProcessId $process.Id -SampleSeconds $samples -Scenario Hidden -PassThru -IncludeProcesses:$Breakdown
        if ($Playback) {
            $checkpoint = if ($Extended) {142} else {77}
            if (!(Select-String -LiteralPath $log -SimpleMatch "benchmark-playing-$checkpoint" -Quiet) -or
                (Select-String -LiteralPath $log -SimpleMatch 'benchmark-paused','background: idle=true' -Quiet)) {
                throw 'Playback paused, stalled or entered idle in the tray.'
            }
        }
        $before = Select-String -LiteralPath $log -SimpleMatch 'background: idle=' | Select-Object -Last 1
        $entered = $before.Line -like '*background: idle=true*'
        $controller = Select-String -LiteralPath $log -SimpleMatch 'background: visible=' | Select-Object -Last 1
        $lowTarget = [bool](Select-String -LiteralPath $log -SimpleMatch 'background: low memory target=true' -Quiet)
        if (($Playback -or $DisableSavings) -and ($controller -or $lowTarget)) {
            throw 'Unexpected WebView visibility or memory change while the player should stay active.'
        }
        if ($Build -eq 'Current' -and !$Playback -and !$DisableSavings -and !$controller) {
            throw 'The idle player did not hide its WebView.'
        }
        if ($controller -and $controller.Line -notlike '*visible=false*') {
            throw 'The hidden WebView returned to visible before the window was shown.'
        }
        $resetBeforeRestore = [bool](Select-String -LiteralPath $log -SimpleMatch 'background: low memory target=false' -Quiet)
        $second = Start-Process @launch
        if (!$second.WaitForExit(5000)) {throw 'Single instance restore failed.'}
        Start-Sleep -Seconds 2
        if (![MirloBenchmarkWindow]::IsWindowVisible($handle)) {throw 'The test player did not return.'}
        $after = Select-String -LiteralPath $log -SimpleMatch 'background: idle=' | Select-Object -Last 1
        $left = $after.LineNumber -gt $before.LineNumber -and $after.Line -like '*background: idle=false*'
        if ($controller) {
            $restored = Select-String -LiteralPath $log -SimpleMatch 'background: visible=true' | Select-Object -Last 1
            if ($restored.LineNumber -le $controller.LineNumber) {throw 'The WebView did not return with its window.'}
        }
        if (Select-String -LiteralPath $log -SimpleMatch 'background: controller visibility unavailable' -Quiet) {
            throw 'The WebView controller could not apply the visibility change.'
        }
        $targets = @(Select-String -LiteralPath $log -SimpleMatch 'background: low memory target=')
        $unavailable = Select-String -LiteralPath $log -SimpleMatch 'memory target unavailable' -Quiet
        if ($Build -eq 'Current' -and !$unavailable -and !$Playback -and !$DisableSavings) {
            if ($targets.Count -ne 2 -or $targets[0].Line -notlike '*target=true*' -or
                $targets[1].Line -notlike '*target=false*') {
                throw 'Expected exactly one temporary low memory request and one reset.'
            }
            if ($Extended -and !$resetBeforeRestore) {
                throw 'The memory target stayed low until the window returned.'
            }
        }
        if ($Breakdown) {
            foreach ($sample in $visible[-1],$hidden[1],$hidden[3]) {
                if (!$sample) {continue}
                $when = if ($sample.Scenario -eq 'Hidden') { $sample.SampleSeconds + 2 } else { $sample.SampleSeconds }
                Write-Host "$($sample.Scenario) at $when s"
                Write-Host ($sample.Processes | Format-Table -AutoSize | Out-String)
            }
        }
        if ($unavailable) {
            Write-Warning 'WebView2 memory target unavailable. Only renderer optimizations are active.'
        }
        $metrics = [ordered]@{
            Build = $Build
            Round = $Round
            SyntheticPlayback = [bool]$Playback
            BridgeMs = $ready
            VisibleMiB = $visible[-1].PrivateMB
            HiddenMiB = $hidden[1].PrivateMB
            VisibleCpuPercent = $visible[-1].CpuPercentOfOneCore
            HiddenCpuPercent = $hidden[1].CpuPercentOfOneCore
            EnteredIdle = $entered
            LeftIdle = $left
            ControllerRestored = [bool]$controller
            LowMemoryTargetRequested = $lowTarget
        }
        if ($Extended) {
            # Weight the three contiguous CPU intervals by their duration.
            if ($null -notin $hidden[1..3].CpuPercentOfOneCore) {
                $metrics['Hidden40To120CpuPercent'] = [Math]::Round((
                    15 * $hidden[1].CpuPercentOfOneCore +
                    35 * $hidden[2].CpuPercentOfOneCore +
                    30 * $hidden[3].CpuPercentOfOneCore
                ) / 80, 2)
            }
            $metrics['Hidden55To90CpuPercent'] = $hidden[2].CpuPercentOfOneCore
            $metrics['Hidden90MiB'] = $hidden[2].PrivateMB
            $metrics['Hidden120MiB'] = $hidden[-1].PrivateMB
            $metrics['Hidden120CpuPercent'] = $hidden[-1].CpuPercentOfOneCore
        }
        [pscustomobject]$metrics
        if ($Build -eq 'Current' -and !$Playback -and !$DisableSavings -and (!$entered -or !$left)) {throw 'Missing idle or restore event.'}
        if ($DisableSavings -and $entered) {throw 'Unexpected idle mode with savings disabled.'}
    } catch {
        if (Test-Path -LiteralPath $log) {
            (Select-String -LiteralPath $log -Pattern 'background: (?:idle|visible)=(?:true|false)|background: controller visibility unavailable|state: (?:bridge-ready|play-or-paused|benchmark-[a-z0-9-]+)' -AllMatches).Matches.Value | Select-Object -Last 24 | Write-Host
        }
        throw
    } finally {
        foreach ($instance in @($second,$process)) {
            if ($instance) {
                if (!$instance.HasExited) { $instance.Kill(); $instance.WaitForExit() }
                $instance.Dispose()
            }
        }
        # Clean up only this run's randomly generated, direct child of TEMP.
        $parent = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
        if ($profile.Parent.FullName -eq $parent -and $profile.Name.StartsWith('mirlo-idle-')) {
            for ($i = 0; $i -lt 10; $i++) {
                Start-Sleep -Milliseconds 500
                try { $profile.Delete($true); break }
                catch { if ($i -eq 9) {Write-Warning 'The temporary WebView2 profile is still in use.'} }
            }
        }
    }
}
for ($round = 1; $round -le $Rounds; $round++) {
    $order = @($builds.Keys)
    if ($round % 2 -eq 1) { [array]::Reverse($order) }
    foreach ($build in $order) { Invoke-MirloIdleRun $build $round }
}
