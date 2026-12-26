<#
.SYNOPSIS
  Measures private working set (Task Manager "Memory" metric) of a process tree.

.DESCRIPTION
  Launches an executable (or attaches by process name or ID), waits for a
  settle period, then sums WorkingSetPrivate of the process and all descendants.
  Includes the web engine's child processes in Mirlo memory measurements.
  With multiple samples, CPU is the percentage of one logical core used by
  processes present at both ends of each interval. The first value is null.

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
    [ValidateRange(1, 2147483647)][int]$ProcessId,
    [ValidateRange(0, 86400)][int[]]$SampleSeconds,
    [ValidateRange(0, 86400)][int]$SettleSeconds = 45,
    [ValidateRange(1, 1440)][int[]]$SampleMinutes,
    [ValidateSet('Visible', 'Hidden', 'Paused', 'Unspecified')][string]$Scenario = 'Unspecified',
    [switch]$PassThru,
    [switch]$IncludeProcesses,
    [switch]$KeepRunning
)

$ErrorActionPreference = "Stop"

if (@($ExePath, $ProcessName, $ProcessId | Where-Object { $_ }).Count -ne 1) {
    throw "Provide exactly one of -ExePath, -ProcessName or -ProcessId."
}
if ($SampleMinutes -and $null -ne $SampleSeconds) {
    throw "Choose one sample schedule."
}

$rootPids = @()
if ($ExePath) {
    $p = Start-Process -FilePath $ExePath -WindowStyle Hidden -PassThru
    $rootPids = @([int]$p.Id)
    Write-Host "Launched $ExePath (PID $($p.Id))."
} elseif ($ProcessId) {
    $rootPids = @($ProcessId)
} else {
    $rootPids = @(Get-Process -Name $ProcessName -ErrorAction Stop | Select-Object -ExpandProperty Id)
    Write-Host "Attached to '$ProcessName' (PIDs: $($rootPids -join ', '))."
}
$rootCreated = @{}
function Get-ProcessTreeMemory {
    # Overlapping process trees and reused parent identifiers must not double-count a PID.
    $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,UserModeTime,KernelModeTime,PageFaults
    $processes = @{}
    $byParent = @{}
    foreach ($proc in $all) {
        $processes[[int]$proc.ProcessId] = $proc
        $pp = [int]$proc.ParentProcessId
        if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.ArrayList }
        [void]$byParent[$pp].Add([int]$proc.ProcessId)
    }
    if ($ProcessId -and !$processes.ContainsKey($ProcessId)) { throw "The measured process exited." }
    $tree = [System.Collections.Generic.HashSet[int]]::new()
    $queue = New-Object System.Collections.Queue
    foreach ($r in $rootPids) {
        if (!$processes.ContainsKey($r)) { continue }
        $started = $processes[$r].CreationDate
        if ($rootCreated.ContainsKey($r) -and $rootCreated[$r] -ne $started) {
            throw "The measured process ID was reused."
        }
        $rootCreated[$r] = $started
        $queue.Enqueue($r)
    }
    while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue()
        if (-not $tree.Add($cur)) { continue }
        if (!$processes.ContainsKey($cur)) { continue }
        foreach ($c in $byParent[$cur]) {
            if ($processes[$c].CreationDate -ge $processes[$cur].CreationDate) { $queue.Enqueue($c) }
        }
    }

    $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process |
        Where-Object { $_.Name -ne "_Total" -and $_.Name -ne "Idle" }

    $byId = @{}
    foreach ($counter in $perf) { $byId[[int]$counter.IDProcess] = $counter }
    $rows = @()
    foreach ($procId in $tree) {
        $r = $byId[$procId]
        $proc = $processes[$procId]
        if ($r -and $proc) {
            $rows += [pscustomobject]@{
                PID       = $procId
                Name      = $r.Name
                Created   = $proc.CreationDate
                PageFaults = [long]$proc.PageFaults
                CpuTicks  = [long]$proc.KernelModeTime + [long]$proc.UserModeTime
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
if ($null -ne $SampleSeconds) {
    $seconds = @($SampleSeconds | Sort-Object -Unique)
}
function Get-IntervalCpu($previous, $current, $elapsedTicks) {
    if ($elapsedTicks -le 0) { return }
    $count = 0
    $ticks = 0
    foreach ($item in $current) {
        $prior = $previous[$item.PID]
        if ($prior -and $prior.Created -eq $item.Created -and $item.CpuTicks -ge $prior.CpuTicks) {
            $ticks += $item.CpuTicks - $prior.CpuTicks
            $count++
        }
    }
    if ($count) { [math]::Round(100.0 * $ticks / $elapsedTicks, 2) }
}
$previous = @{}
$lastSample = 0
$clock = [System.Diagnostics.Stopwatch]::StartNew()
foreach ($at in $seconds) {
    # Anchor each sample to the start, including time spent querying CIM.
    $delay = [int][Math]::Ceiling($at * 1000 - $clock.Elapsed.TotalMilliseconds)
    if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    if ($ExePath -and $p.HasExited) { throw "The launched process has exited." }
    $sample = $clock.Elapsed.Ticks
    $rows = @(Get-ProcessTreeMemory)
    $cpu = Get-IntervalCpu $previous $rows ($sample - $lastSample)
    if ($IncludeProcesses) {
        $details = foreach ($row in $rows) {
            $prior = $previous[$row.PID]
            [pscustomobject]@{
                Id = $row.PID
                Process = $row.Name
                PrivateMiB = $row.PrivateMB
                CpuPercentOfOneCore = Get-IntervalCpu $previous @($row) ($sample - $lastSample)
                PageFaults = if ($prior -and $prior.Created -eq $row.Created) { $row.PageFaults - $prior.PageFaults }
            }
        }
    }
    $lastSample = $sample
    $previous = @{}
    foreach ($item in $rows) { $previous[$item.PID] = $item }
    if (-not $rows.Count) { throw "No processes found for the memory sample." }
    $privSum = [math]::Round(($rows | Measure-Object PrivateMB -Sum).Sum, 1)
    $totalSum = [math]::Round(($rows | Measure-Object TotalMB -Sum).Sum, 1)
    if ($PassThru) {
        $result = [ordered]@{
            Scenario = $Scenario
            SampleSeconds = $at
            ProcessCount = $rows.Count
            CpuPercentOfOneCore = $cpu
            PrivateMB = $privSum
            TotalMB = $totalSum
        }
        if ($IncludeProcesses) { $result['Processes'] = @($details) }
        [pscustomobject]$result
    } else {
        $rows | Format-Table PID, Name, PrivateMB, TotalMB -AutoSize
        if ($null -ne $cpu) { Write-Host "CPU (one logical core): $cpu%" }
        Write-Host "[$Scenario +$at s] PRIVATE TOTAL: $privSum MB ($($rows.Count) processes)  |  WORKING SET TOTAL: $totalSum MB"
    }
}

if ($ExePath -and -not $KeepRunning) {
    foreach ($r in $rows) { Stop-Process -Id $r.PID -Force -ErrorAction SilentlyContinue }
    Write-Host "Stopped measured processes."
}
