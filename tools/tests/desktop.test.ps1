#Requires -Version 7.4
# Run from the repository root with a debug build. No login entry is installed.
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Requires Windows with WebView2.' }
if (Get-Process -Name mirlo -ErrorAction SilentlyContinue) { throw 'Close Mirlo first.' }
if (!('MirloKeys' -as [type])) {
    Add-Type -TypeDefinition 'using System;
    using System.Runtime.InteropServices;
    public class MirloKeys {
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr v,IntPtr l);
    }'
}

$dir = [IO.Directory]::CreateTempSubdirectory('mirlo-startup-')
$log = Join-Path $dir.FullName 'logs/mirlo.log'
$player = $second = $null
try {
    $launch = @{
        FilePath = "$env:TEMP\mirlo-target\debug\mirlo.exe"
        Environment = @{
            MIRLO_DATA_DIR = $dir.FullName
            MIRLO_DEV_SRC = (Resolve-Path app/src-tauri).Path
            MIRLO_DEBUG_PORT = $null
        }
        PassThru = $true
        WindowStyle = 'Hidden'
    }
    @{
        version = 4
        hotkeys_enabled = $false
        update_check = $false
        notifications = $false
        discord_rpc = $false
        start_hidden = $true
        desktop_shortcuts = @{ window = 'F8' }
        local_shortcuts = @{ window = $true }
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir.FullName 'config.json')
    $player = Start-Process @launch -ArgumentList '--login'
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Milliseconds 500
        if ($player.HasExited) { throw 'App exited.' }
        if ((Test-Path $log) -and (Select-String -LiteralPath $log -Quiet -SimpleMatch 'state: bridge-ready')) { break }
    }
    # The single-instance helper may have a window while the player is hidden.
    $player.Refresh()
    if ($i -eq 60 -or ($player.MainWindowHandle -ne [IntPtr]::Zero -and $player.MainWindowTitle -notlike '*-siw')) {
        throw 'Expected the player to start hidden.'
    }
    $second = Start-Process @launch -ArgumentList '--show'
    if (!$second.WaitForExit(7000)) { throw 'Single instance did not return.' }
    Start-Sleep -Seconds 2
    $player.Refresh()
    $window = $player.MainWindowHandle
    if ($window -eq [IntPtr]::Zero -or $player.MainWindowTitle -like '*-siw') { throw 'Restore failed.' }
    # Send WM_KEYDOWN for F8 only to the isolated player window.
    if (![MirloKeys]::PostMessage($window,256,119,1)) { throw 'Key dispatch failed.' }
    Start-Sleep -Seconds 2
    if ($player.HasExited -or [MirloKeys]::IsWindowVisible($window)) { throw 'F8 did not hide the player.' }
    Write-Host 'Hidden login, single-instance restore and local shortcut passed.'
} finally {
    foreach ($instance in @($second,$player)) {
        if ($instance) {
            if (!$instance.HasExited) { $instance.Kill(); $instance.WaitForExit() }
            $instance.Dispose()
        }
    }
    $parent = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    if ($dir.Parent.FullName -eq $parent -and $dir.Name.StartsWith('mirlo-startup-')) {
        for ($i = 0; $i -lt 10; $i++) {
            Start-Sleep -Milliseconds 500
            try { $dir.Delete($true); break }
            catch { if ($i -eq 9) { Write-Warning 'Temporary test profile still in use.' } }
        }
    }
}
