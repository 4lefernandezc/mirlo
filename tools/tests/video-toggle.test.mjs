import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../app/src-tauri/plugins/video-toggle.js', import.meta.url), 'utf8');
function load({host, ...overrides} = {}) {
  let plugin;
  vm.runInNewContext(source, {
    __MIRLO_PLUGINS__: {register(id,def){plugin=def;}, ...host},
    document:{body:{classList:{remove(){}}},querySelector:()=>null},
    ...overrides,
  });
  return plugin;
}

test('native, disabled and forced-hidden modes do not allocate custom controls or observers', async () => {
  const plugin = load();
  for (const config of [{mode:'native'},{mode:'disabled'},{mode:'custom',forceHide:true}]) {
    plugin.config = config;
    await plugin.onPlayerApiReady({}, {});
    assert.equal(plugin.reattachObserver,undefined);
  }
});

test('cover selection respects physical size, preserves query parameters and avoids hidden images', () => {
  const plugin = load();
  const covers = [1280,320,640].map(width=>({url:'cover?w='+width,width}));
  assert.equal(plugin.coverUrl(covers,0,1),null);
  assert.equal(plugin.coverUrl(covers,200,1),'cover?w=320');
  assert.equal(plugin.coverUrl(covers,300,2),'cover?w=640');
  assert.equal(plugin.coverUrl(covers,1400,2),'cover?w=1280');
  assert.equal(plugin.coverUrl([],500,1),undefined);
});

test('stopping the custom switch detaches all three observers and drops player references', () => {
  const plugin = load();
  let disconnects = 0;
  for (const name of ['modeObserver','thumbnailObserver','reattachObserver']) {
    plugin[name] = {disconnect(){disconnects++;}};
  }
  plugin.ctx = plugin.api = {};
  plugin.stop();
  plugin.stop();
  assert.equal(disconnects,3);
  assert.equal(plugin.api,null);
  assert.equal(plugin.ctx,null);
});

test('track changes leave the custom video preference intact and only user changes save it', async () => {
  const writes = [];
  let checkbox, change, started;
  const video = {style:{}};
  const image = {style:{}};
  const player = {style:{},setAttribute(){}};
  const plugin = load({
    host:{
      activeVideo:()=>null,
      waitForElement:async()=>({prepend(){}}),
      onVideoEvent(name, fn){started=fn;},
    },
    window:{devicePixelRatio:1},
    MutationObserver:class {observe(){}},
    document:{
      createElement(tag){
        const node = {style:{},appendChild(){},setAttribute(){},addEventListener(name, fn){
          if (name === 'change') change = fn;
        }};
        if (tag === 'input') checkbox = node;
        return node;
      },
      querySelector(selector){
        if (selector === '.video-switch-button-checkbox') return checkbox;
        if (selector === 'ytmusic-player') return player;
        if (selector === '#song-video.ytmusic-player') return video;
        if (selector.startsWith('#song-image')) return image;
      },
    },
  });
  plugin.ctx = {isEnabled:()=>false, setConfig:async patch=>writes.push(patch.hideVideo)};
  plugin.config = {mode:'custom',hideVideo:false};
  const videoDetails = {musicVideoType:'MUSIC_VIDEO_TYPE_ATV'};
  await plugin.onPlayerApiReady({getPlayerResponse:()=>({videoDetails})},plugin.ctx);
  assert.equal(video.style.display,'none');
  videoDetails.musicVideoType = 'MUSIC_VIDEO_TYPE_OMV';
  started();
  assert.equal(video.style.display,'block');
  assert.deepEqual(writes,[]);
  change({target:{checked:false}});
  started();
  assert.equal(video.style.display,'none');
  assert.deepEqual(writes,[true]);
});
