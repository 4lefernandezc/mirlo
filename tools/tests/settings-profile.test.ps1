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
        update_check = $false
        notifications = $false
        discord_rpc = $false
        resume_playback = $false
        lyric_offsets = @{ sample = 250 }
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir.FullName 'config.json') -Encoding utf8
    $process = Start-Process @launch -ArgumentList '--settings','--safe-mode'
    @'
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
const timer = setTimeout(()=>{ console.error('Settings smoke test timed out'); process.exit(1); }, 50000);
const base = 'http://127.0.0.1:' + process.argv[2];
let target;
for (let n=0; n<100 && !target; n++) {
  const pages = await fetch(base+'/json/list').then(r=>r.json()).catch(()=>[]);
  target=pages.find(p=>p.url==='http://tauri.localhost/settings.html');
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
socket.close();
clearTimeout(timer);
'@ | node --input-type=module - $port
    if ($LASTEXITCODE) { throw 'Settings smoke test failed.' }
    $config = Get-Content -LiteralPath (Join-Path $dir.FullName 'config.json') -Raw | ConvertFrom-Json
    $library = Get-Content -LiteralPath (Join-Path $dir.FullName 'settings-library.json') -Raw | ConvertFrom-Json -AsHashtable
    if (!$config.tray_title -or $config.lyric_offsets.sample -ne 250 -or $library.backups.Count -ne 2) {
        throw 'Settings were not preserved.'
    }
    Write-Host 'WebView2 profile, preview, backup, restore, disk cache, log cleanup and recovery mode passed.'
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
