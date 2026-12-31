import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const ui = (name) => readFileSync(new URL(`../../app/ui/${name}`, import.meta.url), 'utf8');
const manifestSource = readFileSync(new URL('../../app/src-tauri/src/plugins.rs', import.meta.url), 'utf8');
const manifest = JSON.parse(manifestSource.match(/json!\((\[[\s\S]*?\])\)\s*}/)[1].replace(/,\s*([}\]])/g, '$1'));
const copy = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(setImmediate);

test('Settings defaults and bounds match every registered extension', () => {
  for (const entry of manifest) {
    assert.ok(['General','Playback','Appearance','Integrations','Sound'].includes(entry.category));
    assert.equal(entry.platform,'all');
    assert.equal(entry.reloadNeeded,true);
    const script = readFileSync(new URL(`../../app/src-tauri/plugins/${entry.id}.js`, import.meta.url), 'utf8');
    let defaults;
    vm.runInNewContext(script, {
      __MIRLO_PLUGINS__: { register(id, def) {
        assert.equal(id, entry.id);
        defaults = def.defaults;
      } },
    });
    assert.equal(defaults.enabled, entry.enabled, entry.id);
    for (const option of entry.options || []) {
      const actual = option.path.reduce((object, key) => object?.[key], defaults);
      const label = `${entry.id}.${option.path.join('.')}`;
      const expected = option.path[0] === 'globalShortcuts' ? 'restart' : entry.id === 'equalizer' ? 'live' : 'reload';
      assert.equal(option.apply || 'reload', expected, label);
      assert.equal(typeof actual, ['select','textarea'].includes(option.type) ? 'string' : option.type, label);
      assert.equal(actual, option.default, label);
      if (option.type === 'number') assert.ok(actual >= option.min && actual <= option.max, label);
      if (option.type === 'select') assert.ok(option.choices.includes(actual), label);
    }
  }
});

test('runtime and timer controls stay local to the Settings window', () => {
  const permissions = (name) => JSON.parse(readFileSync(
    new URL(`../../app/src-tauri/capabilities/${name}.json`, import.meta.url), 'utf8'
  )).permissions;
  const player = permissions('main');
  const settings = permissions('settings');
  assert.deepEqual(player, ['allow-get-player-config','allow-set-plugin-config','allow-lyrics-timing','allow-report-player-state','allow-open-settings']);
  for (const cmd of ['get-config', 'manage-settings', 'manage-storage', 'manage-library', 'inspect-extensions', 'show-guide', 'update-action', 'palette-action', 'get-settings-runtime', 'patch-settings', 'get-sleep-timer', 'set-sleep-timer', 'restart-app','set-session-mode','reset-plugin','reload-player']) {
    assert.ok(settings.includes(`allow-${cmd}`));
    assert.ok(!player.includes(`allow-${cmd}`));
  }
});

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this.value = '';
    this.checked = false;
    this.disabled = false;
  }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return (this.text ?? '') + this.children.map((c) => c.textContent).join(' '); }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { children.forEach((c) => this.appendChild(c)); }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  focus() { this.focused = true; }
  showModal() { this.open=true; }
  close() { this.open=false; }
  scrollIntoView() { this.scrolled=true; }
  select() { this.selected = true; }
  querySelector(selector) {
    const path = selector.match(/data-path="([^"]+)"/)?.[1];
    return path && descendants(this).find(node => node.dataset.path === path);
  }
  async fire(type, fields = {}) {
    await Promise.all((this.listeners[type] || []).map((fn) => fn({
      target: this, preventDefault() {}, stopPropagation() {}, ...fields,
    })));
  }
  checkValidity() {
    if (this.type !== 'number') return true;
    return (!this.required || this.value !== '') && Number.isFinite(Number(this.value)) &&
      (this.min === undefined || Number(this.value) >= Number(this.min)) &&
      (this.max === undefined || Number(this.value) <= Number(this.max));
  }
}
const descendants = (root) => [root, ...root.children.flatMap(descendants)];

async function load(language = 'es', runtime = { windows: true, restartPending: false }) {
  const root = new Element('html');
  const ids = {};
  for (const id of ['reload', 'restart', 'notice', 'status', 'search', 'category', 'enabled-only', 'groups', 'empty', 'commands', 'music', 'library-switch', 'settings-title', 'settings-subtitle']) {
    ids[id] = root.appendChild(new Element('div'));
    ids[id].id = id;
  }
  const backend = {
    config: { version: 4, reduce_background_usage:true, plugins: { 'precise-volume': { enabled: false, steps: 1, savedVolume: 37 } } },
    calls: [], failNext: false, saveError: null, pending: 0, maxPending: 0,
    timer: { id: 0, mode: 'off' }, timerError: null, timerReadDelay: null,
  };
  function merge(target, patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        merge(target[key] ||= {}, value);
      } else target[key] = value;
    }
  }
  const window = { location:{reload(){backend.reloaded=true;}}, addEventListener(name, fn) {
    const first=this['on'+name];
    this['on'+name]=first ? (...args)=>Promise.all([first(...args),fn(...args)]) : fn;
  }, __TAURI_INTERNALS__: { async invoke(cmd, args) {
    backend.calls.push({ cmd, args: args && copy(args) });
    if (cmd === 'manage_settings' || cmd === 'manage_storage' || cmd === 'manage_library') return backend.manage(cmd,copy(args));
    if (cmd === 'show_guide') {
      if (backend.guideUnavailable) throw Error();
      return;
    }
    if (cmd === 'inspect_extensions') return backend.health || {};
    if (cmd === 'update_action') {
      if (args.action === 'check') return null;
      return {phase:'idle',after:args.action === 'later' ? Date.now()+86400000 : 0};
    }
    if (cmd === 'get_settings_locale') return language;
    if (cmd === 'get_settings_runtime') return copy(runtime);
    if (cmd === 'get_plugin_manifest') return copy(manifest);
    if (cmd === 'get_config') return copy(backend.config);
    if (cmd === 'reload_player') return;
    if (cmd === 'set_session_mode') {
      if (backend.sessionPending) await backend.sessionPending;
      runtime[args.mode] = args.enabled;
      return;
    }
    if (cmd === 'reset_plugin') {
      delete backend.config.plugins[args.pluginId];
      return copy(backend.config);
    }
    if (cmd === 'restore_session') {backend.recovered=true;return;}
    if (cmd === 'palette_action') {
      if (backend.commandError) throw Error();
      return;
    }
    if (cmd === 'open_music_link') {
      if (backend.linkError) throw Error();
      backend.opened = args.link;
      return;
    }
    if (cmd === 'restart_app') { backend.restartPendingSaves = backend.pending; return; }
    if (cmd === 'get_sleep_timer') {
      const result = copy(backend.timer);
      if (backend.timerReadDelay) await backend.timerReadDelay;
      return result;
    }
    if (cmd === 'set_sleep_timer') {
      if (backend.timerError) throw backend.timerError;
      if (args.preset === 'extend') {
        backend.timer.endsAt += 600000;
        backend.timer.id++;
        return copy(backend.timer);
      }
      backend.timer = { id: backend.timer.id + 1, mode: args.preset === 'off' ? 'off' :
        args.preset === 'track' ? 'track' : 'minutes',
        fade: args.fade, endsAt: Date.now() + Number(args.preset) * 60_000 };
      return copy(backend.timer);
    }
    if (cmd === 'patch_settings') {
      backend.pending++;
      backend.maxPending = Math.max(backend.maxPending, backend.pending);
      await flush();
      backend.pending--;
      if (backend.failNext) { backend.failNext = false; throw new Error('disk unavailable'); }
      if (backend.saveError) { const error = backend.saveError; backend.saveError = null; throw error; }
      merge(backend.config, copy(args.patch));
      const volume = backend.config.plugins['precise-volume'];
      if (args.patch.language) runtime.restartPending = true;
      if (args.patch.media_shortcuts || args.patch.plugins?.['precise-volume']) {
        runtime.restartPending = !!backend.config.media_shortcuts ||
          !!(volume?.enabled && volume.globalShortcuts?.volumeUp);
      }
      return copy(backend.config);
    }
    throw new Error(`Unexpected command: ${cmd}`);
  } } };
  const document = {
    addEventListener(name, fn) { this["on"+name]=fn; },
    documentElement: root, body:root,
    getElementById: (id) => ids[id] || descendants(root).find((node) => node.id === id),
    createElement: (tag) => new Element(tag),
    querySelectorAll: () => [],
  };
  const intervals = [];
  const context = vm.createContext({ window, document, console, setTimeout, clearTimeout, setInterval: (fn) => intervals.push(fn),
    clearInterval: id => { intervals[id - 1] = null; } });
  vm.runInContext(ui('settings-i18n.js'), context);
  vm.runInContext(ui('settings-controls.js'), context);
  vm.runInContext(ui('experience.js'), context);
  vm.runInContext(ui('equalizer.js'), context);
  vm.runInContext(ui('theme-editor.js'), context);
  vm.runInContext(ui('settings-manager.js'), context);
  vm.runInContext(ui('music-library.js'), context);
  vm.runInContext(ui('command-palette.js'), context);
  vm.runInContext(ui('settings.js'), context);
  await flush();
  const plugin = (id) => descendants(root).find((node) => node.dataset.plugin === id);
  const control = (id, path) => descendants(plugin(id)).find((node) =>
    path ? node.dataset.path === path : node.type === 'checkbox' && !node.dataset.path);
  return { root, ids, backend, window, document, plugin, control, intervals };
}

test('Spanish covers every manifest label and value; unsupported languages fall back to English', async () => {
  const es = await load('es');
  const dictionary = es.window.__MIRLO_SETTINGS_ES__;
  for (const plugin of manifest) {
    for (const text of [plugin.name, plugin.description, ...(plugin.options || []).flatMap((o) => [o.label, ...(o.choices || [])])]) {
      assert(Object.hasOwn(dictionary, text), `Missing Spanish translation: ${text}`);
    }
  }
  assert.equal(es.document.documentElement.lang, 'es');
  assert.equal(es.document.title, 'Mirlo - Ajustes');
  assert.match(es.plugin('precise-volume').textContent, /Volumen preciso/);
  const other = await load('fr');
  assert.equal(other.document.documentElement.lang, 'en');
  assert.equal(other.document.title, 'Mirlo - Settings');
  assert.match(other.plugin('precise-volume').textContent, /Precise volume/);
});

test('smart pause and session controls are opt-in with discreet recovery blocked',async()=>{
  const runtime={windows:true,canRestore:true};
  const {document,backend,window}=await load('es',runtime);
  for(const key of ['pause_lock','pause_sleep','pause_output','resume_unlock','resume_wake','resume_output','restore_context','restore_section']){
    const control=document.getElementById(key);
    assert.equal(control.checked,false);
    control.checked=true;
    await control.fire('change');
    assert.equal(backend.config[key],true);
  }
  const restore=document.getElementById('restore-session');
  await restore.fire('click');
  assert.equal(backend.recovered,true);
  runtime.discreet=true;
  await window.onfocus();
  assert.equal(restore.disabled,true);
  for(const key of ['markA','markB','clearAB'])assert.ok(document.getElementById('shortcut-'+key));
});

test('desktop fields use independent patches and only clear successful links',async()=>{
  const {backend,document,ids} = await load('es');
  const get = id => document.getElementById(id);
  for (const id of ['autostart','start_hidden','login_resume']) {
    get(id).checked = true;
    await get(id).fire('change');
    assert.equal(backend.config[id],true);
  }
  get('scope-mute').value = 'local';
  await get('scope-mute').fire('change');
  get('shortcut-mute').value = 'Ctrl+M';
  await get('shortcut-mute').fire('change');
  assert.deepEqual(backend.config.desktop_shortcuts,{mute:'Ctrl+M'});
  assert.deepEqual(backend.config.local_shortcuts,{mute:true});
  const link = get('music-link');
  link.value = 'invalid';
  backend.linkError = true;
  await get('open-link').fire('click');
  assert.equal(link.value,'invalid');
  assert.match(ids.status.textContent,/No se pudo abrir/);
  backend.linkError = false;
  link.value = ' https://music.youtube.com/watch?v=id ';
  await get('open-link').fire('click');
  assert.equal(backend.opened,'https://music.youtube.com/watch?v=id');
  assert.equal(link.value,'');
});

test('rapid toggle, options and general edits are serialized field patches, not stale snapshots', async () => {
  const { backend, control, document } = await load();
  const toggle = control('precise-volume');
  toggle.checked = true;
  const first = toggle.fire('change');
  const steps = control('precise-volume', 'steps');
  steps.value = '2';
  const second = steps.fire('change');
  const up = document.getElementById('shortcut-volumeUp');
  up.value = 'Ctrl+Alt+ArrowUp';
  const third = up.fire('change');
  const notifications = document.getElementById('notifications');
  notifications.checked = true;
  const fourth = notifications.fire('change');
  backend.config.plugins['precise-volume'].savedVolume = 51;
  await Promise.all([first, second, third, fourth]);
  assert.deepEqual(backend.config.plugins['precise-volume'], {
    enabled: true, steps: 2, savedVolume: 51, globalShortcuts: { volumeUp: 'Ctrl+Alt+ArrowUp' },
  });
  assert.equal(backend.config.notifications, true);
  assert.equal(backend.maxPending, 1);
  assert.deepEqual(backend.calls.filter((c) => c.cmd === 'patch_settings')[0].args.patch,
    { plugins: { 'precise-volume': { enabled: true } } });
});

test('a failed save restores the control and does not poison later saves', async () => {
  const { backend, control, ids } = await load();
  backend.failNext = true;
  const toggle = control('precise-volume');
  toggle.checked = true;
  await toggle.fire('change');
  assert.equal(toggle.checked, false);
  assert.equal(backend.config.plugins['precise-volume'].enabled, false);
  assert.equal(ids.status.dataset.error, 'true');
  assert.match(ids.status.textContent, /No se pudo guardar/);
  const steps = control('precise-volume', 'steps');
  steps.value = '3';
  await steps.fire('change');
  assert.equal(backend.config.plugins['precise-volume'].steps, 3);
  assert.equal(ids.status.dataset.error, 'false');
});

test('invalid numeric input does not save, and raw select values survive localization', async () => {
  const { backend, control } = await load();
  const steps = control('precise-volume', 'steps');
  steps.value = '200';
  await steps.fire('change');
  assert.equal(backend.config.plugins['precise-volume'].steps, 1);
  assert.equal(steps.value, 1);
  steps.value = '0';
  await steps.fire('change');
  assert.equal(backend.config.plugins['precise-volume'].steps, 1);
  assert.equal(steps.value, 1);
  const palette = control('user-theme', 'preset');
  palette.value = 'forest';
  await palette.fire('change');
  assert.equal(backend.config.plugins['user-theme'].preset, 'forest');
});

test('Linux hides Windows integrations and a pending restart survives reopening Settings', async () => {
  const { ids, document } = await load('es', { windows: false, restartPending: true });
  assert.equal(document.getElementById('notifications'), undefined);
  assert.equal(document.getElementById('discord_rpc'), undefined);
  assert.match(ids.status.textContent, /Reinicia Mirlo/);
  await document.getElementById('timer-start').fire('click');
  assert.match(ids.status.textContent, /Reinicia Mirlo/);
});

test('restart outranks reload and immediate saves until the binding change is reverted', async () => {
  const { ids, document, control } = await load();
  const key = document.getElementById('shortcut-volumeUp');
  key.value = 'Ctrl+Alt+ArrowUp';
  await key.fire('change');
  const toggle = control('precise-volume');
  toggle.checked = true;
  await toggle.fire('change');
  assert.match(ids.status.textContent, /Reinicia Mirlo/);
  await document.getElementById('notifications').fire('change');
  assert.match(ids.status.textContent, /Reinicia Mirlo/);
  await ids.reload.fire('click');
  assert.match(ids.status.textContent, /Reinicia Mirlo/);
  toggle.checked = false;
  await toggle.fire('change');
  assert.match(ids.status.textContent, /Requiere recargar/);
  await ids.reload.fire('click');
  assert.doesNotMatch(ids.status.textContent, /Requiere recargar|Reinicia Mirlo/);
});

test('search ignores accents, categories and enabled-only filters compose, and empty state is visible', async () => {
  const { ids, plugin, document } = await load();
  ids.search.value = 'ecualizador';
  await ids.search.fire('input');
  assert.equal(plugin('equalizer').hidden, false);
  assert.equal(plugin('precise-volume').hidden, true);
  ids['enabled-only'].checked = true;
  await ids['enabled-only'].fire('change');
  assert.equal(plugin('equalizer').hidden, true);
  // The player-only palette now enables the shortcuts card, which mentions EQ.
  assert.equal(document.getElementById('media-shortcuts').hidden,false);
  ids.search.value='preamplif';
  await ids.search.fire('input');
  assert.equal(ids.empty.hidden, false);
  ids.search.value = 'navegacion';
  ids['enabled-only'].checked = false;
  ids.category.value = 'Appearance';
  await ids.search.fire('input');
  assert.equal(plugin('navigation').hidden, false);
  ids.category.value = 'Sound';
  await ids.category.fire('change');
  assert.equal(plugin('navigation').hidden, true);
});

test('sleep timer uses runtime commands, updates its countdown and cancels without writing preferences', async () => {
  const { backend, document, intervals } = await load();
  const get = (id) => document.getElementById(id);
  assert.equal(get('timer-cancel').disabled, true);
  get('timer-preset').value = '30';
  await get('timer-start').fire('click');
  assert.match(get('timer-countdown').textContent, /^30:00$/);
  assert.equal(get('timer-cancel').disabled, false);
  backend.timer = { ...backend.timer, mode: 'off' };
  intervals[0]();
  await flush();
  assert.equal(get('timer-cancel').disabled, true);
  get('timer-preset').value = 'track';
  await get('timer-start').fire('click');
  assert.equal(get('timer-countdown').textContent, 'Al terminar esta canción');
  await get('timer-cancel').fire('click');
  assert.equal(backend.timer.mode, 'off');
  assert.equal(backend.calls.filter((c) => c.cmd === 'patch_settings').length, 0);
});

test('timer errors are translated and a delayed poll cannot overwrite a newly armed timer', async () => {
  const { backend, document, intervals, ids } = await load();
  const get = (id) => document.getElementById(id);
  backend.timerError = 'Choose a loaded track first.';
  get('timer-preset').value = 'track';
  await get('timer-start').fire('click');
  assert.match(ids.status.textContent, /Elige primero una canción cargada/);
  assert.equal(get('timer-start').disabled, false);
  backend.timerError = null;
  get('timer-preset').value = '15';
  await get('timer-start').fire('click');
  get('timer-preset').value = 'track';
  let resolve;
  backend.timerReadDelay = new Promise((done) => { resolve = done; });
  intervals[0]();
  await get('timer-start').fire('click');
  resolve();
  await flush();
  assert.equal(get('timer-countdown').textContent, 'Al terminar esta canción');
});

test('playback shortcut edits are queued field patches, support clearing and require restart', async () => {
  const { backend, document, ids } = await load();
  const play = document.getElementById('shortcut-play_pause');
  const next = document.getElementById('shortcut-next');
  assert.equal(play.value, 'Ctrl+Alt+Space');
  assert.equal(next.value, 'Ctrl+Alt+ArrowRight');
  assert.equal(play.maxLength, 128);
  play.value = '  Ctrl+Alt+P  ';
  const first = play.fire('change');
  next.value = '';
  await Promise.all([first, next.fire('change')]);
  assert.deepEqual(backend.config.media_shortcuts, { play_pause: 'Ctrl+Alt+P', next: '' });
  assert.equal(backend.config.plugins['precise-volume'].savedVolume, 37);
  assert.equal(backend.maxPending, 1);
  assert.match(ids.status.textContent, /Reinicia Mirlo/);
  ids.search.value = 'siguiente cancion';
  await ids.search.fire('input');
  assert.equal(document.getElementById('media-shortcuts').hidden, false);
});

test('native shortcut errors are localized and restore the last saved binding', async () => {
  const { backend, document, ids } = await load();
  const next = document.getElementById('shortcut-next');
  for (const [kind, message] of [
    ['invalid-shortcut', /Atajo no válido/],
    ['duplicate-shortcut', /otra acción activa/],
    ['unavailable-shortcut', /no está disponible/],
    ['shortcut-cleanup-failed', /Reinicia Mirlo antes/],
  ]) {
    backend.saveError = { kind, action: 'Next track',
      ...(kind === 'duplicate-shortcut' ? { other: 'Play / pause' } : {}) };
    next.value = 'Ctrl+Alt+P';
    await next.fire('change');
    assert.equal(next.value, 'Ctrl+Alt+ArrowRight');
    assert.equal(next.disabled, false);
    assert.equal(ids.status.dataset.error, 'true');
    assert.match(ids.status.textContent, message);
    assert.match(ids.status.textContent, /Siguiente canción/);
    if (kind === 'duplicate-shortcut') assert.match(ids.status.textContent, /Reproducir \/ pausar/);
    assert.equal(backend.config.media_shortcuts, undefined);
  }
});

test('search finds the new timer, equalizer and automatic pause controls by their localized labels', async () => {
  const { ids, document, plugin } = await load();
  for (const [query, target] of [
    ['30 segundos', document.getElementById('sleep-timer')],
    ['sonido original', plugin('equalizer')],
    ['entre canciones', plugin('disable-autoplay')],
  ]) {
    ids.search.value = query;
    await ids.search.fire('input');
    assert.equal(target.hidden, false, query);
    assert.equal(plugin('navigation').hidden, true);
  }
});

test('a tray change refreshes recovery mode on focus and preserves unapplied settings', async () => {
  const runtime = { windows: true, reloadPending: true };
  const { document, window, ids } = await load('en', runtime);
  runtime.safeMode = true;
  await window.onfocus();
  assert.equal(document.getElementById('safeMode').checked, true);
  await ids.reload.fire('click');
  assert.match(ids.status.textContent, /Reload required/);
  runtime.safeMode = false;
  runtime.reloadPending = false;
  await window.onfocus();
  assert.equal(document.getElementById('safeMode').checked, false);
  assert.doesNotMatch(ids.status.textContent, /Reload required/);
});

test('welcome saves one patch, supports retry and preserves unrelated plugin fields', async () => {
  const {window,document,backend}=await load('en');
  const get=document.getElementById;
  const next=()=>get('welcome-next').fire('click');
  window.location.hash='#welcome';
  await window.mirloRoute('#welcome');
  assert.equal(window.location.hash,'');
  assert.ok(get('welcome-dialog').open);
  assert.ok(get('welcome-heading').focused);
  get('welcome-language').value='es';
  await get('welcome-language').fire('change');
  await next();
  get('welcome-autostart').checked=true;
  await get('welcome-autostart').fire('change');
  await next();
  get('welcome-plugins-precise-volume-enabled').checked=true;
  await get('welcome-plugins-precise-volume-enabled').fire('change');
  await next();
  await get('welcome-back').fire('click');
  assert.equal(get('welcome-plugins-precise-volume-enabled').checked,true);
  await next();
  get('welcome-media_shortcuts-play_pause').value='Ctrl+Alt+P';
  await get('welcome-media_shortcuts-play_pause').fire('input');
  const writes=()=>backend.calls.filter(c=>c.cmd==='patch_settings');
  assert.equal(writes().length,0);
  backend.failNext=true;
  await next();
  assert.ok(get('welcome-dialog').open && !get('welcome-dialog').inert);
  assert.equal(backend.config.autostart,undefined);
  await next();
  assert.equal(writes().length,2);
  assert.deepEqual(writes()[1].args.patch,{language:'es',autostart:true,
    plugins:{'precise-volume':{enabled:true}},media_shortcuts:{play_pause:'Ctrl+Alt+P'}});
  assert.equal(backend.config.plugins['precise-volume'].savedVolume,37);
  assert.ok(backend.reloaded);
  assert.equal(get('welcome-dialog').open,false);
});

test('skipping setup, taking the tour and replaying the guide never write preferences', async () => {
  const {document,backend,ids}=await load('es',{windows:false});
  const get=document.getElementById;
  await get('start-welcome').fire('click');
  assert.ok(!get('welcome-discord_rpc'));
  get('welcome-start_hidden').checked=true;
  await get('welcome-start_hidden').fire('change');
  await get('welcome-dialog').fire('cancel');
  assert.ok(!get('welcome-dialog').open);
  await get('start-tour').fire('click');
  assert.match(get('welcome-description').textContent,/Ctrl\+K/);
  await get('welcome-next').fire('click');
  assert.match(get('welcome-heading').textContent,/biblioteca/i);
  await get('welcome-next').fire('click');
  assert.match(get('welcome-heading').textContent,/bandeja/);
  await get('welcome-next').fire('click');
  assert.ok(!get('welcome-dialog').open);
  await get('replay-guide').fire('click');
  assert.equal(backend.calls.at(-1).cmd,'show_guide');
  backend.guideUnavailable=true;
  await get('replay-guide').fire('click');
  assert.match(ids.status.textContent,/modo seguro/);
  assert.ok(!backend.calls.some(c=>c.cmd==='patch_settings'));
});

test('accessibility applies immediately and rejects a failed save without changing the style', async () => {
  const {document,backend,root}=await load();
  const get=document.getElementById;
  get('settings-scale').value='125';
  await get('settings-scale').fire('change');
  assert.equal(backend.config.settings_scale,125);
  assert.equal(root.dataset.scale,'125');
  get('high_contrast').checked=true;
  await get('high_contrast').fire('change');
  assert.equal(root.dataset.contrast,'true');
  backend.failNext=true;
  get('reduce_motion').checked=true;
  await get('reduce_motion').fire('change');
  assert.equal(root.dataset.motion,'system');
  assert.equal(get('reduce_motion').checked,false);
});

test('local updates support deferral, manual checks, progress and failed verification', async () => {
  const {window,document,backend}=await load('en',{windows:true,installedNotes:'Fixture notes',diagnostics:{version:'0.1.17'}});
  const get=document.getElementById;
  await window.mirloRoute('#updates');
  assert.ok(get('updates').open);
  assert.match(get('updates').textContent,/Fixture notes/);
  await get('defer-update').fire('click');
  assert.equal(backend.calls.at(-1).args.action,'later');
  assert.match(get('defer-update').textContent,/Resume/);
  await get('check-update').fire('click');
  assert.equal(backend.calls.at(-1).args.action,'check');
  window.mirloUpdateProgress({phase:'downloading',percent:42});
  assert.equal(get('update-progress').value,42);
  assert.equal(get('update-progress').hidden,false);
  assert.equal(get('check-update').disabled,true);
  window.mirloUpdateProgress({phase:'downloadFailed'});
  assert.match(get('update-state').textContent,/Nothing was installed/);
  assert.ok(get('update-progress').hidden && !get('check-update').disabled);
  await get('defer-update').fire('click');
  assert.equal(backend.calls.at(-1).args.action,'resume');
});

test('tray recovery updates both Settings controls and invalidates an older inspection',async()=>{
  const runtime={windows:true,safeMode:false,diagnostics:{}};
  const {document,window,backend}=await load('en',runtime);
  const get=document.getElementById;
  let finish;
  backend.health=new Promise(resolve=>{ finish=resolve; });
  const pending=get('diagnostics-refresh').fire('click');
  await new Promise(setImmediate);
  runtime.safeMode=true;
  await window.onfocus();
  assert.equal(get('diagnostic-mode').textContent,'Return to normal mode');
  assert.equal(get('safeMode').checked,true);
  finish({'settings-button':'missing'});
  await pending;
  assert.match(get('support-summary').value,/Safe mode/);
  assert.doesNotMatch(get('support-summary').value,/Control missing/);
  runtime.safeMode=false;
  await window.onfocus();
  assert.equal(get('diagnostic-mode').textContent,'Run without extensions');
  assert.doesNotMatch(get('support-summary').value,/Safe mode/);
});

test('the two recovery controls share one pending change and recover from a failure',async()=>{
  const {document,backend}=await load('en',{windows:true,diagnostics:{}});
  const get=document.getElementById;
  let fail;
  backend.sessionPending=new Promise((_,reject)=>{ fail=reject; });
  get('safeMode').checked=true;
  const pending=get('safeMode').fire('change');
  await new Promise(setImmediate);
  assert.equal(get('diagnostic-mode').disabled,true);
  await get('diagnostic-mode').fire('click');
  fail(Error('reload failed'));
  await pending;
  assert.equal(backend.calls.filter(c=>c.cmd==='set_session_mode').length,1);
  assert.equal(get('safeMode').checked,false);
  assert.equal(get('diagnostic-mode').disabled,false);
});

test('closing diagnostics ignores late responses and plugin saves refresh hints locally',async()=>{
  const {document,backend}=await load('en',{windows:true,diagnostics:{}});
  const get=document.getElementById;
  const panel=get('diagnostics');
  let finish;
  backend.health=new Promise(resolve=>{ finish=resolve; });
  panel.open=true;
  const pending=panel.fire('toggle');
  await new Promise(setImmediate);
  panel.open=false;
  await panel.fire('toggle');
  finish({'settings-button':'missing'});
  await pending;
  assert.doesNotMatch(get('support-summary').value,/Control missing/);
  backend.health={'settings-button':'started'};
  backend.config.resume_playback=true;
  backend.config.plugins['disable-autoplay']={enabled:true,applyOnce:true,pauseOnStart:false};
  get('enabled-navigation').checked=false;
  await get('enabled-navigation').fire('change');
  panel.open=true;
  await panel.fire('toggle');
  assert.match(get('support-summary').value,/between-track pauses are off/);
  get('autopause-mode').value='both';
  await get('autopause-mode').fire('change');
  assert.doesNotMatch(get('support-summary').value,/between-track pauses|interrupt automatic/);
  assert.equal(backend.calls.filter(c=>c.cmd==='inspect_extensions').length,2);
});

test('extension diagnostics use fixed labels and disable a single plugin in recovery',async()=>{
  const {document,backend}=await load('en',{windows:true,diagnostics:{
    failedPlugins:['precise-volume'],failureCounts:{'precise-volume':2},title:'private track'
  }});
  const get=document.getElementById;
  backend.health={'settings-button':'missing',token:'personal'};
  assert.ok(!backend.calls.some(c=>c.cmd==='inspect_extensions'));
  await get('diagnostics-refresh').fire('click');
  assert.equal(get('extension-health').children.length,20);
  assert.match(get('support-summary').value,/Control missing/);
  assert.match(get('support-summary').value,/Errors this session 2/);
  assert.doesNotMatch(get('support-summary').value,/personal|private track/);
  assert.ok(!get('disable-user-theme'));
  await get('diagnostic-mode').fire('click');
  assert.equal(get('safeMode').checked,true);
  assert.match(get('support-summary').value,/Safe mode/);
  await get('disable-settings-button').fire('click');
  assert.deepEqual(backend.calls.filter(c=>c.cmd==='patch_settings').at(-1).args.patch,
    {plugins:{'settings-button':{enabled:false}}});
  assert.equal(get('enabled-settings-button').checked,false);
  assert.equal(backend.config.plugins['precise-volume'].savedVolume,37);
  await get('diagnostic-mode').fire('click');
  assert.equal(get('safeMode').checked,false);
});

test('session switches do not write preferences and support data excludes account details', async () => {
  const { document, backend, ids } = await load('es', {windows:false, diagnostics:{
    version:'0.1.14',installation:'AppImage',display:'Wayland',engine:'WebKitGTK',codecs:[true,true,false,false],
    shortcuts:2, failedKeys:['Next track'],failedPlugins:['synced-lyrics'], sandboxFallback:true,
    path:'secret',title:'secret',customCss:'secret',
  }});
  const get = document.getElementById;
  for (const id of ['safeMode','discreet']) {
    get(id).checked = true;
    await get(id).fire('change');
    assert.deepEqual(backend.calls.at(-1).args,{mode:id,enabled:true});
  }
  assert.ok(!backend.calls.some(call => call.cmd === 'patch_settings'));
  assert.match(get('support-summary').value,/AppImage/);
  assert.doesNotMatch(get('support-summary').value,/secret/);
  assert.match(ids.notice.textContent,/X11/);
  assert.match(ids.notice.textContent,/sin aislamiento/);
});

test('shortcut capture supports cancellation, conflicts, defaults and queued restart', async () => {
  const { document, backend, ids } = await load();
  const get = document.getElementById;
  const record = get('capture-next');
  await record.fire('click');
  await record.fire('keydown',{key:'Escape'});
  assert.equal(backend.config.media_shortcuts,undefined);
  const chord = {key:'k',code:'KeyK',ctrlKey:true,shiftKey:true};
  backend.saveError = {kind:'duplicate-shortcut',action:'Next track',other:'Play / pause'};
  await record.fire('click');
  await record.fire('keydown',chord);
  assert.match(ids.status.textContent,/otra acción/);
  assert.equal(get('shortcut-next').value,'Ctrl+Alt+ArrowRight');
  await record.fire('click');
  await record.fire('keydown',chord);
  assert.equal(backend.config.media_shortcuts.next,'Ctrl+Shift+K');
  assert.equal(ids.restart.hidden,false);
  await get('default-next').fire('click');
  assert.equal(backend.config.media_shortcuts.next,'Ctrl+Alt+ArrowRight');
  await get('capture-volumeUp').fire('click');
  await get('capture-volumeUp').fire('keydown',{key:'ArrowUp',code:'ArrowUp',altKey:true,ctrlKey:true});
  assert.equal(backend.config.plugins['precise-volume'].globalShortcuts.volumeUp,'Ctrl+Alt+ArrowUp');
  const pending = get('notifications').fire('change');
  await ids.restart.fire('click');
  await pending;
  assert.equal(backend.restartPendingSaves,0);
  assert.equal(backend.calls.at(-1).cmd,'restart_app');
});

test('resume, automatic pause, language and resetting one extension remain independent', async () => {
  const { document, backend, ids, control } = await load();
  const get = document.getElementById;
  const edit = async (id,value) => { get(id).value=value; await get(id).fire('change'); };
  for (const [key,enabled,paused] of [['off',false,false],['previous',true,false],['paused',true,true]]) {
    await edit('resume-mode',key);
    assert.equal(backend.config.resume_playback,enabled);
    assert.equal(backend.config.resume_paused,paused);
  }
  await edit('autopause-mode','later');
  assert.deepEqual(backend.config.plugins['disable-autoplay'],{applyOnce:false,pauseOnStart:false});
  await edit('language','es');
  assert.equal(backend.config.language,'es');
  assert.equal(ids.restart.hidden,false);
  await get('reset-precise-volume').fire('click');
  assert.ok(backend.config.plugins['precise-volume']);
  await get('confirm-reset-precise-volume').fire('click');
  assert.equal(backend.config.plugins['precise-volume'],undefined);
  assert.equal(control('precise-volume').checked,true);
  assert.equal(backend.config.plugins['disable-autoplay'].pauseOnStart,false);
});

test('an active timer restores fade without clobbering the next selection on every poll', async () => {
  const { document, backend, intervals, window } = await load();
  const fade = document.getElementById('timer-fade');
  backend.timer = { id: 8, mode: 'track', fade: true };
  await window.onfocus();
  await flush();
  assert.equal(fade.checked, true);
  fade.checked = false;
  intervals[0]();
  await flush();
  assert.equal(fade.checked, false);
});

test('custom timer validates minutes, fades and adds ten minutes without saving preferences', async () => {
  const { document, backend } = await load();
  const get = document.getElementById;
  get('timer-preset').value='custom';
  await get('timer-preset').fire('change');
  for (const n of [0,1.5,1441]) {
    get('timer-custom').value=String(n);
    await get('timer-start').fire('click');
    assert.equal(backend.timer.mode,'off');
  }
  get('timer-fade').checked=true;
  get('timer-custom').value='12';
  await get('timer-start').fire('click');
  assert.equal(backend.timer.fade,true);
  const end = backend.timer.endsAt;
  await get('timer-extend').fire('click');
  assert.equal(backend.timer.endsAt,end+600_000);
  assert.ok(!backend.calls.some(c=>c.cmd==='patch_settings'));
});

test('EQ edits merge during rapid changes and profiles restore preamp, bands and bass', async () => {
  const { document, backend, control } = await load();
  const get = document.getElementById;
  const move = (n,v) => { get('eq-band-'+n).value=v; return get('eq-band-'+n).fire('change'); };
  const eq=()=>backend.config.plugins.equalizer;
  await Promise.all([move(0,'3.5'),move(2,'-1'),move(5,'-6')]);
  assert.deepEqual(eq().bands,[3.5,0,-1,0,0]);
  const bass=control('equalizer','presets.bass-booster');
  bass.checked=true;
  await bass.fire('change');
  get('eq-name').value='Mi perfil';
  await get('eq-save').fire('click');
  assert.equal(eq().profiles.length,1);
  await get('eq-flat').fire('click');
  assert.equal(eq().preamp,0);
  assert.equal(bass.checked,false);
  await get('eq-apply').fire('click');
  assert.equal(eq().preamp,-6);
  assert.equal(bass.checked,true);
  await get('eq-compare').fire('click');
  assert.equal(eq().bypass,true);
  backend.failNext=true;
  await move(2,'2');
  assert.equal(get('eq-band-2').value,-1);
  await get('eq-remove').fire('click');
  assert.equal(eq().profiles.length,0);
});

test('no timer polling when off or hidden and only one interval on return', async () => {
  const { document, backend, intervals, window } = await load();
  const active = () => intervals.filter(Boolean).length;
  assert.equal(active(), 0);
  document.getElementById('timer-preset').value = '15';
  await document.getElementById('timer-start').fire('click');
  assert.equal(active(), 1);
  document.hidden = true;
  await document.onvisibilitychange();
  assert.equal(active(), 0);
  document.hidden = false;
  await document.onvisibilitychange();
  await window.onfocus();
  assert.equal(active(), 1);
  backend.timer.mode = 'off';
  intervals.at(-1)();
  await flush();
  assert.equal(active(), 0);
});

test('the background setting saves just one field and rolls back a failed write', async () => {
  for (const windows of [true, false]) {
    const { document, backend } = await load('es',{windows});
    const checkbox = document.getElementById('reduce_background_usage');
    assert.equal(checkbox.checked,true);
    checkbox.checked = false;
    await checkbox.fire('change');
    assert.deepEqual(backend.calls.find(c => c.cmd === 'patch_settings').args.patch,
      { reduce_background_usage:false });
    backend.failNext = true;
    checkbox.checked = true;
    await checkbox.fire('change');
    assert.equal(checkbox.checked,false);
    assert.equal(backend.config.reduce_background_usage,false);
  }
});

test('tray quick actions refresh an open window without touching unrelated preferences', async () => {
  const runtime = {windows:true, reduceBackgroundUsage:true};
  const {window,document,backend} = await load('es',runtime);
  runtime.discreet = true;
  runtime.reduceBackgroundUsage = false;
  backend.timer={id:1,mode:'minutes',endsAt:Date.now()+900000,fade:false};
  await window['onmirlo:quick-settings']();
  await flush();
  assert.equal(document.getElementById('discreet').checked,true);
  assert.equal(document.getElementById('reduce_background_usage').checked,false);
  assert.match(document.getElementById('timer-countdown').textContent,/^(15:00|14:59)$/);
  assert.ok(!backend.calls.some(c=>c.cmd==='patch_settings'));
});

test('theme preview follows edits, failed saves, reset and a single validated import',async()=>{
  const {document,control,backend}=await load('es');
  const el=id=>document.getElementById(id);
  const option=key=>control('user-theme',key);
  const preview=()=>el('theme-preview').style;
  assert.equal(option('accent').type,'color');
  assert.match(preview(),/#030303/);
  option('preset').value='light';
  await option('preset').fire('input');
  assert.match(preview(),/#f5f6fa/);
  assert.ok(!backend.config.plugins['user-theme']);
  backend.failNext=true;
  await option('preset').fire('change');
  assert.match(preview(),/#030303/);
  option('hideRelated').checked=true;
  await option('hideRelated').fire('change');
  option('customCss').value='body { color: blue; }';
  await option('customCss').fire('change');
  await el('theme-export').fire('click');
  const box=el('theme-json');
  const data=JSON.parse(box.value);
  assert.ok(box.selected);
  assert.equal(data.theme.hideRelated,undefined);
  assert.equal(data.theme.customCss,undefined);
  Object.assign(data.theme,{preset:'dark',useAccent:true,accent:'#aaccee',blur:8,radius:12,density:'compact'});
  box.value=JSON.stringify(data);
  const before=backend.calls.length;
  await el('theme-import').fire('click');
  assert.equal(backend.calls.length,before+1);
  assert.deepEqual(backend.calls.at(-1).args.patch,{plugins:{'user-theme':data.theme}});
  assert.equal(backend.config.plugins['user-theme'].hideRelated,true);
  assert.equal(option('customCss').value,'body { color: blue; }');
  assert.match(preview(),/#aaccee/);
  assert.match(preview(),/--blur:8px/);
  assert.equal(option('preset').value,'dark');
  await el('confirm-reset-user-theme').fire('click');
  assert.match(preview(),/#030303/);
  assert.equal(option('hideRelated').checked,false);
});

test('theme exchange rejects malformed, incomplete or extended JSON before saving',async()=>{
  const {document,backend}=await load('es');
  const el=id=>document.getElementById(id);
  await el('theme-export').fire('click');
  const box=el('theme-json');
  const data=JSON.parse(box.value);
  const calls=backend.calls.length;
  for (const invalid of ['{','null','{}',JSON.stringify({...data,format:'wrong'}),
    ...[{accent:'red'}, {useAccent:1}, {textScale:101}, {blur:25}, {density:'other'},
      {hideCast:true}, {preset:'unknown'}, {customCss:'*{}'}, {radius:null}]
      .map(extra=>JSON.stringify({...data,theme:{...data.theme,...extra}}))]) {
    box.value=invalid;
    await el('theme-import').fire('click');
    assert.match(el('status').textContent,/Tema no válido/);
  }
  assert.equal(backend.calls.length,calls);
  box.value=JSON.stringify({...data,theme:{...data.theme,preset:'light'}});
  backend.failNext=true;
  await el('theme-import').fire('click');
  assert.match(el('theme-preview').style,/#030303/);
  assert.ok(!backend.config.plugins['user-theme']);
});

test('every preview palette matches the player and dynamic colors follow the album switch',async()=>{
  const {document,control}=await load('en');
  const preview=()=>document.getElementById('theme-preview').style;
  const palette=control('user-theme','preset');
  const options=manifest.find(p=>p.id==='user-theme').options;
  const source=readFileSync(new URL('../../app/src-tauri/plugins/user-theme.js',import.meta.url),'utf8');
  let renderer;
  const sheets=[];
  vm.runInNewContext(source,{
    window:{},document:{adoptedStyleSheets:sheets},
    CSSStyleSheet:class {replaceSync(css){sheets.push(css);}},
    __MIRLO_PLUGINS__:{register(_,plugin){renderer=plugin;}},
  });
  for(const preset of options.find(o=>o.path[0]==='preset').choices) {
    if(preset==='native') continue;
    palette.value=preset;
    await palette.fire('input');
    renderer.onConfigChange({...renderer.defaults,preset});
    const css=sheets.at(-1);
    for(const prop of ['base-background','raised-background','text-primary']) {
      const value=css.match(new RegExp('--yt-spec-'+prop+': (#[a-f0-9]+)'))[1];
      assert.ok(preview().includes(value),preset+' '+prop);
    }
  }
  const toggle=control('album-color-theme');
  toggle.checked=true;
  await toggle.fire('change');
  assert.ok(!preview().includes('#345287'));
  palette.value='native';
  await palette.fire('change');
  assert.match(preview(),/#345287 50%/);
  await document.getElementById('confirm-reset-album-color-theme').fire('click');
  assert.ok(!preview().includes('#345287'));
});

test('settings archive runs after queued edits, previews selected categories and applies the reviewed diff',async()=>{
  const {document,backend,ids}=await load();
  const el=id=>document.getElementById(id);
  const changes=[{category:'Appearance',path:'user-theme.preset',before:'light',after:'forest'}];
  assert.ok(!backend.calls.some(c=>c.cmd.startsWith('manage_')));
  backend.manage=(cmd,{request})=>{
    assert.equal(cmd,'manage_settings');
    if(request.action==='export') {
      assert.equal(backend.pending,0);
      assert.equal(backend.config.start_hidden,true);
      return {name:'prefs.json'};
    }
    if(request.action==='preview') return changes;
    if(request.action==='apply') {
      assert.deepEqual(request.expected,changes);
      if(backend.stale) throw 'Settings changed. Preview again.';
      return null;
    }
    return {profiles:['Test'],backups:[1234]};
  };
  el('start_hidden').checked=true;
  await Promise.all([el('start_hidden').fire('change'),el('settings-export').fire('click')]);
  assert.match(ids.status.textContent,/Descargas.*prefs.json/);
  el('settings-library').open=true;
  await el('settings-library').fire('toggle');
  el('settings-source').value='1';
  await el('settings-source').fire('change');
  assert.equal(el('settings-file').hidden,true);
  for(const key of ['General','Playback','Sound','Integrations']){
    el('import-'+key).checked=false;
    await el('import-'+key).fire('change');
  }
  await el('settings-review').fire('click');
  assert.deepEqual(backend.calls.at(-1).args.request,{action:'preview',source:{kind:'profile',name:'Test'},categories:['Appearance']});
  assert.match(el('settings-preview').textContent,/Claro → Bosque/);
  assert.equal(el('settings-apply').hidden,false);
  el('import-Appearance').checked=false;
  await el('import-Appearance').fire('change');
  assert.ok(el('settings-apply').hidden && el('settings-review').disabled);
  el('import-Appearance').checked=true;
  await el('import-Appearance').fire('change');
  await el('settings-review').fire('click');
  backend.stale=true;
  await el('settings-apply').fire('click');
  assert.equal(document.body.inert,false);
  assert.ok(!backend.reloaded && el('settings-apply').hidden);
  assert.match(ids.status.textContent,/vista previa/);
  backend.stale=false;
  await el('settings-review').fire('click');
  await el('settings-apply').fire('click');
  assert.ok(backend.reloaded);
  assert.ok(!backend.calls.some(c=>c.cmd==='reload_player'));
});

test('profile and backup management confirm replacements and deletes; import files are bounded',async()=>{
  const {document,backend,ids}=await load('en');
  const el=id=>document.getElementById(id);
  backend.manage=(_, {request})=>request.action==='preview'?[]:{profiles:['One'],backups:[123]};
  el('settings-file').files=[{size:262145,text:async()=>{throw Error('should not read');}}];
  const before=backend.calls.length;
  await el('settings-review').fire('click');
  assert.equal(backend.calls.length,before);
  assert.match(ids.status.textContent,/256 KiB/);
  el('settings-file').files=[{size:2,text:async()=>'{}'}];
  await el('settings-review').fire('click');
  assert.deepEqual(backend.calls.at(-1).args.request.source,{kind:'file',text:'{}'});
  assert.match(el('settings-preview').textContent,/No changes/);
  assert.equal(el('settings-apply').hidden,true);
  el('settings-profile-name').value=' One ';
  await el('settings-profile-create').fire('click');
  assert.deepEqual(backend.calls.at(-1).args.request,{action:'create',name:'One'});
  await el('settings-profile-update').fire('click');
  assert.equal(backend.calls.at(-1).args.request.action,'create');
  await el('settings-confirm-ok').fire('click');
  assert.deepEqual(backend.calls.at(-1).args.request,{action:'update',name:'One'});
  await el('backup-create').fire('click');
  await el('settings-source-delete').fire('click');
  await el('settings-confirm-cancel').fire('click');
  assert.equal(backend.calls.at(-1).args.request.action,'backup');
  await el('settings-source-delete').fire('click');
  await el('settings-confirm-ok').fire('click');
  assert.deepEqual(backend.calls.at(-1).args.request,{action:'delete',source:{kind:'backup',time:123}});
});

test('storage scans on demand, asks before cleanup and passes only the selected action',async()=>{
  const {backend,document}=await load('en');
  const el=id=>document.getElementById(id);
  const requested=[];
  backend.manage=(cmd,args)=>{
    assert.equal(cmd,'manage_storage');
    requested.push(args);
    return {total:2048,cache:1024,temporary:0,logs:5,settings:900,library:119,music:0,other:0,offsets:4,
      extensions:[{id:'precise-volume',bytes:91}]};
  };
  el('settings-storage').open=true;
  await el('settings-storage').fire('toggle');
  assert.match(el('settings-storage').textContent,/2 KiB/);
  assert.ok(el('storage-temporary').disabled);
  assert.ok(el('storage-precise-volume'));
  await el('storage-logs').fire('click');
  await el('storage-confirm-cancel').fire('click');
  await el('storage-cache').fire('click');
  assert.deepEqual(requested,[{action:'inspect'}]);
  await el('storage-confirm-ok').fire('click');
  assert.deepEqual(requested,[{action:'inspect'},{action:'cache'}]);
});


function sampleLibrary() {
  const current={
    item:{link:'https://music.youtube.com/watch?v=abcdefghijk',title:'Safe <b>title</b>',artist:'Test',kind:'track'},
    favorite:false,later:false,saved:false,collections:null,plays:2,listen:null,
  };
  return {current,collections:['Travel'],history:1,recording:false,days:30,discreet:false,
    page:0,pages:0,total:0,entries:[]};
}

test('library stays local and lazy, marks the current item, opens official links and hides discreet playback',async()=>{
  const {backend,document,window}=await load();
  const el=id=>document.getElementById(id);
  const music=el('music');
  const fixture=sampleLibrary();
  const requests=[];
  backend.manage=(cmd,{request})=>{
    assert.equal(cmd,'manage_library');
    requests.push(request);
    if (request.action==='mark') {
      fixture.current.favorite=request.enabled;
      fixture.entries=[{...fixture.current,saved:true}];
      fixture.total=1;
    }
    return copy(fixture);
  };
  assert.ok(music.hidden);
  assert.ok(!backend.calls.some(c=>c.cmd==='manage_library'));
  await el('library-switch').fire('click');
  assert.equal(el('settings-title').textContent,'Mi biblioteca');
  assert.ok(music.textContent.includes('Safe <b>title</b>'));
  const favorite=descendants(music).find(n=>n.textContent==='☆ Favorito');
  await favorite.fire('click');
  assert.deepEqual(requests.at(-1),{action:'mark',mark:'favorite',enabled:true,link:fixture.current.item.link,playing:true});
  const open=descendants(music).find(n=>n.tagName==='button' && n.textContent===fixture.current.item.title);
  await open.fire('click');
  assert.equal(backend.opened,fixture.current.item.link);
  fixture.current=null;
  fixture.discreet=true;
  await window['onmirlo:quick-settings']();
  assert.match(music.textContent,/Sesión discreta/);
  assert.equal(descendants(music).filter(n=>n.textContent==='★ Favorito').length,1);
  await el('library-switch').fire('click');
  const count=requests.length;
  await window['onmirlo:track']();
  assert.equal(requests.length,count);
  assert.ok(music.hidden);
});

test('library manages collections, saved references, filters and paging through narrow requests',async()=>{
  const {backend,document}=await load('en');
  const el=id=>document.getElementById(id);
  const click=id=>el(id).fire('click');
  const fixture=sampleLibrary();
  const calls=[];
  backend.manage=(_,args)=>{
    calls.push(args);
    if (args.request.action==='create') fixture.collections.push(args.request.name);
    return {...copy(fixture),page:args.query.page,pages:2,total:30};
  };
  await click('library-switch');
  el('music-save-link').value=' https://music.youtube.com/browse/abc ';
  el('music-title').value='Example';
  el('music-kind').value='album';
  await click('music-add');
  assert.deepEqual(calls.at(-1).request,{action:'save',link:'https://music.youtube.com/browse/abc',title:'Example',artist:'',kind:'album'});
  el('music-name').value='Late night';
  await click('music-create');
  assert.equal(calls.at(-1).query.view,'collection:Late night');
  const menu=descendants(el('music')).find(n=>n.tagName==='button' && n.textContent==='Manage');
  await menu.fire('click');
  const box=descendants(el('music')).find(n=>n.type==='checkbox' && n.id!=='music-record');
  box.checked=true;
  await box.fire('change');
  assert.equal(calls.at(-1).request.mark,'collection:Travel');
  await click('music-remove');
  assert.notEqual(calls.at(-1).request.action,'removeCollection');
  await click('music-confirm');
  assert.deepEqual(calls.at(-1).request,{action:'removeCollection',name:'Late night'});
  await click('music-favorite');
  el('music-search').value='song';
  await el('music-search').fire('input');
  el('music-filter').value='track';
  await el('music-filter').fire('change');
  await click('music-next');
  assert.deepEqual(calls.at(-1).query,{view:'favorite',filter:'track',page:1,search:'song'});
});

test('history asks before destructive actions, supports individual deletion and rolls back failed recording edits',async()=>{
  const {backend,document}=await load('en');
  const el=id=>document.getElementById(id);
  const click=id=>el(id).fire('click');
  const fixture=sampleLibrary();
  const requests=[];
  backend.manage=(_,args)=>{
    requests.push(args.request);
    if (args.request.action==='recording') throw 'Could not save the local library.';
    if (args.request.action==='retention') fixture.days=args.request.days;
    const entry={...fixture.current,listen:{id:7,started:1000,milliseconds:92000,outcome:'skipped'}};
    return {...fixture,current:null,entries:[entry],total:1};
  };
  await click('library-switch');
  await click('music-history');
  assert.match(el('music').textContent,/1:32 · Skipped · 2 plays/);
  el('music-record').checked=true;
  await el('music-record').fire('change');
  assert.equal(el('music-record').checked,false);
  assert.match(el('status').textContent,/Could not save/);
  el('music-days').value='7';
  await el('music-days').fire('change');
  assert.equal(el('music-days').value,'30');
  await click('music-confirm');
  assert.deepEqual(requests.at(-1),{action:'retention',days:7});
  for (const label of ['Manage','Delete listen']) {
    await descendants(el('music')).find(n=>n.tagName==='button' && n.textContent===label).fire('click');
  }
  await click('music-confirm');
  assert.deepEqual(requests.at(-1),{action:'deleteListen',id:7});
  await click('music-clear');
  assert.equal(requests.at(-1).action,'deleteListen');
  await click('music-confirm');
  assert.deepEqual(requests.at(-1),{action:'clearHistory'});
});

test('a delayed library query cannot replace newer results',async()=>{
  const {backend,document}=await load('en');
  const el=id=>document.getElementById(id);
  let resolve;
  backend.manage=(_,args)=>{
    if (args.query.search==='old') return new Promise(r=>{resolve=r;});
    return sampleLibrary();
  };
  await el('library-switch').fire('click');
  el('music-search').value='old';
  const old=el('music-search').fire('input');
  el('music-search').value='new';
  await el('music-search').fire('input');
  resolve({...sampleLibrary(),discreet:true});
  await old;
  assert.ok(!el('music').textContent.includes('Discreet session.'));
});


async function paletteFixture(language='en',runtime) {
  const env=await load(language,runtime);
  const {document,backend,window}=env;
  const get=id=>document.getElementById(id);
  const fixture=sampleLibrary();
  fixture.entries=[{item:fixture.current.item,history:false}];
  backend.manage=(cmd,{request,query})=>{
    assert.equal(cmd,'manage_library');
    assert.equal(query.view,'quick');
    if (request.action==='mark') fixture.current[request.mark]=request.enabled;
    return {...copy(fixture),
      entries:fixture.entries.filter(row=>row.item.title.toLowerCase().includes((query.search||'').toLowerCase())),
      collections:fixture.collections.filter(s=>s.toLowerCase().includes((query.search||'').toLowerCase()))};
  };
  const option=id=>descendants(get('command-results')).find(e=>e.dataset.command===id);
  const key=name=>get('command-query').fire('keydown',{key:name});
  const search=async text=>{
    get('command-query').value=text;
    await window.mirloRoute('#commands');
  };
  const open=()=>document.onkeydown({ctrlKey:true,key:'k',preventDefault(){}});
  return {...env,get,open,option,key,search,fixture};
}

test('command palette loads on demand, skips captured keys, wraps selection and dispatches exactly once',async()=>{
  const {document,backend,get,open,key,option}=await paletteFixture();
  assert.equal(get('shortcut-palette').value,'Ctrl+K');
  assert.equal(get('scope-palette').value,'local');
  assert.equal(get('command-dialog'),undefined);
  for (const skip of [{defaultPrevented:true},{repeat:true},{altKey:true},{shiftKey:true},{isComposing:true}]) {
    await document.onkeydown({ctrlKey:true,key:'k',preventDefault(){},...skip});
    assert.equal(get('command-dialog'),undefined);
  }
  await open();
  const input=get('command-query');
  assert.equal(input.focused,true);
  assert.equal(get('command-dialog').open,true);
  assert.equal(option('play_pause')['aria-selected'],'true');
  await key('ArrowUp');
  assert.notEqual(input['aria-activedescendant'],option('play_pause').id);
  await key('ArrowDown');
  assert.equal(input['aria-activedescendant'],option('play_pause').id);
  await key('ArrowDown');
  await input.fire('keydown',{key:'Enter',repeat:true});
  assert.equal(get('command-dialog').open,true);
  await key('Enter');
  assert.equal(get('command-dialog').open,false);
  assert.deepEqual(backend.calls.filter(c=>c.cmd==='palette_action').map(c=>c.args),[{action:'next'}]);
  await get('commands').fire('click');
  await get('command-dialog').fire('cancel');
  assert.equal(get('command-dialog').open,false);
  assert.equal(get('command-results').textContent,'');
  assert.equal(input.value,'');
});

test('Spanish palette opens filtered settings, previews music locally and reserves catalog navigation for explicit selection',async()=>{
  const {backend,get,open,search,option,plugin}=await paletteFixture('es');
  await open();
  assert.ok(option('repeat').textContent.includes('repetición'));
  get('category').value='General';
  get('enabled-only').checked=true;
  get('search').value='other';
  await search('ecualizador');
  const eq=descendants(get('command-results')).find(e=>e.role==='option' && e.textContent.startsWith('Ecualizador'));
  assert.ok(eq);
  await eq.fire('click');
  assert.ok(plugin('equalizer').scrolled);
  assert.equal(get('enabled-only').checked,false);
  assert.equal(get('search').value,'');
  assert.equal(get('category').value,'Sound');
  await open();
  await search('safe');
  const item=option('link-https://music.youtube.com/watch?v=abcdefghijk');
  assert.match(item.textContent,/<b>title<\/b>/);
  await item.fire('click');
  assert.equal(backend.opened,'https://music.youtube.com/watch?v=abcdefghijk');
  await open();
  const query='Flor & canción?#';
  await search(query);
  assert.equal(backend.calls.filter(c=>c.cmd==='palette_action').length,0);
  assert.match(option('catalog').textContent,/Buscar en YouTube Music/);
  await option('catalog').fire('click');
  assert.deepEqual(backend.calls.at(-1),{cmd:'palette_action',args:{action:'search',query}});
});

test('palette favorites never send a rating, collection navigation resets previous filters and timers use native presets',async()=>{
  const {backend,get,open,search,option,fixture}=await paletteFixture();
  await open();
  await option('favorite').fire('click');
  assert.deepEqual(backend.calls.at(-1).args.request,{action:'mark',mark:'favorite',enabled:true,link:fixture.current.item.link});
  assert.ok(!backend.calls.some(c=>c.cmd==='palette_action'));
  await open();
  assert.ok(!option('favorite'));
  await option('timer-30').fire('click');
  assert.equal(backend.calls.at(-1).cmd,'set_sleep_timer');
  assert.equal(backend.calls.at(-1).args.preset,'30');
  await open();
  await option('timer-off').fire('click');
  assert.equal(backend.calls.at(-1).args.preset,'off');
  const quick=backend.manage;
  backend.manage=(cmd,args)=>args.query.view==='quick'?quick(cmd,args):sampleLibrary();
  await open();
  await search('Travel');
  await option('view-collection:Travel').fire('click');
  assert.equal(get('music').hidden,false);
  assert.equal(get('music-collections').value,'collection:Travel');
  assert.equal(get('music-search').value,'');
});

test('recovery and discreet changes hide unavailable commands and a late reply cannot resurrect them',async()=>{
  const {get,backend,window,open,option,fixture}=await paletteFixture('en',{windows:true,safeMode:true});
  await open();
  assert.ok(!option('lyrics'));
  assert.ok(option('favorite'));
  const normal=backend.manage;
  let resolve;
  backend.manage=()=>new Promise(r=>{resolve=r;});
  const old=window['onmirlo:track']();
  backend.manage=normal;
  const previous=copy(fixture);
  fixture.current=null;
  await window['onmirlo:quick-settings']();
  resolve(previous);
  await old;
  assert.ok(!option('favorite'));
  backend.manage=()=>{throw Error();};
  await window['onmirlo:track']();
  assert.match(get('command-dialog').textContent,/Local music unavailable/);
  backend.commandError=true;
  await option('play_pause').fire('click');
  assert.equal(get('command-dialog').open,true);
  assert.match(get('command-dialog').textContent,/Could not run/);
  backend.commandError=false;
  await option('play_pause').fire('click');
  assert.equal(get('command-dialog').open,false);
});

test('typing coalesces local lookups and closing cancels pending input without a catalog request',async()=>{
  const {get,backend,open,option}=await paletteFixture();
  await open();
  const input=get('command-query');
  for (const text of ['s','sa','saf','safe']) {
    input.value=text;
    await input.fire('input');
  }
  assert.equal(option('catalog'),undefined);
  await new Promise(resolve=>setTimeout(resolve,130));
  assert.ok(option('catalog'));
  input.value='do not send';
  await input.fire('input');
  await get('command-close').fire('click');
  await new Promise(resolve=>setTimeout(resolve,120));
  assert.deepEqual(backend.calls.filter(c=>c.cmd==='manage_library').map(c=>c.args.query.search),['','safe']);
  assert.ok(!backend.calls.some(c=>c.cmd==='palette_action'));
});

test('palette key and scope can be changed or disabled without affecting playback keys',async()=>{
  const {get,backend}=await paletteFixture();
  const input=get('shortcut-palette');
  input.value='F6';
  await input.fire('change');
  const scope=get('scope-palette');
  scope.value='global';
  await scope.fire('change');
  assert.deepEqual(backend.config.desktop_shortcuts,{palette:'F6'});
  assert.deepEqual(backend.config.local_shortcuts,{palette:false});
  input.value='';
  await input.fire('change');
  assert.equal(backend.config.desktop_shortcuts.palette,'');
  assert.equal(backend.config.media_shortcuts,undefined);
});


test('theme and shortcut commands reveal the target without changing preferences or submitting text',async()=>{
  const {get,open,search,plugin,backend}=await paletteFixture('es');
  await open();
  await search('cambiar tema');
  const settings=()=>descendants(get('command-results')).filter(n=>n.dataset.command?.startsWith('setting-'));
  await settings()[0].fire('click');
  assert.ok(plugin('user-theme').scrolled);
  assert.equal(get('category').value,'Appearance');
  await open();
  await search('paleta de comandos');
  await settings()[0].fire('click');
  assert.ok(get('media-shortcuts').scrolled);
  assert.ok(!backend.calls.some(({cmd})=>['palette_action','patch_settings','open_music_link'].includes(cmd)));
});

test('typing a song title cannot add it to favorites or listen later with Enter',async()=>{
  const {open,search,option,key,fixture,backend}=await paletteFixture();
  await open();
  await search(fixture.current.item.title);
  assert.equal(option('favorite'),undefined);
  assert.equal(option('later'),undefined);
  const link=fixture.current.item.link;
  assert.equal(option('link-'+link)['aria-selected'],'true');
  await key('Enter');
  assert.equal(backend.opened,link);
  assert.ok(!backend.calls.some(c=>c.args?.request?.action==='mark'));
});
