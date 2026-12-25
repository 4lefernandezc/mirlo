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
  return {plugin,api,requests,calls,offsets,privacy};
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
