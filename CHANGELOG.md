# Changelog

All notable changes to **OpenRailsNSW** are recorded here. The project is in alpha, so
versions use the `0.x.y-alpha` format and may include breaking changes.

## [0.9.8-alpha] - 23 December 2026

### Added

- **Refresh rate limit and sliding notice**: pressing the map refresh button more than three
  times within 20 seconds blocks further manual refreshes and slides a notice out from behind
  the refresh button with a live countdown and the message `HEY you, please wait 20 seconds
  before pressing the refresh button again, pressing the "refresh button" quickly can cause
  our api resources to be limited.` The notice stays for 5 seconds, slips back behind the
  button, and manual refresh is available again after the 20-second wait. Includes dark and
  light themes, mobile sizing and reduced-motion support.

## [0.9.7-alpha] - 23 December 2026

### Changed

- **OpenRailwayMap-style station popup**: station areas now open a dark 240px station card
  matching OpenRailwayMap's design, with the `Station` label, station name button, OSM
  node/way/relation type icon, monospace OSM id, blue outlined View/Edit links, full-width
  Wikimedia photo with attribution and rounded inline chips for Type, State, References,
  Operator/Owner, Network, Wikidata, Wikipedia and Wikimedia Commons (values such as `train`
  and `present` in lowercase).
- **Route relations in station popups**: the routes list is built from OpenRailwayMap route
  relations, keeping duplicate and variant labels with their exact counts and coloured dots
  (for example Parramatta 16, Strathfield 30, Wentworthville 4) in a scrollable list, and falls
  back to timetable lines when route relations are unavailable.
- Clicking a station name opens the station side panel with live trains and timetable
  information; station popups no longer embed last/current/next rows.
- Light theme overrides for the station card, chips and links.

### Added

- `GET /api/stations/<station_id>/osm` now returns `station_routes` (`label`, `color`,
  `route_id`) from the OpenRailwayMap station feature API, cached with the station record for
  24 hours.

## [0.9.6-alpha] - 22 December 2026

### Changed

- **Track-aligned station areas**: replaced the 44-point wobble ring with a clean
  stadium/capsule oriented along the railway. Small stations are elongated capsules (Chester Hill,
  Harris Park) and larger interchanges become wider rounded regions (Blacktown, Parramatta,
  Redfern, Central) sized from line and platform counts. `GET /api/stations` now also returns the
  station platform count so the client can size areas consistently.

### Added

- **Level-crossing scope**: Map settings now has a **Level crossings** dropdown with exactly
  **None**, **On line** (default) and **All**. On line hides crossings inside rail yards, sidings
  and depots; All includes them. Legacy boolean `crossings` preferences migrate automatically.
- **Yard classification**: infrastructure bundles now flag rail-yard crossings with a durable
  `yard: true` property, derived from OSM `service=yard`/`usage=yard` and yard/siding/depot line
  names. The map layer list reports how many yard crossings are hidden, and in-station crossings
  remain visible above station areas.

## [0.9.5-alpha] - 22 December 2026

### Added

- **Glowing station areas**: stations are now drawn as amber glowing regions covering the
  station footprint (sized from the station's line and platform counts) instead of point
  markers, on a dedicated map pane below live trains and above rail lines. Station areas
  appear from zoom 11 and can be toggled off in Map settings while station search keeps
  working.
- **Station area popup**: clicking a station area shows the last train that passed, the train
  currently at the platform (if any) and the next train due, each with line chip, destination,
  platform, time, set name and delay, plus a **More information** button that opens the full
  station panel.
- **`GET /api/stations/<station_id>/summary`**: lightweight no-cache endpoint that builds the
  last/current/next movements from active trip offsets and full timetable calling points, so
  past trains survive stops dropped from the realtime feed.
- **Grouped level crossings**: crossings within 120 m are clustered client-side into glowing
  red group regions; clicking one opens a scrollable combined popup listing every related
  crossing with its kind, title, line, operator, protection, access, OSM ID, View/Edit links
  and tags. Isolated crossings stay as small cyan markers with the existing popup.

### Changed

- Station markers, the stations layer and its Map settings description now refer to station
  areas; the legend lists Station area and Crossing group entries.
- Map About/News dialog and settings changelog describe the new region behaviour.

## [0.9.4-alpha] - 21 December 2026

### Added

- **Map settings**: new Map card in `/settings` with switches for the OSM Carto background and
  the OpenRailwayMap overlay, a satellite imagery choice (Off, NSW DCS, Custom), a custom XYZ
  tile URL field with `{z}`/`{x}`/`{y}` validation and an NSW default reset.
- **NSW DCS satellite imagery**: optional SIX Maps aerial imagery background with attribution to
  NSW Department of Customer Service, plus support for custom tile URLs (encoded or plain
  placeholders, ArcGIS `{z}/{y}/{x}` order accepted).
- **Live layer toggles**: show or hide live train markers, station markers, maintenance centres
  and level crossings from Map settings; the train list and station search keep working while
  markers are hidden.
- Map preferences are saved per device in `orails.mapSettings`; legacy `orails.layers`
  maintenance-centre and level-crossing choices migrate automatically.

### Changed

- **Restored OSM Carto background**: the live map now defaults to OpenStreetMap Carto tiles with
  OpenRailwayMap tiles rendered in a separate overlay pane, instead of OpenRailwayMap directly in
  the default tile pane.
- Basemap and OpenRailwayMap panes are muted separately for Operator and Line colours modes.
- The legend hides the OpenRailwayMap entry while the overlay is off, and the map About/News
  dialog and documentation describe the new backgrounds and Map settings.

### Fixed

- Live map no longer loses its background when only OpenRailwayMap tiles are shown.

## [0.9.3-alpha] - 18 December 2026

### Added

- **OpenRailwayMap-style live map**: replaced the default OpenStreetMap Carto base with
  OpenRailwayMap raster tiles, muted behind route overlays, plus a scale bar and
  OpenRailwayMap attribution.
- **Map mode selector** with Infrastructure, Operator and Line colours. Infrastructure
  offers Standard, Max speed, Signals, Electrification and Gauge presets. Operator and Line
  colours add simplified GTFS route geometry over a muted base, with operator and route
  toggles and mode-aware train marker, popup and tracked-route colours.
- **Enriched station stop info** backed by `GET /api/stations/<station_id>/osm` (with
  `?refresh=1` to bypass caches): OSM feature type/id, View and Edit links, photo,
  type/state, references, network, operator/owner, Wikidata, Wikipedia and notes. Results
  are cached in memory.
- **Richer infrastructure popups**: maintenance centres and level crossings now show an
  explicit OSM `type/id`, View and Edit links and a table of OSM/TfNSW tag key-values.
- **News and About dialog** opened from the map toolbar, with About and News tabs, plus a
  legend show/hide button.
- `GET /api/map/lines` returns cached simplified route shapes grouped by line and operator
  for the map overlays.
- `/api/info` now lists `map_lines_endpoint` and `station_osm_endpoint`, and
  `/api/stations/<station_id>` includes `osm_endpoint`.

### Changed

- Map mode and infrastructure preset choices are saved per device in `orails.mapTheme`,
  alongside existing infrastructure layer preferences.
- Station stop info separates **Routes stopping here** and adds an OpenStreetMap /
  OpenRailwayMap section above access, platforms and details.
- OpenStreetMap station lookup tries OpenRailwayMap first and falls back to Overpass;
  Wikipedia page images provide station photos when available.

## [0.9.2-alpha] - 17 December 2026

### Added

- **TripLists-style timetable** at `/timetable`: sticky filter sidebar, station autocomplete over
  all 365 stations with popular suggestions and line badges, and “All passing trains” versus
  “Stopping trains only” modes.
- Search by run number, grouped set type, carriage count, line group, stations, keywords, time
  window, rare/special runs and upcoming-only for today, with active-filter chips, quick dates,
  day/hour separators and incremental “Load more runs” pagination.
- Trip cards with line colour stripe and badge, run number and headsign (for example
  `150B — Berowra via Gordon`), departure and arrival times, origin and destination, duration,
  fleet label and carriage count.
- **Trip schedule dialog** showing the full calling pattern for a run: platform labels, arrival
  and departure times, dwell times, pick-up-only, drop-off-only, does-not-stop pass-through
  points, selected-station highlighting, a stops-only toggle and print/save support.
- `GET /api/timetable/trip/<trip_id>?date=YYYY-MM-DD` returns the trip summary plus every
  calling point, stop counts and pass-through counts.
- `GET /api/timetable` additions: `run`, `station` with `stopping=1`, `cars`, `line` group,
  `set` as an alias for `fleet`, `run_number` on items, and day-wide `line_groups` and
  `carriages` options for menus.

### Changed

- Trip schedules now retain GTFS pick-up and set-down restrictions for every stop so the API
  can distinguish calling stops from pass-through points.

## [0.9.1-alpha] – 17 December 2026

### Added

- **Maintenance centres on the map**: 18 OSM-sourced polygons (including Auburn, Eveleigh,
  Flemington, Hornsby, Kangy Angy, Lithgow, Macdonaldtown, Mortdale, Broadmeadow and the
  XPT/Xplorer service centres) render with a glowing amber border, name tooltip and popup with
  operator, category and status.
- **Level crossings on the map**: 976 road and pedestrian crossings across active heavy-rail
  corridors, sourced from OpenStreetMap and matched with the Transport for NSW public-road
  level-crossing dataset for road, line and protection details. Includes pedestrian crossings
  and rail-yard crossings that are not in the TfNSW public-road dataset; light rail/tram and
  heritage-only lines are excluded.
- **Layers control** in the map toolbar with saved per-device toggles for maintenance centres
  and level crossings, plus matching legend entries. Crossings appear from zoom 8.
- `GET /api/infrastructure` serves the generated GeoJSON bundle from
  `static/infrastructure.json` with a one-hour public cache.

## [0.9.0-alpha] – 14 December 2026

### Added

- **Timetable page** (`/timetable`) with every scheduled run on the network, including
  future dates. Filter by line, fleet, time window, search terms and rare/special services.
- **Events page** (`/events`) for heritage events, news, rare sightings and active runs,
  with a read-only detail dialog and an admin manager.
- **Active run management**: change the date, edit the title/summary with a required
  reason, end, cancel, reactivate or delete a run. Every change is written to
  `event_history`, and cancelled runs show their public reason.
- Run timing fields (`run_state`, `starts_at`, `ends_at`, `duration_minutes`, `time_text`,
  `rating`, `rating_source`) and a derived phase/active state. Ratings fall back to the
  fleet interest score until a manager overrides them.
- Website manager sign-in with a signed Flask session (`/api/admin/login`), separate from
  the loopback-only bot token. Sessions last 30 days and can be cleared from the top bar.
- `GET /api/timetable` for the network timetable, and `/api/runs` endpoints for the run
  list, details, history and management actions.
- Shared **Map / Timetable / Events** navigation in the top bar.

### Bot changes

- Discord replies now include an **Add run details** button that asks for date, start,
  duration, end and rating. `!runs` lists active runs with buttons to change the date,
  edit info, end, cancel or reactivate.
- Telegram gains `/run` and `/runs`, a **Runs** menu, forwarded-post detection, and an
  **Add run details** button on heritage drafts. The bot walks through the same date,
  start, duration, end and rating questions.

## [0.8.0-alpha] – 10 December 2026

### Added

- Discord `run-pull` bot in `discord_bot/` that reads forwarded messages
  (`message_snapshots`), embeds, image attachments, referenced messages and pasted text.
- `POST /api/events/ingest` for bot submissions, with `external_id` and content-hash
  duplicate protection. New events are published immediately and rated before they appear.
- Fleet interest taxonomy and fixed scores: C set 10/10, V set 8/10, 3801 6/10, plus the
  Metro, Suburban, Intercity, Regional and Misc families. The AI picks the fleet and the
  server applies the stable score.
- Event cards show the fleet, rarity and rating, with **Track vehicle** when a matching train
  is live or **See info** to open the fleet card in the sidebar. Mobile opens the fleet card
  in its own bottom sheet.
- The ticker tag now shows the active event count, for example **5 EVENTS**, and each item
  carries a compact `8/10` score chip.
- New event columns for fleet, score, source kind, external id, content hash and raw text,
  with an automatic migration for existing `data/events.db` files.

### Changed

- `/api/events` returns up to 10 items but reports the total active `count` separately from
  `shown`, and includes the new fleet and rating fields.
- `POST /api/events/draft` still creates a Telegram draft; Discord pulls use the new ingest
  endpoint and do not need a URL.

## [0.7.0-alpha] – 10 December 2026

### Added

- Train menu on the map with the run number, train type, destination and speed, plus a
  **more info** button that starts tracking the service.
- Tracked-train panel in the sidebar showing the set type, operator, run number, origin,
  destination and speed.
- Scheduled route line drawn on the map from GTFS shapes, with a stop-connecting fallback,
  and markers for where the train came from and where it is going.
- Last-tracked age indicator that turns yellow after one minute, orange after two and red
  after five.
- AI approximation for trains silent for more than five minutes, using the visitor's own
  provider from settings. Browsers without a provider get a link to `/settings#ai`.
- `GET /api/journey` for route geometry and endpoints, and `POST /api/ai/ask` for one-off
  approximations without storing the visitor's key.
- Extra `/api/vehicles` fields: `agency_id`, `agency_name`, `vehicle_category_name`,
  `origin`, `final_destination`, `shape_id` and `trip_short_name`.

### Changed

- The heritage banner now lives at the top of the sidebar on desktop instead of in a strip
  above the map. On mobile it stays below the top bar so the map keeps its height.
- The desktop sidebar can expand to about half the screen or collapse to a narrow rail, and
  the same controls remain available while tracking a train.
- Train popups are now compact menus rather than a long list of technical fields.
- Entering a track link opens the expanded sidebar on desktop and the train sheet on mobile.

### Fixed

- Wide train popups near the edge of the map are nudged back into view so their controls
  stay clickable.

## [0.6.1-alpha] — 9 December 2026

### Added

- Compact train markers that show the TfNSW run number on a chip coloured by the
  train line, replacing the large rectangular train boxes.
- A neutral dot for vehicles without a run number or route, such as non-timetabled
  movements, so they no longer add noise to the map.
- Train popups that show the run number, route, line colour, destination, service
  class, current stop and live position details.
- `run_number`, `route_color` and `route_text_color` fields on `/api/vehicles`.

### Changed

- Markers collapse to small coloured dots at city-wide zoom levels, keeping the map
  readable when zoomed out.
- Mobile train popups auto-pan below the station search and scale to fit narrow
  screens down to 320px wide.

### Fixed

- Clicking a train marker now reliably opens its information popup instead of opening
  and immediately closing it.

## [0.6.0-alpha] — 8 December 2026

### Added

- Mobile layout with a full-screen map and a fixed bottom navigation dock for **Network**,
  **Filters** and **Trains**.
- Sliding bottom sheet that reuses the existing sidebar controls, with a backdrop, drag
  handle, close button and a live train count on the dock.
- Compact train markers that show the route code on small screens while the full route and
  destination stay in the marker popup.
- Safe-area support for notched phones and compact vehicle cards, station results, station
  panels and event popups.

### Changed

- On phones the network sidebar is hidden behind the dock instead of being squeezed into a
  230px row above the map.
- Station search results stack the station name above its lines so long names no longer wrap
  awkwardly.
- Map controls, the station panel, the sheet and the dock now sit above Leaflet's own
  controls, so the attribution bar no longer covers panels.

### Fixed

- Elements no longer squash together on narrow screens; the map keeps the remaining height
  after the top bar, ticker and dock.

## [0.5.1-alpha] — 7 December 2026

### Added

- Bring-your-own AI provider settings for OpenAI, Gemini, OpenRouter and custom
  OpenAI-compatible endpoints.
- Model suggestions for common providers, a remembered provider/model preference and a live
  connection tester (`POST /api/ai/test`).
- UX theming selector on the settings page with **Standard** active and **CityRail** and
  **Material 3** shown as coming soon.
- Changelog section on the settings page and this repository changelog.

### Changed

- Heritage and rare-event moderation is now Telegram-only. The website no longer shows or
  stores admin tokens, drafts, publishing controls or recent submissions.
- Event admin API routes only accept loopback requests from the server, so public requests
  through the Funnel receive `403 Forbidden`.
- AI keys are stored per browser and are only sent to the server for an explicit connection
  test. They are never written to the server database or logs.
- Version badge, API version, footer, settings page and documentation now report
  `0.5.1-alpha`.
- Event fetching and API user agents now use the shared `APP_VERSION` value.

### Removed

- Transport for NSW API key tester from the settings page (the API endpoint remains
  available).
- Legacy `orails.adminToken` and `orails.tfnswKey` browser values; they are purged
  automatically when the map or settings page loads.

## [0.4.0-alpha] — 7 December 2026

### Added

- Heritage and rare-event scrolling ticker across the top of the map.
- AI-summarised event popup over a blurred backdrop with a **More info** source link.
- Review-before-publish event drafts with a local Ollama summariser and optional
  Gemini/Groq/OpenRouter fallbacks.
- Telegram `/heritage` command and menu entry with Publish and Discard actions.
- Settings page with dark/light/auto themes, four accent colours, ticker speed, auto-open
  and reduced-motion preferences.
- SQLite event storage in `data/events.db` and public/admin event API routes.
- Named heritage-train detection so details such as the V set "Blue Goose" appear in banners.

### Changed

- Site version raised from `0.3.0-alpha` to `0.4.0-alpha`.

## [0.3.0-alpha] — Earlier

### Added

- Station pages with upcoming trains, delays, platforms, accessibility and lines.
- Service alerts and rare/passing train spotting from static timetable data plus live delays.
- Multi-select fleet filter with live running counts and a selection summary.
- Privacy-friendly visitor analytics using salted SHA-256 hashes, plus `/api/stats` and the
  shields.io visitor badge.
- Version information in `/api/status` and `/api/info`.
