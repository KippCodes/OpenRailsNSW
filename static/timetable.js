/* Network timetable page: future and past runs from the GTFS timetable. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SYDNEY = 'Australia/Sydney';
  const PAGE_LIMIT = 250;

  const state = {
    date: sydneyToday(),
    items: [],
    offset: 0,
    total: 0,
    dayTotal: 0,
    loading: false,
    requestId: 0
  };

  function sydneyToday() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: SYDNEY, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  const timeFormat = new Intl.DateTimeFormat('en-AU', {
    timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
  });

  function formatTime(epoch) {
    if (!epoch) return '—';
    return timeFormat.format(new Date(Number(epoch) * 1000));
  }

  function hourOf(epoch) {
    const parts = timeFormat.formatToParts(new Date(Number(epoch) * 1000));
    return Number(parts.find((part) => part.type === 'hour')?.value || 0);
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

  function formatDuration(minutes) {
    const value = Number(minutes);
    if (!Number.isFinite(value) || value <= 0) return '';
    if (value < 60) return `${Math.round(value)} min`;
    const hours = Math.floor(value / 60);
    const mins = Math.round(value % 60);
    return mins ? `${hours}h ${String(mins).padStart(2, '0')}m` : `${hours}h`;
  }

  function shortRoute(name) {
    const text = String(name || '—').trim();
    return text.length > 7 ? text.slice(0, 7) : text;
  }

  function setOptions(select, options, placeholder) {
    if (!select) return;
    const previous = select.value;
    const signature = options.map((item) => `${item.value}:${item.label}`).join('|');
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    select.innerHTML =
      `<option value="">${esc(placeholder)}</option>` +
      options.map((item) => (
        `<option value="${esc(item.value)}">${esc(item.label)}</option>`
      )).join('');
    if (options.some((item) => item.value === previous)) select.value = previous;
  }

  function rowHTML(run) {
    const depart = formatTime(run.departure);
    const arrive = formatTime(run.arrival);
    const duration = formatDuration(run.duration_minutes);
    const colour = /^#[0-9a-f]{6}$/i.test(String(run.route_color || ''))
      ? run.route_color
      : '#566a7e';
    const chips = [];
    if (run.fleet) chips.push(`<span class="tt-chip">${esc(run.fleet)}</span>`);
    if (run.carriages) chips.push(`<span class="tt-chip">${esc(run.carriages)} car</span>`);
    if (run.service_type) chips.push(`<span class="tt-chip">${esc(run.service_type)}</span>`);
    if (run.notable) chips.push('<span class="tt-chip notable">Rare / special</span>');
    const routeName = run.route_name || run.route_id || '—';
    return (
      `<article class="tt-row" data-trip="${esc(run.trip_id)}">` +
      `<div class="tt-time"><strong>${esc(depart)}</strong><span>${esc(arrive)}</span></div>` +
      `<div class="tt-badge" style="--line-colour:${esc(colour)}" title="${esc(routeName)}">${esc(shortRoute(routeName))}</div>` +
      `<div class="tt-main">` +
        `<div class="tt-route">${esc(run.origin || 'Unknown')} <span>→</span> ${esc(run.destination || 'Unknown')}</div>` +
        `<div class="tt-meta">${chips.join('')}</div>` +
      `</div>` +
      `<div class="tt-dur">${esc(duration)}</div>` +
      `</article>`
    );
  }

  function render() {
    const list = $('ttList');
    if (!list) return;
    if (!state.items.length) {
      list.innerHTML = state.loading
        ? '<div class="tt-empty">Loading the timetable…</div>'
        : '<div class="tt-empty">No runs match those filters. Try another date, line or fleet.</div>';
      return;
    }

    let html = '';
    let currentHour = null;
    for (const run of state.items) {
      const hour = hourOf(run.departure);
      if (hour !== currentHour) {
        currentHour = hour;
        html += `<div class="tt-hour">${String(hour).padStart(2, '0')}:00</div>`;
      }
      html += rowHTML(run);
    }
    list.innerHTML = html;

    const shown = $('ttShown');
    if (shown) shown.textContent = state.total.toLocaleString('en-AU');
    const dayTotal = $('ttDayTotal');
    if (dayTotal) dayTotal.textContent = state.dayTotal.toLocaleString('en-AU');
    const local = $('ttLocal');
    if (local) {
      local.textContent = new Intl.DateTimeFormat('en-AU', {
        timeZone: SYDNEY, hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date());
    }

    const range = $('ttRange');
    if (range) {
      const past = $('ttPast') && $('ttPast').checked;
      range.innerHTML =
        `<strong>${esc(formatDay(state.date))}</strong> · ` +
        (past
          ? 'full day'
          : state.date === sydneyToday() ? 'upcoming from now' : 'full day');
    }
    const status = $('ttStatus');
    if (status) {
      status.textContent = state.total
        ? `${state.items.length.toLocaleString('en-AU')} of ${state.total.toLocaleString('en-AU')} runs loaded`
        : 'No matching runs';
    }
    const more = $('ttMore');
    if (more) more.hidden = state.items.length >= state.total || state.loading;
  }

  function currentFilters() {
    return {
      q: ($('ttSearch') && $('ttSearch').value || '').trim(),
      fleet: ($('ttFleet') && $('ttFleet').value || '').trim(),
      route: ($('ttLine') && $('ttLine').value || '').trim(),
      from: ($('ttFrom') && $('ttFrom').value || '').trim(),
      to: ($('ttTo') && $('ttTo').value || '').trim(),
      notable: !!($('ttNotable') && $('ttNotable').checked),
      past: !!($('ttPast') && $('ttPast').checked)
    };
  }

  async function load(reset) {
    if (state.loading) return;
    state.loading = true;
    const requestId = ++state.requestId;
    if (reset) {
      state.offset = 0;
      state.items = [];
      state.total = 0;
      render();
    }

    const filters = currentFilters();
    const params = new URLSearchParams({
      date: state.date,
      offset: String(state.offset),
      limit: String(PAGE_LIMIT)
    });
    if (filters.q) params.set('q', filters.q);
    if (filters.fleet) params.set('fleet', filters.fleet);
    if (filters.route) params.set('route', filters.route);
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
    if (filters.notable) params.set('notable', '1');
    if (!filters.past && state.date === sydneyToday()) params.set('now', '1');

    try {
      const response = await fetch(`/api/timetable?${params.toString()}`, { cache: 'no-store' });
      if (requestId !== state.requestId) return;
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = data.message || 'The timetable is still loading. Try again shortly.';
        if (reset) {
          $('ttList').innerHTML = `<div class="tt-empty">${esc(message)}</div>`;
          $('ttStatus').textContent = 'Timetable unavailable';
        }
        return;
      }

      state.total = Number(data.total || 0);
      state.dayTotal = Number(data.day_total || 0);
      const items = Array.isArray(data.items) ? data.items : [];
      state.items = reset ? items : state.items.concat(items);
      state.offset = state.items.length;

      if (reset) {
        setOptions(
          $('ttFleet'),
          (data.fleets || []).map((item) => ({ value: item.code, label: item.name })),
          'All fleets'
        );
        setOptions(
          $('ttLine'),
          (data.lines || []).map((item) => ({
            value: item.route_id,
            label: item.color ? `${item.name}` : item.name
          })),
          'All lines'
        );
      }
      render();
    } catch (err) {
      if (requestId !== state.requestId) return;
      if (reset) {
        $('ttList').innerHTML = '<div class="tt-empty">Could not reach the timetable service.</div>';
        $('ttStatus').textContent = 'Network error';
      }
    } finally {
      if (requestId === state.requestId) state.loading = false;
      const more = $('ttMore');
      if (more) more.hidden = state.items.length >= state.total;
    }
  }

  function resetAndLoad() {
    load(true);
  }

  let debounceTimer = null;
  function debounceLoad() {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(resetAndLoad, 280);
  }

  function setDate(iso) {
    state.date = iso;
    if ($('ttDate')) $('ttDate').value = iso;
    resetAndLoad();
  }

  function wire() {
    if ($('ttDate')) $('ttDate').value = state.date;
    if ($('ttPrev')) $('ttPrev').addEventListener('click', () => setDate(shiftDate(state.date, -1)));
    if ($('ttNext')) $('ttNext').addEventListener('click', () => setDate(shiftDate(state.date, 1)));
    if ($('ttToday')) $('ttToday').addEventListener('click', () => setDate(sydneyToday()));
    if ($('ttDate')) $('ttDate').addEventListener('change', (event) => {
      if (event.target.value) setDate(event.target.value);
    });
    if ($('ttRefresh')) $('ttRefresh').addEventListener('click', resetAndLoad);
    if ($('ttMore')) $('ttMore').addEventListener('click', () => load(false));

    ['ttFleet', 'ttLine', 'ttFrom', 'ttTo', 'ttNotable', 'ttPast'].forEach((id) => {
      const element = $(id);
      if (!element) return;
      element.addEventListener('change', resetAndLoad);
    });
    if ($('ttSearch')) $('ttSearch').addEventListener('input', debounceLoad);
  }

  wire();
  load(true);
})();
