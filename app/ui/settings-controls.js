// Local Settings widgets. All persistent changes run through the same field-patch queue.
window.createMirloControls = ({ node, t, config, runtime, save, bind, invoke, status, row, refreshRuntime }) => {
  function button(id, label, click) {
    const b = node('button', t(label));
    b.type = 'button';
    b.id = id;
    b.addEventListener('click', click);
    return b;
  }

  function select(id, title, choices, read, patch, apply) {
    const label = node('label', t(title), 'field');
    const control = node('select');
    control.id = id;
    for (const [value, text] of choices) {
      const option = node('option', t(text));
      option.value = value;
      control.appendChild(option);
    }
    label.appendChild(control);
    bind(control, read, patch, apply);
    return label;
  }

  function general(experience) {
    const language = select('language', 'Mirlo language', [
      ['system', 'System language'], ['es', 'Español'], ['en', 'English'],
    ], () => config().language || 'system', language => ({ language }), 'restart');
    language.appendChild(node('small', t('Restart Mirlo to apply')));
    row(language, 'General', () => true,false,undefined,'Mirlo language');
    const resume = select('resume-mode', 'When Mirlo opens', [
      ['off', 'Do not restore'], ['paused', 'Restore position in pause'], ['previous', 'Restore previous playback state'],
    ], () => config().resume_playback === false ? 'off' : config().resume_paused ? 'paused' : 'previous',
    mode => ({ resume_playback: mode !== 'off', resume_paused: mode === 'paused' }), 'now');
    resume.appendChild(node('small', t('Restores your last track and position when Mirlo starts.')));
    row(resume, 'Playback', () => config().resume_playback !== false,false,undefined,'When Mirlo opens');
    for (const [key, title, description] of [
      ['discreet', 'Discreet session', 'Pauses Discord, notifications, optional lookups and position saving until you quit. YouTube Music manages its own history.'],
      ['safeMode', 'Run without extensions', 'Reloads the player without extensions or custom CSS for this session. Your preferences are kept.'],
    ]) {
      const label = node('label', undefined, 'field inline');
      const input = node('input');
      input.id = key;
      input.type = 'checkbox';
      input.checked = !!runtime()[key];
      const copy = node('span', t(title));
      copy.appendChild(node('small', t(description)));
      label.append(input, copy);
      input.addEventListener('change', async () => {
        if (key === 'safeMode') return experience.setSafeMode(input.checked);
        input.disabled = true;
        try {
          await invoke('set_session_mode', { mode: key, enabled: input.checked });
          runtime()[key] = input.checked;
          status(t('Session updated.'));
        } catch (_) {
          input.checked = !!runtime()[key];
          status(t('Could not change the session.'), true);
        } finally { input.disabled = false; }
      });
      row(label, 'General', () => input.checked,false,undefined,title);
    }
  }

  function diagnostics(experience) {
    const box = node('details', undefined, 'plugin diagnostics');
    box.id = 'diagnostics';
    box.appendChild(node('summary', t('Local diagnostics')));
    const output = node('textarea');
    output.id = 'support-summary';
    output.readOnly = true;
    output.rows = 9;
    output.setAttribute('aria-label', t('Support summary'));
    const render = () => {
      const d = runtime().diagnostics;
      if (!d) { output.value = t('Unavailable'); return; }
      const list = values => values?.map(t).join(', ') || t('None');
      const yesNo = flag => t(flag ? 'Yes' : 'No');
      const codecs = d.codecs ? ['MSE','AAC','Opus','H.264'].map((codec,i) =>
        codec + ' ' + yesNo(d.codecs[i])).join('  ·  ') : t('Awaiting player');
      output.value = [
        ['Mirlo', d.version], ['Installation', d.installation], ['Web engine', d.engine],
        ['Desktop', d.display], ['Codecs', codecs], ['Registered shortcuts', d.shortcuts],
        ['Unavailable shortcuts', list(d.failedKeys)], ['Extension errors', list(d.failedPlugins)],
        ['Renderer isolation disabled', yesNo(d.sandboxFallback)],
      ].map(([name,value]) => t(name) + '    ' + value).concat(experience.summary() || []).join('\n');
    };
    let request = 0;
    const refresh = async () => {
      const token = ++request;
      try {
        await refreshRuntime();
        if (token === request) await experience.inspect();
      } catch (_) {
        if (token === request) status(t('Could not refresh diagnostics.'), true);
      }
    };
    const actions = node('div', undefined, 'actions');
    actions.append(button('diagnostics-refresh', 'Refresh', refresh),
      button('diagnostics-copy', 'Copy summary', async () => {
        try {
          await navigator.clipboard.writeText(output.value);
          status(t('Summary copied.'));
        } catch (_) {
          output.focus();
          output.select();
          status(t('Press Ctrl+C to copy the selection.'));
        }
      }));
    box.addEventListener('toggle', () => {
      if (box.open) return refresh();
      ++request;
      experience.cancelInspection();
    });
    box.append(node('p', t('The summary excludes tracks, account details, paths and shortcut combinations.'), 'desc'), output, actions);
    experience.attach(box, render);
    render();
    row(box, 'General', () => true, true);
    const info = runtime().diagnostics;
    if (info?.sandboxFallback || info?.failedKeys?.length || info?.display === 'Wayland') {
      const warning = node('div', undefined, 'warning');
      warning.setAttribute('role', 'status');
      if (info.sandboxFallback) warning.appendChild(node('p', t('WebKit is running without renderer isolation.')));
      if (info.display === 'Wayland') warning.appendChild(node('p', t('Global shortcuts require X11. Media controls still use MPRIS.')));
      if (info.failedKeys?.length) warning.appendChild(node('p', t('Unavailable shortcuts') + ' · ' + info.failedKeys.map(t).join(', ')));
      document.getElementById('notice').appendChild(warning);
    }
  }

  function shortcut(field, input, key, fallback, read, patch) {
    const wrap = node('div', undefined, 'shortcut');
    const actions = node('div', undefined, 'actions');
    let listening = false;
    const finish = () => { listening = false; capture.textContent = t('Record'); };
    const write = async value => {
      finish();
      input.value = value;
      input.disabled = capture.disabled = reset.disabled = true;
      try { await save(patch(value), 'restart'); }
      catch (_) { input.value = read(); }
      finally { input.disabled = capture.disabled = reset.disabled = false; }
    };
    const capture = button('capture-' + key, 'Record', () => {
      if (listening) return finish();
      capture.focus();
      listening = true;
      capture.textContent = t('Press keys…');
      status(t('Press a combination. Escape cancels.'));
    });
    const reset = button('default-' + key, 'Default', () => write(fallback));
    capture.addEventListener('blur', () => { if (listening) { finish(); status(''); } });
    capture.addEventListener('keydown', event => {
      if (!listening || event.key === 'Tab') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') { finish(); status(''); return; }
      if (['Meta', 'Alt', 'Shift', 'Control', 'AltGraph'].includes(event.key)) return;
      const code = event.code;
      if (!code || code === 'Unidentified') { status(t('Use manual entry for this key.'), true); return; }
      const key = code.replace(/^Key([A-Z])$/, '$1').replace(/^Digit([0-9])$/, '$1');
      return write([event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
        event.metaKey && 'Super', key].filter(Boolean).join('+'));
    });
    for (const b of [capture, reset]) b.setAttribute('aria-label', b.textContent + ' · ' + field.textContent);
    actions.append(capture,reset);
    wrap.append(field,actions);
    return wrap;
  }

  function reset(plugin, head, refresh) {
    const controls = node('div', undefined, 'actions reset');
    const warning = node('small', t(plugin.id === 'equalizer' ? 'All local EQ profiles will be removed.' :
      plugin.id === 'synced-lyrics' ? 'Timing adjustments for all songs will be removed.' :
      'Only reset this extension, including its saved preferences.'));
    warning.hidden = true;
    const ask = button('reset-' + plugin.id, 'Reset', () => show(true));
    const cancel = button('cancel-reset-' + plugin.id, 'Cancel', () => show(false));
    const confirm = button('confirm-reset-' + plugin.id, 'Restore defaults', async () => {
      confirm.disabled = true;
      try {
        await save({}, 'reload', plugin.id);
        refresh();
        show(false);
      } catch (_) { /* save() has already reported the failure */ }
      finally { confirm.disabled = false; }
    });
    function show(value) {
      ask.hidden = value;
      cancel.hidden = confirm.hidden = warning.hidden = !value;
      if (value) cancel.focus();
      else ask.focus();
    }
    ask.setAttribute('aria-label', t('Reset') + ' · ' + t(plugin.name));
    ask.title = t('Only reset this extension, including its saved preferences.');
    confirm.hidden = cancel.hidden = true;
    controls.append(ask, warning, cancel, confirm);
    head.appendChild(controls);
  }

  return { general, diagnostics, shortcut, reset, select };
};
