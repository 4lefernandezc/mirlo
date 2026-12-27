import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../app/src-tauri/plugins/synced-lyrics.js', import.meta.url),'utf8');
const settle = () => new Promise(setImmediate);

async function lyrics({onDemand=false, timing, storage=new Map()}={}) {
  let plugin, discreet=false;
  const offsets = new Map();
  const calls = [], requests = [];
  const video = { currentTime:1.9 };
  const api = {
    id:'first',
    getVideoData() { return {video_id:this.id}; },
    getPlayerResponse() {return {videoDetails:{videoId:this.id,title:this.id,author:'artist'}};},
    seekTo(seconds) { calls.push(seconds); },
  };
  vm.runInNewContext(source,{
    localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
    document:{querySelector:()=>null, querySelectorAll:()=>[],createElement:()=>({
      addEventListener(type,fn){ this[type]=fn; }
    })},
    console, AbortController, URLSearchParams, setTimeout, clearTimeout,
    MutationObserver: class { observe(){} disconnect(){} },
    fetch: (url, options) => new Promise((resolve,reject) => {
      requests.push({url,resolve,signal:options.signal});
      options.signal.addEventListener('abort',()=>reject(Error('aborted')));
    }),
    __MIRLO_PLUGINS__:{
      register(_,def) { plugin=def; },
      activeVideo:()=>video, isDiscreet:()=>discreet,
      lyricsTiming:timing || (async(id,offset) => {
        if (offset !== undefined) offsets.set(id,offset);
        return offsets.get(id) || 0;
      }),
    },
  });
  await plugin.start({getConfig:async()=>({...plugin.defaults,onDemand})});
  plugin.api=api;
  plugin.panel={style:{display:'none'},querySelector:()=>null};
  const privacy = enabled => { discreet=enabled; plugin.onDiscreetChange(enabled); };
  plugin.notice = {};
  plugin.searchButton = {focus(){}};
  return {plugin,api,requests,calls,offsets,privacy,video,storage};
}

test('timing advances highlighting and seeking by the same amount and follows the track',async()=>{
  const {plugin,api,offsets,calls}=await lyrics();
  plugin.searchLrclib=async()=>({lines:[{timeInMs:2000,text:'line'}]});
  const lines = [{classList:{add(){},remove(){}},scrollIntoView(){}}];
  await plugin.fetchLyrics();
  plugin.lineElements=lines;
  plugin.updateActive();
  assert.equal(plugin.activeIndex,-1);
  await plugin.adjustTiming(-250);
  assert.equal(plugin.activeIndex,0);
  plugin.seekTo(2000);
  assert.deepEqual(calls,[1.75]);
  assert.equal(offsets.get('first'),-250);
  api.id='next';
  await plugin.videoDataChangeListener({detail:{name:'dataloaded'}});
  assert.equal(plugin.offsetMs,0);
  api.id='first';
  await plugin.videoDataChangeListener({detail:{name:'dataloaded'}});
  assert.equal(plugin.offsetMs,-250);
  await plugin.adjustTiming(0);
  assert.equal(offsets.get('first'),0);
  await plugin.adjustTiming(250);
  plugin.seekTo(2000);
  assert.equal(calls.at(-1),2.25);
});

test('late timing replies cannot erase an edit or block the following song', async () => {
  const pending = [];
  const { plugin, api } = await lyrics({
    timing: (id, offset) => new Promise(resolve => pending.push({ id, offset, resolve })),
  });
  plugin.searchLrclib = async () => ({ lines: [{ timeInMs: 2000, text: 'line' }] });
  await plugin.fetchLyrics();
  const edit = plugin.adjustTiming(250);
  pending[1].resolve(250);
  await edit;
  pending[0].resolve(-1000);
  await settle();
  assert.equal(plugin.offsetMs, 250);

  const late = plugin.adjustTiming(250);
  api.id = 'second';
  await plugin.videoDataChangeListener({ detail: { name: 'dataloaded' } });
  pending[3].resolve(-500);
  await settle();
  assert.equal(plugin.offsetMs, -500);
  const current = plugin.adjustTiming(-250);
  pending[2].resolve(500);
  await late;
  assert.equal(plugin.offsetMs, -500);
  pending[4].resolve(-750);
  await current;
  assert.equal(plugin.offsetMs, -750);
});

test('on-demand lyrics skip prefetch, abort on close and respect a discreet session',async()=>{
  const {plugin,requests,privacy}=await lyrics({onDemand:true});
  await plugin.fetchLyrics();
  assert.equal(requests.length,0);
  plugin.togglePanel(true);
  await settle();
  assert.equal(requests.length,1);
  plugin.togglePanel(false);
  assert.ok(requests[0].signal.aborted);
  await settle();
  assert.equal(plugin.state,'idle');
  plugin.togglePanel(true);
  await settle();
  privacy(true);
  assert.ok(requests[1].signal.aborted);
  await plugin.videoDataChangeListener({detail:{name:'dataloaded'}});
  await settle();
  assert.equal(requests.length,2);
  assert.equal(plugin.searchCache.size,0);
  privacy(false);
  await settle();
  assert.equal(requests.length,3);
  requests[2].resolve({ok:true,json:async()=>[]});
  await settle();
  assert.equal(requests.length,3);
  assert.equal(plugin.state,'notfound');
});

test('idle mode releases lyric requests and cached text, respecting privacy and on-demand on wake', async () => {
  const {plugin,requests,privacy}=await lyrics();
  plugin.attachNativeObserver();
  const pending=plugin.fetchLyrics();
  await settle();
  assert.equal(requests.length,1);
  const body = {textContent:'previous song'};
  plugin.panel.querySelector = selector => selector === '#mirlo-lyrics-body' ? body : null;
  plugin.staleRetries = 8;
  plugin.lineElements = [body];
  plugin.onIdleChange(true);
  assert.equal(body.textContent,'');
  assert.equal(plugin.lineElements,null);
  assert.equal(plugin.staleRetries,0);
  assert.ok(requests[0].signal.aborted);
  await pending;
  assert.equal(plugin.nativeObserver,null);
  assert.equal(plugin.searchCache.size,0);
  assert.equal(plugin.lines,null);
  await plugin.fetchLyrics();
  privacy(true);
  plugin.onIdleChange(false);
  await settle();
  assert.equal(requests.length,1);
  privacy(false);
  await settle();
  assert.equal(requests.length,2);
  privacy(true);
  const lazy=await lyrics({onDemand:true});
  lazy.plugin.onIdleChange(true);
  lazy.plugin.onIdleChange(false);
  assert.equal(lazy.requests.length,0);
});

test('lyrics reuse in-flight queries and bound retained results by size and recency', async () => {
  const {plugin,requests} = await lyrics();
  plugin.maxSearches = 2;
  plugin.maxCachedChars = 100;
  const query = key => plugin.cachedSearch(new URLSearchParams({q:key}));
  async function answer(key, size) {
    const pending = query(key);
    requests.at(-1).resolve({ok:true, json:async()=>[{artistName:'a', plainLyrics:'x'.repeat(size), extra:'unused'}]});
    const [item] = await pending;
    assert.equal(item.extra, undefined);
    assert.equal(item.plainLyrics.length, size);
    assert.ok(plugin.cachedChars <= plugin.maxCachedChars);
  }
  const first = query('a');
  assert.equal(query('a'),first);
  await answer('a',15);
  await answer('b',15);
  assert.equal(query('a'),first);
  await answer('c',15);
  assert.deepEqual([...plugin.searchCache.keys()],['q=a','q=c']);
  await answer('d',90);
  assert.deepEqual([...plugin.searchCache.keys()],['q=d']);
  await answer('e',200);
  assert.deepEqual([...plugin.searchCache.keys()],['q=d']);
  assert.equal(requests.length,5);
  plugin.onIdleChange(true);
  assert.equal(plugin.cachedChars,0);
});

test('evicting old prefetch requests aborts them without erasing a newer response', async () => {
  const {plugin,requests} = await lyrics();
  plugin.maxSearches = 1;
  const q = value => plugin.cachedSearch(new URLSearchParams({q:value}));
  const a = q('a'), b = q('b'), current = q('a');
  assert.ok(requests[0].signal.aborted && requests[1].signal.aborted);
  await Promise.all([assert.rejects(a),assert.rejects(b)]);
  requests[2].resolve({ok:true,json:async()=>[]});
  await current;
  assert.equal(q('a'),current);
});

test('long lyrics keep the last tied timestamp, support seeking back and release a closed panel', async () => {
  const {plugin, video, calls} = await lyrics();
  let probes = 0;
  plugin.lines = Array.from({length:8192},(_,i)=>({
    get timeInMs() { probes++; return (i >> 1) * 1000; }, text:'sample',
  }));
  plugin.lineElements = Array(8192);
  video.currentTime = 4000;
  plugin.updateActive();
  assert.equal(plugin.activeIndex,8001);
  assert.ok(probes <= 14);
  video.currentTime = 1;
  plugin.updateActive();
  assert.equal(plugin.activeIndex,3);
  plugin.onLineClick({target:{closest:()=>({dataset:{time:'2500'}})},currentTarget:{contains:()=>true}});
  assert.deepEqual(calls,[2.5]);
  const body = {textContent:'sample'};
  plugin.panel.querySelector = () => body;
  plugin.togglePanel(false);
  assert.equal(body.textContent,'');
  assert.equal(plugin.lineElements,null);
  assert.equal(plugin.lines.length,8192);
});

test('a long queue stays under the text limit without truncating any response', async () => {
  const {plugin,requests} = await lyrics();
  const payload = id => String(id).padStart(8192,'0');
  for (let track=0; track<30; track++) {
    const pending = plugin.cachedSearch(new URLSearchParams({q:String(track)}));
    requests.at(-1).resolve({ok:true, json:async()=>Array.from({length:10}, (_,index)=>({
      plainLyrics: payload(track*10 + index + 1),
    }))});
    const matches = await pending;
    assert.equal(matches.length,10);
    assert.equal(matches[9].plainLyrics,payload(track*10 + 10));
    assert.ok(plugin.cachedChars <= 262144);
    assert.ok(plugin.searchCache.size <= 6);
  }
  assert.equal(plugin.searchCache.size,3);
  let retained = 0;
  for (const entry of plugin.searchCache.values()) {
    for (const match of await entry.request) retained += match.plainLyrics.length;
  }
  assert.equal(retained,245760);
  assert.equal(requests.length,30);
});

test('LRC handles decimals, repeated stamps, empty spacers and signed offsets', async () => {
  const {plugin} = await lyrics();
  const {lines} = plugin.LRC.parse('\ufeff[00:04][00:01.5]First\r\n[00:02.07]Second\n[00:03.001]\n[offset:-100]');
  assert.deepEqual(Array.from(lines,line=>[line.timeInMs,line.text]),[
    [0,''],[1400,'First'],[1970,'Second'],[2901,''],[3900,'First'],
  ]);
  assert.equal(lines[1].duration,570);
  assert.throws(()=>plugin.LRC.parse('[00:01]'.repeat(4097)+'x'));
  assert.throws(()=>plugin.LRC.parse('[00:01]'.repeat(1000)+'x'.repeat(300)));
});

const sample = {id:321,trackName:'Edited',artistName:'Artist',albumName:'Live',duration:93,
  syncedLyrics:'[00:01.75]Sample'};
function resultList() {
  return {buttons:[],get childElementCount(){return this.buttons.length;},appendChild(b){this.buttons.push(b);}};
}
function answer(request, data) {
  request.resolve({ok:true,json:async()=>data});
}

test('manual choice wins over a late automatic response and saves only IDs across loads', async () => {
  const {plugin,requests,storage} = await lyrics();
  plugin.panel.style.display='flex';
  const auto=plugin.fetchLyrics();
  const list=resultList();
  const manual=plugin.manualSearch('Edited & live','A+B',list);
  const params=new URL(requests[1].url).searchParams;
  assert.equal(params.get('track_name'),'Edited & live');
  assert.equal(params.get('artist_name'),'A+B');
  answer(requests[1],[{instrumental:true,plainLyrics:'ignored'},sample]);
  await manual;
  assert.equal(list.childElementCount,1);
  assert.match(list.buttons[0].textContent,/Live · 1:33 · Synced/);
  list.buttons[0].click();
  answer(requests[0],[]);
  await auto;
  assert.equal(plugin.lines[1].text,'Sample');
  assert.deepEqual([...storage.values()],['[["first",321]]']);
  const next=await lyrics({storage});
  const restored=next.plugin.fetchLyrics();
  assert.equal(next.requests[0].url,'https://lrclib.net/api/get/321');
  answer(next.requests[0],sample);
  await restored;
  assert.equal(next.plugin.lines[1].timeInMs,1750);
  assert.equal(next.plugin.source,'manual');
  next.plugin.choice(null);
  assert.equal(next.plugin.choice(),undefined);
});

test('unavailable saved match falls back to metadata and choices are bounded', async () => {
  const {plugin,requests,storage} = await lyrics();
  for(let i=0;i<260;i++) {
    plugin.trackId=String(i);
    plugin.choice(i+1);
  }
  assert.equal(JSON.parse([...storage.values()][0]).length,256);
  plugin.trackId='first';
  plugin.choice(17);
  const pending=plugin.fetchLyrics();
  requests[0].resolve({ok:false,status:404});
  await settle();
  assert.match(requests[1].url,/search\?.*track_name=first/);
  answer(requests[1],[]);
  await pending;
  assert.equal(plugin.state,'notfound');
  assert.equal(plugin.choice(),17);
});

test('only the newest visible search can change lyrics, including during a track switch',async()=>{
  const {plugin,requests,api,privacy}=await lyrics();
  plugin.panel.style.display='flex';
  plugin.trackId=api.id;
  const list=resultList();
  const a=plugin.manualSearch('previous','',list);
  const b=plugin.manualSearch('latest','',list);
  assert.equal(new URL(requests[1].url).searchParams.has('artist_name'),false);
  answer(requests[1],[{...sample,syncedLyrics:null,plainLyrics:'plain'}]);
  await b;
  answer(requests[0],[sample]);
  await a;
  assert.equal(list.childElementCount,1);
  api.id='other';
  list.buttons[0].click();
  assert.ok(!plugin.plainLyrics);
  api.id='first';
  plugin.togglePanel(false);
  list.buttons[0].click();
  assert.ok(!plugin.plainLyrics);
  privacy(true);
  await plugin.manualSearch('private','',list);
  assert.equal(requests.length,2);
});

test('blocked storage and oversized matches do not prevent a temporary manual choice',async()=>{
  let resolveTiming;
  const storage={get(){throw Error('blocked');},set(){throw Error('blocked');}};
  const {plugin,requests}=await lyrics({storage,timing:()=>new Promise(resolve=>{resolveTiming=resolve;})});
  plugin.panel.style.display='flex';
  const auto=plugin.fetchLyrics();
  const list=resultList();
  const search=plugin.manualSearch('Edited','Artist',list);
  answer(requests[1],[{...sample,plainLyrics:'x'.repeat(262145)},sample]);
  await search;
  assert.equal(list.childElementCount,1);
  list.buttons[0].click();
  assert.match(plugin.notice.textContent,/not saved/);
  resolveTiming(500);
  answer(requests[0],[]);
  await auto;
  assert.equal(plugin.offsetMs,500);
  assert.equal(plugin.source,'manual');
  assert.equal(plugin.lines[1].text,'Sample');
});

test('closing the panel invalidates a pending search and file read even after reopening',async()=>{
  const {plugin,requests,api}=await lyrics();
  plugin.panel.style.display='flex';
  plugin.trackId=api.id;
  plugin.state='ready';
  const list=resultList();
  const pending=plugin.manualSearch('query','',list);
  const file=plugin.importLyrics({name:'x.txt',size:5,text:async()=>'stale'},api.id,plugin.selectionRevision);
  plugin.togglePanel(false);
  plugin.togglePanel(true);
  answer(requests[0],[sample]);
  await Promise.all([pending,file]);
  assert.equal(list.childElementCount,0);
  assert.ok(!plugin.plainLyrics);
});

test('file imports are temporary, work privately and ignore invalid files and late reads',async()=>{
  const {plugin,requests,privacy,api,storage}=await lyrics();
  privacy(true);
  plugin.panel.style.display='flex';
  const load=(name,text,size=20)=>plugin.importLyrics({name,size,text:async()=>text},api.id,plugin.selectionRevision);
  await load('sample.LRC','[00:01.50]Example');
  assert.equal(plugin.lines[1].timeInMs,1500);
  await load('sample.txt','<sample>');
  for(const [name,text,size] of [['x.json','x'],['x.lrc','invalid'],['x.txt','a\0b'],['x.txt','x',262145]]) {
    await load(name,text,size);
    assert.match(plugin.notice.textContent,/256 KiB/);
    assert.equal(plugin.plainLyrics,'<sample>');
  }
  const pending=load('x.txt','late');
  api.id='next';
  await pending;
  assert.equal(plugin.plainLyrics,'<sample>');
  await plugin.videoDataChangeListener({detail:{name:'dataloaded'}});
  assert.equal(plugin.plainLyrics,null);
  assert.equal(storage.size,0);
  assert.equal(requests.length,0);
});
