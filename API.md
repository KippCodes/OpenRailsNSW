# OpenRailsNSW API Documentation

## Overview

OpenRailsNSW provides live Sydney Trains vehicle positions using Transport for NSW GTFS Realtime data.

## Live Vehicle API

**Endpoint:** `/api/vehicles`

**Method:** `GET`

Returns current train positions and associated timetable information.

### Example response

```json
{
  "message": "Received 199 vehicle positions.",
  "refresh_seconds": 15,
  "status": "live",
  "updated_at": "2026-12-05T00:15:07+00:00",
  "vehicles": []
}
```

The vehicle count and timestamp will change.

### Vehicle information

Vehicle records may include:

| Field | Description |
|---|---|
| id | Unique vehicle identifier |
| label | Vehicle label |
| latitude | Latitude |
| longitude | Longitude |
| bearing | Direction of travel |
| speed | Current speed (metres per second) |
| route_id | Route identifier |
| route_name | Route short name |
| route_long_name | Route long name |
| route_color | Line colour as a six-digit hex value (without `#`) |
| route_text_color | Suggested text colour for the line colour |
| run_number | TfNSW run number taken from the trip identifier, when available |
| destination | Headsign shown for the trip |
| final_destination | Last stop in the trip's timetable |
| origin | First stop in the trip's timetable |
| trip_id | Trip identifier |
| trip_short_name | Public trip short name, when the feed provides one |
| shape_id | GTFS shape identifier used to draw the route |
| block_id | Block identifier |
| vehicle_category_id | Vehicle category |
| vehicle_category_name | Human-readable fleet name, e.g. `8 car Waratah` |
| set_name | Train set name |
| carriages | Number of carriages |
| agency_id | GTFS agency identifier |
| agency_name | Operator name, e.g. `Sydney Trains` |
| start_date | Trip start date |
| current_stop_sequence | Position of the current stop in the trip |
| stop_id | Current or next stop identifier |
| stop_name | Current or next stop name |
| timestamp | Epoch seconds when the position was reported |
| age_seconds | Seconds since the position was reported |

Some fields may be unavailable.

### `GET /api/journey`

Returns the scheduled route for a tracked trip, using GTFS `shapes.txt` when available and
falling back to the trip's stop coordinates.

**Query parameters:** `trip_id` (required) — the `trip_id` from `/api/vehicles`.

```json
{
  "status": "ok",
  "trip_id": "1234",
  "shape_id": "T1_1a",
  "geometry": "shape",
  "route_id": "T1",
  "route_name": "T1",
  "route_long_name": "North Shore & Western Line",
  "route_color": "F99D1C",
  "agency_name": "Sydney Trains",
  "origin": "Central",
  "destination": "Hornsby",
  "headsign": "Hornsby",
  "points": [[-33.883, 151.207], [-33.87, 151.2]]
}
```

`geometry` is `shape` when the line follows the trip's section of `shapes.txt`, or `stops` when
it connects the scheduled stops instead. Route-level shapes can cover branches and the full
line, so the server clips them to the section between the trip's first and last stops and
falls back to stop coordinates when the shape does not pass near both ends. `points` is a
decimated list of `[latitude, longitude]` pairs. Responses are cached for one hour and return
`503` while the timetable is still loading.

## Station API

Station endpoints return `503` with a `message` while the timetable is still loading
(a minute or so after startup) or if `NSW_OPEN_DATA_API_KEY` is not set.

### `GET /api/stations`

Every station that trains call at: `id`, `name`, `latitude`, `longitude`, `lines` (short line
names) and `platforms` (number of platform stops). The map uses line and platform counts to size
its track-aligned station-area capsules.

### `GET /api/stations/<station_id>`

Optional query parameter: `limit` (1-60, default 20) caps the number of upcoming trains.

| Field | Description |
|---|---|
| station | `id`, `name`, `latitude`, `longitude`, `accessible` (true, false or null) and `platforms` (`stop_id`, `label`, `accessible`) |
| lines | Lines that stop here: `short_name`, `long_name`, `color`, `text_color` |
| arrivals | Upcoming trains, soonest first (see below) |
| passing | Rare and non-revenue trains (XPT, Xplorer, empty trains, engineering vehicles) that run through without stopping (see below) |
| alerts | Current and upcoming alerts (see below) |
| realtime | `server_time`, `arrivals_updated_at`, `alerts_updated_at`, and `arrivals_error` / `alerts_error` if a feed is failing |
| osm_endpoint | Path to the station's OpenStreetMap enrichment endpoint |

Each **arrival** has: `trip_id`, `vehicle_id`, `route_id`, `route_name`, `route_long_name`, `route_color`,
`route_text_color`, `destination`, `platform`, `time` (epoch seconds), `due_seconds`,
`delay_seconds` (null if unknown), `scheduled_time`, `vehicle_category_id`, `category_name`
(official fleet name, e.g. `8 car Waratah`), `set_name`, `carriages`, `service_type`, `cancelled`
and `terminates`.

Each **passing** entry uses the same fields as an arrival, plus `passing` (`true`), `origin`,
`terminus` and `calling_points`. The realtime feed omits stops a train only passes, so these are
reconstructed from the static timetable and the trip's live delay. `calling_points` is the
ordered route: `station_id`, `name`, `platform` and `time` (epoch seconds).

Each **alert** has: `id`, `header`, `description`, `url`, `cause`, `effect`, `active`, `starts_at`,
`ends_at` and `scope`:

- `station` - the alert names this station or one of its platforms
- `mentioned` - the alert text names the station but has no stop id
- `line` - the alert applies to a line that stops here

### `GET /api/stations/<station_id>/summary`

Lightweight station overview for API consumers. Returns the station
identity, line names and three movement items (`last`, `current`, `next`), each `null` when no
matching active trip exists. Movements are computed from every active trip's live offset and
full static calling pattern, so a train that has only just left still appears as the last
train even when the realtime arrivals feed has already dropped the stop.

| Field | Description |
|---|---|
| station | `id`, `name`, `latitude`, `longitude` |
| lines | Line short names that stop here, e.g. `["T1", "T9"]` |
| last | Most recent train whose time at the station was more than 45 seconds ago, or `null` |
| current | Train within 75 seconds of the station, or `null` |
| next | First train due more than 75 seconds from now, or `null` |
| realtime | `server_time`, `arrivals_updated_at` and `arrivals_error` |

Each movement item has: `trip_id`, `vehicle_id`, `route_id`, `route_name`, `route_color`,
`route_text_color`, `destination`, `origin`, `terminus`, `platform`, `time` (epoch seconds),
`due_seconds` (relative to `server_time`, negative for the past), `delay_seconds`,
`vehicle_category_id`, `category_name`, `set_name`, `carriages` and `service_type`.

The response carries `Cache-Control: no-store`. Unknown station ids return `404` with
`"status": "not_found"`; while the static timetable is loading the endpoint returns `503`.

### `GET /api/stations/<station_id>/osm`

Returns OpenStreetMap / OpenRailwayMap enrichment for a station. The server first asks
OpenRailwayMap's facility API and falls back to the Overpass API, then tries Wikipedia for a
photo. When the facility matches an OpenRailwayMap station feature, the response also includes
`station_routes`: the route relations serving the station, with their display label (including
variants and duplicates), hex colour and OSM relation id. Successful records are cached in
memory for 24 hours; negative results are cached for 10 minutes. Pass `?refresh=1` to bypass
the cache for a retry.

```json
{
  "status": "ok",
  "station_id": "200060",
  "osm": {
    "osm_type": "way",
    "osm_id": "679354513",
    "name": "Central railway station, Sydney",
    "localized_name": "Central railway station, Sydney",
    "feature": "station",
    "state": "present",
    "station": "train",
    "railway": "station",
    "railway_ref": null,
    "uic_ref": null,
    "references": {},
    "operator": ["Sydney Trains"],
    "owner": [],
    "network": [],
    "wikidata": ["Q1585639"],
    "wikipedia": ["en:Central railway station, Sydney"],
    "wikimedia_commons": [],
    "image": [],
    "mapillary": [],
    "note": null,
    "description": null,
    "tags": {},
    "source": "OpenRailwayMap / OpenStreetMap",
    "view_url": "https://www.openstreetmap.org/way/679354513",
    "edit_url": "https://www.openstreetmap.org/edit?editor=id&way=679354513",
    "photo": "https://commons.wikimedia.org/wiki/Special:FilePath/...",
    "station_routes": [
      { "label": "Central to Dulwich Hill", "color": "#BE1622", "route_id": "964748" }
    ]
  },
  "cached": false
}
```

`status` is `ok` when a record is returned or `unavailable` when no matching OSM station
could be found. Unknown station ids return `404`; while the static timetable is loading the
endpoint returns `503` with a `message`.

## Statistics API

### `GET /api/stats`

Public, privacy-friendly visit totals. The counter stores a salted SHA-256 hash of the
request IP address and user agent; raw addresses are never stored.

| Field | Description |
|---|---|
| version | Current app version, e.g. `0.7.0-alpha` |
| views | Total page views |
| visitors | Unique visitors across all time |
| today_views | Page views today (Sydney time) |
| today_visitors | Unique visitors today (Sydney time) |
| tracking_since | ISO timestamp of the first recorded visit |
| day | Current Sydney date |

### `GET /api/stats/badge`

Returns [shields.io endpoint](https://shields.io/badges/endpoint-badge) JSON for the
visitor counter. Optional query parameter `metric`:

- `visitors` (default) — unique website visitors
- `views` — total page views
- `today` — unique visitors today

This is what the visitors badge in the README uses.

## Infrastructure API

### `GET /api/infrastructure`

Returns the map's infrastructure layers as two GeoJSON FeatureCollections. The bundle is
generated from OpenStreetMap (via the Overpass API) and enriched with Transport for NSW
level-crossing attributes, and is served from `static/infrastructure.json` with a one-hour
public cache. Data is refreshed by regenerating that file; the endpoint reloads it when the
file changes. Run `python scripts/fetch_infrastructure.py` to rebuild the bundle (it needs
only the Python standard library and the Overpass API).

| Field | Description |
|---|---|
| `version` | Bundle schema version |
| `generated_at` | UTC date the bundle was built |
| `attribution` | Required OpenStreetMap (ODbL) and TfNSW (CC BY 4.0) attribution |
| `sources` | Source names and links |
| `scope` | Bounding box, coverage and exclusions |
| `stats` | Feature counts and build statistics |
| `maintenance_centres` | GeoJSON `Polygon` features (18 sites) |
| `level_crossings` | GeoJSON `Point` features (976 road and pedestrian crossings) |

Maintenance-centre properties include `id` (`way/<id>`), `name`, `category`, `operator`,
`status`, `osm_type`, `osm_id`, optional `wikipedia`/`wikidata`/`opening_date`. Polygons are
rendered with a glowing amber border and can be clicked or hovered for details.

Level-crossing properties include `id` (`node/<id>` or `tfnsw/<number>`), `kind` (`road` or
`pedestrian`), `name`/`road`, `line`, `operator`, `protection`, optional `barrier`, `light`,
`bell`, `activation`, `access`, `inventory_ref`, `tfnsw_number`, `tfnsw_section`, `locality`,
`osm_type`, `osm_id`, `source` (`osm`, `osm+tfnsw` or `tfnsw`) and `yard` (`true` when the
crossing is inside a rail yard, siding or depot). `yard` is derived from OSM `service=yard` or
`usage=yard` parent ways and yard/siding/depot/arrival-road line names. OSM `railway=level_crossing`
and `railway=crossing` nodes on active heavy rail are included, including rail-yard and
pedestrian crossings. Light rail/tram tracks, disused, abandoned, proposed and heritage-only
lines are excluded, except where a TfNSW public-road record supplies the crossing. TfNSW
records are matched to OSM nodes by inventory reference, road and distance; unmatched TfNSW
records within the bounding box are added.

The map renders related crossings as one region: points within 120 m of each other are
grouped client-side into glowing red polygons (for example a road crossing with the
pedestrian crossings on both sides), while isolated crossings remain small cyan markers.
Clicking a group opens one combined popup listing every crossing with its kind, title, line,
OSM ID, View/Edit links and tags.

Crossings are filtered client-side by the **Level crossings** map setting: `none` hides the
layer, `line` (default) hides features with `yard: true`, and `all` includes yard crossings.
The default `line` scope therefore shows crossings on normal railway lines, including crossings
inside station areas, without showing yard and siding crossings. The preference is stored in
`orails.mapSettings.crossingsScope`, with legacy boolean `crossings` values migrated
(`true` ? `line`, `false` ? `none`).

## Map overlay API

### `GET /api/map/lines`

Returns simplified GTFS route shapes for the Operator and Line colours map modes, grouped
by line group and operator. Built from static timetable `routes.txt` and `shapes.txt` and
cached in memory for one hour.

| Field | Description |
|---|---|
| `status` | `ok` when geometry is available |
| `lines` | Line groups with `id`, `name`, `color`, `operator`, `operator_color`, `routes` and `paths` |
| `operators` | Operator groups with `id`, `name`, `color` and `line_ids` |
| `line_count` | Number of line groups with geometry |
| `path_count` | Total simplified paths |

Each path is a list of `[latitude, longitude]` pairs (up to 180 points), thinned from the
longest of the route's five most-used shapes. Returns `503` with `"status": "loading"`
while the static timetable is still loading.

## Map tiles

The map uses OpenRailwayMap raster tiles from
`https://tiles.openrailwaymap.org/{style}/{z}/{x}/{y}.png`, with styles `standard`,
`maxspeed`, `signals`, `electrification` and `gauge`. Operator and Line colours modes use
the `standard` base under muted CSS filters and local route overlays. Station stop info
uses `GET /api/stations/<station_id>/osm` for OpenStreetMap metadata, OpenRailwayMap route
relations and photos.

## Heritage events API

Published events power the scrolling banner and the blurred event popup on the map.
The banner tag shows the number of active events, for example `5 EVENTS`. Bot admin endpoints
require an `X-Admin-Token` header matching `EVENTS_ADMIN_TOKEN` on the server. They return
`503` when no token is configured and `401` when the token is wrong. These endpoints are used
by the Telegram and Discord bots. Requests that arrive through the public Funnel (or any
non-loopback interface) are refused with `403`, so the bot token only works from the server
itself. The website has a separate signed-cookie session for run management (see
[Website admin sessions](#website-admin-sessions)); the raw token is never stored in the
browser.

### `GET /api/events`

Public list of published, non-expired events. Returns up to 10 items (`shown`) and the
total number of active events (`count`).

```json
{
  "count": 5,
  "shown": 5,
  "server_time": 1796540400,
  "events": [
    {
      "id": 1,
      "title": "Celebrate a century beneath the city at Underground 100",
      "banner": "Underground 100: V sets return for St James centenary events this December",
      "summary": "St James Station marks 100 years of underground rail with heritage trains and displays this December.",
      "url": "https://www.transport.nsw.gov.au/news-and-events/media-releases/…",
      "category": "heritage",
      "source": "transport.nsw.gov.au",
      "image_url": "https://…",
      "location": "St James Station",
      "date_text": "December 2026",
      "published_at": 1796530000,
      "starts_at": null,
      "ends_at": null,
      "fleet": "V set",
      "fleet_code": "V",
      "fleet_family": "Intercity electric",
      "fleet_rarity": "Legendary",
      "interest_score": 8,
      "interest_label": "awesome",
      "vehicle_ref": "V set",
      "source_kind": "discord"
    }
  ]
}
```

### `GET /api/events/admin`

Returns drafts, published and archived events (up to 100), including `status` and `ai`.

### `POST /api/events/draft`

Body: `{"url": "https://…"}`. Fetches the article, asks the local AI (with cloud
fallbacks) for a JSON summary and stores it as a draft. Takes up to a minute with a local
model. Returns `201` with `{"event": {…}}`.

### `POST /api/events/ingest`

Publishes a forwarded post, pasted text or Discord message. The Discord bot calls this for
every item in `run-pull`. The server combines the text with its fleet taxonomy, asks the AI
chain for a title, banner and summary, then attaches a deterministic fleet rating.

Body:

```json
{
  "text": "Forwarded: V set 9010 on a special run to Katoomba this Saturday…",
  "title": "V set special to Katoomba",
  "url": "https://discord.com/channels/…",
  "image_url": "https://…",
  "source": "Discord · #run-pull",
  "source_kind": "discord",
  "external_id": "discord:channel:message",
  "status": "published"
}
```

`text` or `title` is required. `status` defaults to `published`; pass `draft` to stage it.
`external_id` and a content hash are used to skip duplicates. A duplicate returns `200` with
`{"event": {…}, "duplicate": true}`; a new event returns `201`.

Fleet ratings are fixed by the taxonomy, for example:

| Fleet | Rating | Score |
|---|---|---|
| C set | Mythic-legendary | 10/10 |
| K set | Legendary-awesome | 8/10 |
| V set | Legendary-awesome | 8/10 |
| S set | Very rare-cool | 7/10 |
| R set / New Regional Fleet (R) | Very rare-awesome | 8/10 |
| 3801 | cool | 6/10 |
| Waratah (A) | Common-standard | 2/10 |
| Waratah Series 2 (B) | Common-fine | 3/10 |

### `POST /api/events`

Creates an event directly. Body must include `title`, `summary` and `url`; optional
`banner`, `category`, `source`, `location`, `date_text`, `status` (`draft` or `published`).

### `POST /api/events/<id>/publish`

Publishes a draft or re-publishes an archived event.

### `PATCH /api/events/<id>`

Edits a draft before publishing. Accepts any of `title`, `banner`, `summary`, `category`,
`location` and `date_text`. Returns the updated event.

### `POST /api/events/<id>/archive`

Moves an event out of the public banner without deleting it.

### `DELETE /api/events/<id>`

Deletes an event permanently.

## Timetable API

### `GET /api/timetable`

Every scheduled trip for a Sydney date, including future runs. Returns `503` with a
`message` while the GTFS timetable is still loading.

| Query | Description |
|---|---|
| `date` | Local date (`YYYY-MM-DD`, `today`, `tomorrow`, `Saturday`, …). Defaults to today. |
| `q` | Search across trip id, run number, line, origin, destination, headsign, fleet, set name and service type. |
| `fleet` / `set` | Fleet family code, e.g. `V`, `C` or `A`. `set` is an alias for `fleet`. |
| `run` | Run-number prefix, e.g. `150B` or `N61`. |
| `station` | Station id; keeps trips that pass through the station. Add `stopping=1` to keep only trips that pick up or set down there. |
| `cars` | Exact carriage count, e.g. `8`. |
| `line` | Line group key: `T1`–`T9`, `CCN`, `BMT`, `SCO`, `SHL`, `HUN`, `REG` (NSW TrainLink Regional) or `NONREV` (Non Revenue). |
| `route` | Exact route id, e.g. `T1`. |
| `from`, `to` | Local time window (`HH:MM` or `3:45pm`). |
| `now` | `1` to hide runs already departed today. |
| `notable` | `1` to show only rare, special, regional or non-revenue runs. |
| `offset`, `limit` | Pagination; `limit` is capped at 600, default 250. |

```json
{
  "status": "ok",
  "date": "2026-12-15",
  "today": "2026-12-15",
  "server_time": 1796540400,
  "day_total": 2134,
  "total": 2134,
  "offset": 0,
  "limit": 250,
  "items": [
    {
      "trip_id": "150B.666.109.48.A.8.93828774",
      "run_number": "150B",
      "service_id": "T1_Weekday",
      "route_id": "NSN_1a",
      "route_name": "T1",
      "route_long_name": "North Shore & Western Line",
      "route_color": "#F99D1C",
      "line_group": "T1",
      "origin": "Emu Plains",
      "destination": "Central",
      "headsign": "Berowra via Gordon",
      "departure": 1796542200,
      "arrival": 1796546400,
      "duration_minutes": 70,
      "fleet_code": "A",
      "fleet": "Waratah",
      "set_name": "Waratah",
      "carriages": 8,
      "service_type": null,
      "notable": false
    }
  ],
  "lines": [{"route_id": "T1", "name": "T1", "color": "#F99D1C"}],
  "line_groups": [
    {"id": "T1", "name": "T1 North Shore & Western", "color": "#F99D1C", "count": 612}
  ],
  "fleets": [{"code": "A", "name": "Waratah", "count": 840}],
  "carriages": [4, 8]
}
```

`lines`, `line_groups`, `fleets` and `carriages` describe the whole day, not just the current
filter, so the page can populate its menus consistently.

### `GET /api/timetable/trip/<trip_id>`

Full calling pattern for one scheduled trip, keyed by its `trip_id`, with an optional `date`
query (defaults to today). Returns `503` while data loads and `404` for an unknown trip.

```json
{
  "status": "ok",
  "date": "2026-12-15",
  "server_time": 1796540400,
  "trip": { "trip_id": "150B.666.109.48.A.8.93828774", "run_number": "150B" },
  "stop_count": 14,
  "passing_count": 6,
  "calling_points": [
    {
      "sequence": 1,
      "station_id": "emu-plains",
      "name": "Emu Plains",
      "platform": "1",
      "arrival": 1796542200,
      "departure": 1796542230,
      "dwell_seconds": 30,
      "stop_type": "pickup",
      "is_stop": true
    }
  ]
}
```

`stop_type` is `stop`, `pickup` (pick-up only, no set-down), `dropoff` (set-down only, no
pick-up) or `pass` (`is_stop: false`, the train passes without picking up or setting down).
`arrival` and `departure` are epoch seconds, or `null` where GTFS has no time for that side.

## Runs API

Runs reuse the events table. A run has a `run_state` (`scheduled`, `running`, `completed` or
`cancelled`), `starts_at`, `ends_at`, `duration_minutes`, an optional manual `rating` (1–10)
and `cancelled_reason`. The derived `phase` is `scheduled`, `running`, `past`, `completed` or
`cancelled`; `active` is true while a published run is scheduled or running.

### `GET /api/runs`

Public. `state` selects `active` (default), `past`, `cancelled` or `all`; `limit` is capped at
500. Returns `{"runs": [...], "count": n, "state": "active", "server_time": …}`.

### `GET /api/runs/<id>`

Public for published runs. Returns `{"run": {...}, "history": [...]}`. Each history entry has
`action` (`created`, `details`, `edit`, `cancel`, `end`, `reactivate`), `changed_by`,
`changed_at` and `reason`.

### `POST /api/runs/<id>/details`

Adds or changes the date, start, duration, end and rating. Accepts any of `date`,
`start_time`/`start`, `duration`/`duration_minutes`, `end_time`/`end` and `rating`
(`1`–`10` or `auto`). Missing sides are inferred: date + start builds the absolute time,
duration or end fills the other side, and a date-only edit keeps the time of day.

### `PATCH /api/runs/<id>`

Edits `title`, `summary`, `banner`, `location`, `category`, the detail fields above and
`run_state`. A `reason` is required and is saved in the run's change history.

### `POST /api/runs/<id>/cancel`

Body: `{"reason": "Trackwork"}`. Sets `run_state` to `cancelled` and stores the public reason.

### `POST /api/runs/<id>/end`

Body: optional `end_time`/`end` and `reason`. Sets `run_state` to `completed`, ends the run now
when no end time is given, and stores the final duration.

### `POST /api/runs/<id>/reactivate`

Clears the cancelled state, or reopens a completed run. Body: optional `reason`.

### `DELETE /api/runs/<id>`

Deletes the run and its history permanently.

### `POST /api/events/<id>/details`

Alias of `POST /api/runs/<id>/details`, kept for the Discord bot.

## Website admin sessions

The website has its own manager sign-in so runs can be changed from a phone or desktop
without copying the bot token into JavaScript. Successful sign-in sets an HttpOnly,
SameSite=Lax Flask session cookie signed with a key derived from `EVENTS_ADMIN_TOKEN`; the
raw token is never sent back to the browser after login.

| Endpoint | Description |
|---|---|
| `POST /api/admin/login` | Body `{"token": "…"}`. Sets the session cookie. Rate limited to 10 attempts per IP per five minutes. |
| `POST /api/admin/logout` | Clears the session. |
| `GET /api/admin/session` | Returns `{"admin": true/false, "configured": true/false}`. |

Run management endpoints (`PATCH /api/runs/<id>`, cancel/end/reactivate/delete and
`POST /api/runs/<id>/details`) accept either the website session or the loopback-only bot
token. A session is valid for 30 days.

## API key checker

### `POST /api/key/test`

Body: `{"key": "your-tfnsW-key"}`. Makes one request to the live Transport for NSW feed
with that key and reports whether it was accepted. The key is not stored on the server.
Rate-limited to 10 checks per minute per client.

```json
{ "ok": true, "message": "Key works — Transport for NSW accepted it.", "status": 200 }
```

## AI provider tester

### `POST /api/ai/test`

Tests a visitor-supplied AI provider without storing the key. The server makes one small
request to the provider and reports whether the key and model work. Rate-limited to 12 tests
per minute per client.

Body:

```json
{
  "provider": "openai",
  "model": "gpt-4o-mini",
  "key": "your-key",
  "base_url": "https://api.example.com/v1"
}
```

`provider` is one of `openai`, `gemini`, `openrouter` or `custom`. `base_url` is only used for
`custom` and must be a public `http` or `https` OpenAI-compatible endpoint. The key is never
written to disk or logs.

```json
{ "ok": true, "message": "OpenAI accepted the key and model 'gpt-4o-mini'.", "status": 200 }
```

### `POST /api/ai/ask`

Uses the visitor's own AI provider to approximate a train's position after it has stopped
reporting for more than five minutes. The key is used for this one request and is never
stored or logged. Rate-limited to 8 requests per minute per client.

Body:

```json
{
  "provider": "openai",
  "model": "gpt-4o-mini",
  "key": "your-key",
  "base_url": "",
  "prompt": "A live Sydney train has stopped reporting…"
}
```

`prompt` is capped at 4,500 characters. The response contains the generated text:

```json
{ "ok": true, "text": "The train is most likely between…", "provider": "OpenAI" }
```

Errors return `ok: false` with a short `message`, and `429` when the client is rate-limited.

## Data refresh

- Live feed refresh interval: 15 seconds.
- Vehicle positions come from Transport for NSW.
- Station arrivals refresh every 20 seconds and alerts every 60 seconds.
- Station area popups request `GET /api/stations/<station_id>/osm` (cached for 24 hours); clicking a station name opens the live station panel, which requests `GET /api/stations/<station_id>` on demand. `GET /api/stations/<station_id>/summary` remains available with no caching.
- Timetable information comes from static GTFS data, reloaded once a day.
- Infrastructure layers come from OpenStreetMap and Transport for NSW Open Data, bundled in `static/infrastructure.json` and cached for one hour; crossing groups are computed in the browser.

## Project

GitHub: https://github.com/tx-bers/OpenRailsNSW

OpenRailsNSW is an independent project and is not an official Transport for NSW application.
