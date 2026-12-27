// Settings runs on a separate origin. Preview only typed controls, never player CSS.
window.renderMirloTheme = function ({node, t, options, plugin, renderOption, save, status, refreshers, jump, album}) {
  const visual = plugin.options.filter(o => !o.path[0].startsWith('hide') && o.path[0] !== 'customCss');
  const preview = node('div', undefined, 'theme-preview wide');
  preview.id = 'theme-preview';
  preview.setAttribute('role', 'img');
  preview.setAttribute('aria-label', t('Theme preview'));
  const bar = node('div', undefined, 'theme-bar');
  const caption = node('div');
  caption.append(node('small', t('Now playing')), node('strong', 'Mirlo'), node('div', undefined, 'theme-track'));
  bar.append(node('div', '♫', 'theme-cover'), caption, node('span', 'Ⅱ'));
  preview.appendChild(bar);
  options.appendChild(preview);
  const fields = new Map();
  for (const option of visual) {
    const field = renderOption(plugin, option);
    options.appendChild(field);
    const control = field.querySelector('[data-path="' + option.path[0] + '"]');
    fields.set(option.path[0], control);
    control.addEventListener('input', draw);
    control.addEventListener('change', draw);
  }

  const palettes = {
    native:['#030303','#212121','#fff'], light:['#f5f6fa','#ffffff','#191f2b'],
    dark:['#121316','#202228','#f4f5f7'], midnight:['#0b1220','#141c2e','#e8eefc'],
    amoled:['#000000','#0a0a0a','#f1f1f1'], warm:['#17120e','#221a14','#f2e9df'],
    forest:['#0a1410','#12201a','#e6f2ec'],
  };
  function values() {
    return Object.fromEntries(visual.map(o => {
      const input = fields.get(o.path[0]);
      return [o.path[0], o.type === 'boolean' ? input.checked :
        o.type === 'number' ? Number(input.value) : input.value];
    }));
  }
  function valid(data) {
    if (!data || typeof data !== 'object' || Object.keys(data).length !== visual.length) return false;
    return visual.every(o => {
      const v = data[o.path[0]];
      if (o.type === 'number') return Number.isInteger(v) && v >= o.min && v <= o.max && (v-o.min)%o.step === 0;
      if (o.type === 'select') return o.choices.includes(v);
      if (o.type === 'boolean') return typeof v === 'boolean';
      return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
    });
  }
  function draw() {
    const c = values();
    if (!valid(c)) return;
    const [bg, surface, text] = palettes[c.preset];
    const space = c.density === 'compact' ? 6 : c.density === 'spacious' ? 20 : 12;
    const dynamic = c.preset === 'native' && album()?.enabled;
    const base = dynamic ? 'color-mix(in srgb, #345287 ' + (Number(album().ratio ?? 0.5)*100) + '%, ' + bg + ')' : bg;
    preview.setAttribute('style', [
      '--base:' + base, '--ink:' + text, '--tint:' + (c.useAccent ? c.accent : '#ff334c'),
      '--surface:color-mix(in srgb, ' + surface + ' ' + (100-c.transparency) + '%, transparent)',
      '--corners:' + (c.radius < 0 ? 6 : c.radius) + 'px', '--space:' + space + 'px',
      '--blur:' + c.blur + 'px', 'font-size:' + c.textScale + '%',
    ].join(';'));
  }
  refreshers.push(draw);
  draw();

  function button(id, label, action) {
    const b = node('button', t(label));
    b.type = 'button';
    b.id = id;
    b.addEventListener('click', action);
    return b;
  }
  const links = node('div', undefined, 'actions wide');
  links.append(button('theme-album', 'Album colors', () => jump('album-color-theme')),
    button('theme-video', 'Video preferences', () => jump('video-toggle')));
  options.append(node('small', t('Preview excludes custom CSS.') + ' ' +
    t('Use the native palette for album colors. Video preferences are in Video toggle.'), 'wide'), links);

  const exchange = node('details', undefined, 'wide theme-exchange');
  const box = node('textarea');
  box.id = 'theme-json';
  box.maxLength = 4096;
  box.spellcheck = false;
  box.setAttribute('aria-label', t('Theme exchange'));
  const actions = node('div', undefined, 'actions');
  const invalid = () => status(t('Invalid theme. Check the JSON and its values.'), true);
  const write = button('theme-export', 'Export JSON', () => {
    const theme = values();
    if (!valid(theme)) return invalid();
    box.value = JSON.stringify({format:'mirlo-theme-1', theme}, null, 2);
    box.focus();
    box.select();
  });
  const read = button('theme-import', 'Import JSON', async () => {
    let data;
    try { data = JSON.parse(box.value); } catch (_) { return invalid(); }
    if (data?.format !== 'mirlo-theme-1' || Object.keys(data).length !== 2 || !valid(data.theme)) return invalid();
    read.disabled = true;
    try {
      await save({plugins:{'user-theme':data.theme}}, 'reload');
      refreshers.forEach(fn => fn());
    } catch (_) { /* save reports persistence errors. */ }
    finally { read.disabled = false; }
  });
  actions.append(write, read);
  exchange.append(node('summary', t('Theme exchange')),
    node('p', t('Copy the exported text or paste a theme to import. Custom CSS and interface cleanup are kept separate.'), 'desc'),
    box, actions);
  options.appendChild(exchange);
  options.appendChild(node('strong', t('Interface cleanup'), 'wide'));
  for (const option of plugin.options) {
    if (option.path[0].startsWith('hide') || option.path[0] === 'customCss') options.appendChild(renderOption(plugin, option));
  }
  return draw;
};
