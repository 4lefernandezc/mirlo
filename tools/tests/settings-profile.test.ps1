#Requires -Version 7.4
# Node 24 and a debug build. No sign-in or personal settings.
param([switch]$IsolatedBuild)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Requires Windows with WebView2.' }
$exe = "$env:TEMP\mirlo-target\debug\mirlo.exe"
if ($IsolatedBuild) {
    $exe = "$env:TEMP\mirlo-target\debug\mirlo-settings-test.exe"
    # Never forward --settings to the user's running instance.
    node -e "if (!require('fs').readFileSync(process.argv[1]).includes('com.mirlo.app.settings-test')) process.exit(1)" $exe
    if ($LASTEXITCODE) { throw 'Build the isolated test executable first.' }
} elseif (Get-Process -Name mirlo -ErrorAction SilentlyContinue) { throw 'Close Mirlo first.' }
$dir = [IO.Directory]::CreateTempSubdirectory('mirlo-preferences-')
$process = $null
try {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()
    $launch = @{
        FilePath = $exe
        Environment = @{
            MIRLO_DATA_DIR = $dir.FullName
            MIRLO_DEV_SRC = (Resolve-Path app/src-tauri).Path
            MIRLO_DEBUG_PORT = "$port"
        }
        WindowStyle = 'Hidden'
        PassThru = $true
    }
    @{
        version = 4
        language = 'en'
        hotkeys_enabled = $false
        desktop_shortcuts = @{ palette = 'F9' }
        update_check = $false
        notifications = $false
        discord_rpc = $false
        resume_playback = $false
        lyric_offsets = @{ sample = 250 }
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir.FullName 'config.json') -Encoding utf8
    # Seed one synthetic listen without navigating to a song or signing in.
    $song = @{ link='https://music.youtube.com/watch?v=abcdefghijk'; kind='track'; title='Fixture'; artist='Test' }
    $musicPath = Join-Path $dir.FullName 'music-library.json'
    @{
        version = 1
        recording = $false
        days = 30
        serial = 1
        collections = @()
        saved = @()
        history = @(@{
            id=1; item=$song; started=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            milliseconds=73000; outcome='skipped'
        })
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $musicPath -Encoding utf8
    if (!('MirloPaletteKeys' -as [type])) {
        Add-Type -TypeDefinition 'using System;
        using System.Runtime.InteropServices;
        public class MirloPaletteKeys {
            [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr v,IntPtr l);
        }'
    }
    $process = Start-Process @launch -ArgumentList '--safe-mode'
    $log = Join-Path $dir.FullName 'logs/mirlo.log'
    for ($i = 0; $i -lt 100; $i++) {
        Start-Sleep -Milliseconds 150
        $process.Refresh()
        if ($process.HasExited) { throw 'Test instance exited before the palette shortcut.' }
        if ($process.MainWindowHandle -ne [IntPtr]::Zero -and (Test-Path -LiteralPath $log) -and
            (Select-String -LiteralPath $log -SimpleMatch 'ready: profile=' -Quiet)) { break }
    }
    # Send F9 only to this disposable player. It must work with global keys disabled.
    if ($process.MainWindowHandle -eq [IntPtr]::Zero -or
        ![MirloPaletteKeys]::PostMessage($process.MainWindowHandle,256,120,1)) {
        throw 'Could not dispatch the player palette shortcut.'
    }
    @'
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
const timer = setTimeout(()=>{ console.error('Settings smoke test timed out'); process.exit(1); }, 50000);
const base = 'http://127.0.0.1:' + process.argv[2];
let target;
for (let n=0; n<100 && !target; n++) {
  const pages = await fetch(base+'/json/list').then(r=>r.json()).catch(()=>[]);
  target=pages.find(p=>p.url==='http://tauri.localhost/settings.html#commands');
  if (!target) await sleep(150);
}
assert.ok(target, 'Local Settings did not open');
const endpoint = new URL(target.webSocketDebuggerUrl);
assert.equal(endpoint.host,new URL(base).host);
const socket = new WebSocket(endpoint);
await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
let id=0;
function check(expression) {
  return new Promise((resolve,reject)=>{
    socket.onmessage=e=>{
      const msg=JSON.parse(e.data);
      if (msg.id!==id) return;
      if (msg.error || msg.result.exceptionDetails) reject(Error(msg.error?.message || msg.result.exceptionDetails.exception?.description || 'Settings failed'));
      else resolve(msg.result.result.value);
    };
    socket.send(JSON.stringify({id:++id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  });
}
async function waitFor(condition) {
  for(let i=0;i<80;i++){
    if(await check('Boolean('+condition+')').catch(()=>false))return;
    await sleep(100);
  }
  throw Error('Timed out waiting for '+condition);
}
await waitFor("document.getElementById('settings-library')");
const el = id => "document.getElementById('"+id+"')";
const click = id => check(el(id)+'.click()');
await waitFor(el('command-dialog')+"?.open && document.activeElement==="+el('command-query'));
assert.equal(await check(el('shortcut-palette')+'.value'),'F9');
assert.equal(await check(el('scope-palette')+'.value'),'local');
const searchFor = text => check(el('command-query')+'.value='+JSON.stringify(text)+';'+el('command-query')+".dispatchEvent(new Event('input'))");
assert.equal(await check(el('command-results')+".textContent.includes('Show / hide lyrics')"),false);
await searchFor('Fixture');
await waitFor(el('command-results')+".textContent.includes('Fixture')");
await searchFor('Open Settings');
await check("document.querySelector('[data-command=settings]').click()");
await waitFor('!'+el('command-dialog')+'.open');
assert.equal(await check("location.hash"),'');
const shortcut = () => check("document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'k',cancelable:true}))");
await shortcut();
await waitFor(el('command-dialog')+'.open');
await check("document.querySelector('[data-command=repeat]').click()");
await waitFor('!'+el('command-dialog')+'.open');
await shortcut();
await waitFor(el('command-dialog')+'.open');
await click('command-close');
await waitFor('!'+el('command-dialog')+'.open');
// Exercise local setup, recovery diagnostics and update deferral without
// network checks or changes to the real login entry.
await check("window.mirloRoute('#welcome')");
await waitFor(el('welcome-dialog')+".open");
await click('welcome-next');
await click('welcome-start_hidden');
await click('welcome-skip');
assert.equal(await check(el('start_hidden')+'.checked'),false);
await check(el('accessibility')+'.open=true');
await click('high_contrast');
await waitFor("document.documentElement.dataset.contrast==='true'");
await click('high_contrast');
await waitFor("document.documentElement.dataset.contrast==='false'");
await check("window.mirloRoute('#updates')");
await waitFor(el('updates')+".open");
assert.match(await check(el('updates')+'.textContent'),/first launch/);
await click('defer-update');
await waitFor(el('defer-update')+".textContent.includes('Resume')");
await click('defer-update');
await waitFor(el('defer-update')+".textContent.includes('24 hours')");
await check(el('diagnostics-refresh')+".closest('details').open=true");
await waitFor(el('extension-health')+'.children.length===20');
assert.match(await check(el('support-summary')+'.value'),/Safe mode/);
assert.doesNotMatch(await check(el('support-summary')+'.value'),/Fixture|abcdefghijk/);
await check(el('category')+".value='';"+el('category')+".dispatchEvent(new Event('change'))");
const done = "document.querySelector('#settings-library fieldset:enabled')";
await check(el('settings-library')+'.open=true');
await sleep(200);
await waitFor(done);
await check(el('settings-profile-name')+".value='Before'");
await click('settings-profile-create');
await waitFor(el('settings-source')+".value==='1'");
await click('tray_title');
await waitFor(el('tray_title')+'.disabled===false');
await click('settings-review');
await waitFor(el('settings-apply')+'.hidden===false');
assert.match(await check(el('settings-preview')+'.textContent'),/Yes \u2192 No/);
await click('settings-apply');
await waitFor(el('tray_title')+'?.checked===false && '+el('status')+".textContent.includes('backup is available')");
assert.equal(await check(el('command-dialog')+'?.open===true'),false);
await check(el('settings-library')+'.open=true');
await waitFor(el('settings-source')+'.options.length===3');
await check(el('settings-source')+".value='2';"+el('settings-source')+".dispatchEvent(new Event('change'))");
await click('settings-review');
await waitFor(el('settings-apply')+'.hidden===false');
await click('settings-apply');
await waitFor(el('tray_title')+'?.checked===true && '+el('status')+".textContent.includes('backup is available')");
await check(el('settings-storage')+'.open=true');
await waitFor(el('storage-cache'));
for (const action of ['cache','logs','lyricChoices']) {
  await click('storage-'+action);
  await click('storage-confirm-ok');
  await waitFor("document.querySelector('#settings-storage fieldset:enabled')");
  const result = await check(el('status')+'.textContent');
  assert.match(result,action==='lyricChoices' ? /outside discreet and recovery/ : /Cleanup requested/);
}
await click('library-switch');
await waitFor(el('music')+".textContent.includes('Save the current track')");
await click('music-history');
await waitFor(el('music')+".textContent.includes('1:13')");
const row="#music .music-line:not(.music-now .music-line)";
const press=(selector)=>check('document.querySelector('+JSON.stringify(selector)+').click()');
await press(row+' .music-actions button');
await waitFor("document.querySelector('#music .music-line button[aria-pressed=true]')");
await click('music-clear');
await click('music-confirm');
await waitFor(el('music')+".textContent.includes('No listens recorded')");
await click('music-favorite');
await waitFor(el('music')+".textContent.includes('Fixture')");
await check(el('music-name')+".value='Commute'");
await click('music-create');
await waitFor(el('music-collections')+".value==='collection:Commute'");
await click('music-all');
await waitFor(el('music')+".textContent.includes('Fixture')");
await press(row+' .music-actions button:last-child');
await press(row+' .music-collections input');
await waitFor("document.querySelector('#music fieldset:enabled')");
await check(el('music-save-link')+".value='https://music.youtube.com/playlist?list=PL123&si=private'");
await check(el('music-title')+".value='Local list'");
await click('music-add');
await waitFor(el('music')+".textContent.includes('Local list')");
await check("location.hash='library';location.reload()");
await sleep(300);
await waitFor(el('music')+"?.textContent.includes('Local list')");
assert.equal(await check(el('music')+'.hidden'),false);
await click('library-switch');
await waitFor(el('music')+'.hidden');
await check("location.hash='commands';location.reload()");
await sleep(300);
await waitFor(el('command-dialog')+'?.open');
await click('command-close');
for (let i=0; i<60; i++) {
  const pages=await fetch(base+'/json/list').then(r=>r.json());
  if (!pages.some(p=>p.url.startsWith('http://tauri.localhost/settings.html'))) break;
  if (i===59) throw Error('Temporary palette window stayed open');
  await sleep(100);
}
socket.close();
clearTimeout(timer);
'@ | node --input-type=module - $port
    if ($LASTEXITCODE) { throw 'Settings smoke test failed.' }
    $config = Get-Content -LiteralPath (Join-Path $dir.FullName 'config.json') -Raw | ConvertFrom-Json
    $library = Get-Content -LiteralPath (Join-Path $dir.FullName 'settings-library.json') -Raw | ConvertFrom-Json -AsHashtable
    if (!$config.tray_title -or $config.lyric_offsets.sample -ne 250 -or $library.backups.Count -ne 2) {
        throw 'Settings were not preserved.'
    }
    $music = Get-Content -LiteralPath $musicPath -Raw | ConvertFrom-Json -AsHashtable
    if ($music.history.Count -or $music.saved.Count -ne 2 -or !$music.saved[0].favorite -or
        $music.saved[0].collections[0] -ne 'Commute' -or
        $music.saved[1].item.link -ne 'https://music.youtube.com/playlist?list=PL123') {
        throw 'Music library did not persist.'
    }
    if (($library | ConvertTo-Json -Depth 50) -match 'abcdefghijk') { throw 'History leaked into settings.' }
    Write-Host 'WebView2 setup, accessibility, updates, extension status, palette shortcut, search, actions, settings, backup, restore, cache, log cleanup, recovery, music library and history passed.'
} finally {
    if ($process) {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
    $temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    if ($dir.Parent.FullName -eq $temp -and $dir.Name.StartsWith('mirlo-preferences-')) {
        for ($i=0; $i -lt 10; $i++) {
            Start-Sleep -Milliseconds 500
            try {
                if (!(Test-Path -LiteralPath $dir.FullName)) { break }
                $item = Get-Item -LiteralPath $dir.FullName
                if ($item.FullName -ne $dir.FullName -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    throw 'Unexpected test directory'
                }
                Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction Stop
                break
            } catch { if ($i -eq 9) { Write-Warning 'Temporary test profile still in use.' } }
        }
    }
}
