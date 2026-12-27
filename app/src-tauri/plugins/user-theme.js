/*
 * Mirlo plugin: user-theme
 *
 * Original to Mirlo (not a pear-desktop port). Applies a preset palette and/or
 * user CSS through the CSS variables YouTube Music already defines; it injects
 * no markup and fetches nothing.
 *
 * Deviations/limits:
 *   - the light preset overrides common dark surfaces, not every upstream widget;
 *   - custom CSS is appended after the palette so it wins on equal
 *     specificity;
 *   - `@import` and remote `url()` are stripped before injection (best effort,
 *     not a CSS sanitizer: review themes you copy from elsewhere);
 *   - non-native palettes suppress the album color gradient.
 */

(() => {
  const PALETTES = {
    light: {
      bg: '#f5f6fa', s1: '#ffffff', s2: '#ebeef4', s3: '#e3e7ef',
      text: '#191f2b', muted: '#535e70',
    },
    dark: {
      bg: '#121316', s1: '#202228', s2: '#191b20', s3: '#101114',
      text: '#f4f5f7', muted: '#b3b7c0',
    },
    midnight: {
      bg: '#0b1220',
      s1: '#141c2e',
      s2: '#0f1626',
      s3: '#070c16',
      text: '#e8eefc',
      muted: 'rgba(232, 238, 252, 0.65)',
    },
    amoled: {
      bg: '#000000',
      s1: '#0a0a0a',
      s2: '#050505',
      s3: '#000000',
      text: '#f1f1f1',
      muted: 'rgba(241, 241, 241, 0.6)',
    },
    warm: {
      bg: '#17120e',
      s1: '#221a14',
      s2: '#1b140f',
      s3: '#100c09',
      text: '#f2e9df',
      muted: 'rgba(242, 233, 223, 0.65)',
    },
    forest: {
      bg: '#0a1410',
      s1: '#12201a',
      s2: '#0d1813',
      s3: '#060d0a',
      text: '#e6f2ec',
      muted: 'rgba(230, 242, 236, 0.65)',
    },
  };

  function stripRemoteRefs(css) {
    return String(css || '')
      .replace(/@import[^;{}]*;?/gi, '')
      .replace(/url\(\s*(['"]?)(?:https?:)?\/\/[^)]*\)/gi, 'none');
  }

  // Variables `album-color-theme` writes inline with !important; inline rules
  // beat any stylesheet, so a flat preset has to remove them outright.
  const ALBUM_VARS = [
    '--dark-theme-background-color',
    '--ytmusic-background',
    '--ytmusic-album-color',
    '--ytmusic-album-color-dark',
    '--ytmusic-album-color-ratio',
  ];

  function clearAlbumInline() {
    const root = document.documentElement;
    if (root) {
      for (const prop of [...root.style]) {
        if (prop.startsWith('--yt-spec-') || prop.startsWith('--ytmusic-color-')) {
          root.style.removeProperty(prop);
        } else if (ALBUM_VARS.includes(prop)) {
          root.style.removeProperty(prop);
        }
      }
    }
    // Initialization scripts run before <body> exists.
    document.body?.style.removeProperty('background');
  }

  function presetCss(name) {
    const p = Object.hasOwn(PALETTES, name) && PALETTES[name];
    if (!p) return '';
    const vars = {
      '--ytmusic-background': p.bg,
      '--dark-theme-background-color': p.s1,
      '--ytmusic-color-black1': p.s1,
      '--ytmusic-color-black2': p.s2,
      '--ytmusic-color-black3': p.s3,
      '--ytmusic-color-black4': p.s3,
      '--ytmusic-color-blackpure': p.s3,
      '--yt-spec-base-background': p.bg,
      '--yt-spec-raised-background': p.s1,
      '--yt-spec-menu-background': p.s1,
      '--yt-spec-general-background-a': p.s2,
      '--yt-spec-general-background-b': p.bg,
      '--yt-spec-general-background-c': p.s3,
      '--yt-spec-black-1': p.s1,
      '--yt-spec-black-2': p.s2,
      '--yt-spec-black-3': p.s2,
      '--yt-spec-black-4': p.s3,
      '--yt-spec-black-pure': p.s3,
      '--yt-spec-text-primary': p.text,
      '--yt-spec-text-secondary': p.muted,
      '--yt-spec-text-disabled': p.muted,
    };
    if (name === 'light') Object.assign(vars, {
      '--ytmusic-color-white1': p.text, '--ytmusic-color-white2': p.muted,
      '--ytmusic-color-white3': p.muted, '--yt-spec-icon-active-other': p.text,
      '--yt-spec-icon-inactive': p.muted, '--ytmusic-nav-bar-background': p.s1,
    });
    const decls = Object.entries(vars)
      .map(([key, value]) => `  ${key}: ${value} !important;`)
      .join('\n');
    return `:root {\n${decls}\n}\n\nhtml, body {\n  background-color: ${p.bg} !important;\n}\n\n/* A flat preset drops YouTube Music's per-track hero gradient. */\nytmusic-fullbleed-thumbnail-renderer {\n  display: none !important;\n}\n`;
  }

  const hidden = {
    hideRecommendations: 'ytmusic-browse-response[page-type="MUSIC_PAGE_TYPE_HOME"] ytmusic-carousel-shelf-renderer, ytmusic-browse-response[page-type="MUSIC_PAGE_TYPE_HOME"] ytmusic-immersive-carousel-shelf-renderer',
    hidePromotions: 'ytmusic-mealbar-promo-renderer, ytmusic-statement-banner-renderer, ytmusic-promo-panel-renderer',
    hideExplore: 'ytmusic-guide-entry-renderer:has(a[href="/explore"]), ytmusic-pivot-bar-item-renderer:has(a[href="/explore"])',
    hideSamples: 'ytmusic-guide-entry-renderer:has(a[href="/samples"]), ytmusic-pivot-bar-item-renderer:has(a[href="/samples"])',
    hideCast: 'ytmusic-cast-button, ytmusic-nav-bar #cast-button, ytmusic-player-bar #cast-button',
    hideRatings: 'ytmusic-player-bar ytmusic-like-button-renderer, ytmusic-player-bar #like-button-renderer',
    hideRelated: 'ytmusic-player-page #tabs tp-yt-paper-tab:nth-of-type(3), ytmusic-player-page #tabs [tab-id="related"]',
    hideGuide: 'ytmusic-app-layout #guide-wrapper, ytmusic-app-layout #mini-guide, ytmusic-app-layout #mini-guide-background, ytmusic-nav-bar #guide-button',
  };

  function visualCss(c = {}) {
    const rules = [];
    const palette = Object.hasOwn(PALETTES, c.preset) && PALETTES[c.preset];
    const bars = 'ytmusic-player-bar, ytmusic-nav-bar';
    if (c.preset === 'light') {
      rules.push('html, body, ytmusic-app, ytmusic-player-page, ' + bars +
        ' { color: #191f2b !important; color-scheme: light; }');
    }
    if (c.useAccent === true && typeof c.accent === 'string' && /^#[0-9a-f]{6}$/i.test(c.accent)) {
      rules.push(`:root, ytmusic-player-bar, #progress-bar {
        --ytmusic-color-red1: ${c.accent} !important;
        --yt-spec-call-to-action: ${c.accent} !important;
        --paper-slider-active-color: ${c.accent} !important;
        --paper-slider-knob-color: ${c.accent} !important;
      }
      ytmusic-player-bar #progress-bar #progressContainer #primaryProgress { background: ${c.accent} !important; }
      .mirlo-lyrics-line.mirlo-active { color: ${c.accent} !important; border-color: ${c.accent} !important; }`);
    }
    const valid = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
    if (valid(c.radius, 0, 32)) rules.push(`
      ytmusic-thumbnail-renderer, ytmusic-thumbnail-renderer img, ytmusic-player-bar .image,
      ytmusic-two-row-item-renderer .image-wrapper, #mirlo-lyrics-panel:not(.mirlo-lyrics-wide) {
        border-radius: ${c.radius}px !important; overflow: hidden;
      }`);
    if (valid(c.transparency, 1, 80)) rules.push(`${bars} {
      background: color-mix(in srgb, var(--yt-spec-raised-background, ${palette?.s1 || '#212121'}) ${100 - c.transparency}%, transparent) !important;
    }`);
    if (valid(c.blur, 1, 24)) rules.push(`${bars} {
      -webkit-backdrop-filter: blur(${c.blur}px) !important;
      backdrop-filter: blur(${c.blur}px) !important;
    }`);
    if (valid(c.textScale, 80, 130) && c.textScale % 5 === 0 && c.textScale !== 100) {
      rules.push(`html { font-size: ${c.textScale / 10}px !important; }`);
    }
    if (['compact', 'spacious'].includes(c.density)) {
      const small = c.density === 'compact';
      rules.push(`ytmusic-responsive-list-item-renderer, ytmusic-player-queue-item {
        min-height: ${small ? 44 : 72}px !important; height: auto !important;
        padding-block: ${small ? 0 : 8}px !important;
      }
      ytmusic-section-list-renderer > #contents > * { margin-bottom: ${small ? 8 : 32}px !important; }`);
    }
    for (const [key, selector] of Object.entries(hidden)) {
      if (c[key] === true) rules.push(selector + ' { display: none !important; }');
    }
    if (c.hideGuide === true) rules.push('ytmusic-app-layout { --ytmusic-guide-width: 0px !important; --ytmusic-mini-guide-width: 0px !important; }');
    return rules.join('\n');
  }

  let sheet = null;

  function applyTheme(config) {
    const preset = presetCss(config && config.preset);
    const custom = stripRemoteRefs(config && config.customCss);
    const flat = !!preset;
    window.__MIRLO_FLAT_THEME__ = flat;
    if (flat) clearAlbumInline();
    const css = [preset, visualCss(config), custom].filter(Boolean).join('\n');
    if (!sheet) sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
  }

  // Apply as soon as the host permits registration. In recovery mode the
  // host skips this module altogether. start() refreshes the configuration.
  const boot = typeof window !== 'undefined' ? window.__MIRLO_BOOT__ : null;
  if (boot && boot.config && boot.config.plugins) {
    const raw = boot.config.plugins['user-theme'] || {};
    if (raw.enabled !== false) applyTheme(raw);
  }

  __MIRLO_PLUGINS__.register('user-theme', {
    // Mirlo default: enabled, but the default palette is a no-op.
    defaults: {
      enabled: true,
      preset: 'native',
      useAccent: false,
      accent: '#f5a524',
      radius: -1,
      transparency: 0,
      blur: 0,
      textScale: 100,
      density: 'standard',
      hideRecommendations: false,
      hidePromotions: false,
      hideExplore: false,
      hideSamples: false,
      hideCast: false,
      hideRatings: false,
      hideRelated: false,
      hideGuide: false,
      customCss: '',
    },

    async start(ctx) {
      this.config = await ctx.getConfig();
      applyTheme(this.config);
    },

    onConfigChange(config) {
      this.config = config;
      applyTheme(config);
    },

    stop() {
      window.__MIRLO_FLAT_THEME__ = false;
      if (!sheet) return;
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      sheet.replaceSync('');
      sheet = null;
    },

    // Exposed for the Node test harness.
    stripRemoteRefs,
  });
})();
