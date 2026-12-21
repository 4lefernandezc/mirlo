/*
 * Mirlo plugin: equalizer
 *
 * Ported from pear-desktop v3.11.0 (MIT, © 2021-2024 th-ch and pear-devs):
 *   src/plugins/equalizer/index.ts + presets.ts
 * Adapted to the Mirlo plugin host (filters are applied through the host's
 * `ytmd:audio-can-play` audio provider). Upstream v3.11.0 ships a
 * config-based equalizer (custom `filters` + the `bass-booster` preset);
 * the sliders UI of older upstream versions is not part of v3.11.0.
 */
__MIRLO_PLUGINS__.register('equalizer', {
  defaults: {
    enabled: false,
    bands: [0, 0, 0, 0, 0],
    preamp: 0,
    bypass: false,
    profiles: [],
    filters: [],
    presets: { 'bass-booster': false },
  },
  audio: true,

  DEFAULT_PRESETS: ['bass-booster'],
  PRESET_CONFIGS: {
    'bass-booster': {
      type: 'lowshelf',
      frequency: 80,
      Q: 100,
      gain: 12.0,
    },
  },

  appliedFilters: [],

  async start(ctx) {
    this.ctx = ctx;
    const config = await ctx.getConfig();

    // Upstream listens for the (once) `ytmd:audio-can-play` event; the
    // Mirlo host may wire the audio graph before this plugin starts, so use
    // the race-free accessor instead (resolves as soon as the graph exists).
    const { audioSource, audioContext } = await window.__MIRLO_PLUGINS__.audio();
    if (this.ctx !== ctx) return;

    this.graph = { audioSource, audioContext };
    this.onConfigChange(this.pending ?? config);
    this.pending = null;
  },

  onConfigChange(config) {
    if (!this.graph) { this.pending = config; return; }
    this.disconnectFilters();
    if (config.bypass) return;
    const { audioSource, audioContext } = this.graph;
    const bands = [60, 230, 910, 3600, 14000].map((frequency, i) => ({
      type: 'peaking', frequency, Q: 1, gain: config.bands?.[i] ?? 0,
    })).filter(band => band.gain !== 0);
    const filtersToApply = (config.filters || []).concat(bands,
      this.DEFAULT_PRESETS.filter((preset) => config.presets?.[preset]).map(
        (preset) => this.PRESET_CONFIGS[preset]
      )
    );
    if (!filtersToApply.length && !config.preamp) return;
    // Prepare the entire chain before touching the dry path. A malformed
    // custom filter must leave the original audio connected.
    const filters = filtersToApply.map((filter) => {
      const biquadFilter = audioContext.createBiquadFilter();
      biquadFilter.type = filter.type;
      biquadFilter.frequency.value = filter.frequency; // filter frequency in Hz
      biquadFilter.Q.value = filter.Q;
      biquadFilter.gain.value = filter.gain; // filter gain in dB

      return biquadFilter;
    });
    if (config.preamp) {
      const preamp = audioContext.createGain();
      preamp.gain.value = 10 ** (config.preamp / 20);
      filters.unshift(preamp);
    }
    filters.forEach((node, i) => node.connect(filters[i + 1] || audioContext.destination));
    audioSource.connect(filters[0]);
    // Selectively remove the dry output, preserving the silence analyser.
    audioSource.disconnect(audioContext.destination);
    this.appliedFilters = filters;
  },

  disconnectFilters() {
    if (!this.appliedFilters.length) return;
    const { audioSource, audioContext } = this.graph;
    audioSource.disconnect(this.appliedFilters[0]);
    audioSource.connect(audioContext.destination);
    this.appliedFilters.forEach((filter) => filter.disconnect());
    this.appliedFilters = [];
  },

  stop() {
    this.ctx = null;
    this.pending = null;
    this.disconnectFilters();
    this.graph = null;
  },
});
