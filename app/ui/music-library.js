// This page is local. The player never receives reading or editing privileges.
'use strict';
window.renderMusicLibrary = ({node,t,invoke,status,el}) => {
  const main=el('music'), route=el('library-switch');
  const views={all:'Saved',favorite:'Favorites',later:'Listen later',history:'History'};
  const kinds={track:'Track',album:'Album',artist:'Artist',playlist:'Playlist'};
  const outcomes={partial:'Partial',finished:'Finished',skipped:'Skipped'};
  const query={view:'all',filter:'',search:'',page:0};
  let data, pending=false, revision=0, repeat=false;
  const button=(id,title,click)=>{
    const b=node('button',t(title));
    b.type='button';
    if (id) b.id=id;
    b.addEventListener('click',click);
    return b;
  };
  const field=(id,label,tag='input')=>{
    const input=node(tag);
    input.id=id;
    input.setAttribute('aria-label',t(label));
    if (tag==='input') {
      input.type='text';
      input.placeholder=t(label);
    }
    return input;
  };
  const options=(select,items,value)=>{
    select.textContent='';
    for (const [key,title] of items) {
      const option=node('option',title);
      option.value=key;
      select.appendChild(option);
    }
    select.value=value;
  };
  const translateOptions=labels=>Object.entries(labels).map(([key,label])=>[key,t(label)]);
  const actions=(...children)=>{
    const line=node('div',undefined,'actions');
    line.append(...children);
    return line;
  };
  function confirmAt(area,message,perform) {
    area.textContent='';
    const cancel=button('', 'Cancel',()=>{area.textContent='';});
    const line=actions(node('span',t(message)),button('music-confirm','Confirm',perform),cancel);
    line.className+=' manager-confirm';
    area.appendChild(line);
    cancel.focus();
  }

  const warning=node('div',undefined,'warning');
  warning.setAttribute('role','alert');
  warning.hidden=true;
  const controls=node('fieldset');
  const now=node('div',undefined,'plugin music-now');
  const tabs=actions();
  tabs.className+=' music-tabs';
  for (const [key,label] of Object.entries(views)) {
    tabs.appendChild(button('music-'+key,label,()=>selectView(key)));
  }
  const refresh=button('music-refresh','Refresh',()=>load());
  const search=field('music-search','Search by title or artist');
  search.type='search';
  search.maxLength=180;
  search.addEventListener('input',()=>{
    query.search=search.value;
    query.page=0;
    return load();
  });
  const filter=field('music-filter','Filter','select');
  filter.addEventListener('change',()=>{
    query.filter=filter.value;
    query.page=0;
    return load();
  });
  const toolbar=node('div',undefined,'toolbar');
  toolbar.append(search,filter,refresh);
  const collections=field('music-collections','Collections','select');
  collections.addEventListener('change',()=>selectView(collections.value || 'all'));
  const name=field('music-name','Collection name');
  name.maxLength=48;
  const create=button('music-create','Create collection',()=>edit(
    {action:'create',name:name.value.trim()},'collection:'+name.value.trim()));
  const selected=()=>query.view.slice('collection:'.length);
  const rename=button('music-rename','Rename',()=>edit(
    {action:'rename',name:selected(),to:name.value.trim()},'collection:'+name.value.trim()));
  const prompt=node('div');
  const remove=button('music-remove','Delete',()=>{
    const target=selected();
    confirmAt(prompt,'Delete this collection? Saved items will be kept.',()=>
      edit({action:'removeCollection',name:target},'all'));
  });
  const collectionBar=actions(collections,name,create,rename,remove);

  const manual=node('details');
  const link=field('music-save-link','YouTube Music link');
  link.maxLength=4096;
  const title=field('music-title','Title');
  title.maxLength=180;
  const artist=field('music-artist','Artist (optional)');
  artist.maxLength=120;
  const kind=field('music-kind','Type for album, playlist or browse links','select');
  options(kind,translateOptions({'':'Auto',album:'Album',artist:'Artist',playlist:'Playlist'}),'');
  const add=button('music-add','Save link',()=>edit({
    action:'save',link:link.value.trim(),title:title.value.trim(),artist:artist.value.trim(),kind:kind.value,
  },'all'));
  manual.append(node('summary',t('Save a YouTube Music link')),
    node('small',t('Add a track, artist, album or playlist. Saving the same link updates its title and artist.')),
    actions(link),actions(title,artist,kind,add));

  const history=node('div',undefined,'plugin');
  const record=field('music-record','Record local history');
  record.type='checkbox';
  record.addEventListener('change',()=>edit({action:'recording',enabled:record.checked}));
  const label=node('label',undefined,'field inline');
  label.append(record,node('span',t('Record local history')));
  const days=field('music-days','Keep history','select');
  options(days,translateOptions({'7':'7 days','30':'30 days','90':'90 days','0':'No time limit'}),'30');
  days.addEventListener('change',()=>{
    const value=Number(days.value);
    days.value=String(data.days);
    const apply=()=>edit({action:'retention',days:value});
    if (data.history && value && (!data.days || value<data.days)) {
      confirmAt(prompt,'Permanently delete listens older than this limit?',apply);
    } else return apply();
  });
  const clear=button('music-clear','Clear history',()=>confirmAt(prompt,
    'Delete all local history, including hidden results?',()=>edit({action:'clearHistory'})));
  history.append(actions(label,node('span',t('Keep history')),days,clear),
    node('small',t('Up to 5,000 listens. Turning recording off keeps existing entries. Discreet sessions pause recording.')));
  const list=node('div'), pagination=node('div',undefined,'actions music-page');
  const total=node('small');
  total.setAttribute('aria-live','polite');
  controls.append(now,manual,tabs,collectionBar,history,prompt,toolbar,total,list,pagination);
  main.append(warning,controls);
  controls.hidden=true;

  function selectView(view) {
    Object.assign(query,{view,filter:'',page:0});
    prompt.textContent='';
    return load();
  }
  async function load(request={action:'list'},destination) {
    if (main.hidden) return;
    if (pending) { repeat=true; return; }
    const writing=request.action!=='list';
    const token=++revision;
    const next=destination ? {view:destination,page:0,search:'',filter:''} : {...query};
    if (writing) controls.disabled=pending=true;
    try {
      const result=await invoke('manage_library',{request,query:next});
      if (token!==revision) return;
      data=result;
      controls.hidden=false;
      warning.hidden=!data.saveFailed;
      warning.textContent=data.saveFailed?t('Could not save the local library.'):'';
      Object.assign(query,next,{page:data.page});
      if (destination) {
        search.value=name.value='';
        if (request.action==='save') {
          link.value=title.value=artist.value=kind.value='';
          manual.open=false;
        }
      }
      if (writing) {
        prompt.textContent='';
        status(t('Library updated.'));
      }
      if (!main.hidden) draw();
    } catch (error) {
      if (token!==revision) return;
      if (data) {
        record.checked=data.recording;
        days.value=String(data.days);
      }
      if (!data) {
        warning.hidden=false;
        warning.textContent=t(String(error));
      }
      status(t(String(error)),true);
    } finally {
      if (writing) {
        controls.disabled=pending=false;
        if (repeat) {repeat=false;await load();}
      }
    }
  }
  const edit=(request,destination)=>load(request,destination);

  function renderRow(row,playing=false) {
    const {item,listen}=row;
    const line=node('div',undefined,'music-line');
    const info=node('div',undefined,'music-info');
    const open=button('', '',async()=>{
      try { await invoke('open_music_link',{link:item.link}); }
      catch (_) { status(t('Could not open the YouTube Music link.'),true); }
    });
    open.textContent=item.title;
    open.title=t('Open in YouTube Music');
    info.append(playing ? node('strong',item.title) : open,
      node('small',[item.artist,t(kinds[item.kind])].filter(Boolean).join(' · ')));
    const plays=row.plays+' '+t(row.plays===1?'play':'plays');
    if (listen) {
      const sec=Math.floor(listen.milliseconds/1000);
      const date=new Date(listen.started).toLocaleString(document.documentElement.lang);
      info.appendChild(node('small',[date,Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'),
        t(outcomes[listen.outcome]),plays].join(' · ')));
    } else if (row.plays) info.appendChild(node('small',plays));
    const bar=actions();
    bar.className+=' music-actions';
    const extra=node('div',undefined,'music-extra');
    const mark=(key,enabled)=>edit({action:'mark',link:item.link,mark:key,enabled,listen:listen?.id,playing});
    for (const [key,label] of [['favorite','Favorite'],['later','Listen later']]) {
      const toggle=button('',label,()=>mark(key,!row[key]));
      toggle.setAttribute('aria-pressed',String(row[key]));
      toggle.setAttribute('aria-label',t(label)+' · '+item.title);
      if (key==='favorite') toggle.textContent=(row.favorite?'★ ':'☆ ')+t(label);
      bar.appendChild(toggle);
    }
    const more=button('','Manage',()=>{
      if (extra.children.length) {extra.textContent='';return;}
      const menu=node('div',undefined,'music-edit');
      const marks=actions();
      marks.className+=' music-collections';
      for (const collection of data.collections) {
        const box=node('input');
        box.type='checkbox';
        box.checked=!!row.collections?.includes(collection);
        box.addEventListener('change',async()=>{
          const desired=box.checked;
          box.checked=!desired;
          await mark('collection:'+collection,desired);
        });
        const group=node('label',undefined,'field inline');
        group.append(box,node('span',collection));
        marks.appendChild(group);
      }
      const buttons=actions();
      if (row.saved) buttons.appendChild(button('','Remove from library',()=>confirmAt(menu,
        'Remove this item from saved items, favorites and all collections?',()=>edit({action:'forget',link:item.link,playing}))));
      else buttons.appendChild(button('','Save to library',()=>mark('saved',true)));
      if (listen) buttons.appendChild(button('','Delete listen',()=>confirmAt(menu,
        'Delete this listen?',()=>edit({action:'deleteListen',id:listen.id}))));
      menu.append(node('small',t(data.collections.length?'Collections':'Create a collection in Saved to organize your music.')),marks,buttons);
      extra.appendChild(menu);
    });
    more.setAttribute('aria-label',t('Manage')+' · '+item.title);
    bar.appendChild(more);
    line.append(info,bar,extra);
    return line;
  }

  function draw() {
    const past=query.view==='history', group=query.view.startsWith('collection:');
    now.textContent='';
    now.appendChild(node('small',t('Now playing')));
    if (data.discreet) now.appendChild(node('span',t('Discreet session. The current track is hidden and local history is paused.')));
    else if (data.current) now.appendChild(renderRow(data.current,true));
    else now.appendChild(node('span',t('No track available.')));
    for (const key of Object.keys(views)) el('music-'+key).setAttribute('aria-pressed',String(query.view===key));
    options(collections,[['',t('Collections')],...data.collections.map(s=>['collection:'+s,s])],group?query.view:'');
    rename.hidden=remove.hidden=!group;
    history.hidden=!past;
    collectionBar.hidden=manual.hidden=past;
    record.checked=data.recording;
    days.value=String(data.days);
    clear.disabled=!data.history;
    options(filter,translateOptions(past ? {'':'All listens',...outcomes} : {'':'All types',...kinds}),query.filter);
    total.textContent=(group?selected():t(views[query.view]))+' · '+data.total;
    list.textContent='';
    for (const row of data.entries) list.appendChild(renderRow(row));
    if (!data.total) list.appendChild(node('p',t(query.search || query.filter ? 'No matches.' :
      past ? 'No listens recorded.' : 'Save the current track or add a link to get started.'),'music-empty'));
    pagination.textContent='';
    if (data.pages>1) {
      const change=offset=>{query.page+=offset;return load();};
      const prev=button('music-prev','Previous',()=>change(-1));
      const next=button('music-next','Next',()=>change(1));
      prev.disabled=!data.page;
      next.disabled=data.page>=data.pages-1;
      pagination.append(prev,node('span',(data.page+1)+' / '+data.pages),next);
    }
  }

  main.hidden=true;
  route.disabled=false;
  window.mirloLibrary=(show,view)=>{
    if (!show && window.location?.hash==='#library') window.location.hash='';
    if (!show && main.hidden) return;
    main.hidden=!show;
    document.documentElement.dataset.library=String(show);
    route.textContent=t(show?'Settings':'My library');
    el('settings-title').textContent=t(show?'My library':'Mirlo — Settings');
    el('settings-subtitle').textContent=t(show?'Saved only on this device. Open titles in YouTube Music.':'Your preferences, saved on this device.');
    document.title='Mirlo - '+t(show?'My library':'Settings');
    window.scrollTo?.(0,0);
    status('');
    if (show && view) {
      query.search=search.value='';
      return selectView(view);
    }
    if (show) return load();
    prompt.textContent='';
    now.textContent=list.textContent='';
  };
  route.addEventListener('click',()=>window.mirloLibrary(main.hidden));
  for (const event of ['focus','mirlo:quick-settings','mirlo:track','mirlo:library']) {
    window.addEventListener(event,()=>{if(!main.hidden) return load();});
  }
  if (window.location?.hash==='#library') window.mirloLibrary(true);
};
