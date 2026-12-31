(() => {
  'use strict';
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const el = (id) => document.getElementById(id);
  const categories = ['General', 'Playback', 'Sound', 'Appearance', 'Integrations'];
  let controls, experience;
  let refreshGroup;
  let drawTheme;
  function jumpToPlugin(id) {
    const row = rows.find(row => row.element.dataset.plugin === id);
    if (!row) return;
    jumpToSetting(row);
  }
  function jumpToSetting(row) {
    window.mirloLibrary(false);
    const target = row.element;
    if (target.tagName.toLowerCase()==='details') target.open=true;
    el('category').value = row.category;
    el('search').value = '';
    el('enabled-only').checked = false;
    filter();
    target.scrollIntoView({block:'center'});
    const control = target.querySelector('summary, input:not(:disabled), select:not(:disabled), button:not(:disabled)');
    if (control) {
      control.focus({preventScroll:true});
      control.scrollIntoView({block:'nearest'});
    }
  }
  let lastSaveFailed = false;
  async function refreshRuntime() {
    const current = await invoke('get_settings_runtime');
    const modeChanged = !!runtime.safeMode !== !!current.safeMode;
    runtime = current;
    if (modeChanged) experience?.sessionChanged();
    pendingReload = runtime.reloadPending ?? pendingReload;
    updateRecovery();
    if (runtime.update) experience?.displayUpdate(runtime.update);
    const palette=el('shortcut-palette');
    if (palette && !palette.disabled && document.activeElement!==palette && typeof runtime.paletteKey==='string') {
      palette.value=runtime.paletteKey;
    }
    const savings = el('reduce_background_usage');
    if (savings && !savings.disabled && typeof runtime.reduceBackgroundUsage === 'boolean') {
      fullConfig.reduce_background_usage = runtime.reduceBackgroundUsage;
      savings.checked = runtime.reduceBackgroundUsage;
    }
    for (const key of ['safeMode', 'discreet']) {
      if (el(key) && !el(key).disabled) el(key).checked = !!runtime[key];
    }
  }
  function addRow(element, category, enabled, panel = false, searchText = element.textContent, title) {
    const group = groups.get(category);
    (panel ? group.plugins : group.general).appendChild(element);
    rows.push({element, category, enabled, title:title ? translate(title) : element.children[0].textContent, text: normalized(searchText)});
  }
  const generalFields = [
    ['autostart','Launch at login','General','now'],
    ['start_hidden','Start hidden in the tray','General','now','Next launch'],
    ['restore_context','Restore playlist and playback options','Playback','now','Restore list position, speed, shuffle and repeat when the player provides them.'],
    ['restore_section','Reopen the last supported section','Playback','now','Open the session saved before this launch in pause. Requires restoration and a saved track.'],
    ['login_resume','Allow playback on login','Playback','now','Uses your normal restoration and autoplay preferences.'],
    ['hotkeys_enabled', 'Global media hotkeys', 'General', 'restart'],
    ['reduce_background_usage', 'Reduce background activity', 'General', 'now', 'After 30 seconds hidden or minimized with playback stopped, pause interface updates and free temporary resources.'],
    ['update_check', 'Check for updates on startup', 'General', 'now', 'Updates install only after you confirm.'],
    ['adblock', 'Ad blocking', 'Playback', 'now'],
    ['tray_title', 'Show the track title in the tray menu', 'Appearance', 'now'],
    ['keep_active', 'Keep playing during inactivity', 'Playback', 'now', 'Refreshes the player activity indicator every 15 minutes.'],
    ['minimize_to_tray', 'Hide to the tray when minimized', 'Appearance', 'now'],
    ['close_to_tray', 'Hide to the tray when closed', 'Appearance', 'now', 'Use Quit in the tray menu to exit Mirlo.'],
    ['notifications', 'Track-change notifications', 'Integrations', 'now', 'Only when Mirlo is not the foreground window.'],
    ['discord_rpc', 'Discord Rich Presence', 'Integrations', 'now', 'Shows what you are listening to while Discord is running.'],
  ];
  let fullConfig;
  let runtime;
  let pendingReload = false;
  let translate = (text) => text;
  let saveQueue = Promise.resolve();
  const rows = [];
  const groups = new Map();
  let timerState = { id: 0, mode: 'off' };
  let timerRequest = 0;
  let timerPolling = false;
  let countdown = null;
  let timerBusy = false;
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const status = (text, error = false) => {
    const reminder = runtime?.restartPending ? translate('Restart Mirlo to apply') :
      pendingReload ? translate('Reload required') : '';
    el('status').textContent = [text, reminder].filter(Boolean).join(' · ');
    el('status').dataset.error = String(error);
    el('restart').hidden = !runtime?.restartPending;
    el('restart').disabled = lastSaveFailed;
  };
  const getPath = (object, path) => path.reduce((value, key) => value?.[key], object);
  const setPath = (object, path, value) => {
    let target = object;
    for (const key of path.slice(0, -1)) target = target[key] ||= {};
    target[path[path.length - 1]] = value;
  };
  const normalized = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const shortcutErrors = {
    'invalid-shortcut': 'Invalid shortcut. Use an accelerator such as Ctrl+Alt+K.',
    'duplicate-shortcut': 'This combination is assigned to another enabled action.',
    'unavailable-shortcut': 'This combination is unavailable. It may be reserved or used by another app.',
    'shortcut-cleanup-failed': 'The shortcut check could not finish. Restart Mirlo before trying again.',
  };
  function saveError(error) {
    if (!Object.hasOwn(shortcutErrors, error?.kind)) return translate(String(error));
    return `${translate(error.action)}: ${translate(shortcutErrors[error.kind])}` +
      (error.other ? ` (${translate(error.other)})` : '');
  }

  function filter() {
    const query = normalized(el('search').value.trim());
    const category = el('category').value;
    let visible = 0;
    for (const row of rows) {
      row.element.hidden = !!((category && category !== row.category) ||
        (query && !row.text.includes(query)) || (el('enabled-only').checked && !row.enabled()));
      if (!row.element.hidden) visible++;
    }
    for (const [category, group] of groups) {
      group.section.hidden = !rows.some((row) => row.category === category && !row.element.hidden);
      group.general.hidden = !group.general.children.length ||
        [...group.general.children].every((child) => child.hidden);
    }
    el('empty').hidden = visible > 0;
    const count = el('search-count');
    if (count) count.textContent = query || category || el('enabled-only').checked ?
      translate('Matching settings') + ' · ' + visible : '';
  }

  function save(input, apply, resetId) {
    const task = saveQueue.then(async () => {
      status(translate('Saving…'));
      try {
        const patch = typeof input === 'function' ? input() : input;
        fullConfig = resetId ? await invoke('reset_plugin', { pluginId: resetId }) : await invoke('patch_settings', { patch });
        lastSaveFailed = false;
        experience?.style();
        if (resetId || patch.plugins) experience?.preferencesChanged();
        if (apply === 'reload') pendingReload = true;
        // The native assignments survive a player reload and closing Settings.
        // A runtime query failure must never roll back an already saved field.
        if (resetId || patch.resume_playback !== undefined || apply === 'restart' || patch.plugins?.['precise-volume']?.enabled !== undefined) {
          try {
            await refreshRuntime();
          } catch (_) {
            runtime.restartPending = true;
          }
        }
        status(translate((apply === 'now' || apply === 'live') && !runtime.restartPending && !pendingReload ?
          'Saved. Applies immediately.' : 'Saved.'));
        filter();
        if (patch.plugins?.['album-color-theme'] || resetId === 'album-color-theme') drawTheme?.();
      } catch (error) {
        lastSaveFailed = true;
        status(`${translate('Could not save. Your previous settings are unchanged.')} ${saveError(error)}`, true);
        throw error;
      }
    });
    saveQueue = task.catch(() => {});
    return task;
  }

  // Serialize profile operations behind pending per-field writes. Only reload
  // this local document after a successful commit, never the playing track.
  function manage(command, args) {
    const apply = args.request?.action === 'apply';
    if (apply) document.body.inert = true;
    const task = saveQueue.then(async () => {
      try {
        status(translate('Working…'));
        const result = await invoke(command,args);
        if (apply) {
          try { window.sessionStorage.setItem('mirlo.settings.applied','1'); } catch (_) {}
          window.location.reload();
        } else {
          if (args.action === 'lyricOffsets') pendingReload = true;
          status(translate(args.action && args.action !== 'inspect' ? 'Cleanup requested.' : ''));
        }
        return result;
      } catch (error) {
        if (apply) document.body.inert = false;
        status(saveError(error),true);
        throw error;
      }
    });
    saveQueue = task.catch(()=>{});
    return task;
  }

  function bind(control, read, patch, apply) {
    const refresh = () => {
      if (control.type === 'checkbox') control.checked = !!read();
      else control.value = read() ?? '';
    };
    refreshGroup?.push(refresh);
    refresh();
    control.addEventListener('change', async () => {
      if (!control.checkValidity()) {
        status(translate('Enter a valid value within the allowed range.'), true);
        refresh();
        drawTheme?.();
        return;
      }
      const value = control.type === 'checkbox' ? control.checked :
        control.type === 'number' ? Number(control.value) : control.value;
      control.disabled = true;
      try {
        await save(patch(value), apply);
      } catch (_) {
        refresh();
        drawTheme?.();
      } finally {
        control.disabled = false;
      }
    });
  }

  function renderGeneral() {
    for (const [key, title, category, apply, description] of generalFields) {
      if (!runtime.windows && (key === 'notifications' || key === 'discord_rpc')) continue;
      const label = node('label', undefined, 'field inline');
      const control = node('input');
      control.type = 'checkbox';
      control.id = key;
      const copy = node('span', translate(title));
      copy.appendChild(node('small', translate(description ||
        (apply === 'restart' ? 'Restart Mirlo to apply' : 'Applies immediately'))));
      label.append(control, copy);
      bind(control, () => fullConfig[key], (value) => ({ [key]: value }), apply);
      groups.get(category).general.appendChild(label);
      rows.push({ element: label, category, title:translate(title), text: normalized(`${translate(title)} ${translate(description || '')}`),
        enabled: () => !!fullConfig[key] });
    }
  }

  const volumeRefresh = [];
  const eqRefresh = [];
  function updateRecovery() {
    const button = el('restore-session');
    if (button) button.disabled = !runtime.canRestore || runtime.discreet || fullConfig.resume_playback === false;
  }

  const managerLabels = new Map([
    ...generalFields.map(([key,label])=>[key,label]),
    ['high_contrast','High contrast'],['reduce_motion','Reduce motion'],['settings_scale','Settings text size'],
    ['language','Mirlo language'],['resume_playback','Restore playback'],['resume_paused','Restore in pause'],
  ]);

  function renderPlaybackTools() {
    const card = node('article',undefined,'plugin');
    card.append(node('strong',translate('Smart pause')),node('p',translate('Only resume a track paused by Mirlo. Desktop and audio signals depend on system support.'),'desc'));
    const grid = node('div',undefined,'options');
    const keys = [
      ['pause_lock','Pause when the session locks'],
      ['resume_unlock','Resume after unlock'],
      ['pause_sleep','Pause before sleep'],
      ['resume_wake','Resume after wake'],
      ['pause_output','Pause when audio output changes'],
      ['resume_output','Resume on return to the original output'],
    ];
    for (const [key,title] of keys) {
      managerLabels.set(key,title);
      const field = node('label',undefined,'field inline');
      const input = node('input');
      input.id = key;
      input.type = 'checkbox';
      bind(input,()=>!!fullConfig[key],value=>({[key]:value}),'now');
      field.append(input,node('span',translate(title)));
      grid.appendChild(field);
    }
    card.appendChild(grid);
    addRow(card,'Playback',()=>keys.some(([key])=>fullConfig[key]),true);

    const recovery = node('article',undefined,'plugin');
    const button = node('button',translate('Recover previous session'));
    button.id = 'restore-session';
    button.addEventListener('click',async()=>{
      if (button.disabled) return;
      button.disabled = true;
      try {
        await saveQueue;
        await invoke('restore_session');
      } catch (_) { status(translate('Could not request session recovery.'),true); }
      finally { updateRecovery(); }
    });
    recovery.append(button,node('p',translate('Open the session saved before this launch in pause. Requires restoration and a saved track.'),'desc'));
    addRow(recovery,'Playback',()=>!!runtime.canRestore,true);
    updateRecovery();
  }

  function renderLink() {
    const card = node('article', undefined, 'plugin');
    const label = node('label', translate('YouTube Music link'), 'field');
    const input = node('input');
    input.type = 'url';
    input.id = 'music-link';
    input.placeholder = 'https://music.youtube.com/…';
    input.maxLength = 4096;
    input.autocomplete = 'off';
    const button = node('button', translate('Open link'));
    button.id = 'open-link';
    async function open() {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await invoke('open_music_link', {link:input.value.trim()});
        input.value = '';
        status('');
      } catch (_) { status(translate('Could not open the YouTube Music link.'),true); }
      finally { button.disabled = false; }
    }
    button.addEventListener('click',open);
    input.addEventListener('keydown',event => { if (event.key === 'Enter') open(); });
    label.appendChild(input);
    card.append(label,button);
    addRow(card,'General',()=>true,true,undefined,'YouTube Music link');
  }

  const shortcuts = [
    ['play_pause', 'Play / pause', 'Ctrl+Alt+Space'],
    ['next', 'Next track', 'Ctrl+Alt+ArrowRight'],
    ['previous', 'Previous track', 'Ctrl+Alt+ArrowLeft'],
    ['volumeUp', 'Volume up', ''],
    ['volumeDown', 'Volume down', ''],
    ['markA','Set point A',''],
    ['markB','Set point B',''],
    ['clearAB','Clear A-B loop',''],
    ['mute', 'Mute / unmute', ''],
    ['repeat','Cycle repeat mode',''],
    ['back', 'Back 10 seconds', ''],
    ['forward', 'Forward 10 seconds', ''],
    ['copyLink', 'Copy song link', ''],
    ['copyTitle', 'Copy title and artist', ''],
    ['album', 'Open album', ''],
    ['artist', 'Open artist', ''],
    ['eq', 'Toggle equalizer', ''],
    ['profile', 'Next EQ profile', ''],
    ['extend', 'Add 10 min', ''],
    ['lyrics', 'Show / hide lyrics', ''],
    ['slower', 'Decrease speed', ''],
    ['faster', 'Increase speed', ''],
    ['favorite', 'Like song', ''],
    ['privacy', 'Toggle discreet session', ''],
    ['window', 'Show / hide Mirlo', ''],
    ['settings', 'Open Settings', ''],
    ['palette','Command palette','Ctrl+K'],
  ];
  function renderMediaShortcuts() {
    const article = node('article', undefined, 'plugin');
    article.id = 'media-shortcuts';
    article.append(node('strong', translate('Playback shortcuts')),
      node('p', translate('Enter an accelerator such as Ctrl+Alt+K. Leave empty to disable an action. Restart Mirlo to apply.'), 'desc'));
    const options = node('div', undefined, 'options');
    for (const [key, title, fallback] of shortcuts) {
      const label = node('label', translate(title), 'field');
      const input = node('input');
      input.type = 'text';
      input.id = `shortcut-${key}`;
      input.placeholder = translate('Disabled');
      input.maxLength = 128;
      input.spellcheck = false;
      input.autocomplete = 'off';
      const volume = ['volumeUp','volumeDown'].includes(key);
      const field = ['play_pause','next','previous'].includes(key) ? 'media_shortcuts' : 'desktop_shortcuts';
      const read = () => volume ? fullConfig.plugins['precise-volume']?.globalShortcuts?.[key] ?? '' :
        fullConfig[field]?.[key] ?? (key==='palette' ? runtime.paletteKey ?? fallback : fallback);
      const patch = value => volume ? {plugins:{'precise-volume':{globalShortcuts:{[key]:value.trim()}}}} :
        { [field]: { [key]: value.trim() } };
      if (volume) {
        input.dataset.path = 'globalShortcuts.' + key;
        volumeRefresh.push(() => {input.value = read();});
      }
      bind(input, read, patch, 'restart');
      label.appendChild(input);
      const widget = controls.shortcut(label,input,key,fallback,read,patch);
      const scope = controls.select('scope-' + key,'Shortcut scope', [['global','Global'],['local','Player only']],
        () => (fullConfig.local_shortcuts?.[key] ?? (key==='palette')) ? 'local':'global',
        mode => ({local_shortcuts:{[key]:mode==='local'}}),'restart');
      scope.children[0].setAttribute('aria-label', translate('Shortcut scope') + ' · ' + translate(title));
      widget.appendChild(scope);
      options.appendChild(widget);
    }
    article.appendChild(options);
    article.appendChild(node('small', translate('Volume keys require Precise volume.')));
    article.appendChild(node('small', translate('Availability is checked when saving. Another app may claim the combination later. Global app shortcuts on Linux require X11.')));
    groups.get('General').plugins.appendChild(article);
    rows.push({ element: article, category: 'General', title:translate('Playback shortcuts'),
      text: normalized(article.textContent), enabled: () => !!fullConfig.hotkeys_enabled ||
        (fullConfig.local_shortcuts?.palette ?? true) && !!el('shortcut-palette').value ||
        Object.values(fullConfig.local_shortcuts || {}).some(Boolean) });
  }

  function renderOption(plugin, option) {
    const label = node('label', undefined, `field${option.type === 'boolean' ? ' inline' : ''}${option.type === 'textarea' ? ' wide' : ''}`);
    const control = node(option.type === 'select' ? 'select' : option.type === 'textarea' ? 'textarea' : 'input');
    control.dataset.path = option.path.join('.');
    if (option.type === 'select') {
      for (const choice of option.choices) {
        const entry = node('option', translate(choice));
        entry.value = choice;
        control.appendChild(entry);
      }
    } else if (option.type === 'textarea') {
      control.rows = option.rows || 6;
      control.spellcheck = false;
    } else {
      control.type = option.type === 'boolean' ? 'checkbox' : option.type === 'number' ? 'number' : 'text';
      if (plugin.id === 'user-theme' && option.path[0] === 'accent') control.type = 'color';
      for (const property of ['min', 'max', 'step']) {
        if (option[property] !== undefined) control[property] = option[property];
      }
      if (option.type === 'number') control.required = true;
      if (option.path[0] === 'globalShortcuts') {
        control.maxLength = 128;
        control.spellcheck = false;
        control.autocomplete = 'off';
        control.placeholder = 'Ctrl+Alt+ArrowUp';
      }
    }
    const apply = option.apply || 'reload';
    const read = () => getPath(fullConfig.plugins[plugin.id], option.path) ?? option.default;
    const patch = (value) => {
      const result = { plugins: { [plugin.id]: {} } };
      setPath(result.plugins[plugin.id], option.path, value);
      return result;
    };
    bind(control, read, patch, apply);
    if (option.type === 'boolean') label.append(control, node('span', translate(option.label)));
    else label.append(node('span', translate(option.label)), control);
    if (apply === 'restart') {
      label.appendChild(node('small', translate('Restart required for global shortcuts')));
      return controls.shortcut(label,control,option.path[1],option.default,read,patch);
    }
    return label;
  }

  function renderPlugin(plugin) {
    const category = plugin.category;
    const refreshers = plugin.id === 'equalizer' ? eqRefresh : plugin.id === 'precise-volume' ? volumeRefresh : [];
    refreshGroup = refreshers;
    const article = node('article', undefined, 'plugin');
    article.dataset.plugin = plugin.id;
    const head = node('div', undefined, 'head');
    const enabled = () => plugin.always || (fullConfig.plugins[plugin.id]?.enabled ?? plugin.enabled !== false);
    if (!plugin.always) {
      const toggle = node('input');
      toggle.type = 'checkbox';
      toggle.id = 'enabled-' + plugin.id;
      toggle.setAttribute('aria-label', `${translate('Enable')} ${translate(plugin.name)}`);
      bind(toggle, enabled, (value) => ({ plugins: { [plugin.id]: { enabled: value } } }), 'reload');
      head.appendChild(toggle);
    }
    head.appendChild(node('strong', translate(plugin.name)));
    if (plugin.reloadNeeded) {
      const label = plugin.id === 'equalizer' ? 'Reload to enable or disable' : 'Reload required';
      head.appendChild(node('span', translate(label), 'badge'));
    }
    controls.reset(plugin,head,() => refreshers.forEach(fn => fn()));
    article.appendChild(head);
    if (plugin.description) {
      const desc = node('p', translate(plugin.description), 'desc');
      desc.id = 'description-' + plugin.id;
      if (!plugin.always) head.children[0].setAttribute('aria-describedby',desc.id);
      article.appendChild(desc);
    }
    const options = node('div', undefined, 'options');
    if (plugin.id === 'user-theme') {
      drawTheme = window.renderMirloTheme({
        node, t:translate, options, plugin, renderOption, save, status, refreshers,
        jump:jumpToPlugin, album:()=>fullConfig.plugins['album-color-theme'],
      });
    } else if (plugin.id === 'disable-autoplay') {
      options.appendChild(controls.select('autopause-mode','Pause automatically',[
        ['first','On first load only'], ['later','Between tracks only'], ['both','On first load and between tracks'],
      ], () => {
        const value = fullConfig.plugins[plugin.id];
        return value?.applyOnce ? 'first' : value?.pauseOnStart === false ? 'later' : 'both';
      },mode=>({plugins:{[plugin.id]:{applyOnce:mode === 'first',pauseOnStart:mode !== 'later'}}}),'reload'));
    } else {
      for (const option of plugin.options || []) if (option.path[0] !== 'globalShortcuts') options.appendChild(renderOption(plugin, option));
    }
    article.appendChild(options);
    if (plugin.id === 'equalizer') window.renderMirloEqualizer({
      article, node, t:translate, config:()=>fullConfig, save, status, onRefresh:fn=>refreshers.push(fn),
    });
    refreshGroup = null;
    groups.get(category).plugins.appendChild(article);
    rows.push({ element: article, category, enabled, title:translate(plugin.name),
      text: normalized([plugin.id, article.textContent,
        ...(plugin.options || []).map(option => translate(option.label))].join(' ')) });
  }

  function renderCountdown() {
    let text = translate('No timer running.');
    if (timerState.mode === 'track') text = translate('At the end of this track');
    else if (timerState.mode === 'expired') text = translate('Pausing playback…');
    else if (timerState.mode === 'minutes') {
      const seconds = Math.max(0, Math.ceil((timerState.endsAt - Date.now()) / 1000));
      text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    }
    el('timer-countdown').textContent = text;
    el('timer-start').disabled = timerBusy;
    el('timer-cancel').disabled = timerBusy || timerState.mode === 'off';
    el('timer-extend').disabled = timerBusy || timerState.mode !== 'minutes' || timerState.endsAt - Date.now() > 1430 * 60000;
    el('timer-extend').hidden = timerState.mode !== 'minutes';
  }

  function scheduleCountdown() {
    if (document.hidden || timerState.mode === 'off') {
      if (countdown !== null) clearInterval(countdown);
      countdown = null;
    } else if (countdown === null) {
      countdown = setInterval(() => {
        if (document.hidden || timerState.mode === 'off') return;
        renderCountdown();
        refreshTimer();
      }, 1000);
    }
  }

  function acceptTimer(snapshot) {
    if (snapshot.id < timerState.id) return;
    if (snapshot.id !== timerState.id && ['minutes', 'track'].includes(snapshot.mode)) {
      el('timer-fade').checked = !!snapshot.fade;
    }
    const changed = timerState.mode !== snapshot.mode;
    timerState = snapshot;
    if (changed) window.refreshMirloCommands?.();
    scheduleCountdown();
    renderCountdown();
    filter();
  }

  async function refreshTimer() {
    if (timerPolling || timerBusy || document.hidden) return;
    const request = timerRequest;
    timerPolling = true;
    try {
      const snapshot = await invoke('get_sleep_timer');
      if (request === timerRequest) acceptTimer(snapshot);
    } catch (_) {
      if (request === timerRequest) el('timer-countdown').textContent = translate('Could not read the timer.');
    } finally {
      timerPolling = false;
    }
  }

  async function setTimer(preset) {
    timerRequest++;
    timerBusy = true;
    renderCountdown();
    try {
      acceptTimer(await invoke('set_sleep_timer', { preset, fade:el('timer-fade').checked }));
      status(translate(preset === 'off' ? 'Timer canceled.' :
        preset === 'extend' ? 'Added 10 minutes.' : 'Timer started.'));
      return true;
    } catch (error) {
      status(`${translate('Could not set the timer.')} ${translate(String(error))}`, true);
    } finally {
      timerBusy = false;
      renderCountdown();
    }
  }

  function renderTimer() {
    const article = node('article', undefined, 'plugin');
    article.id = 'sleep-timer';
    article.append(node('strong', translate('Sleep timer')),
      node('p', translate('Pauses playback, including while Mirlo is in the tray. Resets when Mirlo exits.'), 'desc'));
    const actions = node('div', undefined, 'timer-actions');
    const label = node('label', translate('Duration'), 'field');
    const select = node('select');
    select.id = 'timer-preset';
    for (const [value, text] of [['15', '15 minutes'], ['30', '30 minutes'], ['60', '60 minutes'], ['custom', 'Custom duration'], ['track', 'At the end of this track']]) {
      const choice = node('option', translate(text));
      choice.value = value;
      select.appendChild(choice);
    }
    select.value = '15';
    label.appendChild(select);
    const start = node('button', translate('Start timer'));
    start.id = 'timer-start';
    const customLabel = node('label',translate('Minutes (1–1440)'), 'field');
    const custom = node('input');
    Object.assign(custom, { id:'timer-custom',type:'number',min:1,max:1440,step:1,required:true,value:'45' });
    customLabel.appendChild(custom);
    customLabel.hidden = true;
    select.addEventListener('change', () => { customLabel.hidden = select.value !== 'custom'; });
    start.addEventListener('click', () => {
      if (select.value !== 'custom') return setTimer(select.value);
      const n = Number(custom.value);
      if (!Number.isInteger(n) || n < 1 || n > 1440) {
        status(translate('Enter a whole number from 1 to 1440.'),true);
        return;
      }
      return setTimer(String(n));
    });
    const extend = node('button',translate('Add 10 min'));
    extend.id = 'timer-extend';
    extend.addEventListener('click', () => setTimer('extend'));
    const fade = node('input');
    fade.id = 'timer-fade';
    fade.type = 'checkbox';
    const fadeLabel = node('label',undefined,'field inline fade');
    fadeLabel.append(fade,node('span',translate('Fade out during the last 30 seconds')));
    const cancel = node('button', translate('Cancel timer'));
    cancel.id = 'timer-cancel';
    cancel.addEventListener('click', () => setTimer('off'));
    const countdown = node('output', undefined, 'countdown');
    countdown.id = 'timer-countdown';
    countdown.setAttribute('role', 'timer');
    countdown.setAttribute('aria-live', 'off');
    actions.append(label, customLabel, start, extend, cancel);
    article.append(actions, fadeLabel, countdown,
      node('small', translate('Changing tracks cancels the end-of-track timer. System sleep counts toward timed pauses.')));
    groups.get('Playback').plugins.appendChild(article);
    rows.push({ element: article, category: 'Playback', title:translate('Sleep timer'), text: normalized(article.textContent),
      enabled: () => timerState.mode !== 'off' });
    renderCountdown();
  }

  async function init() {
    try {
      const [language, manifest, config, platform] = await Promise.all([
        invoke('get_settings_locale'), invoke('get_plugin_manifest'), invoke('get_config'),
        invoke('get_settings_runtime'),
      ]);
      runtime = platform;
      pendingReload = !!runtime.reloadPending;
      document.documentElement.lang = language === 'es' ? 'es' : 'en';
      translate = (text) => language === 'es' ? (window.__MIRLO_SETTINGS_ES__[text] ?? text) : text;
      document.title = `Mirlo - ${translate('Settings')}`;
      for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = translate(element.dataset.i18n);
      el('search').placeholder = translate('Search by name or option…');
      el('reload').title = translate('Reloads the player page so extension changes apply');
      const all = node('option', translate('All categories'));
      all.value = '';
      el('category').appendChild(all);
      fullConfig = config;
      fullConfig.plugins ||= {};
      for (const category of categories) {
        const choice = node('option', translate(category));
        choice.value = category;
        el('category').appendChild(choice);
        const section = node('section');
        const heading = node('h2', translate(category));
        heading.id = `category-${category}`;
        section.setAttribute('aria-labelledby', heading.id);
        const general = node('div', undefined, 'general');
        const plugins = node('div');
        section.append(heading, general, plugins);
        el('groups').appendChild(section);
        groups.set(category, { section, general, plugins });
      }
      controls = window.createMirloControls({
        node, t:translate, config:()=>fullConfig, runtime:()=>runtime, save, bind, invoke, status,
        row:addRow, refreshRuntime,
      });
      experience = window.installExperience({
        node, t:translate, row:addRow, el, config:()=>fullConfig, runtime:()=>runtime, controls, bind,
        status, invoke, save, manifest, saved:()=>saveQueue, jumpToSetting,
      });
      controls.general(experience);
      renderTimer();
      renderGeneral();
      renderLink();
      renderPlaybackTools();
      renderMediaShortcuts();
      window.renderSettingsManager({
        node, t:translate, row:addRow, status, run:manage, categories, labels:managerLabels, manifest, jump:jumpToPlugin,
      });
      window.renderMusicLibrary({node, t:translate, invoke, status, el});
      controls.diagnostics(experience);
      for (const plugin of manifest) renderPlugin(plugin);
      window.installCommandPalette({
        node, t:translate, invoke, el, normalized, rows, shortcuts, jumpToSetting, status, route:experience.route,
        timer:()=>timerState, setTimer, runtime:()=>runtime, config:()=>fullConfig, saved:()=>saveQueue,
      });
      for (const id of ['search', 'category', 'enabled-only', 'reload']) el(id).disabled = false;
      filter();
      experience.route(window.location?.hash);
      let applied = false;
      try {
        applied = window.sessionStorage.getItem('mirlo.settings.applied') === '1';
        window.sessionStorage.removeItem('mirlo.settings.applied');
      } catch (_) {}
      status(applied ? translate('Preferences applied. A backup is available.') : '');
      await refreshTimer();
    } catch (error) {
      status(`${translate('Could not load settings.')} ${String(error)}`, true);
    }
  }
  async function refreshWindow() {
    if (!runtime || !el('timer-countdown')) return;
    scheduleCountdown();
    if (document.hidden) return;
    refreshTimer();
    const reload = pendingReload;
    const restart = runtime.restartPending;
    try {
      await refreshRuntime();
      filter();
      if (reload !== pendingReload || restart !== runtime.restartPending) status('');
    } catch (_) {}
  }
  document.addEventListener('visibilitychange', refreshWindow);
  window.addEventListener('focus', refreshWindow);
  window.addEventListener('mirlo:quick-settings', refreshWindow);
  window.addEventListener('mirlo:desktop', async () => {
    await saveQueue;
    try {
      const latest = await invoke('get_config');
      fullConfig.plugins.equalizer = latest.plugins.equalizer;
      eqRefresh.forEach(fn=>fn());
      await refreshWindow();
    } catch (_) { status(translate('Could not load settings.'),true); }
  });
  el('restart').addEventListener('click', async () => {
    el('restart').disabled = true;
    await saveQueue;
    if (lastSaveFailed || !runtime.restartPending) return;
    try { await invoke('restart_app'); }
    catch (_) { status(translate('Could not restart Mirlo.'),true); }
  });
  // Ctrl+F and Enter provide a short keyboard path to the first match.
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey ||
        event.shiftKey || event.metaKey || event.key.toLowerCase() !== 'f' ||
        !el('music').hidden || el('command-dialog')?.open || el('welcome-dialog')?.open) return;
    event.preventDefault();
    el('search').focus();
    el('search').select();
  });
  el('search').addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      el('search').value = '';
      filter();
    } else if (event.key === 'Enter') {
      const first = rows.find(row => !row.element.hidden);
      if (first) { event.preventDefault(); jumpToSetting(first); }
    }
  });
  el('search').addEventListener('input', filter);
  el('category').addEventListener('change', filter);
  el('enabled-only').addEventListener('change', filter);
  el('reload').addEventListener('click', async () => {
    el('reload').disabled = true;
    await saveQueue;
    try {
      await invoke('reload_player');
      if (!runtime.safeMode) pendingReload = false;
      status(translate('Player reloaded.'));
    } catch (error) {
      status(`${translate('Could not reload the player.')} ${String(error)}`, true);
    } finally {
      el('reload').disabled = false;
    }
  });
  init();
})();
