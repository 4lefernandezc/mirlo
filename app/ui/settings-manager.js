// Local Settings only. Expensive operations start on explicit interaction.
window.renderSettingsManager = function ({node, t, row, status, run, categories, labels, manifest, jump}) {
  const button = (id, label, click) => {
    const b = node('button', t(label));
    b.id = id;
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  };
  const actions = (...items) => {
    const bar = node('div', undefined, 'actions');
    bar.append(...items);
    return bar;
  };
  const section = (id, title, description) => {
    const panel = node('details', undefined, 'plugin diagnostics manager');
    panel.id = id;
    panel.append(node('summary', t(title)), node('p', t(description), 'desc'));
    return panel;
  };
  const control = (tag, id, title) => {
    const input = node(tag);
    input.id = id;
    input.setAttribute('aria-label', t(title));
    return input;
  };
  const field = (title, input) => {
    const label = node('label', undefined, 'field');
    label.append(node('span', t(title)), input);
    return label;
  };
  const option = (select, value, label) => {
    const item = node('option', label);
    item.value = value;
    select.appendChild(item);
  };
  // Confirm inline. The player and Settings do not need browser dialogs.
  function confirm(panel, id, question, onAccept) {
    const box = node('div', undefined, 'actions manager-confirm');
    box.id = id;
    const cancel = button(id+'-cancel', 'Cancel', () => {
      box.hidden = true;
      pending = null;
    });
    let pending = onAccept;
    const accept = button(id+'-ok', 'Confirm', () => {
      const action = pending;
      pending = null;
      box.hidden = true;
      return action && action();
    });
    box.append(node('span', question),cancel,accept);
    panel.appendChild(box);
    cancel.focus();
  }

  const library = section('settings-library','Settings profiles and backups',
    'Export preferences to Downloads or restore selected categories. Files exclude sessions, credentials, custom CSS, private URLs, named EQ profiles and song data.');
  const body = node('fieldset');
  body.append(actions(
    button('settings-export','Export settings',async () => {
      const result = await request({action:'export'});
      if (result) status(t('Saved in Downloads')+' · '+result.name);
    }),
    button('backup-create','Back up now',()=>edit({action:'backup'}))
  ));
  body.appendChild(node('small',t('The last 10 backups are kept locally. Applying changes also creates a backup.')));
  const name = control('input','settings-profile-name','New profile name');
  name.type = 'text';
  name.placeholder = t('New profile name');
  name.maxLength = 40;
  const create = button('settings-profile-create','Save profile',()=>edit({action:'create',name:name.value.trim()}));
  body.append(node('h3',t('Local profiles')),actions(name,create));

  const source = control('select','settings-source','Import from');
  const file = control('input','settings-file','Settings file');
  file.type = 'file';
  file.accept = '.json,application/json';
  let sources = [];
  const selected = () => sources[Number(source.value)];
  const rename = button('settings-profile-rename','Rename',()=>edit({
    action:'rename',name:selected().name,new:name.value.trim(),
  }));
  const update = button('settings-profile-update','Replace profile',()=> {
    const profile = selected();
    ask('Replace this profile with your current settings?',()=>edit({action:'update',name:profile.name}));
  });
  const remove = button('settings-source-delete','Delete',()=> {
    const target = selected();
    ask('Delete the selected profile or backup?',()=>edit({action:'delete',source:target}));
  });
  const sourceActions = actions(rename,update,remove);
  const confirmArea = node('div');
  function ask(title, action) {
    confirmArea.textContent = '';
    confirm(confirmArea,'settings-confirm',t(title),action);
  }
  body.append(field('Import from',source),file,sourceActions,confirmArea);

  const groups = new Map();
  const checks = node('div',undefined,'actions');
  for (const category of categories) {
    const check = control('input','import-'+category,t(category));
    check.type = 'checkbox';
    check.checked = true;
    check.addEventListener('change', invalidate);
    groups.set(category,check);
    const label = node('label',undefined,'field inline');
    label.append(check,node('span',t(category)));
    checks.appendChild(label);
  }
  const preview = node('div');
  preview.id = 'settings-preview';
  preview.setAttribute('aria-live','polite');
  const review = button('settings-review','Preview changes',reviewChanges);
  const apply = button('settings-apply','Apply and back up',async () => {
    if (!plan) return;
    const current = plan;
    invalidate();
    await request({...current,action:'apply'});
  });
  apply.className = 'primary';
  body.append(node('h3',t('Categories to restore')),checks,
    node('small',t('Selected categories replace existing preferences. Volume keys are in Sound.')),
    actions(review),preview,apply);
  library.appendChild(body);
  let plan;
  function invalidate() {
    confirmArea.textContent = '';
    plan = null;
    preview.textContent = '';
    apply.hidden = true;
    review.disabled = ![...groups.values()].some(check=>check.checked);
  }
  function changeSource() {
    invalidate();
    const kind = selected()?.kind;
    file.hidden = kind !== 'file';
    sourceActions.hidden = kind === 'file';
    rename.hidden = update.hidden = kind !== 'profile';
  }
  function populate(data, pick) {
    const previous = pick || selected();
    sources = [{kind:'file'},...data.profiles.map(name=>({kind:'profile',name})),
      ...data.backups.map(time=>({kind:'backup',time}))];
    source.textContent = '';
    let index = 0;
    sources.forEach((entry,i)=>{
      const label = entry.kind === 'file' ? t('Settings file') : entry.kind === 'profile'
        ? t('Profile')+' · '+entry.name : t('Backup')+' · '+new Date(entry.time).toLocaleString(document.documentElement.lang);
      option(source,String(i),label);
      if (previous && entry.kind===previous.kind && entry.name===previous.name && entry.time===previous.time) index=i;
    });
    source.value = String(index);
    changeSource();
  }
  source.addEventListener('change',changeSource);
  file.addEventListener('change',invalidate);
  populate({profiles:[],backups:[]});
  async function request(command) {
    body.disabled = true;
    try { return await run('manage_settings',{request:command}); }
    catch (_) { return null; }
    finally { body.disabled = false; }
  }
  async function edit(command) {
    const data = await request(command);
    if (!data) return;
    let next;
    if (['rename','create'].includes(command.action)) {
      next = {kind:'profile',name:command.new || command.name};
      name.value = '';
    }
    if (command.action === 'backup') next = {kind:'backup',time:data.backups[0]};
    populate(data,next);
    status(t('Saved.'));
  }
  library.addEventListener('toggle',async()=>{
    invalidate();
    if (!library.open) return;
    const data = await request({action:'list'});
    if (data) populate(data);
  });
  row(library,'General',()=>true,true,['Settings profiles and backups','Export settings','Import from',
    'Settings file','Preview changes','Back up now'].map(t).join(' '));

  const plugins = new Map(manifest.map(p=>[p.id,p]));
  function displayPath(path) {
    const [first,...rest] = path.split('.');
    const plugin = plugins.get(first);
    if (plugin) {
      const opt = plugin.options?.find(o=>o.path.join('.')===rest.join('.'));
      return t(plugin.name)+' · '+t(opt?.label || ({enabled:'Enabled',bands:'Bands',preamp:'Preamp',bypass:'Bypass'})[rest[0]] || rest.join(' '));
    }
    if (rest.length) {
      const shortcut = document.getElementById('shortcut-'+rest[0]);
      return t(first==='local_shortcuts'?'Player only':'Playback shortcuts')+' · '+
        (shortcut?.parentElement?.firstChild?.textContent || rest[0]);
    }
    return t(labels.get(first) || first.replaceAll('_',' '));
  }
  const display = value => {
    if (value === null) return t('Default');
    if (typeof value === 'boolean') return t(value ? 'Yes' : 'No');
    if (Array.isArray(value)) return value.join(', ');
    return value === '' ? t('Disabled') : t(String(value));
  };
  async function reviewChanges() {
    invalidate();
    let input = selected();
    if (input.kind === 'file') {
      const chosen = file.files?.[0];
      if (!chosen || chosen.size > 262144) return status(t('Choose a Mirlo JSON file up to 256 KiB.'),true);
      body.disabled = true;
      try { input = {kind:'file',text:await chosen.text()}; }
      catch (_) { return status(t('Invalid or unsupported settings file.'),true); }
      finally { body.disabled = false; }
    }
    const command = {action:'preview',source:input,categories:[...groups].filter(([,c])=>c.checked).map(([key])=>key)};
    const changes = await request(command);
    if (!changes) return;
    if (!changes.length) {
      preview.textContent = t('No changes.');
      return;
    }
    const list = node('ul',undefined,'manager-changes');
    for (const change of changes) {
      const item = node('li');
      item.append(node('span',t(change.category)+' · '+displayPath(change.path)),
        node('strong',display(change.before)+' → '+display(change.after)));
      list.appendChild(item);
    }
    preview.append(node('h3',t('Changes')+' · '+changes.length),list);
    plan = {...command,expected:changes};
    apply.hidden = false;
  }

  const storage = section('settings-storage','Storage',
    'Sizes are estimates. Clearing the player cache keeps cookies and sign-in data.');
  const refresh = button('storage-refresh','Refresh',()=>inspect('inspect'));
  const report = node('div');
  const prompt = node('div');
  const controls = node('fieldset');
  controls.append(refresh,report,prompt);
  storage.appendChild(controls);
  function usage(label,value) {
    const line = node('div',undefined,'manager-usage');
    line.append(node('span',label),node('strong',value));
    return line;
  }
  const size = bytes => {
    const unit = bytes<1024 ? 0 : bytes<1048576 ? 1 : bytes<1073741824 ? 2 : 3;
    return (bytes / (1024**unit)).toLocaleString(document.documentElement.lang,{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB'][unit];
  };
  async function inspect(action) {
    prompt.textContent = '';
    controls.disabled = true;
    try {
      const info = await run('manage_storage',{action});
      report.textContent = '';
      for (const [key,title] of [
        ['total','Total measured'],['cache','Player cache'],['temporary','Temporary files'],
        ['logs','Diagnostic logs'],['settings','Settings'],['library','Settings profiles and backups'],
        ['music','My library'],['other','Other data'],['lyricOffsets','Song timing adjustments'],['lyricChoices','Saved lyric versions'],
      ]) {
        const label = t(title);
        const amount = key==='lyricChoices' ? t('Player storage') : key==='lyricOffsets' ? String(info.offsets) : size(info[key]);
        const line = usage(label,amount);
        if (['cache','temporary','logs','lyricOffsets','lyricChoices'].includes(key)) {
          const clear = button('storage-'+key,'Clear',()=>{
            prompt.textContent = '';
            confirm(prompt,'storage-confirm',label+' · '+t('Clear these data permanently?'),()=>inspect(key));
          });
          clear.setAttribute('aria-label',t('Clear')+' · '+label);
          clear.disabled = key==='lyricOffsets' ? !info.offsets : ['temporary','logs'].includes(key) && !info[key];
          line.appendChild(clear);
        }
        report.appendChild(line);
      }
      if (info.partial) report.appendChild(node('small',t('Some sizes were unavailable.')));
      if (info.extensions.length) report.appendChild(node('h3',t('Extension data included in Settings')));
      for (const item of info.extensions) {
        const plugin = plugins.get(item.id);
        if (!plugin) continue;
        const line = usage(t(plugin.name),size(item.bytes));
        const open = button('storage-'+item.id,'Manage',()=>jump(item.id));
        open.setAttribute('aria-label',t('Manage')+' · '+t(plugin.name));
        line.appendChild(open);
        report.appendChild(line);
      }
    } catch (_) { /* run reports errors. */ }
    finally { controls.disabled=false; }
  }
  storage.addEventListener('toggle',()=>{ if(storage.open) return inspect('inspect'); });
  row(storage,'General',()=>true,true,['Storage','Player cache','Temporary files',
    'Diagnostic logs','Song timing adjustments','Saved lyric versions','Extension data included in Settings'].map(t).join(' '));
};
