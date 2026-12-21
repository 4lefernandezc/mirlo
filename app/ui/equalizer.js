// The five graphic bands are additional to any existing custom JSON filters.
window.renderMirloEqualizer = ({ article, node, t, config, save, status, onRefresh }) => {
  const current = () => config().plugins.equalizer || {};
  const gains = () => current().bands ?? [0, 0, 0, 0, 0];
  const profiles = () => current().profiles || [];
  const panel = node('div', undefined, 'eq');
  const grid = node('div', undefined, 'eq-grid');
  const sliders = [];
  const action = (id, text, click) => {
    const b = node('button',t(text));
    b.id = 'eq-' + id;
    b.type = 'button';
    b.addEventListener('click',click);
    return b;
  };
  async function change(patch) {
    try {
      await save(() => ({plugins:{equalizer:patch()}}),'live');
      return true;
    } catch (_) { return false; }
    finally { refresh(); }
  }
  for (const [index,title] of ['60 Hz','230 Hz','910 Hz','3.6 kHz','14 kHz', t('Preamp')].entries()) {
    const label = node('label',undefined,'eq-band');
    const slider = node('input');
    slider.id = 'eq-band-' + index;
    slider.type = 'range';
    slider.min = -12;
    slider.max = 12;
    slider.step = 0.5;
    slider.setAttribute('aria-label',title + ' (dB)');
    const reading = node('output');
    const draw = () => {
      const value = Number(slider.value);
      reading.textContent = (value > 0 ? '+' : '') + value.toFixed(1) + ' dB';
      slider.setAttribute('aria-valuetext',reading.textContent);
    };
    slider.addEventListener('input',draw);
    slider.addEventListener('change',async () => {
      const value = Number(slider.value);
      slider.disabled = true;
      await change(() => index === 5 ? {preamp:value} : {bands:gains().map((v,i)=>i === index ? value : v)});
      slider.disabled = false;
      refresh();
    });
    sliders.push(() => {
      if (!slider.disabled) slider.value = index === 5 ? current().preamp ?? 0 : gains()[index];
      draw();
    });
    label.append(node('span',title),slider,reading);
    grid.appendChild(label);
  }
  const compare = action('compare','Original sound', () => change(() => ({bypass: !current().bypass})));
  const flat = action('flat','Flatten', () => change(() => ({
    bands:[0,0,0,0,0], preamp:0, bypass:false, presets:{'bass-booster':false},
  })));
  const actions = node('div',undefined,'actions');
  actions.append(compare, flat);
  const bank = node('div',undefined,'eq-bank');
  const choice = node('select');
  choice.id = 'eq-profiles';
  choice.setAttribute('aria-label',t('Local profiles'));
  const name = node('input');
  name.id = 'eq-name';
  name.type = 'text';
  name.maxLength = 40;
  name.placeholder = t('New profile name');
  name.setAttribute('aria-label',name.placeholder);
  const store = action('save','Save profile',async () => {
    const text = name.value.trim();
    if (!text || profiles().length >= 16 || profiles().some(p => p.name.toLowerCase() === text.toLowerCase())) {
      status(t('Choose a unique name. Up to 16 profiles are supported.'),true);
      return;
    }
    store.disabled = true;
    if (await change(() => ({profiles:[...profiles(),{name:text,bands:gains(),preamp:current().preamp ?? 0,
      bass:!!current().presets?.['bass-booster']}]}))) {
      name.value = '';
      choice.value = text;
      updateButtons();
    }
    store.disabled = false;
  });
  const apply = action('apply','Apply',() => {
    const p=profiles().find(p=>p.name===choice.value);
    if (p) return change(() => ({bands:p.bands,preamp:p.preamp,presets:{'bass-booster':p.bass},bypass:false}));
  });
  const remove = action('remove','Remove',() => {
    const selected = choice.value;
    if (selected) return change(() => ({profiles:profiles().filter(p=>p.name!==selected)}));
  });
  function updateButtons() { apply.disabled = remove.disabled = !choice.value; }
  choice.addEventListener('change',updateButtons);
  function refresh() {
    sliders.forEach(draw => draw());
    const bypass = !!current().bypass;
    compare.textContent = t(bypass ? 'Return to equalizer' : 'Original sound');
    compare.setAttribute('aria-pressed',String(bypass));
    const bass = article.querySelector('[data-path="presets.bass-booster"]');
    if (bass) bass.checked = !!current().presets?.['bass-booster'];
    const selected = choice.value;
    choice.textContent = '';
    for (const title of ['', ...profiles().map(p=>p.name)]) {
      const option=node('option',title || t('Local profiles'));
      option.value=title;
      choice.appendChild(option);
    }
    choice.value = profiles().some(p=>p.name===selected) ? selected : '';
    updateButtons();
  }
  bank.append(choice,apply,remove,name,store);
  panel.append(grid, actions, bank);
  article.appendChild(panel);
  onRefresh(refresh);
  refresh();
};
