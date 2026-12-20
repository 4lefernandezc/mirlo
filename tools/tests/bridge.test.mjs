import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = (path) => readFileSync(new URL(`../../app/src-tauri/${path}`, import.meta.url), 'utf8');
const settle = () => new Promise(setImmediate);
const target = { videoId: 'saved', position: 94, paused: true };

// Keep the entire bridge in the test. Isolating just refreshConfig or resume
// misses regressions in document startup, capture listeners and plugin wiring.
function load({ plugins = {}, onWait, audioContext, clock, language } = {}) {
  const reports = [], actions = [], links = [], intervals = [];
  let scan, now = 2000;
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
    body: { appendChild() {} },
    querySelector(s) {
      if (s === '#movie_player') return state.api;
      if (s === '#movie_player video') return state.video;
      return s === 'video' ? preloaded : null;
    },
    createElement() { return { style: {}, click() { links.push(this.href); }, remove() {} }; },
  });
  const window = {
    __MIRLO_BOOT__: { language },
    fetch: async () => ({}),
    __TAURI_INTERNALS__: { async invoke(cmd, args) {
      if (cmd === 'get_config') return { plugins };
      if (cmd === 'report_player_state') reports.push(args);
    } },
  };
  const context = vm.createContext({
    window, document, console: { log() {}, warn() {}, error: console.error },
    location: { href: 'https://music.youtube.com/' }, XMLHttpRequest: class {},
    EventTarget: Events, Event, CustomEvent: Event, HTMLVideoElement: Video,
    MutationObserver: class { constructor(fn) { scan = fn; } observe() {} },
    AudioContext: audioContext, AbortController, performance: { now: () => now },
    setInterval(fn, ms) { intervals.push(ms); },
    setTimeout(fn, ms) { now += ms; onWait?.(ms, state, document, window.__mirlo); fn(); },
    ...clock,
  });
  vm.runInContext(source('src/bridge.js'), context);
  const host = window.__MIRLO_PLUGINS__;
  context.__MIRLO_PLUGINS__ = host;
  const start = async () => {
    for (const name of Object.keys(plugins)) vm.runInContext(source(`plugins/${name}.js`), context);
    host.init();
    await settle();
  };
  const messages = (kind) => reports.filter(r => r.kind === kind).map(r => r.data);
  return { state, window, document, intervals, actions, links, messages, start, host, scan,
    bridge: window.__mirlo, Events, Event, Video, preloaded, makeApi };
}

test('configuration refreshes install neither duplicate intervals nor extra event wrappers', async () => {
  const { bridge, intervals, Events, Event } = load();
  const add = Events.prototype.addEventListener;
  const prevent = Event.prototype.preventDefault;
  for (let i = 0; i < 50; i++) await bridge.getConfig();
  assert.equal(intervals.filter(ms => ms === 900_000).length, 1);
  assert.equal(Events.prototype.addEventListener, add);
  assert.equal(Event.prototype.preventDefault, prevent);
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
  window.confirm = message => { prompts.push(message); return false; };
  plugin.applyToList('alllike');
  assert.match(prompts[0], /2 valoraciones/);
  assert.deepEqual(clicked, []);
  assert.equal(fixture.tasks.size, 0);
  window.confirm = () => { rows.push(row(4)); return true; };
  plugin.applyToList('alllike');
  plugin.applyToList('alllike');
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
    createGain() { return node('input'); }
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
