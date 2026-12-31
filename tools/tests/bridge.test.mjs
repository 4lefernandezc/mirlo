import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = (path) => readFileSync(new URL(`../../app/src-tauri/${path}`, import.meta.url), 'utf8');
const settle = () => new Promise(setImmediate);
const target = { videoId: 'saved', position: 94, paused: true };

// Keep the entire bridge in the test. Isolating just refreshConfig or resume
// misses regressions in document startup, capture listeners and plugin wiring.
function load({ page = {}, devices, plugins = {}, onWait, audioContext, clock, language, session = {}, timing } = {}) {
  const reports = [], actions = [], links = [], intervals = [];
  let scan, now = 2000;
  const counts = { reads:0, observations:0, disconnects:0, queries:0 };
  class Events {
    listeners = new Map();
    addEventListener(type, fn, options) {
      const handlers = this.listeners.get(type) || new Map();
      handlers.set(fn, options === true || !!options?.capture);
      this.listeners.set(type, handlers);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(event) {
      event.target ||= this;
      this.listeners.get(event.type)?.forEach((_, fn) => fn(event));
    }
  }
  class Event {
    constructor(type, options) { this.type = type; Object.assign(this, options); }
    preventDefault() {}
  }
  class Video extends Events {
    constructor(name) {
      super();
      Object.assign(this, { src: name, paused: true, currentTime: 94, volume: 1, duration: 200 });
    }
    fire(type) {
      const event = new Event(type, { target: this });
      document.listeners.get(type)?.forEach((capture, fn) => { if (capture) fn(event); });
      this.dispatchEvent(event);
    }
  }
  const makeApi = (id) => Object.assign(new Events(), {
    id, ad: false,
    classList: { contains: () => state.api.ad },
    getVideoData() { return { video_id: this.id }; },
    seekTo(time) { actions.push([this.id, 'seek', time]); state.video.currentTime = time; },
    pauseVideo() { actions.push([this.id, 'pause']); state.video.paused = true; },
    playVideo() { actions.push([this.id, 'play']); state.video.paused = false; },
  });
  const state = { api: makeApi('saved'), video: new Video('A') };
  const preloaded = new Video('preloaded');
  const document = Object.assign(new Events(), {
    adoptedStyleSheets: [],
    body: { appendChild() {} },
    querySelector(s) {
      counts.queries++;
      if (s === '#movie_player') return state.api;
      if (s === '#movie_player video') return state.video;
      return s === 'video' ? preloaded : null;
    },
    createElement() { return { style: {}, click() { links.push(this.href); }, remove() {} }; },
  });
  const window = {
    navigator:{mediaDevices:devices},
    __MIRLO_BOOT__: { language, pauseLogin:session.pauseLogin, loginBootUntil:Date.now()+60000 },
    fetch: async () => ({}),
    __TAURI_INTERNALS__: { async invoke(cmd, args) {
      if (cmd === 'get_player_config') { counts.reads++; return { plugins, ...session }; }
      if (cmd === 'set_plugin_config') return { plugins: { ...plugins, [args.pluginId]: args.config }, ...session };
      if (cmd === 'lyrics_timing') return timing?.(args) ?? 0;
      if (cmd === 'report_player_state') reports.push(args);
    } },
  };
  const context = vm.createContext({
    window, document, console: { log() {}, warn() {}, error: console.error },
    location: { href: 'https://music.youtube.com/',...page }, XMLHttpRequest: class {},
    EventTarget: Events, Event, CustomEvent: Event, HTMLVideoElement: Video,
    MutationObserver: class { constructor(fn) { scan = fn; } observe() { counts.observations++; } disconnect() { counts.disconnects++; } },
    CSSStyleSheet: class { replaceSync(text) { this.text = text; } },
    AudioContext: audioContext, AbortController, URLSearchParams, performance: { now: () => now },
    setInterval(fn, ms) { intervals.push(ms); },
    setTimeout(fn, ms) { now += ms; onWait?.(ms, state, document, window.__mirlo); fn(); },
    ...clock,
  });
  vm.runInContext(source('src/bridge.js'), context);
  const host = window.__MIRLO_PLUGINS__;
  context.__MIRLO_PLUGINS__ = host;
  const start = async () => {
    await host.init(() => {
      for (const name of Object.keys(plugins)) vm.runInContext(source(`plugins/${name}.js`), context);
    });
    await settle();
  };
  const messages = (kind) => reports.filter(r => r.kind === kind).map(r => r.data);
  return { state, window, document, intervals, actions, links, messages, start, host, scan, counts,
    bridge: window.__mirlo, Events, Event, Video, preloaded, makeApi };
}

test('quiet login pauses only active playback until deliberate input',()=>{
  const {state,preloaded,document,Event} = load({session:{pauseLogin:true}});
  let stops = 0;
  preloaded.pause = state.video.pause = () => stops++;
  preloaded.fire('play');
  state.video.fire('play');
  document.dispatchEvent(new Event('keydown'));
  state.video.fire('play');
  assert.equal(stops,2);
  document.dispatchEvent(new Event('mirlo:user-intent'));
  state.video.fire('play');
  assert.equal(stops,2);
});

test('desktop actions follow active media, clamp seeks and leave ads alone',()=>{
  const {state,bridge,preloaded,Video} = load();
  const action = id=>bridge.player.desktop(id);
  state.video.currentTime = 198;
  action('forward');
  assert.equal(state.video.currentTime,200);
  state.api.ad = true;
  action('back');
  assert.equal(state.video.currentTime,200);
  state.api.ad = false;
  state.video = new Video('next');
  state.video.currentTime = 3;
  action('back');
  assert.equal(state.video.currentTime,0);
  action('mute');
  assert.equal(state.video.muted,true);
  action('volumeDown');
  assert.equal(state.video.volume,.95);
  state.video.playbackRate = 1;
  action('faster');
  assert.equal(state.video.playbackRate,1.25);
  assert.equal(preloaded.volume,1);
});

function smart(extra={}) {
  const env = load();
  const video = env.state.video;
  video.pause = () => { video.paused = true; video.fire('pause'); };
  video.play = () => { video.paused = false; video.fire('play'); };
  video.play();
  env.bridge.configurePlayback({lock:true,unlock:true,sleep:true,wake:true,output:true,reconnect:true,...extra});
  return {...env,video};
}

test('smart pause waits for all causes and the original output in any order',()=>{
  const {bridge,video} = smart();
  bridge.activity('output',true,1,2);
  assert.equal(video.paused,true);
  bridge.activity('lock',true);
  bridge.activity('sleep',true);
  bridge.activity('lock',false);
  bridge.activity('sleep',false);
  bridge.activity('output',true,2,3);
  assert.equal(video.paused,true);
  bridge.activity('output',true,3,1);
  assert.equal(video.paused,false);
  video.pause();
  bridge.activity('lock',false);
  assert.equal(video.paused,true);
});

for (const cause of ['already paused','input','new id','replacement','ad','timer','deadline','disabled','pause only','manual play']) {
  test('smart resume stays cancelled after '+cause,()=>{
    const {state,bridge,video,document,Video} = smart({unlock:cause!=='pause only'});
    if (cause==='already paused') video.pause();
    bridge.activity('lock',true);
    assert.ok(video.paused);
    if (cause==='input') document.dispatchEvent({type:'keydown',isTrusted:true});
    if (cause==='new id') state.api.id = 'changed';
    if (cause==='replacement') state.video = new Video('other');
    if (cause==='ad') state.api.ad = true;
    if (cause==='timer') {
      bridge.sleepTimer.configure({mode:'expired',id:2});
      bridge.sleepTimer.configure({mode:'off',id:3});
    }
    if (cause==='deadline') bridge.sleepTimer.configure({mode:'minutes',id:1,endsAt:Date.now()-5});
    if (cause==='disabled') bridge.configurePlayback({});
    if (cause==='manual play') {video.play();video.pause();}
    bridge.activity('lock',false);
    assert.ok(video.paused && state.video.paused);
  });
}

test('Linux output listener ignores input devices and releases its subscription',async()=>{
  const handlers = new Set();
  let outputs = ['a'];
  const devices = {addEventListener(_,fn){handlers.add(fn);},removeEventListener(_,fn){handlers.delete(fn);},
    enumerateDevices:async()=>[{kind:'audioinput',deviceId:'mic'},...outputs.map(groupId=>({kind:'audiooutput',groupId}))]};
  const {bridge,state} = load({devices});
  const v = state.video;
  v.paused=false;
  v.pause=()=>{v.paused=true;};
  v.play=()=>{v.paused=false;};
  bridge.configurePlayback({webOutputs:true,output:true,reconnect:true});
  await settle();
  const change = [...handlers][0];
  await change();
  assert.equal(v.paused,false);
  outputs=['b'];
  await change();
  assert.equal(v.paused,true);
  outputs=['a'];
  await change();
  assert.equal(v.paused,false);
  bridge.configurePlayback({});
  assert.equal(handlers.size,0);
});

test('A-B rejects invalid ranges, ignores preloads, loops and clears on command',()=>{
  const {bridge,state,preloaded} = load();
  const mark = id=>bridge.player.desktop(id);
  const v=state.video;
  v.paused=false;
  assert.equal(mark('markB'),false);
  assert.equal(mark('markA'),true);
  v.currentTime=94.2;
  assert.equal(mark('markB'),false);
  v.currentTime=100;
  assert.equal(mark('markB'),true);
  assert.equal(v.currentTime,94);
  v.currentTime=101;
  preloaded.fire('timeupdate');
  assert.equal(v.currentTime,101);
  v.fire('timeupdate');
  assert.equal(v.currentTime,94);
  mark('clearAB');
  v.currentTime=101;
  v.fire('timeupdate');
  assert.equal(v.currentTime,101);
});

test('A-B never seeks an ad, replacement or new track',()=>{
  for (const cause of ['track','video','ad','ended','source']) {
    const {bridge,state,Video} = load();
    bridge.player.desktop('markA');
    state.video.currentTime=104;
    bridge.player.desktop('markB');
    if(cause==='track') state.api.id='other';
    if(cause==='video') state.video=new Video('other');
    if(cause==='source') state.video.src='other';
    if(cause==='ad') state.api.ad=true;
    if(cause==='ended') state.video.fire('ended');
    state.video.paused=false;
    state.video.currentTime=110;
    state.video.fire('timeupdate');
    assert.equal(state.video.currentTime,110,cause);
  }
});

test('session context uses a one-based list position and restores via official routes',async()=>{
  const env=load({session:{playback:{context:true,section:true}},page:{pathname:'/explore'},
    onWait(ms,s){if(ms===250)s.api.id='saved';}});
  await env.start();
  const {bridge,state,links,document}=env;
  state.api.getPlaylistId=()=> 'PL-1';
  state.api.getPlaylistIndex=()=>2;
  state.api.getShuffle=()=>false;
  let shuffle;
  state.api.setShuffle=value=>{shuffle=value;};
  state.video.playbackRate=1.25;
  const saved=bridge.player.state();
  assert.equal(saved.context.index,3);
  assert.equal(saved.section,'/explore');
  state.api.id='other';
  state.video.playbackRate=1;
  document.dispatchEvent({type:'keydown',isTrusted:true});
  assert.equal(await bridge.resumePlayback({...target,context:{...saved.context,shuffle:true},section:'/library'},true),true);
  assert.deepEqual(links,['/watch?v=saved&list=PL-1&index=3&t=94','/library']);
  assert.equal(state.video.playbackRate,1.25);
  assert.equal(shuffle,true);
  bridge.setDiscreet(true);
  assert.equal(bridge.player.state().context,undefined);
  assert.equal(await bridge.resumePlayback(target,true),false);
});

test('an end-of-track timer takes precedence over an A-B loop',()=>{
  const {bridge,state} = load();
  bridge.player.desktop('markA');
  state.video.currentTime=100;
  bridge.player.desktop('markB');
  bridge.sleepTimer.configure({mode:'track',id:1,videoId:'saved'});
  state.video.paused=false;
  state.video.currentTime=110;
  state.video.fire('timeupdate');
  assert.equal(state.video.currentTime,110);
  assert.equal(bridge.player.desktop('markA'),false);
});

test('unavailable playlists fall back to a song and unknown sections never navigate',async()=>{
  const env=load({session:{playback:{context:true,section:true}},onWait(ms,s){
    if(ms===250 && env.links.length>1) s.api.id='saved';
  }});
  await env.start();
  env.state.api.id='other';
  assert.ok(await env.bridge.resumePlayback({...target,section:'https://example.org/',context:{list:'PL1',index:1}}));
  assert.deepEqual(env.links,['/watch?v=saved&list=PL1&index=1&t=94','/watch?v=saved&t=94']);
});

test('same song at a different list index is routed again and repeat is bounded',async()=>{
  const env=load({session:{playback:{context:true}}});
  await env.start();
  const {bridge,state,document,links} = env;
  state.api.getPlaylistId=()=> 'PL1';
  state.api.getPlaylistIndex=()=>0;
  const query=document.querySelector.bind(document);
  let clicks=0;
  document.querySelector=s=>s==='ytmusic-player-bar' ? {getAttribute:()=>['OFF','ALL','ONE'][clicks]} :
    s==='ytmusic-player-bar .repeat' ? {click(){clicks++;}} : query(s);
  await bridge.resumePlayback({...target,context:{list:'PL1',index:4,repeatMode:'ONE'}});
  assert.deepEqual(links,['/watch?v=saved&list=PL1&index=4&t=94']);
  assert.equal(clicks,2);
});

test('configuration refreshes install neither duplicate intervals nor extra event wrappers', async () => {
  const { bridge, intervals, Events, Event } = load();
  const add = Events.prototype.addEventListener;
  const prevent = Event.prototype.preventDefault;
  for (let i = 0; i < 50; i++) await bridge.getConfig();
  assert.equal(intervals.filter(ms => ms === 900_000).length, 1);
  assert.equal(Events.prototype.addEventListener, add);
  assert.equal(Event.prototype.preventDefault, prevent);
});

test('turning the inactivity signal off and on never leaks an interval', async () => {
  const running = new Map();
  let timerId = 0;
  const { bridge, start } = load({ session: { keepActive: false }, clock: {
    setInterval(_, ms) { running.set(++timerId, ms); return timerId; },
    clearInterval(id) { running.delete(id); },
  } });
  await start();
  const count = () => [...running.values()].filter(ms => ms === 900_000).length;
  assert.equal(count(), 0);
  for (let i = 0; i < 50; i++) {
    bridge.setKeepActive(true);
    bridge.setKeepActive(true);
    assert.equal(count(), 1);
    bridge.setKeepActive(false);
    assert.equal(count(), 0);
  }
});

test('A → B → A reports only active media once and resets the time throttle', () => {
  const { state, messages, Video, scan, preloaded } = load();
  const a = state.video;
  const b = new Video('B');
  for (let i = 0; i < 100; i++) {
    const previous = state.video;
    state.video = i % 2 ? a : b;
    scan();
    previous.fire('pause');
    preloaded.fire('timeupdate');
    state.video.fire('pause');
    state.video.fire('timeupdate');
    state.video.fire('timeupdate');
  }
  assert.equal(messages('play-or-paused').length, 100);
  assert.equal(messages('time-changed').length, 100);
  assert.equal(messages('time-changed').at(-1).src, 'A');
});

test('replacing the player API forwards only the new events without duplicating plugin UI', async () => {
  const { state, document, host, Event, scan, makeApi } = load();
  let initialized = 0;
  const seen = [];
  host.register('test', { onPlayerApiReady(api) {
    initialized++;
    document.addEventListener('videodatachange', () => seen.push(api.getVideoData().video_id));
  } });
  await host.enable('test');
  await settle();
  const old = state.api;
  state.api = makeApi('new');
  scan();
  for (const api of [old, state.api]) {
    api.dispatchEvent(new Event('videodatachange', { detail: { name: 'dataloaded' } }));
  }
  assert.equal(initialized, 1);
  assert.deepEqual(seen, ['new']);
});

test('captions and quality menus have keyboard focus, selection, dismissal and cleanup', () => {
  const { host, document, Events } = load();
  const picked = [];
  let menu, focus;
  document.createElement = tag => Object.assign(new Events(), {
    tag, style: {}, children: [], attributes: {},
    appendChild(child) { this.children.push(child); },
    setAttribute(key, value) { this.attributes[key] = value; },
    getAttribute(key) { return this.attributes[key]; },
    getBoundingClientRect() { return { left: 1, bottom: 1 }; },
    focus() { focus = this; },
    click() { this.dispatchEvent({ type: 'click' }); },
    remove() { menu = null; },
  });
  document.body.appendChild = el => { menu = el; };
  const anchor = document.createElement('button');
  anchor.setAttribute('aria-label', 'Quality');
  const open = () => host.showChoiceMenu(anchor, [
    { label: 'Low', value: 1 }, { label: 'High', value: 2, selected: true },
  ], item => picked.push(item));
  const key = key => document.dispatchEvent({
    type: 'keydown', key, target: focus, preventDefault() {}, stopPropagation() {},
  });
  const baseline = document.listeners.get('keydown').size;
  open();
  open();
  assert.equal(document.listeners.get('keydown').size, baseline + 1);
  assert.equal(menu.attributes.role, 'menu');
  assert.equal(focus.tag, 'button');
  assert.equal(focus.attributes['aria-checked'], 'true');
  key('ArrowDown');
  assert.equal(focus.textContent, 'Low');
  key('ArrowUp');
  assert.equal(focus.textContent, 'High');
  key('Home');
  key('Enter');
  assert.deepEqual(picked, [1]);
  assert.equal(menu, null);
  assert.equal(focus, anchor);
  open();
  key('Escape');
  assert.equal(anchor.attributes['aria-expanded'], 'false');
  assert.equal(focus, anchor);
  assert.deepEqual(picked, [1]);
  assert.equal(document.listeners.get('keydown').size, baseline);
  assert.equal(document.listeners.get('click').size, 0);
});

test('choosing captions while paused does not start playback', async () => {
  const { host, start, state, actions } = load({ plugins: { 'captions-selector': { enabled: false } }, language: 'es' });
  await start();
  const captions = host.get('captions-selector');
  const applied = [];
  captions.api = Object.assign(state.api, {
    getOption: () => null,
    setOption: (_, __, option) => applied.push(option.languageCode),
  });
  captions.ctx = { setConfig() {} };
  captions.captionTrackList = [{ displayName: 'Español', languageCode: 'es' }];
  host.showChoiceMenu = (_, items, pick) => {
    assert.equal(items.at(-1).label, 'Ninguno');
    assert.equal(items.at(-1).selected, true);
    pick(0);
  };
  captions.chooseCaptions({});
  assert.deepEqual(applied, ['es']);
  assert.deepEqual(actions, []);
  assert.equal(state.video.paused, true);
});

test('bulk rating changes require approval and are limited to eligible loaded rows', async () => {
  const fixture = audioFixture();
  const { host, start, window, document } = load({
    ...fixture, plugins: { 'album-actions': { enabled: false } }, language: 'es',
  });
  await start();
  const plugin = host.get('album-actions');
  const clicked = [], notices = [], prompts = [];
  const row = id => ({
    isConnected: true, pressed: 'false',
    getAttribute(name) { return name === 'aria-pressed' ? this.pressed : null; },
    matches(selector) { return selector.endsWith('[aria-pressed=false]') && this.pressed === 'false'; },
    click() { clicked.push(id); if (id === 1) this.pressed = 'true'; },
  });
  const rows = [row(1), row(2), { ...row(3), disabled: true }];
  const list = { isConnected: true, contains: row => rows.includes(row), querySelectorAll: () => rows };
  document.querySelector = selector => selector === 'ytmusic-playlist-shelf-renderer' ? list :
    selector === 'ytmusic-app' ? { toastService: { show: text => notices.push(text) } } : null;
  plugin.confirmChanges = message => { prompts.push(message); return false; };
  await plugin.applyToList('alllike');
  assert.match(prompts[0], /2 valoraciones/);
  assert.deepEqual(clicked, []);
  assert.equal(fixture.tasks.size, 0);
  plugin.confirmChanges = () => { rows.push(row(4)); return true; };
  await plugin.applyToList('alllike');
  await plugin.applyToList('alllike');
  assert.deepEqual(clicked, [1, 2]);
  assert.equal(fixture.tasks.size, 1);
  const [finish] = fixture.tasks.values();
  finish();
  assert.match(notices[0], /1 de 2/);
});

test('successful restore ignores synthetic input and sends a control-only acknowledgement', async () => {
  const { bridge, messages, actions } = load({ onWait(_ms, _state, doc) {
    doc.dispatchEvent({ type: 'pointerdown', isTrusted: false });
  } });
  assert.equal(await bridge.resumePlayback(target), true);
  assert.deepEqual(actions, [['saved', 'seek', 94], ['saved', 'pause']]);
  const done = messages('resume-done');
  assert.equal(done.length, 1);
  assert.equal(done[0].ok, true);
  assert.equal('videoId' in done[0], false);
});

test('restore uses the official watch link and plays only once the saved song has loaded', async () => {
  const { state, actions, links, bridge, makeApi } = load({ onWait(ms, state) {
    if (ms === 250) state.api = makeApi('saved');
  } });
  state.api.id = 'another';
  assert.equal(await bridge.resumePlayback({ ...target, paused: false }), true);
  assert.deepEqual(links, ['/watch?v=saved&t=94']);
  assert.deepEqual(actions, [['saved', 'seek', 94], ['saved', 'play']]);
});

test('a song change during seek does not pause the replacement', async () => {
  const { state, actions, bridge } = load();
  state.api.seekTo = () => { state.api.id = 'another'; };
  assert.equal(await bridge.resumePlayback(target), false);
  assert.deepEqual(actions, []);
});

for (const when of ['before', 'settle', 'router', 'media-key', 'disabled']) {
  test(`startup restore cancelled by ${when} never seeks or pauses a different track`, async () => {
    const { state, document, bridge, messages, actions, links } = load({
      onWait(ms, state, doc, player) {
        if (ms === 300 && when === 'settle') doc.dispatchEvent({ type: 'keydown', isTrusted: true });
        if (ms !== 250) return;
        state.api.id = 'chosen';
        if (when === 'router') doc.dispatchEvent({ type: 'pointerdown', isTrusted: true });
        if (when === 'media-key') player.player.next();
        if (when === 'disabled') player.cancelResume();
      },
    });
    state.api.id = 'initial';
    if (when === 'before') document.dispatchEvent({ type: 'wheel', isTrusted: true });
    assert.equal(await bridge.resumePlayback(target), false);
    assert.deepEqual(actions, []);
    assert.equal(links.length, ['before', 'settle'].includes(when) ? 0 : 1);
    assert.equal(messages('resume-done').length, 1);
    assert.equal(messages('resume-done')[0].reason, 'input');
    assert.equal(document.listeners.get('wheel').size, 0);
  });
}

test('router timeout and ads never receive the saved seek or pause', async () => {
  for (const ad of [false, true]) {
    const { state, messages, actions, links, bridge } = load();
    state.api.id = ad ? 'saved' : 'another';
    state.api.ad = ad;
    assert.equal(await bridge.resumePlayback(target), false);
    assert.deepEqual(actions, []);
    assert.equal(links.length, ad ? 0 : 6);
    assert.equal(messages('resume-done')[0].reason, 'timeout');
  }
});

test('SponsorBlock discards out-of-order A → B → A responses and ignores inactive media', async () => {
  const { state, preloaded, host, start, Video, scan } = load({ plugins: { sponsorblock: { enabled: true } } });
  await start();
  const plugin = host.get('sponsorblock');
  const requests = [];
  plugin.fetchSegments = (id, signal) => new Promise(resolve => requests.push({ id, signal, resolve }));
  const change = (id) => {
    state.api.id = id;
    return plugin.videoDataChangeListener({ detail: { name: 'dataloaded' } });
  };
  const first = change('A');
  const second = change('B');
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve([]);
  await second;
  state.video.currentTime = 1;
  requests[0].resolve([[0, 28]]);
  await first;
  state.video.fire('timeupdate');
  assert.equal(state.video.currentTime, 1);
  const old = change('A');
  const latest = change('A');
  requests[3].resolve([[0, 5]]);
  await latest;
  requests[2].resolve([[0, 28]]);
  await old;
  preloaded.currentTime = 1;
  preloaded.fire('timeupdate');
  assert.equal(preloaded.currentTime, 1);
  state.video = new Video('new');
  scan();
  state.video.currentTime = 1;
  state.video.fire('timeupdate');
  assert.equal(state.video.currentTime, 5);
  state.video.currentTime = 1;
  const pending = change('B');
  state.video.fire('timeupdate');
  assert.equal(state.video.currentTime, 1);
  host.disable('sponsorblock');
  requests[4].resolve([[0, 30]]);
  await pending;
  assert.equal(plugin.currentSegments.length, 0);
});

function audioFixture() {
  const edges = new Set();
  const sources = [];
  const node = (name) => ({
    name, frequency: {}, Q: {}, gain: {},
    connect(to) { edges.add(`${name} → ${to.name}`); },
    disconnect(to) {
      if (to) assert.ok(edges.delete(`${name} → ${to.name}`));
      else for (const edge of edges) if (edge.startsWith(name + ' → ')) edges.delete(edge);
    },
  });
  let filters = 0;
  class AudioContext {
    destination = node('out');
    createGain() { return node(this.input ? 'preamp' : (this.input = 'input')); }
    createMediaElementSource(video) {
      assert.ok(!sources.includes(video), 'one source per element');
      sources.push(video);
      return node(video.src);
    }
    createBiquadFilter() { return node('band' + ++filters); }
    createAnalyser() {
      return { ...node('analyser'), frequencyBinCount: 16, getFloatFrequencyData: data => data.fill(-130) };
    }
  }
  const tasks = new Map();
  let id = 0;
  const clock = {
    setTimeout(fn) { tasks.set(++id, fn); return id; },
    clearTimeout(key) { tasks.delete(key); },
  };
  return { edges, sources, tasks, audioContext: AudioContext, clock };
}

test('EQ chains filters once, follows A → B → A and leaves silence analysis attached on bypass', async () => {
  const fixture = audioFixture();
  const { edges, sources } = fixture;
  const filters = [450, 1700].map(frequency => ({ type: 'peaking', frequency, Q: 1, gain: 0 }));
  const { state, host, start, scan, Video } = load({ ...fixture, plugins: {
    equalizer: { enabled: true, filters }, 'skip-silences': { enabled: true },
  } });
  assert.equal(sources.length, 0);
  await start();
  const a = state.video;
  const b = new Video('B');
  for (const video of [a, b, a]) {
    state.video = video;
    scan();
    assert.deepEqual(edges, new Set([
      video.src + ' → input', 'input → band1', 'band1 → band2', 'band2 → out', 'input → analyser',
    ]));
  }
  assert.deepEqual(sources, [a, b]);
  host.disable('equalizer');
  assert.deepEqual(edges, new Set(['A → input', 'input → out', 'input → analyser']));
  host.disable('skip-silences');
  assert.deepEqual(edges, new Set(['A → input', 'input → out']));
});

test('beginning-only silence skipping stops after an audible start and resets for the next song', async () => {
  const fixture = audioFixture();
  const { tasks } = fixture;
  const { state, host, start } = load({ ...fixture, plugins: {
    'skip-silences': { enabled: true, onlySkipBeginning: true },
  } });
  await start();
  const analyser = host.get('skip-silences').analyser;
  const tick = () => {
    assert.equal(tasks.size, 1);
    const [[key, fn]] = tasks;
    tasks.delete(key);
    fn();
  };
  analyser.getFloatFrequencyData = data => data.fill(-30);
  state.video.paused = false;
  state.video.fire('play');
  for (let i = 0; i < 3; i++) tick();
  assert.equal(tasks.size, 0);
  analyser.getFloatFrequencyData = data => data.fill(-130);
  state.video.fire('play');
  state.video.fire('seeked');
  assert.equal(tasks.size, 0);
  assert.equal(state.video.currentTime, 94);
  state.video.currentTime = 0;
  state.video.fire('loadedmetadata');
  tick();
  assert.equal(state.video.currentTime, 0.2);
});

test('silence analysis sleeps while paused, resumes once and is cancelled by stop', async () => {
  const fixture = audioFixture();
  const { tasks } = fixture;
  const { state, preloaded, host, start } = load({ ...fixture, plugins: { 'skip-silences': { enabled: true } } });
  await start();
  assert.equal(tasks.size, 0);
  preloaded.fire('play');
  assert.equal(tasks.size, 0);
  state.video.paused = false;
  state.video.fire('play');
  state.video.fire('play');
  assert.equal(tasks.size, 1);
  const [[key, fn]] = tasks;
  tasks.delete(key);
  fn();
  assert.equal(state.video.currentTime, 94.2);
  assert.equal(preloaded.currentTime, 94);
  state.video.paused = true;
  state.video.fire('pause');
  assert.equal(tasks.size, 0);
  state.video.paused = false;
  state.video.fire('play');
  assert.equal(tasks.size, 1);
  const [late] = tasks.values();
  host.disable('skip-silences');
  assert.equal(tasks.size, 0);
  late();
  state.video.fire('play');
  assert.equal(tasks.size, 0);
});

test('recovery mode bypasses even registration-time CSS and keeps playback available', async () => {
  const { host, bridge, actions } = load({session:{ safeMode:true }});
  let ran=false;
  await host.init(() => { ran=true; });
  assert.equal(ran,false);
  assert.equal(host.ids().length,0);
  bridge.player.seek(8);
  assert.deepEqual(actions,[['saved','seek',8]]);
  for (const name of ['setConfig','restart','reload','getPath']) assert.equal(bridge[name],undefined);
});

test('tray EQ activates an initially disabled graph and respects recovery', async () => {
  for (const safeMode of [false,true]) {
    const fixture = audioFixture();
    const {bridge,host,start} = load({...fixture,session:{safeMode},plugins:{equalizer:{enabled:false}}});
    await start();
    bridge.applyEqualizer({enabled:true,preamp:-3});
    await settle();
    if (safeMode) assert.equal(fixture.edges.size,0);
    else {
      assert.equal(host.get('equalizer').appliedFilters.length,1);
      bridge.applyEqualizer({enabled:true,bypass:true});
      assert.deepEqual(fixture.edges,new Set(['A → input','input → out']));
    }
  }
});

test('desktop navigation uses official links and likes never undo a previous rating',()=>{
  const {bridge,document,state} = load();
  const original = document.querySelector.bind(document);
  const clicks = [];
  let liked = false;
  document.querySelector = selector => {
    if (selector === 'ytmusic-player-bar .byline') return {querySelector:s=>({
      click:()=>clicks.push(s.includes('channel')?'artist':'album')
    })};
    if (selector.includes('like-button-renderer')) return {
      getAttribute:()=>liked?'LIKE':'INDIFFERENT',
      querySelector:()=>({click(){liked=true; clicks.push('like');}}),
    };
    return original(selector);
  };
  for (const action of ['album','artist','favorite','favorite']) bridge.player.desktop(action);
  liked = false;
  state.api.ad = true;
  bridge.player.desktop('favorite');
  assert.deepEqual(clicks,['album','artist','like']);
});

test('live EQ combines five bands and preamp, compares original audio and restores processing', async () => {
  const fixture = audioFixture();
  const { bridge, host, start } = load({...fixture,plugins:{equalizer:{enabled:true}}});
  await start();
  const eq = host.get('equalizer');
  const options={enabled:true,bands:[1,2,3,4,-3],preamp:-6};
  bridge.applyEqualizer(options);
  assert.equal(eq.appliedFilters.length,6);
  assert.ok(Math.abs(eq.appliedFilters[0].gain.value - 10 ** (-6/20)) < 0.00001);
  assert.deepEqual(Array.from(eq.appliedFilters.slice(1),band=>band.frequency.value),[60,230,910,3600,14000]);
  assert.equal([...fixture.edges].filter(edge=>edge.endsWith('→ out')).length,1);
  bridge.applyEqualizer({...options,bypass:true});
  assert.deepEqual(fixture.edges,new Set(['A → input','input → out']));
  bridge.applyEqualizer(options);
  assert.equal(eq.appliedFilters.length,6);
  host.disable('equalizer');
  assert.deepEqual(fixture.edges,new Set(['A → input','input → out']));
});

test('timer fade uses shared gain, leaving media volume and EQ alone on cancel or extension', async () => {
  const fixture = audioFixture();
  const { state,host,bridge,start }=load({...fixture,plugins:{equalizer:{enabled:true,bands:[2,0,0,0,0]}}});
  await start();
  const original = new Set(fixture.edges);
  const { audioSource }=await host.audio();
  state.video.volume = 0.43;
  state.video.currentTime = 185;
  const apply=bridge.sleepTimer.configure;
  apply({id:1,mode:'track',videoId:'saved',fade:true});
  assert.equal(audioSource.gain.value,0.5);
  state.video.currentTime = 197;
  state.video.fire('timeupdate');
  assert.equal(audioSource.gain.value,0.1);
  apply({id:2,mode:'off'});
  assert.equal(audioSource.gain.value,1);
  apply({id:3,mode:'minutes',fade:true,endsAt:Date.now()+15000});
  assert.ok(Math.abs(audioSource.gain.value-0.5)<0.02);
  apply({id:4,mode:'minutes',fade:true,endsAt:Date.now()+615000});
  assert.equal(audioSource.gain.value,1);
  assert.equal(state.video.volume,0.43);
  assert.deepEqual(fixture.edges,original);
});

test('switching to discreet mode aborts SponsorBlock and prevents lookups on later songs', async () => {
  const {state,host,start,bridge}=load({plugins:{sponsorblock:{enabled:true}}});
  await start();
  const plugin=host.get('sponsorblock');
  const pending=[];
  plugin.fetchSegments=(id,signal)=>new Promise(resolve=>pending.push({id,signal,resolve}));
  const loadTrack=()=>plugin.videoDataChangeListener({detail:{name:'dataloaded'}});
  const old=loadTrack();
  bridge.setDiscreet(true);
  assert.equal(pending[0].signal.aborted,true);
  pending[0].resolve([[0,100]]);
  await old;
  state.api.id='second';
  await loadTrack();
  assert.equal(pending.length,1);
  assert.equal(plugin.currentSegments.length,0);
  bridge.setDiscreet(false);
  assert.equal(pending[1].id,'second');
  pending[1].resolve([]);
});

test('stopping Settings during toolbar discovery never inserts a late button',async () => {
  let plugin, resolve;
  vm.runInNewContext(source('plugins/settings-button.js'),{__MIRLO_PLUGINS__:{
    register:(_,def)=>{ plugin=def; },
    waitForElement:()=>new Promise(done=>{ resolve=done; }),
  }});
  plugin.buildButton=()=>assert.fail('stale toolbar discovery');
  const pending=plugin.start({});
  plugin.stop();
  resolve({});
  await pending;
});

test('a previous player hook cannot mark a restarted extension as failed',async () => {
  const {host,messages}=load();
  let fail;
  host.register('navigation',{onPlayerApiReady(){
    if (!fail) return new Promise((_,reject)=>{ fail=reject; });
  }});
  await host.enable('navigation');
  host.disable('navigation');
  await host.enable('navigation');
  fail(Error('previous instance'));
  await settle();
  assert.equal(messages('plugin-failed').length,0);
});

test('host reports only the known plugin id on initialization failures',async () => {
  const {host,messages}=load();
  host.register('navigation',{onPlayerApiReady(){throw Error('synthetic');}});
  await host.enable('navigation');
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(messages('plugin-failed'))),[{id:'navigation'}]);
});

test('a failed start cleans up without running player hooks and allows another attempt', async () => {
  const { host, messages } = load();
  let attempts = 0, stopped = 0, ready = 0;
  host.register('navigation', {
    async start() { if (!attempts++) throw Error('synthetic'); },
    stop() { stopped++; },
    onPlayerApiReady() { ready++; },
  });
  await host.enable('navigation');
  assert.equal(stopped, 1);
  assert.equal(ready, 0);
  assert.equal(messages('plugin-failed').length, 1);
  await host.enable('navigation');
  assert.equal(ready, 1);
});

test('only enabled extension modules execute and their startup shares one config read', async () => {
  const {host,counts,window,bridge} = load({plugins:{disabled:{enabled:false},forced:{enabled:true}}});
  const loaded = [], started = [];
  const factory = id => () => {
    loaded.push(id);
    host.register(id, {defaults:{enabled:true}, async start(ctx) {
      const options = await ctx.getConfig();
      started.push([id,options.enabled]);
    }});
  };
  await host.init(() => {
    host.define('default',true,factory('default'));
    host.define('forced',false,factory('forced'));
    host.define('disabled',true,factory('disabled'));
  });
  await settle();
  assert.deepEqual(loaded,['default','forced']);
  assert.deepEqual(started,[['default',true],['forced',true]]);
  assert.ok(host.ids().includes('disabled'));
  await host.enable('disabled');
  await host.enable('disabled');
  assert.deepEqual(loaded,['default','forced','disabled']);
  for (let i=0; i<80; ++i) await window.fetch('https://example.invalid/');
  assert.equal(counts.reads,1);
  bridge.setAdblock(true);
  await assert.rejects(window.fetch('https://doubleclick.net/'),/blocked/);
  bridge.setAdblock(false);
  await window.fetch('https://doubleclick.net/');
  assert.equal(counts.reads,1);
});

test('repeated extension activation releases its sheets and preserves other styles', async () => {
  const {host,document} = load();
  const siteStyle = {};
  document.adoptedStyleSheets.push(siteStyle);
  let registrations = 0;
  await host.init(() => {
    host.define('optional', false, () => {
      registrations++;
      host.register('optional', {styles:['a {}','b {}']});
    });
    host.register('another', {styles:['body {}']});
  });
  await host.enable('another');
  const otherStyle = document.adoptedStyleSheets[1];
  assert.equal(otherStyle.text, 'body {}');
  assert.equal(registrations, 0);
  for (let i = 0; i < 20; ++i) {
    await host.enable('optional');
    assert.equal(document.adoptedStyleSheets.length, 4);
    host.disable('optional');
    assert.equal(document.adoptedStyleSheets.length, 2);
    assert.equal(document.adoptedStyleSheets[0], siteStyle);
    assert.equal(document.adoptedStyleSheets[1], otherStyle);
  }
  assert.equal(registrations, 1);
});

test('a pending configuration read cannot roll back a newer shell ad blocking change',async () => {
  const {bridge,window}=load();
  const read = bridge.getConfig();
  bridge.setAdblock(true);
  await read;
  await assert.rejects(window.fetch('https://doubleclick.net/'),/blocked/);
});

test('an extension save in flight preserves a newer ad blocking toggle', async () => {
  const {host,bridge,window} = load({session:{adblock:false}});
  let context;
  host.register('test-save', {start(ctx) { context = ctx; }});
  await host.enable('test-save');
  const save = context.setConfig({value: 42});
  bridge.setAdblock(true);
  assert.equal((await save).value, 42);
  await assert.rejects(window.fetch('https://doubleclick.net/'), /blocked/);
});

test('idle discovery coalesces bursts, releases timers and reconnects on active playback',async () => {
  const intervals=new Map(), pending=new Map();
  let seq=0;
  const {counts,state,scan,host,bridge,Video,preloaded,messages}=load({clock:{
    setInterval(fn,ms) { intervals.set(++seq,ms); return seq; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn,ms) { assert.equal(ms,100); pending.set(++seq,fn); return seq; },
    clearTimeout(id) { pending.delete(id); },
  }});
  const transitions=[];
  host.register('test-idle',{onIdleChange(idle){ transitions.push(idle); }});
  await host.enable('test-idle');
  scan();
  const queries = counts.queries;
  for (let i=0;i<500;i++) scan([{}]);
  assert.equal(pending.size,1);
  assert.equal(counts.queries,queries);
  const [id,run]=pending.entries().next().value;
  pending.delete(id);
  run();
  assert.ok(counts.queries > queries);
  scan([{}]);
  bridge.setIdle(true);
  bridge.setIdle(true);
  assert.equal(counts.disconnects,1);
  assert.equal(pending.size,0);
  const running=()=>[...intervals.values()].filter(n=>n===10_000).length;
  assert.equal(running(),0);
  assert.equal(intervals.size,0);
  bridge.setKeepActive(true);
  assert.equal(intervals.size,0);
  preloaded.fire('play');
  assert.equal(running(),0);
  state.video=new Video('replacement');
  state.video.paused=false;
  state.video.fire('play');
  assert.equal(running(),1);
  assert.ok([...intervals.values()].includes(900_000));
  assert.equal(messages('play-or-paused').at(-1).src,'replacement');
  bridge.setIdle(true);
  assert.deepEqual(transitions,[true,false]);
  state.video.paused=true;
  for (let i=0;i<25;i++) {
    bridge.setIdle(true);
    bridge.setIdle(false);
    bridge.setIdle(false);
    assert.equal(running(),1);
  }
  assert.equal(counts.observations,counts.disconnects+1);
  bridge.setIdle(true);
  bridge.setKeepActive(false);
  bridge.setIdle(false);
  assert.deepEqual([...intervals.values()],[10_000]);
  state.video.ended=true;
  state.video.fire('ended');
  assert.equal(messages('play-or-paused').at(-1).ended,true);
});

test('thumbnail hints only touch pending catalog and queue images outside recovery', async () => {
  const {document,host,scan,counts} = load();
  const images = [
    {decoding:'auto'}, {decoding:'sync'}, {complete:true,naturalWidth:240}, {fetchPriority:'high'},
  ];
  let searches = 0;
  document.images = images;
  document.querySelectorAll = selector => {
    searches++;
    assert.ok(selector.includes('ytmusic-browse-response'));
    assert.ok(selector.includes('ytmusic-player-queue-item'));
    assert.ok(selector.endsWith('img:not([loading])'));
    return images.filter(img => !img.loading);
  };
  await host.init();
  assert.deepEqual(images[0],{decoding:'async',loading:'lazy'});
  assert.deepEqual(images[1],{decoding:'sync',loading:'lazy'});
  assert.equal(images[2].loading,undefined);
  assert.equal(images[3].loading,undefined);
  const observers = counts.observations;
  for (let i=0;i<40;i++) scan();
  assert.equal(searches,1);
  images.push({decoding:'auto'});
  scan();
  assert.equal(searches,2);
  assert.equal(images[4].loading,'lazy');
  assert.equal(counts.observations,observers);

  const safe = load({session:{safeMode:true}});
  safe.document.images = images;
  safe.document.querySelectorAll = document.querySelectorAll;
  await safe.host.init();
  safe.scan();
  assert.equal(searches,2);
});

test('multiple subscribers share one active-media lookup per event and dispose independently', () => {
  const {document,host,state,counts,preloaded} = load();
  let first = 0, second = 0;
  const off = host.onVideoEvent('durationchange',()=>first++);
  const off2 = host.onVideoEvent('durationchange',()=>second++);
  assert.equal(document.listeners.get('durationchange').size,1);
  const before = counts.queries;
  state.video.fire('durationchange');
  assert.equal(counts.queries - before,1);
  off();
  off();
  preloaded.fire('durationchange');
  state.video.fire('durationchange');
  assert.deepEqual([first,second],[1,2]);
  off2();
  assert.equal(document.listeners.get('durationchange').size,0);
});

test('media dispatch skips removed handlers and waits until the next event for new ones', () => {
  const {host,state} = load();
  const calls = [];
  const stop = host.onVideoEvent('durationchange', () => {
    calls.push('first');
    removeNext();
    host.onVideoEvent('durationchange', () => calls.push('added'));
    stop();
  });
  const removeNext = host.onVideoEvent('durationchange', () => calls.push('removed'));
  host.onVideoEvent('durationchange', () => calls.push('last'));
  state.video.fire('durationchange');
  assert.deepEqual(calls,['first','last']);
  state.video.fire('durationchange');
  assert.deepEqual(calls,['first','last','last','added']);
});


test('repeat action uses the official control, skips ads and tolerates a missing button',()=>{
  const {bridge,document,state}=load();
  const original=document.querySelector.bind(document);
  let clicks=0;
  bridge.player.desktop('repeat');
  document.querySelector=s=>s==='ytmusic-player-bar .repeat'?{click(){clicks++;}}:original(s);
  bridge.player.desktop('repeat');
  state.api.ad=true;
  bridge.player.desktop('repeat');
  assert.equal(clicks,1);
});
