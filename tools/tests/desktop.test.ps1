#Requires -Version 7.4
# Run from the repository root with a debug build. No login entry is installed.
param([switch]$SmartPause)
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
    if ($SmartPause) {
        # Provide a predictable toolbar host and silent media only in this disposable renderer.
        $source = $launch.Environment.MIRLO_DEV_SRC
        $copy = Join-Path $dir.FullName 'renderer'
        $null = [IO.Directory]::CreateDirectory((Join-Path $copy 'src'))
        Copy-Item -LiteralPath (Join-Path $source 'plugins') -Destination $copy -Recurse
        $guide = Join-Path $copy 'plugins/settings-button.js'
        $script = [IO.File]::ReadAllText($guide).Replace("waitForElement('#right-content', 20000)", "waitForElement('body', 20000)")
        [IO.File]::WriteAllText($guide, $script)
        $bridge = [IO.File]::ReadAllText((Join-Path $source 'src/bridge.js'))
        $bridge = $bridge.Replace('const findVideo = () => ', 'const findVideo = () => mirloTestMedia || ')
        $bridge = $bridge.Replace('function mediaIdentity() {', "function mediaIdentity() { if (mirloTestMedia) return 'fixture';")
        $fixture = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'silent-playback.js'))
        $fixture = $fixture.Replace('await media.play();', @'
        // Keep the bridge's actual media events and clock. Supply the title
        // and ID that a local, silent video cannot get from the service.
        const player = window.__mirlo.player;
        const state = player.state.bind(player);
        player.state = () => ({...state(), videoId:'abcdefghijk', title:'Silent fixture', artist:'Test', isAd:false});
        media.addEventListener('seeked', () => mark('loop-seek'));
        await media.play();
        media.addEventListener('playing', () => mark('resumed'));
'@)
        [IO.File]::WriteAllText((Join-Path $copy 'src/bridge.js'), "let mirloTestMedia;`n$bridge`n$fixture")
        $launch.Environment.MIRLO_DEV_SRC = $copy
        $musicPath = Join-Path $dir.FullName 'music-library.json'
        @{
            version = 1
            recording = $true
            days = 30
            serial = 0
            collections = @()
            saved = @()
            history = @()
        } | ConvertTo-Json | Set-Content -LiteralPath $musicPath -Encoding utf8
    }
    @{
        version = 4
        hotkeys_enabled = $false
        update_check = $false
        notifications = $false
        discord_rpc = $false
        start_hidden = $true
        guide_pending = [bool]$SmartPause
        login_resume = [bool]$SmartPause
        resume_playback = !$SmartPause
        pause_lock = [bool]$SmartPause
        resume_unlock = [bool]$SmartPause
        pause_sleep = [bool]$SmartPause
        resume_wake = [bool]$SmartPause
        plugins = @{ 'disable-autoplay' = @{ enabled = $false } }
        desktop_shortcuts = @{ window = 'F8'; markA = 'F6'; markB = 'F7' }
        local_shortcuts = @{ window = $true; markA = $true; markB = $true }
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
    $cfgPath = Join-Path $dir.FullName 'config.json'
    if ($SmartPause) {
        Start-Sleep -Milliseconds 700
        if (!(Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json).guide_pending) {
            throw 'The hidden player consumed the welcome guide.'
        }
    }
    $second = Start-Process @launch -ArgumentList '--show'
    if (!$second.WaitForExit(7000)) { throw 'Single instance did not return.' }
    Start-Sleep -Seconds 2
    $player.Refresh()
    $window = $player.MainWindowHandle
    if ($window -eq [IntPtr]::Zero -or $player.MainWindowTitle -like '*-siw') { throw 'Restore failed.' }
    if ($SmartPause) {
        function Wait-MirloEvent([string]$Name) {
            for ($i = 0; $i -lt 80; $i++) {
                if (Select-String -LiteralPath $log -Quiet -SimpleMatch "state: benchmark-$Name") { return }
                Start-Sleep -Milliseconds 100
            }
            throw "Missing media event $Name."
        }
        Wait-MirloEvent 'playing-1'
        for ($i = 0; $i -lt 50; $i++) {
            if (!(Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json).guide_pending) { break }
            Start-Sleep -Milliseconds 100
        }
        if ($i -eq 50) { throw 'The restored player did not show the guide.' }
        Write-Host 'First-run guide waited for the player to be restored.'
        # The first advancing sample is stored independently of session resume.
        for ($i = 0; $i -lt 80; $i++) {
            $music = Get-Content -LiteralPath $musicPath -Raw | ConvertFrom-Json -AsHashtable
            if ($music.history.Count) { break }
            Start-Sleep -Milliseconds 100
        }
        if ($music.history.Count -ne 1 -or $music.history[0].milliseconds -le 0 -or
            $music.history[0].item.link -ne 'https://music.youtube.com/watch?v=abcdefghijk' -or
            $music.history[0].item.title -ne 'Silent fixture' -or
            (Test-Path -LiteralPath (Join-Path $dir.FullName 'playback.json'))) {
            throw 'Expected one local listen with playback restoration disabled.'
        }
        Write-Host 'Listening history from silent media with restoration disabled passed.'
        # Simulate overlapping session and power notifications only on this HWND.
        if (![MirloKeys]::PostMessage($window,0x02B1,7,0)) { throw 'Lock dispatch failed.' }
        Wait-MirloEvent 'paused'
        if (![MirloKeys]::PostMessage($window,0x218,4,0)) { throw 'Sleep dispatch failed.' }
        if (![MirloKeys]::PostMessage($window,0x02B1,8,0)) { throw 'Unlock dispatch failed.' }
        Start-Sleep -Milliseconds 500
        if (Select-String -LiteralPath $log -Quiet -SimpleMatch 'benchmark-resumed') { throw 'Resumed too soon.' }
        if (![MirloKeys]::PostMessage($window,0x218,18,0)) { throw 'Wake dispatch failed.' }
        Wait-MirloEvent 'resumed'
        if (![MirloKeys]::PostMessage($window,256,117,1)) { throw 'A dispatch failed.' }
        Start-Sleep -Seconds 1
        if (![MirloKeys]::PostMessage($window,256,118,1)) { throw 'B dispatch failed.' }
        Wait-MirloEvent 'loop-seek'
        for ($i = 0; $i -lt 60; $i++) {
            $seeks = @(Select-String -LiteralPath $log -SimpleMatch 'state: benchmark-loop-seek')
            if ($seeks.Count -ge 3) { break }
            Start-Sleep -Milliseconds 100
        }
        if ($seeks.Count -lt 3) { throw 'Playback did not loop back to A twice.' }
        Write-Host 'Overlapping lock and sleep, resume and repeated A-B seeks passed.'
    }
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
