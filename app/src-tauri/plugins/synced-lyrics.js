/*
 * Mirlo plugin: synced-lyrics (reduced port)
 *
 * Ported from pear-desktop v3.11.0 (MIT, © 2021-2024 th-ch and pear-devs):
 *   src/plugins/synced-lyrics/ — reduced to the LRCLib provider
 *   (providers/LRCLib.ts), the LRC parser (parsers/lrc.ts) and a minimal
 *   synced panel.
 * Adapted to the Mirlo plugin host. Deviations (documented):
 *   - network transport is a page `fetch` to https://lrclib.net with the
 *     `Lrclib-Client` header (verified: CORS open, 200 OK) instead of the
 *     Electron main-process `net`;
 *   - only the LRCLib provider is ported (no MusixMatch/Genius/Megalobiz/
 *     YTMusic variants), and the UI is a toggleable overlay panel with a
 *     click-to-seek list instead of the upstream in-page sidebar;
 *   - the native player "Letra"/"Lyrics" tab renders the song as one plain
 *     text blob; when timed lyrics are available we replace that blob with
 *     the line-by-line rendering (active line highlighted + smooth
 *     auto-scroll) inside the native view itself.
 */
__MIRLO_PLUGINS__.register('synced-lyrics', {
  // Mirlo default: enabled (lyrics panel + native Lyrics tab).
  defaults: { enabled: true, showLyricsEvenIfInexact: false, onDemand: false, fontSize: 16 },
  styles: [
    `
.mirlo-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 8px;
  border: none;
  background: none;
  color: var(--yt-spec-text-primary, #aaaaaa);
  cursor: pointer;
  border-radius: 50%;
}
.mirlo-icon-button:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}
.mirlo-icon-button svg {
  width: 24px;
  height: 24px;
  display: block;
  fill: currentColor;
}

/* Lyrics lines — shared by the overlay panel and the native "Letra" tab. */
#mirlo-lyrics-panel {
  animation: mirlo-lyrics-in 0.18s ease both;
}
@keyframes mirlo-lyrics-in {
  from {
    opacity: 0;
    transform: translateY(10px) scale(0.98);
  }
}
.mirlo-lyrics-wide { inset:0!important;width:auto!important;border-radius:0!important;background:#121212!important;z-index:2147483647!important; }
.mirlo-lyrics-wide #mirlo-lyrics-body { text-align:center;font-size:clamp(22px,3vw,44px)!important; }
#mirlo-lyrics-body { overflow-wrap:anywhere; }
#mirlo-lyrics-picker { padding:10px;overflow:auto;max-height:46%; }
#mirlo-lyrics-picker input, #mirlo-lyrics-picker button {
  display:block;box-sizing:border-box;width:100%;padding:8px;margin-bottom:5px;
  border:1px solid #444;border-radius:6px;background:#23252a;color:inherit;font:inherit;
}
#mirlo-lyrics-picker button { cursor:pointer;white-space:normal;text-align:left; }
#mirlo-lyrics-picker button:hover { background:#393f48; }
.mirlo-lyrics-controls { display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:8px 10px;border-bottom:1px solid #303030; }
.mirlo-lyrics-controls button { background:#282b31;color:inherit;border:0;border-radius:6px;padding:6px 10px;cursor:pointer;font:inherit; }
.mirlo-lyrics-controls button[aria-pressed=true] { color:#f5a524; }
.mirlo-lyrics-controls button:hover { background:#393f48; }
.mirlo-lyrics-controls button:disabled { opacity:.45;cursor:default; }
.mirlo-lyrics-controls output { min-width:68px;text-align:center;font-variant-numeric:tabular-nums; }
.mirlo-lyrics-line {
  padding: 5px 10px;
  min-height: 1.2em;
  border-left: 2px solid transparent;
  border-radius: 6px;
  color: #9aa0a6;
  opacity: 0.55;
  cursor: pointer;
  transition:
    color 0.25s ease,
    opacity 0.25s ease,
    transform 0.25s ease,
    background-color 0.25s ease,
    border-color 0.25s ease;
  animation: mirlo-lyrics-line-in 0.3s ease both;
}
.mirlo-lyrics-line:hover {
  opacity: 0.85;
  background: rgba(255, 255, 255, 0.06);
}
.mirlo-lyrics-line.mirlo-active {
  color: #f5a524;
  opacity: 1;
  font-weight: 600;
  transform: translateX(3px);
  background: rgba(245, 165, 36, 0.1);
  border-left-color: #f5a524;
}
@keyframes mirlo-lyrics-line-in {
  from {
    opacity: 0;
    transform: translateX(-8px);
  }
}
@media (prefers-reduced-motion: reduce) {
  #mirlo-lyrics-panel,
  .mirlo-lyrics-line {
    animation: none;
  }
}
`,
  ],

  api: null,
  config: null,
  panel: null,
  button: null,
  lines: null,
  activeIndex: -1,
  lastTime: 0,
  lastNativeCheck: 0,
  staleRetries: 0,
  hoverLock: false,
  requestToken: 0,
  timingRevision: 0,
  nativeShelf: null,
  nativeContainers: null,
  nativeObserver: null,
  searchCache: new Map(),
  cachedChars: 0,
  maxCachedChars: 256 * 1024,
  maxSearches: 6,

  // --- parsers/lrc.ts (upstream) ----------------------------------------
  LRC: {
    parse(text) {
      const tagRegex = /^\[(?<tag>\w+):\s*(?<value>.+?)\s*\]$/;
      const stamp = /\[(\d{1,5}):([0-5]?\d)(?:\.(\d{1,3}))?\]/y;
      const lrc = { tags: [], lines: [] };
      let offset = 0;
      let expanded = 0;
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line.startsWith('[')) continue;
        const times = [];
        let start = 0;
        while (true) {
          stamp.lastIndex = start;
          const match = stamp.exec(line);
          if (!match) break;
          start = stamp.lastIndex;
          times.push((Number(match[1]) * 60 + Number(match[2])) * 1000 +
            Number((match[3] || '').padEnd(3, '0')));
        }
        if (!times.length) {
          const tag = line.match(tagRegex)?.groups;
          if (tag?.tag === 'offset') {
            if (/^[+-]?\d{1,8}$/.test(tag.value)) offset = Number(tag.value);
          } else if (tag) lrc.tags.push(tag);
          continue;
        }
        const value = line.slice(start).trim();
        // Repeated stamps can multiply a short file into a huge DOM.
        expanded += times.length * value.length;
        if (expanded > 262144 || lrc.lines.length + times.length > 4096) {
          throw new Error('Lyrics exceed display limits');
        }
        for (const timeInMs of times) lrc.lines.push({ timeInMs, text: value });
      }

      for (const line of lrc.lines) {
        line.timeInMs += offset;
      }

      // Some files list lines out of order or repeat a timestamp; the sync
      // logic assumes ascending times. Array#sort is stable, so ties keep
      // their file order, and durations are recomputed afterwards.
      lrc.lines.sort((a, b) => a.timeInMs - b.timeInMs);
      for (let i = 0; i < lrc.lines.length; i++) {
        lrc.lines[i].duration =
          i + 1 < lrc.lines.length ? lrc.lines[i + 1].timeInMs - lrc.lines[i].timeInMs : Infinity;
      }

      const first = lrc.lines.at(0);
      if (first && first.timeInMs > 300) {
        lrc.lines.unshift({
          time: '0:0:0',
          timeInMs: 0,
          duration: first.timeInMs,
          text: '',
        });
      }

      return lrc;
    },
  },

  // Minimal Jaro-Winkler (as used by upstream's @skyra/jaro-winkler import).
  jaroWinkler(a, b) {
    if (a === b) return 1;
    if (!a.length || !b.length) return 0;

    const matchWindow = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
    const aMatches = new Array(a.length).fill(false);
    const bMatches = new Array(b.length).fill(false);
    let matches = 0;

    for (let i = 0; i < a.length; i++) {
      const start = Math.max(0, i - matchWindow);
      const end = Math.min(i + matchWindow + 1, b.length);
      for (let j = start; j < end; j++) {
        if (bMatches[j] || a[i] !== b[j]) continue;
        aMatches[i] = true;
        bMatches[j] = true;
        matches++;
        break;
      }
    }

    if (!matches) return 0;

    let transpositions = 0;
    let k = 0;
    for (let i = 0; i < a.length; i++) {
      if (!aMatches[i]) continue;
      while (!bMatches[k]) k++;
      if (a[i] !== b[k]) transpositions++;
      k++;
    }
    transpositions /= 2;

    const jaro =
      (matches / a.length + matches / b.length + (matches - transpositions) / matches) / 3;
    if (jaro < 0.7) return jaro;

    let prefix = 0;
    while (prefix < 4 && a[prefix] === b[prefix]) prefix++;

    return jaro + prefix * 0.1 * (1 - jaro);
  },

  // --- providers/LRCLib.ts (upstream, reduced) ---------------------------
  // Share pending requests with prefetch. Retain only fields needed for
  // matching and display, with limits on both entries and string lengths.
  canSearch() {
    return !this.idle && !__MIRLO_PLUGINS__.isDiscreet() &&
      (!this.config?.onDemand || this.panel?.style.display === 'flex');
  },

  dropSearch(key) {
    const entry = this.searchCache.get(key);
    if (!entry) return;
    this.searchCache.delete(key);
    this.cachedChars -= entry.chars;
    entry.controller?.abort();
  },

  clearSearches() {
    for (const key of this.searchCache.keys()) this.dropSearch(key);
  },

  cachedSearch(params) {
    if (!this.canSearch()) return Promise.reject(new Error('Lyrics lookup suspended'));
    const key = params.toString();
    const hit = this.searchCache.get(key);
    if (hit) {
      this.searchCache.delete(key);
      this.searchCache.set(key, hit);
      return hit.request;
    }
    const entry = {controller: new AbortController(), chars: 0};
    this.searchCache.set(key, entry);
    if (this.searchCache.size > this.maxSearches) this.dropSearch(this.searchCache.keys().next().value);
    entry.request = this.requestSearch(params, entry.controller.signal).then(data => {
      if (!Array.isArray(data)) throw new Error('Invalid lyrics response');
      const matches = data.filter(item => item && typeof item === 'object').map(({id, artistName, trackName, albumName, duration, instrumental, syncedLyrics, plainLyrics}) =>
        ({
          id: Number.isSafeInteger(id) && id > 0 ? id : undefined,
          artistName: typeof artistName === 'string' ? artistName : '',
          trackName: typeof trackName === 'string' ? trackName : '',
          albumName: typeof albumName === 'string' ? albumName : '',
          duration: typeof duration === 'number' ? duration : undefined,
          instrumental: !!instrumental,
          syncedLyrics: typeof syncedLyrics === 'string' ? syncedLyrics : null,
          plainLyrics: typeof plainLyrics === 'string' ? plainLyrics : null,
        }));
      if (this.searchCache.get(key) !== entry) return matches;
      entry.controller = null;
      // Oversized results still reach the caller, but never displace the cache.
      const chars = matches.reduce((total, item) => total + (item.artistName?.length || 0) +
        (item.albumName?.length || 0) + (item.trackName?.length || 0) + (item.syncedLyrics?.length || 0) +
        (item.plainLyrics?.length || 0), key.length);
      if (chars > this.maxCachedChars || matches.length > 100) {
        this.dropSearch(key);
      } else {
        entry.chars = chars;
        this.cachedChars += chars;
        while (this.cachedChars > this.maxCachedChars) this.dropSearch(this.searchCache.keys().next().value);
      }
      return matches;
    }).catch(error => {
      if (this.searchCache.get(key) === entry) this.dropSearch(key);
      throw error;
    });
    return entry.request;
  },

  async requestSearch(params, signal) {
    const byId = Number.isSafeInteger(params) && params > 0;
    const path = byId ? 'get/' + params : 'search?' + params.toString();
    const clientHeader = {
      // Descriptive client header LRCLib asks for; no version so it cannot go stale.
      'Lrclib-Client': 'Mirlo (https://github.com/4lefernandezc/mirlo)',
    };
    let lastError = null;
    // LRCLib answers 503 "ServerOverloaded ... retry in a moment" under
    // load; retry briefly before giving up.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
      if (signal.aborted || !this.canSearch()) throw new Error('Lyrics lookup suspended');
      try {
        const response = await fetch(`https://lrclib.net/api/${path}`, {
          headers: clientHeader, signal,
        });
        if (byId && response.status === 404) return [];
        if (response.status === 503) {
          lastError = new Error('ServerOverloaded (503)');
          continue;
        }
        if (!response.ok) {
          throw new Error(`bad HTTPStatus(${response.statusText})`);
        }
        const data = await response.json();
        return byId ? [data] : data;
      } catch (err) {
        if (signal.aborted) throw err;
        lastError = err;
      }
    }
    throw lastError ?? new Error('LRCLib request failed');
  },

  async searchLrclib({ title, alternativeTitle, artist, album, songDuration }) {
    let query = new URLSearchParams({ artist_name: artist, track_name: title });
    if (album) query.set('album_name', album);

    let data = await this.cachedSearch(query);
    if (!Array.isArray(data)) {
      throw new Error(`Expected an array, instead got ${typeof data}`);
    }

    if (data.length === 0) {
      if (!this.config?.showLyricsEvenIfInexact) {
        return null;
      }

      // Try to search with the alternative title (original language)
      const trackName = alternativeTitle || title;
      data = await this.cachedSearch(new URLSearchParams({ q: trackName }));
      if (!Array.isArray(data)) {
        throw new Error(`Expected an array, instead got ${typeof data}`);
      }

      // If still no results, try with the original title as fallback
      if (data.length === 0 && alternativeTitle) {
        data = await this.cachedSearch(new URLSearchParams({ q: title }));
        if (!Array.isArray(data)) {
          throw new Error(`Expected an array, instead got ${typeof data}`);
        }
      }
    }

    const filteredResults = [];
    for (const item of data) {
      const { artistName } = item;

      const artists = artist.split(/[&,]/g).map((i) => i.trim());
      const itemArtists = artistName.split(/[&,]/g).map((i) => i.trim());

      // Try to match using artist name first
      const permutations = [];
      for (const artistA of artists) {
        for (const artistB of itemArtists) {
          permutations.push([artistA.toLowerCase(), artistB.toLowerCase()]);
        }
      }
      for (const artistA of itemArtists) {
        for (const artistB of artists) {
          permutations.push([artistA.toLowerCase(), artistB.toLowerCase()]);
        }
      }

      const ratio = Math.max(...permutations.map(([x, y]) => this.jaroWinkler(x, y)));
      if (ratio <= 0.9) continue;
      filteredResults.push(item);
    }

    // Candidates within the duration tolerance, instrumentals excluded;
    // timed lyrics win over plain text (the same song often has both).
    const candidates = filteredResults.filter(
      (item) => !item.instrumental && Math.abs(item.duration - songDuration) <= 15
    );
    candidates.sort(
      (a, b) =>
        (a.syncedLyrics ? 0 : 1) - (b.syncedLyrics ? 0 : 1) ||
        Math.abs(a.duration - songDuration) - Math.abs(b.duration - songDuration)
    );

    return this.decodeMatch(candidates[0]);
  },

  decodeMatch(item) {
    if (!item || item.instrumental) return null;
    const lines = item.syncedLyrics && this.LRC.parse(item.syncedLyrics).lines;
    if (lines?.some(line => line.text)) return { lines };
    return item.plainLyrics?.trim() ? { lyrics: item.plainLyrics } : null;
  },

  // --- Playback access ----------------------------------------------------
  // The active playback video lives inside the player element; YouTube Music
  // also keeps preloaded <video> elements in the DOM and their order flips
  // during transitions, so never take "the first video" (same rule as the
  // bridge): reading currentTime from a preloaded element desynchronises the
  // highlight, and seeking it does nothing audible.
  findVideo() {
    return __MIRLO_PLUGINS__.activeVideo();
  },

  seekTo(timeInMs) {
    const seconds = Math.max(0, (timeInMs + this.offsetMs) / 1000);
    // seekTo keeps the player UI (progress bar, queue) in sync; the raw
    // currentTime assignment is only the fallback.
    if (this.api && typeof this.api.seekTo === 'function') {
      this.api.seekTo(seconds, true);
      return;
    }
    const video = this.findVideo();
    if (video) video.currentTime = seconds;
  },

  // --- Native "Letra" tab enhancement ------------------------------------
  // The native player lyrics tab renders the whole song as a single plain
  // text blob (ytmusic-description-shelf-renderer with a multiline
  // yt-formatted-string.description). When we have timed lyrics for the
  // current track, that blob is replaced by our line-by-line rendering:
  // active line highlighted, smooth auto-scroll, click-to-seek — the
  // "simple animation" inside the native view.
  findNativeShelf() {
    const page = document.querySelector('ytmusic-player-page');
    if (!page) return null;
    for (const shelf of page.querySelectorAll('ytmusic-description-shelf-renderer')) {
      const desc = shelf.querySelector('yt-formatted-string.description');
      if (desc && desc.textContent.includes('\n')) return shelf;
    }
    return null;
  },

  removeNativeContainer() {
    for (const c of this.nativeContainers || []) c.el.remove();
    this.nativeContainers = null;
    this.nativeShelf = null;
  },

  restoreNativePlain() {
    const page = document.querySelector('ytmusic-player-page');
    if (!page) return;
    for (const shelf of page.querySelectorAll('ytmusic-description-shelf-renderer')) {
      for (const el of shelf.querySelectorAll('yt-formatted-string.description')) {
        el.style.display = '';
      }
    }
  },

  teardownNative() {
    this.removeNativeContainer();
    this.restoreNativePlain();
  },

  buildLine(line, index) {
    const el = document.createElement('div');
    el.className = 'mirlo-lyrics-line';
    el.textContent = line.text;
    el.style.animationDelay = `${Math.min(index, 24) * 22}ms`;
    el.dataset.time = String(line.timeInMs);
    return el;
  },

  onLineClick(event) {
    const line = event.target.closest?.('.mirlo-lyrics-line');
    if (line && event.currentTarget.contains(line)) this.seekTo(Number(line.dataset.time));
  },

  enhanceNativeShelf() {
    const shelf = this.findNativeShelf();
    if (!shelf) {
      if (this.nativeContainers) this.removeNativeContainer();
      return;
    }

    if (this.state !== 'ready' || !this.lines?.length) {
      // While lyrics resolve, keep the native plain blob hidden: it would
      // flash the previous track's text (or the wrong variant) until the
      // synced lines arrive. Plain-only / not-found states restore it.
      if (this.state === 'loading') {
        for (const el of shelf.querySelectorAll('yt-formatted-string.description')) {
          el.style.display = 'none';
        }
      }
      return;
    }

    const current =
      this.nativeShelf === shelf &&
      this.nativeContainers?.length &&
      this.nativeContainers.every((c) => c.el.isConnected);
    if (current) {
      // YT can swap the inner description nodes in place; make sure no
      // freshly rendered plain variant shows next to our lines.
      for (const el of shelf.querySelectorAll('yt-formatted-string.description')) {
        if (el.style.display !== 'none') el.style.display = 'none';
      }
      this.updateActive();
      return;
    }
    this.removeNativeContainer();

    // The shelf keeps several variants of the description (expandable,
    // non-expandable) in different wrappers and only one of them is shown;
    // which one varies. Inject a container into every wrapper instead of
    // guessing — the hidden wrappers' copies stay invisible.
    const descriptions = Array.from(shelf.querySelectorAll('yt-formatted-string.description'));
    if (!descriptions.length) return;
    const computed = getComputedStyle(descriptions[0]);

    this.nativeContainers = [];
    const seenParents = new Set();
    for (const desc of descriptions) {
      desc.style.display = 'none';
      const parent = desc.parentElement;
      if (!parent || seenParents.has(parent)) continue;
      seenParents.add(parent);

      const container = document.createElement('div');
      container.className = 'mirlo-native-lyrics';
      container.style.cssText =
        'white-space:pre-wrap;padding:0 0 12px;' +
        `font-size:${this.config.fontSize}px;font-family:${computed.fontFamily};line-height:1.6;`;
      container.addEventListener('click', this.onLineClick);
      container.addEventListener('mouseenter', () => (this.hoverLock = true));
      container.addEventListener('mouseleave', () => (this.hoverLock = false));

      const lines = [];
      this.lines.forEach((line, i) => {
        const lineEl = this.buildLine(line, i);
        container.appendChild(lineEl);
        lines.push(lineEl);
      });
      parent.insertBefore(container, desc);
      this.nativeContainers.push({ el: container, lines });
    }

    this.nativeShelf = shelf;
    this.activeIndex = -1;
    this.updateActive();
  },

  attachNativeObserver() {
    if (this.nativeObserver || this.idle) return;
    const target = document.querySelector('ytmusic-player-page') || document.body;
    let scheduled = false;
    this.nativeObserver = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        if (!this.idle && this.api) this.enhanceNativeShelf();
      }, 120);
    });
    this.nativeObserver.observe(target, { childList: true, subtree: true });
  },

  // --- UI ----------------------------------------------------------------
  label(en, es) {
    return __MIRLO_PLUGINS__.language === 'es' ? es : en;
  },

  showTiming() {
    if (!this.offsetOutput) return;
    this.offsetOutput.textContent = `${this.offsetMs > 0 ? '+' : ''}${(this.offsetMs / 1000).toFixed(2)} s`;
    for (const control of this.offsetButtons) {
      control.disabled = this.state !== 'ready' || !this.lines?.length || !this.trackId ||
        this.savingOffset === this.requestToken || __MIRLO_PLUGINS__.isDiscreet();
    }
  },

  async adjustTiming(delta) {
    const id = this.trackId;
    const token = this.requestToken;
    if (this.savingOffset === token || !id || __MIRLO_PLUGINS__.isDiscreet()) return;
    const ms = delta === 0 ? 0 : Math.max(-30000, Math.min(30000, this.offsetMs + delta));
    this.savingOffset = token;
    this.timingRevision++;
    this.showTiming();
    try {
      const saved = await __MIRLO_PLUGINS__.lyricsTiming(id, ms);
      if (this.requestToken === token && this.trackId === id && this.canSearch()) {
        this.offsetMs = saved;
        this.updateActive();
      }
    } catch (_) {
      if (this.requestToken === token && this.trackId === id) document.querySelector('ytmusic-app')?.toastService?.show(
        this.label('Could not save lyric timing.', 'No se pudo guardar el ajuste de la letra.'));
    } finally {
      if (this.savingOffset === token) this.savingOffset = null;
      this.showTiming();
    }
  },

  // Keep only pairs of IDs in the player profile. Never persist file contents.
  choice(value) {
    if (!this.trackId || __MIRLO_PLUGINS__.isDiscreet()) return null;
    const key = 'mirlo.lyrics.choices.v1';
    try {
      let entries = [];
      try {
        const data = JSON.parse(localStorage.getItem(key));
        if (Array.isArray(data)) entries = data.slice(-256).filter(pair =>
          Array.isArray(pair) && typeof pair[0] === 'string' && pair[0].length <= 128 &&
          Number.isSafeInteger(pair[1]) && pair[1] > 0);
      } catch (_) { /* An unavailable store still permits a temporary selection. */ }
      const choices = new Map(entries);
      if (value === undefined) return choices.get(this.trackId);
      choices.delete(this.trackId);
      if (Number.isSafeInteger(value) && value > 0) choices.set(this.trackId, value);
      localStorage.setItem(key, JSON.stringify([...choices].slice(-256)));
      return true;
    } catch (_) { return null; }
  },

  currentTrack() {
    return this.api?.getVideoData?.()?.video_id || this.api?.getPlayerResponse?.()?.videoDetails?.videoId;
  },

  resetPicker() {
    this.selectionRevision++;
    if (!this.picker) return;
    this.picker.hidden = true;
    this.picker.textContent = '';
    this.searchButton.setAttribute('aria-expanded', 'false');
    this.notice.textContent = '';
  },

  canApply(revision, id) {
    return revision === this.selectionRevision && id && id === this.currentTrack() &&
      !this.idle && this.panel?.style.display === 'flex';
  },

  applyLyrics(result, source) {
    this.requestToken++;
    this.resetPicker();
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.teardownNative();
    this.state = 'ready';
    this.source = source;
    this.lines = result.lines;
    this.plainLyrics = result.lyrics;
    this.activeIndex = -1;
    this.renderBody();
    if (this.lines?.length) this.enhanceNativeShelf();
  },

  async importLyrics(file, id, revision) {
    if (!file || !this.canApply(revision, id)) return;
    try {
      if (!/\.(txt|lrc)$/i.test(file.name) || file.size > 262144) throw Error();
      const text = await file.text();
      if (!this.canApply(revision, id)) return;
      if (!text.trim() || text.includes('\0')) throw Error();
      const result = /\.lrc$/i.test(file.name) ? this.decodeMatch({syncedLyrics:text}) : {lyrics:text};
      if (!result) throw Error();
      this.applyLyrics(result, 'file');
    } catch (_) {
      if (this.canApply(revision, id)) this.notice.textContent = this.label(
        'Use a valid UTF-8 .lrc or .txt file up to 256 KiB.',
        'Usa un archivo .lrc o .txt válido en UTF-8 de hasta 256 KiB.');
    }
  },

  makeButton(text, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.addEventListener('click', action);
    return button;
  },

  openPicker() {
    if (!this.picker.hidden) return this.resetPicker();
    if (!this.canSearch() || !this.trackId || this.trackId !== this.currentTrack()) return;
    this.resetPicker();
    this.picker.hidden = false;
    this.searchButton.setAttribute('aria-expanded', 'true');
    this.picker.scrollTop = 0;
    const details = this.api.getPlayerResponse()?.videoDetails;
    const field = (label, value) => {
      const input = document.createElement('input');
      input.placeholder = label;
      input.setAttribute('aria-label', label);
      input.maxLength = 200;
      input.value = (value || '').slice(0, 200);
      this.picker.appendChild(input);
      return input;
    };
    const title = field(this.label('Title', 'Título'), details?.title);
    const artist = field(this.label('Artist (optional)', 'Artista (opcional)'), details?.author);
    const results = document.createElement('div');
    const search = () => this.manualSearch(title.value.trim(), artist.value.trim(), results);
    for (const input of [title, artist]) input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        search();
      } else if (event.key === 'Escape') {
        this.resetPicker();
        this.searchButton.focus();
      }
    });
    this.picker.append(this.makeButton(this.label('Search LRCLib', 'Buscar en LRCLib'), search), results);
    title.focus();
    title.select();
  },

  async manualSearch(title, artist, results) {
    const id = this.trackId;
    const revision = ++this.selectionRevision;
    if (!this.canApply(revision, id) || !this.canSearch()) return;
    results.textContent = '';
    if (!title) {
      this.notice.textContent = this.label('Enter a title.', 'Escribe un título.');
      return;
    }
    this.notice.textContent = this.label('Searching…', 'Buscando…');
    const params = new URLSearchParams({track_name:title});
    if (artist) params.set('artist_name', artist);
    try {
      const matches = await this.cachedSearch(params);
      if (!this.canApply(revision, id) || !this.canSearch()) return;
      // Button handlers retain their match until the chooser closes.
      let remaining = this.maxCachedChars;
      for (const item of matches.slice(0, 100)) {
        if (!item.id || item.instrumental || !(item.syncedLyrics || item.plainLyrics)) continue;
        const size = item.trackName.length + item.artistName.length + item.albumName.length +
          (item.syncedLyrics?.length || 0) + (item.plainLyrics?.length || 0);
        if (size > remaining) continue;
        remaining -= size;
        const time = Math.round(item.duration);
        const duration = Number.isFinite(time) ? Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0') : '';
        const type = item.syncedLyrics ? this.label('Synced', 'Sincronizada') : this.label('Plain', 'Texto');
        const label = [item.trackName, item.artistName, item.albumName, duration, type, '#' + item.id].filter(Boolean).join(' · ');
        results.appendChild(this.makeButton(label, () => {
          if (!this.canApply(revision, id) || !this.canSearch()) return;
          let result;
          try { result = this.decodeMatch(item); } catch (_) { /* Too many lines. */ }
          if (!result) {
            this.notice.textContent = this.label('Invalid lyrics.', 'Letra no válida.');
            return;
          }
          this.applyLyrics(result, 'manual');
          if (!this.choice(item.id)) this.notice.textContent = this.label('Selection not saved.', 'Selección sin guardar.');
          this.searchButton.focus();
        }));
      }
      this.notice.textContent = results.childElementCount ? this.label('Choose a version.', 'Elige una versión.') :
        this.label('No matches.', 'Sin coincidencias.');
    } catch (_) {
      if (this.canApply(revision, id)) this.notice.textContent = this.label('Search failed.', 'Error de búsqueda.');
    }
  },

  setWide(wide) {
    if (!this.wideButton) return;
    this.panel.classList.toggle('mirlo-lyrics-wide', wide);
    this.hoverLock = false;
    this.wideButton.setAttribute('aria-pressed', String(wide));
    this.wideButton.textContent = wide ? this.label('Exit', 'Salir') : this.label('Full screen', 'Pantalla completa');
    if (!wide && document.fullscreenElement === this.panel) document.exitFullscreen().catch(() => {});
    this.lineElements?.[this.activeIndex]?.scrollIntoView({block:'center'});
  },

  buildSources(panel) {
    const bar = document.createElement('div');
    bar.className = 'mirlo-lyrics-controls';
    this.searchButton = this.makeButton(this.label('Search', 'Buscar'), this.openPicker);
    this.searchButton.setAttribute('aria-expanded', 'false');
    this.fileButton = this.makeButton(this.label('Import', 'Importar'), () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.lrc,.txt';
      this.resetPicker();
      const revision = this.selectionRevision;
      const id = this.currentTrack();
      input.addEventListener('change', () => this.importLyrics(input.files[0], id, revision), {once:true});
      input.click();
    });
    this.autoButton = this.makeButton(this.label('Automatic', 'Automática'), () => {
      this.resetPicker();
      this.source = null;
      if (this.canSearch() && this.trackId === this.currentTrack()) {
        const cleared = this.choice(null);
        this.fetchLyrics(true);
        if (!cleared) this.notice.textContent = this.label('Reset not saved.', 'Cambio sin guardar.');
      } else this.suspendLookups();
    });
    bar.append(this.searchButton, this.fileButton, this.autoButton);
    this.notice = document.createElement('div');
    this.notice.setAttribute('role', 'status');
    this.notice.style.cssText = 'text-align:center;color:#ccc;';
    this.picker = document.createElement('div');
    this.picker.id = 'mirlo-lyrics-picker';
    this.picker.hidden = true;
    panel.append(bar, this.notice, this.picker);
  },

  buildPanel() {
    const panel = document.createElement('div');
    panel.id = 'mirlo-lyrics-panel';
    panel.style.cssText =
      'position:fixed;top:64px;right:12px;bottom:96px;width:360px;z-index:9998;' +
      'display:none;flex-direction:column;background:rgba(18,18,18,.94);color:#e8e8e8;' +
      'border:1px solid #303030;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5);' +
      'font:14px/1.6 "Segoe UI",system-ui,sans-serif;overflow:hidden;';

    const header = document.createElement('div');
    header.style.cssText =
      'display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #303030;';

    const title = document.createElement('div');
    title.id = 'mirlo-lyrics-title';
    title.style.cssText = 'flex:1;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    title.textContent = this.label('Lyrics', 'Letra');

    const close = document.createElement('button');
    close.textContent = '×';
    close.title = this.label('Close lyrics', 'Cerrar letra');
    close.style.cssText =
      'background:none;border:none;color:#9aa0a6;font-size:20px;cursor:pointer;line-height:1;';
    close.addEventListener('click', () => this.togglePanel(false));

    header.appendChild(title);
    this.wideButton = this.makeButton(this.label('Full screen', 'Pantalla completa'), () => {
      const wide = !panel.classList.contains('mirlo-lyrics-wide');
      this.setWide(wide);
      // WebViews can deny fullscreen. Keep the expanded window view in that case.
      if (wide) panel.requestFullscreen?.().catch(() => {});
    });
    this.wideButton.style.cssText = 'background:none;color:inherit;border:none;cursor:pointer;font:inherit;';
    this.onFullscreen = () => {
      if (document.fullscreenElement !== panel) this.setWide(false);
      else if (panel.style.display !== 'flex') document.exitFullscreen().catch(() => {});
    };
    this.onEscape = event => {
      if (event.key === 'Escape' && panel.classList.contains('mirlo-lyrics-wide')) {
        event.stopPropagation();
        this.setWide(false);
      }
    };
    document.addEventListener('fullscreenchange', this.onFullscreen);
    document.addEventListener('keydown', this.onEscape, true);
    header.append(this.wideButton, close);

    const body = document.createElement('div');
    body.id = 'mirlo-lyrics-body';
    body.addEventListener('click', this.onLineClick);
    body.style.cssText = 'flex:1;overflow-y:auto;padding:10px 14px;';
    body.addEventListener('mouseenter', () => (this.hoverLock = !panel.classList.contains('mirlo-lyrics-wide')));
    body.addEventListener('mouseleave', () => (this.hoverLock = false));

    panel.appendChild(header);
    this.buildSources(panel);
    const tools = document.createElement('div');
    tools.className = 'mirlo-lyrics-controls mirlo-lyrics-timing';
    this.offsetOutput = document.createElement('output');
    this.offsetOutput.setAttribute('aria-live', 'polite');
    this.offsetButtons = [];
    for (const [delta, label, hint] of [
      [-250, '−0.25', this.label('Show lyrics earlier', 'Adelantar la letra')],
      [250, '+0.25', this.label('Show lyrics later', 'Retrasar la letra')],
      [0, this.label('Reset', 'Restablecer'), this.label('Reset timing', 'Restablecer sincronización')],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = hint;
      button.setAttribute('aria-label', hint);
      button.textContent = label;
      button.addEventListener('click', () => this.adjustTiming(delta));
      this.offsetButtons.push(button);
      tools.appendChild(button);
      if (delta < 0) tools.appendChild(this.offsetOutput);
    }
    panel.appendChild(tools);
    body.style.fontSize = `${this.config.fontSize}px`;
    panel.appendChild(body);
    document.body.appendChild(panel);
    return panel;
  },

  buildButton() {
    // A plain button with our own styles: a bare `yt-icon-button` custom
    // element renders as a 300x300 unstyled block in YT Music.
    const button = document.createElement('button');
    button.id = 'mirlo-lyrics-button';
    button.className = 'mirlo-icon-button';
    button.type = 'button';
    button.title = this.label('Lyrics', 'Letra');
    button.setAttribute('aria-label', button.title);

    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('viewBox', '0 0 24 24');

    // Material "subject" glyph (lines of text)
    const path = document.createElementNS(svgNs, 'path');
    path.setAttribute('d', 'M14 17H4v2h10v-2zm6-8H4v2h16V9zM4 15h16v-2H4v2zM4 5v2h16V5H4z');
    svg.appendChild(path);
    button.appendChild(svg);

    button.addEventListener('click', () => this.togglePanel());
    return button;
  },

  togglePanel(force) {
    if (!this.panel) this.panel = this.buildPanel();
    const show = force !== undefined ? force : this.panel.style.display === 'none';
    this.panel.style.display = show ? 'flex' : 'none';
    if (show) {
      this.renderBody();
      if (this.state === 'idle') this.fetchLyrics();
    } else {
      this.resetPicker();
      this.setWide(false);
      this.releasePanelLines();
      if (this.config.onDemand) this.suspendLookups();
    }
  },

  releasePanelLines() {
    this.lineElements = null;
    this.hoverLock = false;
    const body = this.panel?.querySelector('#mirlo-lyrics-body');
    if (body) body.textContent = '';
  },

  setBody(message) {
    const body = this.panel?.querySelector('#mirlo-lyrics-body');
    if (!body) return;
    body.textContent = '';
    const messageEl = document.createElement('div');
    messageEl.style.cssText = 'color:#9aa0a6;padding:8px 0;';
    messageEl.textContent = message;
    body.appendChild(messageEl);
  },

  renderBody() {
    const body = this.panel?.querySelector('#mirlo-lyrics-body');
    if (!body) return;
    body.textContent = '';
    this.lineElements = [];
    this.showTiming();
    const discreet = __MIRLO_PLUGINS__.isDiscreet();
    if (this.searchButton) {
      this.searchButton.disabled = !this.canSearch() || !this.trackId;
      this.fileButton.disabled = this.idle || !this.currentTrack();
      this.autoButton.disabled = this.source !== 'file' && (!this.trackId || discreet || this.idle);
      this.fileButton.setAttribute('aria-pressed', String(this.source === 'file'));
      this.searchButton.setAttribute('aria-pressed', String(this.source === 'manual'));
      this.autoButton.setAttribute('aria-pressed', String(!this.source && !discreet));
      this.panel.querySelector('#mirlo-lyrics-title').textContent =
        this.api?.getVideoData?.()?.title || this.api?.getPlayerResponse?.()?.videoDetails?.title || this.label('Lyrics', 'Letra');
    }
    if (discreet && this.source !== 'file') {
      this.setBody(this.label('Lyrics lookup paused for this discreet session.', 'Consultas de letras en pausa durante la sesión discreta.'));
      return;
    }
    if (this.state === 'loading') {
      this.setBody(this.label('Searching lyrics…', 'Buscando letra…'));
      return;
    }
    if (this.state === 'notfound') {
      this.setBody(this.label('No lyrics found for this track.', 'No se encontró la letra de esta canción.'));
      return;
    }
    if (this.state === 'error') {
      this.setBody(this.label('Lyrics provider error (retry later).', 'Error al consultar la letra. Inténtalo más tarde.'));
      return;
    }

    if (this.lines?.length) {
      this.lines.forEach((line, i) => {
        const lineEl = this.buildLine(line, i);
        body.appendChild(lineEl);
        this.lineElements.push(lineEl);
      });
      for (const container of this.nativeContainers || []) {
        container.lines[this.activeIndex]?.classList.remove('mirlo-active');
      }
      this.activeIndex = -1;
      this.updateActive();
    } else if (this.plainLyrics) {
      const pre = document.createElement('pre');
      pre.style.cssText = 'white-space:pre-wrap;font:inherit;color:#c8c8c8;margin:0;';
      pre.textContent = this.plainLyrics;
      body.appendChild(pre);
    } else {
      this.setBody(this.label('No lyrics found for this track.', 'No se encontró la letra de esta canción.'));
    }
  },

  updateActive() {
    if (!this.lines?.length || (!this.lineElements?.length && !this.nativeContainers?.length)) return;
    const video = this.findVideo();
    if (!video) return;
    const timeMs = video.currentTime * 1000 - this.offsetMs;
    // The parser sorts by timestamp. Pick the last hit, including ties.
    let lo = 0, hi = this.lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.lines[mid].timeInMs <= timeMs) lo = mid + 1;
      else hi = mid;
    }
    const index = lo - 1;

    // Empty lines are spacers (the injected intro line, or blank lines in the
    // file): nothing is being sung, so nothing is highlighted.
    const active = this.lines[index]?.text ? index : -1;
    if (active === this.activeIndex) return;
    this.lineElements?.[this.activeIndex]?.classList.remove('mirlo-active');
    this.lineElements?.[active]?.classList.add('mirlo-active');
    for (const container of this.nativeContainers || []) {
      container.lines[this.activeIndex]?.classList.remove('mirlo-active');
      container.lines[active]?.classList.add('mirlo-active');
    }
    this.activeIndex = active;

    if (active < 0 || this.hoverLock) return;

    const panelEl = this.lineElements?.[active];
    if (panelEl && this.panel?.style.display === 'flex') {
      panelEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    for (const c of this.nativeContainers || []) {
      if (c.el.isConnected && c.el.getBoundingClientRect().width > 0) {
        c.lines[active]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  },

  mediaEventListener() {
    // play/pause/seeked fire when no timeupdate does (paused, or right after
    // a seek): without them the highlight only caught up on resume.
    this.updateActive();
  },

  timeUpdateListener() {
    const now = performance.now();
    if (now - this.lastTime < 120) return;
    this.lastTime = now;
    this.updateActive();
    // Cheap safety net: the native shelf can appear, or swap its visible
    // wrapper, without a childList mutation the observer would catch
    // (style-only toggles). enhanceNativeShelf() early-returns fast when
    // there is nothing to do.
    if (this.state === 'ready' && this.lines?.length && now - this.lastNativeCheck > 2000) {
      this.lastNativeCheck = now;
      this.enhanceNativeShelf();
    }
  },

  async videoDataChangeListener(event) {
    if (event.detail.name !== 'dataloaded') return;
    this.resetPicker();
    this.source = null;
    // A new track invalidates any in-flight fetch and switches the native
    // tab into its suppressed state right away (no stale/plain flash).
    this.requestToken++;
    this.staleRetries = 0;
    this.trackId = null;
    this.offsetMs = 0;
    if (!this.canSearch()) { this.suspendLookups(); return; }
    this.lines = this.plainLyrics = null;
    this.state = 'loading';
    this.removeNativeContainer();
    if (this.panel?.style.display === 'flex') this.renderBody();
    await this.fetchLyrics();
  },

  async fetchLyrics(forceAuto = false) {
    const api = this.api;
    if (!api || !this.canSearch()) return;
    const response = api.getPlayerResponse?.();
    const details = response?.videoDetails;
    const currentId = api.getVideoData?.()?.video_id;
    // The player response lags behind the source swap on quick
    // next/previous changes (and list picks): fetching then would store the
    // previous track's lyrics. Retry briefly instead of giving up.
    if (
      !details ||
      !details.title ||
      (currentId && details.videoId && details.videoId !== currentId)
    ) {
      if (this.staleRetries >= 8) {
        // The player never produced a usable response (ad break, or a source
        // swap we cannot follow). Giving up here while still in 'loading'
        // left the native text hidden and the panel stuck on "Searching…".
        this.state = 'notfound';
        this.restoreNativePlain();
        if (this.panel?.style.display === 'flex') this.renderBody();
        return;
      }
      this.staleRetries += 1;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.fetchLyrics();
      }, 400);
      return;
    }
    this.staleRetries = 0;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    const token = ++this.requestToken;
    this.source = null;
    this.trackId = currentId || details.videoId;
    this.offsetMs = 0;
    const revision = ++this.timingRevision;
    const timingTrack = this.trackId;
    if (timingTrack) __MIRLO_PLUGINS__.lyricsTiming(timingTrack).then(ms => {
      if (timingTrack !== this.trackId || revision !== this.timingRevision || !this.canSearch()) return;
      this.offsetMs = ms;
      this.showTiming();
      this.updateActive();
    }).catch(() => {});
    this.state = 'loading';
    this.lines = null;
    this.plainLyrics = null;
    this.removeNativeContainer();
    const titleEl = this.panel?.querySelector('#mirlo-lyrics-title');
    if (titleEl) titleEl.textContent = details.title || 'Lyrics';
    if (this.panel?.style.display === 'flex') this.renderBody();

    try {
      const saved = !forceAuto && this.choice();
      let result;
      if (saved) {
        try {
          const [match] = await this.cachedSearch(saved);
          if (match?.id === saved) result = this.decodeMatch(match);
        } catch (_) { /* Fall back to metadata when the saved version is unavailable. */ }
        if (token !== this.requestToken) return;
        if (result) this.source = 'manual';
      }
      result ||= await this.searchLrclib({
        title: details.title,
        artist: details.author,
        album: details.album,
        songDuration: details.lengthSeconds,
      });
      if (token !== this.requestToken) return; // a newer track won
      if (!result) {
        this.state = 'notfound';
      } else {
        this.state = 'ready';
        this.lines = result.lines;
        this.plainLyrics = result.lyrics;
      }
    } catch (err) {
      if (token !== this.requestToken) return;
      console.log('[mirlo:synced-lyrics] fetch failed:', err);
      this.state = 'error';
      // One delayed re-attempt while the same track is still playing.
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.fetchLyrics();
      }, 15000);
    }

    if (this.panel?.style.display === 'flex') this.renderBody();
    if (this.state === 'ready' && this.lines?.length) {
      this.enhanceNativeShelf();
    } else {
      // Plain-only / not found / error: give the native view its text back.
      this.restoreNativePlain();
    }
    // The track may be paused (or the lyrics arrived after the last
    // timeupdate): sync the highlight now instead of waiting for playback.
    this.updateActive();
    if (token === this.requestToken) this.prefetchNext(details.title);
  },

  // Warms the cache with the queue track that follows the current one; the
  // queue DOM carries title and byline ("Artist • Album • Year").
  prefetchNext(title) {
    if (this.config.onDemand || !this.canSearch()) return;
    const items = [...document.querySelectorAll('ytmusic-player-queue-item')];
    const songTitle = (item) => item.querySelector('.song-title')?.textContent?.trim();
    const index = items.findIndex((item) => songTitle(item) === title);
    const next = index >= 0 ? items[index + 1] : null;
    const nextTitle = next && songTitle(next);
    const nextArtist = next?.querySelector('.byline')?.textContent?.split('•')[0]?.trim();
    if (!nextTitle || !nextArtist) return;
    const query = new URLSearchParams({ artist_name: nextArtist, track_name: nextTitle });
    this.cachedSearch(query).catch(() => {});
  },

  suspendLookups() {
    this.resetPicker();
    this.source = null;
    this.requestToken++;
    this.clearSearches();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.staleRetries = 0;
    this.state = 'idle';
    this.lines = this.plainLyrics = this.trackId = null;
    this.activeIndex = -1;
    this.releasePanelLines();
    this.offsetMs = 0;
    this.teardownNative();
    if (this.panel?.style.display === 'flex') this.renderBody();
  },

  onIdleChange(idle) {
    this.idle = idle;
    if (idle) {
      this.nativeObserver?.disconnect();
      this.nativeObserver = null;
      this.suspendLookups();
    } else if (this.api) {
      this.attachNativeObserver();
      if (this.canSearch()) this.fetchLyrics();
    }
  },

  onDiscreetChange(enabled) {
    this.suspendLookups();
    if (!enabled && this.api) this.fetchLyrics();
  },

  async start(ctx) {
    this.idle = false;
    this.offsetMs = 0;
    this.selectionRevision = 0;
    this.ctx = ctx;
    this.config = await ctx.getConfig();
    this.state = 'idle';
    this.lineElements = null;
    this.nativeShelf = null;
    this.nativeContainers = null;
    this.staleRetries = 0;
  },

  async onPlayerApiReady(api) {
    this.api = api;

    this.button = this.buildButton();
    document.querySelector('#right-content')?.append(this.button);

    document.addEventListener('videodatachange', this.videoDataChangeListener);
    // `timeupdate`, `play`, `pause` and `seeked` do not bubble, but capture
    // listeners on document still see them from any <video> descendant —
    // YouTube Music replaces the player/video element during navigation, and
    // a listener bound to the old element silently stopped the sync. The
    // non-timeupdate events cover the paused/seek cases, where no timeupdate
    // fires at all.
    this.subscriptions = ['timeupdate', 'play', 'pause', 'seeked', 'loadedmetadata'].map(type =>
      __MIRLO_PLUGINS__.onVideoEvent(type, type === 'timeupdate' ? this.timeUpdateListener : this.mediaEventListener));
    this.attachNativeObserver();
    await this.fetchLyrics();
  },

  onConfigChange(newConfig) {
    this.config = newConfig;
  },

  stop() {
    this.resetPicker();
    this.setWide(false);
    document.removeEventListener('fullscreenchange', this.onFullscreen);
    document.removeEventListener('keydown', this.onEscape, true);
    this.wideButton = this.searchButton = this.autoButton = this.fileButton = null;
    this.picker = this.notice = this.offsetButtons = this.offsetOutput = null;
    document.removeEventListener('videodatachange', this.videoDataChangeListener);
    this.clearSearches();
    this.trackId = null;
    this.api = null;
    for (const off of this.subscriptions || []) off();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.nativeObserver?.disconnect();
    this.nativeObserver = null;
    this.teardownNative();
    this.button?.remove();
    this.button = null;
    this.panel?.remove();
    this.panel = null;
    this.lines = this.plainLyrics = this.lineElements = null;
    this.requestToken++;
  },
});
