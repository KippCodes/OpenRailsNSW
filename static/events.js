/* Heritage / rare-event ticker + popup. */
(function () {
  'use strict';

  const SETTINGS_KEY = 'orails.settings';
  const TICKER_HIDDEN_KEY = 'orails.tickerHidden';
  const SEEN_KEY = 'orails.seenEvents';
  const POLL_MS = 60000;

  const $ = (id) => document.getElementById(id);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function readSettings() {
    try {
      return Object.assign(
        { ticker: true, autoOpen: true, tickerSpeed: 'normal' },
        JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
      );
    } catch (err) {
      return { ticker: true, autoOpen: true, tickerSpeed: 'normal' };
    }
  }

  function readSeen() {
    try {
      const value = JSON.parse(sessionStorage.getItem(SEEN_KEY) || '[]');
      return new Set(Array.isArray(value) ? value.map(String) : []);
    } catch (err) {
      return new Set();
    }
  }

  function rememberSeen(id) {
    const seen = readSeen();
    seen.add(String(id));
    try {
      sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-60)));
    } catch (err) {}
  }

  const state = {
    events: [],
    signature: '',
    current: null,
    lastFocus: null,
    autoOpened: false
  };

  /* ---------------- Ticker ---------------- */

  const ticker = $('eventTicker');
  const track = $('tickerTrack');
  const tagText = $('tickerTagText');
  const tickerSlotMobile = $('tickerSlotMobile');
  const tickerSlotDesktop = $('tickerSlotDesktop');
  const mobileMq = window.matchMedia('(max-width: 760px)');

  // On desktop the banner lives inside the sidebar; on mobile it stays in the
  // strip below the top bar so it remains visible above the map.
  function placeTicker() {
    const slot = mobileMq.matches ? tickerSlotMobile : tickerSlotDesktop;
    if (slot && ticker.parentElement !== slot) slot.appendChild(ticker);
  }

  placeTicker();
  if (mobileMq.addEventListener) {
    mobileMq.addEventListener('change', () => {
      placeTicker();
      syncMapSize();
    });
  } else if (mobileMq.addListener) {
    mobileMq.addListener(() => {
      placeTicker();
      syncMapSize();
    });
  }

  function tickerLabel(events) {
    const categories = new Set(events.map((e) => String(e.category || 'event').toLowerCase()));
    let label;
    if (categories.size === 1) {
      const only = [...categories][0];
      if (only === 'heritage') label = 'HERITAGE';
      else if (only === 'rare') label = 'RARE';
      else label = 'EVENT';
    } else if (categories.has('rare') && categories.has('heritage')) {
      label = 'HERITAGE & RARE';
    } else {
      label = 'EVENTS';
    }
    return `${events.length} ${label}`;
  }

  function tickerDuration(events, copies = 1) {
    const speed = readSettings().tickerSpeed || 'normal';
    const chars = events.reduce(
      (sum, e) => sum + String(e.banner || e.title || '').length + 12, 0
    ) * copies;
    const base = Math.max(20, chars / 7.5);
    if (speed === 'slow') return base * 1.45;
    if (speed === 'fast') return base * 0.65;
    return base;
  }

  function syncMapSize() {
    // The ticker changes the workspace height; Leaflet caches its container size.
    window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  function renderTicker() {
    const settings = readSettings();
    let hidden = false;
    try { hidden = sessionStorage.getItem(TICKER_HIDDEN_KEY) === '1'; } catch (err) {}
    const events = state.events;
    const mixed = new Set(events.map((e) => String(e.category || 'event'))).size > 1;

    if (!events.length || settings.ticker === false || hidden) {
      ticker.hidden = true;
      const changed = document.body.classList.contains('has-ticker');
      document.body.classList.remove('has-ticker');
      if (changed) syncMapSize();
      return;
    }

    const signature = JSON.stringify(events.map((e) => [e.id, e.banner, e.category]));
    if (signature !== state.signature) {
      state.signature = signature;
      tagText.textContent = tickerLabel(events);

      const items = events.map((event) => (
        `<button class="ticker-item" type="button" data-event-id="${esc(event.id)}">` +
        (mixed ? `<span class="ticker-cat">${esc((event.category || 'event').toUpperCase())}</span>` : '') +
        (Number(event.interest_score) ? `<span class="ticker-score">${esc(event.interest_score)}/10</span>` : '') +
        `<span>${esc(event.banner || event.title)}</span>` +
        `<span class="ticker-more">More info</span>` +
        `</button>`
      )).join('');

      // Two identical runs keep the loop seamless. Repeat the items inside each
      // run when the total content is shorter than a wide viewport.
      const copies = events.length === 1 ? 2 : 1;
      const runItems = items.repeat(copies);
      track.innerHTML =
        `<div class="ticker-run" aria-hidden="false">${runItems}</div>` +
        `<div class="ticker-run" aria-hidden="true">${runItems}</div>`;

      track.style.setProperty(
        '--ticker-duration',
        `${tickerDuration(events, copies).toFixed(1)}s`
      );
    }

    ticker.hidden = false;
    if (!document.body.classList.contains('has-ticker')) {
      document.body.classList.add('has-ticker');
      syncMapSize();
    }
  }

  function hideTicker() {
    try {
      sessionStorage.setItem(TICKER_HIDDEN_KEY, '1');
    } catch (err) {}
    ticker.hidden = true;
    document.body.classList.remove('has-ticker');
    syncMapSize();
  }

  if ($('tickerHide')) {
    $('tickerHide').addEventListener('click', hideTicker);
  }

  track.addEventListener('click', (event) => {
    const button = event.target.closest('[data-event-id]');
    if (!button) return;
    const id = button.dataset.eventId;
    const found = state.events.find((item) => String(item.id) === String(id));
    if (found) openEvent(found);
  });

  /* ---------------- Popup ---------------- */

  const modal = $('eventModal');

  function categoryLabel(category) {
    const value = String(category || 'event').toLowerCase();
    if (value === 'heritage') return 'HERITAGE EVENT';
    if (value === 'rare') return 'RARE EVENT';
    return 'RAIL EVENT';
  }

  function eventVehicleMatches(event) {
    try {
      if (typeof window.orailsFindEventVehicles === 'function') {
        return window.orailsFindEventVehicles(event) || [];
      }
    } catch (err) {}
    return [];
  }

  function showFleetInfo(event) {
    const panel = $('fleetPanel');
    if (!panel) return;

    const score = Number(event.interest_score || 0);
    const rating = Number.isFinite(score) && score > 0
      ? `${score}/10${event.interest_label ? ` · ${event.interest_label}` : ''}`
      : 'Unrated';
    const name = event.fleet || event.vehicle_ref || 'Fleet information';

    const trainPanel = $('trainPanel');
    if (trainPanel) trainPanel.hidden = true;

    $('fpBadge').textContent = score > 0 ? `${score}/10` : '—';
    if (score >= 10) $('fpBadge').dataset.tier = 'mythic';
    else if (score >= 8) $('fpBadge').dataset.tier = 'legendary';
    else if (score >= 6) $('fpBadge').dataset.tier = 'rare';
    else $('fpBadge').dataset.tier = 'common';

    $('fpName').textContent = name;
    $('fpFamily').textContent = event.fleet_family || 'Sydney fleet';
    $('fpRating').textContent = rating;
    $('fpSummary').textContent = event.summary || event.banner || '';
    $('fpFleet').textContent = name;
    $('fpFleetFamily').textContent = event.fleet_family || '—';
    $('fpRarity').textContent = event.fleet_rarity || '—';
    $('fpInterest').textContent = rating;
    $('fpStatus').textContent = 'This fleet is not on the map right now.';

    panel.hidden = false;
    if ($('sideHeadTitle')) $('sideHeadTitle').textContent = 'Fleet information';
    if (typeof window.orailsSetSidebarState === 'function') {
      window.orailsSetSidebarState('expanded');
    }
    window.dispatchEvent(new CustomEvent('orails:fleet-open'));
  }

  function closeFleetInfo() {
    const panel = $('fleetPanel');
    if (!panel) return;
    panel.hidden = true;
    if ($('sideHeadTitle')) $('sideHeadTitle').textContent = 'Network overview';
    window.dispatchEvent(new CustomEvent('orails:fleet-close'));
  }

  function openEvent(event) {
    state.current = event;
    state.lastFocus = document.activeElement;

    $('eventCategory').textContent = categoryLabel(event.category);
    $('eventAiBadge').hidden = !event.ai;
    $('eventTitle').textContent = event.title || 'Rail event';

    const meta = [];
    if (event.date_text) meta.push(`<span class="event-chip">📅 ${esc(event.date_text)}</span>`);
    if (event.location) meta.push(`<span class="event-chip">📍 ${esc(event.location)}</span>`);
    if (event.fleet) meta.push(`<span class="event-chip">🚆 ${esc(event.fleet)}</span>`);
    const score = Number(event.interest_score);
    if (Number.isFinite(score) && score > 0) {
      const label = event.interest_label ? ` · ${esc(event.interest_label)}` : '';
      meta.push(`<span class="event-chip event-rating">★ ${esc(score)}/10${label}</span>`);
    }
    if (event.source) meta.push(`<span class="event-chip">🔗 ${esc(event.source)}</span>`);
    $('eventMeta').innerHTML = meta.join('');

    $('eventSummary').textContent = event.summary || '';

    const more = $('eventMore');
    if (event.url) {
      more.href = event.url;
      more.hidden = false;
    } else {
      more.hidden = true;
    }

    const track = $('eventTrack');
    const info = $('eventInfo');
    const matches = eventVehicleMatches(event);
    if (matches.length) {
      track.hidden = false;
      track.textContent = matches.length === 1
        ? 'Track vehicle'
        : `Track vehicle (${matches.length})`;
      info.hidden = true;
      track.onclick = () => {
        const vehicleId = matches[0].id;
        closeEvent();
        if (typeof window.orailsTrackVehicle === 'function') {
          window.orailsTrackVehicle(vehicleId);
        }
      };
    } else if (event.fleet || event.vehicle_ref) {
      track.hidden = true;
      info.hidden = false;
      info.onclick = () => {
        closeEvent();
        showFleetInfo(event);
      };
    } else {
      track.hidden = true;
      info.hidden = true;
    }

    modal.hidden = false;
    document.body.classList.add('event-open');
    requestAnimationFrame(() => modal.classList.add('open'));

    const closeButton = $('eventClose');
    if (closeButton) closeButton.focus({ preventScroll: true });
    rememberSeen(event.id);
  }

  function closeEvent() {
    if (modal.hidden) return;
    modal.classList.remove('open');
    document.body.classList.remove('event-open');
    window.setTimeout(() => {
      if (!modal.classList.contains('open')) modal.hidden = true;
    }, 180);
    if (state.lastFocus && document.contains(state.lastFocus)) {
      try { state.lastFocus.focus({ preventScroll: true }); } catch (err) {}
    }
    state.current = null;
  }

  modal.addEventListener('click', (event) => {
    if (event.target.closest('[data-event-close]') || event.target.id === 'eventDismiss') {
      closeEvent();
      return;
    }
    if (event.target.closest('.event-more')) rememberSeen(state.current && state.current.id);
  });

  $('eventClose').addEventListener('click', closeEvent);
  if ($('fpClose')) $('fpClose').addEventListener('click', closeFleetInfo);
  if ($('fpDone')) $('fpDone').addEventListener('click', closeFleetInfo);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.hidden) closeEvent();
  });

  /* ---------------- Loading ---------------- */

  function maybeAutoOpen() {
    const settings = readSettings();
    if (!settings.autoOpen || state.autoOpened || !state.events.length) return;
    if (document.body.classList.contains('event-open')) return;

    const seen = readSeen();
    const now = Math.floor(Date.now() / 1000);
    const fresh = state.events.find((event) => {
      if (seen.has(String(event.id))) return false;
      const published = Number(event.published_at || 0);
      return !published || now - published < 7 * 24 * 3600;
    });
    if (!fresh) return;

    state.autoOpened = true;
    window.setTimeout(() => openEvent(fresh), 1400);
  }

  async function loadEvents() {
    try {
      const response = await fetch('/api/events', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      const events = Array.isArray(data.events) ? data.events : [];
      state.events = events;
      renderTicker();
      maybeAutoOpen();
    } catch (err) {
      // Events are optional; keep the map usable when the endpoint is missing.
    }
  }

  // React to settings changes made in another tab.
  window.addEventListener('storage', (event) => {
    if (event.key === SETTINGS_KEY) {
      let tickerOn = true;
      try { tickerOn = JSON.parse(event.newValue || '{}').ticker !== false; } catch (err) {}
      if (event.newValue && tickerOn) {
        try { sessionStorage.removeItem(TICKER_HIDDEN_KEY); } catch (err) {}
        state.signature = '';
      }
      renderTicker();
    }
  });

  loadEvents();
  window.setInterval(loadEvents, POLL_MS);
})();
