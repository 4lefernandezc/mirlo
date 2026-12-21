/*
 * Mirlo plugin: sponsorblock
 *
 * Ported from pear-desktop v3.11.0 (MIT, © 2021-2024 th-ch and pear-devs):
 *   src/plugins/sponsorblock/ (index.ts + segments.ts)
 * Adapted to the Mirlo plugin host. Deviations:
 *   - the segment fetch runs in the page (renderer) instead of the Electron
 *     main process; the SponsorBlock API sends `Access-Control-Allow-Origin: *`,
 *     so a plain `fetch` works. It is a third-party network call made only
 *     while this plugin is enabled (`apiURL` is configurable);
 *   - the video id comes from the player API on the bridge's
 *     `videodatachange` (dataloaded) compatibility event.
 */
__MIRLO_PLUGINS__.register('sponsorblock', {
  defaults: {
    enabled: false,
    apiURL: 'https://sponsor.ajay.app',
    categories: [
      'sponsor',
      'intro',
      'outro',
      'interaction',
      'selfpromo',
      'music_offtopic',
    ],
  },

  api: null,
  config: null,
  currentSegments: [],
  trackId: null,
  request: null,

  // Segments are an array [ [start, end], … ] (upstream segments.ts)
  sortSegments(segments) {
    segments.sort((segment1, segment2) =>
      segment1[0] === segment2[0] ? segment1[1] - segment2[1] : segment1[0] - segment2[0]
    );

    const compiledSegments = [];
    let currentSegment;

    for (const segment of segments) {
      if (!currentSegment) {
        currentSegment = segment;
        continue;
      }

      if (currentSegment[1] < segment[0]) {
        compiledSegments.push(currentSegment);
        currentSegment = segment;
        continue;
      }

      currentSegment[1] = Math.max(currentSegment[1], segment[1]);
    }

    if (currentSegment) {
      compiledSegments.push(currentSegment);
    }

    return compiledSegments;
  },

  async fetchSegments(videoId, signal) {
    const { apiURL, categories } = this.config;
    const sponsorBlockURL = `${apiURL}/api/skipSegments?videoID=${videoId}&categories=${JSON.stringify(
      categories
    )}`;
    try {
      const resp = await fetch(sponsorBlockURL, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
        redirect: 'follow',
        signal,
      });
      if (resp.status !== 200) {
        return [];
      }

      const segments = await resp.json();
      return this.sortSegments(segments.map((submission) => submission.segment));
    } catch (error) {
      if (!signal.aborted) console.log('[mirlo:sponsorblock] request failed:', error);
      return [];
    }
  },

  async videoDataChangeListener(event) {
    if (event.detail.name !== 'dataloaded') return;
    this.resetSegments();
    if (__MIRLO_PLUGINS__.isDiscreet()) return;
    const videoId = this.api?.getVideoData?.()?.video_id;
    if (!videoId) return;
    const request = new AbortController();
    this.request = request;
    const segments = await this.fetchSegments(videoId, request.signal);
    // A late response is stale even if the user went from A to B back to A.
    if (this.request !== request || this.api?.getVideoData?.()?.video_id !== videoId) return;
    this.trackId = videoId;
    this.currentSegments = segments;
  },

  timeUpdateListener(e) {
    if (__MIRLO_PLUGINS__.isDiscreet()) return;
    if (this.trackId && this.trackId === this.api?.getVideoData?.()?.video_id) {
      const target = e.target;

      for (const segment of this.currentSegments) {
        if (target.currentTime >= segment[0] && target.currentTime < segment[1]) {
          target.currentTime = segment[1];
          console.log('[mirlo:sponsorblock] skipping segment', segment);
        }
      }
    }
  },

  resetSegments() {
    this.request?.abort();
    this.request = null;
    this.trackId = null;
    this.currentSegments = [];
  },

  async start(ctx) {
    this.ctx = ctx;
    this.config = await ctx.getConfig();
  },

  onPlayerApiReady(api) {
    this.api = api;

    document.addEventListener('videodatachange', this.videoDataChangeListener);
    this.offTime = __MIRLO_PLUGINS__.onVideoEvent('timeupdate', this.timeUpdateListener);
    this.offEmptied = __MIRLO_PLUGINS__.onVideoEvent('emptied', this.resetSegments);
  },

  onConfigChange(newConfig) {
    this.config = newConfig;
  },

  onDiscreetChange(enabled) {
    this.resetSegments();
    if (!enabled && this.api) this.videoDataChangeListener({ detail: { name: 'dataloaded' } });
  },

  stop() {
    document.removeEventListener('videodatachange', this.videoDataChangeListener);

    this.offTime?.();
    this.offEmptied?.();
    this.resetSegments();
    this.api = null;
  },
});
