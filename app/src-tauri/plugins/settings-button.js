/*
 * Mirlo plugin: settings-button
 *
 * Original to Mirlo. Adds a button to the top bar that opens the local
 * settings window through the reviewed `open_settings` command. It grants no
 * new page privilege: the page only asks the shell to show its own window.
 */
__MIRLO_PLUGINS__.register('settings-button', {
  // Mirlo default: enabled (this is the in-app entry point to Settings).
  defaults: { enabled: true },
  styles: [
    `
#mirlo-settings-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  margin: 0 4px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  opacity: 0.7;
  cursor: pointer;
}
#mirlo-settings-button:hover {
  background: rgba(128, 128, 128, 0.18);
  opacity: 1;
}
#mirlo-settings-button[data-guide] {
  opacity: 1;
  outline: 3px solid #ffbf52;
  outline-offset: 3px;
  box-shadow: 0 0 0 7px #181818, 0 0 26px #ffbf52aa;
}
#mirlo-guide-spot {
  position: fixed;
  z-index: 2147483645;
  pointer-events: none;
  box-sizing: border-box;
  box-shadow: 0 0 0 100vmax rgb(0 0 0 / 25%);
  border: 3px solid #ffbf52;
  border-radius: 100%;
}
#mirlo-first-guide {
  position: fixed;
  z-index: 2147483646;
  box-sizing: border-box;
  width: min(340px, calc(100vw - 24px));
  padding: 18px;
  background: #191c23;
  color: #fafafa;
  border: 1px solid #81725a;
  border-radius: 14px;
  font: 15px/1.5 system-ui, sans-serif;
  text-align: start;
  box-shadow: 0 10px 30px #0006;
}
#mirlo-first-guide::before {
  content: "";
  position: absolute;
  top: -7px;
  left: var(--tip);
  width: 12px;
  height: 12px;
  transform: rotate(45deg);
  background: inherit;
  border-top: inherit;
  border-left: inherit;
}
#mirlo-first-guide strong { font-weight: 650; font-size: 18px; }
#mirlo-first-guide p { margin: 6px 0 16px; }
#mirlo-first-guide div { display: flex; flex-wrap: wrap; gap: 8px; }
#mirlo-first-guide button {
  font: 600 14px system-ui, sans-serif;
  padding: 9px 12px; color: inherit; background: transparent;
  border: 1px solid #999; border-radius: 8px; cursor: pointer;
}
#mirlo-first-guide button:first-child { color:#19140c; background:#ffc05c; border-color:#ffc05c; }
#mirlo-first-guide button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
#mirlo-settings-button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
`,
  ],

  button: null,

  buildButton() {
    const svgNs = 'http://www.w3.org/2000/svg';
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'mirlo-settings-button';
    button.title = __MIRLO_PLUGINS__.language === 'es' ? 'Ajustes de Mirlo' : 'Mirlo settings';
    button.setAttribute('aria-label', button.title);

    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const lines = document.createElementNS(svgNs, 'path');
    lines.setAttribute('d', 'M4 7h8M18 7h2M4 17h2M12 17h8');
    svg.appendChild(lines);

    for (const [cx, cy] of [
      [15, 7],
      [9, 17],
    ]) {
      const knob = document.createElementNS(svgNs, 'circle');
      knob.setAttribute('cx', String(cx));
      knob.setAttribute('cy', String(cy));
      knob.setAttribute('r', '2.5');
      knob.setAttribute('fill', 'currentColor');
      knob.setAttribute('stroke', 'none');
      svg.appendChild(knob);
    }

    button.appendChild(svg);
    button.addEventListener('click', () => {
      // IPC lives behind the bridge API: `__TAURI_INTERNALS__` is not part of
      // the page surface (and is not always reachable from page scripts).
      const open = window.__mirlo?.openSettings;
      if (typeof open !== 'function') return;
      this.endGuide?.(false);
      Promise.resolve(open()).catch((err) =>
        console.error('[mirlo:settings-button] open_settings failed', err)
      );
    });
    return button;
  },

  guide() {
    if (!this.button?.isConnected) return false;
    if (this.endGuide) return true;
    const es = __MIRLO_PLUGINS__.language === 'es';
    const anchor = this.button;
    let card, spot, sizeObserver;
    const place = () => {
      spot.hidden = card.hidden = !anchor.isConnected;
      if (card.hidden) return;
      const rect = anchor.getBoundingClientRect();
      Object.assign(spot.style, {left: (rect.left - 6) + 'px', top: (rect.top - 6) + 'px',
        width: (rect.width + 12) + 'px', height: (rect.height + 12) + 'px'});
      const center = rect.left + rect.width / 2;
      const left = Math.max(12, Math.min(innerWidth - card.offsetWidth - 12, center - card.offsetWidth + 36));
      card.style.left = left + 'px';
      card.style.top = (rect.bottom + 18) + 'px';
      card.style.setProperty('--tip', Math.max(10, Math.min(card.offsetWidth - 24, center - left - 6)) + 'px');
    };
    const key = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.endGuide(true);
      }
    };
    const show = () => {
      // WebView2 can keep a hidden tray player rendering for audio.
      if (!this.endGuide || document.hidden || !document.hasFocus() || card || !anchor.isConnected) return;
      if (!anchor.getBoundingClientRect().width) {
        if (!sizeObserver && typeof ResizeObserver === 'function') {
          sizeObserver = new ResizeObserver(show);
          sizeObserver.observe(anchor);
        }
        return;
      }
      sizeObserver?.disconnect();
      const make = (tag, text) => {
        const n = document.createElement(tag);
        if (text) n.textContent = text;
        return n;
      };
      spot = make('div');
      spot.id = 'mirlo-guide-spot';
      spot.setAttribute('aria-hidden', 'true');
      document.body.appendChild(spot);
      card = make('aside');
      card.id = 'mirlo-first-guide';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-labelledby', 'mirlo-guide-title');
      card.setAttribute('aria-describedby', 'mirlo-guide-hint');
      const title = make('strong', es ? '¡Bienvenido a Mirlo!' : 'Welcome to Mirlo!');
      title.id = 'mirlo-guide-title';
      const hint = make('p', es ? 'Este botón abre los ajustes de Mirlo. Personaliza el reproductor, elige extensiones y descubre los atajos.' :
        'This button opens Mirlo settings. Customize your player, choose extensions and discover shortcuts.');
      hint.id = 'mirlo-guide-hint';
      const actions = make('div');
      const open = make('button', es ? 'Abrir configuración' : 'Open settings');
      const dismiss = make('button', es ? 'Entendido' : 'Got it');
      open.type = dismiss.type = 'button';
      dismiss.addEventListener('click', () => this.endGuide(true));
      open.addEventListener('click', () => {
        this.endGuide(false);
        window.__mirlo.openSettings(true).catch(() => anchor.focus());
      });
      actions.append(open, dismiss);
      card.append(title, hint, actions);
      anchor.setAttribute('data-guide', '');
      document.body.appendChild(card);
      place();
      window.addEventListener('resize', place);
      document.addEventListener('keydown', key, true);
      this.refreshGuide = place;
      open.focus({preventScroll:true});
      this.ctx.guideShown();
    };
    this.endGuide = restore => {
      sizeObserver?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('focus', show);
      window.removeEventListener('resize', show);
      document.removeEventListener('visibilitychange', show);
      this.refreshGuide = null;
      document.removeEventListener('keydown', key, true);
      anchor.removeAttribute('data-guide');
      spot?.remove();
      card?.remove();
      this.endGuide = null;
      if (restore) anchor.focus({preventScroll:true});
    };
    this.refreshGuide = show;
    window.addEventListener('resize', show);
    window.addEventListener('focus', show);
    document.addEventListener('visibilitychange', show);
    show();
    return true;
  },

  async start(ctx) {
    this.ctx = ctx;
    const right = await __MIRLO_PLUGINS__.waitForElement('#right-content', 20000);
    if (this.ctx !== ctx || this.button) return;
    if (!right) throw new Error('Settings host unavailable');
    this.button = this.buildButton();
    right.append(this.button);
    if (ctx.guidePending) this.guide();
  },

  stop() {
    this.ctx = null;
    this.endGuide?.(false);
    this.button?.remove();
    this.button = null;
  },
});
