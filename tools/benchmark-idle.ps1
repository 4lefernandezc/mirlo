<#
.SYNOPSIS
  Compare visible and tray idle consumption of Mirlo on Windows.
.DESCRIPTION
  PowerShell 7.4+. Uses a fresh profile per run, loads the official home page,
  plays nothing and checks the actual player window, including restoration.
  Add -Extended to compare CPU over the last 30 seconds of two minutes in the tray.
  Run with no personal Mirlo instance open. Do not interact with the test window.
#>
#Requires -Version 7.4
[CmdletBinding()]
param(
    [string]$ExePath = (Join-Path $env:TEMP 'mirlo-target\debug\mirlo.exe'),
    [string]$BaselinePath,
    [ValidateRange(1,10)][int]$Rounds = 1,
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
            update_check = $false
            hotkeys_enabled = $false
            notifications = $false
            discord_rpc = $false
            resume_playback = $false
            close_to_tray = $true
        }
        [IO.File]::WriteAllText((Join-Path $profile.FullName 'config.json'), ($config | ConvertTo-Json))
        $launch = @{
            FilePath = $builds[$Build]
            Environment = @{MIRLO_DATA_DIR=$profile.FullName; MIRLO_DEV_SRC=$null; MIRLO_DEBUG_PORT=$null}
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
        $visible = & $measure -ProcessId $process.Id -SampleSeconds 15,25 -Scenario Visible -PassThru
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
        $hidden = & $measure -ProcessId $process.Id -SampleSeconds $samples -Scenario Hidden -PassThru
        $before = Select-String -LiteralPath $log -SimpleMatch 'background: idle=' | Select-Object -Last 1
        $entered = $before.Line -like '*background: idle=true*'
        $second = Start-Process @launch
        if (!$second.WaitForExit(5000)) {throw 'Single instance restore failed.'}
        Start-Sleep -Seconds 2
        if (![MirloBenchmarkWindow]::IsWindowVisible($handle)) {throw 'The test player did not return.'}
        $after = Select-String -LiteralPath $log -SimpleMatch 'background: idle=' | Select-Object -Last 1
        $left = $after.LineNumber -gt $before.LineNumber -and $after.Line -like '*background: idle=false*'
        if ($Build -eq 'Current' -and (!$entered -or !$left)) {throw 'Missing idle or restore event.'}
        if (Select-String -LiteralPath $log -SimpleMatch 'memory target unavailable' -Quiet) {
            Write-Warning 'WebView2 memory target unavailable. Only renderer optimizations are active.'
        }
        $metrics = [ordered]@{
            Build = $Build
            Round = $Round
            BridgeMs = $ready
            VisibleMiB = $visible[-1].PrivateMB
            HiddenMiB = $hidden[1].PrivateMB
            VisibleCpuPercent = $visible[-1].CpuPercentOfOneCore
            HiddenCpuPercent = $hidden[1].CpuPercentOfOneCore
            EnteredIdle = $entered
            LeftIdle = $left
        }
        if ($Extended) {
            $metrics['Hidden120MiB'] = $hidden[-1].PrivateMB
            $metrics['Hidden120CpuPercent'] = $hidden[-1].CpuPercentOfOneCore
        }
        [pscustomobject]$metrics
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
