# Exercise the sampling schedule without starting or controlling any real process.
$ErrorActionPreference = 'Stop'
function Get-Process {
    param($Name, $ErrorAction)
    [pscustomobject]@{ Id = 101 }
    [pscustomobject]@{ Id = 102 }
}
function Start-Sleep {
    param($Milliseconds)
    if ($Milliseconds -le 0) { throw 'Invalid delay' }
}
function Stop-Process { throw 'Must never stop a process when attaching' }
$script:sampleCount = 0
$reuseRoot = $false
function Get-CimInstance {
    param($ClassName,$Property)
    if ($ClassName -eq 'Win32_Process') {
        $script:sampleCount++
        $created = if ($reuseRoot -and $script:sampleCount -gt 1) { 20 } else { 10 }
        [pscustomobject]@{ ProcessId = 101; ParentProcessId = 1; CreationDate = $created; PageFaults = $script:sampleCount * 3; KernelModeTime = $script:sampleCount * 100 }
        [pscustomobject]@{ ProcessId = 102; ParentProcessId = 101; CreationDate = 11; UserModeTime = $script:sampleCount * 200 }
        [pscustomobject]@{ ProcessId = 103; ParentProcessId = 102; CreationDate = 12 }
        [pscustomobject]@{ ProcessId = 104; ParentProcessId = 101; CreationDate = 8 }
        return
    }
    if ($ClassName -ne 'Win32_PerfFormattedData_PerfProc_Process') { throw $ClassName }
    foreach ($id in 101..104) {
        [pscustomobject]@{ IDProcess = $id; Name = 'example'; WorkingSetPrivate = 1MB; WorkingSet = 2MB }
    }
}

$scriptPath = Join-Path $PSScriptRoot '../measure-memory.ps1'
$samples = @(& $scriptPath -ProcessName example -Scenario Paused -SampleMinutes 60,5,30,5 -PassThru)
if (($samples.SampleSeconds -join ',') -ne '300,1800,3600') { throw 'Wrong sample schedule' }
foreach ($sample in $samples) {
    if ($sample.Scenario -ne 'Paused' -or $sample.ProcessCount -ne 3 -or
        $sample.PrivateMB -ne 3 -or $sample.TotalMB -ne 6) { throw 'Incorrect tree or memory totals' }
}
$single = @(& $scriptPath -ProcessName example -PassThru)
if ($single.Count -ne 1 -or $single[0].SampleSeconds -ne 45) { throw 'Default sample changed' }
$seconds = @(. $scriptPath -ProcessId 101 -SampleSeconds 2,0,2 -PassThru -IncludeProcesses)
if (($seconds.SampleSeconds -join ',') -ne '0,2' -or $seconds[0].ProcessCount -ne 3) { throw 'Second-based schedule or process identity' }
if ($null -ne $seconds[0].CpuPercentOfOneCore) { throw 'CPU requires two samples' }
if ($seconds[1].Processes.Count -ne 3 -or $seconds[1].Processes[0].PageFaults -ne 3) { throw 'Process page fault deltas are incorrect.' }
if ($null -ne $seconds[0].Processes[0].PageFaults -or $null -ne $single[0].Processes) { throw 'Process details must be optional and interval based.' }
$then = @{
    1 = [pscustomobject]@{ Created = 1; CpuTicks = 100 }
    2 = [pscustomobject]@{ Created = 2; CpuTicks = 800 }
    3 = [pscustomobject]@{ Created = 3; CpuTicks = 0 }
}
$now = @(
    [pscustomobject]@{ PID = 1; Created = 1; CpuTicks = 200 }
    [pscustomobject]@{ PID = 2; Created = 2; CpuTicks = 950 }
    [pscustomobject]@{ PID = 3; Created = 4; CpuTicks = 900 }
)
if ((Get-IntervalCpu $then $now 1000) -ne 25) { throw 'CPU deltas must exclude reused ids.' }
if ($null -ne (Get-IntervalCpu @{} $now 0)) {throw 'Zero sample interval'}
foreach ($argsToTest in @(@{ProcessId=101;ProcessName='example'},@{ProcessId=101;SampleSeconds=@(0);SampleMinutes=@(1)})) {
    $failed=$false
    try { & $scriptPath @argsToTest } catch { $failed=$true }
    if (!$failed) { throw 'Ambiguous arguments should fail.' }
}
$reuseRoot = $true
$rejected = $false
try { $null = & $scriptPath -ProcessId 101 -SampleSeconds 0,1 -PassThru }
catch { $rejected = $_.Exception.Message -like '*process ID was reused*' }
if (!$rejected) { throw 'A recycled root must not be included in the totals.' }
Write-Host 'Process tree, PID reuse, CPU intervals, schedules and attachment passed.'
