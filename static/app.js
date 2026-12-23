
const map = L.map('map', { zoomControl: false }).setView([-33.8688, 151.2093], 12);
map.createPane('basePane');
map.getPane('basePane').style.zIndex = 200;
map.createPane('ormPane');
map.getPane('ormPane').style.zIndex = 250;
map.createPane('railLinesPane');
map.getPane('railLinesPane').style.zIndex = 360;
const railLinesRenderer = L.svg({ pane: 'railLinesPane' });

const OSM_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const NSW_SATELLITE_TILE_URL =
  'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}';
const NSW_SATELLITE_ATTRIBUTION =
  'Imagery &copy; <a href="https://maps.six.nsw.gov.au/" target="_blank" rel="noopener">NSW Department of Customer Service (SIX Maps)</a>';
const CUSTOM_SATELLITE_ATTRIBUTION = 'Custom satellite imagery';

const mapSettings = window.ORailsMapSettings
  ? window.ORailsMapSettings.read()
  : {
      basemap: 'osm',
      satelliteUrl: NSW_SATELLITE_TILE_URL,
      orm: true,
      trains: true,
      stations: true,
      maintenance: true,
      crossings: true
    };

const ORM_TILE_STYLES = {
  standard: {
    label: 'Standard',
    description: 'Tracks, stations, signals and electrification',
    url: 'https://tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png'
  },
  maxspeed: {
    label: 'Max speed',
    description: 'Speed limits along each line',
    url: 'https://tiles.openrailwaymap.org/maxspeed/{z}/{x}/{y}.png'
  },
  signals: {
    label: 'Signals',
    description: 'Signals and train protection',
    url: 'https://tiles.openrailwaymap.org/signals/{z}/{x}/{y}.png'
  },
  electrification: {
    label: 'Electrification',
    description: 'Electrification systems and voltage',
    url: 'https://tiles.openrailwaymap.org/electrification/{z}/{x}/{y}.png'
  },
  gauge: {
    label: 'Gauge',
    description: 'Track gauges',
    url: 'https://tiles.openrailwaymap.org/gauge/{z}/{x}/{y}.png'
  }
};

const ORM_TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' +
  ' &middot; <a href="https://openrailwaymap.org/" target="_blank" rel="noopener">OpenRailwayMap</a>';

const MAP_MODE_STORAGE_KEY = 'orails.mapTheme';
const MAP_MODE_LABELS = {
  infrastructure: 'Infrastructure',
  operator: 'Operator',
  lines: 'Line colours'
};
const OPERATOR_COLOURS = {
  'sydney trains': '#F37021',
  'nsw trains': '#0098CD',
  'sydney metro': '#00954C',
  'non-revenue': '#7B8794',
  'other operators': '#7B8794'
};

const mapModeState = {
  mode: 'infrastructure',
  preset: 'standard',
  tileLayer: null,
  tileUrl: null,
  tileErrorShown: false,
  linesData: null,
  linesLoading: false,
  linesError: null,
  linesRetry: null,
  linesRetryCount: 0,
  railLinesLayer: null,
  lineLayers: new Map(),
  hiddenLines: new Set(),
  hiddenOperators: new Set(),
  stylePanelCollapsed: null,
  aboutTab: 'about'
};

function readMapModePrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(MAP_MODE_STORAGE_KEY) || '{}');
    if (MAP_MODE_LABELS[saved.mode]) mapModeState.mode = saved.mode;
    if (ORM_TILE_STYLES[saved.preset]) mapModeState.preset = saved.preset;
  } catch (err) {
    // Ignore unreadable preferences and use the default infrastructure map.
  }
}

function saveMapModePrefs() {
  try {
    localStorage.setItem(MAP_MODE_STORAGE_KEY, JSON.stringify({
      mode: mapModeState.mode,
      preset: mapModeState.preset
    }));
  } catch (err) {
    // Map styles still switch for this session if storage is unavailable.
  }
}

function ormTileUrl() {
  const style = mapModeState.mode === 'infrastructure'
    ? mapModeState.preset
    : 'standard';
  return (ORM_TILE_STYLES[style] || ORM_TILE_STYLES.standard).url;
}

const baseMapState = {
  layer: null,
  key: null,
  errorKey: null
};

function tileUrlUsable(value) {
  return /^https?:\/\//i.test(value) &&
    /\{z\}/i.test(value) &&
    /\{x\}/i.test(value) &&
    /\{y\}/i.test(value);
}

function baseMapSpec() {
  if (mapSettings.basemap === 'osm') {
    return {
      key: 'osm',
      url: OSM_TILE_URL,
      attribution: OSM_TILE_ATTRIBUTION,
      maxNativeZoom: 19,
      className: 'osm-base-tiles',
      error: 'OpenStreetMap background tiles could not be loaded. Check your connection and refresh.'
    };
  }
  if (mapSettings.basemap === 'nsw') {
    return {
      key: 'nsw',
      url: NSW_SATELLITE_TILE_URL,
      attribution: NSW_SATELLITE_ATTRIBUTION,
      maxNativeZoom: 21,
      className: 'satellite-base-tiles',
      error: 'NSW DCS satellite imagery could not be loaded. Check your connection and try again.'
    };
  }
  if (mapSettings.basemap === 'custom' && tileUrlUsable(mapSettings.satelliteUrl)) {
    return {
      key: 'custom|' + mapSettings.satelliteUrl,
      url: mapSettings.satelliteUrl,
      attribution: CUSTOM_SATELLITE_ATTRIBUTION,
      maxNativeZoom: 21,
      className: 'satellite-base-tiles',
      error: 'Custom satellite tiles could not be loaded. Check the tile URL in Settings.'
    };
  }
  return null;
}

function applyBaseMap() {
  const spec = baseMapSpec();
  const key = spec ? spec.key : 'none';
  const wrap = mapWrapElement();
  if (wrap) wrap.dataset.baseMap = mapSettings.basemap;

  if (baseMapState.key === key) return;
  if (baseMapState.layer) {
    map.removeLayer(baseMapState.layer);
    baseMapState.layer = null;
  }
  baseMapState.key = key;
  baseMapState.errorKey = null;
  if (!spec) return;

  const layer = L.tileLayer(spec.url, {
    pane: 'basePane',
    attribution: spec.attribution,
    maxZoom: 21,
    maxNativeZoom: spec.maxNativeZoom,
    minZoom: 3,
    className: spec.className
  });
  layer.on('tileerror', () => {
    if (baseMapState.errorKey === key) return;
    baseMapState.errorKey = key;
    showMapToast(spec.error);
  });
  layer.addTo(map);
  baseMapState.layer = layer;
}

function applyOrmTile() {
  const wrap = mapWrapElement();
  if (wrap) wrap.dataset.orm = mapSettings.orm ? 'on' : 'off';

  if (!mapSettings.orm) {
    if (mapModeState.tileLayer) {
      map.removeLayer(mapModeState.tileLayer);
      mapModeState.tileLayer = null;
      mapModeState.tileUrl = null;
    }
    return;
  }

  const url = ormTileUrl();
  if (mapModeState.tileLayer && mapModeState.tileUrl === url) return;
  if (mapModeState.tileLayer) map.removeLayer(mapModeState.tileLayer);
  mapModeState.tileUrl = url;
  mapModeState.tileErrorShown = false;

  const layer = L.tileLayer(url, {
    pane: 'ormPane',
    attribution: ORM_TILE_ATTRIBUTION,
    maxZoom: 21,
    maxNativeZoom: 19,
    minZoom: 3,
    className: 'orm-overlay-tiles'
  });
  layer.on('tileerror', () => {
    if (mapModeState.tileErrorShown) return;
    mapModeState.tileErrorShown = true;
    showMapToast('OpenRailwayMap tiles could not be loaded. Check your connection and refresh.');
  });
  layer.addTo(map);
  mapModeState.tileLayer = layer;
}

function setBaseTile() {
  applyBaseMap();
  applyOrmTile();
}

readMapModePrefs();
setBaseTile();
L.control.scale({ position: 'bottomright', imperial: false, maxWidth: 120 }).addTo(map);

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

function operatorColourKey(name) {
  const raw = String(name || '').trim().toLowerCase();
  if (!raw || raw === 'unknown operator') return 'other operators';
  if (raw.includes('sydney trains')) return 'sydney trains';
  if (raw.includes('trainlink') || raw.includes('nsw trains')) return 'nsw trains';
  if (raw.includes('metro')) return 'sydney metro';
  if (raw.includes('non-revenue') || raw.includes('non revenue')) return 'non-revenue';
  return 'other operators';
}

function operatorColourFor(name) {
  return OPERATOR_COLOURS[operatorColourKey(name)] || OPERATOR_COLOURS['other operators'];
}

function lineColour(v) {
  if (mapModeState.mode === 'operator') return operatorColourFor(operatorName(v));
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
  if (speed == null || speed === '') return 'Unavailable';
  const value = Number(speed);
  return Number.isFinite(value)
    ? `${(value * 3.6).toFixed(1)} km/h`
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

function popupOptions(maxWidth) {
  const mobile = window.matchMedia('(max-width: 760px)').matches;
  return {
    maxWidth: Math.min(maxWidth || 286, window.innerWidth - 52),
    autoPan: true,
    keepInView: true,
    // Keep popups clear of the search bar / map mode bar at the top and the
    // floating map controls on the right.
    autoPanPaddingTopLeft: L.point(mobile ? 12 : 16, mobile ? 104 : 64),
    autoPanPaddingBottomRight: L.point(mobile ? 56 : 68, 16)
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

/* ---------------- Manual refresh rate limit ---------------- */

const REFRESH_LIMIT = 3;
const REFRESH_WINDOW_MS = 20000;
const REFRESH_NOTICE_MS = 5000;
const REFRESH_LIMIT_MESSAGE = 'HEY you, please wait 20 seconds before pressing the refresh button again, pressing the "refresh button" quickly can cause our api resources to be limited.';
let refreshClickTimes = [];
let refreshCooldownUntil = 0;
let refreshNoticeTimer = null;
let refreshCountdownTimer = null;

function refreshWaitSeconds(now = Date.now()) {
  return Math.max(0, Math.ceil((refreshCooldownUntil - now) / 1000));
}

function stopRefreshCountdown() {
  if (refreshCountdownTimer) {
    window.clearInterval(refreshCountdownTimer);
    refreshCountdownTimer = null;
  }
}

function hideRefreshLimitNotice() {
  window.clearTimeout(refreshNoticeTimer);
  refreshNoticeTimer = null;
  stopRefreshCountdown();
  const wrap = $('refreshLimitWrap');
  if (wrap) {
    wrap.classList.remove('show');
    wrap.setAttribute('aria-hidden', 'true');
  }
}

function updateRefreshLimitCountdown() {
  const count = $('refreshLimitCount');
  if (count) count.textContent = `${refreshWaitSeconds()}s`;
}

function showRefreshLimitNotice() {
  const wrap = $('refreshLimitWrap');
  const button = $('refreshBtn');
  const message = $('refreshLimitMessage');
  const count = $('refreshLimitCount');
  if (!wrap) return;
  if (message) message.textContent = REFRESH_LIMIT_MESSAGE;
  if (button) wrap.style.top = `${button.offsetTop}px`;
  if (count) count.textContent = `${refreshWaitSeconds()}s`;
  wrap.classList.add('show');
  wrap.setAttribute('aria-hidden', 'false');
  updateRefreshLimitCountdown();
  stopRefreshCountdown();
  refreshCountdownTimer = window.setInterval(updateRefreshLimitCountdown, 250);
  window.clearTimeout(refreshNoticeTimer);
  refreshNoticeTimer = window.setTimeout(hideRefreshLimitNotice, REFRESH_NOTICE_MS);
}

function handleRefreshClick() {
  const now = Date.now();
  refreshClickTimes = refreshClickTimes.filter(time => now - time < REFRESH_WINDOW_MS);
  if (now < refreshCooldownUntil) {
    showRefreshLimitNotice();
    return;
  }
  if (refreshClickTimes.length >= REFRESH_LIMIT) {
    refreshCooldownUntil = now + REFRESH_WINDOW_MS;
    showRefreshLimitNotice();
    return;
  }
  refreshClickTimes.push(now);
  if (refreshNoticeTimer || refreshCountdownTimer) hideRefreshLimitNotice();
  loadVehicles(true);
}

window.addEventListener('resize', () => {
  const wrap = $('refreshLimitWrap');
  const button = $('refreshBtn');
  if (wrap && button && wrap.classList.contains('show')) wrap.style.top = `${button.offsetTop}px`;
});

/* ---------------- Maintenance centres + level crossings ---------------- */

const INFRA_STORAGE_KEY = 'orails.layers';
const INFRA_CROSSING_MIN_ZOOM = 8;
const INFRA_MAINT_COLOUR = '#ffb020';
const INFRA_CROSSING_COLOUR = '#37d7ff';
const INFRA_CROSSING_GROUP_COLOUR = '#ff5a5f';
const INFRA_CROSSING_GROUP_METERS = 120;
const infraState = {
  loaded: false,
  prefs: { maintenance: true, crossings: true, crossingsScope: 'line' },
  lastCrossingsScope: 'line',
  layers: { maintenance: null, crossings: null },
  crossingFeatures: [],
  visibleCrossingFeatures: []
};

function readInfraPrefs() {
  if (window.ORailsMapSettings) {
    const saved = window.ORailsMapSettings.read();
    infraState.prefs.maintenance = saved.maintenance !== false;
    infraState.prefs.crossingsScope = saved.crossingsScope || (saved.crossings === false ? 'none' : 'line');
    infraState.prefs.crossings = saved.crossings !== false && infraState.prefs.crossingsScope !== 'none';
    if (infraState.prefs.crossingsScope !== 'none') {
      infraState.lastCrossingsScope = infraState.prefs.crossingsScope;
    }
    return;
  }
  try {
    const saved = JSON.parse(localStorage.getItem(INFRA_STORAGE_KEY) || '{}');
    if (typeof saved.maintenance === 'boolean') infraState.prefs.maintenance = saved.maintenance;
    if (typeof saved.crossings === 'boolean') infraState.prefs.crossings = saved.crossings;
    infraState.prefs.crossingsScope = infraState.prefs.crossings ? 'line' : 'none';
    if (infraState.prefs.crossingsScope !== 'none') {
      infraState.lastCrossingsScope = infraState.prefs.crossingsScope;
    }
  } catch (err) {
    // Ignore unreadable preferences and keep both layers on.
  }
}

function saveInfraPrefs() {
  if (window.ORailsMapSettings) {
    window.ORailsMapSettings.save({
      maintenance: infraState.prefs.maintenance,
      crossings: infraState.prefs.crossings,
      crossingsScope: infraState.prefs.crossingsScope
    });
    return;
  }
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

function infraOsmDetails(props) {
  const type = infraText(props && props.osm_type);
  const id = infraText(props && props.osm_id);
  if (!type || !id) return { id: '', links: '' };
  const encodedType = encodeURIComponent(type);
  const encodedId = encodeURIComponent(id);
  const view = `https://www.openstreetmap.org/${encodedType}/${encodedId}`;
  const edit = `https://www.openstreetmap.org/edit?editor=id&${encodedType}=${encodedId}`;
  return {
    id: `${type}/${id}`,
    links: `
      <a class="popup-infra-link" href="${view}" target="_blank" rel="noopener noreferrer">View on OpenStreetMap ↗</a>
      <a class="popup-infra-link" href="${edit}" target="_blank" rel="noopener noreferrer">Edit in iD ↗</a>
    `
  };
}

function infraFact(label, value) {
  const text = infraText(value);
  if (!text) return '';
  return `<div class="popup-fact"><span>${esc(label)}</span><strong>${esc(text)}</strong></div>`;
}

function infraTagsHtml(props) {
  const skip = new Set(['id', 'osm_type', 'osm_id']);
  const entries = Object.entries(props || {}).filter(([key, value]) =>
    !skip.has(key) && infraText(value) !== ''
  );
  if (!entries.length) return '';
  return `
    <div class="popup-tags-title">Tags</div>
    <dl class="popup-tags">
      ${entries.map(([key, value]) => `
        <div class="popup-tag">
          <dt>${esc(key)}</dt>
          <dd>${esc(String(value))}</dd>
        </div>`).join('')}
    </dl>
  `;
}

function infraWikiLinks(props) {
  const links = [];
  const wikidata = infraText(props && props.wikidata);
  if (wikidata) {
    links.push(`<a class="popup-infra-link" href="https://www.wikidata.org/wiki/${encodeURIComponent(wikidata)}" target="_blank" rel="noopener noreferrer">Wikidata ↗</a>`);
  }
  const wikipedia = infraText(props && props.wikipedia);
  if (wikipedia) {
    let lang = 'en';
    let title = wikipedia;
    const match = wikipedia.match(/^([a-z-]{2,12}):(.+)$/i);
    if (match) {
      lang = match[1].toLowerCase();
      title = match[2];
    }
    title = title.replace(/ /g, '_');
    links.push(`<a class="popup-infra-link" href="https://${encodeURIComponent(lang)}.wikipedia.org/wiki/${encodeURIComponent(title)}" target="_blank" rel="noopener noreferrer">Wikipedia ↗</a>`);
  }
  return links.join(' ');
}

function infraMaintenancePopup(props) {
  const name = infraMaintenanceName(props);
  const osm = infraOsmDetails(props);
  const facts = [
    infraFact('Facility', props.category),
    infraFact('Operator', props.operator),
    infraFact('Status', props.status),
    infraFact('Opening date', props.opening_date),
    infraFact('OSM ID', osm.id)
  ].join('');
  const tags = infraTagsHtml(props);
  const links = [infraWikiLinks(props), osm.links].filter(Boolean).join(' ');
  return `
    <span class="popup-kind kind-maint">Maintenance centre</span>
    <div class="popup-title">${esc(name)}</div>
    ${facts ? `<div class="popup-facts">${facts}</div>` : ''}
    ${tags}
    ${links ? `<div class="popup-infra-links">${links}</div>` : ''}
  `;
}

function infraCrossingPopup(props) {
  const title = infraCrossingTitle(props);
  const kindLabel = props.kind === 'pedestrian' ? 'Pedestrian crossing' : 'Road level crossing';
  const osm = infraOsmDetails(props);
  const facts = [
    infraFact('Line', props.line),
    infraFact('Operator', props.operator),
    infraFact('Protection', props.protection),
    infraFact('Access', props.access),
    infraFact('Inventory ref', props.inventory_ref),
    infraFact('TfNSW no.', props.tfnsw_number),
    infraFact('OSM ID', osm.id)
  ].join('');
  const tags = infraTagsHtml(props);
  const source = props.source === 'osm+tfnsw'
    ? 'OpenStreetMap + Transport for NSW'
    : props.source === 'tfnsw'
      ? 'Transport for NSW Open Data'
      : 'OpenStreetMap';
  return `
    <span class="popup-kind kind-crossing">${esc(kindLabel)}</span>
    <div class="popup-title">${esc(title)}</div>
    ${facts ? `<div class="popup-facts">${facts}</div>` : ''}
    ${tags}
    <div class="popup-muted">Source: ${esc(source)}</div>
    ${osm.links ? `<div class="popup-infra-links">${osm.links}</div>` : ''}
  `;
}

function infraDistanceMeters(a, b) {
  const lat = ((a[0] + b[0]) / 2) * Math.PI / 180;
  const dx = (b[1] - a[1]) * 111320 * Math.cos(lat);
  const dy = (b[0] - a[0]) * 110540;
  return Math.hypot(dx, dy);
}

// Group related level crossings (a road crossing plus the pedestrian crossings
// on each side, or several crossings inside one rail yard) into one region.
function groupCrossingFeatures(features, threshold = INFRA_CROSSING_GROUP_METERS) {
  const points = [];
  features.forEach(feature => {
    const geometry = feature && feature.geometry;
    if (!geometry || geometry.type !== 'Point') return;
    const coordinates = geometry.coordinates || [];
    const lon = Number(coordinates[0]);
    const lat = Number(coordinates[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    points.push({ feature, coord: [lat, lon], props: feature.properties || {} });
  });

  const parent = points.map((_, index) => index);
  const find = index => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (infraDistanceMeters(points[i].coord, points[j].coord) <= threshold) {
        union(i, j);
      }
    }
  }

  const buckets = new Map();
  points.forEach((point, index) => {
    const root = find(index);
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root).push(point);
  });

  return Array.from(buckets.values()).map(members => {
    const lat = members.reduce((sum, member) => sum + member.coord[0], 0) / members.length;
    const lon = members.reduce((sum, member) => sum + member.coord[1], 0) / members.length;
    const center = [lat, lon];
    const spread = members.reduce(
      (max, member) => Math.max(max, infraDistanceMeters(center, member.coord)),
      0
    );
    const lines = [];
    members.forEach(member => {
      const line = infraText(member.props.line) || infraText(member.props.name);
      if (line && !lines.includes(line)) lines.push(line);
    });
    const roadCount = members.filter(member => member.props.kind !== 'pedestrian').length;
    return {
      members,
      center,
      radius: Math.max(52, Math.min(150, spread + 44)),
      lines,
      roadCount,
      pedestrianCount: members.length - roadCount
    };
  }).sort((a, b) => b.members.length - a.members.length);
}

function infraCircleRing(center, radius, points = 40) {
  const dLat = radius / 110540;
  const dLon = radius / (111320 * Math.cos(center[0] * Math.PI / 180));
  const ring = [];
  for (let i = 0; i < points; i++) {
    const angle = (i / points) * Math.PI * 2;
    ring.push([
      center[0] + Math.sin(angle) * dLat,
      center[1] + Math.cos(angle) * dLon
    ]);
  }
  return ring;
}

function infraCrossingGroupTitle(group) {
  const count = `${group.members.length} crossings`;
  const line = group.lines[0];
  return line ? `${count} · ${line}` : count;
}

function infraCrossingGroupPopup(group) {
  const count = group.members.length;
  const summary = `${group.roadCount} road · ${group.pedestrianCount} pedestrian`;
  const members = group.members.slice().sort((a, b) => {
    const pedestrianRank = (a.props.kind === 'pedestrian' ? 1 : 0) - (b.props.kind === 'pedestrian' ? 1 : 0);
    if (pedestrianRank) return pedestrianRank;
    return infraCrossingTitle(a.props).localeCompare(infraCrossingTitle(b.props));
  });

  const cards = members.map(({ props }, index) => {
    const kindLabel = props.kind === 'pedestrian' ? 'Pedestrian crossing' : 'Road level crossing';
    const osm = infraOsmDetails(props);
    const facts = [
      infraFact('Line', props.line),
      infraFact('Operator', props.operator),
      infraFact('Protection', props.protection),
      infraFact('Access', props.access),
      infraFact('Inventory ref', props.inventory_ref),
      infraFact('TfNSW no.', props.tfnsw_number),
      infraFact('OSM ID', osm.id)
    ].join('');
    const tags = infraTagsHtml(props);
    const source = props.source === 'osm+tfnsw'
      ? 'OpenStreetMap + Transport for NSW'
      : props.source === 'tfnsw'
        ? 'Transport for NSW Open Data'
        : 'OpenStreetMap';
    return `
      <article class="popup-crossing-card">
        <div class="popup-crossing-head">
          <span class="popup-kind ${props.kind === 'pedestrian' ? 'kind-crossing ped' : 'kind-crossing'}">${esc(kindLabel)}</span>
          <span class="popup-crossing-index">#${index + 1}</span>
        </div>
        <div class="popup-crossing-title">${esc(infraCrossingTitle(props))}</div>
        ${facts ? `<div class="popup-facts">${facts}</div>` : ''}
        ${tags}
        <div class="popup-muted">Source: ${esc(source)}</div>
        ${osm.links ? `<div class="popup-infra-links">${osm.links}</div>` : ''}
      </article>`;
  }).join('');

  return `
    <div class="popup-crossing-group">
      <span class="popup-kind kind-crossing-group">Crossing group</span>
      <div class="popup-title">${esc(count)} related level crossings</div>
      <div class="popup-muted">${esc(summary)}${group.lines.length ? ` · ${esc(group.lines.slice(0, 3).join(', '))}` : ''}</div>
      <div class="popup-crossing-list">${cards}</div>
      <div class="popup-muted popup-crossing-foot">Scrolling list · tap any OSM link to view or edit</div>
    </div>`;
}

function applyInfrastructureLayers() {
  const maintenance = infraState.layers.maintenance;
  const crossings = infraState.layers.crossings;
  const zoomEnough = map.getZoom() >= INFRA_CROSSING_MIN_ZOOM;

  if (infraState.loaded) {
    const showMaintenance = infraState.prefs.maintenance;
    const showCrossings = infraState.prefs.crossings &&
      infraState.prefs.crossingsScope !== 'none' && zoomEnough;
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
  if (legendCrossings) {
    legendCrossings.hidden = !(infraState.loaded &&
      infraState.prefs.crossings && infraState.prefs.crossingsScope !== 'none');
  }
}

function crossingIsYard(props) {
  return !!(props && (props.yard === true || infraText(props.line) === 'Rail yard'));
}

function visibleCrossingFeatures() {
  const features = infraState.crossingFeatures || [];
  if (infraState.prefs.crossingsScope === 'all') return features;
  return features.filter(feature => !crossingIsYard(feature.properties || {}));
}

function buildCrossingLayers() {
  const oldLayer = infraState.layers.crossings;
  if (oldLayer && map.hasLayer(oldLayer)) map.removeLayer(oldLayer);

  const features = visibleCrossingFeatures();
  infraState.visibleCrossingFeatures = features;
  const crossingRenderer = L.svg({ pane: 'crossingPane' });
  const crossingLayer = L.layerGroup();
  const crossingGroups = groupCrossingFeatures(features, INFRA_CROSSING_GROUP_METERS);

  crossingGroups.forEach(group => {
    if (group.members.length === 1) {
      const { coord, props } = group.members[0];
      const pedestrian = props.kind === 'pedestrian';
      const marker = L.circleMarker(coord, {
        renderer: crossingRenderer,
        radius: pedestrian ? 3.4 : 4.6,
        color: '#062732',
        weight: 1.2,
        opacity: 0.95,
        fillColor: INFRA_CROSSING_COLOUR,
        fillOpacity: 0.95,
        className: 'crossing-dot',
        bubblingMouseEvents: false
      });
      marker.bindTooltip(esc(infraCrossingTitle(props)), {
        direction: 'top',
        offset: [0, -3],
        className: 'infra-tooltip tip-crossing',
        opacity: 1
      });
      marker.bindPopup(() => infraCrossingPopup(props), popupOptions());
      crossingLayer.addLayer(marker);
      return;
    }

    const region = L.polygon(infraCircleRing(group.center, group.radius), {
      renderer: crossingRenderer,
      interactive: true,
      bubblingMouseEvents: false,
      className: 'crossing-region',
      color: INFRA_CROSSING_GROUP_COLOUR,
      weight: 2.2,
      opacity: 0.95,
      fillColor: INFRA_CROSSING_GROUP_COLOUR,
      fillOpacity: 0.16
    });
    const title = infraCrossingGroupTitle(group);
    region.bindTooltip(esc(title), {
      direction: 'top',
      offset: [0, -4],
      className: 'infra-tooltip tip-crossing-group',
      opacity: 1,
      sticky: true
    });
    region.bindPopup(() => infraCrossingGroupPopup(group), popupOptions(330));
    crossingLayer.addLayer(region);
  });
  infraState.layers.crossings = crossingLayer;

  const total = infraState.crossingFeatures.length;
  const hidden = Math.max(0, total - features.length);
  const crossingsCount = $('crossingsCount');
  if (crossingsCount) {
    crossingsCount.textContent = String(features.length);
    const roadCount = features.filter(f => (f.properties || {}).kind !== 'pedestrian').length;
    const pedestrianCount = features.length - roadCount;
    crossingsCount.title = `${roadCount} road · ${pedestrianCount} pedestrian · ${crossingGroups.length} mapped crossing areas` +
      (hidden ? ` · ${hidden} yard crossings hidden` : '');
  }

  applyInfrastructureLayers();
}

function renderInfrastructure(data) {
  if (!data || data.status === 'unavailable' || data.status === 'error') {
    throw new Error('Infrastructure data is unavailable.');
  }
  const maintenanceFeatures = (data.maintenance_centres && data.maintenance_centres.features) || [];
  const crossingFeatures = (data.level_crossings && data.level_crossings.features) || [];
  infraState.crossingFeatures = crossingFeatures;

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

  infraState.loaded = true;

  const maintenanceCount = $('maintenanceCount');
  if (maintenanceCount) maintenanceCount.textContent = String(maintenanceFeatures.length);

  buildCrossingLayers();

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
  const previousScope = infraState.prefs.crossingsScope;
  infraState.prefs.maintenance = !!(maintenanceBox && maintenanceBox.checked);
  const crossingsOn = !!(crossingsBox && crossingsBox.checked);
  if (crossingsOn) {
    if (!infraState.prefs.crossingsScope || infraState.prefs.crossingsScope === 'none') {
      infraState.prefs.crossingsScope = infraState.lastCrossingsScope || 'line';
    }
  } else {
    if (infraState.prefs.crossingsScope !== 'none') {
      infraState.lastCrossingsScope = infraState.prefs.crossingsScope;
    }
    infraState.prefs.crossingsScope = 'none';
  }
  infraState.prefs.crossings = crossingsOn;
  saveInfraPrefs();
  if (crossingsOn && map.getZoom() < INFRA_CROSSING_MIN_ZOOM) {
    showMapToast('Zoom in to see level crossings.');
  }
  if (infraState.loaded &&
      previousScope !== infraState.prefs.crossingsScope &&
      infraState.prefs.crossingsScope !== 'none') {
    buildCrossingLayers();
  } else {
    applyInfrastructureLayers();
  }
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
    crossingsBox.checked = infraState.prefs.crossings && infraState.prefs.crossingsScope !== 'none';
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

/* ---------------- OpenRailwayMap-inspired map modes ---------------- */

function mapWrapElement() {
  return document.querySelector('.map-wrap');
}

function renderStylePanel() {
  const panel = $('mapStylePanel');
  if (!panel) return;
  if (mapModeState.stylePanelCollapsed == null) {
    mapModeState.stylePanelCollapsed = window.matchMedia('(max-width: 760px)').matches;
  }
  const collapsed = !!mapModeState.stylePanelCollapsed;
  const mode = mapModeState.mode;
  const title = mode === 'infrastructure'
    ? 'Infrastructure presets'
    : mode === 'operator' ? 'Operator' : 'Routes';

  let body = '';
  if (mode === 'infrastructure') {
    body = Object.entries(ORM_TILE_STYLES).map(([key, style]) => `
      <button type="button" class="style-preset ${key === mapModeState.preset ? 'active' : ''}"
              data-preset="${esc(key)}" role="radio" aria-checked="${key === mapModeState.preset ? 'true' : 'false'}">
        <span class="style-radio" aria-hidden="true"></span>
        <span class="style-preset-text">
          <strong>${esc(style.label)}</strong>
          <small>${esc(style.description)}</small>
        </span>
      </button>`).join('');
  } else if (mapModeState.linesLoading) {
    body = `<div class="style-panel-message">Loading ${mode === 'operator' ? 'operator' : 'route'} geometry…</div>`;
  } else if (mapModeState.linesError) {
    body = `
      <div class="style-panel-message error">
        ${esc(mapModeState.linesError)}
        <button type="button" class="style-retry" data-style-retry>Retry</button>
      </div>`;
  } else if (!mapModeState.linesData) {
    body = '<div class="style-panel-message">Loading route geometry…</div>';
  } else if (mode === 'operator') {
    const operators = mapModeState.linesData.operators || [];
    body = operators.length
      ? operators.map(op => {
          const name = String(op.name || 'Other operators');
          const colour = normalizeColour(op.color) || operatorColourFor(name);
          const lineCount = Array.isArray(op.line_ids) ? op.line_ids.length : 0;
          const visible = !mapModeState.hiddenOperators.has(name);
          return `
            <label class="style-option ${visible ? '' : 'is-off'}">
              <input type="checkbox" data-operator="${esc(name)}" ${visible ? 'checked' : ''}>
              <span class="style-swatch" style="background:${colour}" aria-hidden="true"></span>
              <span class="style-option-text">
                <strong>${esc(name)}</strong>
                <small>${lineCount} line${lineCount === 1 ? '' : 's'}</small>
              </span>
            </label>`;
        }).join('') + '<div class="style-panel-note">Toggle operators to show or hide their lines. Trains take the operator colour.</div>'
      : '<div class="style-panel-message">No operator data is available yet.</div>';
  } else {
    const lines = mapModeState.linesData.lines || [];
    body = lines.length
      ? lines.map(line => {
          const id = String(line.id || '');
          const name = String(line.name || id || 'Route');
          const colour = normalizeColour(line.color) || '#6F818E';
          const routeCount = Array.isArray(line.routes) ? line.routes.length : 0;
          const visible = !mapModeState.hiddenLines.has(id);
          const sub = [line.operator, `${routeCount} route${routeCount === 1 ? '' : 's'}`]
            .filter(Boolean).map(esc).join(' · ');
          return `
            <label class="style-option ${visible ? '' : 'is-off'}">
              <input type="checkbox" data-line="${esc(id)}" ${visible ? 'checked' : ''}>
              <span class="style-swatch" style="background:${colour}" aria-hidden="true"></span>
              <span class="style-option-text">
                <strong>${esc(name)}</strong>
                <small>${sub}</small>
              </span>
            </label>`;
        }).join('') + '<div class="style-panel-note">Toggle a route to show or hide its line on the map.</div>'
      : '<div class="style-panel-message">No route geometry is available yet.</div>';
  }

  panel.innerHTML = `
    <button type="button" class="style-panel-head" id="stylePanelToggle" aria-expanded="${collapsed ? 'false' : 'true'}">
      <span>${esc(title)}</span>
      <span class="style-panel-chevron" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
    </button>
    <div class="style-panel-body" ${collapsed ? 'hidden' : ''}>${body}</div>
  `;
}

function clearRailLines() {
  if (mapModeState.railLinesLayer && map.hasLayer(mapModeState.railLinesLayer)) {
    map.removeLayer(mapModeState.railLinesLayer);
  }
  mapModeState.railLinesLayer = null;
  mapModeState.lineLayers = new Map();
}

function applyRailLineVisibility() {
  const root = mapModeState.railLinesLayer;
  if (!root) return;
  const active = mapModeState.mode === 'operator' || mapModeState.mode === 'lines';
  if (active && !map.hasLayer(root)) root.addTo(map);
  if (!active && map.hasLayer(root)) map.removeLayer(root);
  if (!active) return;

  mapModeState.lineLayers.forEach((entry, id) => {
    const line = entry.line;
    let visible = true;
    if (mapModeState.mode === 'operator') {
      visible = !mapModeState.hiddenOperators.has(String(line.operator || 'Other operators'));
    } else {
      visible = !mapModeState.hiddenLines.has(String(id));
    }
    if (visible && !root.hasLayer(entry.group)) root.addLayer(entry.group);
    if (!visible && root.hasLayer(entry.group)) root.removeLayer(entry.group);
  });
}

function renderRailLines() {
  clearRailLines();
  const data = mapModeState.linesData;
  const active = mapModeState.mode === 'operator' || mapModeState.mode === 'lines';
  if (!data || !active) return;

  const root = L.layerGroup();
  mapModeState.railLinesLayer = root;
  root.addTo(map);

  (data.lines || []).forEach(line => {
    const colour = mapModeState.mode === 'operator'
      ? operatorColourFor(line.operator)
      : (normalizeColour(line.color) || '#6F818E');
    const group = L.layerGroup();

    (line.paths || []).forEach(path => {
      if (!Array.isArray(path) || path.length < 2) return;
      L.polyline(path, {
        renderer: railLinesRenderer,
        pane: 'railLinesPane',
        color: '#071019',
        weight: 7,
        opacity: .5,
        interactive: false,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);
      L.polyline(path, {
        renderer: railLinesRenderer,
        pane: 'railLinesPane',
        color: colour,
        weight: 4,
        opacity: .94,
        interactive: false,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);
    });

    if (group.getLayers().length) {
      mapModeState.lineLayers.set(String(line.id), { line, colour, group });
    }
  });

  applyRailLineVisibility();
}

function ensureMapLines(force = false) {
  if (mapModeState.linesData && !force) {
    renderRailLines();
    return;
  }
  if (mapModeState.linesLoading) return;

  window.clearTimeout(mapModeState.linesRetry);
  mapModeState.linesLoading = true;
  mapModeState.linesError = null;
  renderStylePanel();

  fetch('/api/map/lines', { cache: 'no-store' })
    .then(async response => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || `Route geometry unavailable (${response.status}).`);
      }
      if (!Array.isArray(data.lines)) {
        throw new Error('Route geometry is unavailable.');
      }
      mapModeState.linesData = data;
      mapModeState.linesError = null;
      mapModeState.linesLoading = false;
      mapModeState.linesRetryCount = 0;
      renderRailLines();
      renderStylePanel();
    })
    .catch(err => {
      mapModeState.linesLoading = false;
      mapModeState.linesError = err.message || 'Route geometry is unavailable.';
      renderStylePanel();
      if (mapModeState.mode !== 'infrastructure' && mapModeState.linesRetryCount < 15) {
        mapModeState.linesRetryCount += 1;
        mapModeState.linesRetry = window.setTimeout(() => {
          if (mapModeState.mode !== 'infrastructure' && !mapModeState.linesData) {
            ensureMapLines();
          }
        }, 4000);
      }
    });
}

function syncRailLines() {
  const active = mapModeState.mode === 'operator' || mapModeState.mode === 'lines';
  if (!active) {
    clearRailLines();
    return;
  }
  if (mapModeState.linesData) {
    renderRailLines();
  } else {
    clearRailLines();
    ensureMapLines();
  }
}

function refreshMarkerStyles() {
  markers.forEach((marker, id) => {
    const vehicle = vehicleCache.get(String(id));
    if (!vehicle) return;
    marker.setIcon(markerIcon(vehicle));
    marker.setPopupContent(popupHtml(vehicle));
  });

  if (trackedVehicle) {
    renderTrainPanel(trackedVehicle);
    if (trackedRouteLine) {
      const colour = lineColour(trackedVehicle);
      trackedRouteLine.setStyle({ color: colour });
      trackedRouteEnds.forEach(end => {
        if (end && typeof end.setStyle === 'function') end.setStyle({ fillColor: colour });
      });
    }
  }
}

function renderMapLegend() {
  const markerText = $('legendMarkerText');
  const modeItem = $('legendMode');
  const modeText = $('legendModeText');
  if (markerText) {
    markerText.textContent = mapModeState.mode === 'operator'
      ? 'Run number · operator colour'
      : 'Run number · line colour';
  }
  if (modeItem) {
    modeItem.hidden = mapModeState.mode === 'infrastructure' && mapSettings.orm === false;
  }
  if (modeText) {
    modeText.textContent = mapModeState.mode === 'operator'
      ? 'Lines & trains · operator colour'
      : mapModeState.mode === 'lines'
        ? 'Lines & trains · route colour'
        : 'OpenRailwayMap railway map';
  }
}

function applyMapMode() {
  setBaseTile();

  const wrap = mapWrapElement();
  if (wrap) wrap.dataset.mapMode = mapModeState.mode;

  document.querySelectorAll('.map-mode-btn').forEach(button => {
    const active = button.dataset.mapMode === mapModeState.mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  renderStylePanel();
  syncRailLines();
  refreshMarkerStyles();
  renderMapLegend();
}

function setMapMode(mode) {
  if (!MAP_MODE_LABELS[mode]) return;
  if (mode === mapModeState.mode) {
    if (mode !== 'infrastructure' && !mapModeState.linesData && !mapModeState.linesLoading) {
      mapModeState.linesRetryCount = 0;
      ensureMapLines();
    }
    return;
  }
  mapModeState.mode = mode;
  if (mode !== 'infrastructure') mapModeState.linesRetryCount = 0;
  saveMapModePrefs();
  applyMapMode();
}

const MAP_ABOUT_CONTENT = {
  about: `
    <h2 id="mapAboutHeading">About OpenRailsNSW</h2>
    <p class="map-about-lead">Live train tracking across the Sydney rail network with OpenStreetMap and OpenRailwayMap backgrounds.</p>
    <p>The default background is OpenStreetMap Carto, with OpenRailwayMap railway tiles overlaid in
       a separate pane. Map settings can hide either layer, switch the background to NSW DCS
       satellite imagery (SIX Maps) or custom XYZ tiles, and toggle live trains, station areas,
       maintenance centres and level crossings (None, On line or All). Infrastructure presets
       switch between standard, max speed, signals, electrification and gauge views.</p>
    <p>Stations glow as amber capsules aligned with the tracks: click one for an OpenRailwayMap-style
       station card with OSM ID links, photo, tags and route relations, then click the station name
       for live trains in the full station panel. Level crossings on railway lines show by default;
       rail-yard crossings appear when set to All. Related crossings glow as red group areas with a
       combined OSM popup. Operator and Line colours views add simplified route geometry on top of
       a muted background, colouring lines and live trains by operator or by line colour.</p>
    <div class="map-about-grid">
      <div><span>Live positions</span><strong>Transport for NSW GTFS Realtime</strong></div>
      <div><span>Base map</span><strong>OSM Carto · OpenRailwayMap · NSW DCS</strong></div>
      <div><span>Station metadata</span><strong>OpenStreetMap · Wikipedia · Wikidata</strong></div>
      <div><span>Version</span><strong>0.9.8-alpha</strong></div>
    </div>
    <div class="map-about-links">
      <a href="/timetable">Network timetable ↗</a>
      <a href="/events">Events ↗</a>
      <a href="https://openrailwaymap.org/" target="_blank" rel="noopener noreferrer">OpenRailwayMap ↗</a>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap ↗</a>
      <a href="https://github.com/tx-bers/OpenRailsNSW/blob/main/API.md" target="_blank" rel="noopener noreferrer">API docs ↗</a>
    </div>`,
  news: `
    <h2 id="mapAboutHeading">News</h2>
    <div class="map-about-news">
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.8-alpha</span>
        <strong>Refresh button rate limit</strong>
        <p>Pressing the map refresh button more than 3 times within 20 seconds pauses manual
           refreshes and slides a notice out from behind the refresh button with a live countdown.
           The notice stays for 5 seconds, then slips back behind the button.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.7-alpha</span>
        <strong>OpenRailwayMap-style station popups</strong>
        <p>Station areas now open a dark OpenRailwayMap-style station card with OSM element icons,
           monospace IDs and View/Edit links, a full-width photo with attribution, rounded tags and
           a scrollable routes list built from OpenRailwayMap route relations. Click the station
           name to open the live station panel.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.6-alpha</span>
        <strong>Track-aligned station areas &amp; level-crossing scope</strong>
        <p>Station areas are now clean amber capsules aligned with the railway, growing into larger
           rounded regions at interchanges, instead of wobbly rings. A new Level crossings setting
           offers None, On line and All; the default On line hides crossings inside rail yards,
           sidings and depots, while All shows them.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.5-alpha</span>
        <strong>Glowing station areas &amp; crossing groups</strong>
        <p>Stations are now glowing amber map areas instead of pins. Click an area for the last
           train that passed, the train at the platform and the next train due, with a More
           information button for the station panel. Related road and pedestrian level crossings
           are grouped into glowing red areas with one combined popup showing every OSM ID, link
           and tag.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.4-alpha</span>
        <strong>Map backgrounds &amp; settings</strong>
        <p>OSM Carto is back behind the OpenRailwayMap overlay. New Map settings control OSM
           Carto, the railway overlay, NSW DCS satellite or custom tile backgrounds, and live
           train, station, maintenance and level-crossing layers.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.3-alpha</span>
        <strong>OpenRailwayMap-style live map</strong>
        <p>New Infrastructure, Operator and Line colours map views, infrastructure presets,
           operator and route menus, scale bar, legend and railway data popups.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.3-alpha</span>
        <strong>Richer station &amp; railway details</strong>
        <p>Station stop info now includes OpenStreetMap IDs, View and Edit links, photos,
           type/state, references, network, Wikidata and Wikipedia. Maintenance centres and
           level crossings show OSM IDs, links and tags.</p>
      </article>
      <article class="map-about-news-item">
        <span class="map-about-version">v0.9.2-alpha</span>
        <strong>Timetable &amp; live tracking</strong>
        <p>OpenRailsNSW keeps live train tracking, station arrivals, alerts, events and the
           TripLists-style timetable.</p>
      </article>
    </div>
    <div class="map-about-links">
      <a href="/events">Open events &amp; heritage news ↗</a>
      <a href="/timetable">Browse the timetable ↗</a>
    </div>`
};

function renderAboutModal() {
  const modal = $('mapAboutModal');
  const body = $('mapAboutBody');
  if (!modal || !body) return;
  const tab = mapModeState.aboutTab === 'news' ? 'news' : 'about';
  body.innerHTML = MAP_ABOUT_CONTENT[tab];
  modal.querySelectorAll('[data-about-tab]').forEach(button => {
    const active = button.dataset.aboutTab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function setAboutModal(open, tab) {
  const modal = $('mapAboutModal');
  if (!modal) return;
  if (open) {
    if (tab) mapModeState.aboutTab = tab;
    renderAboutModal();
    modal.hidden = false;
  } else {
    modal.hidden = true;
  }
}

function initMapModes() {
  document.querySelectorAll('.map-mode-btn').forEach(button => {
    button.addEventListener('click', () => setMapMode(button.dataset.mapMode));
  });

  const panel = $('mapStylePanel');
  if (panel) {
    panel.addEventListener('click', event => {
      if (event.target.closest('#stylePanelToggle')) {
        mapModeState.stylePanelCollapsed = !mapModeState.stylePanelCollapsed;
        renderStylePanel();
        return;
      }
      if (mapModeState.mode === 'infrastructure') {
        const preset = event.target.closest('[data-preset]');
        if (preset) {
          const value = preset.dataset.preset;
          if (ORM_TILE_STYLES[value] && value !== mapModeState.preset) {
            mapModeState.preset = value;
            saveMapModePrefs();
            setBaseTile();
            renderStylePanel();
          }
          return;
        }
      }
      if (event.target.closest('[data-style-retry]')) {
        mapModeState.linesError = null;
        mapModeState.linesRetryCount = 0;
        ensureMapLines(true);
      }
    });

    panel.addEventListener('change', event => {
      const input = event.target.closest('input[data-operator], input[data-line]');
      if (!input) return;
      if (input.dataset.operator != null) {
        if (input.checked) mapModeState.hiddenOperators.delete(input.dataset.operator);
        else mapModeState.hiddenOperators.add(input.dataset.operator);
      } else if (input.dataset.line != null) {
        if (input.checked) mapModeState.hiddenLines.delete(input.dataset.line);
        else mapModeState.hiddenLines.add(input.dataset.line);
      }
      applyRailLineVisibility();
      renderStylePanel();
    });
  }

  const legendBtn = $('legendBtn');
  const legend = $('mapLegend');
  if (legendBtn && legend) {
    legendBtn.addEventListener('click', () => {
      const show = legend.hidden;
      legend.hidden = !show;
      legendBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
    });
  }

  const aboutBtn = $('aboutBtn');
  if (aboutBtn) aboutBtn.addEventListener('click', () => setAboutModal(true));
  const aboutClose = $('mapAboutClose');
  if (aboutClose) aboutClose.addEventListener('click', () => setAboutModal(false));
  const aboutModal = $('mapAboutModal');
  if (aboutModal) {
    aboutModal.addEventListener('click', event => {
      if (event.target.closest('[data-map-about-close]')) setAboutModal(false);
      const tab = event.target.closest('[data-about-tab]');
      if (tab) {
        mapModeState.aboutTab = tab.dataset.aboutTab === 'news' ? 'news' : 'about';
        renderAboutModal();
      }
    });
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && aboutModal && !aboutModal.hidden) {
      event.stopPropagation();
      setAboutModal(false);
    }
  });

  mapModeState.stylePanelCollapsed = window.matchMedia('(max-width: 760px)').matches;
  applyMapMode();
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

function categoryMatches(category, code) {
  if (category === code) return true;
  return category.startsWith(code) && /^\d/.test(category.slice(code.length));
}

function matchesTrainFilter(v, categoryCounts = null) {
  const category = String(v.vehicle_category_id || '').toUpperCase();
  const routeId = String(v.route_id || '');
  const routeName = String(v.route_name || '').toLowerCase();
  const setName = String(v.set_name || '').toLowerCase();

  // Check individual codes / groups
  for (const f of selectedFilters) {
    if (trainGroups[f]) {
      if (trainGroups[f].some(code => categoryMatches(category, code))) return true;
    }
    if (['AM', 'A', 'B', 'M', 'T', 'C', 'K', 'S', 'D', 'H', 'V', 'J', 'N', 'P', 'X', 'R'].includes(f)) {
      if (categoryMatches(category, f)) return true;
    }
  }

  // Miscellaneous checks
  if (selectedFilters.has('indianPacific') && (routeId.includes('IP') || routeName.includes('indian pacific') || setName.includes('indian pacific'))) return true;
  if (selectedFilters.has('heritage') && (routeName.includes('heritage') || setName.includes('heritage'))) return true;
  if (selectedFilters.has('inspection') && (category.startsWith('I') || routeName.includes('inspection') || setName.includes('inspection'))) return true;
  if (selectedFilters.has('freight') && (routeId.startsWith('RTTA') || routeName.includes('freight') || routeName.includes('non-revenue') || setName.includes('freight'))) return true;

  return false;
}


function trainsVisible() {
  return mapSettings.trains !== false;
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

  const carriageOptions =
    '<option value="all">All carriage counts</option>' +
    carriages.map(c => `<option value="${c}">${c} cars</option>`).join('');
  if (carriageFilter.dataset.options !== carriageOptions) {
    carriageFilter.innerHTML = carriageOptions;
    carriageFilter.dataset.options = carriageOptions;
  }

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
      });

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

    if (matchesSet && matchesCarriages && trainsVisible()) {
      if (!map.hasLayer(marker)) marker.addTo(map);
    } else {
      if (map.hasLayer(marker)) map.removeLayer(marker);
    }
  });

  const listHtml = visibleVehicles.length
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

  const list = $('vehicleList');
  if (list.dataset.html !== listHtml) {
    const scrollTop = list.scrollTop;
    list.innerHTML = listHtml;
    list.dataset.html = listHtml;
    list.scrollTop = scrollTop;
  }
}

$('vehicleList').addEventListener('click', event => {
  const item = event.target.closest('.vehicle-item');
  if (item) selectVehicle(item.dataset.id);
});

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

$('refreshBtn').addEventListener('click', handleRefreshClick);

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
        return trainGroups[code].some(c => categoryMatches(cat, c));
      }
      if (['AM', 'A', 'B', 'M', 'T', 'C', 'K', 'S', 'D', 'H', 'V', 'J', 'N', 'P', 'X', 'R'].includes(code)) {
        return categoryMatches(cat, code);
      }
      if (code === 'indianPacific') return rid.includes('IP') || rname.includes('indian pacific') || sname.includes('indian pacific');
      if (code === 'heritage') return rname.includes('heritage') || sname.includes('heritage');
      if (code === 'inspection') return cat.startsWith('I') || rname.includes('inspection') || sname.includes('inspection');
      if (code === 'freight') return rid.startsWith('RTTA') || rname.includes('freight') || rname.includes('non-revenue') || sname.includes('freight');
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
      `v${stats.version || '0.9.8-alpha'} · ${visitors.toLocaleString()} ${label}`;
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
initMapModes();
setInterval(loadVehicles, 15000);
setInterval(loadStats, 60000);
