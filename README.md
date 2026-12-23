# 🚆 OpenRailsNSW

[![Version](https://img.shields.io/badge/version-0.9.8--alpha-orange?style=flat-square)](https://github.com/tx-bers/OpenRailsNSW)
[![Status](https://img.shields.io/badge/status-alpha-orange?style=flat-square)](#project-status)
[![GitHub stars](https://img.shields.io/github/stars/tx-bers/OpenRailsNSW?style=flat-square&logo=github)](https://github.com/tx-bers/OpenRailsNSW/stargazers)
[![Forks](https://img.shields.io/github/forks/tx-bers/OpenRailsNSW?style=flat-square&logo=github)](https://github.com/tx-bers/OpenRailsNSW/forks)
[![Website](https://img.shields.io/badge/website-live-2ea44f?style=flat-square&logo=googlechrome&logoColor=white)](https://krsrv.tail416182.ts.net/)
[![Website visitors](https://img.shields.io/endpoint?url=https%3A%2F%2Fkrsrv.tail416182.ts.net%2Fapi%2Fstats%2Fbadge&style=flat-square)](https://krsrv.tail416182.ts.net/)
[![Last commit](https://img.shields.io/github/last-commit/tx-bers/OpenRailsNSW?style=flat-square&logo=git)](https://github.com/tx-bers/OpenRailsNSW/commits/main)
[![Python](https://img.shields.io/badge/python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)](#technology)

**An independent live Sydney rail network tracking project.**

OpenRailsNSW is a web-based railway tracking platform that displays live Sydney Trains vehicle positions on an interactive map. 

🌐 **Live website:** https://krsrv.tail416182.ts.net/

![OpenRailsNSW live map with a station panel open](docs/screenshot.jpg)

| Live network map | Timetable |
| --- | --- |
| ![OpenRailsNSW live map](docs/screenshot-map.jpg) | ![OpenRailsNSW timetable](docs/screenshot-timetable.jpg) |
| Mobile station panel | Mobile map |
| ![OpenRailsNSW mobile station panel](docs/screenshot-mobile.jpg) | ![OpenRailsNSW mobile map](docs/screenshot-mobile-map.jpg) |

## Features

- Live Sydney Trains vehicle positions
- OpenStreetMap Carto background with an independently toggleable OpenRailwayMap overlay, NSW DCS satellite imagery or custom XYZ tiles, plus Infrastructure, Operator and Line colours map modes
- Level-crossing visibility modes (None, On line, All) with yard crossings hidden by default, plus grouped crossing regions with combined OSM ID, View/Edit link and tag popups
- Vehicle information and tracking
- Train set and carriage information where available
- Multi-select fleet filter with live running counts
- Station pages: upcoming trains with delays and platforms, service alerts, platforms, accessibility, lines and OpenStreetMap metadata with photos, references and Wikidata/Wikipedia links
- Rare-train spotting: Empty, rare, heritage, scrap transfers and more show on the map and upcoming platforms
- Station search and glowing track-aligned capsule station areas, with OpenRailwayMap-style station popups (OSM ID links, photo, tags and route relations) and a station name button that opens the live station panel
- Refresh button rate limit: pressing refresh more than 3 times in 20 seconds slides out a countdown notice and pauses manual refreshes for 20 seconds
- Train tracking with the scheduled route line, origin and destination
- Age-coloured last-report times with optional AI approximations
- Heritage and rare-event ticker with AI-summarised popups and source links
- Review-before-publish event submissions from Telegram `/heritage`
- Discord `run-pull` bot that pulls forwarded posts and rates fleet interest
- TripLists-style network timetable with future dates, station/platform autocomplete, run-number, set-type, carriage and line filters, plus a full calling-pattern dialog with platforms, dwell and pass-through flags
- Events page for heritage news, rare sightings and active runs, with a manager for dates, edits, cancels and endings
- Discord and Telegram prompts for run date, start, duration, end and rating
- Event cards with **Track vehicle** and **See info** sidebar actions
- Dark/light themes, accent colours and banner preferences saved per device
- Settings page with map background and live-layer controls, bring-your-own AI provider and UX theme choices
- Public API for accessing vehicle data, events and site statistics

support? want to help? come to our discord: [https://discord.gg/NsRDu8BF](https://discord.gg/dcx8GUeDa4)

## Project status

**Alpha 0.9.8** - early but usable. The live map, station pages, alerts and
rare-train spotting all work. Track a train to draw its scheduled route, see how
fresh its last report is, and ask your own AI provider for an approximation when
it goes quiet. Heritage and rare-event banners with AI summaries are included,
with a settings page, bring-your-own AI keys and Telegram/Discord event
moderation. Expect rough edges and breaking changes while the project is in
alpha.

## Changelog

Latest release: **0.9.8-alpha** (23 December 2026)

- Map refresh button is rate-limited: pressing it more than 3 times in 20 seconds slides a notice out from behind the button with a live countdown, hides after 5 seconds, and waits 20 seconds before another manual refresh
- Station popups now match OpenRailwayMap's station card with OSM node/way/relation icons, monospace IDs, View/Edit links, full-width photos with attribution, rounded lowercase `train`/`present` chips and Wikidata/Wikipedia links
- Routes lists come from OpenRailwayMap route relations with exact counts, duplicate and variant labels, coloured dots and scrolling (Parramatta 16, Strathfield 30, Wentworthville 4)
- Click the station name in a popup to open the live station panel; `GET /api/stations/<station_id>/osm` now returns cached `station_routes`
- Station areas are clean amber capsules aligned to the tracks, growing into larger rounded regions for interchanges, with last, current and next train popups and a More information button
- New **Level crossings** setting with None, On line (default) and All; rail-yard, siding and depot crossings are hidden on line and shown with All
- Related level crossings are grouped into glowing red areas with a scrollable combined popup listing every crossing, OSM ID, View/Edit link and tag
- New `GET /api/stations/<station_id>/summary` endpoint for station area popups
- `GET /api/stations` includes platform counts, and infrastructure bundles flag rail-yard crossings with `yard: true`
- Restored the OSM Carto background behind the OpenRailwayMap overlay, with separate base and overlay panes
- Map settings for OSM Carto and OpenRailwayMap switches, NSW DCS satellite imagery (SIX Maps) or a custom XYZ tile URL, and live train, station, maintenance-centre and level-crossing layers
- Map backgrounds and layer choices saved per device in `orails.mapSettings`, migrating legacy maintenance-centre and level-crossing preferences
- OpenRailwayMap-style live map with OpenRailwayMap raster tiles, scale bar, legend toggle and News/About dialog
- Infrastructure, Operator and Line colours map modes; Infrastructure presets for Standard, Max speed, Signals, Electrification and Gauge
- Operator and line-colour route overlays with operator/route toggles and mode-aware train marker, popup and tracked-route colours
- Enriched station stop info with OSM IDs, View/Edit links, photo, type/state, references, network, Wikidata and Wikipedia
- Maintenance-centre and level-crossing popups with OSM IDs, links and full tag lists
- `GET /api/stations/<station_id>/osm` station metadata endpoint and `GET /api/map/lines` route overlay endpoint
- TripLists-style timetable rebuild: station/platform autocomplete, passing vs stopping trains, run-number search, grouped set types, carriage counts, line groups and quick dates
- Trip cards with line badge, run number and headsign, departure/arrival times, fleet label, carriage count and hour/day separators
- Full trip schedule dialog with platforms, arrival/departure times, dwell, pick-up/drop-off limits, pass-through points and stops-only toggle
- `GET /api/timetable/trip/<trip_id>` calling-pattern endpoint and new timetable filters (`run`, `station`/`stopping`, `cars`, `line`, `set`)
- Glowing maintenance-centre polygons on the map, with a toggle and details popup
- Level-crossing layer from OpenStreetMap and Transport for NSW, including road, pedestrian and rail-yard crossings
- Layers control in the map toolbar and matching legend entries
- Discord `run-pull` bot pulls forwarded posts, embeds, images and pasted text
- AI fleet classifier with fixed interest scores (C set 10/10, V set 8/10, 3801 6/10)
- Banner tag shows the active event count, e.g. **5 EVENTS**
- Event cards show the fleet and rating, with **Track vehicle** or **See info**
- Timetable page, events page and active-run manager with a reason kept for every change
- Discord and Telegram run-detail prompts, plus `!runs` and `/runs` management
- `POST /api/events/ingest` for bot submissions, with duplicate protection
- Fleet information panel in the sidebar when no matching train is live

See [CHANGELOG.md](CHANGELOG.md) for the full release history.


# ToDo list for ORNSW

## KEYS
- ☑️ = done
- ❔️ = unsure
- ❌️ = canceled/delayed
- 🔶️ = semi working
- ❎️ = to be added

### 
- ☑️Add tracking api for base map
	- using tfnsw api or other third party to display trains on the map.
- 🔶️Station info
	- More station info will be added like the amenities at the station, 
- ☑️Fleets
	- Main fleets were added, unknown runs will attempt to pull from other sources.
- ☑️Car count
	- show how many carriages are available on the vehicle/consist
- ☑️Rare trains notification
	- either by push notification, or a banner at the top of the screen
	- done: heritage and rare events scroll in a top banner and open a summary popup.
- 🔶️Pull rare trains from various sources
	- Rare trains will be pulled from various sources (discord, facebook, etc.)
	- started: links can be submitted from Telegram and summarised by AI.
	- started: the Discord run-pull bot reads forwarded posts and pasted text, then AI rates the fleet interest automatically.
- ❎️Add selection for "favourite train sets" in a banner
	- You can choose your favourite sets(example xpt) it will then show a push notification or similar to when it is running/runs past your book marked stations or spots
- ❔️Add freight trains
	- add freight trains from either facebook groups or other third party sources, may be unreliable.
- ☑️Add maintenance center areas
	- Main areas where trains get maintained/stored will glow on the map, can be toggled
	- done: amber glowing polygons with facility details, toggled from the Layers control.
- 🔶️Add level crossings
	- Add most level crossings on the network, you can press a level crossing and it will show approximate time a train to pass.
	- done: every active heavy-rail crossing in the OSM/TfNSW bundle with road, line and protection details. Passing-time estimates are not yet included.
- ❔️Add Predicted routes for some runs (example from fmc to enfield to Sydenham and exiting)
	- Using gpx tracks or similar, a line will be generated in areas where tracking might not be available(entering and exiting freight networks, this may be un reliable)
- ❔️Add different map styles
	- Add different map styles for osm.
- ❌️Mobile app
	-  the plans for a mobile app have been delayed, while we focus on the website. An app may be available in the future, contributions are welcome.
- ❎️Train speeds
	- train speeds will be added by tfnsw trackers, or using math between pings.
- 🔶️Predicted times
	- trains that dont show time passing stations will use math to display an approximate time it passes stations, level crossings or custom spots
- ❎️custom markers around rail corridors
	- add a way to add custom spots (view points or others), it will show on the map and you can configure it (photos, coordinates, passing times, directions, and you can choose to upload it to the server for others to see.
- 🔶️Track work info
	- pull info from tfnsw feeds. It may be unreliable.
- ❎️Aproxximate from stations /  in stations or depots
	- trains you are on will show times when it passes areas like fmc, what side, and other info.
- ❔️Tracking time out counter, reasons
	- some trains might not ping for more than 2 minutes, (example, pull what train it is, like a steam train collecting water, it will then try pull from a source, if not then ai will try to generate, you may need to input your own api key for this.)
- ☑️Ui theming
	- add custom themes to the app (material 3, liquid glass, custom themes or colors,
	- started: dark/light themes, four accent colours and reduced-motion options. The UX theme picker lists Standard plus CityRail and Material 3 as coming soon.
- ❎️Run history
	- show up to about a week of history, with a playback time line for some trains. Show  up to a week of trains passing a station
- ☑️Add heritage events
	- show up coming heritage events in a banner, and include times available inside of the stations.
	- done: scrolling banner, AI summary popup with a More info link, and Telegram submissions.
 - ❔️add cloud sync
 	- add a method for cloud sync (google account, email register). this can be used for syncing fav sets, fav locations, themes, other settings.
  - 
[  ] 



### Known limitations

- The timetable may take a few seconds to load when the service starts
- Some non-revenue trips have no realtime tracking updates and may not appear.
- For now, some rails, or trains may not track. Because its either private, no tracking onboard or in the rail area

## Technology

- Python
- Flask
- Gunicorn
- SQLite (visitor analytics and heritage events)
- JavaScript
- Leaflet
- OpenRailwayMap raster tiles, OpenStreetMap, Overpass API, Wikidata and Wikipedia
- Transport for NSW GTFS Realtime and Open Data
- Ollama, with optional Gemini/Groq/OpenRouter fallback, for event summaries

## API

OpenRailsNSW provides several endpoints:

| Endpoint | Description |
|---|---|
| `/api/vehicles` | Live vehicle positions |
| `/api/status` | Feed status and current version |
| `/api/stations` | List of stations |
| `/api/stations/<id>` | Station info, upcoming trains and alerts |
| `/api/stations/<id>/osm` | OpenStreetMap / OpenRailwayMap metadata, route relations, references and photo for a station |
| `/api/stations/<id>/summary` | Last, current and next train at a station |
| `/api/stats` | Website visitors, views and today's totals |
| `/api/infrastructure` | Maintenance-centre polygons and level crossings |
| `/api/map/lines` | Simplified route geometry grouped by line and operator |
| `/api/timetable` | Scheduled runs with TripLists-style filters |
| `/api/stats/badge` | shields.io badge data for the visitor counter |
| `/api/events` | Published heritage and rare events for the banner |
| `/api/events/admin` | Draft, published and archived events (admin token) |
| `/api/key/test` | Check a Transport for NSW API key without storing it |
| `/api/ai/test` | Test a visitor-supplied AI provider key and model |
| `/api/info` | Project information |

See [API.md](API.md) for documentation.

## Settings and AI keys

The settings page (`/settings`) stores preferences per browser: dark/light/auto theme, accent
colour, ticker options, reduced motion and the UX theme choice. Standard is active; CityRail
and Material 3 are visible as **Coming soon** buttons.

Visitors can also connect their own AI provider (OpenAI, Gemini, OpenRouter or a custom
OpenAI-compatible endpoint) with a model and API key. The key stays in browser storage and is
only sent to the server for an optional connection test. It is never written to the database
or logs. Event summaries on the server still use the keys in `.env`.

## Heritage events

Published events drive a scrolling banner at the top of the map. The banner tag shows how
many events are active, for example **5 EVENTS**. Clicking an event opens a summary popup
over a blurred backdrop with the fleet, interest rating, a **More info** link to the original
article, and either **Track vehicle** (when a matching train is live) or **See info** (which
opens the fleet card in the sidebar).

Event moderation is **Telegram and Discord**; no admin controls or tokens are exposed on the
website. The admin API also refuses requests that arrive through the public Funnel, so it can
only be used from the server itself. The Telegram bot has a `/heritage` command (or the
Heritage event menu button): send a link, review the AI draft, then tap Publish or Discard.

The Discord bot watches `run-pull` and publishes automatically. It reads forwarded posts
(`message_snapshots`), embeds, image attachments and pasted text, then calls
`POST /api/events/ingest`. The server writes a title, banner and summary with AI and attaches
a fixed fleet rating, so a C set is always 10/10, a V set 8/10 and 3801 6/10. Duplicate
Discord messages and repeated text are skipped. The bot lives in `discord_bot/` and runs as
`openrailsdiscord.service`.

Event summaries use a local Ollama model first, then Gemini, Groq or OpenRouter when keys
are configured. Drafts are stored in `data/events.db`; nothing appears on the map until it
is published. Discord pulls are published immediately and can be archived with the admin
API.

Server settings for this feature:

| Variable | Purpose |
|---|---|
| `EVENTS_ADMIN_TOKEN` | Long random token for admin and submission endpoints |
| `EVENTS_DB` | Optional path to the events database |
| `OLLAMA_URL`, `OLLAMA_MODEL` | Local summariser |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Optional cloud fallbacks |

The Telegram bot also needs `OPENRAILS_URL` and `OPENRAILS_ADMIN_TOKEN` in its own `.env`.
The Discord bot needs the same two values plus `DISCORD_BOT_TOKEN` and the target channel;
see `discord_bot/README.md`.


## Contributing

Contributions are welcome!

1. Fork this repository.
2. Create a new branch.
3. Make your changes.
4. Submit a Pull Request.

See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Project Documentation

- [API Documentation](API.md)
- [Changelog](CHANGELOG.md)
- [Contribution Guidelines](CONTRIBUTING.md)
- [AI Project Information](llms.txt)

## Data Source

Live railway information is sourced from Transport for NSW GTFS Realtime services.

OpenRailsNSW is an independent project and is not affiliated with Transport for NSW.

## Licence

Check the repository's licence file for permitted use and redistribution.



<sup><sub>yes this is vibe coded lmao</sub></sup>



