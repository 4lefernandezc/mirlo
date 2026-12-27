"""Exercise the combined renderer in ephemeral WebKitGTK with no network or account."""
import json
from pathlib import Path
import re
import sys

from test_web_audio import run_page


ROOT = Path(__file__).resolve().parents[2] / "app/src-tauri"


def player_page():
    registry = (ROOT / "src/plugins.rs").read_text(encoding="utf-8")
    ids = re.findall(r'source: include_str!\("\.\./plugins/([\w-]+)\.js"\)', registry)
    core = (ROOT / "src/bridge.js").read_text(encoding="utf-8")
    plugins = "\n".join(
        f"window.__MIRLO_PLUGINS__.define('{name}', false, () => {{\n"
        + (ROOT / "plugins" / (name + ".js")).read_text(encoding="utf-8")
        + "\n});" for name in ids
    )
    setup = """<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Waiting</title>
<div id="browse-page"></div><div id="right-content"></div><div id="movie_player"><video></video></div>
<script>
window.onerror = message => { document.title = 'Failed ' + message; };
const failures = [];
const ids = __IDS__;
const plugins = Object.fromEntries(ids.map(id => [id, { enabled: ['navigation','synced-lyrics'].includes(id) }]));
let requests = 0;
window.fetch = async () => { requests++; throw Error('Unexpected request'); };
document.getElementById('movie_player').getVideoData = () => ({ video_id:'dummy', title:'Title', author:'Artist' });
window.__MIRLO_BOOT__ = { language: 'es', sandboxFallback: true };
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'get_player_config') return { plugins, discreet: true };
    if (cmd === 'report_player_state') {
      if (args.kind === 'plugin-failed') failures.push(args.data.id);
      return;
    }
    throw Error(cmd);
  }
};
</script><script>
""".replace("__IDS__", json.dumps(ids))
    test = """
</script><script>
(async () => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  await new Promise(resolve => setTimeout(resolve, 100));
  const host = window.__MIRLO_PLUGINS__;
  check(ids.length === 20 && host.ids().join() === ids.join(), 'registration order');
  check(!failures.length, 'extensions ' + failures.join());
  check(host.get('navigation').buttonContainer.isConnected, 'navigation buttons');
  const lyrics = host.get('synced-lyrics');
  check(lyrics.button.isConnected, 'lyrics button');
  lyrics.button.click();
  const body = document.getElementById('mirlo-lyrics-body');
  check(body.textContent.includes('sesión discreta') && getComputedStyle(body).fontSize === '16px',
        'localized discreet lyrics panel');
  check(document.querySelectorAll('.mirlo-lyrics-timing button:disabled').length === 3, 'disabled timing controls');
  check(lyrics.searchButton.disabled && !lyrics.fileButton.disabled, 'private source controls');
  await lyrics.importLyrics(new File(['[00:01.25]Sample'], 'test.lrc'), 'dummy', lyrics.selectionRevision);
  check(body.querySelector('.mirlo-lyrics-line:last-child')?.dataset.time === '1250', 'private LRC');
  await lyrics.importLyrics(new File(['<b>text</b>'], 'test.txt'), 'dummy', lyrics.selectionRevision);
  check(body.textContent === '<b>text</b>' && !body.querySelector('b'), 'plain file is text');
  lyrics.wideButton.click();
  check(lyrics.panel.classList.contains('mirlo-lyrics-wide') && getComputedStyle(body).textAlign === 'center', 'expanded view');
  document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}));
  check(!lyrics.panel.classList.contains('mirlo-lyrics-wide'), 'exit expanded view');
  lyrics.button.click();
  check(host.isDiscreet() && !requests, 'discreet startup');
  const alert = document.querySelector('[role="alert"]');
  check(alert.textContent.includes('sin aislamiento'), 'isolation notice');
  alert.querySelector('button').click();
  check(!alert.isConnected, 'dismiss notice');
  check(!host.get('album-actions'), 'disabled extension executed');
  window.__mirlo.setIdle(true);
  check(!lyrics.nativeObserver && !lyrics.searchCache.size, 'idle cleanup');
  window.__mirlo.setIdle(false);
  check(lyrics.nativeObserver && !requests, 'private wake');
  const player = document.getElementById('movie_player');
  player.getPlayerResponse = () => ({videoDetails:{videoId:'dummy',title:'Title',author:'Artist',lengthSeconds:123}});
  window.fetch = async url => ({ok:true,json:async() => url.includes('track_name=Corrected')
    ? [{id:42,trackName:'Corrected',artistName:'Artist',albumName:'Live',duration:123,syncedLyrics:'[00:02.25]Sample'}] : []});
  window.__mirlo.setDiscreet(false);
  lyrics.button.click();
  lyrics.searchButton.click();
  const fields = lyrics.picker.querySelectorAll('input');
  check(fields[0].value === 'Title' && fields[1].value === 'Artist', 'prefilled metadata');
  fields[0].value = 'Corrected';
  lyrics.picker.querySelector('button').click();
  await new Promise(resolve => setTimeout(resolve, 50));
  const match = lyrics.picker.querySelector(':scope > div > button');
  check(match?.textContent.includes('Live · 2:03 · Sincronizada'), 'manual results ' + lyrics.picker.textContent + ' / ' + lyrics.notice.textContent + ' / ' + lyrics.state);
  match.click();
  check(lyrics.picker.hidden && body.textContent === 'Sample', 'manual choice');
  lyrics.autoButton.click();
  await new Promise(resolve => setTimeout(resolve, 50));
  check(lyrics.state === 'notfound' && !body.querySelector('.mirlo-lyrics-line'), 'automatic selection');
  lyrics.button.click();
  await host.enable('album-actions');
  for (const approve of [false, true]) {
    const result = host.get('album-actions').confirmChanges('Test', true);
    const dialog = document.querySelector('dialog');
    check(dialog.open && dialog.querySelector('button').textContent === 'Cancelar', 'safe default');
    dialog.querySelectorAll('button')[Number(approve)].click();
    check(await result === approve && !dialog.isConnected, 'rating confirmation');
  }
  document.title = 'Passed registration, navigation, lyrics, privacy, warning and rating dialogs';
})().catch(err => { document.title = 'Failed ' + err; });
</script>
"""
    return setup + core + "\nwindow.__MIRLO_PLUGINS__.init(() => {\n" + plugins + "\n});" + test


if __name__ == "__main__":
    sys.exit(run_page(player_page()))
