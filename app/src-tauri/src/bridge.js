/*
 * Mirlo bridge — injected at document start into the official player.
 *
 * Player bridge (see docs/architecture.md):
 *   - config:            renderer preferences and scoped plugin writes
 *   - player state:      reported to the shell as `report_player_state`
 *                        `{kind, data}` messages (play-or-paused, time-changed,
 *                        volume-changed, seeked, video-src-changed, navigation,
 *                        player-api-loaded, bridge-ready)
 *   - lifecycle:         open local Settings through a shell command
 *   - player control:    window.__mirlo.player.{play, pause, playPause, next,
 *                        previous, seek} (used by global hotkeys and the
 *                        SMTC media session through `eval`)
 *   - ad-block v2:       URL wrappers (fetch/XHR, non-Windows fallback for
 *                        the WebView2 network block) plus pruning of the ad
 *                        metadata from `/youtubei/v1/player` responses;
 *                        always installed, gated by the live config flag
 *                        (ships OFF by default)
 *
 * Renderer plugin host (`window.__MIRLO_PLUGINS__`):
 *   - plugins register themselves (`register(id, def)`), the host starts the
 *     enabled ones after DOM ready and calls `onPlayerApiReady` once the
 *     YouTube player element (`#movie_player`) exists;
 *   - per-plugin config lives in `config.plugins[id]` (defaults in each
 *     plugin file) and is persisted through the `set_plugin_config` command;
 *   - a compatibility layer re-dispatches the player's native
 *     `videodatachange` event on `document` (like pear-desktop's
 *     `song-info-front`) so ported plugin code needs minimal diffs.
 *
 * The page is remote content: the only privileged surface it gets is the
 * reviewed Tauri command list above (see `capabilities/main.json`).
 */
(() => {
  'use strict';
  if (window.__mirlo || !window.__TAURI_INTERNALS__) return;

  const boot = window.__MIRLO_BOOT__ || {};
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  let config = Object.assign(
    { version: 2, adblock: false, hotkeys_enabled: true, plugins: {} },
    boot.config || {}
  );
  if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};

  // --- Ad-block (URL block + player-response prune) ---------------------
  // v1 on Windows answers matching requests with a synthesized 403 at the
  // WebView2 layer; these wrappers are the non-Windows/fallback layer for
  // that. v2 additionally prunes the ad metadata (`playerAds`,
  // `adPlacements`, `adSlots`) from `/youtubei/v1/player` responses:
  // YouTube Music announces audio ads inside that JSON and serves their
  // audio as regular streams, so URL blocking alone cannot stop them (the
  // same technique as uBlock Origin's json-prune filters on YouTube,
  // implemented independently). The wrappers are always installed and
  // consult the live `config.adblock` flag, so the settings toggle applies
  // without a page reload (ships OFF by default).
  const AD_RE =
    /(doubleclick\.net|googlesyndication|googleadservices|\/pagead\/|\/api\/stats\/ads|activeview)/i;
  const PRUNED_KEYS = ['playerAds', 'adPlacements', 'adSlots'];

  const adblockStats = { blocked: 0, pruned: 0 };
  // Settings pushes flag changes after a successful write. Avoid fetching
  // the full player configuration on the page's network hot path.
  let adblockRevision = 0;
  function setAdblock(enabled) {
    config.adblock = !!enabled;
    adblockRevision++;
  }

  function prunePlayerAds(response) {
    return response
      .clone()
      .json()
      .then((data) => {
        if (!data || typeof data !== 'object') return response;
        let pruned = false;
        for (const key of PRUNED_KEYS) {
          if (key in data) {
            delete data[key];
            pruned = true;
          }
        }
        if (!pruned) return response;
        adblockStats.pruned += 1;
        const headers = new Headers(response.headers);
        headers.delete('content-encoding');
        headers.delete('content-length');
        return new Response(JSON.stringify(data), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      })
      .catch(() => response);
  }

  function installAdblock() {
    const origFetch = window.fetch;
    window.fetch = function (input) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (!config.adblock) return origFetch.apply(this, arguments);
      if (AD_RE.test(url)) {
        adblockStats.blocked += 1;
        return Promise.reject(new TypeError('blocked by mirlo'));
      }
      const call = origFetch.apply(this, arguments);
      if (!url.includes('/youtubei/v1/player')) return call;
      return call.then(prunePlayerAds);
    };

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      if (config.adblock && AD_RE.test(String(url))) this.__mirloBlocked = true;
      return origOpen.apply(this, arguments);
    };
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      if (this.__mirloBlocked) {
        try {
          this.abort();
        } catch (_) {}
        return;
      }
      return origSend.apply(this, arguments);
    };
  }
  installAdblock();

  // --- Player access ----------------------------------------------------
  const q = (sel) => document.querySelector(sel);

  // The active playback video lives inside the player element; YouTube
  // Music also keeps preloaded/other <video> elements in the DOM, so never
  // take "the first video" (the DOM order can flip during transitions).
  const findVideo = () => q('#movie_player video') || q('video');

  // Capture also sees non-bubbling events after the site swaps media elements.
  // Resolve the active element once per event, even when several extensions
  // subscribe. Keep listeners independent if one fails or unsubscribes.
  const mediaEvents = new Map();
  function onVideoEvent(name, listener) {
    let group = mediaEvents.get(name);
    if (!group) {
      const listeners = new Set();
      const handle = event => {
        if (event.target !== findVideo()) return;
        // A Set also visits listeners added during dispatch. Defer those to
        // the next event without copying the list on every timeupdate.
        const last = group.serial;
        for (const subscription of listeners) {
          if (subscription.serial > last) break;
          try { subscription.listener(event); }
          catch (err) { console.error('[mirlo] media listener failed', err); }
        }
      };
      group = {listeners, handle, serial: 0};
      mediaEvents.set(name, group);
      document.addEventListener(name, handle, true);
    }
    const subscription = {listener, serial: ++group.serial};
    group.listeners.add(subscription);
    return () => {
      if (!group.listeners.delete(subscription) || group.listeners.size) return;
      document.removeEventListener(name, group.handle, true);
      mediaEvents.delete(name);
    };
  }

  // Shell-driven controls (global hotkeys, SMTC, MPRS) are user intent too;
  // renderer plugins that react to page input listen for this.
  const noteUserIntent = () => {
    document.dispatchEvent(new Event('mirlo:user-intent'));
  };

  // A login launch may restore a position, but must not start unattended audio.
  if (boot.pauseLogin && Date.now() <= boot.loginBootUntil) {
    const release = event => {
      if (!event.isTrusted && event.type !== 'mirlo:user-intent') return;
      document.removeEventListener('play', guard, true);
      for (const name of inputs) document.removeEventListener(name, release, true);
    };
    const inputs = ['keydown','pointerdown','mirlo:user-intent'];
    const guard = event => {
      if (event.target === findVideo()) event.target.pause();
    };
    document.addEventListener('play', guard, true);
    for (const name of inputs) document.addEventListener(name, release, true);
  }

  // Only a pause that we performed can create a right to resume. An
  // overlapping lock, suspend or output loss must also be released.
  let options = {};
  let ownedPause = null;
  let outputListener;
  function abandonPause() { ownedPause = null; }
  function mediaIdentity() {
    const api = q('#movie_player');
    if (api?.classList?.contains('ad-showing')) return null;
    try { return api?.getVideoData?.()?.video_id || null; } catch (_) { return null; }
  }
  function matchesMedia(item) {
    return item.video === findVideo() && !item.video.ended &&
      item.id === mediaIdentity() && item.src === item.video.src;
  }
  function activity(kind, active, before, after) {
    if (!options[kind] || config.safeMode) return;
    if (ownedPause && !matchesMedia(ownedPause)) abandonPause();
    if (kind === 'output' && ownedPause?.holds.has(kind)) {
      if (ownedPause.output !== after) return;
      active = false;
    }
    if (active) {
      cancelResume();
      const v = findVideo();
      if (!v || v.ended || (!ownedPause && v.paused)) return;
      const allow = {lock:options.unlock, sleep:options.wake, output:options.reconnect}[kind];
      if (!ownedPause) {
        const id = mediaIdentity();
        v.pause();
        if (!v.paused || !id) return;
        ownedPause = {video:v, id, src:v.src, holds:new Set()};
      }
      if (!allow || (kind === 'output' && !before)) return abandonPause();
      if (kind === 'output') ownedPause.output = before;
      ownedPause.holds.add(kind);
      return;
    }
    if (!ownedPause?.holds.delete(kind) || ownedPause.holds.size) return;
    const pending = ownedPause;
    abandonPause();
    if (!pending.video.paused || !matchesMedia(pending) || window.__mirlo.sleepTimer.blocksResume()) return;
    try { pending.video.play()?.catch(() => {}); } catch (_) {}
  }
  for (const name of ['pointerdown','keydown','mirlo:user-intent']) {
    document.addEventListener(name, event => {
      if (ownedPause && (event.isTrusted || name === 'mirlo:user-intent')) abandonPause();
    }, true);
  }
  function configurePlayback(next = {}) {
    abandonPause();
    options = next;
    if (!options.section) lastSection = undefined;
    outputListener?.();
    outputListener = null;
    const devices = window.navigator?.mediaDevices;
    if (!next.output || !next.webOutputs || !devices?.enumerateDevices || config.safeMode) return;
    // Linux fallback. Never request microphone permission or store labels.
    let previous, revision = 0;
    const changed = async () => {
      const request = ++revision;
      try {
        const all = await devices.enumerateDevices();
        if (request !== revision) return;
        const sink = all.find(item => item.kind === 'audiooutput');
        const current = sink?.groupId || sink?.deviceId || '';
        if (previous !== undefined && previous !== current) activity('output', true, previous, current);
        previous = current;
      } catch (_) {}
    };
    devices.addEventListener('devicechange', changed);
    changed();
    outputListener = () => { revision++; devices.removeEventListener('devicechange',changed); };
  }

  let loop = null;
  let loopButton, controlsReady = false;
  const es = boot.language === 'es';
  function renderLoop() {
    if (!loopButton) return;
    const time = n => Math.floor(n/60) + ':' + (Math.floor(n*10)%600/10).toFixed(1).padStart(4,'0');
    const label = loop ? 'A ' + time(loop.a) + (loop.b ? ' · B ' + time(loop.b) : '') : 'A–B';
    loopButton.textContent = label;
    loopButton.title = (es ? 'Repetir fragmento' : 'Loop segment') + ' · ' + label;
    loopButton.setAttribute('aria-label',loopButton.title);
  }
  function markLoop(action) {
    if (action === 'clearAB') { loop = null; renderLoop(); return true; }
    const video = findVideo(), id = mediaIdentity();
    if (config.safeMode || !id || !video || video.ended || !Number.isFinite(video.duration) ||
        !Number.isFinite(video.currentTime) || video.currentTime < 0 || video.currentTime >= video.duration) return false;
    if (window.__mirlo.sleepTimer.trackMode()) return false;
    if (action === 'markA') loop = {video,id,src:video.src,a:video.currentTime};
    else if (action === 'markB' && loop && matchesMedia(loop) && video.currentTime - loop.a >= .5) {
      loop.b = video.currentTime;
      video.currentTime = loop.a;
    } else return false;
    renderLoop();
    return true;
  }
  function loopControl() {
    if (!controlsReady || config.safeMode || loopButton?.isConnected) return;
    const parent = q('#right-content');
    if (!parent?.append) return;
    if (!loopButton) {
      loopButton = document.createElement('button');
      loopButton.id = 'mirlo-ab';
      loopButton.type = 'button';
      loopButton.style.cssText = 'color:inherit;background:transparent;border:0;cursor:pointer;font:600 13px system-ui;padding:8px;white-space:nowrap';
      loopButton.setAttribute('aria-haspopup','menu');
      loopButton.setAttribute('aria-live','polite');
      loopButton.addEventListener('click', () => showChoiceMenu(loopButton,[
        {value:'markA', label:es?'Marcar inicio A':'Set start A', selected:!!loop},
        {value:'markB', label:es?'Marcar fin B (mín. 0,5 s)':'Set end B (min. 0.5 s)', selected:!!loop?.b},
        {value:'clearAB', label:es?'Quitar bucle':'Clear loop'}
      ],markLoop));
      renderLoop();
    }
    parent.append(loopButton);
  }
  function checkMedia() {
    if (loop && !matchesMedia(loop)) markLoop('clearAB');
    if (ownedPause && !matchesMedia(ownedPause)) abandonPause();
  }

  const sections = new Set(['/','/explore','/library','/library/playlists','/library/albums','/library/songs','/library/artists']);
  const validList = id => typeof id === 'string' && /^[a-zA-Z0-9_.-]{1,256}$/.test(id);
  let lastSection;
  function sessionSection() {
    if (!options.section || discreet) return undefined;
    if (sections.has(location.pathname)) lastSection = location.pathname;
    return lastSection;
  }
  function queueState(api, video, id) {
    const result = {rate:video?.playbackRate};
    try {
      const params = new URLSearchParams(location.search);
      const same = params.get('v') === id;
      const list = api?.getPlaylistId?.() || (same && params.get('list'));
      if (validList(list)) {
        result.list = list;
        const pos = api?.getPlaylistIndex?.();
        result.index = Number.isInteger(pos) && pos >= 0 ? pos+1 :
          same && params.get('list') === list ? Number(params.get('index')) || undefined : undefined;
      }
      const shuffle = api?.getShuffle?.() ?? q('ytmusic-player-bar .shuffle')?.getAttribute('aria-pressed');
      if (shuffle != null && ['true','false'].includes(String(shuffle))) result.shuffle = String(shuffle)==='true';
      const mode = q('ytmusic-player-bar')?.getAttribute?.('repeat-mode')?.replace(/^REPEAT_MODE_/,'');
      if (['ALL','ONE','OFF'].includes(mode)) result.repeatMode = mode;
    } catch (_) {}
    return result;
  }
  async function applyContext(api, target, cancelled, wait) {
    const ctx = target.context;
    if (!ctx || !options.context) return;
    const video = findVideo();
    if (video && ctx.rate >= .25 && ctx.rate <= 2) {
      try {
        if (api.setPlaybackRate) api.setPlaybackRate(ctx.rate);
        else video.playbackRate = ctx.rate;
      } catch (_) {}
    }
    const stillCurrent = () => !cancelled() && options.context && mediaIdentity() === target.videoId &&
      api === q('#movie_player') && video === findVideo();
    if (!stillCurrent()) return;
    const current = queueState(api,video,target.videoId);
    if (ctx.list && current.list !== ctx.list) return;
    if (typeof ctx.shuffle === 'boolean' && current.shuffle === !ctx.shuffle) {
      if (api.setShuffle) api.setShuffle(ctx.shuffle);
      else q('ytmusic-player-bar .shuffle')?.click();
    }
    const repeat = q('ytmusic-player-bar .repeat');
    for (let n=0; n<2 && repeat && ctx.repeatMode && stillCurrent(); n++) {
      const mode = queueState(api,video,target.videoId).repeatMode;
      if (!mode || mode === ctx.repeatMode) break;
      repeat.click();
      // Polymer may update the attribute on a later task. Never blindly
      // cycle again when a click failed or another track took over.
      if (queueState(api,video,target.videoId).repeatMode === mode) await wait(250);
      if (!stillCurrent() || queueState(api,video,target.videoId).repeatMode === mode) break;
    }
  }
  function route(href) {
    const a = document.createElement('a');
    a.href = href;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const player = {
    desktop(action) {
      if (['markA','markB','clearAB'].includes(action)) return markLoop(action);
      const video = findVideo();
      const api = q('#movie_player');
      if (action === 'repeat') {
        if (!api?.classList?.contains('ad-showing')) {
          noteUserIntent();
          q('ytmusic-player-bar .repeat')?.click();
        }
        return;
      }
      if (action === 'lyrics') {
        if (startedPlugins.has('synced-lyrics')) pluginRegistry.get('synced-lyrics')?.togglePanel();
        return;
      }
      if (action === 'album' || action === 'artist') {
        const selector = action === 'album' ? 'a[href*="/browse/MPRE"]' :
          'a[href*="/channel/"], a[href*="/browse/UC"]';
        q('ytmusic-player-bar .byline')?.querySelector(selector)?.click();
        return;
      }
      if (!video) return;
      if (action === 'volumeUp' || action === 'volumeDown') {
        const up = action === 'volumeUp';
        const volume = pluginRegistry.get('precise-volume');
        if (startedPlugins.has('precise-volume') && volume?.api) volume.changeVolume(up);
        else video.volume = Math.max(0, Math.min(1, video.volume + (up ? .05 : -.05)));
      } else if (action === 'mute') {
        video.muted = !video.muted;
      } else if (action === 'forward' || action === 'back') {
        if (Number.isFinite(video.duration) && !api?.classList?.contains('ad-showing'))
          this.seek(Math.max(0, Math.min(video.duration, video.currentTime + (action === 'forward' ? 10 : -10))));
      } else if (action === 'faster' || action === 'slower') {
        const rate = Math.max(.25, Math.min(2, video.playbackRate + (action === 'faster' ? .25 : -.25)));
        if (api?.setPlaybackRate) api.setPlaybackRate(rate);
        else video.playbackRate = rate;
      } else if (action === 'favorite' && !api?.classList?.contains('ad-showing')) {
        const like = q('ytmusic-player-bar ytmusic-like-button-renderer');
        if (like && like.getAttribute('like-status') !== 'LIKE')
          like.querySelector('#button-shape-like button[aria-pressed="false"], #like[aria-pressed="false"]')?.click();
      }
    },
    playPause() {
      noteUserIntent();
      const b = q('#play-pause-button');
      if (b) {
        b.click();
        return true;
      }
      return false;
    },
    play() {
      const v = findVideo();
      if (v && v.paused) this.playPause();
      else noteUserIntent();
      return true;
    },
    pause() {
      const v = findVideo();
      if (v && !v.paused) this.playPause();
      else noteUserIntent();
      return true;
    },
    next() {
      noteUserIntent();
      const b = q('.next-button');
      if (b) {
        b.click();
        return true;
      }
      return false;
    },
    previous() {
      noteUserIntent();
      const b = q('.previous-button');
      if (b) {
        b.click();
        return true;
      }
      return false;
    },
    seek(seconds) {
      noteUserIntent();
      const p = q('#movie_player');
      if (p && typeof p.seekTo === 'function') {
        p.seekTo(seconds, true);
        return true;
      }
      return false;
    },
    state() {
      const v = findVideo();
      const title = q('ytmusic-player-bar .title');
      const byline = q('ytmusic-player-bar .byline');
      // The SPA keeps the address bar at the home URL often; the player API
      // is the reliable source for the current video id (artwork, etc.).
      let videoId = null;
      const p = q('#movie_player');
      if (p && typeof p.getVideoData === 'function') {
        try {
          const data = p.getVideoData();
          videoId = (data && data.video_id) || null;
        } catch (_) {}
      }
      return {
        url: location.href,
        videoId,
        context: options.context && !discreet && videoId ? queueState(p,v,videoId) : undefined,
        section: sessionSection(),
        title: title ? title.textContent : null,
        artist: byline ? byline.getAttribute('title') || byline.textContent : null,
        paused: v ? v.paused : null,
        time: v ? Math.round(v.currentTime * 10) / 10 : null,
        duration: v && isFinite(v.duration) ? Math.round(v.duration) : null,
        volume: v ? Math.round(v.volume * 100) / 100 : null,
        isAd: !!p?.classList?.contains('ad-showing'),
        ended: v ? v.ended : false,
        src: v && v.src ? v.src.slice(0, 120) : null,
      };
    },
  };

  function report(kind, data) {
    invoke('report_player_state', { kind, data }).catch((err) => {
      console.warn('[mirlo] report failed:', kind, err);
    });
  }

  function createSleepTimer() {
    let timer = { id: 0, mode: 'off' };
    let holdUntil = 0;
    let gain = null;
    // The temporary gain never writes the media volume or the precise-volume preference.
    const updateFade = () => {
      let remaining = Infinity;
      if (timer.fade && timer.mode === 'minutes') remaining = (timer.endsAt - Date.now()) / 1000;
      if (timer.fade && timer.mode === 'track') {
        const song = player.state();
        const video = findVideo();
        if (!song.isAd && song.videoId === timer.videoId && Number.isFinite(video?.duration)) {
          remaining = video.duration - video.currentTime;
        }
      }
      if (!gain && remaining >= 30) return;
      if (!gain) {
        try {
          setupAudio(findVideo(), true);
          const graph = hostState.audio;
          if (!graph) return;
          if (graph.audioContext.state === 'suspended') graph.audioContext.resume().catch(() => {});
          gain = graph.audioSource.gain;
        } catch (_) { return; } // A timer must still pause without Web Audio.
      }
      const level = Math.max(0, Math.min(1, remaining / 30));
      if (level === 1) {
        gain.cancelScheduledValues?.(0);
        gain.value = 1;
        gain = null;
      } else if (gain.setTargetAtTime) {
        gain.setTargetAtTime(level, hostState.audio.audioContext.currentTime, 0.08);
      } else gain.value = level;
    };
    document.addEventListener('timeupdate', event => {
      if (timer.fade && event.target === findVideo()) updateFade();
    }, true);
    const pause = () => {
      const video = findVideo();
      if (!video) return false;
      // shortcut: catch late auto-starts for 4 s; extend if upstream delays transitions further.
      holdUntil = Date.now() + 4000;
      try { q('#movie_player')?.pauseVideo?.(); } catch (_) {}
      video.pause();
      return video.paused;
    };
    const release = (event) => {
      if (event.isTrusted || event.type === 'mirlo:user-intent') holdUntil = 0;
    };
    document.addEventListener('pointerdown', release, true);
    document.addEventListener('keydown', release, true);
    document.addEventListener('mirlo:user-intent', release);
    document.addEventListener('play', (event) => {
      if (event.target === findVideo() && Date.now() < holdUntil) event.target.pause();
    }, true);
    // Capture before the site's ended handlers can start the next track.
    document.addEventListener('ended', (event) => {
      if (timer.mode !== 'track' || event.target !== findVideo()) return;
      const current = player.state();
      if (current.isAd || current.videoId !== timer.videoId) return;
      timer = { ...timer, mode: 'expired' };
      pause();
      updateFade();
      report('sleep-timer-ended', { timerId: timer.id });
    }, true);
    return {
      trackMode() { return timer.mode === 'track'; },
      blocksResume() {
        return timer.mode === 'expired' || (timer.mode === 'minutes' && Date.now() >= timer.endsAt) || Date.now() < holdUntil;
      },
      configure(snapshot) {
        if (snapshot.id < timer.id) return;
        timer = snapshot;
        if (timer.mode === 'track' && loop) markLoop('clearAB');
        if (timer.mode === 'expired') {
          abandonPause();
          if (pause()) report('sleep-timer-paused', { timerId: timer.id });
        } else {
          holdUntil = 0;
        }
        updateFade();
      },
    };
  }

  // --- Shell API surface (hotkeys use player.* through eval) ------------
  async function refreshConfig(command = 'get_player_config', args) {
    const revision = adblockRevision;
    const result = await invoke(command, args);
    if (revision !== adblockRevision) result.adblock = config.adblock;
    config = result;
    if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};
    return config;
  }

  // --- beforeunload neutralizer -----------------------------------------
  // YouTube Music arms a beforeunload handler, so Chromium shows its
  // "leave site?" dialog on unload (Spanish: "Los cambios no se guardarán")
  // — meaningless in a wrapper (nothing to lose) and, while pending, it
  // blocks renderer JS (looks like a freeze) and breaks automation.
  // WebView2's ScriptDialogOpening event does not fire for beforeunload
  // (verified live: the handler is never invoked), so the arming itself is
  // neutralized here, before any page script can register it.
  const origAddEventListener = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (type === 'beforeunload') return;
    return origAddEventListener.call(this, type, listener, options);
  };
  try {
    Object.defineProperty(window, 'onbeforeunload', {
      get: () => null,
      set: () => {},
      configurable: true,
    });
  } catch (_) {}
  // Listeners registered before this script (or through a saved reference)
  // can still cancel the event; neuter the cancel paths so a programmatic
  // reload never shows Chromium's confirmation.
  try {
    const origPreventDefault = Event.prototype.preventDefault;
    Event.prototype.preventDefault = function () {
      if (this.type === 'beforeunload') return;
      return origPreventDefault.call(this);
    };
    const returnValue = Object.getOwnPropertyDescriptor(Event.prototype, 'returnValue');
    if (returnValue?.set) {
      Object.defineProperty(Event.prototype, 'returnValue', {
        configurable: true,
        get: returnValue.get,
        set(value) {
          if (this.type === 'beforeunload') return;
          returnValue.set.call(this, value);
        },
      });
    }
  } catch (_) {}

  // --- inactivity-prompt blocker -----------------------------------------
  // YouTube Music pops "Are you still there?" after a long stretch without
  // interaction and pauses playback until answered. Keeping the page's
  // last-activity timestamp (`window._lact`) fresh prevents the prompt
  // entirely (same approach as pear-desktop's renderer, MIT; the prompt
  // itself cannot be intercepted because it pauses the player first).
  let idle = false;
  let keepActiveTimer;
  let keepActiveRequested;
  function setKeepActive(enabled) {
    keepActiveRequested = !!enabled;
    const running = keepActiveRequested && !idle;
    if (running && keepActiveTimer == null) {
      window._lact = Date.now();
      keepActiveTimer = setInterval(() => { window._lact = Date.now(); }, 900_000);
    } else if (!running && keepActiveTimer != null) {
      clearInterval(keepActiveTimer);
      keepActiveTimer = null;
    }
  }
  setKeepActive(config.keepActive !== false);

  // --- Plugin host ------------------------------------------------------
  //
  // Each plugin module calls `__MIRLO_PLUGINS__.register(id, def)` where
  // `def` may provide: `defaults` (option defaults, including `enabled`),
  // `styles` (CSS strings injected while the plugin runs), and the lifecycle
  // methods `start(ctx)`, `onPlayerApiReady(api, ctx)`, `onConfigChange(cfg)`.
  const pluginRegistry = new Map();
  const deferred = new Map();
  const moduleIds = new Set();
  const pluginContexts = new Map();
  const pluginStyleDisposers = new Map();
  const activePlugins = new Set();
  const startedPlugins = new Set();
  const apiNotified = new Set();
  const hostState = { api: null, audio: null };
  let discreet = true;
  let sessionRevision = 0;
  function setDiscreet(enabled) {
    sessionRevision++;
    discreet = !!enabled;
    if (discreet) { cancelResume(); abandonPause(); lastSection = undefined; markLoop('clearAB'); }
    for (const id of activePlugins) {
      try { pluginRegistry.get(id).onDiscreetChange?.(discreet); }
      catch (_) { report('plugin-failed', { id }); }
    }
  }
  // Extensions keep this handle across navigation. Bind methods to the actual
  // element so replacing #movie_player doesn't require re-running UI hooks.
  const playerApi = new Proxy({}, {
    get(_, property) {
      const api = hostState.api;
      const value = api?.[property];
      return typeof value === 'function' ? value.bind(api) : value;
    },
  });

  function pluginDefaults(def) {
    return Object.assign({ enabled: false }, (def && def.defaults) || {});
  }

  function effectivePluginConfig(id) {
    const def = pluginRegistry.get(id);
    const overrides = config.plugins[id];
    return Object.assign(
      {},
      pluginDefaults(def),
      overrides && typeof overrides === 'object' ? overrides : {}
    );
  }

  function isPluginEnabled(id) {
    return !!effectivePluginConfig(id).enabled;
  }

  function bindPlugin(def) {
    for (const key of Object.keys(def)) {
      if (typeof def[key] === 'function') def[key] = def[key].bind(def);
    }
    return def;
  }

  function injectStyles(id, styles) {
    if (!styles || !styles.length) return null;
    const sheets = styles.map((css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      return sheet;
    });
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...sheets];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => !sheets.includes(sheet));
    };
  }

  function makePluginContext(id) {
    return {
      id,
      guidePending: id === 'settings-button' && !!config.guidePending,
      guideShown() {
        if (id === 'settings-button' && config.guidePending) {
          config.guidePending = false;
          report('guide-shown', {});
        }
      },
      // init already obtained one restricted snapshot for this document.
      getConfig: async () => effectivePluginConfig(id),
      setConfig: async (partial) => {
        await refreshConfig('set_plugin_config', { pluginId: id, config: partial });
        const merged = effectivePluginConfig(id);
        const def = pluginRegistry.get(id);
        if (def && typeof def.onConfigChange === 'function') {
          try {
            def.onConfigChange(merged);
          } catch (err) {
            report('plugin-failed', { id });
            console.error(`[mirlo:${id}] onConfigChange failed`, err);
          }
        }
        return merged;
      },
      isEnabled: isPluginEnabled,
    };
  }

  // --- Audio provider (Web Audio graph, on demand) ----------------------
  //
  // Upstream pear-desktop always wires `AudioContext` +
  // `createMediaElementSource(video)` in its renderer core and dispatches
  // `ytmd:audio-can-play`. Mirlo only wires it when at least one enabled
  // plugin declares `audio: true` or a requested timer fade is about to start.
  const audioWaiters = [];
  const mediaSources = new WeakMap();
  let connectedSource = null;

  function wantsAudio() {
    for (const id of activePlugins) {
      if (pluginRegistry.get(id).audio === true) return true;
    }
    return false;
  }

  function dispatchAudioCanPlay() {
    document.dispatchEvent(
      new CustomEvent('ytmd:audio-can-play', { detail: hostState.audio })
    );
    for (const resolve of audioWaiters.splice(0)) resolve(hostState.audio);
  }

  function setupAudio(video = findVideo(), forTimer = false) {
    if (!hostState.audio) {
      if (!video || (!forTimer && !wantsAudio())) return;
      const audioContext = new AudioContext();
      // A stable unity-gain input keeps filters and analysis connected even
      // when YouTube replaces the underlying MediaElementAudioSourceNode.
      const audioSource = audioContext.createGain();
      audioSource.connect(audioContext.destination);
      hostState.audio = { audioContext, audioSource };
      if (audioContext.state === 'suspended') {
        document.addEventListener('click', () => audioContext.resume(), { once: true });
      }
      onVideoEvent('canplaythrough', dispatchAudioCanPlay);
    }
    const { audioContext, audioSource } = hostState.audio;
    let source = video && mediaSources.get(video);
    if (video && !source) {
      source = audioContext.createMediaElementSource(video);
      mediaSources.set(video, source);
    }
    if (connectedSource === source) return;
    connectedSource?.disconnect(audioSource);
    connectedSource = source;
    if (source) {
      source.connect(audioSource);
      dispatchAudioCanPlay();
    }
  }

  function audio() {
    if (hostState.audio) return Promise.resolve(hostState.audio);
    setupAudio();
    if (hostState.audio) return Promise.resolve(hostState.audio);
    return new Promise((resolve) => audioWaiters.push(resolve));
  }

  // Both player pickers share one keyboard-accessible menu.
  let closeChoiceMenu;
  function showChoiceMenu(anchor, items, onPick) {
    closeChoiceMenu?.(false);
    if (!items.length) return;
    const menu = document.createElement('div');
    menu.id = 'mirlo-choice-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', anchor.getAttribute('aria-label') || anchor.title);
    anchor.setAttribute('aria-expanded', 'true');
    menu.style.cssText =
      'position:fixed;z-index:10000;background:#212121;color:#fff;border-radius:8px;' +
      'padding:6px;min-width:200px;max-height:50vh;overflow-y:auto;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.5);font:14px system-ui,sans-serif;';
    const rect = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 220)) + 'px';
    menu.style.top = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight / 2 - 12)) + 'px';

    const close = (restoreFocus = true) => {
      closeChoiceMenu = null;
      anchor.setAttribute('aria-expanded', 'false');
      menu.remove();
      document.removeEventListener('click', onDocumentClick, true);
      document.removeEventListener('keydown', onKey, true);
      if (restoreFocus) anchor.focus();
    };
    const onDocumentClick = (event) => {
      if (!menu.contains(event.target)) close(false);
    };
    const onKey = (event) => {
      const index = rows.indexOf(event.target);
      if (event.key === 'Tab') return close();
      if (index < 0) return close(false);
      if (!['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return close();
      if (event.key === 'Home') return rows[0].focus();
      if (event.key === 'End') return rows[rows.length - 1].focus();
      if (event.key === 'Enter' || event.key === ' ') return rows[index].click();
      const delta = event.key === 'ArrowUp' ? -1 : 1;
      rows[(index + delta + rows.length) % rows.length].focus();
    };

    const rows = items.map((item) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.tabIndex = -1;
      row.setAttribute('role', 'menuitemradio');
      row.setAttribute('aria-checked', String(!!item.selected));
      row.textContent = item.label;
      row.style.cssText =
        'display:block;width:100%;text-align:start;background:transparent;border:0;' +
        'font:inherit;color:inherit;outline-offset:-2px;padding:8px 12px;border-radius:6px;cursor:pointer;';
      if (item.selected) row.style.color = '#f5a524';
      row.addEventListener('mouseenter', () => { row.style.background = '#3a3a3a'; });
      row.addEventListener('mouseleave', () => { row.style.background = 'transparent'; });
      row.addEventListener('click', () => {
        close();
        onPick(item.value);
      });
      menu.appendChild(row);
      return row;
    });

    document.body.appendChild(menu);
    closeChoiceMenu = close;
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('keydown', onKey, true);
    (rows[items.findIndex(item => item.selected)] || rows[0]).focus();
  }

  function domReady() {
    return new Promise((resolve) => {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
      } else {
        resolve();
      }
    });
  }

  // Waits for a selector to appear (YouTube Music renders its app shell
  // asynchronously after the bridge starts). Resolves with null on timeout.
  function waitForElement(selector, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const immediate = document.querySelector(selector);
      if (immediate) {
        resolve(immediate);
        return;
      }
      let timer = null;
      const settle = (element) => {
        observer.disconnect();
        if (timer) clearTimeout(timer);
        resolve(element);
      };
      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) settle(found);
      });
      observer.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
      });
      timer = setTimeout(() => settle(document.querySelector(selector)), timeoutMs);
    });
  }

  function loadPlugin(id) {
    const register = deferred.get(id);
    if (!register || config.safeMode) return;
    deferred.delete(id);
    try { register(); }
    catch (err) {
      report('plugin-failed', { id });
      console.error(`[mirlo:${id}] registration failed`, err);
    }
  }

  async function startPlugin(id) {
    if (activePlugins.has(id) || config.safeMode) return;
    loadPlugin(id);
    const def = pluginRegistry.get(id);
    if (!def) return;
    activePlugins.add(id);
    const context = makePluginContext(id);
    pluginContexts.set(id, context);
    try {
      pluginStyleDisposers.set(id, injectStyles(id, def.styles));
      await domReady();
      if (pluginContexts.get(id) !== context) return;
      await def.start?.(context);
      if (pluginContexts.get(id) !== context) return;
      // The API may arrive before DOMContentLoaded. Announce it only after
      // the extension has successfully loaded its own configuration.
      startedPlugins.add(id);
      if (idle) def.onIdleChange?.(true);
      notifyPlayerApi(id);
      console.log(`[mirlo] plugin started: ${id}`);
    } catch (err) {
      if (pluginContexts.get(id) !== context) return;
      console.error(`[mirlo:${id}] start failed`, err);
      report('plugin-failed', { id });
      stopPlugin(id);
    }
  }

  function stopPlugin(id) {
    if (!activePlugins.has(id)) return;
    activePlugins.delete(id);
    const def = pluginRegistry.get(id);
    if (def && typeof def.stop === 'function') {
      try {
        def.stop();
      } catch (err) {
        console.error(`[mirlo:${id}] stop failed`, err);
      }
    }
    const dispose = pluginStyleDisposers.get(id);
    if (dispose) dispose();
    pluginStyleDisposers.delete(id);
    pluginContexts.delete(id);
    apiNotified.delete(id);
    startedPlugins.delete(id);
    console.log(`[mirlo] plugin stopped: ${id}`);
  }

  function notifyPlayerApi(id) {
    if (
      !hostState.api ||
      apiNotified.has(id) ||
      !activePlugins.has(id) ||
      !startedPlugins.has(id)
    ) {
      return;
    }
    const def = pluginRegistry.get(id);
    if (!def || typeof def.onPlayerApiReady !== 'function') return;
    apiNotified.add(id);
    const context = pluginContexts.get(id);
    try {
      const result = def.onPlayerApiReady(playerApi, context);
      // Plugins may use async hooks (e.g. awaiting a DOM element).
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          if (pluginContexts.get(id) !== context) return;
          report('plugin-failed', { id });
          console.error(`[mirlo:${id}] onPlayerApiReady failed`, err);
        });
      }
    } catch (err) {
      report('plugin-failed', { id });
      console.error(`[mirlo:${id}] onPlayerApiReady failed`, err);
    }
  }

  window.__MIRLO_PLUGINS__ = {
    define(id, enabled, register) {
      if (config.safeMode || pluginRegistry.has(id) || deferred.has(id)) return;
      moduleIds.add(id);
      deferred.set(id, register);
      if (config.plugins[id]?.enabled ?? enabled) loadPlugin(id);
    },
    register(id, def) {
      if (pluginRegistry.has(id)) return;
      moduleIds.add(id);
      pluginRegistry.set(id, bindPlugin(def));
    },
    async init(register) {
      // Decide before running even top-level extension code (including user CSS).
      const revision = sessionRevision;
      try {
        await refreshConfig();
        if (sessionRevision === revision) discreet = !!config.discreet;
        setKeepActive(config.keepActive !== false);
        if (config.safeMode) return;
        configurePlayback(config.playback);
        controlsReady = true;
        loopControl();
        enableArtworkHints();
        boot.config = config;
        register?.();
        for (const [id] of pluginRegistry) if (isPluginEnabled(id)) startPlugin(id);
        report('plugins-ready', {});
      } catch (err) {
        console.warn('[mirlo] could not initialize extensions', err);
      }
    },
    isDiscreet: () => discreet,
    lyricsTiming: (videoId, offsetMs) => invoke('lyrics_timing', { videoId, offsetMs }),
    isEnabled: isPluginEnabled,
    enable: (id) => startPlugin(id),
    disable: (id) => stopPlugin(id),
    language: boot.language === 'es' ? 'es' : 'en',
    waitForElement,
    showChoiceMenu,
    activeVideo: findVideo,
    onVideoEvent,
    audio,
    onAudioReady: (cb) => {
      audio().then(cb);
    },
    // Debug/inspection helpers (also used by the settings UI later).
    ids: () => [...moduleIds],
    get: (id) => pluginRegistry.get(id),
  };

  // --- Player API + state wiring ----------------------------------------
  //
  // The YouTube player element (`#movie_player`) emits `videodatachange`;
  // like pear-desktop's `song-info-front`, we forward it to `document` and
  // emit `ytmd:src-changed` on the video element at `dataloaded` so ported
  // plugins and our own state reporting share one source of truth.
  function normalizeVideoDataChange(a, b) {
    if (a && typeof a === 'object') {
      const detail = a.detail;
      if (Array.isArray(detail)) return { name: detail[0], videoData: detail[1] };
      if (detail && typeof detail === 'object') {
        return { name: detail.name, videoData: detail.value !== undefined ? detail.value : detail.videoData };
      }
      return { name: undefined, videoData: undefined };
    }
    return { name: a, videoData: b };
  }

  function forwardVideoData(a, b) {
    const { name, videoData } = normalizeVideoDataChange(a, b);
    if (!name) return;
    if (name === 'dataloaded') {
      checkMedia();
      report('track-loaded', player.state());
      findVideo()?.dispatchEvent(new CustomEvent('ytmd:src-changed'));
    }
    document.dispatchEvent(
      new CustomEvent('videodatachange', { detail: { name, videoData } })
    );
  }

  function attachPlayerApi(apiElement) {
    if (hostState.api === apiElement) return;
    hostState.api?.removeEventListener('videodatachange', forwardVideoData);
    hostState.api = apiElement;
    if (!apiElement) return;
    apiElement.addEventListener('videodatachange', forwardVideoData);
    for (const id of activePlugins) notifyPlayerApi(id);
    report('player-api-loaded', player.state());
  }

  let video = null;
  let lastSrc = null;
  let lastHref = location.href;
  let lastTimeReport = -Infinity;
  for (const [name, kind] of Object.entries({
    play: 'play-or-paused', pause: 'play-or-paused', ended: 'play-or-paused', seeked: 'seeked',
    volumechange: 'volume-changed', loadedmetadata: 'video-src-changed', emptied: 'video-src-changed',
  })) {
    onVideoEvent(name, event => {
      if (name === 'play') { abandonPause(); setIdle(false); }
      if (name === 'emptied' || name === 'ended') {
        abandonPause();
        if (loop) markLoop('clearAB');
      }
      checkMedia();
      if (!idle && event.target !== video) scan();
      report(kind, player.state());
    });
  }
  onVideoEvent('ratechange', () => { if (options.context) report('time-changed',player.state()); });
  onVideoEvent('timeupdate', () => {
    if (loop) {
      checkMedia();
      if (loop?.b && !loop.video.paused && !loop.video.seeking && loop.video.currentTime >= loop.b)
        loop.video.currentTime = loop.a;
    }
    const now = performance.now();
    if (now - lastTimeReport < 950) return;
    lastTimeReport = now;
    report('time-changed', player.state());
  });

  // Restrict browser hints to thumbnails in the catalog and queue. The
  // player, full-size artwork, explicit loading policies and URLs stay intact.
  let artworkHints = false;
  let imageCount = -1;
  function enableArtworkHints() {
    if (artworkHints || !document.images) return;
    artworkHints = true;
    if (window.CSS?.supports('content-visibility', 'auto')) {
      injectStyles('artwork', [`
        :is(ytmusic-browse-response, ytmusic-player-queue-item)
        ytmusic-thumbnail-renderer yt-img-shadow {
          content-visibility: auto;
          contain-intrinsic-size: auto none;
        }
      `]);
    }
    if (!idle) prepareThumbnails();
  }
  function prepareThumbnails() {
    if (!artworkHints || (imageCount === document.images.length && lastHref === location.href)) return;
    imageCount = document.images.length;
    const selector = ':is(ytmusic-browse-response, ytmusic-player-queue-item) ytmusic-thumbnail-renderer img:not([loading])';
    for (const img of document.querySelectorAll(selector)) {
      if (img.fetchPriority === 'high' || (img.complete && img.naturalWidth)) continue;
      img.loading = 'lazy';
      if (img.decoding === 'auto') img.decoding = 'async';
    }
  }

  // YouTube Music can replace the entire header during navigation, sometimes
  // after the navigation event. Reuse the existing discovery pass for late
  // headers. Move the original controls so their state and listeners survive.
  let waitingForToolbar = false;
  function restoreToolbar(navigated = false) {
    if (idle) return;
    const settings = pluginRegistry.get('settings-button');
    const button = settings?.button;
    const lyrics = pluginRegistry.get('synced-lyrics')?.button;
    const navigation = pluginRegistry.get('navigation')?.buttonContainer;
    const missingButton = button?.isConnected === false;
    if (missingButton || lyrics?.isConnected === false || navigation?.isConnected === false) {
      const toolbar = q('#right-content');
      if (toolbar) {
        if (navigation && !navigation.isConnected) toolbar.prepend(navigation);
        if (lyrics && !lyrics.isConnected) toolbar.append(lyrics);
        if (missingButton) toolbar.append(button);
      }
    }
    // A temporary removal can also end with the same header being reinserted.
    const detached = button?.isConnected === false;
    if (navigated || detached !== waitingForToolbar || (missingButton && !detached)) {
      settings?.refreshGuide?.();
    }
    waitingForToolbar = detached;
  }
  document.addEventListener('yt-navigate-finish', () => restoreToolbar(true));

  function scan() {
    if (idle) return;
    restoreToolbar();
    prepareThumbnails();
    loopControl();
    checkMedia();
    const v = findVideo();
    if (video !== v) {
      video = v;
      lastSrc = null;
      lastTimeReport = -Infinity;
      try { setupAudio(v); }
      catch (err) {
        for (const id of activePlugins) {
          if (pluginRegistry.get(id).audio) report('plugin-failed', { id });
        }
        console.warn('[mirlo] audio graph unavailable', err);
      }
      document.dispatchEvent(new Event('mirlo:video-changed'));
    }
    attachPlayerApi(q('#movie_player'));
    if (location.href !== lastHref) {
      lastHref = location.href;
      report('navigation', player.state());
    }
    const src = v && v.src ? v.src.slice(0, 120) : null;
    if (src && src !== lastSrc) {
      lastSrc = src;
      report('video-src-changed', player.state());
    }
  }

  // A single framework update can produce dozens of subtree notifications.
  // Media events stay synchronous. Only background discovery is coalesced.
  let safetyTimer;
  let queuedScan = null;
  const observer = new MutationObserver(records => {
    if (idle || queuedScan !== null) return;
    if (!records || video?.isConnected === false || hostState.api?.isConnected === false) {
      scan();
      return;
    }
    queuedScan = setTimeout(() => {
      queuedScan = null;
      scan();
    }, 100);
  });
  function observePlayer() {
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
    // Location changes without DOM or navigation events still need a fallback.
    safetyTimer = setInterval(scan, 10_000);
  }
  function setIdle(requested) {
    const next = !!requested && findVideo()?.paused !== false;
    if (idle === next) return;
    idle = next;
    setKeepActive(keepActiveRequested);
    if (idle) {
      observer.disconnect();
      if (queuedScan !== null) clearTimeout(queuedScan);
      queuedScan = null;
      clearInterval(safetyTimer);
      closeChoiceMenu?.(false);
    } else {
      observePlayer();
      imageCount = -1;
      scan();
    }
    for (const id of startedPlugins) {
      try { pluginRegistry.get(id).onIdleChange?.(idle); }
      catch (_) { report('plugin-failed', { id }); }
    }
  }
  observePlayer();
  document.addEventListener('DOMContentLoaded', scan, { once: true });
  document.addEventListener('yt-navigate-finish', scan);

  // Listen from document start, including the shell's initial 500 ms delay.
  // An input on this document permanently supersedes its startup restore.
  let resumeCancelled = false, resumeGeneration = 0;
  const inputTypes = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mirlo:user-intent'];
  function stopWatchingInput() {
    for (const type of inputTypes) document.removeEventListener(type, cancelResume, true);
  }
  function cancelResume(event) {
    if (event && !event.isTrusted && event.type !== 'mirlo:user-intent') return;
    resumeCancelled = true;
    stopWatchingInput();
  }
  for (const type of inputTypes) {
    document.addEventListener(type, cancelResume, { capture: true, passive: true });
  }

  window.__mirlo = {
    version: boot.version || null,
    player,
    sleepTimer: createSleepTimer(),
    plugins: window.__MIRLO_PLUGINS__,
    adblockStats,
    async getConfig() {
      return refreshConfig();
    },
    // Inspect the extension instances only on request. A missing button
    // means its host has disappeared or failed to attach, not an exception.
    extensionHealth() {
      if (config.safeMode) return {};
      const result = {};
      for (const id of moduleIds) {
        const def = pluginRegistry.get(id);
        if (!startedPlugins.has(id)) {
          result[id] = activePlugins.has(id) ? 'starting' : 'off';
          continue;
        }
        const control = id === 'settings-button' || id === 'synced-lyrics' ? def.button :
          id === 'quality-changer' || id === 'navigation' ? def.buttonContainer :
          id === 'captions-selector' ? def.captionsSettingsButton : undefined;
        result[id] = control && !control.isConnected ? 'missing' :
          def.onPlayerApiReady && !hostState.api ? 'waiting' : 'started';
      }
      return result;
    },
    guideAvailable() {
      return !config.safeMode && !!pluginRegistry.get('settings-button')?.button?.isConnected;
    },
    showGuide() {
      if (config.safeMode) return false;
      return pluginRegistry.get('settings-button')?.guide?.() === true;
    },
    openSettings(welcome = false) {
      return invoke('open_settings', welcome ? { welcome: true } : undefined);
    },
    setDiscreet,
    setKeepActive,
    setAdblock,
    setIdle,
    applyEqualizer(settings) {
      if (config.safeMode) return;
      config.plugins.equalizer = settings || {};
      if (settings?.enabled && !activePlugins.has('equalizer')) {
        startPlugin('equalizer');
        return;
      }
      const eq = pluginRegistry.get('equalizer');
      if (eq && activePlugins.has('equalizer') && settings?.enabled !== false) {
        eq.onConfigChange({ ...eq.defaults, ...settings });
      }
    },
    cancelResume,
    configurePlayback,
    activity,
    async resumePlayback(target,manual=false) {
      const generation = ++resumeGeneration;
      if (manual) {
        if (discreet) return false;
        abandonPause();
        markLoop('clearAB');
        resumeCancelled = false;
        for (const type of inputTypes) document.addEventListener(type,cancelResume,{capture:true,passive:true});
      }
      const cancelled = () => resumeCancelled || generation !== resumeGeneration;
      const startedAt = performance.now();
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      // The player element can be re-created during YouTube Music's boot
      // and its API is not necessarily attached when the event fires, so
      // resolve it freshly on every use.
      const currentPlayer = () => {
        const el = q('#movie_player');
        return el && !el.classList.contains('ad-showing') && typeof el.getVideoData === 'function' ? el : null;
      };
      const currentId = () => {
        const el = currentPlayer();
        if (!el) return null;
        try {
          const data = el.getVideoData();
          return (data && data.video_id) || null;
        } catch (_) {
          return null;
        }
      };
      const isApplied = () => {
        if (currentId() !== target.videoId) return false;
        const v = findVideo();
        if (!v) return false;
        if (v.paused !== target.paused) return false;
        return Math.abs(v.currentTime - (target.position || 0)) < 15;
      };
      const seekAndPlay = () => {
        const el = currentPlayer();
        if (!el || cancelled() || currentId() !== target.videoId) return;
        try {
          if ((target.position || 0) > 1 && typeof el.seekTo === 'function') {
            el.seekTo(target.position, true);
          }
          if (cancelled() || currentPlayer() !== el || currentId() !== target.videoId) return;
          if (target.paused) el.pauseVideo && el.pauseVideo();
          else {
            document.dispatchEvent(new Event('mirlo:resume-play'));
            if (!cancelled() && currentId() === target.videoId) el.playVideo?.();
          }
        } catch (err) {
          console.log('[mirlo] resumePlayback apply failed:', err);
        }
      };
      let triedList = false;
      const navigateToTarget = () => {
        // Load through the app router (a synthetic watch-link click, like
        // the user picking a song): the raw loadVideoById() switches the
        // audio while YouTube Music's UI keeps showing the previous track.
        // `t=` makes the watch page start at the saved position directly.
        const position = Math.floor(target.position || 0);
        const ctx = options.context && !triedList && target.context;
        const list = validList(ctx?.list) ? '&list=' + encodeURIComponent(ctx.list) +
          (Number.isInteger(ctx.index) && ctx.index>0 ? '&index=' + ctx.index : '') : '';
        if (list) triedList = true; // Later attempts can still open a song from an unavailable list.
        route('/watch?v=' + encodeURIComponent(target.videoId) + list + (position > 1 ? '&t=' + position : ''));
      };

      let ok = false;
      let reason = 'timeout';
      try {
        if (!target?.videoId) {
          reason = 'invalid';
          return false;
        }
        // Give the site's queue restore time to settle before using the router.
        for (let i = 0; i < 8 && !currentId() && !cancelled(); i++) await wait(250);
        if (!cancelled()) await wait(300);
        if (!cancelled() && options.context && validList(target.context?.list) && currentId() === target.videoId) {
          const current = queueState(currentPlayer(),findVideo(),target.videoId);
          if (current.list !== target.context.list || (target.context.index && current.index !== target.context.index)) {
            navigateToTarget();
            await wait(500);
          }
        }
        for (let check = 0; check < 6 && !cancelled(); check++) {
          if (currentId() !== target.videoId) {
            if (!q('#movie_player')?.classList.contains('ad-showing')) navigateToTarget();
            for (let i = 0; i < 12 && !cancelled() && currentId() !== target.videoId; i++) {
              await wait(250);
            }
          }
          if (cancelled() || currentId() !== target.videoId) continue;
          seekAndPlay();
          await wait(1500);
          if (!cancelled() && isApplied()) {
            try { await applyContext(currentPlayer(),target,cancelled,wait); } catch (_) {}
            if (cancelled() || currentId() !== target.videoId) break;
            if (options.section && sections.has(target.section) && !cancelled() &&
                currentId()===target.videoId && location.pathname !== target.section) route(target.section);
            ok = true;
            reason = 'done';
            break;
          }
        }
        return ok;
      } catch (err) {
        reason = 'error';
        console.warn('[mirlo] resume failed', err);
        return false;
      } finally {
        // Even early cancellation must disarm restores on subsequent reloads.
        if (generation === resumeGeneration) stopWatchingInput();
        report('resume-done', {
          ok,
          reason: cancelled() ? 'input' : reason,
          ms: Math.round(performance.now() - startedAt),
        });
      }
    },
  };

  // Media capabilities (diagnostics): on Linux, WebKitGTK's MSE codecs
  // depend on the system GStreamer plugin packages — the shell logs a
  // warning when they are missing because playback would fail.
  const mediaCaps = () => {
    try {
      return {
        ms: typeof MediaSource !== 'undefined',
        aac:
          typeof MediaSource !== 'undefined' &&
          MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'),
        opus:
          typeof MediaSource !== 'undefined' &&
          MediaSource.isTypeSupported('audio/webm; codecs="opus"'),
        h264:
          typeof MediaSource !== 'undefined' &&
          MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"'),
      };
    } catch (err) {
      return { err: String(err) };
    }
  };

  if (boot.sandboxFallback) domReady().then(() => {
    const warning = document.createElement('div');
    warning.setAttribute('role', 'alert');
    warning.style.cssText = 'position:fixed;bottom:86px;left:12px;z-index:10000;background:#332719;color:#ffd592;padding:12px;border-radius:8px;font:14px system-ui';
    warning.textContent = boot.language === 'es' ? 'Mirlo se está ejecutando sin aislamiento del reproductor. ' : 'Mirlo is running without renderer isolation. ';
    const dismiss = document.createElement('button');
    dismiss.textContent = boot.language === 'es' ? 'Cerrar' : 'Dismiss';
    dismiss.addEventListener('click', () => warning.remove());
    warning.appendChild(dismiss);
    document.body.appendChild(warning);
  });

  report('bridge-ready', {
    version: boot.version || null,
    adblock: !!config.adblock,
    href: location.href,
    caps: mediaCaps(),
  });
  console.log('[mirlo] bridge loaded', boot.version || '');
  scan();
})();
