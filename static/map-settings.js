/* Shared map background and layer preferences (map + settings pages). */
(function (global) {
  'use strict';

  const KEY = 'orails.mapSettings';
  const LEGACY_LAYERS_KEY = 'orails.layers';
  const DEFAULT_SATELLITE_URL =
    'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/%7Bz%7D/%7By%7D/%7Bx%7D';
  const BASEMAPS = ['osm', 'nsw', 'custom', 'none'];
  const CROSSING_SCOPES = ['none', 'line', 'all'];
  const DEFAULTS = {
    basemap: 'osm',
    satelliteUrl: DEFAULT_SATELLITE_URL,
    orm: true,
    trains: true,
    stations: true,
    maintenance: true,
    crossings: true,
    crossingsScope: 'line'
  };

  function normalizeTileUrl(value) {
    const url = String(value || '').trim();
    if (!url) return '';
    return url
      .replace(/%7B/gi, '{')
      .replace(/%7D/gi, '}')
      .replace(/\{Z\}/g, '{z}')
      .replace(/\{X\}/g, '{x}')
      .replace(/\{Y\}/g, '{y}');
  }

  function isValidTileUrl(value) {
    const url = normalizeTileUrl(value);
    return /^https?:\/\//i.test(url) &&
      /\{z\}/i.test(url) &&
      /\{x\}/i.test(url) &&
      /\{y\}/i.test(url);
  }

  function readJson(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (err) {
      return {};
    }
  }

  function read() {
    const saved = readJson(KEY);
    const legacyLayers = readJson(LEGACY_LAYERS_KEY);
    const merged = Object.assign({}, DEFAULTS);

    // Migrate the old infrastructure toggles the first time the new map
    // settings are read.
    if (typeof legacyLayers.maintenance === 'boolean') {
      merged.maintenance = legacyLayers.maintenance;
    }
    if (typeof legacyLayers.crossings === 'boolean') {
      merged.crossings = legacyLayers.crossings;
    }

    Object.assign(merged, saved);
    if (!BASEMAPS.includes(merged.basemap)) merged.basemap = DEFAULTS.basemap;

    ['orm', 'trains', 'stations', 'maintenance', 'crossings'].forEach((key) => {
      if (typeof merged[key] !== 'boolean') merged[key] = DEFAULTS[key];
    });

    // Level crossings have three scopes: none, on line (default) and all.
    // Older versions only stored a boolean; true meant the layer was on.
    if (CROSSING_SCOPES.includes(saved.crossingsScope)) {
      merged.crossingsScope = saved.crossingsScope;
    } else if (typeof merged.crossings === 'boolean') {
      merged.crossingsScope = merged.crossings ? 'line' : 'none';
    } else {
      merged.crossingsScope = DEFAULTS.crossingsScope;
    }
    merged.crossings = merged.crossingsScope !== 'none';

    merged.satelliteUrl = normalizeTileUrl(merged.satelliteUrl);
    if (!isValidTileUrl(merged.satelliteUrl)) {
      merged.satelliteUrl = normalizeTileUrl(DEFAULT_SATELLITE_URL);
    }
    if (merged.basemap === 'custom' && !isValidTileUrl(merged.satelliteUrl)) {
      merged.basemap = 'osm';
    }
    return merged;
  }

  function save(patch) {
    const patchData = patch || {};
    const next = Object.assign({}, read(), patchData);
    if (!BASEMAPS.includes(next.basemap)) next.basemap = DEFAULTS.basemap;

    ['orm', 'trains', 'stations', 'maintenance', 'crossings'].forEach((key) => {
      next[key] = next[key] !== false;
    });

    if (CROSSING_SCOPES.includes(patchData.crossingsScope)) {
      next.crossingsScope = patchData.crossingsScope;
      next.crossings = next.crossingsScope !== 'none';
    } else if (typeof patchData.crossings === 'boolean') {
      if (!patchData.crossings) {
        next.crossingsScope = 'none';
      } else if (!CROSSING_SCOPES.includes(next.crossingsScope) || next.crossingsScope === 'none') {
        next.crossingsScope = 'line';
      }
      next.crossings = next.crossingsScope !== 'none';
    } else {
      if (!CROSSING_SCOPES.includes(next.crossingsScope)) {
        next.crossingsScope = next.crossings ? 'line' : 'none';
      }
      next.crossings = next.crossingsScope !== 'none';
    }

    next.satelliteUrl = normalizeTileUrl(next.satelliteUrl);
    if (!isValidTileUrl(next.satelliteUrl)) {
      next.satelliteUrl = normalizeTileUrl(DEFAULT_SATELLITE_URL);
    }
    if (next.basemap === 'custom' && !isValidTileUrl(next.satelliteUrl)) {
      next.basemap = 'osm';
    }

    try {
      localStorage.setItem(KEY, JSON.stringify(next));
      // Keep the legacy key in sync for pre-0.9.4 pages.
      localStorage.setItem(LEGACY_LAYERS_KEY, JSON.stringify({
        maintenance: next.maintenance,
        crossings: next.crossings
      }));
    } catch (err) {
      // The map still uses the new values for this page load.
    }
    return next;
  }

  function reset() {
    try {
      localStorage.removeItem(KEY);
      localStorage.removeItem(LEGACY_LAYERS_KEY);
    } catch (err) {
      // Nothing else to clear when storage is unavailable.
    }
    return read();
  }

  global.ORailsMapSettings = {
    KEY,
    LEGACY_LAYERS_KEY,
    DEFAULTS,
    CROSSING_SCOPES,
    DEFAULT_SATELLITE_URL,
    normalizeTileUrl,
    isValidTileUrl,
    read,
    save,
    reset
  };
})(window);
