"""Run the actual Settings page with a local IPC fixture in ephemeral WebKitGTK."""
import json
from pathlib import Path
import re
import sys

from test_web_audio import run_page


APP = Path(__file__).resolve().parents[2] / "app"
UI = APP / "ui"


def settings_page():
    source = (APP / "src-tauri/src/plugins.rs").read_text(encoding="utf-8")
    raw = re.search(r"json!\((\[[\s\S]*?\])\)\s*}", source)[1]
    manifest = json.loads(re.sub(r",\s*([}\]])", r"\1", raw))
    html = (UI / "settings.html").read_text(encoding="utf-8")
    html = re.sub(r'    <script defer src="[^"]+"></script>', "", html)
    html = html.replace('src="mirlo.png"', '')
    scripts = "\n".join((UI / name).read_text(encoding="utf-8") for name in
                        re.findall(r'<script defer src="([^"]+)"', (UI / "settings.html").read_text(encoding="utf-8")))
    setup = """
window.onerror = message => { document.title = 'Failed ' + message; };
const settings = {plugins: {}, reduce_background_usage:true};
window.__TAURI_INTERNALS__ = {
  async invoke(cmd,args) {
    if (cmd === 'get_settings_locale') return 'es';
    if (cmd === 'get_plugin_manifest') return __MANIFEST__;
    if (cmd === 'get_settings_runtime') return {windows: false, restartPending:true,
      diagnostics:{display:'Wayland',sandboxFallback:true,shortcuts:2,failedKeys:['Next track']}};
    if (cmd === 'get_config') return settings;
    if (cmd === 'manage_settings') {
      if (args.request.action === 'list') return {profiles:['Night'],backups:[123456789]};
      if (args.request.action === 'preview') return [
        {category:'General',path:'start_hidden',before:false,after:true},
        {category:'General',path:'desktop_shortcuts.settings',before:null,after:'Ctrl+Alt+T'},
      ];
    }
    if (cmd === 'manage_library') {
      const item={title:'A'.repeat(180),artist:'B'.repeat(120),link:'https://music.youtube.com/watch?v=abcdefghijk',kind:'track'};
      const current={item,saved:true,later:false,favorite:true,collections:[]};
      if (args.query.view==='quick') {
        const text=args.query.search.toLowerCase();
        return {current,entries:[{item,history:false}].filter(e=>e.item.title.toLowerCase().includes(text)),
          collections:['C'.repeat(48)].filter(s=>s.toLowerCase().includes(text))};
      }
      return {current,entries:[{...current,listen:{id:1,milliseconds:87000,started:1000,outcome:'skipped'},plays:3}],
        collections:['C'.repeat(48)],recording:true,history:1,days:30,total:1,page:0,pages:1};
    }
    if (cmd === 'manage_storage') return {total:4096,cache:1024,settings:512,other:2560,logs:0,
      temporary:0,library:0,music:0,offsets:0,extensions:[{id:'user-theme',bytes:250}]};
    if (cmd === 'get_sleep_timer') return {id:0, mode:'off'};
    if (cmd === 'patch_settings') {
      Object.assign(settings.plugins, args.patch.plugins || {});
      for (const key of ['high_contrast','reduce_motion','settings_scale']) if(key in args.patch) settings[key]=args.patch[key];
      return settings;
    }
    throw Error(cmd);
  }
};
""".replace("__MANIFEST__", json.dumps(manifest))
    test = """
(async () => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const el = id => document.getElementById(id);
  await new Promise(resolve=>setTimeout(resolve,100));
  check(document.documentElement.lang === 'es', 'language');
  check(!el('restart').hidden, 'restart reminder');
  check(document.querySelectorAll('article[data-plugin]').length === 20, 'extension count');
  check(!el('notifications') && el('notice').textContent.includes('X11'), 'platform notice');
  check(window.innerWidth === 640, 'unexpected test viewport ' + innerWidth);
  await window.mirloRoute('#welcome');
  check(el('welcome-dialog').open && document.activeElement.id==='welcome-heading', 'welcome focus');
  check(!el('welcome-discord_rpc') && el('welcome-language'), 'platform setup');
  el('welcome-next').click();
  el('welcome-close_to_tray').click();
  el('welcome-skip').click();
  check(!el('welcome-dialog').open && !settings.close_to_tray,'skip without write');
  el('accessibility').open=true;
  el('high_contrast').click();
  el('reduce_motion').click();
  el('settings-scale').value='150';
  el('settings-scale').dispatchEvent(new Event('change'));
  await new Promise(resolve=>setTimeout(resolve,60));
  check(document.documentElement.dataset.contrast==='true' && document.documentElement.dataset.motion==='reduce','visual aids');
  check(getComputedStyle(document.body).fontSize==='21px' && getComputedStyle(el('reload')).transitionDuration==='0s','size and motion');
  check(document.documentElement.scrollWidth<=innerWidth,'scaled layout');
  el('settings-scale').value='100';
  el('settings-scale').dispatchEvent(new Event('change'));
  await new Promise(resolve=>setTimeout(resolve,40));
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,cancelable:true}));
  check(document.activeElement===el('search'),'keyboard search focus');
  el('search').value='alto contraste';
  el('search').dispatchEvent(new Event('input'));
  el('search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
  check(document.activeElement===el('accessibility').querySelector('summary'),'keyboard search jump');
  el('category').value='';
  el('category').dispatchEvent(new Event('change'));
  check(document.documentElement.scrollWidth <= window.innerWidth, 'horizontal overflow');
  el('settings-library').open = true;
  el('settings-storage').open = true;
  await new Promise(resolve => setTimeout(resolve,80));
  check(el('settings-source').options.length === 3, 'profiles and backups');
  el('settings-source').value = '1';
  el('settings-source').dispatchEvent(new Event('change'));
  el('settings-review').click();
  await new Promise(resolve => setTimeout(resolve,40));
  check(el('settings-preview').textContent.includes('No → Sí') && !el('settings-apply').hidden, 'localized preview');
  el('import-General').click();
  check(el('settings-apply').hidden, 'old preview unavailable');
  el('storage-cache').click();
  check(el('storage-confirm-ok').offsetWidth && el('storage-logs').disabled, 'storage confirmation');
  el('storage-confirm-cancel').click();
  check(!el('storage-confirm-ok').offsetWidth, 'clear canceled');
  check(document.documentElement.scrollWidth <= window.innerWidth, 'manager overflow');
  const preview = el('theme-preview');
  const palette = document.querySelector('[data-plugin="user-theme"] [data-path="preset"]');
  palette.value = 'light';
  palette.dispatchEvent(new Event('input'));
  check(getComputedStyle(preview).color === 'rgb(25, 31, 43)', 'preview ink');
  check(preview.offsetWidth > 320 && preview.offsetHeight > 80, 'preview geometry');
  document.querySelector('.theme-exchange').open = true;
  el('theme-export').click();
  const theme = JSON.parse(el('theme-json').value);
  check(theme.theme.preset === 'light', 'theme export');
  theme.theme.preset = 'dark';
  el('theme-json').value = JSON.stringify(theme);
  el('theme-import').click();
  await new Promise(resolve => setTimeout(resolve,40));
  check(palette.value === 'dark' && settings.plugins['user-theme'].preset === 'dark', 'theme import');
  el('theme-album').click();
  check(el('category').value === 'Appearance' && document.querySelector('[data-plugin="album-color-theme"]').offsetHeight, 'album link');
  el('theme-video').click();
  check(el('category').value === 'Playback' && document.querySelector('[data-plugin="video-toggle"]').offsetHeight, 'video link');
  el('category').value = '';
  el('category').dispatchEvent(new Event('change'));
  check(document.documentElement.scrollWidth <= innerWidth, 'theme overflow');
  const slider = el('eq-band-0');
  const rect = slider.getBoundingClientRect();
  check(rect.height > 100 && rect.width < 45, 'band geometry');
  slider.value = '2.5';
  slider.dispatchEvent(new Event('change'));
  await new Promise(resolve => setTimeout(resolve,40));
  check(settings.plugins.equalizer.bands[0] === 2.5, 'band save');
  el('reset-equalizer').click();
  const warning = el('cancel-reset-equalizer').parentNode.querySelector('small');
  check(warning.offsetWidth > 0 && warning.textContent.includes('perfiles'), 'profile removal warning');
  check(document.documentElement.scrollWidth <= innerWidth, 'reset overflow');
  el('cancel-reset-equalizer').click();
  check(!warning.offsetWidth && slider.value === '2.5', 'reset canceled');
  check(el('reduce_background_usage').checked, 'background preference');
  el('timer-preset').value = 'custom';
  el('timer-preset').dispatchEvent(new Event('change'));
  check(el('timer-custom').offsetWidth > 0, 'custom timer');
  el('search').value='ecualizador';
  el('search').dispatchEvent(new Event('input'));
  check(slider.offsetHeight > 0 && !el('timer-custom').offsetWidth, 'filter');
  await window.mirloLibrary(true);
  check(!el('preferences').offsetWidth && el('music').offsetWidth, 'open library');
  check(el('music').textContent.includes('Escuchar después'), 'library localization');
  check(document.documentElement.scrollWidth <= innerWidth, 'library overflow');
  el('music-history').click();
  await new Promise(resolve=>setTimeout(resolve,40));
  check(el('music-record').checked && el('music').textContent.includes('1:27'), 'history');
  document.querySelector('#music .music-now .music-actions button:last-child').click();
  check(document.documentElement.scrollWidth <= innerWidth, 'history overflow');
  await window.mirloLibrary(false);
  check(!el('music').offsetWidth && slider.offsetWidth, 'return to settings');
  const shortcut=()=>document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'k',bubbles:true,cancelable:true}));
  check(!el('command-dialog'), 'palette should be lazy');
  shortcut();
  await new Promise(resolve=>setTimeout(resolve,40));
  const commands=el('command-dialog'), field=el('command-query');
  check(commands.open && document.activeElement===field, 'command focus');
  check(commands.getBoundingClientRect().bottom<=innerHeight && commands.scrollWidth<=commands.clientWidth, 'palette size');
  check(field.getAttribute('aria-activedescendant')==='command-result-0','first result');
  field.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
  check(field.getAttribute('aria-activedescendant')==='command-result-1','navigate commands');
  field.value='ecualizador';
  field.dispatchEvent(new Event('input'));
  await new Promise(resolve=>setTimeout(resolve,150));
  const equalizer=Array.from(el('command-results').querySelectorAll('[role=option]')).find(e=>e.textContent.startsWith('Ecualizador'));
  check(equalizer && field.getBoundingClientRect().width>300,'palette search');
  equalizer.click();
  await new Promise(resolve=>setTimeout(resolve,40));
  check(!commands.open && slider.offsetWidth && el('category').value==='Sound','jump to sound');
  shortcut();
  field.value='cambiar tema';
  field.dispatchEvent(new Event('input'));
  await new Promise(resolve=>setTimeout(resolve,130));
  const chosen=el(field.getAttribute('aria-activedescendant')).textContent;
  check(chosen.startsWith('Tema personalizado'),'selected theme result '+chosen);
  field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true}));
  await new Promise(resolve=>setTimeout(resolve,40));
  check(!commands.open && el('category').value==='Appearance' && palette.offsetWidth,'theme command');
  shortcut();
  commands.dispatchEvent(new Event('cancel',{cancelable:true}));
  check(!commands.open && !field.value,'clear dismissed commands');
  document.title = 'Passed Settings layout and interaction at ' + window.innerWidth + 'px';
})().catch(err=>{document.title='Failed ' + err;});
"""
    return html.replace("</body>", "<script>" + setup + scripts + "\n" + test + "</script></body>")


if __name__ == "__main__":
    sys.exit(run_page(settings_page(), 640, 480))
