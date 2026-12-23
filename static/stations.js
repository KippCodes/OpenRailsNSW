// Station information: search, map markers and the station panel.
// Loaded after app.js and reuses its globals (map, markers, $, esc, selectVehicle, tripVehicleIds).
(() => {
  const TZ = 'Australia/Sydney';
  const MIN_MARKER_ZOOM = 11;
  const POLL_MS = 15000;
  const mapSettings = window.ORailsMapSettings ? window.ORailsMapSettings.read() : {};
  function stationsEnabled() {
    if (window.ORailsMapSettings) return window.ORailsMapSettings.read().stations !== false;
    return mapSettings.stations !== false;
  }

  // ---------- glowing station areas ----------

  const STATION_BASE_HALF_LENGTH_M = 96;
  const STATION_LINE_HALF_LENGTH_M = 8;
  const STATION_PLATFORM_HALF_LENGTH_M = 10;
  const STATION_MIN_HALF_LENGTH_M = 112;
  const STATION_MAX_HALF_LENGTH_M = 225;
  const STATION_BASE_HALF_WIDTH_M = 34;
  const STATION_LINE_HALF_WIDTH_M = 3;
  const STATION_PLATFORM_HALF_WIDTH_M = 5;
  const STATION_MIN_HALF_WIDTH_M = 46;
  const STATION_MAX_HALF_WIDTH_M = 132;
  const STATION_CAP_POINTS = 22;
  const stationLayer = L.layerGroup();
  const stationBearingCache = new Map();
  const stationRegions = new Map();
  let stationRenderer = null;
  let stationPaneReady = false;
  let popupSeq = 0;
  let stations = [];
  let openId = null;
  let activeTab = 'trains';
  let detail = null;
  let requestSeq = 0;
  let toastTimer = null;
  let osmDetail = null;
  let osmStatus = 'idle';
  let osmError = null;
  let osmSeq = 0;
  const osmCache = new Map();
  const expandedTrips = new Set();

  const panel = $('stationPanel');
  const body = $('stBody');
  const foot = $('stFoot');
  const searchBox = $('stationSearch');
  const searchInput = $('stationSearchInput');
  const results = $('stationResults');

  // ---------- formatting helpers ----------

  function clock(epoch) {
    if (!epoch) return '—';
    return new Date(epoch * 1000).toLocaleTimeString('en-AU', {
      hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ
    });
  }

  function dateTime(epoch) {
    if (!epoch) return '—';
    return new Date(epoch * 1000).toLocaleString('en-AU', {
      weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ
    });
  }

  function due(seconds) {
    if (seconds <= 30) return 'Now';
    const minutes = Math.round(seconds / 60);
    return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }

  function delayInfo(seconds) {
    if (seconds == null) return { text: 'Live time', cls: 'unknown' };
    const minutes = Math.round(Math.abs(seconds) / 60);
    if (Math.abs(seconds) < 60) return { text: 'On time', cls: 'ontime' };
    if (seconds > 0) return { text: `${minutes} min late`, cls: minutes >= 10 ? 'verylate' : 'late' };
    return { text: `${minutes} min early`, cls: 'early' };
  }

  function chip(name, color, textColor) {
    const hex = /^[0-9a-f]{6}$/i;
    const style = hex.test(color || '')
      ? ` style="background:#${color};color:#${hex.test(textColor || '') ? textColor : 'ffffff'}"`
      : '';
    return `<span class="line-chip"${style}>${esc(name)}</span>`;
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3500);
  }

  // ---------- station areas and search ----------

  function ensureStationPane() {
    if (stationPaneReady) return;
    if (!map.getPane('stationPane')) {
      map.createPane('stationPane');
      map.getPane('stationPane').style.zIndex = 390;
    }
    stationRenderer = L.svg({ pane: 'stationPane' });
    stationPaneReady = true;
  }

  function stationPlatformCount(station) {
    if (Array.isArray(station.platforms)) return station.platforms.length;
    const count = Number(station.platforms);
    return Number.isFinite(count) ? count : 0;
  }

  function stationHalfLength(station) {
    const lineCount = (station.lines || []).length;
    const platformCount = stationPlatformCount(station);
    return Math.min(
      STATION_MAX_HALF_LENGTH_M,
      Math.max(
        STATION_MIN_HALF_LENGTH_M,
        STATION_BASE_HALF_LENGTH_M +
          lineCount * STATION_LINE_HALF_LENGTH_M +
          platformCount * STATION_PLATFORM_HALF_LENGTH_M
      )
    );
  }

  function stationHalfWidth(station) {
    const lineCount = (station.lines || []).length;
    const platformCount = stationPlatformCount(station);
    return Math.min(
      STATION_MAX_HALF_WIDTH_M,
      Math.max(
        STATION_MIN_HALF_WIDTH_M,
        STATION_BASE_HALF_WIDTH_M +
          lineCount * STATION_LINE_HALF_WIDTH_M +
          platformCount * STATION_PLATFORM_HALF_WIDTH_M
      )
    );
  }

  // Orient each station along the tracks by looking at nearby stations. At a
  // junction the neighbours point in two directions, so pick the best-supported
  // direction cluster first, then average members of that cluster with
  // double-angle weights (opposite directions describe the same track).
  function stationBearing(station) {
    if (stationBearingCache.has(station.id)) return stationBearingCache.get(station.id);
    const lat = Number(station.latitude);
    const lon = Number(station.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      stationBearingCache.set(station.id, 0);
      return 0;
    }
    const rows = [];
    stations.forEach(other => {
      if (!other || other.id === station.id) return;
      const otherLat = Number(other.latitude);
      const otherLon = Number(other.longitude);
      if (!Number.isFinite(otherLat) || !Number.isFinite(otherLon)) return;
      const midLat = ((lat + otherLat) / 2) * Math.PI / 180;
      const east = (otherLon - lon) * 111320 * Math.cos(midLat);
      const north = (otherLat - lat) * 110540;
      const distance = Math.hypot(east, north);
      if (distance < 40) return;
      rows.push({ distance, bearing: Math.atan2(east, north) });
    });
    rows.sort((a, b) => a.distance - b.distance);
    const nearest = rows.slice(0, 8);
    if (!nearest.length) {
      stationBearingCache.set(station.id, 0);
      return 0;
    }

    const clusterLimit = (32 * Math.PI) / 180;
    const angleDiff = (a, b) => {
      const deg = Math.abs((a * 180 / Math.PI) - (b * 180 / Math.PI)) % 180;
      return Math.min(deg, 180 - deg) * Math.PI / 180;
    };
    let best = null;
    nearest.forEach(candidate => {
      const members = nearest.filter(row => angleDiff(row.bearing, candidate.bearing) <= clusterLimit);
      const weight = members.reduce((sum, row) => sum + 1 / (row.distance + 150), 0);
      if (!best || weight > best.weight) best = { weight, members };
    });
    const members = best ? best.members : nearest;

    let eastSum = 0;
    let northSum = 0;
    let weightSum = 0;
    members.forEach(({ distance, bearing }) => {
      const weight = 1 / (distance + 150);
      eastSum += weight * Math.cos(bearing * 2);
      northSum += weight * Math.sin(bearing * 2);
      weightSum += weight;
    });
    const bearing = weightSum ? Math.atan2(northSum, eastSum) / 2 : 0;
    stationBearingCache.set(station.id, bearing);
    return bearing;
  }

  // A clean stadium/pill aligned with the tracks: two straight sides and two
  // rounded ends. Larger stations get a wider, less elongated shape.
  function stationCapsule(station, halfLength, halfWidth) {
    const lat = Number(station.latitude);
    const lon = Number(station.longitude);
    const bearing = stationBearing(station);
    const cosLat = Math.cos(lat * Math.PI / 180);
    const axisEast = Math.sin(bearing);
    const axisNorth = Math.cos(bearing);
    const sideEast = Math.cos(bearing);
    const sideNorth = -Math.sin(bearing);
    const straight = Math.max(0, halfLength - halfWidth);
    const points = [];

    for (let i = 0; i <= STATION_CAP_POINTS; i++) {
      const angle = -Math.PI / 2 + (i / STATION_CAP_POINTS) * Math.PI;
      points.push([
        straight + halfWidth * Math.cos(angle),
        halfWidth * Math.sin(angle)
      ]);
    }
    for (let i = 0; i <= STATION_CAP_POINTS; i++) {
      const angle = Math.PI / 2 + (i / STATION_CAP_POINTS) * Math.PI;
      points.push([
        -straight + halfWidth * Math.cos(angle),
        halfWidth * Math.sin(angle)
      ]);
    }

    return points.map(([along, across]) => {
      const east = along * axisEast + across * sideEast;
      const north = along * axisNorth + across * sideNorth;
      return [
        lat + north / 110540,
        lon + east / (111320 * cosLat)
      ];
    });
  }

  function areaStyle(selected) {
    return selected
      ? { color: '#ffe29a', weight: 3.2, opacity: 1, fillColor: '#ffc24d', fillOpacity: 0.3 }
      : { color: '#ffb020', weight: 2.2, opacity: 0.95, fillColor: '#ffb020', fillOpacity: 0.15 };
  }

  function syncStationLayer() {
    const enabled = stationsEnabled();
    const show = enabled && map.getZoom() >= MIN_MARKER_ZOOM;
    if (show && !map.hasLayer(stationLayer)) stationLayer.addTo(map);
    if (!show && map.hasLayer(stationLayer)) map.removeLayer(stationLayer);
    const legendStations = $('legendStations');
    if (legendStations) legendStations.hidden = !enabled;
  }

  function buildAreas() {
    ensureStationPane();
    stationLayer.clearLayers();
    stationRegions.clear();
    stationBearingCache.clear();

    stations.forEach(s => {
      const selected = s.id === openId;
      const layer = L.polygon(stationCapsule(s, stationHalfLength(s), stationHalfWidth(s)), Object.assign({
        renderer: stationRenderer,
        interactive: true,
        bubblingMouseEvents: false,
        smoothFactor: 0.5,
        lineCap: 'round',
        lineJoin: 'round',
        className: `station-area${selected ? ' is-selected' : ''}`
      }, areaStyle(selected)));

      layer.bindTooltip(esc(s.name), {
        direction: 'top',
        offset: [0, -4],
        className: 'infra-tooltip tip-station',
        opacity: 1,
        sticky: true
      });
      layer.on('click', event => {
        L.DomEvent.stopPropagation(event);
        openStationPopup(s, event.latlng || layer.getCenter());
      });

      stationLayer.addLayer(layer);
      stationRegions.set(s.id, { layer, station: s });
    });

    syncStationLayer();
  }

  function highlightSelected() {
    stationRegions.forEach(({ layer }, id) => {
      const selected = id === openId;
      layer.setStyle(areaStyle(selected));
      const el = typeof layer.getElement === 'function' ? layer.getElement() : null;
      if (el) el.classList.toggle('is-selected', selected);
      if (selected) layer.bringToFront();
    });
  }

  // ---------- station popup (OpenStreetMap / OpenRailwayMap style) ----------

  const STATION_ROUTE_NAMES = {
    T1: 'North Shore & Western Line',
    T2: 'Leppington & Inner West Line',
    T3: 'Liverpool & Inner West Line',
    T4: 'Eastern Suburbs & Illawarra Line',
    T5: 'Cumberland Line',
    T6: 'Lidcombe & Bankstown Line',
    T7: 'Olympic Park Line',
    T8: 'Airport & South Line',
    T9: 'Northern Line',
    CCN: 'Central Coast & Newcastle Line',
    BMT: 'Blue Mountains Line',
    SCO: 'South Coast Line',
    SHL: 'Southern Highlands Line',
    HUN: 'Hunter Line',
    REG: 'NSW TrainLink Regional',
    WST: 'Dubbo XPT'
  };

  // OpenStreetMap element icons (node / way / relation), same artwork as OpenRailwayMap.
  function osmTypeIcon(type) {
    const frame = '<rect x="7" y="7" width="242" height="242" rx="32" fill="none" stroke="#000" stroke-width="12"/>';
    if (type === 'way') {
      return '<svg viewBox="0 0 256 256" aria-hidden="true">'
        + '<rect x="7" y="7" width="242" height="242" rx="32" fill="#fff"/>'
        + '<path d="M169 58 L57 145 L195 199" fill="none" stroke="#ccc" stroke-width="16"/>'
        + '<circle cx="169" cy="58" r="24" fill="#000"/><circle cx="57" cy="145" r="24" fill="#000"/><circle cx="195" cy="199" r="24" fill="#000"/>'
        + frame + '</svg>';
    }
    if (type === 'relation') {
      return '<svg viewBox="0 0 256 256" aria-hidden="true">'
        + '<rect x="7" y="7" width="242" height="242" rx="32" fill="#fff"/>'
        + '<path d="M68 68 L196 62 M68 68 L196 142 M68 68 L62 196 M68 68 L142 196" fill="none" stroke="#ccc" stroke-width="16"/>'
        + '<circle cx="196" cy="62" r="24" fill="#000"/><circle cx="196" cy="142" r="24" fill="#000"/><circle cx="62" cy="196" r="24" fill="#000"/><circle cx="142" cy="196" r="24" fill="#000"/>'
        + '<circle cx="68" cy="68" r="32" fill="#bee6be" stroke="#000" stroke-width="8"/>'
        + frame + '</svg>';
    }
    return '<svg viewBox="0 0 256 256" aria-hidden="true">'
      + '<rect x="7" y="7" width="242" height="242" rx="32" fill="#fff"/>'
      + '<circle cx="128" cy="128" r="24" fill="#bee6be" stroke="#000" stroke-width="10"/>'
      + frame + '</svg>';
  }

  function stationRouteName(line) {
    const code = String((line && line.short_name) || '').trim().toUpperCase();
    if (STATION_ROUTE_NAMES[code]) return STATION_ROUTE_NAMES[code];
    return String((line && (line.long_name || line.short_name)) || 'Route').trim();
  }

  function stationRouteColor(line) {
    const color = String((line && line.color) || '').trim().replace(/^#/, '');
    return /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : '#6c757d';
  }

  function stationRouteSwatchColor(color) {
    const value = String(color || '').trim();
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return value;
    if (/^(?:rgb|hsl)a?\([\d\s.,%deg+-]+\)$/i.test(value)) return value;
    return '#6c757d';
  }

  function stationRoutesHtml(routes) {
    if (!routes.length) return '';
    const items = routes.map(route => `
      <li class="sp-route"><span class="sp-route-dot" style="background-color:${stationRouteSwatchColor(route.color)}"></span><span class="sp-route-name">${esc(route.label || 'Route')}</span></li>`).join('');
    return `
      <div class="sp-routes-block">
        <span class="sp-routes-title">Routes (${routes.length}):</span>
        <ul class="sp-routes">${items}</ul>
      </div>`;
  }

  function stationPopupRoutes(osm, detailLines, station) {
    if (osm && Array.isArray(osm.station_routes) && osm.station_routes.length) {
      return osm.station_routes
        .map(route => ({
          label: String((route && route.label) || '').trim(),
          color: route && route.color
        }))
        .filter(route => route.label);
    }
    const lines = detailLines.length
      ? detailLines
      : (station.lines || []).map(short_name => ({ short_name }));
    return lines.map(line => ({
      label: stationRouteName(line),
      color: stationRouteColor(line)
    }));
  }

  function referenceLabel(key) {
    const raw = String(key || '').trim();
    const labels = {
      'railway-ref': 'Railway reference',
      'railway:ref': 'Railway reference',
      ref: 'Reference',
      uic: 'UIC',
      uic_ref: 'UIC',
      'uic-ref': 'UIC'
    };
    const mapped = labels[raw.toLowerCase()];
    if (mapped) return mapped;
    const words = raw.replace(/[:_-]+/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Reference';
  }

  function osmReferenceText(references) {
    return Object.entries(references || {})
      .filter(([, value]) => String(value ?? '').trim() !== '')
      .map(([key, value]) => `${esc(referenceLabel(key))} ${esc(value)}`)
      .join(' &bull;&nbsp;');
  }

  function stationChip(label, valueHtml) {
    return `<span class="sp-chip"><strong>${esc(label)}:</strong> ${valueHtml}</span>`;
  }

  function stationWikiLabel(entry) {
    return String(entry || '').replace(/^[a-z-]{2,12}:/i, '').replace(/_/g, ' ').trim();
  }

  function stationOsmHtml(osm) {
    if (!osm) return '';
    const osmType = String(osm.osm_type || 'node').toLowerCase();
    const osmId = String(osm.osm_id || '');
    const viewUrl = osm.view_url || `https://www.openstreetmap.org/${encodeURIComponent(osmType)}/${encodeURIComponent(osmId)}`;
    const editUrl = osm.edit_url || `https://www.openstreetmap.org/edit?editor=id&${encodeURIComponent(osmType)}=${encodeURIComponent(osmId)}`;

    const photo = osm.photo
      ? `<a class="sp-photo-link" href="${esc(osm.photo)}" target="_blank" rel="noopener noreferrer" title="Station photo">
          <img class="sp-photo" src="${esc(osm.photo)}" alt="${esc(osm.name || '')}" referrerpolicy="no-referrer" onerror="this.closest('.sp-photo-link').remove()">
          <span class="sp-photo-copy" title="Photo from Wikimedia Commons">&copy;</span>
        </a>`
      : '';

    const chips = [];
    const stationKind = String(osm.station || osm.feature || 'station').trim().toLowerCase();
    const stationState = String(osm.state || 'present').trim().toLowerCase();
    chips.push(stationChip('Type', esc(stationKind)));
    chips.push(stationChip('State', esc(stationState)));
    const refs = osmReferenceText(osm.references);
    if (refs) chips.push(stationChip('References', refs));
    const operators = asList(osm.operator);
    if (operators.length) chips.push(stationChip('Operator', esc(operators.join(', '))));
    const owners = asList(osm.owner);
    if (owners.length) chips.push(stationChip('Owner', esc(owners.join(', '))));
    const networks = asList(osm.network);
    if (networks.length) chips.push(stationChip('Network', esc(networks.join(', '))));
    const wikidata = asList(osm.wikidata);
    if (wikidata.length) {
      const links = wikidata.map(id =>
        `<a class="sp-link" href="https://www.wikidata.org/wiki/${encodeURIComponent(id)}" target="_blank" rel="noopener noreferrer">${esc(id)}</a>`
      ).join(', ');
      chips.push(stationChip('Wikidata', links));
    }
    const commons = asList(osm.wikimedia_commons);
    if (commons.length) {
      const links = commons.map(entry => {
        const label = String(entry).replace(/^(File|Category):/i, '').replace(/_/g, ' ');
        return `<a class="sp-link" href="https://commons.wikimedia.org/wiki/${encodeURIComponent(entry)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
      }).join(', ');
      chips.push(stationChip('Wikimedia', links));
    }
    const wikipedia = asList(osm.wikipedia);
    if (wikipedia.length) {
      const links = wikipedia.map(entry => {
        const href = wikipediaHref(entry);
        const label = stationWikiLabel(entry);
        return href
          ? `<a class="sp-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`
          : esc(label);
      }).join(', ');
      chips.push(stationChip('Wikipedia', links));
    }

    return `
      <div class="sp-osm-row">
        <div class="sp-osm-id" title="OpenStreetMap ${esc(osmType)} ID">
          <span class="sp-osm-type" aria-label="OSM ${esc(osmType)}">${osmTypeIcon(osmType)}</span>
          <code class="sp-osm-code">${esc(osmId)}</code>
        </div>
        <a class="sp-osm-btn" href="${esc(viewUrl)}" target="_blank" rel="noopener noreferrer" title="View source">View</a>
        <a class="sp-osm-btn" href="${esc(editUrl)}" target="_blank" rel="noopener noreferrer" title="Edit source">Edit</a>
      </div>
      ${photo}
      <div class="sp-chips">${chips.join(' ')}</div>`;
  }

  function stationPopupHtml(station, state) {
    const osm = state && state.osm;
    const detailLines = state && state.detail && Array.isArray(state.detail.lines)
      ? state.detail.lines
      : [];
    let body = '';
    if (osm) {
      body = stationOsmHtml(osm);
    } else if (state && state.osmDone) {
      body = `<div class="sp-osm-state error">${esc(state.osmError || 'OpenStreetMap details are unavailable for this station right now.')}</div>`;
    } else {
      body = '<div class="sp-osm-state">Loading OpenStreetMap details&hellip;</div>';
    }
    if (state && state.detailError && !detailLines.length) {
      body += `<div class="sp-osm-state error">${esc(state.detailError)}</div>`;
    }
    const routes = stationPopupRoutes(osm, detailLines, station);
    return `
      <div class="popup-station sp-station">
        <div class="sp-eyebrow">Station</div>
        <button type="button" class="sp-name" data-station-more="${esc(station.id)}" title="Open station details and live trains">${esc(station.name)}</button>
        ${body}
        ${stationRoutesHtml(routes)}
      </div>`;
  }

  function openStationPopup(station, latlng) {
    const seq = ++popupSeq;
    const cachedOsm = osmCache.get(station.id) || null;
    const state = {
      detail: detail && detail.station && detail.station.id === station.id ? detail : null,
      osm: cachedOsm,
      osmDone: !!cachedOsm,
      osmError: null,
      detailDone: false,
      detailError: null
    };
    let lastHtml = stationPopupHtml(station, state);
    const popup = L.popup(Object.assign(popupOptions(240), { className: 'sp-leaflet-popup' }))
      .setLatLng(latlng)
      .setContent(lastHtml);
    map.openPopup(popup);

    const syncAfterPhoto = () => {
      const img = popup.getElement()?.querySelector('.sp-photo');
      if (!img || img.complete) return;
      const sync = () => {
        if (seq === popupSeq && map.hasLayer(popup)) popup.update();
      };
      img.addEventListener('load', sync, { once: true });
      img.addEventListener('error', sync, { once: true });
    };
    syncAfterPhoto();

    const refresh = () => {
      if (seq !== popupSeq || !map.hasLayer(popup)) return;
      const html = stationPopupHtml(station, state);
      if (html === lastHtml) return;
      lastHtml = html;
      popup.setContent(html);
      popup.update();
      syncAfterPhoto();
    };

    fetch(`/api/stations/${encodeURIComponent(station.id)}`, { cache: 'no-store' })
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        return { ok: response.ok, status: response.status, payload };
      })
      .then(({ ok, status, payload }) => {
        if (seq !== popupSeq) return;
        if (ok) state.detail = payload;
        else state.detailError = payload.message || `Server returned ${status}`;
        state.detailDone = true;
        refresh();
      })
      .catch(err => {
        if (seq !== popupSeq) return;
        state.detailError = err.message || 'Station details are unavailable.';
        state.detailDone = true;
        refresh();
      });

    if (!cachedOsm) {
      fetch(`/api/stations/${encodeURIComponent(station.id)}/osm`, { cache: 'no-store' })
        .then(async response => {
          const payload = await response.json().catch(() => ({}));
          return { ok: response.ok, status: response.status, payload };
        })
        .then(({ ok, status, payload }) => {
          if (seq !== popupSeq) return;
          const osm = payload.osm || null;
          state.osm = osm;
          state.osmDone = true;
          if (ok && osm) osmCache.set(station.id, osm);
          else if (!ok) state.osmError = payload.message || `Server returned ${status}`;
          refresh();
        })
        .catch(err => {
          if (seq !== popupSeq) return;
          state.osmError = err.message || 'OpenStreetMap details are unavailable.';
          state.osmDone = true;
          refresh();
        });
    }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-station-more]');
    if (!button) return;
    const id = button.dataset.stationMore;
    map.closePopup();
    openStation(id);
  });

  async function loadStations() {
    try {
      const response = await fetch('/api/stations');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || `Server returned ${response.status}`);

      stations = data.stations || [];
      searchInput.placeholder = 'Search stations…';
      searchInput.disabled = false;
      buildAreas();

      const wanted = new URLSearchParams(location.hash.slice(1)).get('station');
      if (wanted && stations.some(s => s.id === wanted)) openStation(wanted, { pan: true });
    } catch (err) {
      searchInput.placeholder = 'Stations loading…';
      searchInput.title = err.message;
      setTimeout(loadStations, 10000);
    }
  }

  function renderResults() {
    const query = searchInput.value.trim().toLowerCase();
    if (!query) { results.classList.remove('open'); results.innerHTML = ''; return; }

    const matches = stations
      .filter(s => s.name.toLowerCase().includes(query))
      .sort((a, b) =>
        Number(b.name.toLowerCase().startsWith(query)) - Number(a.name.toLowerCase().startsWith(query)) ||
        a.name.localeCompare(b.name))
      .slice(0, 8);

    results.innerHTML = matches.length
      ? matches.map(s => `
          <button type="button" class="st-result" data-id="${esc(s.id)}">
            <span>${esc(s.name)}</span>
            <small>${esc((s.lines || []).join(' · '))}</small>
          </button>`).join('')
      : '<div class="st-result-empty">No matching stations</div>';
    results.classList.add('open');
  }

  searchInput.addEventListener('input', renderResults);
  searchInput.addEventListener('focus', renderResults);
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      searchInput.value = '';
      renderResults();
      searchInput.blur();
    } else if (event.key === 'Enter') {
      const first = results.querySelector('.st-result');
      if (first) pickResult(first.dataset.id);
    }
  });

  function pickResult(id) {
    searchInput.value = '';
    renderResults();
    searchInput.blur();
    openStation(id, { pan: true });
  }

  results.addEventListener('click', event => {
    const button = event.target.closest('.st-result');
    if (button) pickResult(button.dataset.id);
  });

  document.addEventListener('click', event => {
    if (!searchBox.contains(event.target)) results.classList.remove('open');
  });

  // ---------- panel ----------

  function setTab(tab) {
    activeTab = tab;
    panel.querySelectorAll('.st-tab').forEach(button =>
      button.classList.toggle('active', button.dataset.tab === tab));
    renderBody();
  }

  panel.querySelectorAll('.st-tab').forEach(button =>
    button.addEventListener('click', () => setTab(button.dataset.tab)));

  $('stClose').addEventListener('click', closeStation);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && openId && document.activeElement !== searchInput) closeStation();
  });

  function openStation(id, { pan = false } = {}) {
    const known = stations.find(s => s.id === id);
    if (!known) return;

    openId = id;
    detail = null;
    requestSeq++;
    osmSeq++;
    osmDetail = osmCache.get(id) || null;
    osmError = null;
    osmStatus = osmDetail ? 'ok' : 'idle';
    expandedTrips.clear();
    activeTab = 'trains';
    panel.querySelectorAll('.st-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'trains'));

    $('stName').textContent = known.name;
    $('stLines').innerHTML = (known.lines || []).map(name => chip(name)).join('');
    $('stAlertCount').hidden = true;
    body.innerHTML = '<div class="st-empty">Loading station…</div>';
    foot.textContent = '';
    panel.hidden = false;
    body.scrollTop = 0;
    window.dispatchEvent(new Event('orails:station-open'));

    history.replaceState(null, '', `#station=${encodeURIComponent(id)}`);
    highlightSelected();
    if (pan) map.setView([known.latitude, known.longitude], Math.max(map.getZoom(), 14));

    loadDetail(id);
    if (!osmDetail) loadStationOsm(id);
  }

  function closeStation() {
    openId = null;
    detail = null;
    requestSeq++;
    osmSeq++;
    osmDetail = null;
    osmStatus = 'idle';
    osmError = null;
    expandedTrips.clear();
    panel.hidden = true;
    history.replaceState(null, '', location.pathname + location.search);
    highlightSelected();
  }

  async function loadStationOsm(id, refresh = false) {
    const seq = ++osmSeq;
    osmStatus = 'loading';
    osmError = null;
    osmDetail = null;
    if (activeTab === 'info') renderBody();

    try {
      const query = refresh ? '?refresh=1' : '';
      const response = await fetch(`/api/stations/${encodeURIComponent(id)}/osm${query}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (seq !== osmSeq || id !== openId) return;
      if (!response.ok) throw new Error(data.message || `Server returned ${response.status}`);

      osmDetail = data.osm || null;
      osmStatus = osmDetail ? 'ok' : 'unavailable';
      if (osmDetail) osmCache.set(id, osmDetail);
    } catch (err) {
      if (seq !== osmSeq || id !== openId) return;
      osmError = err.message || 'OpenStreetMap details are unavailable.';
      osmStatus = 'error';
    }

    if (activeTab === 'info') renderBody();
  }

  async function loadDetail(id) {
    const seq = ++requestSeq;
    try {
      const response = await fetch(`/api/stations/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (seq !== requestSeq || id !== openId) return;
      if (!response.ok) throw new Error(data.message || `Server returned ${response.status}`);

      detail = data;
      render();
    } catch (err) {
      if (seq !== requestSeq || id !== openId) return;
      if (detail) {
        foot.textContent = `Couldn't refresh: ${err.message}`;
      } else {
        body.innerHTML = `<div class="st-empty error">${esc(err.message)}</div>`;
      }
    }
  }

  setInterval(() => {
    if (openId && !document.hidden) loadDetail(openId);
  }, POLL_MS);

  // ---------- rendering ----------

  function render() {
    if (!detail) return;

    $('stName').textContent = detail.station.name;
    $('stLines').innerHTML = (detail.lines || [])
      .map(line => chip(line.short_name, line.color, line.text_color)).join('');

    const alertCount = (detail.alerts || []).filter(a => a.active).length;
    const badge = $('stAlertCount');
    badge.hidden = alertCount === 0;
    badge.textContent = alertCount;

    renderBody();

    const rt = detail.realtime || {};
    const problems = [rt.arrivals_error, rt.alerts_error].filter(Boolean);
    foot.textContent = problems.length
      ? problems.join(' · ')
      : `Updated ${clock(rt.arrivals_updated_at || rt.server_time)} · Transport for NSW data`;
    foot.classList.toggle('error', problems.length > 0);
  }

  function renderBody() {
    if (!detail) return;
    const scrollTop = body.scrollTop;

    if (activeTab === 'trains') body.innerHTML = trainsHtml();
    else if (activeTab === 'alerts') body.innerHTML = alertsHtml();
    else body.innerHTML = infoHtml();

    if (activeTab === 'trains') {
      body.querySelectorAll('.st-train-wrap').forEach(wrap => {
        const row = wrap.querySelector('[data-passing-toggle]');
        if (!row || !expandedTrips.has(row.dataset.trip)) return;
        wrap.classList.add('open');
        row.setAttribute('aria-expanded', 'true');
        const detailPanel = wrap.querySelector('.st-train-detail');
        if (detailPanel) detailPanel.hidden = false;
      });
    }

    body.scrollTop = scrollTop;
  }

  function trainsHtml() {
    const arrivals = (detail.arrivals || []).map(a => ({ ...a, _kind: 'arrival' }));
    const passing = (detail.passing || []).map(a => ({ ...a, _kind: 'passing' }));
    const rows = arrivals.concat(passing).sort((a, b) => a.time - b.time);
    const err = (detail.realtime || {}).arrivals_error;

    if (!rows.length) {
      return `<div class="st-empty">${err ? esc(err) : 'No upcoming trains in the live feed for this station.'}</div>`;
    }

    return rows.map(a => a._kind === 'passing' ? passingRow(a) : arrivalRow(a)).join('');
  }

  function arrivalRow(a) {
    const delay = delayInfo(a.delay_seconds);
    const vehicleId = tripVehicleIds.get(a.trip_id);
    const meta = [
      a.platform ? `Platform ${esc(a.platform)}` : null,
      a.set_name && a.set_name !== 'Unknown'
        ? `${esc(a.set_name)}${a.carriages ? ` · ${a.carriages} cars` : ''}` : null,
      a.terminates ? 'Terminates here' : null
    ].filter(Boolean).join(' · ');

    return `
      <div class="st-train ${a.cancelled ? 'cancelled' : ''}">
        <div class="st-train-time">
          <strong>${a.cancelled ? '—' : esc(due(a.due_seconds))}</strong>
          <span>${esc(clock(a.time))}</span>
        </div>
        <div class="st-train-main">
          <div class="st-train-top">
            ${chip(a.route_name, a.route_color, a.route_text_color)}
            <span class="st-dest">${esc(a.destination || 'Unknown destination')}</span>
          </div>
          <div class="st-train-meta">${meta || '&nbsp;'}</div>
          <div class="st-train-status">
            ${a.cancelled
              ? '<span class="st-delay verylate">Cancelled</span>'
              : `<span class="st-delay ${delay.cls}">${esc(delay.text)}</span>${
                  a.delay_seconds ? `<span class="st-sched">sched. ${esc(clock(a.scheduled_time))}</span>` : ''}`}
          </div>
        </div>
        ${vehicleId ? `<button type="button" class="st-track" data-vehicle="${esc(vehicleId)}">Track</button>` : ''}
      </div>`;
  }

  function passingRow(a) {
    const delay = delayInfo(a.delay_seconds);
    const vehicleId = tripVehicleIds.get(a.trip_id);
    const setLine = [
      a.set_name && a.set_name !== 'Unknown' ? a.set_name : null,
      a.category_name || null
    ].filter(Boolean).join(' · ');
    const points = a.calling_points || [];
    const calls = points.map(p => `
      <li class="${p.station_id === detail.station.id ? 'current' : ''}">
        <span class="cp-time">${p.time ? esc(clock(p.time)) : '—'}</span>
        <span class="cp-name">${esc(p.name)}</span>
        ${p.platform ? `<span class="cp-plat">Plat ${esc(p.platform)}</span>` : ''}
      </li>`).join('');

    return `
      <div class="st-train-wrap">
        <div class="st-train st-passing" data-passing-toggle data-trip="${esc(a.trip_id)}" tabindex="0" role="button" aria-expanded="false">
          <div class="st-train-time">
            <strong>${esc(due(a.due_seconds))}</strong>
            <span>${esc(clock(a.time))}</span>
          </div>
          <div class="st-train-main">
            <div class="st-train-top">
              ${chip(a.route_name, a.route_color, a.route_text_color)}
              <span class="st-dest">${esc(a.destination || 'Unknown destination')}</span>
              <span class="st-passing-tag">Passing</span>
            </div>
            <div class="st-train-meta">${esc(setLine || 'Non-revenue service')}</div>
            <div class="st-train-status">
              ${a.service_type ? `<span class="st-service">${esc(a.service_type)}</span>` : ''}
              <span class="st-delay ${delay.cls}">${esc(delay.text)}</span>
            </div>
          </div>
          <button type="button" class="st-expand" aria-label="Show calling points">⌄</button>
        </div>
        <div class="st-train-detail" hidden>
          <div class="st-detail-row"><span>Set</span><span>${esc(a.category_name || a.set_name || 'Unknown')}</span></div>
          <div class="st-detail-row"><span>Service</span><span>${esc(a.service_type || 'Non-revenue')}</span></div>
          <div class="st-detail-row"><span>Runs</span><span>${esc(a.origin || '—')} → ${esc(a.terminus || a.destination || '—')}</span></div>
          <div class="st-detail-row"><span>At ${esc(detail.station.name)}</span><span>${esc(clock(a.time))}${a.platform ? ` · Platform ${esc(a.platform)}` : ''}</span></div>
          <div class="st-detail-title">Where it runs</div>
          <ol class="st-calling">${calls || '<li><span class="cp-name">Calling pattern unavailable</span></li>'}</ol>
          ${vehicleId ? `<button type="button" class="st-track st-track-wide" data-vehicle="${esc(vehicleId)}">Track on map</button>` : ''}
        </div>
      </div>`;
  }

  function alertsHtml() {
    const alerts = detail.alerts || [];
    const err = (detail.realtime || {}).alerts_error;

    if (!alerts.length) {
      return `<div class="st-empty">${err ? esc(err) : 'No current alerts for this station.'}</div>`;
    }

    const scopeLabel = {
      station: 'This station',
      mentioned: 'Mentions this station',
      line: 'Line alert'
    };

    return alerts.map(a => {
      const when = a.active
        ? (a.ends_at ? `Until ${dateTime(a.ends_at)}` : 'Active now')
        : `Starts ${dateTime(a.starts_at)}`;
      const tags = [a.effect, a.cause].filter(Boolean).map(esc).join(' · ');
      const link = a.url && /^https?:\/\//i.test(a.url)
        ? `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">More information ↗</a>` : '';

      return `
        <article class="st-alert ${a.active ? '' : 'upcoming'}">
          <div class="st-alert-tags">
            <span class="st-scope ${esc(a.scope)}">${esc(scopeLabel[a.scope] || a.scope)}</span>
            <span class="st-when">${esc(when)}</span>
          </div>
          <h3>${esc(a.header || 'Service alert')}</h3>
          ${tags ? `<div class="st-alert-meta">${tags}</div>` : ''}
          ${a.description ? `<p>${esc(a.description)}</p>` : ''}
          ${link}
        </article>`;
    }).join('');
  }

  function humanText(value) {
    const raw = String(value ?? '').trim().replace(/_/g, ' ');
    if (!raw) return '';
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  function asList(value) {
    if (value == null) return [];
    const items = Array.isArray(value) ? value : [value];
    const result = [];
    items.forEach(item => {
      String(item ?? '').split(';').forEach(part => {
        const text = part.trim();
        if (text && !result.includes(text)) result.push(text);
      });
    });
    return result;
  }

  function wikipediaHref(entry) {
    const raw = String(entry || '').trim();
    if (!raw) return '';
    const match = raw.match(/^([a-z-]{2,12}):(.+)$/i);
    const lang = match ? match[1].toLowerCase() : 'en';
    const title = (match ? match[2] : raw).trim().replace(/ /g, '_');
    if (!title) return '';
    return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`;
  }

  function osmSectionHtml() {
    if (osmStatus === 'loading' || osmStatus === 'idle') {
      return '<div class="st-osm-state">Loading OpenStreetMap details…</div>';
    }
    if (osmStatus === 'error') {
      return `
        <div class="st-osm-state error">
          ${esc(osmError || 'OpenStreetMap details are unavailable.')}
          <button type="button" class="st-osm-retry" data-retry-osm>Retry</button>
        </div>`;
    }
    if (!osmDetail) {
      return `
        <div class="st-osm-state">
          OpenStreetMap details are not available for this station right now.
          <button type="button" class="st-osm-retry" data-retry-osm>Retry</button>
        </div>`;
    }

    const o = osmDetail;
    const osmType = String(o.osm_type || 'node');
    const osmId = String(o.osm_id || '');
    const viewUrl = o.view_url || `https://www.openstreetmap.org/${encodeURIComponent(osmType)}/${encodeURIComponent(osmId)}`;
    const editUrl = o.edit_url || `https://www.openstreetmap.org/edit?editor=id&${encodeURIComponent(osmType)}=${encodeURIComponent(osmId)}`;
    const photo = o.photo
      ? `<img class="st-osm-photo" src="${esc(o.photo)}" alt="${esc(o.name || detail.station.name)}" loading="lazy" referrerpolicy="no-referrer">`
      : '<div class="st-osm-photo placeholder">No photo available</div>';

    const typeLabel = [
      humanText(o.feature || 'station'),
      humanText(o.station)
    ].filter((value, index, arr) => value && arr.indexOf(value) === index).join(' · ') || 'Station';
    const stateLabel = humanText(o.state || 'present') || 'Present';
    const networks = asList(o.network);
    const operators = asList(o.operator);
    const owners = asList(o.owner);
    const references = Object.entries(o.references || {}).filter(([, value]) => String(value ?? '').trim() !== '');
    const wikidata = asList(o.wikidata);
    const wikipedia = asList(o.wikipedia);
    const notes = [o.description, o.note].map(value => String(value || '').trim()).filter(Boolean);

    const refRows = references.length
      ? references.map(([key, value]) => `
          <div class="st-kv"><span>Reference · ${esc(key)}</span><span>${esc(value)}</span></div>`).join('')
      : '<div class="st-kv"><span>References</span><span>—</span></div>';

    const wikidataLinks = wikidata.length
      ? wikidata.map(id => `<a href="https://www.wikidata.org/wiki/${encodeURIComponent(id)}" target="_blank" rel="noopener noreferrer">${esc(id)} ↗</a>`).join(', ')
      : '—';

    const wikipediaLinks = wikipedia.length
      ? wikipedia.map(entry => {
          const href = wikipediaHref(entry);
          const label = String(entry).replace(/^[a-z-]{2,12}:/i, '').replace(/_/g, ' ');
          return href
            ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`
            : esc(label);
        }).join(', ')
      : '—';

    return `
      <div class="st-osm-card">
        ${photo}
        <div class="st-osm-info">
          <strong class="st-osm-name">${esc(o.name || o.localized_name || detail.station.name)}</strong>
          <span class="st-osm-id">OSM ${esc(osmType)}/${esc(osmId)}</span>
          <div class="st-osm-links">
            <a href="${esc(viewUrl)}" target="_blank" rel="noopener noreferrer">View on OSM ↗</a>
            <a href="${esc(editUrl)}" target="_blank" rel="noopener noreferrer">Edit in iD ↗</a>
          </div>
        </div>
      </div>
      <div class="st-kv"><span>OSM ID</span><span>${esc(osmType)}/${esc(osmId)}</span></div>
      <div class="st-kv"><span>Type</span><span>${esc(typeLabel)}</span></div>
      <div class="st-kv"><span>State</span><span>${esc(stateLabel)}</span></div>
      <div class="st-kv"><span>Network</span><span>${esc(networks.join(', ') || '—')}</span></div>
      <div class="st-kv"><span>Operator</span><span>${esc(operators.join(', ') || '—')}</span></div>
      <div class="st-kv"><span>Owner</span><span>${esc(owners.join(', ') || '—')}</span></div>
      ${refRows}
      <div class="st-kv"><span>Wikidata</span><span>${wikidataLinks}</span></div>
      <div class="st-kv"><span>Wikipedia</span><span>${wikipediaLinks}</span></div>
      ${notes.length ? `<p class="st-osm-note">${esc(notes.join(' · '))}</p>` : ''}
      <div class="st-osm-source">Source: ${esc(o.source || 'OpenStreetMap')}</div>
    `;
  }

  function infoHtml() {
    const s = detail.station;
    const access = s.accessible === true ? ['ok', '♿ Step-free access'] :
      s.accessible === false ? ['no', 'Not step-free'] : ['unknown', 'Accessibility not listed'];

    const platforms = (s.platforms || []).map(p => `
      <div class="st-platform">
        <span>${p.label ? `Platform ${esc(p.label)}` : esc(p.stop_id)}</span>
        <span class="st-access ${p.accessible === true ? 'ok' : p.accessible === false ? 'no' : 'unknown'}">
          ${p.accessible === true ? '♿ Accessible' : p.accessible === false ? 'Not accessible' : '—'}
        </span>
      </div>`).join('');

    const lines = (detail.lines || []).map(line => `
      <div class="st-line-row">
        ${chip(line.short_name, line.color, line.text_color)}
        <span>${esc(line.long_name || '')}</span>
      </div>`).join('');

    return `
      <section class="st-section st-osm-section">
        <div class="st-section-title">OPENSTREETMAP / OPENRAILWAYMAP</div>
        ${osmSectionHtml()}
      </section>
      <section class="st-section">
        <div class="st-section-title">ACCESS</div>
        <div class="st-access big ${access[0]}">${access[1]}</div>
      </section>
      <section class="st-section">
        <div class="st-section-title">PLATFORMS</div>
        ${platforms || '<div class="st-empty small">No platform data.</div>'}
      </section>
      <section class="st-section">
        <div class="st-section-title">ROUTES STOPPING HERE</div>
        ${lines || '<div class="st-empty small">No route data.</div>'}
      </section>
      <section class="st-section">
        <div class="st-section-title">DETAILS</div>
        <div class="st-kv"><span>Station ID</span><span>${esc(s.id)}</span></div>
        <div class="st-kv"><span>OSM ID</span><span>${osmDetail ? `${esc(osmDetail.osm_type || 'node')}/${esc(osmDetail.osm_id)}` : '—'}</span></div>
        <div class="st-kv"><span>Location</span><span>${s.latitude != null ? `${s.latitude.toFixed(5)}, ${s.longitude.toFixed(5)}` : '—'}</span></div>
      </section>`;
  }

  body.addEventListener('click', event => {
    const retryOsm = event.target.closest('[data-retry-osm]');
    if (retryOsm) {
      if (openId) {
        osmCache.delete(openId);
        loadStationOsm(openId, true);
      }
      return;
    }

    const toggle = event.target.closest('[data-passing-toggle]');
    if (toggle && !event.target.closest('.st-track')) {
      const wrap = toggle.closest('.st-train-wrap');
      const panel = wrap.querySelector('.st-train-detail');
      const open = panel.hidden;
      panel.hidden = !open;
      wrap.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
      if (toggle.dataset.trip) {
        if (open) expandedTrips.add(toggle.dataset.trip);
        else expandedTrips.delete(toggle.dataset.trip);
      }
      return;
    }

    const button = event.target.closest('.st-track');
    if (!button) return;

    const id = button.dataset.vehicle;
    const marker = markers.get(id);
    if (!marker || !map.hasLayer(marker)) {
      showToast('That train is hidden by your current filter or not on the map.');
      return;
    }
    selectVehicle(id);
  });

  body.addEventListener('keydown', event => {
    const toggle = event.target.closest('[data-passing-toggle]');
    if (!toggle) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggle.click();
    }
  });

  map.on('zoomend', syncStationLayer);
  window.addEventListener('hashchange', () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('station');
    if (id && id !== openId && stations.some(s => s.id === id)) openStation(id, { pan: true });
  });

  searchInput.disabled = true;
  searchInput.placeholder = 'Loading stations…';
  loadStations();
})();
