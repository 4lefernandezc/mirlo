// Personal setup stays in the local Settings WebView. The player can open
// this page but never receives the form, its answers or diagnostic output.
window.installExperience = ({ node, t, row, el, config, runtime, controls, bind, status, invoke, save,
  manifest, saved, jumpToSetting }) => {
  function button(id, label, click) {
    const b = node('button', t(label));
    b.type = 'button';
    b.id = id;
    b.addEventListener('click', click);
    return b;
  }
  function panel(id, title, category = 'General') {
    const box = node('details', undefined, 'plugin experience');
    box.id = id;
    box.appendChild(node('summary', t(title)));
    const register = () => row(box, category, () => true, true, box.textContent, title);
    return {box, register};
  }
  const setup = panel('welcome', 'Getting started');
  const actions = node('div', undefined, 'actions');
  const replay = button('replay-guide', 'Locate the Settings button', async () => {
    replay.disabled = true;
    try {
      await invoke('show_guide');
      status('');
    } catch (_) {
      status(t('Open the player with the Settings button enabled and safe mode off, then try again.'), true);
    } finally { replay.disabled = false; }
  });
  actions.append(button('start-welcome', 'Set up Mirlo', () => openWelcome(false)), replay,
    button('start-tour', 'Take a quick tour', () => openWelcome(true)));
  setup.box.append(node('p', t('Choose your preferences or explore the main controls. You can come back any time.'), 'desc'), actions);
  setup.register();

  const dialog = node('dialog');
  dialog.id = 'welcome-dialog';
  dialog.setAttribute('aria-labelledby','welcome-heading');
  dialog.setAttribute('aria-describedby','welcome-description');
  document.body.appendChild(dialog);
  let committing = false;
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!committing) dialog.close();
  });
  async function openWelcome(tour) {
    await saved();
    if (dialog.open) return;
    const cfg = config();
    const changes = new Map();
    const plugin = id => manifest.find(entry => entry.id === id);
    const sections = [];
    let index = 0;
    function step(title, description) {
      const content = node('div', undefined, 'welcome-fields');
      sections.push({title, description, content});
      return content;
    }
    function field(page, key, title, initial, choices, kind) {
      const label = node('label', undefined, choices || kind ? 'field' : 'field inline');
      const input = node(choices ? 'select' : 'input');
      input.id = 'welcome-' + key.replaceAll('.', '-');
      if (choices) {
        for (const [value, name] of choices) {
          const option = node('option', t(name));
          option.value = String(value);
          input.appendChild(option);
        }
        input.value = initial;
      } else if (kind) {
        input.type = kind;
        input.maxLength = 128;
        input.value = initial;
        input.placeholder = t('Disabled');
      } else {
        input.type = 'checkbox';
        input.checked = initial;
      }
      input.addEventListener(kind ? 'input' : 'change', () => {
        const value = choices ? input.value : kind ? input.value.trim() : input.checked;
        if (value === initial) changes.delete(key);
        else changes.set(key, value);
      });
      if (choices || kind) label.append(node('span', t(title)), input);
      else label.append(input, node('span', t(title)));
      page.appendChild(label);
    }
    if (tour) {
      step('Command palette', 'Press Ctrl+K in Settings to find actions and preferences. A catalog search runs only when you choose YouTube Music.');
      step('My library', 'Open My library at the top of Settings. Save favorites and collections on this device. Listening history is optional.');
      step('Tray controls', 'Open the Mirlo tray menu for playback, a sleep timer and discreet sessions. Choose Quit to close Mirlo completely.');
    } else {
      const basics = step('Welcome to Mirlo', 'Choose a language and a player palette. Language changes take effect after restarting Mirlo.');
      field(basics,'language','Mirlo language',cfg.language || 'system',
        [['system','System language'],['es','Español'],['en','English']]);
      const presets = plugin('user-theme').options.find(o => o.path[0] === 'preset').choices;
      field(basics,'plugins.user-theme.preset','Palette',cfg.plugins['user-theme']?.preset || 'native',presets.map(v => [v,v]));
      const desktop = step('Window and playback', 'Choose how Mirlo starts and what happens when you close its window.');
      for (const [id,title] of [['autostart','Launch at login'],['start_hidden','Start hidden in the tray'],
        ['minimize_to_tray','Hide to the tray when minimized'],['close_to_tray','Hide to the tray when closed'],
        ['login_resume','Allow playback on login']]) field(desktop,id,title,!!cfg[id]);
      field(desktop,'plugins.disable-autoplay.enabled','Disable autoplay',cfg.plugins['disable-autoplay']?.enabled ?? plugin('disable-autoplay').enabled);
      const extensions = step('Extensions and privacy', 'Lyrics and SponsorBlock can contact external services. Discreet sessions pause these lookups. YouTube Music manages its own history.');
      for (const id of ['synced-lyrics','sponsorblock','precise-volume','equalizer']) {
        field(extensions,'plugins.'+id+'.enabled',plugin(id).name,cfg.plugins[id]?.enabled ?? plugin(id).enabled);
      }
      if (runtime().windows) {
        field(extensions,'notifications','Track-change notifications',!!cfg.notifications);
        field(extensions,'discord_rpc','Discord Rich Presence',!!cfg.discord_rpc);
      }
      const keys = step('Playback shortcuts', 'Only the choices you change will be saved. Reload the player for extension changes and restart Mirlo for shortcut changes.');
      field(keys,'hotkeys_enabled','Global media hotkeys',!!cfg.hotkeys_enabled);
      for (const [key,title] of [['play_pause','Play / pause'],['previous','Previous track'],['next','Next track']]) {
        field(keys,'media_shortcuts.' + key,title,cfg.media_shortcuts?.[key] ?? '',null,'text');
      }
    }
    const title = node('h2');
    title.id = 'welcome-heading';
    title.tabIndex = -1;
    const description = node('p', undefined, 'desc');
    description.id = 'welcome-description';
    const count = node('small');
    const error = node('p');
    error.setAttribute('role','alert');
    const cancel = button('welcome-skip','Skip', () => { if (!committing) dialog.close(); });
    const back = button('welcome-back','Back', () => { --index; draw(); });
    const next = button('welcome-next','Next', async () => {
      if (committing) return;
      if (index + 1 < sections.length) { ++index; draw(); return; }
      if (!changes.size) { dialog.close(); return; }
      const patch = {};
      for (const [path,value] of changes) {
        const parts = path.split('.');
        const name = parts.pop();
        const target = parts.reduce((obj,key) => obj[key] ||= {},patch);
        target[name] = value;
      }
      committing = true;
      dialog.inert = true;
      try {
        await save(patch, patch.plugins ? 'reload' : 'restart');
        dialog.close();
        window.location.reload();
      } catch (_) {
        error.textContent = el('status').textContent;
      } finally { dialog.inert = committing = false; }
    });
    const footer = node('div',undefined,'actions');
    footer.append(cancel,back,next);
    dialog.textContent = '';
    dialog.append(count,title,description,...sections.map(s => s.content),error,footer);
    function draw() {
      title.textContent = t(sections[index].title);
      description.textContent = t(sections[index].description);
      count.textContent = (index + 1) + ' / ' + sections.length;
      back.hidden = index === 0;
      next.textContent = t(index + 1 < sections.length ? 'Next' : tour ? 'Done' : 'Save choices');
      sections.forEach((s,i) => { s.content.hidden = i !== index; });
      if (dialog.open) title.focus();
    }
    draw();
    dialog.showModal();
    title.focus();
  }

  const access = panel('accessibility','Accessibility','Appearance');
  const style = () => {
    const root = document.documentElement.dataset;
    root.contrast = String(!!config().high_contrast);
    root.motion = config().reduce_motion ? 'reduce' : 'system';
    root.scale = String(config().settings_scale || 100);
  };
  style();
  const scale = controls.select('settings-scale','Settings text size', [100,110,125,150].map(n => [String(n),n+'%']),
    () => config().settings_scale || 100, value => ({settings_scale:Number(value)}),'now');
  access.box.append(node('p',t('Adjust Settings and all its panels. Use Tab and Shift+Tab to move between controls.'),'desc'), scale);
  for (const [id, title] of [['high_contrast','High contrast'], ['reduce_motion','Reduce motion']]) {
    const label = node('label',undefined,'field inline');
    const input = node('input');
    input.id = id;
    input.type = 'checkbox';
    bind(input, () => config()[id], value => ({[id]:value}),'now');
    label.append(input,node('span',t(title)));
    access.box.appendChild(label);
  }
  access.register();

  const updates = panel('updates','Updates');
  const version = runtime().diagnostics?.version || '';
  const summary = node('details',undefined,'release-notes');
  summary.appendChild(node('summary',t('What’s new in this version') + ' · ' + version));
  summary.appendChild(node('p', runtime().installedNotes || t('Unavailable'), 'desc'));
  const check = button('check-update','Check for updates', () => update('check'));
  const later = button('defer-update','Pause startup checks for 24 hours', () => update(after > Date.now() ? 'resume' : 'later'));
  const updateText = node('p');
  updateText.id = 'update-state';
  updateText.setAttribute('role','status');
  const bar = node('progress');
  bar.id = 'update-progress';
  bar.max = 100;
  bar.setAttribute('aria-label',t('Download progress'));
  const deferText = node('small');
  const phases = {
    idle:'', checking:'Checking for updates…', current:'You have the latest version.',
    available:'An update is available.', downloading:'Downloading update…', verifying:'Verifying signature…',
    installing:'Installing update…', checkFailed:'Check your connection and try again.',
    downloadFailed:'Download or signature verification failed. Nothing was installed.',
    installFailed:'Installation failed. Check permissions and free space.',
  };
  let after = 0;
  function displayUpdate(info = {}) {
    after = info.after ?? after;
    const busy = ['checking','downloading','verifying','installing'].includes(info.phase);
    check.disabled = later.disabled = busy;
    bar.hidden = info.phase !== 'downloading';
    if (Number.isInteger(info.percent)) bar.value = info.percent;
    else bar.removeAttribute?.('value');
    updateText.textContent = t(phases[info.phase] || '') +
      (!bar.hidden && Number.isInteger(info.percent) ? ' ' + info.percent + '%' : '');
    const paused = after > Date.now();
    later.textContent = t(paused ? 'Resume startup checks' : 'Pause startup checks for 24 hours');
    deferText.textContent = paused ? t('Startup checks paused until') + ' ' +
      new Date(after).toLocaleString(document.documentElement.lang) : '';
  }
  async function update(action) {
    check.disabled = later.disabled = true;
    try {
      await saved();
      const info = await invoke('update_action',{action});
      if (info) displayUpdate(info);
    } catch (_) {
      check.disabled = later.disabled = false;
      status(t('Could not change update settings.'),true);
    }
  }
  const updateActions = node('div',undefined,'actions');
  updateActions.append(check,later);
  updates.box.append(summary,updateActions,bar,updateText,deferText,
    node('small',t('You can check manually while paused. Mirlo asks before downloading an installer.')));
  updates.register();
  window.mirloUpdateProgress = displayUpdate;
  displayUpdate(runtime().update);

  // Only query the live player while the diagnostics panel is open. Use
  // manifest labels and fixed states in the support report, never page text.
  const list = node('div',undefined,'extension-health');
  list.id = 'extension-health';
  const recovery = button('diagnostic-mode','Run without extensions',() => setSafeMode(!runtime().safeMode));
  async function setSafeMode(enabled) {
    if (recovery.disabled) return;
    const checkbox = el('safeMode');
    recovery.disabled = checkbox.disabled = true;
    try {
      await saved();
      await invoke('set_session_mode',{mode:'safeMode',enabled});
      runtime().safeMode = enabled;
      sessionChanged();
      status(t('Session updated.'));
    } catch (_) { status(t('Could not change the session.'),true); }
    finally {
      checkbox.checked = !!runtime().safeMode;
      recovery.disabled = checkbox.disabled = false;
    }
  }
  const recoveryNote = node('small',t('Safe mode reloads the player for this session. Disable a problem extension before returning to normal mode.'));
  const names = {started:'Running', starting:'Starting…', waiting:'Awaiting player', off:'Disabled',
    missing:'Control missing', failed:'Extension error', safe:'Safe mode', unknown:'Unavailable', pending:'Reload required'};
  let inspection = 0;
  let extra = '';
  let latestHealth;
  function report(health, reset = false) {
    const cfg = config();
    const d = runtime().diagnostics || {};
    const enabled = id => cfg.plugins[id]?.enabled ?? manifest.find(p => p.id === id)?.enabled;
    const conflicts = new Map();
    if (enabled('album-color-theme') && (cfg.plugins['user-theme']?.useAccent ||
        (cfg.plugins['user-theme']?.preset || 'native') !== 'native')) {
      conflicts.set('album-color-theme','Album colors and the custom theme may override each other.');
    }
    const autoplay = cfg.plugins['disable-autoplay'];
    if (enabled('disable-autoplay') && autoplay?.applyOnce && autoplay.pauseOnStart === false) {
      conflicts.set('disable-autoplay','Both initial and between-track pauses are off.');
    }
    latestHealth = {health,reset};
    const lines = [];
    list.textContent = '';
    recovery.textContent = t(runtime().safeMode ? 'Return to normal mode' : 'Run without extensions');
    for (const plugin of manifest) {
      const id = plugin.id;
      const active = plugin.always || enabled(id);
      const errors = d.failureCounts?.[id] || 0;
      let state = health[id] || 'unknown';
      if (runtime().safeMode) state = active ? 'safe' : 'off';
      else if (active && !reset && d.failedPlugins?.includes(id)) state = 'failed';
      else if ((state === 'off' && active) || (!active && state !== 'off' && state !== 'unknown')) state = 'pending';
      else if (!active) state = 'off';
      const name = t(plugin.name);
      const problem = conflicts.get(id);
      const label = t(names[state]) + (errors ? ' · ' + t('Errors this session') + ' ' + errors : '');
      const item = node('div',undefined,'health-item');
      const copy = node('div');
      copy.append(node('strong',name),node('small',label));
      if (problem) copy.appendChild(node('small',t(problem)));
      item.dataset.warning = String(!!problem || errors > 1 || ['failed','missing'].includes(state));
      lines.push(name + '    ' + label + (problem ? ' · ' + t(problem) : ''));
      item.appendChild(copy);
      if (active && !plugin.always) {
        const disable = button('disable-' + id,'Disable', async () => {
          disable.disabled = true;
          try {
            await save({plugins:{[id]:{enabled:false}}},'reload');
            el('enabled-' + id).checked = false;
            recovery.focus();
          } catch (_) { disable.disabled = false; }
        });
        disable.setAttribute('aria-label',t('Disable') + ' ' + name);
        item.appendChild(disable);
      }
      list.appendChild(item);
    }
    extra = lines.join('\n');
    renderSummary?.();
  }
  let renderSummary;
  function preferencesChanged() {
    if (latestHealth) report(latestHealth.health,latestHealth.reset);
  }
  function cancelInspection() { ++inspection; }
  function sessionChanged() {
    cancelInspection();
    report({},true);
  }
  function attach(box, render) {
    renderSummary = render;
    recovery.textContent = t(runtime().safeMode ? 'Return to normal mode' : 'Run without extensions');
    const buttons = node('div',undefined,'actions');
    buttons.appendChild(recovery);
    box.append(buttons,recoveryNote,list);
  }
  async function inspect() {
    const revision = ++inspection;
    let health = {};
    if (!runtime().safeMode) {
      try { health = await invoke('inspect_extensions'); }
      catch (_) {
        if (revision === inspection) status(t('Could not refresh diagnostics.'), true);
      }
    }
    if (revision === inspection) report(health || {});
  }
  function route(fragment) {
    if (fragment !== '#welcome' && fragment !== '#updates') return;
    if (window.location?.hash === fragment) window.location.hash = '';
    if (fragment === '#welcome') return openWelcome(false);
    updates.box.open = true;
    jumpToSetting({element:updates.box, category:'General'});
  }
  return {style, route, attach, inspect, cancelInspection, summary:()=>extra, displayUpdate,
    sessionChanged, setSafeMode, preferencesChanged};
};
