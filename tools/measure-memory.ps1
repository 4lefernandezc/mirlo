<#
.SYNOPSIS
  Measures private working set (Task Manager "Memory" metric) of a process tree.

.DESCRIPTION
  Launches an executable (or attaches to an existing process name), waits for a
  settle period, then sums WorkingSetPrivate of the process and all descendants.
  Includes the web engine's child processes in Mirlo memory measurements.

.EXAMPLE
  powershell -NoProfile -File tools/measure-memory.ps1 -ExePath "C:\path\mirlo.exe" -SettleSeconds 45

.EXAMPLE
  powershell -NoProfile -File tools/measure-memory.ps1 -ProcessName "YouTube Music" -SettleSeconds 45

.EXAMPLE
  ./tools/measure-memory.ps1 -ProcessName mirlo -Scenario Hidden -SampleMinutes 5,30,60 -PassThru
  Set up the scenario before attaching. The label does not control the player.
#>
param(
    [string]$ExePath,
    [string]$ProcessName,
    [ValidateRange(0, 86400)][int]$SettleSeconds = 45,
    [ValidateRange(1, 1440)][int[]]$SampleMinutes,
    [ValidateSet('Visible', 'Hidden', 'Paused', 'Unspecified')][string]$Scenario = 'Unspecified',
    [switch]$PassThru,
    [switch]$KeepRunning
)

$ErrorActionPreference = "Stop"

if (-not $ExePath -and -not $ProcessName) {
    Write-Error "Provide -ExePath (to launch) or -ProcessName (existing process)."
}

$rootPids = @()
if ($ExePath) {
    $p = Start-Process -FilePath $ExePath -WindowStyle Hidden -PassThru
    $rootPids = @([int]$p.Id)
    Write-Host "Launched $ExePath (PID $($p.Id))."
} else {
    $rootPids = @(Get-Process -Name $ProcessName -ErrorAction Stop | Select-Object -ExpandProperty Id)
    Write-Host "Attached to '$ProcessName' (PIDs: $($rootPids -join ', '))."
}
function Get-ProcessTreeMemory {
    # Overlapping process trees and reused parent identifiers must not double-count a PID.
    $all = Get-CimInstance Win32_Process
    $byParent = @{}
    foreach ($proc in $all) {
        $pp = [int]$proc.ParentProcessId
        if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.ArrayList }
        [void]$byParent[$pp].Add([int]$proc.ProcessId)
    }
    $tree = [System.Collections.Generic.HashSet[int]]::new()
    $queue = New-Object System.Collections.Queue
    foreach ($r in $rootPids) { $queue.Enqueue($r) }
    while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue()
        if (-not $tree.Add($cur)) { continue }
        if ($byParent.ContainsKey($cur)) { foreach ($c in $byParent[$cur]) { $queue.Enqueue($c) } }
    }

    $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process |
        Where-Object { $_.Name -ne "_Total" -and $_.Name -ne "Idle" }

    $rows = @()
    foreach ($procId in $tree) {
        $r = $perf | Where-Object { [int]$_.IDProcess -eq $procId } | Select-Object -First 1
        if ($r) {
            $rows += [pscustomobject]@{
                PID       = $procId
                Name      = $r.Name
                PrivateMB = [math]::Round([double]$r.WorkingSetPrivate / 1MB, 1)
                TotalMB   = [math]::Round([double]$r.WorkingSet / 1MB, 1)
            }
        }
    }
    return $rows
}

$seconds = @($SettleSeconds)
if ($SampleMinutes) {
    $seconds = @($SampleMinutes | Sort-Object -Unique | ForEach-Object { $_ * 60 })
}
$clock = [System.Diagnostics.Stopwatch]::StartNew()
foreach ($at in $seconds) {
    # Anchor each sample to the start, including time spent querying CIM.
    $delay = [int][Math]::Ceiling($at * 1000 - $clock.Elapsed.TotalMilliseconds)
    if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    if ($ExePath -and $p.HasExited) { throw "The launched process has exited." }
    $rows = @(Get-ProcessTreeMemory)
    if (-not $rows.Count) { throw "No processes found for the memory sample." }
    $privSum = [math]::Round(($rows | Measure-Object PrivateMB -Sum).Sum, 1)
    $totalSum = [math]::Round(($rows | Measure-Object TotalMB -Sum).Sum, 1)
    if ($PassThru) {
        [pscustomobject]@{
            Scenario = $Scenario
            SampleSeconds = $at
            ProcessCount = $rows.Count
            PrivateMB = $privSum
            TotalMB = $totalSum
        }
    } else {
        $rows | Format-Table -AutoSize
        Write-Host "[$Scenario +$at s] PRIVATE TOTAL: $privSum MB ($($rows.Count) processes)  |  WORKING SET TOTAL: $totalSum MB"
    }
}

if ($ExePath -and -not $KeepRunning) {
    foreach ($r in $rows) { Stop-Process -Id $r.PID -Force -ErrorAction SilentlyContinue }
    Write-Host "Stopped measured processes."
}
