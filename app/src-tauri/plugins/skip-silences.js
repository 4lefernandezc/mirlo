/*
 * Mirlo plugin: skip-silences
 *
 * Ported from pear-desktop v3.11.0 (MIT, © 2021-2024 th-ch and pear-devs):
 *   src/plugins/skip-silences/index.ts + renderer.ts
 * Adapted to the Mirlo plugin host: `ytmd:audio-can-play` is dispatched by
 * the bridge's audio provider (declared with `audio: true`), which follows
 * upstream's renderer-core event shape `{ audioContext, audioSource }`.
 */
__MIRLO_PLUGINS__.register('skip-silences', {
  defaults: { enabled: false, onlySkipBeginning: false },
  audio: true,

  SMOOTHING: 0.1,
  THRESHOLD: -100, // DB (-100 = absolute silence, 0 = loudest)
  INTERVAL: 10, // ms while playing
  HISTORY: 10,

  config: null,
  analyser: null,
  isSilent: false,
  hasAudioStarted: false,
  speakingHistory: null,
  timer: null,
  subscriptions: [],

  getMaxVolume(analyser, fftBins) {
    let maxVolume = Number.NEGATIVE_INFINITY;
    analyser.getFloatFrequencyData(fftBins);

    for (let i = 4, ii = fftBins.length; i < ii; i++) {
      if (fftBins[i] > maxVolume && fftBins[i] < 0) {
        maxVolume = fftBins[i];
      }
    }

    return maxVolume;
  },

  skipSilence() {
    if (this.config.onlySkipBeginning && this.hasAudioStarted) {
      return;
    }

    const video = __MIRLO_PLUGINS__.activeVideo();
    if (this.isSilent && video && !video.paused && !video.ended && !video.muted && video.volume > 0) {
      video.currentTime += 0.2; // In s
    }
  },

  cancelAnalysis() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  },

  resetTrack() {
    this.cancelAnalysis();
    this.isSilent = false;
    this.hasAudioStarted = false;
    this.speakingHistory = Array(this.HISTORY).fill(0);
    this.scheduleAnalysis();
  },

  scheduleAnalysis() {
    if (this.config?.onlySkipBeginning && this.hasAudioStarted) return;
    const video = __MIRLO_PLUGINS__.activeVideo();
    if (!this.analyser || this.timer !== null || !video || video.paused || video.ended) return;
    this.timer = setTimeout(this.analyse, this.INTERVAL);
  },

  analyse() {
    this.timer = null;
    const video = __MIRLO_PLUGINS__.activeVideo();
    if (!this.analyser || !video || video.paused || video.ended) return;
    const currentVolume = this.getMaxVolume(this.analyser, this.fftBins);
    // A song can start with sound immediately, without an initial silent frame.
    if (currentVolume > this.THRESHOLD && (this.isSilent || !this.hasAudioStarted)) {
      if (this.speakingHistory.slice(-3).filter(Boolean).length >= 2) {
        this.isSilent = false;
        this.hasAudioStarted = true;
      }
    } else if (currentVolume < this.THRESHOLD && !this.isSilent &&
        !this.speakingHistory.some(Boolean) && !video.seeking && !video.muted && video.volume > 0) {
      this.isSilent = true;
      this.skipSilence();
    }
    this.speakingHistory.shift();
    this.speakingHistory.push(currentVolume > this.THRESHOLD);
    this.scheduleAnalysis();
  },

  setupAnalyser(audioContext, sourceNode) {
    // Use an audio analyser similar to Hark
    // https://github.com/otalk/hark/blob/master/hark.bundle.js
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = this.SMOOTHING;
    this.fftBins = new Float32Array(analyser.frequencyBinCount);

    sourceNode.connect(analyser);
    this.sourceNode = sourceNode;
    this.analyser = analyser;
    const { onVideoEvent } = __MIRLO_PLUGINS__;
    this.subscriptions = [
      onVideoEvent('play', this.scheduleAnalysis),
      onVideoEvent('seeked', this.skipSilence),
      onVideoEvent('pause', this.cancelAnalysis),
      onVideoEvent('ended', this.cancelAnalysis),
      onVideoEvent('emptied', this.cancelAnalysis),
      onVideoEvent('loadedmetadata', this.resetTrack),
    ];
    document.addEventListener('mirlo:video-changed', this.resetTrack);
    this.resetTrack();
  },

  async start(ctx) {
    this.ctx = ctx;
    const config = await ctx.getConfig();
    if (this.ctx !== ctx) return;
    this.config = config;

    // Upstream waits for `ytmd:audio-can-play`; the Mirlo host may wire the
    // audio graph before this plugin starts, so use the race-free accessor
    // (and ignore later re-announcements, which upstream would leak
    // analysers on).
    const { audioContext, audioSource } = await window.__MIRLO_PLUGINS__.audio();
    if (this.ctx === ctx) this.setupAnalyser(audioContext, audioSource);
  },

  stop() {
    this.ctx = null;
    this.cancelAnalysis();
    for (const unsubscribe of this.subscriptions) unsubscribe();
    this.subscriptions = [];
    document.removeEventListener('mirlo:video-changed', this.resetTrack);
    if (this.analyser) this.sourceNode.disconnect(this.analyser);
    this.analyser?.disconnect();
    this.analyser = null;
    this.sourceNode = null;
  },
});
