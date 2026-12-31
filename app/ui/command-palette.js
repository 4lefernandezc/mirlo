// This dialog belongs to Settings. No search text, bindings or music data
// are injected into the remote page.
'use strict';
window.installCommandPalette = ({node,t,el,invoke,normalized,rows,shortcuts,jumpToSetting,
  runtime,config,timer,setTimer,saved,status,route}) => {
  const trigger=el('commands');
  const labels=new Map(shortcuts.map(([key,title])=>[key,title]));
  const playback=['play_pause','next','previous','repeat','mute','volumeUp','volumeDown',
    'back','forward','slower','faster','markA','markB','clearAB'];
  const aliases={'user-theme':t('Change theme'),equalizer:t('Open equalizer')};
  const tools=['lyrics','copyLink','copyTitle','album','artist'];
  const direct=action=>invoke('palette_action',{action});
  let dialog,input,results,message;
  let temporary=false,busy=false,revision=0,delay,selected=0,choices=[],moved=false;

  function create() {
    dialog=node('dialog');
    dialog.id='command-dialog';
    dialog.setAttribute('aria-label',t('Command palette'));
    const top=node('div',undefined,'command-top');
    input=node('input');
    input.id='command-query';
    input.type='text';
    input.maxLength=200;
    input.placeholder=t('Search music, actions or settings…');
    input.autocomplete='off';
    input.spellcheck=false;
    for (const [key,value] of Object.entries({
      role:'combobox','aria-label':input.placeholder,'aria-autocomplete':'list',
      'aria-controls':'command-results','aria-expanded':'true',
    })) input.setAttribute(key,value);
    const close=node('button','Esc');
    close.type='button';
    close.id='command-close';
    close.setAttribute('aria-label',t('Close command palette'));
    close.addEventListener('click',()=>dismiss());
    top.append(input,close);
    results=node('div');
    results.id='command-results';
    results.setAttribute('role','listbox');
    results.setAttribute('aria-label',t('Results'));
    message=node('div',undefined,'command-message');
    message.setAttribute('role','status');
    const hints=node('div',undefined,'command-hints');
    hints.append(node('kbd','↑ ↓'),node('span',t('Navigate')),node('kbd','Enter'),node('span',t('Select result')));
    dialog.append(top,results,message,hints);
    document.body.appendChild(dialog);
    input.addEventListener('input',()=>search(true));
    input.addEventListener('keydown',event=>{
      if (event.isComposing || !['ArrowUp','ArrowDown','Enter'].includes(event.key)) return;
      event.preventDefault();
      if (busy || !choices.length) return;
      if (event.key==='Enter') {
        if (!event.repeat) return execute(choices[selected]);
        return;
      }
      moved=true;
      select((selected+(event.key==='ArrowDown'?1:-1)+choices.length)%choices.length,true);
    });
    dialog.addEventListener('cancel',event=>{event.preventDefault();return dismiss();});
    dialog.addEventListener('click',event=>{if (event.target===dialog) return dismiss();});
  }

  function select(index,scroll) {
    selected=index;
    for (let i=0;i<choices.length;i++) {
      choices[i].element.setAttribute('aria-selected',String(i===index));
    }
    const option=choices[index]?.element;
    input.setAttribute('aria-activedescendant',option?.id || '');
    if (scroll) option?.scrollIntoView({block:'nearest'});
  }

  function render(text,library,ready) {
    const previous=moved ? choices[selected]?.id : null;
    choices=[];
    results.textContent='';
    const query=normalized(text);
    const words=query.split(/\s+/).filter(Boolean);
    const group=(title,entries,limit)=>{
      const matches=[];
      for (const entry of entries) {
        const name=normalized(entry.title);
        const alias=normalized(entry.alias || '');
        // A track title beside a command identifies its target. Searching for
        // that title should select the music, never a library write.
        const full=normalized([name,alias,entry.extra].join(' '));
        if (!entry.match && !words.every(word=>full.includes(word))) continue;
        const score=!text || entry.match ? 0 : name===query || alias===query ? 4 :
          name.startsWith(query) || alias.startsWith(query) ? 3 :
          words.every(word=>name.includes(word)) ? 2 : full.includes(query) ? 1 : 0;
        matches.push({...entry,score});
      }
      if (!matches.length) return;
      const section=node('div',undefined,'command-group');
      section.setAttribute('role','group');
      section.setAttribute('aria-label',t(title));
      const heading=node('div',t(title),'command-heading');
      heading.setAttribute('aria-hidden','true');
      section.appendChild(heading);
      for (const entry of matches.sort((a,b)=>b.score-a.score).slice(0,limit)) {
        const index=choices.length;
        const option=node('div',undefined,'command-result');
        option.id='command-result-'+index;
        option.dataset.command=entry.id;
        option.setAttribute('role','option');
        option.appendChild(node('span',entry.title));
        if (entry.detail) option.appendChild(node('small',entry.detail));
        // Retain input focus until the selected command finishes.
        option.addEventListener('mousedown',event=>event.preventDefault());
        option.addEventListener('click',()=>execute(entry));
        section.appendChild(option);
        entry.element=option;
        choices.push(entry);
      }
      results.appendChild(section);
    };

    const action=id=>({id,title:t(labels.get(id)),extra:labels.get(id),run:()=>direct(id)});
    group('Playback',playback.map(action),text?10:4);
    const actions=[];
    const current=library?.current;
    if (current) {
      for (const [mark,title] of [['favorite','Add to local favorites'],['later','Listen later']]) {
        if (current[mark]) continue;
        actions.push({id:mark,title:t(title),detail:current.item.title,run:async()=>{
          await invoke('manage_library',{request:{action:'mark',mark,enabled:true,link:current.item.link},query:{view:'quick'}});
          if (!el('music').hidden) window.dispatchEvent(new Event('mirlo:library'));
          status(t('Library updated.'));
        }});
      }
    }
    for (const id of tools) {
      if (id==='lyrics' && (runtime().safeMode || config().plugins['synced-lyrics']?.enabled===false)) continue;
      actions.push(action(id));
    }
    const presets=timer().mode==='off' ? [['30','30 minutes'],['15','15 minutes'],['60','60 minutes'],['track','At the end of this track']] :
      [['off','Cancel timer'],...(timer().mode==='minutes'?[['extend','Add 10 min']]:[])];
    for (const [preset,label] of presets) {
      const title=['extend','off'].includes(preset)?t(label):t('Start timer')+' · '+t(label);
      actions.push({id:'timer-'+preset,title,extra:t('Sleep timer'),run:async()=>{
        if (!await setTimer(preset)) throw Error();
      }});
    }
    group('Actions',text?actions:actions.filter(a=>['favorite','later','lyrics','timer-30','timer-off'].includes(a.id)),10);

    const music=(view,title,detail,match=false)=>({id:'view-'+view,title,detail,match,
      navigate:()=>window.mirloLibrary(true,view)});
    const items=(library?.entries || []).map(({item,history})=>({
      id:'link-'+item.link,title:item.title,detail:[item.artist,t(history?'History':'Saved')].filter(Boolean).join(' · '),
      match:true,run:()=>invoke('open_music_link',{link:item.link}),
    }));
    for (const name of library?.collections || []) {
      items.push(music('collection:'+name,name,t('Collections'),true));
    }
    const links=[music('all',t('My library')),music('favorite',t('Favorites')),
      music('later',t('Listen later')),music('history',t('History'))];
    group('My library',text?[...items,...links]:[...links,...items],text?18:7);
    const settings=rows.filter(row=>text || ['equalizer','user-theme'].includes(row.element.dataset.plugin) ||
      row.element.id==='sleep-timer').map(row=>({
        id:'setting-'+rows.indexOf(row),title:row.title,detail:t(row.category),extra:row.text+' '+t(row.category),alias:aliases[row.element.dataset.plugin],
        navigate:()=>jumpToSetting(row),
      }));
    settings.push({id:'settings',title:t('Open Settings'),navigate:()=>window.mirloLibrary(false)});
    group('Settings',settings,text?12:4);
    if (text && ready) group('YouTube Music',[{
      id:'catalog',title:t('Search YouTube Music'),detail:text,match:true,
      run:()=>invoke('palette_action',{action:'search',query:text}),
    }],1);
    const index=previous?choices.findIndex(choice=>choice.id===previous):-1;
    select(Math.max(0,index),index>=0);
    if (index<0) results.scrollTop=0;
  }

  function search(debounce=false) {
    if (!dialog?.open || busy) return;
    const token=++revision;
    clearTimeout(delay);
    const text=input.value.trim();
    moved=false;
    message.textContent=t('Searching this device…');
    render(text,null,false);
    const find=async()=>{
      let library;
      try {
        library=await invoke('manage_library',{request:{action:'list'},query:{view:'quick',search:text}});
      } catch (_) { /* Keep commands and settings available without a readable library. */ }
      if (token!==revision || !dialog.open) return;
      render(text,library,true);
      message.textContent=library?'':t('Local music unavailable.');
    };
    if (debounce && text) delay=setTimeout(find,90);
    else return find();
  }

  // A launch fragment is a one-time destination. Applying a settings
  // snapshot reloads this page and must not reopen a dismissed dialog.
  function keepSettings() {
    temporary=false;
    if (window.location?.hash==='#commands') window.location.hash='';
  }

  function hide() {
    ++revision;
    clearTimeout(delay);
    dialog.close();
    choices=[];
    input.value=results.textContent=message.textContent='';
  }
  async function dismiss() {
    if (busy || !dialog?.open) return;
    hide();
    if (temporary) {
      temporary=false;
      try { await direct('dismiss'); } catch (_) { /* Settings can also be closed manually. */ }
    }
  }
  async function execute(entry) {
    if (busy || !dialog.open || !choices.some(choice=>choice.element===entry.element)) return;
    busy=input.disabled=true;
    clearTimeout(delay);
    ++revision;
    try {
      await saved();
      if (entry.navigate) {
        keepSettings();
        hide();
        await entry.navigate();
      } else {
        await entry.run();
        busy=input.disabled=false;
        await dismiss();
      }
    } catch (_) {
      message.textContent=t('Could not run this command. Try again.');
    } finally {
      busy=input.disabled=false;
      if (dialog.open) input.focus();
    }
  }

  function open() {
    if (busy) return;
    if (!dialog) create();
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
    return search();
  }
  window.refreshMirloCommands=()=>search();
  window.mirloRoute=fragment=>{
    if (fragment==='#commands') return open();
    keepSettings();
    if (dialog?.open) hide();
    if (fragment==='#welcome' || fragment==='#updates') {
      window.mirloLibrary(false);
      return route(fragment);
    }
    return window.mirloLibrary(fragment==='#library');
  };
  trigger.disabled=false;
  trigger.addEventListener('click',open);
  document.addEventListener('keydown',event=>{
    if (el('welcome-dialog')?.open || event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey ||
        event.shiftKey || event.metaKey || event.key.toLowerCase()!=='k') return;
    event.preventDefault();
    if (!event.repeat) return open();
  });
  for (const event of ['mirlo:track','mirlo:quick-settings']) window.addEventListener(event,()=>search());
  if (window.location?.hash==='#commands') {
    temporary=true;
    open();
  }
};
