
const map = L.map('map', { zoomControl: false }).setView([-33.8688, 151.2093], 12);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19
}).addTo(map);

// At city-wide zoom levels the run-number labels would overlap, so the
// markers collapse to small coloured dots until the user zooms in.
function syncMarkerZoom() {
  document.body.classList.toggle('markers-far', map.getZoom() <= 10);
}

map.on('zoomend', syncMarkerZoom);
syncMarkerZoom();

const markers = new Map();
let selectedId = null;
let selectedFilter = 'all';
let selectedCarriages = 'all';
let tripVehicleIds = new Map();
let vehicleCache = new Map();
let trackedVehicleId = null;
let trackedVehicle = null;
let trackedReceivedAt = 0;
let trackedAgeSeconds = 0;
let trackedRouteLine = null;
let trackedRouteCasing = null;
let trackedRouteEnds = [];
let aiRequestSerial = 0;
let routeRequestSerial = 0;
let lastOpenSidebarState = 'default';

const sidebarMq = window.matchMedia('(max-width: 760px)');

const $ = id => document.getElementById(id);

function esc(value) {
  return String(value ?? '—').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  }[c]));
}



function normalizeColour(value) {
  const raw = String(value ?? '').trim().replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(raw) ? `#${raw.toUpperCase()}` : null;
}

function lineColour(v) {
  return normalizeColour(v.route_color) || '#6F818E';
}

function lineTextColour(value) {
  const colour = normalizeColour(value) || '#6F818E';
  const r = parseInt(colour.slice(1, 3), 16);
  const g = parseInt(colour.slice(3, 5), 16);
  const b = parseInt(colour.slice(5, 7), 16);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.62 ? '#0B1119' : '#FFFFFF';
}

function markerLabel(v) {
  const run = String(v.run_number || '').trim();
  if (run) return run;

  const routeName = String(v.route_name || '').trim();
  const lower = routeName.toLowerCase();
  if (lower.includes('out of service')) return 'OOS';
  if (lower.includes('non revenue')) return 'NR';
  if (lower.includes('empty')) return 'ET';

  for (const candidate of [routeName, String(v.route_id || '').trim()]) {
    if (candidate && candidate.toLowerCase() !== 'none' && candidate.length <= 5) {
      return candidate;
    }
  }
  return '';
}

function markerIcon(v) {
  const label = markerLabel(v);
  const colour = lineColour(v);
  const textColour = lineTextColour(colour);
  const compact = window.matchMedia('(max-width: 760px)').matches;
  const demoClass = v.status === 'demo' ? 'demo' : '';

  if (!label) {
    return L.divIcon({
      className: '',
      html: `<div class="train-marker unknown ${demoClass}"
                   style="--line-colour:${colour};--line-text:${textColour};"></div>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7]
    });
  }

  const height = compact ? 18 : 20;
  const width = Math.round(Math.min(
    68,
    Math.max(28, label.length * (compact ? 7.6 : 8.4) + (compact ? 12 : 14))
  ));
  const tooltip = `${label} · ${v.route_name || v.route_id || 'Unknown route'} → ${v.destination || 'Unknown destination'}`;

  return L.divIcon({
    className: '',
    html: `
      <div class="train-marker ${demoClass}"
           style="--line-colour:${colour};--line-text:${textColour};"
           title="${esc(tooltip)}">
        <span class="train-marker-run">${esc(label)}</span>
      </div>
    `,
    iconSize: [width, height],
    iconAnchor: [width / 2, height / 2]
  });
}



function formatSpeed(speed) {
  return Number.isFinite(Number(speed))
    ? `${(Number(speed) * 3.6).toFixed(1)} km/h`
    : 'Unavailable';
}

function statusLabel(status) {
  if (window.matchMedia('(max-width: 760px)').matches) {
    return status === 'live' ? 'Live' : status === 'demo' ? 'Demo' : 'Offline';
  }
  return status === 'live'
    ? 'Live data connected'
    : status === 'demo' ? 'Demo mode' : 'Feed unavailable';
}

function formatDirection(bearing) {
  if (bearing == null || !Number.isFinite(Number(bearing))) return 'Unavailable';
  const directions = ['N','NE','E','SE','S','SW','W','NW'];
  return directions[Math.round(Number(bearing) / 45) % 8];
}

function trainType(v) {
  const name = String(v.vehicle_category_name || v.set_name || '').trim();
  const code = String(v.vehicle_category_id || '').trim();
  if (!name && !code) return 'Unknown train';
  if (!code || name.toUpperCase().includes(code.toUpperCase())) return name || code;
  return name ? `${name} (${code})` : code;
}

function operatorName(v) {
  return String(v.agency_name || v.agency_id || '').trim() || 'Unknown operator';
}

function vehicleAgeSeconds(v) {
  if (!v) return null;
  const stamp = Number(v.timestamp);
  if (Number.isFinite(stamp) && stamp > 0) {
    return Math.max(0, Math.floor(Date.now() / 1000 - stamp));
  }
  if (v.age_seconds != null && Number.isFinite(Number(v.age_seconds))) {
    const drift = trackedReceivedAt ? (Date.now() - trackedReceivedAt) / 1000 : 0;
    return Math.max(0, Math.floor(Number(v.age_seconds) + drift));
  }
  return null;
}

function formatAge(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return 'Unknown';
  const total = Math.max(0, Math.floor(Number(seconds)));
  if (total < 60) return `${total}s`;
  if (total < 3600) {
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

function ageClass(seconds) {
  if (seconds == null) return 'fresh';
  if (seconds >= 300) return 'stale';
  if (seconds >= 120) return 'alert';
  if (seconds >= 60) return 'warn';
  return 'fresh';
}

function trackedClock(v) {
  const stamp = Number(v && v.timestamp);
  if (Number.isFinite(stamp) && stamp > 0) {
    return new Date(stamp * 1000).toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }
  return 'an unknown time';
}

function popupHtml(v) {
  const colour = lineColour(v);
  const textColour = lineTextColour(colour);
  const route = v.route_name || v.route_id || 'Unknown route';
  const destination = v.destination || v.final_destination || v.label || 'Unknown destination';
  const age = vehicleAgeSeconds(v);

  return `
    <div class="popup-head">
      <span class="popup-badge" style="background:${colour};color:${textColour};">${esc(markerLabel(v))}</span>
      <div class="popup-heading">
        <div class="popup-title">${esc(route)} → ${esc(destination)}</div>
        <div class="popup-muted">${esc(operatorName(v))} · ${age == null ? 'update time unknown' : `${formatAge(age)} ago`}</div>
      </div>
    </div>
    <div class="popup-facts">
      <div class="popup-fact"><span>Run number</span><strong>${esc(v.run_number || markerLabel(v) || '—')}</strong></div>
      <div class="popup-fact"><span>Train type</span><strong>${esc(trainType(v))}</strong></div>
      <div class="popup-fact"><span>Destination</span><strong>${esc(destination)}</strong></div>
      <div class="popup-fact"><span>Speed</span><strong>${esc(formatSpeed(v.speed))}</strong></div>
    </div>
    <button class="popup-track" type="button" data-track-vehicle="${esc(v.id)}">more info</button>
  `;
}

function popupOptions() {
  const mobile = window.matchMedia('(max-width: 760px)').matches;
  return {
    maxWidth: Math.min(286, window.innerWidth - 52),
    autoPan: true,
    keepInView: true,
    autoPanPaddingTopLeft: L.point(10, mobile ? 58 : 16),
    autoPanPaddingBottomRight: L.point(16, 16)
  };
}

// Leaflet's automatic panning can leave a wide popup clipped when the marker
// sits near the edge of a narrow map pane, so nudge the map horizontally as a
// fallback once the popup has been measured.
map.on('popupopen', () => {
  window.setTimeout(() => {
    const popupEl = document.querySelector('.leaflet-popup');
    if (!popupEl) return;
    const popupRect = popupEl.getBoundingClientRect();
    const mapRect = map.getContainer().getBoundingClientRect();
    const pad = 12;
    let shift = 0;
    if (popupRect.right > mapRect.right - pad) {
      shift = popupRect.right - (mapRect.right - pad);
    } else if (popupRect.left < mapRect.left + pad) {
      shift = popupRect.left - (mapRect.left + pad);
    }
    if (shift) map.panBy([shift, 0], { animate: true });
  }, 300);
});

function selectVehicle(id, fromMarker = false) {
  selectedId = id;

  document.querySelectorAll('.vehicle-item').forEach(el => {
    el.classList.toggle('active', el.dataset.id === id);
  });

  const marker = markers.get(id);
  if (marker) {
    if (!fromMarker) map.panTo(marker.getLatLng());
    // Leaflet's own popup click handler toggles the popup, so only force it
    // open when the selection came from the sidebar or a station panel.
    if (!fromMarker) marker.openPopup();
  }
}

function showMapToast(message) {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(showMapToast.timer);
  showMapToast.timer = window.setTimeout(() => toast.classList.remove('show'), 3200);
}

/* ---------------- Maintenance centres + level crossings ---------------- */

const INFRA_STORAGE_KEY = 'orails.layers';
const INFRA_CROSSING_MIN_ZOOM = 8;
const INFRA_MAINT_COLOUR = '#ffb020';
const INFRA_CROSSING_COLOUR = '#37d7ff';
const infraState = {
  loaded: false,
  prefs: { maintenance: true, crossings: true },
  layers: { maintenance: null, crossings: null }
};

function readInfraPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(INFRA_STORAGE_KEY) || '{}');
    if (typeof saved.maintenance === 'boolean') infraState.prefs.maintenance = saved.maintenance;
    if (typeof saved.crossings === 'boolean') infraState.prefs.crossings = saved.crossings;
  } catch (err) {
    // Ignore unreadable preferences and keep both layers on.
  }
}

function saveInfraPrefs() {
  try {
    localStorage.setItem(INFRA_STORAGE_KEY, JSON.stringify(infraState.prefs));
  } catch (err) {
    // Layers still toggle for this session if storage is unavailable.
  }
}

function infraText(value) {
  return String(value ?? '').trim();
}

function infraMaintenanceName(props) {
  return infraText(props && props.name) || 'Maintenance centre';
}

function infraCrossingTitle(props) {
  const name = infraText(props && props.name);
  if (name) return name;
  const line = infraText(props && props.line);
  if (props && props.kind === 'pedestrian') {
    return line ? `Pedestrian rail crossing · ${line}` : 'Pedestrian rail crossing';
  }
  return line ? `Level crossing · ${line}` : 'Rail level crossing';
}

function infraOsmLink(props) {
  const type = infraText(props && props.osm_type);
  const id = infraText(props && props.osm_id);
  if (!type || !id) return '';
  return `<a class="popup-infra-link" href="https://www.openstreetmap.org/${esc(type)}/${encodeURIComponent(id)}" target="_blank" rel="noopener noreferrer">Open in OpenStreetMap ↗</a>`;
}

function infraFact(label, value) {
  const text = infraText(value);
  if (!text) return '';
  return `<div class="popup-fact"><span>${esc(label)}</span><strong>${esc(text)}</strong></div>`;
}

function infraMaintenancePopup(props) {
  const name = infraMaintenanceName(props);
  const facts = [
    infraFact('Facility', props.category),
    infraFact('Operator', props.operator),
    infraFact('Status', props.status)
  ].join('');
  let extra = '';
  if (props.wikipedia) {
    extra += `<a class="popup-infra-link" href="https://en.wikipedia.org/wiki/${encodeURIComponent(props.wikipedia)}" target="_blank" rel="noopener noreferrer">Wikipedia ↗</a> `;
  }
  extra += infraOsmLink(props);
  return `
    <span class="popup-kind kind-maint">Maintenance centre</span>
    <div class="popup-title">${esc(name)}</div>
    ${facts ? `<div class="popup-facts">${facts}</div>` : ''}
    ${extra ? `<div>${extra}</div>` : ''}
  `;
}

function infraCrossingPopup(props) {
  const title = infraCrossingTitle(props);
  const kindLabel = props.kind === 'pedestrian' ? 'Pedestrian crossing' : 'Road level crossing';
  const facts = [
    infraFact('Line', props.line),
    infraFact('Operator', props.operator),
    infraFact('Protection', props.protection),
    infraFact('Access', props.access),
    infraFact('Inventory ref', props.inventory_ref),
    infraFact('TfNSW no.', props.tfnsw_number)
  ].join('');
  const source = props.source === 'osm+tfnsw'
    ? 'OpenStreetMap + Transport for NSW'
    : props.source === 'tfnsw'
      ? 'Transport for NSW Open Data'
      : 'OpenStreetMap';
  return `
    <span class="popup-kind kind-crossing">${esc(kindLabel)}</span>
    <div class="popup-title">${esc(title)}</div>
    ${facts ? `<div class="popup-facts">${facts}</div>` : ''}
    <div class="popup-muted">Source: ${esc(source)}</div>
    ${infraOsmLink(props)}
  `;
}

function applyInfrastructureLayers() {
  const maintenance = infraState.layers.maintenance;
  const crossings = infraState.layers.crossings;
  const zoomEnough = map.getZoom() >= INFRA_CROSSING_MIN_ZOOM;

  if (infraState.loaded) {
    const showMaintenance = infraState.prefs.maintenance;
    const showCrossings = infraState.prefs.crossings && zoomEnough;
    if (maintenance) {
      if (showMaintenance && !map.hasLayer(maintenance)) maintenance.addTo(map);
      if (!showMaintenance && map.hasLayer(maintenance)) map.removeLayer(maintenance);
    }
    if (crossings) {
      if (showCrossings && !map.hasLayer(crossings)) crossings.addTo(map);
      if (!showCrossings && map.hasLayer(crossings)) map.removeLayer(crossings);
    }
  }

  const legendMaintenance = $('legendMaintenance');
  const legendCrossings = $('legendCrossings');
  if (legendMaintenance) legendMaintenance.hidden = !(infraState.loaded && infraState.prefs.maintenance);
  if (legendCrossings) legendCrossings.hidden = !(infraState.loaded && infraState.prefs.crossings);
}

function renderInfrastructure(data) {
  if (!data || data.status === 'unavailable' || data.status === 'error') {
    throw new Error('Infrastructure data is unavailable.');
  }
  const maintenanceFeatures = (data.maintenance_centres && data.maintenance_centres.features) || [];
  const crossingFeatures = (data.level_crossings && data.level_crossings.features) || [];

  for (const key of ['maintenance', 'crossings']) {
    const oldLayer = infraState.layers[key];
    if (oldLayer && map.hasLayer(oldLayer)) map.removeLayer(oldLayer);
  }

  const maintenanceRenderer = L.svg({ pane: 'maintenancePane' });
  infraState.layers.maintenance = L.geoJSON(
    { type: 'FeatureCollection', features: maintenanceFeatures },
    {
      renderer: maintenanceRenderer,
      style: () => ({
        color: INFRA_MAINT_COLOUR,
        weight: 2.5,
        opacity: 1,
        fillColor: INFRA_MAINT_COLOUR,
        fillOpacity: 0.17,
        lineCap: 'round',
        lineJoin: 'round',
        className: 'maintenance-polygon'
      }),
      onEachFeature(feature, layer) {
        const props = feature.properties || {};
        layer.bindTooltip(esc(infraMaintenanceName(props)), {
          direction: 'top',
          offset: [0, -4],
          className: 'infra-tooltip tip-maint',
          opacity: 1
        });
        layer.bindPopup(() => infraMaintenancePopup(props), popupOptions());
      }
    }
  );

  const crossingRenderer = L.canvas({ pane: 'crossingPane', padding: 0.5 });
  infraState.layers.crossings = L.geoJSON(
    { type: 'FeatureCollection', features: crossingFeatures },
    {
      pointToLayer(feature, latlng) {
        const pedestrian = feature.properties && feature.properties.kind === 'pedestrian';
        return L.circleMarker(latlng, {
          renderer: crossingRenderer,
          radius: pedestrian ? 3.2 : 4.4,
          color: '#062732',
          weight: 1.2,
          opacity: 0.95,
          fillColor: INFRA_CROSSING_COLOUR,
          fillOpacity: 0.95,
          bubblingMouseEvents: false
        });
      },
      onEachFeature(feature, layer) {
        const props = feature.properties || {};
        layer.bindTooltip(esc(infraCrossingTitle(props)), {
          direction: 'top',
          offset: [0, -3],
          className: 'infra-tooltip tip-crossing',
          opacity: 1
        });
        layer.bindPopup(() => infraCrossingPopup(props), popupOptions());
      }
    }
  );

  infraState.loaded = true;

  const maintenanceCount = $('maintenanceCount');
  const crossingsCount = $('crossingsCount');
  if (maintenanceCount) maintenanceCount.textContent = String(maintenanceFeatures.length);
  if (crossingsCount) crossingsCount.textContent = String(crossingFeatures.length);

  const roadCount = crossingFeatures.filter(f => (f.properties || {}).kind !== 'pedestrian').length;
  const pedestrianCount = crossingFeatures.length - roadCount;
  if (crossingsCount) {
    crossingsCount.title = `${roadCount} road · ${pedestrianCount} pedestrian`;
  }

  const hint = $('layersHint');
  if (hint) {
    const generated = infraText(data.generated_at);
    hint.textContent = generated
      ? `Sources: OpenStreetMap · Transport for NSW · updated ${generated}`
      : 'Sources: OpenStreetMap · Transport for NSW';
  }

  applyInfrastructureLayers();
}

async function loadInfrastructure() {
  try {
    const response = await fetch('/api/infrastructure');
    if (!response.ok) throw new Error(`Server returned ${response.status}`);
    renderInfrastructure(await response.json());
  } catch (err) {
    infraState.loaded = false;
    const hint = $('layersHint');
    if (hint) hint.textContent = 'Infrastructure layers are unavailable right now.';
    applyInfrastructureLayers();
  }
}

function setLayersPanel(open) {
  const panel = $('layersPanel');
  const button = $('layersBtn');
  if (!panel || !button) return;
  panel.hidden = !open;
  button.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function handleInfraToggle() {
  const maintenanceBox = $('layerMaintenance');
  const crossingsBox = $('layerCrossings');
  infraState.prefs.maintenance = !!(maintenanceBox && maintenanceBox.checked);
  infraState.prefs.crossings = !!(crossingsBox && crossingsBox.checked);
  saveInfraPrefs();
  if (infraState.prefs.crossings && map.getZoom() < INFRA_CROSSING_MIN_ZOOM) {
    showMapToast('Zoom in to see level crossings.');
  }
  applyInfrastructureLayers();
}

function initInfrastructure() {
  readInfraPrefs();
  map.createPane('maintenancePane');
  map.getPane('maintenancePane').style.zIndex = 410;
  map.createPane('crossingPane');
  map.getPane('crossingPane').style.zIndex = 560;

  const maintenanceBox = $('layerMaintenance');
  const crossingsBox = $('layerCrossings');
  if (maintenanceBox) {
    maintenanceBox.checked = infraState.prefs.maintenance;
    maintenanceBox.addEventListener('change', handleInfraToggle);
  }
  if (crossingsBox) {
    crossingsBox.checked = infraState.prefs.crossings;
    crossingsBox.addEventListener('change', handleInfraToggle);
  }

  const layersBtn = $('layersBtn');
  if (layersBtn) {
    layersBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const panel = $('layersPanel');
      setLayersPanel(panel ? panel.hidden : false);
    });
  }
  document.addEventListener('click', (event) => {
    const panel = $('layersPanel');
    if (!panel || panel.hidden) return;
    if (panel.contains(event.target) || (layersBtn && layersBtn.contains(event.target))) return;
    setLayersPanel(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setLayersPanel(false);
  });

  map.on('zoomend', applyInfrastructureLayers);
  applyInfrastructureLayers();
  loadInfrastructure();
}

/* ---------------- Sidebar sizing ---------------- */

function updateSidebarButtons() {
  const body = document.body;
  const expanded = body.classList.contains('sidebar-expanded');
  const icon = $('sidebarExpandIcon');
  const button = $('sidebarExpand');
  if (icon) icon.textContent = expanded ? '‹' : '›';
  if (button) {
    button.setAttribute('aria-pressed', expanded ? 'true' : 'false');
    button.title = expanded ? 'Restore sidebar width' : 'Expand sidebar to half screen';
    button.setAttribute('aria-label', button.title);
  }
}

// The grid transition takes 240ms, so wait for it to finish before telling
// Leaflet the map has a new size. Measuring on the next frame catches the old
// width and leaves the map only partly filled.
function scheduleMapResize(delay = 280) {
  window.clearTimeout(scheduleMapResize.timer);
  scheduleMapResize.timer = window.setTimeout(() => {
    map.invalidateSize({ animate: false });
  }, delay);
}

function setSidebarState(state) {
  if (sidebarMq.matches) return;

  const body = document.body;
  if (state === 'toggle') {
    state = body.classList.contains('sidebar-expanded') ? 'default' : 'expanded';
  } else if (state === 'restore') {
    state = lastOpenSidebarState || 'default';
  }

  if (state === 'default' || state === 'expanded') {
    lastOpenSidebarState = state;
  }

  body.classList.toggle('sidebar-expanded', state === 'expanded');
  body.classList.toggle('sidebar-min', state === 'min');
  updateSidebarButtons();
  scheduleMapResize();
}

/* ---------------- Tracked train panel ---------------- */

function clearTrackedRoute() {
  [trackedRouteCasing, trackedRouteLine, ...trackedRouteEnds].forEach((layer) => {
    if (layer && map.hasLayer(layer)) map.removeLayer(layer);
  });
  trackedRouteCasing = null;
  trackedRouteLine = null;
  trackedRouteEnds = [];
}

function renderTrainPanel(v, resetAi = false) {
  const panel = $('trainPanel');
  if (!panel) return;
  if (!v) {
    panel.hidden = true;
    return;
  }

  const colour = lineColour(v);
  const destination = v.final_destination || v.destination || 'Unknown destination';
  const badge = $('tpBadge');

  badge.style.background = colour;
  badge.style.color = lineTextColour(colour);
  badge.textContent = markerLabel(v) || v.run_number || 'TRN';
  $('tpName').textContent = trainType(v);
  $('tpRoute').textContent =
    `${v.route_name || v.route_id || 'Unknown route'} → ${destination}`;
  $('tpRun').textContent = v.run_number || '—';
  $('tpType').textContent = trainType(v);
  $('tpCompany').textContent = operatorName(v);
  $('tpSpeed').textContent = formatSpeed(v.speed);
  $('tpOrigin').textContent = v.origin || 'Unknown';
  $('tpDest').textContent = destination;

  panel.hidden = false;

  if (resetAi) {
    const aiBox = $('tpAi');
    aiBox.hidden = true;
    aiBox.innerHTML = '';
    $('tpStatus').textContent = 'Route drawn on the map.';
    $('sideHeadTitle').textContent =
      `Tracking ${v.run_number || markerLabel(v) || 'train'}`;
  }

  updateTrackedAge();
}

function updateTrackedAge() {
  if (!trackedVehicle || !trackedVehicleId) return;

  const age = vehicleAgeSeconds(trackedVehicle);
  trackedAgeSeconds = age;
  const button = $('tpAge');
  if (!button) return;

  ['fresh', 'warn', 'alert', 'stale'].forEach((name) => button.classList.remove(name));
  button.classList.add(ageClass(age));

  const clock = trackedClock(trackedVehicle);
  const suffix = age == null ? 'age unknown' : `${formatAge(age)} ago`;
  $('tpAgeText').textContent = `Last tracked ${clock} · ${suffix}`;
  button.title = age != null && age >= 300
    ? 'Ask AI for approximate information'
    : 'AI estimates are available after 5 minutes without an update';
}

function mobileFitDelay() {
  // The mobile sheet animates open, so measure its height once it has settled.
  return sidebarMq.matches ? 360 : 280;
}

async function drawTrackedJourney(v) {
  clearTrackedRoute();
  const requestId = ++routeRequestSerial;

  if (!v.trip_id) {
    $('tpStatus').textContent = 'No timetable route is available for this train.';
    return;
  }

  try {
    const response = await fetch(
      '/api/journey?trip_id=' + encodeURIComponent(v.trip_id),
      { cache: 'no-store' }
    );
    if (requestId !== routeRequestSerial || trackedVehicleId !== String(v.id)) return;

    if (!response.ok) {
      $('tpStatus').textContent = response.status === 503
        ? 'Timetable data is still loading. Route line will appear shortly.'
        : 'Route line is unavailable for this trip.';
      return;
    }

    const data = await response.json();
    if (requestId !== routeRequestSerial || trackedVehicleId !== String(v.id)) return;

    if (data.origin) {
      $('tpOrigin').textContent = data.origin;
      if (trackedVehicle) trackedVehicle.origin = data.origin;
    }
    if (data.destination) {
      $('tpDest').textContent = data.destination;
      if (trackedVehicle) trackedVehicle.final_destination = data.destination;
    }

    const points = Array.isArray(data.points) ? data.points : [];
    if (points.length < 2) {
      $('tpStatus').textContent = 'No route geometry is available for this trip.';
      return;
    }

    const colour = lineColour(v);
    trackedRouteCasing = L.polyline(points, {
      color: '#071019',
      weight: 9,
      opacity: .55,
      interactive: false,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);

    trackedRouteLine = L.polyline(points, {
      color: colour,
      weight: 5,
      opacity: .95,
      interactive: false,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);

    trackedRouteEnds = [
      {
        point: points[0],
        label: `Came from ${data.origin || 'origin'}`
      },
      {
        point: points[points.length - 1],
        label: `Going to ${data.destination || 'destination'}`
      }
    ].map((end) => L.circleMarker(end.point, {
      radius: 5,
      color: '#eaf1f7',
      weight: 2,
      fillColor: colour,
      fillOpacity: 1,
      interactive: false
    }).bindTooltip(end.label).addTo(map));

    $('tpStatus').textContent = data.geometry === 'shape'
      ? 'Scheduled route drawn on the map.'
      : 'Scheduled stops drawn on the map.';

    window.setTimeout(() => {
      if (requestId !== routeRequestSerial || !trackedRouteLine) return;
      map.invalidateSize({ animate: false });

      const mobile = sidebarMq.matches;
      let bottomPad = 24;
      if (mobile) {
        const sheet = $('sidebar');
        const mapRect = map.getContainer().getBoundingClientRect();
        const sheetTop = sheet ? sheet.getBoundingClientRect().top : 0;
        if (document.body.classList.contains('sheet-open') && sheetTop > mapRect.top) {
          bottomPad = Math.max(24, mapRect.bottom - sheetTop + 16);
        }
      }

      map.fitBounds(trackedRouteLine.getBounds(), {
        paddingTopLeft: [mobile ? 20 : 40, mobile ? 64 : 90],
        paddingBottomRight: [mobile ? 20 : 40, bottomPad]
      });
    }, mobileFitDelay());
  } catch (err) {
    if (requestId !== routeRequestSerial) return;
    $('tpStatus').textContent = 'Route line is unavailable right now.';
  }
}

async function trackVehicle(id) {
  const key = String(id);
  const vehicle = vehicleCache.get(key);
  if (!vehicle) {
    showMapToast('Train information is not available yet.');
    return;
  }

  trackedVehicleId = key;
  trackedVehicle = vehicle;
  trackedReceivedAt = Date.now();
  selectedId = key;
  aiRequestSerial += 1;
  document.body.classList.add('tracking-train');
  const fleetPanel = $('fleetPanel');
  if (fleetPanel) fleetPanel.hidden = true;

  if (!sidebarMq.matches) setSidebarState('expanded');
  renderTrainPanel(vehicle, true);
  map.closePopup();

  if (sidebarMq.matches) {
    window.dispatchEvent(new CustomEvent('orails:track-train', { detail: { id: key } }));
  }

  await drawTrackedJourney(vehicle);
}

function stopTracking() {
  trackedVehicleId = null;
  trackedVehicle = null;
  trackedReceivedAt = 0;
  trackedAgeSeconds = null;
  aiRequestSerial += 1;
  routeRequestSerial += 1;
  clearTrackedRoute();

  document.body.classList.remove('tracking-train');
  const panel = $('trainPanel');
  if (panel) panel.hidden = true;
  const fleetPanel = $('fleetPanel');
  if (fleetPanel) fleetPanel.hidden = true;
  $('sideHeadTitle').textContent = 'Network overview';

  if (sidebarMq.matches) {
    window.dispatchEvent(new CustomEvent('orails:track-stop'));
  }
}

/* ---------------- AI approximate information ---------------- */

function readAiSettings() {
  try {
    return JSON.parse(localStorage.getItem('orails.ai') || '{}') || {};
  } catch (err) {
    return {};
  }
}

function aiConfigured(ai) {
  return Boolean(
    ai &&
    ai.key &&
    ai.model &&
    ['openai', 'gemini', 'openrouter', 'custom'].includes(ai.provider || 'openai')
  );
}

function showAiUnavailable() {
  const box = $('tpAi');
  box.hidden = false;
  box.innerHTML = `
    <div class="tp-ai-head">Approximate information</div>
    <p class="tp-ai-note">Last tracked at ${esc(trackedClock(trackedVehicle))}. No AI provider is linked to this browser yet.</p>
    <a class="tp-ai-link" href="/settings#ai">link ai provider for approximate infomation</a>
  `;
}

function showAiLoading() {
  const box = $('tpAi');
  box.hidden = false;
  box.innerHTML = `
    <div class="tp-ai-head">Approximate information</div>
    <p class="tp-ai-note">Contacting your AI provider for an approximate update…</p>
  `;
}

function showAiError(message) {
  const box = $('tpAi');
  box.hidden = false;
  box.innerHTML = `
    <div class="tp-ai-head">Approximate information</div>
    <p class="tp-ai-error">${esc(message || 'The AI provider could not answer right now.')}</p>
    <p class="tp-ai-disclaimer">Your key is only used for this request and is not stored by the server.</p>
  `;
}

function showAiResult(text, ai) {
  const box = $('tpAi');
  const provider = ai && ai.provider ? ai.provider : 'your provider';
  box.hidden = false;
  box.innerHTML = `
    <div class="tp-ai-head">AI approximation · ${esc(provider)}</div>
    <p>${esc(text)}</p>
    <p class="tp-ai-disclaimer">Generated from the last known position. This is an approximation, not a live TfNSW prediction.</p>
  `;
}

async function requestApproxInfo() {
  if (!trackedVehicle) return;

  if (trackedAgeSeconds == null || trackedAgeSeconds < 300) {
    showMapToast('AI estimates are available after 5 minutes without an update.');
    return;
  }

  const ai = readAiSettings();
  if (!aiConfigured(ai)) {
    showAiUnavailable();
    return;
  }

  const serial = ++aiRequestSerial;
  showAiLoading();
  $('tpStatus').textContent = 'Asking your AI provider for an approximation…';

  const v = trackedVehicle;
  const age = trackedAgeSeconds;
  const prompt = [
    'A live Sydney train has stopped reporting on a public tracking map.',
    'Write a cautious 2-3 sentence approximate update for a passenger. Do not claim to know its exact current location; describe where it most likely is between the listed stops and what to expect. Make clear that this is an AI approximation.',
    '',
    `Run number: ${v.run_number || 'unknown'}`,
    `Train type: ${trainType(v)}`,
    `Operator: ${operatorName(v)}`,
    `Route: ${v.route_name || v.route_id || 'unknown'}`,
    `Came from: ${v.origin || 'unknown'}`,
    `Going to: ${v.final_destination || v.destination || 'unknown'}`,
    `Last known stop: ${v.stop_name || v.stop_id || 'unknown'}`,
    `Last tracked: ${trackedClock(v)} (${formatAge(age)} ago)`,
    `Last reported speed: ${formatSpeed(v.speed)}`,
    `Direction: ${formatDirection(v.bearing)}`,
    `Last known coordinates: ${v.latitude}, ${v.longitude}`
  ].join('\n');

  try {
    const response = await fetch('/api/ai/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: ai.provider,
        model: ai.model,
        key: ai.key,
        base_url: ai.baseUrl || '',
        prompt
      })
    });
    const data = await response.json().catch(() => ({}));
    if (serial !== aiRequestSerial) return;

    if (!response.ok || !data.ok) {
      $('tpStatus').textContent = 'AI approximation unavailable.';
      showAiError(data.message || `AI request failed (${response.status}).`);
      return;
    }

    showAiResult(data.text, ai);
    $('tpStatus').textContent = 'AI approximation shown below.';
  } catch (err) {
    if (serial !== aiRequestSerial) return;
    $('tpStatus').textContent = 'AI approximation unavailable.';
    showAiError('Could not reach the AI provider.');
  }
}

let selectedFilters = new Set([
  'AM', 'suburban34', 'A', 'B', 'M', 'T',
  'suburban2', 'C', 'K', 'S',
  'intercityElectric', 'D', 'H', 'V',
  'intercityDiesel', 'J', 'N',
  'regional', 'P', 'X', 'R',
  'indianPacific', 'heritage', 'inspection', 'freight'
]);

const trainGroups = {
  suburban34: ['A', 'B', 'M', 'T'],
  suburban2: ['C', 'K', 'S'],
  intercityElectric: ['D', 'H', 'V'],
  intercityDiesel: ['J', 'N'],
  regional: ['P', 'X', 'R']
};

function matchesTrainFilter(v, categoryCounts = null) {
  const category = String(v.vehicle_category_id || '').toUpperCase();
  const routeId = String(v.route_id || '');
  const routeName = String(v.route_name || '').toLowerCase();
  const setName = String(v.set_name || '').toLowerCase();

  // Check individual codes / groups
  for (const f of selectedFilters) {
    if (trainGroups[f]) {
      if (trainGroups[f].some(code => category.startsWith(code))) return true;
    }
    if (['AM', 'A', 'B', 'M', 'T', 'C', 'K', 'S', 'D', 'H', 'V', 'J', 'N', 'P', 'X', 'R'].includes(f)) {
      if (category.startsWith(f)) return true;
    }
  }

  // Miscellaneous checks
  if (selectedFilters.has('indianPacific') && (routeId.includes('IP') || routeName.includes('indian pacific') || setName.includes('indian pacific'))) return true;
  if (selectedFilters.has('heritage') && (routeName.includes('heritage') || setName.includes('heritage'))) return true;
  if (selectedFilters.has('inspection') && (category.startsWith('I') || routeName.includes('inspection') || setName.includes('inspection'))) return true;
  if (selectedFilters.has('freight') && (routeId.startsWith('RTTA') || routeName.includes('freight') || routeName.includes('non-revenue') || setName.includes('freight'))) return true;

  // If none matched specifically but misc misc catches it:
  if (!category && selectedFilters.size > 0) {
    // If uncategorized, let freight/miscellaneous catch it if selected
    if (selectedFilters.has('freight')) return true;
  }

  return false;
}


function renderVehicles(data) {
  const vehicles = data.vehicles || [];
  tripVehicleIds = new Map(
    vehicles.filter(v => v.trip_id).map(v => [v.trip_id, String(v.id)])
  );
  vehicleCache = new Map(vehicles.map(v => [String(v.id), v]));

  if (trackedVehicleId) {
    const latest = vehicleCache.get(trackedVehicleId);
    if (latest) {
      trackedVehicle = latest;
      trackedReceivedAt = Date.now();
      renderTrainPanel(latest);
    }
  }

  const carriageFilter = $('carriageFilter');

const carriages = [...new Set(
  vehicles.map(v => v.carriages).filter(v => v != null)
)].sort((a, b) => a - b);

carriageFilter.innerHTML =
  '<option value="all">All carriage counts</option>' +
  carriages.map(c => `<option value="${c}">${c} cars</option>`).join('');

carriageFilter.value = carriages.map(String).includes(selectedCarriages)
  ? selectedCarriages : 'all';

selectedCarriages = carriageFilter.value;

const visibleVehicles = vehicles.filter(v =>
  matchesTrainFilter(v) &&
  (selectedCarriages === 'all' ||
   String(v.carriages) === selectedCarriages)
);

  updateFilterCountsAndLabel(vehicles);

  $('vehicleCount').textContent = visibleVehicles.length;
  $('countFoot').textContent = data.status === 'live'
    ? 'Positions received from feed'
    : 'Illustrative sample markers';

  $('feedMode').textContent = data.status === 'live'
    ? 'LIVE FEED'
    : data.status === 'demo' ? 'DEMO MODE' : 'FEED ERROR';

  $('feedMessage').textContent = data.message || 'No status message.';
  $('feedIndicator').className = `feed-indicator ${data.status}`;
  $('statusDot').className = `status-dot ${data.status}`;

  $('statusText').textContent = statusLabel(data.status);

  $('lastUpdated').textContent = data.updated_at
    ? new Date(data.updated_at).toLocaleTimeString()
    : '—';

  const currentIds = new Set(vehicles.map(v => String(v.id)));

  for (const [id, marker] of markers) {
    if (!currentIds.has(id)) {
      map.removeLayer(marker);
      markers.delete(id);
    }
  }

  vehicles.forEach(v => {
    if (!Number.isFinite(Number(v.latitude)) ||
        !Number.isFinite(Number(v.longitude))) return;

    const id = String(v.id);
    let marker = markers.get(id);

    if (!marker) {
      marker = L.marker([v.latitude, v.longitude], {
        icon: markerIcon(v)
      }).addTo(map);

      marker.on('click', () => selectVehicle(id, true));
      markers.set(id, marker);
    } else {
      marker.setLatLng([v.latitude, v.longitude]);
      marker.setIcon(markerIcon(v));
    }

    marker.bindPopup(popupHtml(v), popupOptions());

const matchesSet = matchesTrainFilter(v);

    const matchesCarriages =
      selectedCarriages === 'all' ||
      String(v.carriages) === selectedCarriages;

    if (matchesSet && matchesCarriages) {
      if (!map.hasLayer(marker)) marker.addTo(map);
    } else {
      if (map.hasLayer(marker)) map.removeLayer(marker);
    }
  });

  $('vehicleList').innerHTML = visibleVehicles.length
    ? visibleVehicles.map(v => `
      <div class="vehicle-item ${selectedId === String(v.id) ? 'active' : ''}"
           data-id="${esc(v.id)}">
        <div class="vehicle-title">
          ${esc(v.route_name || v.route_id || 'Unknown route')}
          → ${esc(v.destination || v.label || 'Unknown destination')}
        </div>
        <div class="vehicle-meta">
          ${esc(v.set_name || 'Unknown set')} ·
          ${v.carriages == null ? 'Unknown carriages' : `${v.carriages} cars`}
        </div>
        <div class="vehicle-meta">
          Current station: ${esc(v.stop_name || v.stop_id || 'Unknown')}
        </div>
        <div class="vehicle-meta">
          Speed: ${esc(formatSpeed(v.speed))} ·
          Direction: ${esc(formatDirection(v.bearing))}
        </div>
        <div class="vehicle-meta vehicle-age">
          ${v.status === 'demo' ? 'DEMO' : 'LIVE'} ·
          ${v.age_seconds == null ? 'Unknown update time' : `${v.age_seconds}s ago`}
        </div>
      </div>
    `).join('')
    : `<div class="empty-list">No vehicle positions available.</div>`;

  document.querySelectorAll('.vehicle-item').forEach(el => {
    el.addEventListener('click', () => selectVehicle(el.dataset.id));
  });
}

async function loadVehicles(force = false) {
  try {
    const response = await fetch('/api/vehicles' + (force ? '?refresh=1' : ''), {
      cache: 'no-store'
    });

    if (!response.ok) throw new Error(`Server returned ${response.status}`);

    renderVehicles(await response.json());
  } catch (err) {
    $('statusText').textContent = 'Backend unavailable';
    $('feedMessage').textContent = err.message;
    $('feedMode').textContent = 'CONNECTION ERROR';
    $('feedIndicator').className = 'feed-indicator error';
    $('statusDot').className = 'status-dot error';
  }
}

$('recenterBtn').addEventListener('click', () => {
  map.setView([-33.8688, 151.2093], 12);
});

$('refreshBtn').addEventListener('click', () => loadVehicles(true));

function updateFilterCountsAndLabel(vehicles) {
  const counts = {};
  const allCodes = ['AM', 'suburban34', 'A', 'B', 'M', 'T', 'suburban2', 'C', 'K', 'S',
                    'intercityElectric', 'D', 'H', 'V', 'intercityDiesel', 'J', 'N',
                    'regional', 'P', 'X', 'R', 'indianPacific', 'heritage', 'inspection', 'freight'];

  for (const code of allCodes) {
    counts[code] = vehicles.filter(v => {
      const cat = String(v.vehicle_category_id || '').toUpperCase();
      const rid = String(v.route_id || '');
      const rname = String(v.route_name || '').toLowerCase();
      const sname = String(v.set_name || '').toLowerCase();
      if (trainGroups[code]) {
        return trainGroups[code].some(c => cat.startsWith(c));
      }
      if (['AM', 'A', 'B', 'M', 'T', 'C', 'K', 'S', 'D', 'H', 'V', 'J', 'N', 'P', 'X', 'R'].includes(code)) {
        return cat.startsWith(code);
      }
      if (code === 'indianPacific') return rid.includes('IP') || rname.includes('indian pacific') || sname.includes('indian pacific');
      if (code === 'heritage') return rname.includes('heritage') || sname.includes('heritage');
      if (code === 'inspection') return cat.startsWith('I') || rname.includes('inspection') || sname.includes('inspection');
      if (code === 'freight') return rid.startsWith('RTTA') || rname.includes('freight') || rname.includes('non-revenue') || sname.includes('freight') || (!cat && true);
      return false;
    }).length;
  }

  document.querySelectorAll('.filter-count').forEach(span => {
    const group = span.dataset.group;
    if (counts[group] !== undefined) {
      span.textContent = `(${counts[group]})`;
    }
  });

  const totalSelected = selectedFilters.size;
  const totalPossible = allCodes.length;
  if (totalSelected === totalPossible) {
    $('setFilterLabel').textContent = 'Any (All selected)';
  } else if (totalSelected === 0) {
    $('setFilterLabel').textContent = 'None selected';
  } else {
    const visibleCount = vehicles.filter(v => matchesTrainFilter(v)).length;
    $('setFilterLabel').textContent = `${visibleCount} sets selected shown (${totalSelected}/${totalPossible} categories)`;
  }
}

const filterButton = $('setFilterButton');
const filterMenu = $('setFilterMenu');

filterButton.addEventListener('click', (e) => {
  e.stopPropagation();
  filterMenu.classList.toggle('open');
});

document.addEventListener('click', (e) => {
  if (!filterMenu.contains(e.target) && e.target !== filterButton) {
    filterMenu.classList.remove('open');
  }
});

filterMenu.querySelectorAll('input[type="checkbox"]').forEach(checkbox => {
  checkbox.addEventListener('change', () => {
    const val = checkbox.value;
    if (checkbox.checked) {
      selectedFilters.add(val);
    } else {
      selectedFilters.delete(val);
    }
    loadVehicles(true);
  });
});

$('selectAllFilters').addEventListener('click', () => {
  filterMenu.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.checked = true;
    selectedFilters.add(cb.value);
  });
  loadVehicles(true);
});

$('clearAllFilters').addEventListener('click', () => {
  filterMenu.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.checked = false;
    selectedFilters.delete(cb.value);
  });
  loadVehicles(true);
});

async function loadStats() {
  try {
    const response = await fetch('/api/stats', { cache: 'no-store' });
    if (!response.ok) return;
    const stats = await response.json();
    const visitors = Number(stats.visitors || 0);
    const label = visitors === 1 ? 'visitor' : 'visitors';
    $('siteStats').textContent =
      `v${stats.version || '0.9.2-alpha'} · ${visitors.toLocaleString()} ${label}`;
  } catch (err) {
    // Stats are optional; keep the static version label on failure.
  }
}

$('carriageFilter').addEventListener('change', event => {
  selectedCarriages = event.target.value;
  loadVehicles(true);
});

/* ---------------- Train menu, sidebar and tracking events ---------------- */

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-track-vehicle]');
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  trackVehicle(button.dataset.trackVehicle);
});

if ($('tpAge')) $('tpAge').addEventListener('click', requestApproxInfo);
if ($('tpClose')) $('tpClose').addEventListener('click', stopTracking);
if ($('tpStop')) $('tpStop').addEventListener('click', stopTracking);
if ($('sidebarExpand')) {
  $('sidebarExpand').addEventListener('click', () => setSidebarState('toggle'));
}
if ($('sidebarMinimise')) {
  $('sidebarMinimise').addEventListener('click', () => setSidebarState('min'));
}
if ($('sidebarRestore')) {
  $('sidebarRestore').addEventListener('click', () => setSidebarState('restore'));
}

sidebarMq.addEventListener('change', () => {
  if (sidebarMq.matches) {
    document.body.classList.remove('sidebar-expanded', 'sidebar-min');
  }
  updateSidebarButtons();
  scheduleMapResize(320);
});

updateSidebarButtons();
setInterval(updateTrackedAge, 1000);

/* ---------------- Hooks for event cards ---------------- */

function orailsFindEventVehicles(event) {
  if (!event) return [];
  const code = String(event.fleet_code || event.vehicle_ref || '')
    .trim().toUpperCase();
  const name = String(event.fleet || '').trim().toLowerCase();
  if (!code && !name) return [];

  const found = [];
  vehicleCache.forEach((v) => {
    const cat = String(v.vehicle_category_id || '').trim().toUpperCase();
    const haystack = [
      v.vehicle_category_name, v.set_name, v.trip_short_name,
      v.run_number, v.label
    ].map((value) => String(value || '').toLowerCase()).join(' ');

    let hit = false;
    if (code === '3801') hit = haystack.includes('3801');
    else if (code === 'INDIAN_PACIFIC') hit = haystack.includes('indian pacific');
    else if (code === 'HERITAGE') {
      hit = /heritage|red rattler|blue goose|steam/.test(haystack);
    } else if (code === 'TRACK_INSPECTION') {
      hit = /track inspection|geometry|engineering/.test(haystack);
    } else if (code === 'FREIGHT') hit = /freight|intermodal/.test(haystack);
    else if (code) {
      hit = cat === code || (name && haystack.includes(name));
    }
    if (hit) found.push(v);
  });

  found.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
  return found;
}

window.orailsFindEventVehicles = orailsFindEventVehicles;
window.orailsTrackVehicle = trackVehicle;
window.orailsSetSidebarState = setSidebarState;

loadVehicles();
loadStats();
initInfrastructure();
setInterval(loadVehicles, 15000);
setInterval(loadStats, 60000);
