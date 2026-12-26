import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../app/src-tauri/plugins/synced-lyrics.js', import.meta.url),'utf8');
const settle = () => new Promise(setImmediate);

async function lyrics({onDemand=false, timing}={}) {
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
    document:{querySelector:()=>null, querySelectorAll:()=>[]},
    console, AbortController, URLSearchParams, setTimeout, clearTimeout,
    MutationObserver: class { observe(){} disconnect(){} },
    fetch: (_, options) => new Promise((resolve,reject) => {
      requests.push({resolve,signal:options.signal});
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
  return {plugin,api,requests,calls,offsets,privacy,video};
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
