import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./silent-playback.js', import.meta.url),'utf8');

test('the benchmark uses real silent PCM and only reports progress from active, playing media', async () => {
  const events = {}, marks = [];
  let media, wav;
  const context = {
    mirloTestMedia:null, Blob,
    URL:{createObjectURL(blob) {wav=blob; return 'blob:local';}},
    document:{
      readyState:'complete',
      createElement(tag) {
        assert.equal(tag,'video');
        return { addEventListener(name,fn){events[name]=fn;},play(){this.paused=false;} };
      },
      body:{appendChild(node){media=node;}},
    },
    window:{
      addEventListener(){},
      __TAURI_INTERNALS__:{invoke(command,{kind}){assert.equal(command,'report_player_state'); marks.push(kind);}},
      __MIRLO_PLUGINS__:{activeVideo:()=>context.mirloTestMedia},
    },
  };
  vm.runInNewContext(source,context);
  const buffer = Buffer.from(await wav.arrayBuffer());
  assert.equal(buffer.toString('ascii',0,4),'RIFF');
  assert.equal(buffer.readUInt32LE(24),8000);
  assert.equal(buffer.readUInt32LE(40),180*8000*2);
  assert.ok(buffer.subarray(44).every(byte=>byte===0));
  assert.ok(media.muted);
  media.currentTime = 2;
  media.paused = true;
  events.timeupdate();
  media.paused = false;
  context.mirloTestMedia = {};
  events.timeupdate();
  assert.equal(marks.length,0);
  context.mirloTestMedia = media;
  for (const now of [2,5,22,30,78,140,143]) {
    media.currentTime = now;
    events.timeupdate();
  }
  assert.deepEqual(marks,['benchmark-playing-1','benchmark-playing-22','benchmark-playing-77','benchmark-playing-142']);
  events.pause();
  assert.equal(marks.at(-1),'benchmark-paused');
});
