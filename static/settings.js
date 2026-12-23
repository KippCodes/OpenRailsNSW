/* Settings page behaviour. */
(function () {
  'use strict';

  const SETTINGS_KEY = 'orails.settings';
  const AI_STORE = 'orails.ai';
  const LEGACY_KEYS = ['orails.tfnswKey', 'orails.adminToken'];

  const DEFAULTS = {
    theme: 'dark',
    accent: 'lime',
    uxTheme: 'standard',
    ticker: true,
    autoOpen: true,
    tickerSpeed: 'normal',
    motion: 'normal'
  };

  const AI_DEFAULTS = {
    provider: 'openai',
    model: 'gpt-4o-mini',
    baseUrl: '',
    key: '',
    remember: false
  };

  const AI_MODELS = {
    openai: 'gpt-4o-mini',
    gemini: 'gemini-flash-lite-latest',
    openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
    custom: ''
  };

  const AI_MODEL_OPTIONS = {
    openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
    gemini: ['gemini-flash-lite-latest', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'],
    openrouter: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.0-flash-001',
      'anthropic/claude-3.5-sonnet'
    ],
    custom: []
  };

  const AI_LABELS = {
    openai: 'OpenAI',
    gemini: 'Gemini',
    openrouter: 'OpenRouter',
    custom: 'Custom provider'
  };

  const $ = (id) => document.getElementById(id);

  // Earlier releases kept a TfNSW key and the event admin token in the
  // browser. Clear both so admin access only lives in the Telegram bot.
  LEGACY_KEYS.forEach((key) => {
    try { localStorage.removeItem(key); } catch (err) {}
  });

  function loadSettings() {
    try {
      return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
    } catch (err) {
      return Object.assign({}, DEFAULTS);
    }
  }

  function loadAI() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(AI_STORE) || '{}');
    } catch (err) {}
    const ai = Object.assign({}, AI_DEFAULTS, saved);
    if (!ai.remember) ai.key = '';
    return ai;
  }

  const mapStore = window.ORailsMapSettings;
  const MAP_FALLBACK = {
    basemap: 'osm',
    satelliteUrl: 'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}',
    orm: true,
    trains: true,
    stations: true,
    maintenance: true,
    crossings: true,
    crossingsScope: 'line'
  };

  let settings = loadSettings();
  let ai = loadAI();
  let mapSettings = mapStore ? mapStore.read() : Object.assign({}, MAP_FALLBACK);

  function applyTheme(theme, accent, motion) {
    const resolved = theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : theme;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.accent = accent;
    document.documentElement.dataset.motion = motion;
  }

  function syncControls() {
    document.querySelectorAll('[data-theme-choice]').forEach((button) => {
      const active = button.dataset.themeChoice === settings.theme;
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-accent-choice]').forEach((button) => {
      const active = button.dataset.accentChoice === settings.accent;
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-ux-choice]').forEach((button) => {
      const active = button.dataset.uxChoice === settings.uxTheme;
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
      const state = button.querySelector('.ux-state');
      if (state) state.textContent = active ? 'Active' : 'Standard';
    });
    $('tickerToggle').checked = settings.ticker !== false;
    $('autoOpenToggle').checked = settings.autoOpen !== false;
    $('tickerSpeed').value = settings.tickerSpeed || 'normal';
    $('motionChoice').value = settings.motion || 'normal';
    syncMapControls();
  }

  function syncMapControls() {
    if (!$('mapOsmToggle')) return;
    const basemap = mapSettings.basemap || 'osm';

    $('mapOsmToggle').checked = basemap === 'osm';
    $('mapOrmToggle').checked = mapSettings.orm !== false;
    $('mapTrainsToggle').checked = mapSettings.trains !== false;
    $('mapStationsToggle').checked = mapSettings.stations !== false;
    $('mapMaintenanceToggle').checked = mapSettings.maintenance !== false;
    if ($('mapCrossingsScope')) {
      $('mapCrossingsScope').value = mapSettings.crossingsScope || (mapSettings.crossings === false ? 'none' : 'line');
    }

    document.querySelectorAll('[data-satellite-choice]').forEach((button) => {
      const choice = button.dataset.satelliteChoice;
      const active = choice === 'nsw'
        ? basemap === 'nsw'
        : choice === 'custom'
          ? basemap === 'custom'
          : basemap !== 'nsw' && basemap !== 'custom';
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });

    $('mapSatelliteUrlRow').hidden = basemap !== 'custom';
    $('mapSatelliteUrl').value = mapSettings.satelliteUrl || MAP_FALLBACK.satelliteUrl;
  }

  function setMapResult(message, kind) {
    const result = $('mapResult');
    if (!result) return;
    if (!message) {
      result.hidden = true;
      return;
    }
    result.hidden = false;
    result.className = 'result-line' + (kind ? ' ' + kind : ' ok');
    result.textContent = message;
  }

  function normalizeMapUrl(value) {
    if (mapStore) return mapStore.normalizeTileUrl(value);
    const url = String(value || '').trim();
    if (!url) return '';
    return url
      .replace(/%7B/gi, '{')
      .replace(/%7D/gi, '}')
      .replace(/\{Z\}/g, '{z}')
      .replace(/\{X\}/g, '{x}')
      .replace(/\{Y\}/g, '{y}');
  }

  function validMapUrl(value) {
    if (mapStore) return mapStore.isValidTileUrl(value);
    return /^https?:\/\//i.test(value) &&
      /\{z\}/i.test(value) &&
      /\{x\}/i.test(value) &&
      /\{y\}/i.test(value);
  }

  function saveMapSettings(patch, message, kind) {
    mapSettings = mapStore
      ? mapStore.save(patch)
      : Object.assign({}, mapSettings, patch);
    syncMapControls();
    if (message) setMapResult(message, kind || 'ok');
  }

  function saveSettings(patch) {
    settings = Object.assign({}, settings, patch);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (err) {}
    applyTheme(settings.theme, settings.accent, settings.motion);
    syncControls();
  }

  applyTheme(settings.theme, settings.accent, settings.motion);
  syncControls();

  document.querySelectorAll('[data-theme-choice]').forEach((button) => {
    button.addEventListener('click', () => saveSettings({ theme: button.dataset.themeChoice }));
  });

  document.querySelectorAll('[data-accent-choice]').forEach((button) => {
    button.addEventListener('click', () => saveSettings({ accent: button.dataset.accentChoice }));
  });

  $('tickerToggle').addEventListener('change', (event) => {
    saveSettings({ ticker: event.target.checked });
    if (event.target.checked) {
      // Clear the per-session hide so the ticker can return on the map.
      try { sessionStorage.removeItem('orails.tickerHidden'); } catch (err) {}
    }
  });

  $('autoOpenToggle').addEventListener('change', (event) => saveSettings({ autoOpen: event.target.checked }));
  $('tickerSpeed').addEventListener('change', (event) => saveSettings({ tickerSpeed: event.target.value }));
  $('motionChoice').addEventListener('change', (event) => saveSettings({ motion: event.target.value }));

  /* ---------------- Map backgrounds and layers ---------------- */

  $('mapOsmToggle').addEventListener('change', (event) => {
    if (event.target.checked) {
      saveMapSettings({ basemap: 'osm' }, 'OSM Carto background enabled.');
    } else {
      saveMapSettings({ basemap: 'none' }, 'OSM Carto background disabled.');
    }
  });

  $('mapOrmToggle').addEventListener('change', (event) => {
    saveMapSettings(
      { orm: event.target.checked },
      event.target.checked ? 'OpenRailwayMap overlay enabled.' : 'OpenRailwayMap overlay disabled.'
    );
  });

  document.querySelectorAll('[data-satellite-choice]').forEach((button) => {
    button.addEventListener('click', () => {
      const choice = button.dataset.satelliteChoice;
      if (choice === 'off') {
        saveMapSettings({ basemap: 'osm' }, 'Satellite imagery off. OSM Carto background restored.');
        return;
      }
      if (choice === 'nsw') {
        saveMapSettings({ basemap: 'nsw' }, 'NSW DCS satellite imagery selected.');
        return;
      }

      const normalized = normalizeMapUrl($('mapSatelliteUrl').value || MAP_FALLBACK.satelliteUrl);
      if (!validMapUrl(normalized)) {
        $('mapSatelliteUrlRow').hidden = false;
        setMapResult('Enter a full http(s) URL containing {z}, {x} and {y} placeholders.', 'error');
        return;
      }
      saveMapSettings({ basemap: 'custom', satelliteUrl: normalized }, 'Custom satellite imagery selected.');
    });
  });

  $('mapSatelliteUrl').addEventListener('change', () => {
    const normalized = normalizeMapUrl($('mapSatelliteUrl').value);
    if (!validMapUrl(normalized)) {
      setMapResult('Enter a full http(s) URL containing {z}, {x} and {y} placeholders.', 'error');
      return;
    }
    const patch = { satelliteUrl: normalized };
    if (mapSettings.basemap === 'custom') patch.basemap = 'custom';
    saveMapSettings(patch, 'Custom satellite tile URL saved.');
  });

  $('mapSatelliteReset').addEventListener('click', () => {
    const normalized = normalizeMapUrl(MAP_FALLBACK.satelliteUrl);
    $('mapSatelliteUrl').value = normalized;
    saveMapSettings({ satelliteUrl: normalized }, 'NSW DCS default satellite URL restored.');
  });

  [
    ['mapTrainsToggle', 'trains', 'Live train positions'],
    ['mapStationsToggle', 'stations', 'Station areas'],
    ['mapMaintenanceToggle', 'maintenance', 'Maintenance centres']
  ].forEach(([id, key, label]) => {
    $(id).addEventListener('change', (event) => {
      saveMapSettings(
        { [key]: event.target.checked },
        label + (event.target.checked ? ' enabled.' : ' disabled.')
      );
    });
  });

  if ($('mapCrossingsScope')) {
    $('mapCrossingsScope').addEventListener('change', (event) => {
      const scope = event.target.value;
      const message = scope === 'none'
        ? 'Level crossings hidden.'
        : scope === 'all'
          ? 'Showing all level crossings, including rail yards.'
          : 'Showing level crossings on railway lines only.';
      saveMapSettings({ crossingsScope: scope }, message);
    });
  }

  if (window.matchMedia) {
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      if (settings.theme === 'system') applyTheme('system', settings.accent, settings.motion);
    };
    if (query.addEventListener) query.addEventListener('change', onChange);
    else if (query.addListener) query.addListener(onChange);
  }

  /* ---------------- Toast ---------------- */

  let toastTimer = null;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.classList.remove('show'), 3200);
  }

  function setResult(el, message, kind) {
    el.hidden = false;
    el.className = 'result-line' + (kind ? ' ' + kind : '');
    el.textContent = message;
  }

  /* ---------------- UX theming ---------------- */

  const uxResult = $('uxResult');

  document.querySelectorAll('[data-ux-choice]').forEach((button) => {
    button.addEventListener('click', () => {
      const choice = button.dataset.uxChoice;
      if (choice === 'standard') {
        saveSettings({ uxTheme: 'standard' });
        uxResult.hidden = true;
        toast('Standard theme selected.');
        return;
      }
      const label = choice === 'cityrail' ? 'CityRail' : 'Material 3';
      setResult(uxResult, label + ' theme is coming soon. Standard is still active.', 'busy');
    });
  });

  /* ---------------- AI provider ---------------- */

  const aiProvider = $('aiProvider');
  const aiModel = $('aiModel');
  const aiBaseUrl = $('aiBaseUrl');
  const aiKey = $('aiKey');
  const aiRemember = $('aiRemember');
  const aiResult = $('aiResult');

  function syncAI() {
    aiProvider.value = ai.provider;
    aiModel.value = ai.model || '';
    aiModel.placeholder = AI_MODELS[ai.provider] || 'model-name';
    aiBaseUrl.value = ai.baseUrl || '';
    aiKey.value = ai.key || '';
    aiRemember.checked = !!ai.remember;
    $('aiBaseRow').hidden = ai.provider !== 'custom';
    syncModelOptions(ai.provider);
  }

  function syncModelOptions(provider) {
    const list = $('aiModelList');
    list.innerHTML = (AI_MODEL_OPTIONS[provider] || [])
      .map((model) => `<option value="${model}"></option>`)
      .join('');
  }

  function saveAI() {
    ai = {
      provider: aiProvider.value,
      model: aiModel.value.trim(),
      baseUrl: aiBaseUrl.value.trim(),
      remember: aiRemember.checked,
      // Only keep the key on disk when the visitor explicitly asks us to.
      key: aiRemember.checked ? aiKey.value.trim() : ''
    };
    try {
      localStorage.setItem(AI_STORE, JSON.stringify(ai));
    } catch (err) {}
  }

  syncAI();

  aiProvider.addEventListener('change', () => {
    const previousDefault = AI_MODELS[ai.provider] || '';
    const nextProvider = aiProvider.value;
    if (!aiModel.value.trim() || aiModel.value.trim() === previousDefault) {
      aiModel.value = AI_MODELS[nextProvider] || '';
    }
    aiModel.placeholder = AI_MODELS[nextProvider] || 'model-name';
    $('aiBaseRow').hidden = nextProvider !== 'custom';
    syncModelOptions(nextProvider);
    aiResult.hidden = true;
    saveAI();
  });

  aiModel.addEventListener('change', saveAI);
  aiBaseUrl.addEventListener('change', saveAI);
  aiKey.addEventListener('change', saveAI);
  aiRemember.addEventListener('change', () => {
    saveAI();
    if (!aiRemember.checked) {
      setResult(aiResult, 'Key removed from this device. You can still use it until you leave the page.', 'busy');
    }
  });

  $('aiKeyReveal').addEventListener('click', () => {
    const showing = aiKey.type === 'text';
    aiKey.type = showing ? 'password' : 'text';
    $('aiKeyReveal').textContent = showing ? 'Show' : 'Hide';
  });

  $('aiKeyTest').addEventListener('click', async () => {
    const provider = aiProvider.value;
    const model = aiModel.value.trim();
    const key = aiKey.value.trim();
    const baseUrl = aiBaseUrl.value.trim();

    if (!key) {
      setResult(aiResult, 'Enter an API key to test.', 'error');
      return;
    }
    if (!model) {
      setResult(aiResult, 'Enter the model name to test.', 'error');
      return;
    }
    if (provider === 'custom' && !/^https?:\/\//i.test(baseUrl)) {
      setResult(aiResult, 'Enter a full http or https endpoint for the custom provider.', 'error');
      return;
    }

    const button = $('aiKeyTest');
    button.disabled = true;
    button.textContent = 'Testing…';
    setResult(aiResult, 'Contacting ' + (AI_LABELS[provider] || 'provider') + '…', 'busy');
    saveAI();

    try {
      const response = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, model, key, base_url: baseUrl })
      });
      let data = null;
      try { data = await response.json(); } catch (err) {}
      if (!response.ok) {
        setResult(aiResult, (data && data.message) || `Server returned ${response.status}.`, 'error');
        return;
      }
      setResult(aiResult, (data && data.message) || 'Connection works.', data && data.ok ? 'ok' : 'error');
    } catch (err) {
      setResult(aiResult, 'Could not reach the server: ' + err.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = 'Test connection';
    }
  });

  /* ---------------- About + reset ---------------- */

  fetch('/api/stats', { cache: 'no-store' })
    .then((response) => response.ok ? response.json() : null)
    .then((data) => {
      if (!data) return;
      $('aboutVersion').textContent = 'v' + (data.version || '0.9.7-alpha');
      const visitors = Number(data.visitors || 0);
      $('aboutVisitors').textContent = visitors.toLocaleString() + ' ' + (visitors === 1 ? 'visitor' : 'visitors');
    })
    .catch(() => {});

  $('resetSettings').addEventListener('click', () => {
    if (!window.confirm('Reset appearance, map, AI provider and saved keys on this device?')) return;
    try {
      localStorage.removeItem(SETTINGS_KEY);
      localStorage.removeItem(AI_STORE);
      localStorage.removeItem('orails.mapTheme');
      LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
      if (mapStore) mapStore.reset();
      else localStorage.removeItem('orails.layers');
      sessionStorage.removeItem('orails.tickerHidden');
    } catch (err) {}
    settings = loadSettings();
    ai = Object.assign({}, AI_DEFAULTS);
    mapSettings = mapStore ? mapStore.read() : Object.assign({}, MAP_FALLBACK);
    applyTheme(settings.theme, settings.accent, settings.motion);
    syncControls();
    setMapResult('');
    aiProvider.value = AI_DEFAULTS.provider;
    aiModel.value = AI_DEFAULTS.model;
    aiModel.placeholder = AI_MODELS[AI_DEFAULTS.provider];
    syncModelOptions(AI_DEFAULTS.provider);
    aiBaseUrl.value = '';
    aiKey.value = '';
    aiRemember.checked = false;
    $('aiBaseRow').hidden = true;
    aiResult.hidden = true;
    uxResult.hidden = true;
    toast('Settings reset.');
  });
})();
