/* Network timetable page: TripLists-style search, results and schedule dialog. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SYDNEY = 'Australia/Sydney';
  const PAGE_LIMIT = 60;
  const POPULAR_STATIONS = [
    'Central', 'Town Hall', 'Parramatta', 'Chatswood', 'Strathfield',
    'Redfern', 'Hornsby', 'Penrith', 'Liverpool', 'Blacktown',
    'Bondi Junction', 'Wolli Creek', 'Epping', 'Hurstville',
    'Richmond', 'Campbelltown', 'Newcastle Interchange', 'Wollongong', 'Gosford'
  ];

  const timeFormat = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
  });
  const timeSecondsFormat = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  const hourFormat = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, hour: '2-digit', hour12: false
  });
  const dateKeyFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: SYDNEY, year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const clockFormat = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
  });

  const state = {
    date: sydneyToday(),
    today: sydneyToday(),
    station: null,
    stoppingOnly: false,
    run: '',
    set: '',
    cars: '',
    line: '',
    from: '',
    to: '',
    q: '',
    notable: false,
    upcoming: false,
    items: [],
    total: 0,
    dayTotal: 0,
    loading: false,
    loadedOnce: false,
    error: null,
    requestId: 0,
    stations: [],
    stationsLoaded: false,
    stationsError: false,
    suggestions: [],
    activeSuggestion: -1,
    lineGroups: [],
    fleets: [],
    carriages: [],
    setLabels: {},
    lineLabelCache: {},
    dialogTripId: null,
    dialogRequestId: 0,
    dialogData: null,
    dialogLoading: false,
    dialogError: null,
    stopsOnly: false
  };

  let pendingTimer = null;
  let loadController = null;
  let stationsPromise = null;

  function dateKey(epoch) {
    const value = Number(epoch);
    if (!Number.isFinite(value)) return '';
    const parts = dateKeyFormat.formatToParts(new Date(value * 1000));
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  }

  function sydneyToday() {
    return dateKey(Date.now() / 1000);
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function formatTime(epoch) {
    if (epoch == null) return '—';
    const value = Number(epoch);
    if (!Number.isFinite(value)) return '—';
    return timeFormat.format(new Date(value * 1000));
  }

  function formatTimeSeconds(epoch) {
    if (epoch == null) return '—';
    const value = Number(epoch);
    if (!Number.isFinite(value)) return '—';
    return timeSecondsFormat.format(new Date(value * 1000));
  }

  function hourOf(epoch) {
    const value = Number(epoch);
    if (!Number.isFinite(value)) return 0;
    const parts = hourFormat.formatToParts(new Date(value * 1000));
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0) % 24;
    return Number.isFinite(hour) ? hour : 0;
  }

  function parseISO(iso) {
    const [year, month, day] = String(iso || '').split('-').map(Number);
    if (!year || !month || !day) return new Date();
    return new Date(Date.UTC(year, month - 1, day));
  }

  function isoOf(date) {
    return [
      date.getUTCFullYear(),
      String(date.getUTCMonth() + 1).padStart(2, '0'),
      String(date.getUTCDate()).padStart(2, '0')
    ].join('-');
  }

  function shiftDate(iso, days) {
    const date = parseISO(iso);
    date.setUTCDate(date.getUTCDate() + days);
    return isoOf(date);
  }

  function formatDay(iso) {
    const date = parseISO(iso);
    return date.toLocaleDateString('en-AU', {
      timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
    });
  }

  function formatDayLong(iso) {
    const date = parseISO(iso);
    return date.toLocaleDateString('en-AU', {
      timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
  }

  function formatDuration(minutes) {
    const value = Number(minutes);
    if (!Number.isFinite(value) || value <= 0) return '';
    if (value < 60) return `${Math.round(value)} min`;
    const hours = Math.floor(value / 60);
    const mins = Math.round(value % 60);
    return mins ? `${hours}h ${String(mins).padStart(2, '0')}m` : `${hours}h`;
  }

  function formatDwell(seconds) {
    const value = Math.round(Number(seconds) || 0);
    if (value <= 0) return '';
    if (value >= 60) {
      const mins = Math.floor(value / 60);
      const secs = value % 60;
      return secs ? `${mins}m ${secs}s dwell` : `${mins}m dwell`;
    }
    return `${value}s dwell`;
  }

  function safeColour(value) {
    const raw = String(value || '').replace('#', '').trim();
    return /^[0-9a-f]{6}$/i.test(raw) ? `#${raw}` : '#566a7e';
  }

  function setValue(id, value) {
    const element = $(id);
    if (element) element.value = value;
  }

  function setChecked(id, checked) {
    const element = $(id);
    if (element) element.checked = !!checked;
  }

  function buildSetLabels() {
    const select = $('ttSet');
    if (!select) return;
    for (const option of select.options) {
      if (option.value) state.setLabels[option.value] = option.textContent.trim();
    }
  }

  function runNumber(run) {
    if (run.run_number) return run.run_number;
    const id = String(run.trip_id || '');
    return id.split('.')[0] || 'Run';
  }

  function fleetLabel(run) {
    const base = run.fleet || run.set_name || 'Unknown fleet';
    return run.fleet_code ? `${base} (${run.fleet_code})` : base;
  }

  function lineGroupName(groupId, fallback) {
    const match = state.lineGroups.find((item) => item.id === groupId);
    if (match) return match.name;
    if (state.lineLabelCache[groupId]) return state.lineLabelCache[groupId];
    return fallback || groupId || 'Line';
  }

  function normalizeText(value) {
    return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  }

  function skeletonHTML(count) {
    const cards = '<div class="tt-skeleton-card"></div>'.repeat(count || 4);
    return `<div class="tt-skeleton" aria-hidden="true">${cards}</div>`;
  }

  // -----------------------------------------------------------------------
  // Station autocomplete
  // -----------------------------------------------------------------------

  function loadStations() {
    if (stationsPromise) return stationsPromise;
    stationsPromise = fetch('/api/stations', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`stations ${response.status}`);
        return response.json();
      })
      .then((data) => {
        const stations = Array.isArray(data.stations) ? data.stations : [];
        state.stations = stations.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
        state.stationsLoaded = true;
        state.stationsError = false;
        const input = $('ttStation');
        const list = $('ttStationList');
        if (input && list && !list.hidden && document.activeElement === input) {
          renderSuggestions(input.value.trim());
        }
      })
      .catch(() => {
        state.stationsError = true;
        stationsPromise = null;
        const input = $('ttStation');
        const list = $('ttStationList');
        if (input && list && !list.hidden && document.activeElement === input) {
          renderSuggestions(input.value.trim());
        }
      });
    return stationsPromise;
  }

  function popularStations() {
    const byName = new Map(state.stations.map((station) => [station.name.toLowerCase(), station]));
    const popular = POPULAR_STATIONS.map((name) => byName.get(name.toLowerCase())).filter(Boolean);
    if (popular.length) return popular.slice(0, 10);
    return state.stations.slice(0, 10);
  }

  function searchStations(query) {
    const q = normalizeText(query);
    if (!q) return popularStations();
    const scored = [];
    for (const station of state.stations) {
      const name = normalizeText(station.name);
      const index = name.indexOf(q);
      if (index === -1) continue;
      let score = 2;
      if (index === 0) score = 0;
      else {
        const before = name[index - 1];
        if (before === ' ' || before === '-' || before === '(') score = 1;
      }
      scored.push({ station, score });
    }
    scored.sort((a, b) => a.score - b.score || String(a.station.name).localeCompare(String(b.station.name)));
    return scored.slice(0, 14).map((item) => item.station);
  }

  function highlightName(name, query) {
    const raw = String(name || '');
    const q = String(query || '').trim();
    if (!q) return esc(raw);
    const lower = raw.toLowerCase();
    const needle = q.toLowerCase();
    let out = '';
    let pos = 0;
    while (pos < raw.length) {
      const index = lower.indexOf(needle, pos);
      if (index === -1) {
        out += esc(raw.slice(pos));
        break;
      }
      out += esc(raw.slice(pos, index));
      out += `<mark>${esc(raw.slice(index, index + needle.length))}</mark>`;
      pos = index + needle.length;
    }
    return out || esc(raw);
  }

  function openSuggestions() {
    const list = $('ttStationList');
    const input = $('ttStation');
    if (list) list.hidden = false;
    if (input) input.setAttribute('aria-expanded', 'true');
  }

  function closeSuggestions() {
    const list = $('ttStationList');
    const input = $('ttStation');
    if (list) list.hidden = true;
    if (input) {
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    state.activeSuggestion = -1;
  }

  function updateSuggestionActive() {
    const list = $('ttStationList');
    const input = $('ttStation');
    if (!list || !input) return;
    const buttons = list.querySelectorAll('.tt-suggest-item');
    let activeElement = null;
    buttons.forEach((button, index) => {
      const active = index === state.activeSuggestion;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) activeElement = button;
    });
    if (activeElement) {
      input.setAttribute('aria-activedescendant', activeElement.id);
      if (activeElement.scrollIntoView) activeElement.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function renderSuggestions(query) {
    const list = $('ttStationList');
    const input = $('ttStation');
    if (!list || !input) return;
    if (!state.stationsLoaded) {
      state.suggestions = [];
      state.activeSuggestion = -1;
      list.innerHTML = state.stationsError
        ? '<div class="tt-suggest-empty">Station list unavailable — type to try again.</div>'
        : '<div class="tt-suggest-empty">Loading stations…</div>';
      openSuggestions();
      updateSuggestionActive();
      return;
    }

    const text = String(query || '').trim();
    const matches = searchStations(text);
    state.suggestions = matches;
    state.activeSuggestion = matches.length ? 0 : -1;

    if (!matches.length) {
      list.innerHTML = `<div class="tt-suggest-empty">No stations match “${esc(text)}”.</div>`;
      openSuggestions();
      updateSuggestionActive();
      return;
    }

    const head = text ? '' : '<div class="tt-suggest-head">Popular stations</div>';
    const items = matches.map((station, index) => {
      const lines = Array.isArray(station.lines) ? station.lines : [];
      const shown = lines.slice(0, 3);
      const more = lines.length > 3 ? `<span class="tt-suggest-line">+${lines.length - 3}</span>` : '';
      const badges = shown.map((code) => `<span class="tt-suggest-line">${esc(code)}</span>`).join('') + more;
      return `<button type="button" class="tt-suggest-item" role="option" id="ttStationOpt-${index}" data-index="${index}" aria-selected="false">
        <span class="tt-suggest-name">${highlightName(station.name, text)}</span>
        <span class="tt-suggest-lines">${badges}</span>
      </button>`;
    }).join('');
    list.innerHTML = head + items;
    openSuggestions();
    updateSuggestionActive();
  }

  function updateStationClear() {
    const input = $('ttStation');
    const button = $('ttStationClear');
    if (!button) return;
    button.hidden = !(state.station || (input && input.value.trim()));
  }

  function onStationInput() {
    const input = $('ttStation');
    if (!input) return;
    const value = input.value;
    if (state.station && value.trim() !== state.station.name) {
      state.station = null;
      syncModeUI();
      renderActive();
      scheduleReload(260);
    }
    updateStationClear();
    if (!state.stationsLoaded) loadStations();
    renderSuggestions(value.trim());
  }

  function chooseStation(station) {
    if (!station) return;
    state.station = {
      id: station.id,
      name: station.name,
      lines: Array.isArray(station.lines) ? station.lines : []
    };
    const input = $('ttStation');
    if (input) {
      input.value = station.name;
      input.blur();
    }
    updateStationClear();
    closeSuggestions();
    syncModeUI();
    renderActive();
    load(true);
  }

  function clearStationFilter() {
    const input = $('ttStation');
    const hadStation = !!state.station;
    state.station = null;
    if (input) input.value = '';
    updateStationClear();
    closeSuggestions();
    syncModeUI();
    renderActive();
    if (hadStation) load(true);
    if (input) input.focus();
  }

  function onStationKeydown(event) {
    const input = event.target;
    const list = $('ttStationList');
    if (!input || !list) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) renderSuggestions(input.value.trim());
      const count = state.suggestions.length;
      if (!count) return;
      if (state.activeSuggestion < 0) {
        state.activeSuggestion = event.key === 'ArrowDown' ? 0 : count - 1;
      } else {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        state.activeSuggestion = (state.activeSuggestion + step + count) % count;
      }
      updateSuggestionActive();
    } else if (event.key === 'Enter') {
      if (!list.hidden && state.suggestions.length) {
        event.preventDefault();
        const index = state.activeSuggestion >= 0 ? state.activeSuggestion : 0;
        chooseStation(state.suggestions[index]);
      }
    } else if (event.key === 'Escape') {
      if (!list.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeSuggestions();
      }
    } else if (event.key === 'Tab') {
      closeSuggestions();
    }
  }

  function syncModeUI() {
    const mode = state.stoppingOnly ? 'stopping' : 'passing';
    document.querySelectorAll('#ttMode button').forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const hint = $('ttStationHint');
    if (hint) {
      if (state.station) {
        hint.textContent = state.stoppingOnly
          ? `Only trains that pick up or set down at ${state.station.name}.`
          : `All trains passing through ${state.station.name}, whether they stop or not.`;
      } else {
        hint.textContent = 'Pick a station to filter trains that pass through or call there.';
      }
    }
  }

  // -----------------------------------------------------------------------
  // Filters, timeline and results
  // -----------------------------------------------------------------------

  function buildParams(offset) {
    const params = new URLSearchParams({
      date: state.date,
      offset: String(offset),
      limit: String(PAGE_LIMIT)
    });
    if (state.run) params.set('run', state.run);
    if (state.set) params.set('fleet', state.set);
    if (state.cars) params.set('cars', state.cars);
    if (state.line) params.set('line', state.line);
    if (state.station) {
      params.set('station', state.station.id);
      if (state.stoppingOnly) params.set('stopping', '1');
    }
    if (state.q) params.set('q', state.q);
    if (state.from) params.set('from', state.from);
    if (state.to) params.set('to', state.to);
    if (state.notable) params.set('notable', '1');
    if (state.upcoming && state.date === sydneyToday()) params.set('now', '1');
    return params;
  }

  function renderActive() {
    const wrap = $('ttActive');
    if (!wrap) return;
    const chips = [];
    if (state.station) chips.push({ key: 'station', label: `Station: ${state.station.name}` });
    if (state.station && state.stoppingOnly) chips.push({ key: 'stopping', label: 'Stopping only' });
    if (state.run) chips.push({ key: 'run', label: `Run: ${state.run}` });
    if (state.set) chips.push({ key: 'set', label: `Set: ${state.setLabels[state.set] || state.set}` });
    if (state.cars) chips.push({ key: 'cars', label: `Length: ${state.cars} carriages` });
    if (state.line) chips.push({ key: 'line', label: `Line: ${lineGroupName(state.line)}` });
    if (state.from || state.to) {
      let label = 'Time: ';
      if (state.from && state.to) label += `${state.from}–${state.to}`;
      else if (state.from) label += `from ${state.from}`;
      else label += `until ${state.to}`;
      chips.push({ key: 'time', label });
    }
    if (state.q) chips.push({ key: 'q', label: `Keywords: “${state.q}”` });
    if (state.notable) chips.push({ key: 'notable', label: 'Rare / special only' });
    if (state.upcoming && state.date === sydneyToday()) chips.push({ key: 'upcoming', label: 'Upcoming only' });

    if (!chips.length) {
      wrap.hidden = true;
      wrap.innerHTML = '';
      return;
    }
    wrap.hidden = false;
    wrap.innerHTML = chips.map((chip) => (
      `<button type="button" class="tt-chip-btn" data-clear="${esc(chip.key)}" title="Remove filter">` +
      `<span class="tt-chip-label">${esc(chip.label)}</span><span class="tt-chip-x" aria-hidden="true">×</span></button>`
    )).join('');
  }

  function renderQuickDates() {
    const wrap = $('ttQuickDates');
    if (!wrap) return;
    const today = parseISO(sydneyToday());
    const quick = [];
    quick.push({ iso: isoOf(today), label: 'Today' });
    quick.push({ iso: shiftDate(isoOf(today), 1), label: 'Tomorrow' });
    for (let offset = 2; offset <= 4; offset += 1) {
      const iso = shiftDate(isoOf(today), offset);
      const date = parseISO(iso);
      const label = date.toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric' });
      quick.push({ iso, label });
    }
    wrap.innerHTML = quick.map((item) => {
      const active = item.iso === state.date;
      return `<button type="button" class="tt-quick${active ? ' active' : ''}" data-date="${esc(item.iso)}" aria-pressed="${active ? 'true' : 'false'}">${esc(item.label)}</button>`;
    }).join('');
  }

  function syncDateDependentUI() {
    const isToday = state.date === sydneyToday();
    const upcoming = $('ttUpcoming');
    if (upcoming) {
      upcoming.disabled = !isToday;
      if (!isToday) {
        state.upcoming = false;
        upcoming.checked = false;
      }
      upcoming.title = isToday ? 'Only show runs that have not departed yet' : 'Only applies when the date is today';
    }
  }

  function renderOptions() {
    state.lineGroups.forEach((group) => { state.lineLabelCache[group.id] = group.name; });

    const lineSelect = $('ttLine');
    if (lineSelect) {
      const groups = state.lineGroups.slice();
      if (state.line && !groups.some((group) => group.id === state.line)) {
        groups.push({ id: state.line, name: lineGroupName(state.line) });
      }
      lineSelect.innerHTML = '<option value="">All lines</option>' + groups.map((group) => (
        `<option value="${esc(group.id)}">${esc(group.name)}</option>`
      )).join('');
      lineSelect.value = state.line;
      if (lineSelect.value !== state.line) lineSelect.value = '';
    }

    const carsSelect = $('ttCars');
    if (carsSelect) {
      const counts = state.carriages.slice();
      if (state.cars && !counts.some((count) => String(count) === String(state.cars))) {
        counts.push(Number(state.cars));
      }
      counts.sort((a, b) => a - b);
      carsSelect.innerHTML = '<option value="">Any carriages</option>' + counts.map((count) => (
        `<option value="${esc(count)}">${esc(count)} carriages</option>`
      )).join('');
      carsSelect.value = state.cars;
      if (carsSelect.value !== state.cars) carsSelect.value = '';
    }
  }

  function cardHTML(run) {
    const colour = safeColour(run.route_color);
    const line = run.route_name || run.route_id || 'Line';
    const number = runNumber(run);
    const headsign = run.headsign || run.destination || run.origin || 'Scheduled run';
    const depart = formatTime(run.departure);
    const arrive = formatTime(run.arrival);
    const nextDay = run.arrival && run.departure && dateKey(run.arrival) !== dateKey(run.departure) ? '<small>+1</small>' : '';
    const duration = formatDuration(run.duration_minutes) || '—';
    const flags = [];
    if (run.notable) flags.push('<span class="tt-flag rare">Rare / special</span>');
    if (run.service_type && run.service_type !== run.route_name) {
      flags.push(`<span class="tt-flag">${esc(run.service_type)}</span>`);
    }
    const pills = [`<span class="tt-pill fleet">${esc(fleetLabel(run))}</span>`];
    if (run.carriages) {
      pills.push(`<span class="tt-pill">${esc(run.carriages)} car${Number(run.carriages) === 1 ? '' : 's'}</span>`);
    }
    const label = `${number} ${headsign}, departs ${depart} from ${run.origin || 'origin'}, arrives ${arrive} at ${run.destination || 'destination'}. Open schedule.`;
    return `<article class="tt-card" role="button" tabindex="0" data-trip="${esc(run.trip_id || '')}" style="--line-colour:${esc(colour)}" aria-label="${esc(label)}">
      <div class="tt-card-head">
        <div class="tt-card-title">
          <span class="tt-badge">${esc(line)}</span>
          <div class="tt-runline"><span class="tt-run">${esc(number)}</span><span class="tt-headsign">— ${esc(headsign)}</span></div>
        </div>
        <div class="tt-card-flags">${flags.join('')}</div>
      </div>
      <div class="tt-card-body">
        <div class="tt-endpoint origin">
          <span class="tt-endpoint-label">Departs</span>
          <span class="tt-endpoint-time">${esc(depart)}</span>
          <span class="tt-endpoint-name">${esc(run.origin || 'Unknown')}</span>
        </div>
        <div class="tt-journey-mid"><span>${esc(duration)}</span><span class="tt-journey-arrow" aria-hidden="true"></span></div>
        <div class="tt-endpoint dest">
          <span class="tt-endpoint-label">Arrives</span>
          <span class="tt-endpoint-time">${esc(arrive)}${nextDay}</span>
          <span class="tt-endpoint-name">${esc(run.destination || 'Unknown')}</span>
        </div>
      </div>
      <div class="tt-card-foot">
        <div class="tt-meta">${pills.join('')}</div>
        <span class="tt-card-open">View schedule <span aria-hidden="true">→</span></span>
      </div>
    </article>`;
  }

  function buildListHTML(items) {
    const hourCounts = new Map();
    const dayCounts = new Map();
    for (const run of items) {
      const dk = dateKey(run.departure);
      const hr = hourOf(run.departure);
      const key = `${dk}|${hr}`;
      hourCounts.set(key, (hourCounts.get(key) || 0) + 1);
      dayCounts.set(dk, (dayCounts.get(dk) || 0) + 1);
    }

    let html = '';
    let lastDate = null;
    let lastHour = null;
    for (const run of items) {
      const dk = dateKey(run.departure);
      if (dk !== lastDate) {
        if (lastDate !== null || (dk && dk !== state.date)) {
          const count = dayCounts.get(dk) || 1;
          html += `<div class="tt-daybreak">${esc(formatDayLong(dk))}<span>${count} run${count === 1 ? '' : 's'} loaded</span></div>`;
        }
        lastDate = dk;
        lastHour = null;
      }
      const hr = hourOf(run.departure);
      const hourKey = `${dk}|${hr}`;
      if (hourKey !== lastHour) {
        lastHour = hourKey;
        const count = hourCounts.get(hourKey) || 1;
        html += `<div class="tt-hour"><span>${String(hr).padStart(2, '0')}:00</span><span>${count} run${count === 1 ? '' : 's'}</span></div>`;
      }
      html += cardHTML(run);
    }
    return html;
  }

  function renderList() {
    const list = $('ttList');
    if (!list) return;
    list.classList.remove('is-loading');

    if (!state.items.length) {
      if (state.loading) {
        list.innerHTML = skeletonHTML(4);
        return;
      }
      if (state.error) {
        list.innerHTML = `<div class="tt-empty">
          <strong>Timetable unavailable</strong>
          <span>${esc(state.error)}</span>
          <button class="btn" type="button" data-action="retry">Try again</button>
        </div>`;
        return;
      }
      list.innerHTML = `<div class="tt-empty">
        <strong>No runs match those filters</strong>
        <span>Try another date, station, line or set type — or clear the filters to see the full day.</span>
        <button class="btn" type="button" data-action="reset">Clear filters</button>
      </div>`;
      return;
    }

    list.innerHTML = buildListHTML(state.items);
    if (state.loading) list.classList.add('is-loading');
  }

  function renderHero() {
    const shown = $('ttShown');
    if (shown) shown.textContent = state.loadedOnce ? state.total.toLocaleString('en-AU') : '—';

    const dayTotal = $('ttDayTotal');
    if (dayTotal) {
      dayTotal.textContent = state.dayTotal
        ? state.dayTotal.toLocaleString('en-AU')
        : (state.loading && !state.loadedOnce ? '—' : '0');
    }

    const title = $('ttResultTitle');
    if (title) title.textContent = state.station ? `Runs at ${state.station.name}` : 'All runs';

    const range = $('ttRange');
    if (range) {
      let text = `<strong>${esc(formatDay(state.date))}</strong>`;
      if (state.date === sydneyToday()) {
        text += ` · ${state.upcoming ? 'upcoming from now' : 'full day'}`;
      } else {
        text += ' · full day';
      }
      if (state.station) {
        text += ` · ${state.stoppingOnly ? 'calling at' : 'passing through'} ${esc(state.station.name)}`;
      }
      range.innerHTML = text;
    }

    const status = $('ttStatus');
    if (status) {
      if (state.loading) {
        status.textContent = state.loadedOnce && state.items.length
          ? `Updating… ${state.items.length.toLocaleString('en-AU')} shown`
          : 'Searching timetable…';
      } else if (state.error && !state.items.length) {
        status.textContent = 'Timetable unavailable';
      } else if (!state.total) {
        status.textContent = 'No matching runs';
      } else {
        status.textContent = `Showing ${state.items.length.toLocaleString('en-AU')} of ${state.total.toLocaleString('en-AU')} runs`;
      }
    }
  }

  function renderMore() {
    const more = $('ttMore');
    const info = $('ttMoreInfo');
    if (!more) return;
    const hasMore = state.items.length < state.total;
    more.hidden = !hasMore || state.loading;
    more.disabled = state.loading;
    if (hasMore) {
      const left = Math.max(0, state.total - state.items.length);
      more.textContent = `Load more runs (${left.toLocaleString('en-AU')} left)`;
    } else {
      more.textContent = 'Load more runs';
    }
    if (info) {
      if (state.error && state.items.length) {
        info.textContent = `Could not load more: ${state.error}`;
      } else if (!state.loading && !state.error && state.total > PAGE_LIMIT && state.items.length >= state.total) {
        info.textContent = 'All matching runs loaded.';
      } else {
        info.textContent = '';
      }
    }
  }

  function renderAll() {
    renderQuickDates();
    renderActive();
    renderHero();
    renderList();
    renderMore();
  }

  async function load(reset) {
    if (!reset && (state.loading || state.items.length >= state.total)) return;
    const requestId = ++state.requestId;
    if (reset) {
      window.clearTimeout(pendingTimer);
      pendingTimer = null;
      if (loadController) loadController.abort();
      loadController = new AbortController();
      state.error = null;
    } else {
      state.error = null;
    }
    state.loading = true;
    renderAll();

    const offset = reset ? 0 : state.items.length;
    const params = buildParams(offset);
    try {
      const response = await fetch(`/api/timetable?${params.toString()}`, {
        cache: 'no-store',
        signal: reset ? loadController.signal : undefined
      });
      if (requestId !== state.requestId) return;
      const data = await response.json().catch(() => ({}));
      if (requestId !== state.requestId) return;
      if (!response.ok) {
        throw new Error(data.message || 'The timetable is still loading. Try again shortly.');
      }
      state.loadedOnce = true;
      state.total = Number(data.total || 0);
      state.dayTotal = Number(data.day_total || 0);
      if (data.today) state.today = data.today;
      state.lineGroups = Array.isArray(data.line_groups) ? data.line_groups : [];
      state.fleets = Array.isArray(data.fleets) ? data.fleets : [];
      state.carriages = Array.isArray(data.carriages) ? data.carriages : [];
      const items = Array.isArray(data.items) ? data.items : [];
      state.items = reset ? items : state.items.concat(items);
      state.error = null;
      if (reset) renderOptions();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (requestId !== state.requestId) return;
      state.error = (err && err.message) ? err.message : 'Could not reach the timetable service.';
      state.loadedOnce = true;
      if (reset) {
        state.items = [];
        state.total = 0;
        state.dayTotal = 0;
      }
    } finally {
      if (requestId === state.requestId) {
        state.loading = false;
        renderAll();
      }
    }
  }

  function scheduleReload(delay) {
    window.clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => {
      pendingTimer = null;
      load(true);
    }, delay == null ? 260 : delay);
  }

  function setDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    if (iso === state.date) {
      if ($('ttDate')) $('ttDate').value = iso;
      return;
    }
    state.date = iso;
    if ($('ttDate')) $('ttDate').value = iso;
    syncDateDependentUI();
    renderQuickDates();
    load(true);
  }

  function resetFilters() {
    state.station = null;
    state.stoppingOnly = false;
    state.run = '';
    state.set = '';
    state.cars = '';
    state.line = '';
    state.from = '';
    state.to = '';
    state.q = '';
    state.notable = false;
    state.upcoming = false;

    setValue('ttStation', '');
    setValue('ttRun', '');
    setValue('ttSet', '');
    setValue('ttCars', '');
    setValue('ttLine', '');
    setValue('ttSearch', '');
    setValue('ttFrom', '');
    setValue('ttTo', '');
    setChecked('ttNotable', false);
    setChecked('ttUpcoming', false);

    updateStationClear();
    closeSuggestions();
    syncModeUI();
    syncDateDependentUI();
    renderActive();
    load(true);
  }

  function clearFilter(key) {
    switch (key) {
      case 'station':
        state.station = null;
        setValue('ttStation', '');
        updateStationClear();
        closeSuggestions();
        break;
      case 'stopping':
        state.stoppingOnly = false;
        break;
      case 'run':
        state.run = '';
        setValue('ttRun', '');
        break;
      case 'set':
        state.set = '';
        setValue('ttSet', '');
        break;
      case 'cars':
        state.cars = '';
        setValue('ttCars', '');
        break;
      case 'line':
        state.line = '';
        setValue('ttLine', '');
        break;
      case 'time':
        state.from = '';
        state.to = '';
        setValue('ttFrom', '');
        setValue('ttTo', '');
        break;
      case 'q':
        state.q = '';
        setValue('ttSearch', '');
        break;
      case 'notable':
        state.notable = false;
        setChecked('ttNotable', false);
        break;
      case 'upcoming':
        state.upcoming = false;
        setChecked('ttUpcoming', false);
        break;
      default:
        return;
    }
    syncModeUI();
    syncDateDependentUI();
    renderActive();
    load(true);
  }

  // -----------------------------------------------------------------------
  // Trip schedule dialog
  // -----------------------------------------------------------------------

  function setDialogHeader(trip) {
    if (!trip) return;
    const colour = safeColour(trip.route_color);
    const number = runNumber(trip);
    const headsign = trip.headsign || trip.destination || 'Scheduled run';
    const eyebrow = $('ttDialogEyebrow');
    if (eyebrow) {
      eyebrow.textContent = `${lineGroupName(trip.line_group, trip.route_name || trip.route_id)} · ${formatDay(state.date)}`;
    }
    const title = $('ttDialogTitle');
    if (title) title.textContent = `${number} — ${headsign}`;
    const sub = $('ttDialogSub');
    if (sub) {
      sub.textContent = `${trip.origin || 'Unknown'} → ${trip.destination || 'Unknown'} · ${fleetLabel(trip)}${trip.carriages ? ` · ${trip.carriages} carriages` : ''}`;
    }
    const dialog = $('ttDialog');
    if (dialog) dialog.style.setProperty('--line-colour', colour);
  }

  function stopHTML(point, selectedStationId, index, firstStop, lastStop) {
    const type = point.stop_type || 'stop';
    const classes = ['tt-stop', `is-${type}`];
    if (selectedStationId && point.station_id === selectedStationId) classes.push('is-selected');
    const isFirst = index === firstStop;
    const isLast = index === lastStop;
    const tags = [];
    if (type === 'pickup') tags.push('<span class="tt-stop-tag pickup">Pick-up only</span>');
    else if (type === 'dropoff') tags.push('<span class="tt-stop-tag dropoff">Drop-off only</span>');
    else if (type === 'pass') tags.push('<span class="tt-stop-tag pass">Does not stop</span>');
    if (type !== 'pass' && !isFirst && !isLast && point.dwell_seconds >= 60) {
      tags.push(`<span class="tt-stop-tag">${esc(formatDwell(point.dwell_seconds))}</span>`);
    }
    if (selectedStationId && point.station_id === selectedStationId) {
      tags.push('<span class="tt-stop-tag yours">Your station</span>');
    }
    const platform = point.platform ? `<span class="tt-platform">Plat ${esc(point.platform)}</span>` : '';
    let times = '';
    const arrival = isFirst || !point.arrival ? null : formatTimeSeconds(point.arrival);
    const departure = isLast || !point.departure ? null : formatTimeSeconds(point.departure);
    if (arrival && departure && arrival === departure) {
      times = `<span>${esc(arrival)}</span>`;
    } else {
      if (arrival) times += `<span><span class="label">arr</span>${esc(arrival)}</span>`;
      if (departure) times += `<span><span class="label">dep</span>${esc(departure)}</span>`;
    }
    return `<li class="${classes.join(' ')}">
      <div class="tt-stop-rail" aria-hidden="true"><span class="tt-stop-dot"></span></div>
      <div class="tt-stop-main">
        <div class="tt-stop-name">${esc(point.name || 'Unknown')} ${platform}</div>
        ${tags.length ? `<div class="tt-stop-tags">${tags.join('')}</div>` : ''}
      </div>
      <div class="tt-stop-times">${times}</div>
    </li>`;
  }

  function renderStopsList() {
    const list = $('ttStopsList');
    const data = state.dialogData;
    if (!list || !data) return;
    const points = data.calling_points || [];
    const selectedId = state.station ? state.station.id : null;
    const rows = points.map((point, index) => ({ point, index }));
    const shown = state.stopsOnly
      ? rows.filter((row) => row.point.stop_type !== 'pass')
      : rows;
    const firstStop = points.findIndex((point) => (point.stop_type || 'stop') !== 'pass');
    let lastStop = -1;
    for (let i = points.length - 1; i >= 0; i--) {
      if ((points[i].stop_type || 'stop') !== 'pass') { lastStop = i; break; }
    }
    list.innerHTML = shown
      .map((row) => stopHTML(row.point, selectedId, row.index, firstStop, lastStop))
      .join('');
  }

  function renderDialogContent() {
    const body = $('ttDialogBody');
    const foot = $('ttDialogFoot');
    if (!body) return;

    if (state.dialogLoading) {
      body.innerHTML = '<div class="tt-dialog-loading"><span class="tt-spinner" aria-hidden="true"></span><span>Loading calling pattern…</span></div>';
      if (foot) foot.textContent = '';
      return;
    }

    if (state.dialogError || !state.dialogData) {
      body.innerHTML = `<div class="tt-dialog-loading">
        <strong>Could not load this schedule</strong>
        <span>${esc(state.dialogError || 'Unknown error.')}</span>
        <button class="btn" type="button" data-action="retry-trip">Try again</button>
      </div>`;
      return;
    }

    const data = state.dialogData;
    const trip = data.trip || {};
    const colour = safeColour(trip.route_color);
    const points = data.calling_points || [];
    const first = points[0] || {};
    const last = points[points.length - 1] || {};
    const departTime = formatTime(trip.departure);
    const arriveTime = formatTime(trip.arrival);
    const nextDay = trip.arrival && trip.departure && dateKey(trip.arrival) !== dateKey(trip.departure)
      ? '<small>Next day</small>'
      : '';
    const lineName = lineGroupName(trip.line_group, trip.route_name || trip.route_id);
    const lineMeta = trip.route_long_name && trip.route_long_name !== lineName ? trip.route_long_name : '';
    const summary = [
      ['Departs', `<strong class="time">${esc(departTime)}</strong>`],
      ['Arrives', `<strong class="time">${esc(arriveTime)}${nextDay}</strong>`],
      ['Duration', `<strong>${esc(formatDuration(trip.duration_minutes) || '—')}</strong>`],
      ['Fleet', `<strong>${esc(fleetLabel(trip))}</strong>`],
      ['From', `<strong>${esc(trip.origin || 'Unknown')}</strong>${first.platform ? `<small>Platform ${esc(first.platform)}</small>` : ''}`],
      ['To', `<strong>${esc(trip.destination || 'Unknown')}</strong>${last.platform ? `<small>Platform ${esc(last.platform)}</small>` : ''}`],
      ['Run number', `<strong>${esc(runNumber(trip))}</strong>${trip.carriages ? `<small>${esc(trip.carriages)} carriages</small>` : ''}`],
      ['Line', `<strong>${esc(lineName)}</strong>${lineMeta ? `<small>${esc(lineMeta)}</small>` : ''}`]
    ].map(([label, value]) => `<div class="tt-summary-item"><span>${esc(label)}</span>${value}</div>`).join('');

    const stopCount = Number(data.stop_count || 0);
    const passingCount = Number(data.passing_count || 0);
    body.innerHTML = `
      <div class="tt-summary-grid">${summary}</div>
      <div class="tt-dialog-toolbar">
        <label class="check"><input type="checkbox" id="ttStopsOnly" ${state.stopsOnly ? 'checked' : ''}> Stops only</label>
        <span class="tt-stop-count">${stopCount.toLocaleString('en-AU')} stop${stopCount === 1 ? '' : 's'} · ${passingCount.toLocaleString('en-AU')} pass-through</span>
      </div>
      <ol class="tt-stops" id="ttStopsList" style="--line-colour:${esc(colour)}"></ol>
    `;
    if (foot) foot.textContent = `${runNumber(trip)} · Trip ID ${trip.trip_id || '—'}`;
    renderStopsList();
  }

  async function fetchTrip(tripId) {
    const requestId = ++state.dialogRequestId;
    try {
      const response = await fetch(
        `/api/timetable/trip/${encodeURIComponent(tripId)}?date=${encodeURIComponent(state.date)}`,
        { cache: 'no-store' }
      );
      const data = await response.json().catch(() => ({}));
      if (requestId !== state.dialogRequestId || state.dialogTripId !== tripId) return;
      if (!response.ok) throw new Error(data.message || 'Could not load this trip.');
      state.dialogData = data;
      state.dialogLoading = false;
      state.dialogError = null;
      if (data.trip) setDialogHeader(data.trip);
      renderDialogContent();
    } catch (err) {
      if (requestId !== state.dialogRequestId || state.dialogTripId !== tripId) return;
      state.dialogLoading = false;
      state.dialogError = (err && err.message) ? err.message : 'Could not load this trip.';
      renderDialogContent();
    }
  }

  function openDialog(tripId) {
    const dialog = $('ttDialog');
    if (!dialog || !tripId) return;
    state.dialogTripId = tripId;
    state.dialogData = null;
    state.dialogError = null;
    state.dialogLoading = true;
    state.stopsOnly = false;
    const run = state.items.find((item) => item.trip_id === tripId);
    if (run) {
      setDialogHeader(run);
    } else {
      const title = $('ttDialogTitle');
      if (title) title.textContent = 'Trip schedule';
      const sub = $('ttDialogSub');
      if (sub) sub.textContent = formatDay(state.date);
    }
    const foot = $('ttDialogFoot');
    if (foot) foot.textContent = '';
    const body = $('ttDialogBody');
    if (body) {
      body.innerHTML = '<div class="tt-dialog-loading"><span class="tt-spinner" aria-hidden="true"></span><span>Loading calling pattern…</span></div>';
    }
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    fetchTrip(tripId);
  }

  function closeDialog() {
    const dialog = $('ttDialog');
    if (dialog && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }

  // -----------------------------------------------------------------------
  // Wiring and boot
  // -----------------------------------------------------------------------

  function updateClock() {
    const local = $('ttLocal');
    if (local) local.textContent = clockFormat.format(new Date());
    const todayNow = sydneyToday();
    if (state.today !== todayNow) {
      state.today = todayNow;
      syncDateDependentUI();
      renderQuickDates();
      renderActive();
      renderHero();
    }
  }

  function wire() {
    const stationInput = $('ttStation');
    if (stationInput) {
      stationInput.addEventListener('input', onStationInput);
      stationInput.addEventListener('keydown', onStationKeydown);
      stationInput.addEventListener('focus', () => {
        if (state.station && stationInput.value.trim() === state.station.name) return;
        if (!state.stationsLoaded) {
          renderSuggestions(stationInput.value.trim());
          loadStations().then(() => {
            if (document.activeElement === stationInput && !state.station) {
              renderSuggestions(stationInput.value.trim());
            }
          });
        } else {
          renderSuggestions(stationInput.value.trim());
        }
      });
      stationInput.addEventListener('blur', () => {
        window.setTimeout(() => closeSuggestions(), 140);
      });
    }

    const stationClear = $('ttStationClear');
    if (stationClear) stationClear.addEventListener('click', clearStationFilter);

    const stationList = $('ttStationList');
    if (stationList) {
      stationList.addEventListener('mousedown', (event) => event.preventDefault());
      stationList.addEventListener('click', (event) => {
        const button = event.target.closest('.tt-suggest-item');
        if (!button) return;
        const index = Number(button.dataset.index);
        const station = state.suggestions[index];
        if (station) chooseStation(station);
      });
      stationList.addEventListener('mousemove', (event) => {
        const button = event.target.closest('.tt-suggest-item');
        if (!button) return;
        const index = Number(button.dataset.index);
        if (index !== state.activeSuggestion) {
          state.activeSuggestion = index;
          updateSuggestionActive();
        }
      });
    }

    const modeWrap = $('ttMode');
    if (modeWrap) {
      modeWrap.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-mode]');
        if (!button) return;
        const stopping = button.dataset.mode === 'stopping';
        if (state.stoppingOnly === stopping) return;
        state.stoppingOnly = stopping;
        syncModeUI();
        renderActive();
        if (state.station) load(true);
      });
    }

    const runInput = $('ttRun');
    if (runInput) {
      runInput.addEventListener('input', () => {
        const value = runInput.value.trim();
        if (value === state.run) return;
        state.run = value;
        renderActive();
        scheduleReload(240);
      });
    }

    const keywordInput = $('ttSearch');
    if (keywordInput) {
      keywordInput.addEventListener('input', () => {
        const value = keywordInput.value.trim();
        if (value === state.q) return;
        state.q = value;
        renderActive();
        scheduleReload(280);
      });
    }

    const setSelect = $('ttSet');
    if (setSelect) {
      setSelect.addEventListener('change', () => {
        state.set = setSelect.value || '';
        renderActive();
        load(true);
      });
    }
    const carsSelect = $('ttCars');
    if (carsSelect) {
      carsSelect.addEventListener('change', () => {
        state.cars = carsSelect.value || '';
        renderActive();
        load(true);
      });
    }
    const lineSelect = $('ttLine');
    if (lineSelect) {
      lineSelect.addEventListener('change', () => {
        state.line = lineSelect.value || '';
        renderActive();
        load(true);
      });
    }

    const dateInput = $('ttDate');
    if (dateInput) {
      dateInput.value = state.date;
      dateInput.addEventListener('change', () => {
        if (dateInput.value) setDate(dateInput.value);
        else dateInput.value = state.date;
      });
    }
    const prev = $('ttPrev');
    if (prev) prev.addEventListener('click', () => setDate(shiftDate(state.date, -1)));
    const next = $('ttNext');
    if (next) next.addEventListener('click', () => setDate(shiftDate(state.date, 1)));
    const quickDates = $('ttQuickDates');
    if (quickDates) {
      quickDates.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-date]');
        if (button) setDate(button.dataset.date);
      });
    }

    const fromInput = $('ttFrom');
    const toInput = $('ttTo');
    [fromInput, toInput].forEach((element) => {
      if (!element) return;
      element.addEventListener('change', () => {
        state.from = fromInput ? (fromInput.value || '') : '';
        state.to = toInput ? (toInput.value || '') : '';
        renderActive();
        load(true);
      });
    });

    const notable = $('ttNotable');
    if (notable) {
      notable.addEventListener('change', () => {
        state.notable = !!notable.checked;
        renderActive();
        load(true);
      });
    }
    const upcoming = $('ttUpcoming');
    if (upcoming) {
      upcoming.addEventListener('change', () => {
        state.upcoming = !!upcoming.checked;
        renderActive();
        load(true);
      });
    }

    const apply = $('ttApply');
    if (apply) apply.addEventListener('click', () => load(true));
    const refresh = $('ttRefresh');
    if (refresh) {
      refresh.addEventListener('click', () => {
        if (state.stationsError) {
          stationsPromise = null;
          loadStations();
        }
        load(true);
      });
    }
    const clear = $('ttClear');
    if (clear) clear.addEventListener('click', resetFilters);

    const more = $('ttMore');
    if (more) more.addEventListener('click', () => load(false));

    const list = $('ttList');
    if (list) {
      list.addEventListener('click', (event) => {
        const action = event.target.closest('[data-action]');
        if (action) {
          if (action.dataset.action === 'reset') resetFilters();
          else if (action.dataset.action === 'retry') load(true);
          return;
        }
        const card = event.target.closest('.tt-card');
        if (card && card.dataset.trip) openDialog(card.dataset.trip);
      });
      list.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const card = event.target.closest('.tt-card');
        if (!card) return;
        event.preventDefault();
        if (card.dataset.trip) openDialog(card.dataset.trip);
      });
    }

    const activeWrap = $('ttActive');
    if (activeWrap) {
      activeWrap.addEventListener('click', (event) => {
        const button = event.target.closest('[data-clear]');
        if (button) clearFilter(button.dataset.clear);
      });
    }

    const dialog = $('ttDialog');
    if (dialog) {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) closeDialog();
      });
      dialog.addEventListener('close', () => {
        state.dialogTripId = null;
        state.dialogRequestId += 1;
        state.dialogData = null;
        state.dialogLoading = false;
        state.dialogError = null;
        const body = $('ttDialogBody');
        if (body) body.innerHTML = '';
        const foot = $('ttDialogFoot');
        if (foot) foot.textContent = '';
      });
    }
    const dialogClose = $('ttDialogClose');
    if (dialogClose) dialogClose.addEventListener('click', closeDialog);
    const dialogClose2 = $('ttDialogClose2');
    if (dialogClose2) dialogClose2.addEventListener('click', closeDialog);
    const dialogPrint = $('ttDialogPrint');
    if (dialogPrint) dialogPrint.addEventListener('click', () => window.print());

    const dialogBody = $('ttDialogBody');
    if (dialogBody) {
      dialogBody.addEventListener('change', (event) => {
        if (event.target && event.target.id === 'ttStopsOnly') {
          state.stopsOnly = !!event.target.checked;
          renderStopsList();
        }
      });
      dialogBody.addEventListener('click', (event) => {
        const retry = event.target.closest('[data-action="retry-trip"]');
        if (!retry || !state.dialogTripId) return;
        state.dialogError = null;
        state.dialogLoading = true;
        renderDialogContent();
        fetchTrip(state.dialogTripId);
      });
    }

    document.addEventListener('keydown', (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      const activeDialog = $('ttDialog');
      if (activeDialog && activeDialog.open) return;
      event.preventDefault();
      const input = $('ttStation');
      if (input) {
        input.focus();
        input.select();
      }
    });
  }

  function init() {
    buildSetLabels();
    wire();
    syncModeUI();
    syncDateDependentUI();
    renderQuickDates();
    updateClock();
    window.setInterval(updateClock, 30000);
    loadStations();
    load(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
