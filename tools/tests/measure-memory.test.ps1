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
function Get-CimInstance {
    param($ClassName)
    if ($ClassName -eq 'Win32_Process') {
        [pscustomobject]@{ ProcessId = 101; ParentProcessId = 1 }
        [pscustomobject]@{ ProcessId = 102; ParentProcessId = 101 }
        [pscustomobject]@{ ProcessId = 103; ParentProcessId = 102 }
        [pscustomobject]@{ ProcessId = 104; ParentProcessId = 1 }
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
Write-Host 'Process tree, sample schedule and single sample passed.'
