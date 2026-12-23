
import os
import re
import time
import csv
import io
import hashlib
import html
import ipaddress
import json
import math
import secrets
import socket
import sqlite3
import threading
import zipfile
from array import array
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse, quote
from zoneinfo import ZoneInfo

import requests
from flask import Flask, jsonify, request, send_from_directory, session
from dotenv import load_dotenv

load_dotenv()

app = Flask(__name__, static_folder="static")

FEED_URL = os.getenv("GTFS_RT_VEHICLE_POSITIONS_URL", "").strip()
API_KEY = os.getenv("NSW_OPEN_DATA_API_KEY", "").strip()
API_KEY_HEADER = os.getenv("NSW_API_KEY_HEADER", "Authorization").strip()
API_KEY_PREFIX = os.getenv("NSW_API_KEY_PREFIX", "apikey ")
REFRESH_SECONDS = max(5, int(os.getenv("REFRESH_SECONDS", "15")))
REQUEST_TIMEOUT = max(3, int(os.getenv("REQUEST_TIMEOUT", "12")))

SCHEDULE_URL = "https://api.transport.nsw.gov.au/v1/gtfs/schedule/sydneytrains"
LOCAL_TIMEZONE = ZoneInfo("Australia/Sydney")

# Station information feeds. Both need to be added to your Open Data application
# on the Transport for NSW portal before the same API key will work for them.
TRIP_UPDATES_URL = os.getenv(
    "GTFS_RT_TRIP_UPDATES_URL",
    "https://api.transport.nsw.gov.au/v2/gtfs/realtime/sydneytrains"
).strip()
ALERTS_URL = os.getenv(
    "GTFS_RT_ALERTS_URL",
    "https://api.transport.nsw.gov.au/v2/gtfs/alerts/sydneytrains"
).strip()
STATION_REFRESH_SECONDS = max(10, int(os.getenv("STATION_REFRESH_SECONDS", "20")))
ALERT_REFRESH_SECONDS = max(30, int(os.getenv("ALERT_REFRESH_SECONDS", "60")))
STATIC_RETRY_SECONDS = 300
UPCOMING_ALERT_WINDOW = 72 * 3600

APP_VERSION = "0.9.8-alpha"
BASE_DIR = Path(__file__).resolve().parent
ANALYTICS_DB = Path(os.getenv("ANALYTICS_DB", BASE_DIR / "data" / "analytics.db"))
INFRASTRUCTURE_FILE = BASE_DIR / "static" / "infrastructure.json"

# OpenRailwayMap-inspired operator colours used by the map overlays.
OPERATOR_COLOURS = {
    "sydney trains": "F37021",
    "nsw trains": "0098CD",
    "nsw trainlink": "0098CD",
    "sydney metro": "00954C",
    "non-revenue": "7B8794",
    "other operators": "7B8794",
}
OPERATOR_ORDER = ["Sydney Trains", "NSW Trains", "Sydney Metro", "Non-revenue", "Other operators"]
ORM_FACILITY_URL = "https://openrailwaymap.app/api/facility"
ORM_FEATURE_URL = (
    "https://openrailwaymap.app/api/feature/openrailwaymap_stations/"
    "standard_railway_text_stations"
)
OVERPASS_ENDPOINTS = (
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
)
STATION_OSM_TTL_SECONDS = 24 * 3600

# Heritage / rare-event submissions.
EVENTS_DB = Path(os.getenv("EVENTS_DB", BASE_DIR / "data" / "events.db"))
EVENTS_ADMIN_TOKEN = os.getenv("EVENTS_ADMIN_TOKEN", "").strip()
# Signed browser sessions for the run manager. The key is derived from the
# admin token so it survives restarts and needs no extra secret on the server.
app.secret_key = (
    os.getenv("FLASK_SECRET_KEY", "").strip()
    or hashlib.sha256(f"openrails-session:{EVENTS_ADMIN_TOKEN}".encode()).hexdigest()
)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:3b")
ARTICLE_MAX_BYTES = 2_000_000
ARTICLE_MAX_CHARS = 14_000
EVENT_TEXT_LIMIT = 160
KEY_TEST_WINDOW = 60
KEY_TEST_MAX = 10
AI_TEST_WINDOW = 60
AI_TEST_MAX = 12
AI_ASK_WINDOW = 60
AI_ASK_MAX = 8
AI_ASK_MAX_CHARS = 4500
AI_PROVIDER_ENDPOINTS = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
}
AI_KEY_PATTERN = re.compile(r"^[^\s]{8,400}$")

# Non-revenue, special and regional services are "notable": they are the rare
# sets (XPT, Xplorer, Hunter, Endeavour, V-set, engineering vehicles, empty
# trains) that people like to spot. Only these are shown as passing services,
# otherwise every express that runs through a station would flood the list.
NOTABLE_VEHICLE_FAMILIES = {"X", "P", "J", "N", "V", "R", "I", "U", "Z"}
SPECIAL_HEADSIGNS = {"empty train", "special", "charter", "out of service"}
# Passing trains are shown up to half a day ahead: rare sets are worth
# planning around and there are few enough of them that the list stays short.
PASSING_WINDOW_SECONDS = 12 * 3600
PASSING_LIMIT = 12

# Timetable line groups, mirroring the TripLists line menu. TfNSW route ids are
# split into several variants per line (for example NSN_* and WST_* are both
# T1), so the timetable groups them into one friendly entry per line.
LINE_GROUP_ORDER = [
    "T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9",
    "CCN", "BMT", "SCO", "SHL", "HUN", "REG", "NONREV",
]
LINE_GROUP_NAMES = {
    "T1": "T1 North Shore & Western",
    "T2": "T2 Leppington & Inner West",
    "T3": "T3 Liverpool & Inner West",
    "T4": "T4 Eastern Suburbs & Illawarra",
    "T5": "T5 Cumberland",
    "T6": "T6 Lidcombe & Bankstown",
    "T7": "T7 Olympic Park",
    "T8": "T8 Airport & South",
    "T9": "T9 Northern",
    "CCN": "Central Coast & Newcastle Line",
    "BMT": "Blue Mountains Line",
    "SCO": "South Coast Line",
    "SHL": "Southern Highlands Line",
    "HUN": "Hunter Line",
    "REG": "NSW TrainLink Regional",
    "NONREV": "Non Revenue",
}
ROUTE_PREFIX_TO_LINE_GROUP = (
    ("NSN_", "T1"),
    ("WST_", "T1"),
    ("IWL_", "T2"),
    ("T3_", "T3"),
    ("ESI_", "T4"),
    ("CMB_", "T5"),
    ("T6_", "T6"),
    ("OLY_", "T7"),
    ("APS_", "T8"),
    ("NTH_", "T9"),
    ("CCN_", "CCN"),
    ("BMT_", "BMT"),
    ("SCO_", "SCO"),
    ("SHL_", "SHL"),
    ("HUN_", "HUN"),
    ("CTY_", "REG"),
    ("RTTA_", "NONREV"),
)

route_lookup = {}
trip_lookup = {}
stop_lookup = {}
station_lookup = {}      # station id -> station info (name, platforms, ...)
stop_to_station = {}     # any stop/platform id -> station id
platform_labels = {}     # platform stop id -> "1", "2", ...
station_routes = {}      # station id -> set of route ids that stop there
trip_schedules = {}      # trip id -> (stop ids, arrival secs, departure secs, stop flags)
vehicle_categories = {}  # vehicle category id -> official name
trip_passes = {}         # trip id -> [(station id, stop id, arrival, departure)]
agency_lookup = {}       # agency id -> operator name
shape_lookup = {}        # shape id -> [(lat, lon), ...] ordered along the route
calendar_lookup = {}     # service id -> weekday flags and date range
calendar_exceptions = {} # service id -> {YYYYMMDD: "1" added | "2" removed}
service_trips = {}       # service id -> [trip id, ...]
_timetable_cache = {}    # YYYY-MM-DD -> sorted list of timetable runs
_infrastructure_cache = {"mtime": None, "body": None}
_infrastructure_lock = threading.Lock()
_map_lines_cache = {"loaded_at": 0, "body": None}
_map_lines_lock = threading.Lock()
_station_osm_cache = {}
_station_osm_lock = threading.Lock()
static_loaded_at = 0
static_error = None
_static_failed_at = 0
_static_lock = threading.Lock()

_last_result = {
    "vehicles": [],
    "status": "demo",
    "message": "Showing sample vehicles.",
    "updated_at": None
}
_last_fetch = 0


def _headers():
    headers = {"User-Agent": f"OpenRailsNSW/{APP_VERSION}"}
    if API_KEY:
        headers[API_KEY_HEADER] = f"{API_KEY_PREFIX}{API_KEY}"
    return headers


# ---------------------------------------------------------------------------
# Static timetable (routes, trips, stops, stations)
# ---------------------------------------------------------------------------

def _to_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _hms_seconds(value):
    """Parse a GTFS HH:MM:SS time (which may exceed 24:00) into seconds."""
    try:
        hours, minutes, seconds = (int(part) for part in (value or "").split(":"))
    except (TypeError, ValueError):
        return None
    if hours < 0 or minutes < 0 or seconds < 0:
        return None
    return hours * 3600 + minutes * 60 + seconds


def _hex_colour(value):
    value = (value or "").strip().lstrip("#")
    return value.upper() if re.fullmatch(r"[0-9A-Fa-f]{6}", value) else None


def _run_number(trip_id):
    """Return the TfNSW run number at the start of a trip id (e.g. 612V)."""
    value = (trip_id or "").split(".", 1)[0].strip()
    if not value or value.lower().startswith("nontimetabled"):
        return None
    # Revenue run numbers are short alphanumeric codes such as 612V, 285B,
    # P462, SN33 or 22-B. Placeholders like 1--A are not useful on the map.
    return value if re.fullmatch(r"[A-Za-z0-9]{1,5}(?:-[A-Za-z0-9])?", value) else None


def _line_group(route_id, route_name=None):
    """Collapse a GTFS route variant into a TripLists-style line group."""
    upper = str(route_id or "").upper()
    for prefix, group in ROUTE_PREFIX_TO_LINE_GROUP:
        if upper.startswith(prefix):
            return group
    name = str(route_name or "").strip().upper()
    if name in LINE_GROUP_NAMES:
        return name
    return name or (upper.split("_", 1)[0] if upper else "OTHER")


def _line_group_name(group, fallback=None):
    return LINE_GROUP_NAMES.get(group) or fallback or group


def _schedule_parts(entry):
    """Unpack a trip schedule entry, tolerating older three-item tuples."""
    if not entry:
        return (), (), (), b""
    stop_ids = entry[0]
    arrivals = entry[1] if len(entry) > 1 else ()
    departures = entry[2] if len(entry) > 2 else ()
    flags = entry[3] if len(entry) > 3 else b""
    return stop_ids, arrivals, departures, flags


def _schedule_serves_station(schedule, station_id, stopping_only):
    """Whether a trip passes through (or, when asked, stops at) a station."""
    stop_ids, _arrivals, _departures, flags = _schedule_parts(schedule)
    for index, stop_id in enumerate(stop_ids):
        if stop_to_station.get(stop_id) != station_id:
            continue
        if not stopping_only:
            return True
        flag = flags[index] if index < len(flags) else 0
        # Bit 1 = no pick-up, bit 2 = no set-down. Both set means it passes.
        if flag != 3:
            return True
    return False


def _wheelchair(value):
    value = (value or "").strip()
    if value == "1":
        return True
    if value == "2":
        return False
    return None


def _station_display_name(name):
    name = re.sub(r",?\s*Platform\s*\w+.*$", "", name or "", flags=re.I)
    name = re.sub(r"\s+(Railway\s+)?Station$", "", name, flags=re.I)
    return name.strip() or (name or "").strip()


def _platform_label(row):
    code = (row.get("platform_code") or "").strip()
    if code:
        return code
    match = re.search(r"Platform\s*(\w+)", row.get("stop_name") or "", flags=re.I)
    return match.group(1) if match else None


def _new_station(row):
    return {
        "id": row["stop_id"],
        "name": _station_display_name(row.get("stop_name") or row["stop_id"]),
        "latitude": _to_float(row.get("stop_lat")),
        "longitude": _to_float(row.get("stop_lon")),
        "wheelchair": _wheelchair(row.get("wheelchair_boarding")),
        "platforms": [],
    }


def build_stations(stops):
    """Group platform-level stops under their parent station."""
    stations = {}
    mapping = {}
    labels = {}

    for row in stops:
        if (row.get("location_type") or "0").strip() == "1":
            stations[row["stop_id"]] = _new_station(row)
            mapping[row["stop_id"]] = row["stop_id"]

    for row in stops:
        if (row.get("location_type") or "0").strip() not in ("0", ""):
            continue  # entrances, generic nodes, boarding areas

        stop_id = row["stop_id"]
        parent = (row.get("parent_station") or "").strip()

        if parent and parent in stations:
            station_id = parent
        else:
            station_id = stop_id
            stations.setdefault(stop_id, _new_station(row))

        station = stations[station_id]
        label = _platform_label(row)
        mapping[stop_id] = station_id
        labels[stop_id] = label
        station["platforms"].append({
            "stop_id": stop_id,
            "label": label,
            "accessible": _wheelchair(row.get("wheelchair_boarding")),
        })

        if station["latitude"] is None:
            station["latitude"] = _to_float(row.get("stop_lat"))
            station["longitude"] = _to_float(row.get("stop_lon"))

    for station in stations.values():
        station["platforms"].sort(
            key=lambda p: (len(p["label"] or ""), p["label"] or "", p["stop_id"])
        )
        if station["wheelchair"] is None and station["platforms"]:
            flags = [p["accessible"] for p in station["platforms"]]
            if any(f is True for f in flags):
                station["wheelchair"] = True
            elif all(f is False for f in flags):
                station["wheelchair"] = False

    return stations, mapping, labels


def index_station_routes(archive, trips, mapping):
    """Stream stop_times.txt once and build three compact indexes.

    Returns ``(station_routes, trip_schedules, trip_passes)`` where

    * ``station_routes``  - station id -> set of route ids that call there
    * ``trip_schedules``  - trip id -> (stop ids, arrival secs, departure secs,
                            stop flags). Stop flags use bit 1 for "no pick-up"
                            and bit 2 for "no set-down".
    * ``trip_passes``     - trip id -> [(station id, stop id, arrival, departure)]
                            for notable trains that only pass through a station.
                            Keyed by trip so the live refresh only has to look at
                            trips that are actually running right now.

    The file is huge, so it is read row by row. Each trip's timetable is kept
    as parallel sequences so the memory footprint stays small.
    """
    member = next(
        (name for name in archive.namelist()
         if name.rsplit("/", 1)[-1].lower() == "stop_times.txt"),
        None
    )
    if not member:
        return {}, {}, {}

    trip_route = {trip_id: row.get("route_id") for trip_id, row in trips.items()}
    notable_trips = {
        trip_id for trip_id, row in trips.items() if _is_notable_trip(row)
    }
    result = defaultdict(set)
    schedules = {}
    passes = defaultdict(list)
    with archive.open(member) as raw:
        reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig"))
        header = next(reader, None)
        if not header:
            return {}, {}, {}

        columns = {name.strip(): index for index, name in enumerate(header)}
        trip_col = columns.get("trip_id")
        stop_col = columns.get("stop_id")
        arrival_col = columns.get("arrival_time")
        departure_col = columns.get("departure_time")
        pickup_col = columns.get("pickup_type")
        dropoff_col = columns.get("drop_off_type")
        if trip_col is None or stop_col is None:
            return {}, {}, {}

        for row in reader:
            try:
                trip_id = row[trip_col]
                stop_id = row[stop_col]
                arrival_raw = row[arrival_col] if arrival_col is not None else None
                departure_raw = row[departure_col] if departure_col is not None else None
                pickup = row[pickup_col] if pickup_col is not None else "0"
                dropoff = row[dropoff_col] if dropoff_col is not None else "0"
            except IndexError:
                continue

            route_id = trip_route.get(trip_id)
            station_id = mapping.get(stop_id)
            if route_id and station_id:
                result[station_id].add(route_id)

            arrival = _hms_seconds(arrival_raw)
            departure = _hms_seconds(departure_raw)
            if arrival is None and departure is None:
                continue

            pickup_value = (pickup or "0").strip()
            dropoff_value = (dropoff or "0").strip()
            pickup_none = pickup_value not in ("", "0", "2", "3")
            dropoff_none = dropoff_value not in ("", "0", "2", "3")
            stop_flag = (1 if pickup_none else 0) | (2 if dropoff_none else 0)

            entry = schedules.get(trip_id)
            if entry is None:
                entry = ([], array("i"), array("i"), bytearray())
                schedules[trip_id] = entry
            entry[0].append(stop_id)
            entry[1].append(arrival if arrival is not None else -1)
            entry[2].append(departure if departure is not None else -1)
            entry[3].append(stop_flag)

            # A train "passes" when it may neither pick up nor set down here.
            if station_id and trip_id in notable_trips and stop_flag == 3:
                passes[trip_id].append((
                    station_id,
                    stop_id,
                    arrival if arrival is not None else -1,
                    departure if departure is not None else -1,
                ))

    return (
        dict(result),
        {
            trip_id: (tuple(stop_ids), arrivals, departures, flags)
            for trip_id, (stop_ids, arrivals, departures, flags) in schedules.items()
        },
        dict(passes),
    )


def _download_static_gtfs():
    global route_lookup, trip_lookup, stop_lookup, static_loaded_at
    global station_lookup, stop_to_station, platform_labels, station_routes
    global trip_schedules, vehicle_categories, trip_passes
    global agency_lookup, shape_lookup
    global calendar_lookup, calendar_exceptions, service_trips
    global _timetable_cache

    response = requests.get(
        SCHEDULE_URL,
        headers=_headers(),
        timeout=60
    )
    response.raise_for_status()

    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:

        def read_table(filename):
            match = next(
                (name for name in archive.namelist()
                 if name.rsplit("/", 1)[-1].lower() == filename),
                None
            )
            if not match:
                return []

            with archive.open(match) as file:
                return list(csv.DictReader(
                    io.TextIOWrapper(file, encoding="utf-8-sig")
                ))

        routes = read_table("routes.txt")
        trips = read_table("trips.txt")
        stops = read_table("stops.txt")
        categories = read_table("vehicle_categories.txt")
        agencies = read_table("agency.txt")
        shapes = read_table("shapes.txt")
        calendars = read_table("calendar.txt")
        calendar_dates = read_table("calendar_dates.txt")

        new_routes = {row["route_id"]: row for row in routes}
        new_trips = {row["trip_id"]: row for row in trips}
        new_stops = {row["stop_id"]: row for row in stops}
        new_categories = {
            row["vehicle_category_id"]: row["vehicle_category_name"]
            for row in categories
        }
        new_agencies = {
            row["agency_id"]: (row.get("agency_name") or row["agency_id"])
            for row in agencies
        }

        # Shapes arrive ordered by shape_id and shape_pt_sequence. Keep them as
        # compact lat/lon tuples so the map can draw a selected train's route.
        new_shapes = defaultdict(list)
        for row in shapes:
            shape_id = (row.get("shape_id") or "").strip()
            lat = _to_float(row.get("shape_pt_lat"))
            lon = _to_float(row.get("shape_pt_lon"))
            if not shape_id or lat is None or lon is None:
                continue
            try:
                sequence = int(row.get("shape_pt_sequence") or 0)
            except (TypeError, ValueError):
                sequence = 0
            new_shapes[shape_id].append((sequence, lat, lon))
        new_shapes = {
            shape_id: [(lat, lon) for _, lat, lon in sorted(points)]
            for shape_id, points in new_shapes.items()
        }

        new_stations, new_mapping, new_labels = build_stations(stops)
        new_station_routes, new_trip_schedules, new_trip_passes = (
            index_station_routes(archive, new_trips, new_mapping)
        )

        new_calendars = {row["service_id"]: row for row in calendars}
        new_exceptions = defaultdict(dict)
        for row in calendar_dates:
            service_id = (row.get("service_id") or "").strip()
            date = (row.get("date") or "").strip()
            if service_id and re.fullmatch(r"\d{8}", date):
                new_exceptions[service_id][date] = (
                    (row.get("exception_type") or "").strip()
                )
        new_service_trips = defaultdict(list)
        for trip_id, row in new_trips.items():
            service_id = (row.get("service_id") or "").strip()
            if service_id:
                new_service_trips[service_id].append(trip_id)

    # Swap everything in at the end so readers never see half-built data.
    route_lookup = new_routes
    trip_lookup = new_trips
    stop_lookup = new_stops
    station_lookup = new_stations
    stop_to_station = new_mapping
    platform_labels = new_labels
    station_routes = new_station_routes
    trip_schedules = new_trip_schedules
    vehicle_categories = new_categories
    trip_passes = new_trip_passes
    agency_lookup = new_agencies
    shape_lookup = new_shapes
    calendar_lookup = new_calendars
    calendar_exceptions = {key: dict(value) for key, value in new_exceptions.items()}
    service_trips = {key: list(value) for key, value in new_service_trips.items()}
    _timetable_cache = {}
    static_loaded_at = time.time()

    print(
        f"Loaded {len(route_lookup)} routes, "
        f"{len(trip_lookup)} trips, {len(stop_lookup)} stops, "
        f"{len(station_lookup)} stations, "
        f"{len(shape_lookup)} route shapes and "
        f"{sum(len(v) for v in trip_passes.values())} passing calls."
    )


def _service_epoch(seconds_of_day, now_ts):
    """Turn a GTFS seconds-of-day into an absolute epoch.

    GTFS times are relative to the service day and may exceed 24:00. The
    realtime feed does not carry the service date, so use whichever of
    yesterday/today/tomorrow puts the time closest to now.
    """
    local_now = datetime.fromtimestamp(now_ts, LOCAL_TIMEZONE)
    midnight = local_now.replace(hour=0, minute=0, second=0, microsecond=0)

    best = None
    for offset in (-1, 0, 1):
        candidate = int((midnight + timedelta(days=offset)).timestamp()) + seconds_of_day
        if best is None or abs(candidate - now_ts) < abs(best - now_ts):
            best = candidate
    return best


def _scheduled_seconds(trip_id, stop_id):
    """Return (arrival, departure) scheduled seconds-of-day for a trip stop."""
    entry = trip_schedules.get(trip_id)
    if not entry:
        return None, None

    stop_ids, arrivals, departures, _flags = _schedule_parts(entry)
    try:
        index = stop_ids.index(stop_id)
    except ValueError:
        return None, None

    arrival = arrivals[index]
    departure = departures[index]
    return (
        arrival if arrival >= 0 else None,
        departure if departure >= 0 else None,
    )


def _static_is_fresh():
    return bool(route_lookup) and time.time() - static_loaded_at < 86400


def load_static_gtfs(block=True):
    """Download the timetable if it is missing or older than a day.

    Failures are remembered for STATIC_RETRY_SECONDS so a broken download is
    not retried on every poll. With block=False the call returns immediately
    if another thread is already loading.
    """
    global _static_failed_at, static_error

    if _static_is_fresh() or time.time() - _static_failed_at < STATIC_RETRY_SECONDS:
        return

    if not _static_lock.acquire(blocking=block):
        return

    try:
        if _static_is_fresh() or time.time() - _static_failed_at < STATIC_RETRY_SECONDS:
            return
        try:
            _download_static_gtfs()
            static_error = None
        except Exception as exc:
            _static_failed_at = time.time()
            static_error = f"Timetable unavailable: {exc}"
            raise
    finally:
        _static_lock.release()


def _background_static_load():
    try:
        load_static_gtfs(block=False)
    except Exception as exc:
        print(f"Static timetable unavailable: {exc}")


def ensure_static_loaded_async():
    """Kick off a timetable (re)load in the background without blocking a request."""
    if _static_is_fresh() or _static_lock.locked():
        return
    if time.time() - _static_failed_at < STATIC_RETRY_SECONDS:
        return
    threading.Thread(target=_background_static_load, daemon=True).start()


_WEEKDAY_FIELDS = (
    "monday", "tuesday", "wednesday", "thursday",
    "friday", "saturday", "sunday",
)


def _service_active_on(service_id, day):
    """Whether a GTFS service_id runs on a local calendar date."""
    key = day.strftime("%Y%m%d")
    exceptions = calendar_exceptions.get(service_id)
    if exceptions and key in exceptions:
        return exceptions[key] == "1"

    entry = calendar_lookup.get(service_id)
    if not entry:
        # Feeds that only use calendar_dates.txt have no base calendar row.
        return False
    start = (entry.get("start_date") or "").strip()
    end = (entry.get("end_date") or "").strip()
    if start and key < start:
        return False
    if end and key > end:
        return False
    return (entry.get(_WEEKDAY_FIELDS[day.weekday()]) or "0").strip() == "1"


def _run_summary(trip_id, service_id, schedule, midnight):
    """Build one compact timetable row for a scheduled trip."""
    stop_ids, arrivals, departures, _flags = _schedule_parts(schedule)
    if not stop_ids:
        return None

    first_index = None
    for index in range(len(stop_ids)):
        departure = departures[index] if index < len(departures) else -1
        arrival = arrivals[index] if index < len(arrivals) else -1
        if departure >= 0 or arrival >= 0:
            first_index = index
            break
    if first_index is None:
        return None
    start_seconds = (
        departures[first_index]
        if first_index < len(departures) and departures[first_index] >= 0
        else arrivals[first_index]
    )

    last_index = None
    for index in range(len(stop_ids) - 1, -1, -1):
        arrival = arrivals[index] if index < len(arrivals) else -1
        departure = departures[index] if index < len(departures) else -1
        if arrival >= 0 or departure >= 0:
            last_index = index
            break
    if last_index is None:
        return None
    end_seconds = (
        arrivals[last_index]
        if last_index < len(arrivals) and arrivals[last_index] >= 0
        else departures[last_index]
    )

    trip_info = trip_lookup.get(trip_id, {})
    route_id = trip_info.get("route_id") or ""
    route_info = route_lookup.get(route_id, {})
    category = (trip_info.get("vehicle_category_id") or "").strip()
    details = get_train_details(category)
    service_type = _service_type(trip_info)
    route_name = (
        route_info.get("route_short_name")
        or service_type
        or route_info.get("route_long_name")
        or route_id
    )

    return {
        "trip_id": trip_id,
        "run_number": _run_number(trip_id),
        "service_id": service_id,
        "route_id": route_id,
        "route_name": route_name,
        "route_long_name": route_info.get("route_long_name"),
        "route_color": _hex_colour(route_info.get("route_color")),
        "line_group": _line_group(route_id, route_name),
        "origin": _trip_stop_name(stop_ids[first_index]) or "Unknown",
        "destination": (
            _trip_stop_name(stop_ids[last_index])
            or (trip_info.get("trip_headsign") or "").strip()
            or "Unknown"
        ),
        "headsign": (trip_info.get("trip_headsign") or "").strip() or None,
        "departure": midnight + start_seconds,
        "arrival": midnight + end_seconds,
        "duration_minutes": max(0, int(round((end_seconds - start_seconds) / 60))),
        "fleet_code": category[:1].upper() if category else None,
        "fleet": _category_name(category) or details["set_name"],
        "set_name": details["set_name"],
        "carriages": details["carriages"],
        "service_type": service_type,
        "notable": _is_notable_trip(trip_info),
    }


def _timetable_for_date(day):
    """Every scheduled trip that runs on a local date, sorted by departure.

    The list is cached per date because a weekday has a few thousand trips and
    the page pages through them. Build cost is one pass over the active
    service ids, not the whole 84k-trip table.
    """
    cache_key = day.isoformat()
    cached = _timetable_cache.get(cache_key)
    if cached is not None:
        return cached
    if not service_trips or not trip_schedules:
        return []

    midnight = int(
        datetime.combine(day, datetime.min.time(), tzinfo=LOCAL_TIMEZONE).timestamp()
    )
    runs = []
    for service_id, trip_ids in service_trips.items():
        if not _service_active_on(service_id, day):
            continue
        for trip_id in trip_ids:
            schedule = trip_schedules.get(trip_id)
            if not schedule:
                continue
            run = _run_summary(trip_id, service_id, schedule, midnight)
            if run is not None:
                runs.append(run)

    runs.sort(key=lambda run: (run["departure"], run["trip_id"]))
    _timetable_cache[cache_key] = runs
    if len(_timetable_cache) > 8:
        for old_key in sorted(_timetable_cache)[:-8]:
            _timetable_cache.pop(old_key, None)
    return runs


def get_train_details(category):
    category = (category or "").upper()

    families = {
        "M": "M set",
        "K": "K set",
        "C": "C set",
        "S": "S set",
        "A": "Waratah",
        "B": "Waratah",
        "D": "Mariyung",
        "H": "Oscar",
        "T": "Tangara",
        "V": "V set",
        "J": "Hunter",
        "N": "Endeavour",
        "P": "Xplorer",
        "R": "Regional",
        "I": "Track Inspection",
        "U": "Engineering",
        "Z": "Engineering",
        "X": "XPT",
    }

    family_code = category[:1]
    carriage_text = category[1:]

    return {
        "set_name": families.get(family_code, "Unknown"),
        "carriages": int(carriage_text) if carriage_text.isdigit() else None
    }


def _category_name(category):
    """Official fleet name from vehicle_categories.txt, if known."""
    return vehicle_categories.get((category or "").strip())


def _is_notable_trip(trip_info):
    """Rare services worth surfacing: non-revenue, special and regional sets."""
    route_id = trip_info.get("route_id") or ""
    if route_id.startswith("RTTA_"):
        return True

    headsign = (trip_info.get("trip_headsign") or "").strip().lower()
    if headsign in SPECIAL_HEADSIGNS:
        return True

    category = (trip_info.get("vehicle_category_id") or "").upper()
    return category[:1] in NOTABLE_VEHICLE_FAMILIES


def _service_type(trip_info):
    """Label for non-standard services, or None for a normal timetabled run."""
    route_id = trip_info.get("route_id") or ""
    headsign = (trip_info.get("trip_headsign") or "").strip()

    if route_id == "RTTA_REV":
        return "Non Revenue"
    if route_id == "RTTA_DEF":
        return "Out Of Service"
    if headsign.lower() in SPECIAL_HEADSIGNS:
        return headsign.title()

    family = (trip_info.get("vehicle_category_id") or "")[:1].upper()
    return {
        "X": "Regional (XPT)",
        "P": "Regional (Xplorer)",
        "J": "Intercity (Hunter)",
        "N": "Intercity (Endeavour)",
        "V": "Intercity (V set)",
        "R": "Regional",
        "I": "Special",
        "U": "Engineering",
        "Z": "Engineering",
    }.get(family)


def get_clean_stop_name(stop_id, stop_info):
    name = stop_info.get("stop_name")

    if name:
        return name

    if not stop_id:
        return "Unknown"

    return stop_id.split(".")[0].replace("_", " ")


def _trip_stop_name(stop_id):
    """Readable station name for a stop in the static timetable."""
    if not stop_id:
        return None
    stop_info = stop_lookup.get(stop_id, {})
    name = get_clean_stop_name(stop_id, stop_info)
    return _station_display_name(name) or name or None


def _trip_endpoints(trip_id):
    """Return (first stop, last stop) for a trip, or (None, None)."""
    entry = trip_schedules.get(trip_id)
    if not entry or not entry[0]:
        return None, None
    stop_ids = entry[0]
    return _trip_stop_name(stop_ids[0]), _trip_stop_name(stop_ids[-1])


def _point_distance_km(a, b):
    """Approximate distance between two (lat, lon) pairs."""
    lat1, lon1 = a
    lat2, lon2 = b
    dy = (lat1 - lat2) * 111.32
    dx = (lon1 - lon2) * 111.32 * math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot(dx, dy)


def _trip_endpoint_points(trip_id):
    """Return the coordinates of the first and last scheduled stops."""
    entry = trip_schedules.get(trip_id)
    if not entry or not entry[0]:
        return None, None

    def coords(stop_id):
        stop = stop_lookup.get(stop_id) or {}
        lat = _to_float(stop.get("stop_lat"))
        lon = _to_float(stop.get("stop_lon"))
        if lat is None or lon is None:
            return None
        return (lat, lon)

    return coords(entry[0][0]), coords(entry[0][-1])


def _shape_slice(shape_id, start_pt, end_pt, limit=900):
    """Clip a route-level shape to the section a trip actually travels.

    TfNSW shapes are stored per route pattern, so a single shape can cover
    branches and the full line. Draw only the section between the trip's first
    and last stops, and fall back to scheduled stops when the shape does not
    pass close to both endpoints.
    """
    points = shape_lookup.get(shape_id) or []
    if len(points) < 2 or not start_pt or not end_pt:
        return []

    def nearest(target):
        best_index = 0
        best_distance = float("inf")
        for index, candidate in enumerate(points):
            distance = _point_distance_km(target, candidate)
            if distance < best_distance:
                best_index = index
                best_distance = distance
        return best_index, best_distance

    start_index, start_distance = nearest(start_pt)
    end_index, end_distance = nearest(end_pt)
    if start_distance > 1.5 or end_distance > 1.5 or start_index == end_index:
        return []

    if start_index <= end_index:
        segment = points[start_index:end_index + 1]
    else:
        segment = list(reversed(points[end_index:start_index + 1]))

    if len(segment) > limit:
        stride = len(segment) / float(limit)
        sampled = [segment[min(len(segment) - 1, int(i * stride))]
                   for i in range(limit)]
        if sampled[-1] != segment[-1]:
            sampled.append(segment[-1])
        segment = sampled

    return [[round(lat, 6), round(lon, 6)] for lat, lon in segment]


def _trip_stop_points(trip_id, limit=900):
    """Fallback route line built from the trip's scheduled stops."""
    entry = trip_schedules.get(trip_id)
    if not entry:
        return []

    points = []
    for stop_id in entry[0]:
        stop = stop_lookup.get(stop_id) or {}
        lat = _to_float(stop.get("stop_lat"))
        lon = _to_float(stop.get("stop_lon"))
        if lat is None or lon is None:
            continue
        point = (lat, lon)
        if not points or points[-1] != point:
            points.append(point)

    if len(points) > limit:
        stride = len(points) / float(limit)
        sampled = [points[min(len(points) - 1, int(i * stride))]
                   for i in range(limit)]
        if sampled[-1] != points[-1]:
            sampled.append(points[-1])
        points = sampled

    return [[round(lat, 6), round(lon, 6)] for lat, lon in points]


def operator_colour_for(name):
    """Stable colour for an operator / route group on the map."""
    key = str(name or "").strip().lower()
    return OPERATOR_COLOURS.get(key) or "7B8794"


def _simplify_map_shape(points, limit=180):
    """Thin a GTFS shape for the lightweight route overlay endpoint."""
    if not points:
        return []
    cleaned = []
    last = None
    for point in points:
        try:
            lat, lon = float(point[0]), float(point[1])
        except (TypeError, ValueError, IndexError):
            continue
        pair = (round(lat, 5), round(lon, 5))
        if last is not None and pair == last:
            continue
        last = pair
        cleaned.append(pair)
    if len(cleaned) < 2:
        return []
    if len(cleaned) > limit:
        stride = len(cleaned) / float(limit)
        sampled = [cleaned[min(len(cleaned) - 1, int(i * stride))]
                   for i in range(limit)]
        if sampled[-1] != cleaned[-1]:
            sampled.append(cleaned[-1])
        cleaned = sampled
    return [[lat, lon] for lat, lon in cleaned]


def _build_map_lines_payload():
    """Return simplified route shapes grouped by line and operator."""
    shape_counts = defaultdict(lambda: defaultdict(int))
    for trip in trip_lookup.values():
        route_id = trip.get("route_id")
        shape_id = trip.get("shape_id")
        if route_id and shape_id:
            shape_counts[route_id][shape_id] += 1

    lines = {}
    operators = {}
    for route_id, route in route_lookup.items():
        route_name = (
            (route.get("route_short_name") or "").strip()
            or (route.get("route_long_name") or "").strip()
            or route_id
        )
        line_group = _line_group(route_id, route_name)
        counts = shape_counts.get(route_id) or {}
        if not counts:
            continue

        # Pick the longest of the five most-used patterns for this route.
        best_points = []
        for shape_id, _count in sorted(
            counts.items(), key=lambda item: item[1], reverse=True
        )[:5]:
            candidate = shape_lookup.get(shape_id) or []
            if len(candidate) > len(best_points):
                best_points = candidate
        path = _simplify_map_shape(best_points)
        if not path:
            continue

        agency = agency_lookup.get(route.get("agency_id")) or route.get("agency_id")
        operator = (
            "Non-revenue" if line_group == "NONREV"
            else (agency or "Other operators")
        )
        if operator not in OPERATOR_COLOURS and operator not in OPERATOR_ORDER:
            # Keep live agency names consistent with the overlay grouping.
            operator = str(operator).strip() or "Other operators"

        entry = lines.get(line_group)
        if entry is None:
            entry = {
                "id": line_group,
                "name": _line_group_name(line_group, route_name),
                "color": _hex_colour(route.get("route_color")) or "6F818E",
                "operator": operator,
                "operator_color": operator_colour_for(operator),
                "paths": [],
                "routes": [],
            }
            lines[line_group] = entry
        elif entry.get("color") == "6F818E":
            colour = _hex_colour(route.get("route_color"))
            if colour:
                entry["color"] = colour
        if route_id not in {item["route_id"] for item in entry["routes"]}:
            entry["routes"].append({"route_id": route_id, "name": route_name})
        entry["paths"].append(path)

        op_entry = operators.get(operator)
        if op_entry is None:
            op_entry = {
                "id": operator,
                "name": operator,
                "color": operator_colour_for(operator),
                "line_ids": [],
            }
            operators[operator] = op_entry
        if line_group not in op_entry["line_ids"]:
            op_entry["line_ids"].append(line_group)

    group_order = {key: index for index, key in enumerate(LINE_GROUP_ORDER)}
    ordered_lines = sorted(
        lines.values(),
        key=lambda item: (
            group_order.get(item["id"], 999),
            str(item["name"]).lower(),
        ),
    )
    operator_order = {key: index for index, key in enumerate(OPERATOR_ORDER)}
    ordered_operators = sorted(
        operators.values(),
        key=lambda item: (
            operator_order.get(item["name"], 999),
            str(item["name"]).lower(),
        ),
    )
    return {
        "status": "ok",
        "lines": ordered_lines,
        "operators": ordered_operators,
        "line_count": len(ordered_lines),
        "path_count": sum(len(line["paths"]) for line in ordered_lines),
    }


# ---------------------------------------------------------------------------
# Live vehicles
# ---------------------------------------------------------------------------

def fetch_live_vehicles():
    if not FEED_URL:
        raise RuntimeError("No vehicle positions URL configured.")

    from google.transit import gtfs_realtime_pb2

    response = requests.get(
        FEED_URL,
        headers=_headers(),
        timeout=REQUEST_TIMEOUT
    )
    response.raise_for_status()

    feed = gtfs_realtime_pb2.FeedMessage()
    feed.ParseFromString(response.content)

    try:
        load_static_gtfs(block=False)
    except Exception as exc:
        print(f"Static timetable unavailable: {exc}")

    vehicles = []

    for entity in feed.entity:
        if not entity.HasField("vehicle"):
            continue

        vp = entity.vehicle
        if not vp.HasField("position"):
            continue

        pos = vp.position
        trip = vp.trip if vp.HasField("trip") else None
        vehicle = vp.vehicle if vp.HasField("vehicle") else None

        trip_id = trip.trip_id if trip and trip.trip_id else None
        route_id = trip.route_id if trip and trip.route_id else None
        stop_id = vp.stop_id if vp.HasField("stop_id") else None

        trip_info = trip_lookup.get(trip_id, {})
        category = trip_info.get("vehicle_category_id")
        train_details = get_train_details(category)

        route_info = route_lookup.get(route_id, {})
        stop_info = stop_lookup.get(stop_id, {})
        origin, final_destination = _trip_endpoints(trip_id)
        agency_id = route_info.get("agency_id")

        timestamp = int(vp.timestamp) if vp.HasField("timestamp") else None
        age = max(0, int(time.time()) - timestamp) if timestamp else None

        vehicles.append({
            "id": vehicle.id if vehicle and vehicle.id else entity.id,
            "label": vehicle.label if vehicle and vehicle.label else (
                vehicle.id if vehicle and vehicle.id else entity.id
            ),
            "latitude": pos.latitude,
            "longitude": pos.longitude,
            "bearing": pos.bearing if pos.HasField("bearing") else None,
            "speed": pos.speed if pos.HasField("speed") else None,
            "route_id": route_id,
            "route_name": (
                route_info.get("route_short_name")
                or route_info.get("route_long_name")
                or route_id
            ),
            "route_long_name": route_info.get("route_long_name"),
            "route_color": _hex_colour(route_info.get("route_color")),
            "route_text_color": _hex_colour(route_info.get("route_text_color")),
            "run_number": _run_number(trip_id),
            "destination": (
                trip_info.get("trip_headsign") or final_destination
            ),
            "final_destination": final_destination,
            "origin": origin,
            "trip_id": trip_id,
            "trip_short_name": trip_info.get("trip_short_name") or None,
            "shape_id": trip_info.get("shape_id") or None,
            "block_id": trip_info.get("block_id"),
            "vehicle_category_id": category,
            "vehicle_category_name": _category_name(category),
            "set_name": train_details["set_name"],
            "carriages": train_details["carriages"],
            "agency_id": agency_id,
            "agency_name": agency_lookup.get(agency_id) or agency_id,
            "start_date": trip.start_date if trip and trip.start_date else None,
            "current_stop_sequence": (
                vp.current_stop_sequence
                if vp.HasField("current_stop_sequence") else None
            ),
            "stop_id": stop_id,
            "stop_name": get_clean_stop_name(stop_id, stop_info),
            "timestamp": timestamp,
            "age_seconds": age,
            "status": "live"
        })

    return vehicles


def demo_vehicles():
    now = int(time.time())
    return [
        {
            "id": "DEMO-01",
            "label": "Demo train 01",
            "latitude": -33.8731,
            "longitude": 151.2065,
            "bearing": 95,
            "speed": None,
            "route_id": "DEMO-T1",
            "route_name": "Demo route",
            "route_long_name": "Demo route",
            "route_color": "6F818E",
            "route_text_color": "FFFFFF",
            "run_number": "DEMO",
            "destination": "Demo destination",
            "final_destination": "Demo destination",
            "origin": "Demo origin",
            "trip_id": "DEMO-TRIP-01",
            "trip_short_name": None,
            "shape_id": None,
            "block_id": None,
            "vehicle_category_id": "AM",
            "vehicle_category_name": "Demo train",
            "set_name": "Demo set",
            "carriages": 8,
            "agency_id": "OpenRailsNSW",
            "agency_name": "OpenRailsNSW",
            "start_date": None,
            "current_stop_sequence": None,
            "stop_id": None,
            "stop_name": None,
            "timestamp": now,
            "age_seconds": 0,
            "status": "demo"
        }
    ]


def get_vehicle_data(force=False):
    global _last_result, _last_fetch

    now = time.time()

    if not force and now - _last_fetch < REFRESH_SECONDS:
        return _last_result

    _last_fetch = now

    if not FEED_URL:
        _last_result = {
            "vehicles": demo_vehicles(),
            "status": "demo",
            "message": "Demo mode: sample markers only.",
            "updated_at": datetime.now(timezone.utc).isoformat()
        }
        return _last_result

    try:
        vehicles = fetch_live_vehicles()
        _last_result = {
            "vehicles": vehicles,
            "status": "live",
            "message": f"Received {len(vehicles)} vehicle positions.",
            "updated_at": datetime.now(timezone.utc).isoformat()
        }
    except Exception as exc:
        _last_result = {
            "vehicles": [],
            "status": "error",
            "message": f"Feed error: {str(exc)}",
            "updated_at": datetime.now(timezone.utc).isoformat()
        }

    return _last_result


# ---------------------------------------------------------------------------
# Station information: upcoming trains (trip updates) and alerts
# ---------------------------------------------------------------------------

def _fetch_gtfs_rt(url):
    from google.transit import gtfs_realtime_pb2

    response = requests.get(url, headers=_headers(), timeout=REQUEST_TIMEOUT)
    response.raise_for_status()

    feed = gtfs_realtime_pb2.FeedMessage()
    feed.ParseFromString(response.content)
    return feed


def _trip_offset(trip_id, updates, now):
    """Estimate how far a live trip is from its timetable, in seconds."""
    for stu in updates:
        arrival = stu.arrival if stu.HasField("arrival") else None
        departure = stu.departure if stu.HasField("departure") else None

        absolute = None
        for event in (departure, arrival):
            if event is not None and event.HasField("time") and event.time:
                absolute = event.time
                break
        if absolute is None:
            continue

        scheduled_arrival, scheduled_departure = _scheduled_seconds(trip_id, stu.stop_id)
        base = (
            scheduled_departure if scheduled_departure is not None
            else scheduled_arrival
        )
        if base is None:
            continue
        return int(absolute) - _service_epoch(base, now)

    for stu in updates:
        arrival = stu.arrival if stu.HasField("arrival") else None
        departure = stu.departure if stu.HasField("departure") else None
        for event in (departure, arrival):
            if event is not None and event.HasField("delay"):
                return int(event.delay)

    return 0


def _trip_calling_points(trip_id, now, offset):
    """Full calling pattern for a trip, with live-adjusted times."""
    schedule = trip_schedules.get(trip_id)
    if not schedule:
        return []

    stop_ids, arrivals, departures, _flags = _schedule_parts(schedule)
    points = []
    for index, stop_id in enumerate(stop_ids):
        station_id = stop_to_station.get(stop_id)
        station = station_lookup.get(station_id) if station_id else None
        name = (
            station["name"] if station
            else (stop_lookup.get(stop_id, {}).get("stop_name") or stop_id)
        )

        arrival = arrivals[index] if index < len(arrivals) else -1
        departure = departures[index] if index < len(departures) else -1
        seconds = departure if departure is not None and departure >= 0 else arrival
        when = None
        if seconds is not None and seconds >= 0:
            when = int(_service_epoch(seconds, now) + offset)

        points.append({
            "station_id": station_id,
            "name": name,
            "platform": platform_labels.get(stop_id),
            "time": when,
        })

    return points


def build_passing_index(trip_offsets, now):
    """Notable trains that run through stations without stopping.

    The realtime feed omits stops a train only passes, so this merges the
    static passing timetable with each live trip's estimated offset. Only
    rare sets (XPT, Xplorer, engineering vehicles, empty trains, ...) are
    included, otherwise every express would flood the list.
    """
    if not trip_passes or not trip_offsets:
        return {}

    by_station = defaultdict(dict)
    window_end = now + PASSING_WINDOW_SECONDS

    for trip_id, (offset, vehicle_id) in trip_offsets.items():
        rows = trip_passes.get(trip_id)
        if not rows:
            continue

        trip_info = trip_lookup.get(trip_id, {})
        route_id = trip_info.get("route_id")
        route_info = route_lookup.get(route_id, {})
        category = trip_info.get("vehicle_category_id")
        details = get_train_details(category)
        service_type = _service_type(trip_info)
        calling = None

        for station_id, stop_id, arrival, departure in rows:
            if trip_id in by_station.get(station_id, {}):
                continue

            base = departure if departure is not None and departure >= 0 else arrival
            if base is None or base < 0:
                continue

            when = _service_epoch(base, now) + offset
            if when < now - 60 or when > window_end:
                continue

            if calling is None:
                calling = _trip_calling_points(trip_id, now, offset)
            origin = calling[0]["name"] if calling else None
            terminus = calling[-1]["name"] if calling else None
            headsign = (trip_info.get("trip_headsign") or "").strip()
            destination = (
                terminus
                if (not headsign or headsign.lower() in SPECIAL_HEADSIGNS)
                else headsign
            )

            by_station[station_id][trip_id] = {
                "trip_id": trip_id,
                "vehicle_id": vehicle_id,
                "route_id": route_id,
                "route_name": (
                    route_info.get("route_short_name")
                    or service_type
                    or route_info.get("route_long_name")
                    or route_id
                ),
                "route_long_name": route_info.get("route_long_name"),
                "route_color": _hex_colour(route_info.get("route_color")),
                "route_text_color": _hex_colour(route_info.get("route_text_color")),
                "destination": destination,
                "terminus": terminus,
                "origin": origin,
                "platform": platform_labels.get(stop_id),
                "time": int(when),
                "delay_seconds": offset,
                "vehicle_category_id": category,
                "category_name": _category_name(category),
                "set_name": details["set_name"],
                "carriages": details["carriages"],
                "service_type": service_type,
                "passing": True,
                "calling_points": calling,
            }

    return {
        station_id: sorted(items.values(), key=lambda item: item["time"])
        for station_id, items in by_station.items()
    }


def build_arrivals_index():
    """Return (station id -> upcoming stops, trip id -> live offset)."""
    from google.transit import gtfs_realtime_pb2

    skipped = gtfs_realtime_pb2.TripUpdate.StopTimeUpdate.SKIPPED
    cancelled_code = gtfs_realtime_pb2.TripDescriptor.CANCELED

    feed = _fetch_gtfs_rt(TRIP_UPDATES_URL)
    by_station = defaultdict(list)
    trip_offsets = {}
    now = int(time.time())

    for entity in feed.entity:
        if not entity.HasField("trip_update"):
            continue

        tu = entity.trip_update
        updates = list(tu.stop_time_update)

        trip_id = tu.trip.trip_id or None
        cancelled = tu.trip.schedule_relationship == cancelled_code
        vehicle_id = tu.vehicle.id if tu.HasField("vehicle") and tu.vehicle.id else None

        # Register the trip even when the feed has no stop updates: non-revenue
        # and engineering moves often carry none, but we can still show their
        # scheduled passes from the timetable.
        if trip_id and not cancelled:
            trip_offsets[trip_id] = (_trip_offset(trip_id, updates, now), vehicle_id)

        if not updates:
            continue

        trip_info = trip_lookup.get(trip_id, {})
        route_id = tu.trip.route_id or trip_info.get("route_id")
        route_info = route_lookup.get(route_id, {})
        category = trip_info.get("vehicle_category_id")
        details = get_train_details(category)

        last_station_id = stop_to_station.get(updates[-1].stop_id)
        destination = trip_info.get("trip_headsign") or (
            station_lookup.get(last_station_id, {}).get("name")
        )

        for index, stu in enumerate(updates):
            if stu.schedule_relationship == skipped:
                continue

            station_id = stop_to_station.get(stu.stop_id)
            if not station_id:
                continue

            arrival = stu.arrival if stu.HasField("arrival") else None
            departure = stu.departure if stu.HasField("departure") else None

            delay = None
            for event in (departure, arrival):
                if event is not None and event.HasField("delay"):
                    delay = int(event.delay)
                    break

            arrival_time = arrival.time if arrival is not None and arrival.time else None
            departure_time = departure.time if departure is not None and departure.time else None
            when = departure_time or arrival_time

            if when is None and delay is not None:
                # Transport for NSW frequently sends only a delay, with no
                # absolute time. Rebuild the timestamp from the timetable so
                # suburban services are not silently dropped.
                scheduled_arrival, scheduled_departure = _scheduled_seconds(
                    trip_id, stu.stop_id
                )
                base = (
                    scheduled_departure if scheduled_departure is not None
                    else scheduled_arrival
                )
                if base is not None:
                    when = _service_epoch(base, now) + delay
                    if arrival_time is None and scheduled_arrival is not None:
                        arrival_time = _service_epoch(scheduled_arrival, now) + delay
                    if departure_time is None and scheduled_departure is not None:
                        departure_time = _service_epoch(scheduled_departure, now) + delay

            if when is None:
                continue

            by_station[station_id].append({
                "trip_id": trip_id,
                "vehicle_id": vehicle_id,
                "route_id": route_id,
                "route_name": (
                    route_info.get("route_short_name")
                    or route_info.get("route_long_name")
                    or route_id
                ),
                "route_long_name": route_info.get("route_long_name"),
                "route_color": _hex_colour(route_info.get("route_color")),
                "route_text_color": _hex_colour(route_info.get("route_text_color")),
                "destination": destination,
                "platform": platform_labels.get(stu.stop_id),
                "arrival_time": arrival_time,
                "departure_time": departure_time,
                "time": int(when),
                "delay_seconds": delay,
                "vehicle_category_id": category,
                "category_name": _category_name(category),
                "set_name": details["set_name"],
                "carriages": details["carriages"],
                "service_type": _service_type(trip_info),
                "cancelled": cancelled,
                "terminates": index == len(updates) - 1 and len(updates) > 1,
            })

    for items in by_station.values():
        items.sort(key=lambda item: item["time"])

    return dict(by_station), build_passing_index(trip_offsets, now), trip_offsets


_arrivals_state = {
    "fetched_at": 0,
    "by_station": {},
    "passing_by_station": {},
    "trip_offsets": {},
    "error": None,
    "updated_at": None,
}
_arrivals_lock = threading.Lock()


def get_arrivals_state():
    if time.time() - _arrivals_state["fetched_at"] < STATION_REFRESH_SECONDS:
        return _arrivals_state

    with _arrivals_lock:
        if time.time() - _arrivals_state["fetched_at"] < STATION_REFRESH_SECONDS:
            return _arrivals_state

        # Stamp first so a failing feed is not hammered on every request.
        _arrivals_state["fetched_at"] = time.time()
        try:
            index, passing, offsets = build_arrivals_index()
            _arrivals_state["by_station"] = index
            _arrivals_state["passing_by_station"] = passing
            _arrivals_state["trip_offsets"] = offsets
            _arrivals_state["error"] = None
            _arrivals_state["updated_at"] = int(time.time())
        except Exception as exc:
            # Keep serving the last good data, but report the problem.
            _arrivals_state["error"] = f"Trip updates unavailable: {exc}"

    return _arrivals_state


STATION_CURRENT_WINDOW_SECONDS = 75
STATION_LAST_GAP_SECONDS = 45


def _station_movement_item(trip_id, offset, vehicle_id, point, points, now):
    """Compact live movement payload for the station popup."""
    trip_info = trip_lookup.get(trip_id, {})
    route_id = trip_info.get("route_id")
    route_info = route_lookup.get(route_id, {})
    category = trip_info.get("vehicle_category_id")
    details = get_train_details(category)
    headsign = (trip_info.get("trip_headsign") or "").strip()
    origin = points[0]["name"] if points else None
    terminus = points[-1]["name"] if points else None
    destination = (
        terminus
        if (not headsign or headsign.lower() in SPECIAL_HEADSIGNS)
        else headsign
    )
    when = int(point["time"])
    return {
        "trip_id": trip_id,
        "vehicle_id": vehicle_id,
        "route_id": route_id,
        "route_name": (
            route_info.get("route_short_name")
            or route_info.get("route_long_name")
            or route_id
        ),
        "route_color": _hex_colour(route_info.get("route_color")),
        "route_text_color": _hex_colour(route_info.get("route_text_color")),
        "destination": destination,
        "origin": origin,
        "terminus": terminus,
        "platform": point.get("platform"),
        "time": when,
        "due_seconds": when - now,
        "delay_seconds": offset,
        "vehicle_category_id": category,
        "category_name": _category_name(category),
        "set_name": details["set_name"],
        "carriages": details["carriages"],
        "service_type": _service_type(trip_info),
    }


def build_station_movements(station_id, now):
    """Last, current and next train movements for a station.

    Built from every active trip's live offset and full timetable so trains
    that have just left the station still count as the last train even when
    the realtime feed no longer lists that stop.
    """
    offsets = _arrivals_state.get("trip_offsets") or {}
    entries = []
    for trip_id, (offset, vehicle_id) in offsets.items():
        schedule = trip_schedules.get(trip_id)
        if not schedule:
            continue
        stop_ids, _arrivals, _departures, _flags = _schedule_parts(schedule)
        if not any(
            stop_to_station.get(stop_id) == station_id for stop_id in stop_ids
        ):
            continue
        points = _trip_calling_points(trip_id, now, offset)
        candidates = [
            point for point in points
            if point.get("station_id") == station_id and point.get("time") is not None
        ]
        if not candidates:
            continue
        point = min(candidates, key=lambda item: abs(item["time"] - now))
        entries.append((trip_id, offset, vehicle_id, point, points))

    if not entries:
        return {"last": None, "current": None, "next": None}

    def payload(entry):
        trip_id, offset, vehicle_id, point, points = entry
        return _station_movement_item(
            trip_id, offset, vehicle_id, point, points, now
        )

    current_entries = [
        entry for entry in entries
        if abs(entry[3]["time"] - now) <= STATION_CURRENT_WINDOW_SECONDS
    ]
    last_entries = [
        entry for entry in entries
        if entry[3]["time"] < now - STATION_LAST_GAP_SECONDS
    ]
    next_entries = [
        entry for entry in entries
        if entry[3]["time"] > now + STATION_CURRENT_WINDOW_SECONDS
    ]
    current_entry = (
        min(current_entries, key=lambda entry: abs(entry[3]["time"] - now))
        if current_entries else None
    )
    last_entry = (
        max(last_entries, key=lambda entry: entry[3]["time"])
        if last_entries else None
    )
    next_entry = (
        min(next_entries, key=lambda entry: entry[3]["time"])
        if next_entries else None
    )
    return {
        "last": payload(last_entry) if last_entry else None,
        "current": payload(current_entry) if current_entry else None,
        "next": payload(next_entry) if next_entry else None,
    }


def _translated(text):
    translations = list(text.translation) if text is not None else []
    if not translations:
        return None
    for item in translations:
        if (item.language or "").lower().startswith("en"):
            return item.text
    return translations[0].text


def _enum_label(enum_type, value):
    try:
        return enum_type.Name(value).replace("_", " ").capitalize()
    except Exception:
        return None


def build_alerts():
    from google.transit import gtfs_realtime_pb2

    feed = _fetch_gtfs_rt(ALERTS_URL)
    now = int(time.time())
    alerts = []

    for entity in feed.entity:
        if not entity.HasField("alert"):
            continue

        alert = entity.alert

        periods = []
        for period in alert.active_period:
            start = int(period.start) if period.HasField("start") and period.start else None
            end = int(period.end) if period.HasField("end") and period.end else None
            periods.append((start, end))

        if periods:
            active = any(
                (start is None or start <= now) and (end is None or now <= end)
                for start, end in periods
            )
            upcoming_starts = [
                start for start, _ in periods
                if start is not None and now < start <= now + UPCOMING_ALERT_WINDOW
            ]
            if not active and not upcoming_starts:
                continue
            starts_at = (
                min((s for s, _ in periods if s is not None and s <= now), default=None)
                if active else min(upcoming_starts)
            )
            ends_candidates = [e for _, e in periods if e is not None and e >= now]
            ends_at = min(ends_candidates) if ends_candidates else None
        else:
            active = True
            starts_at = None
            ends_at = None

        stop_ids = set()
        line_route_ids = set()
        for informed in alert.informed_entity:
            if informed.stop_id:
                stop_ids.add(informed.stop_id)
            elif informed.route_id:
                line_route_ids.add(informed.route_id)

        header = _translated(alert.header_text) if alert.HasField("header_text") else None
        description = (
            _translated(alert.description_text)
            if alert.HasField("description_text") else None
        )
        url = _translated(alert.url) if alert.HasField("url") else None

        alerts.append({
            "id": entity.id,
            "header": header,
            "description": description,
            "url": url if url and re.match(r"https?://", url) else None,
            "cause": _enum_label(gtfs_realtime_pb2.Alert.Cause, alert.cause),
            "effect": _enum_label(gtfs_realtime_pb2.Alert.Effect, alert.effect),
            "active": active,
            "starts_at": starts_at,
            "ends_at": ends_at,
            "_stop_ids": stop_ids,
            "_route_ids": line_route_ids,
            "_text": f"{header or ''}\n{description or ''}",
        })

    return alerts


_alerts_state = {"fetched_at": 0, "alerts": [], "error": None, "updated_at": None}
_alerts_lock = threading.Lock()


def get_alerts_state():
    if time.time() - _alerts_state["fetched_at"] < ALERT_REFRESH_SECONDS:
        return _alerts_state

    with _alerts_lock:
        if time.time() - _alerts_state["fetched_at"] < ALERT_REFRESH_SECONDS:
            return _alerts_state

        _alerts_state["fetched_at"] = time.time()
        try:
            _alerts_state["alerts"] = build_alerts()
            _alerts_state["error"] = None
            _alerts_state["updated_at"] = int(time.time())
        except Exception as exc:
            _alerts_state["error"] = f"Alerts unavailable: {exc}"

    return _alerts_state


def lines_for_station(station_id):
    seen = {}
    for route_id in sorted(station_routes.get(station_id, ())):
        route = route_lookup.get(route_id) or {}
        short = (route.get("route_short_name") or "").strip()
        long_name = (route.get("route_long_name") or "").strip()
        if (short or route_id).upper().startswith("RTTA_"):
            continue  # internal non-timetabled route codes
        key = short or route_id
        if key in seen:
            continue
        seen[key] = {
            "short_name": key,
            "long_name": long_name or None,
            "color": _hex_colour(route.get("route_color")),
            "text_color": _hex_colour(route.get("route_text_color")),
        }
    return sorted(seen.values(), key=lambda line: line["short_name"])


def alerts_for_station(station, alerts):
    """Match alerts to a station.

    station  - the alert names one of this station's stops or platforms
    mentioned - the alert text names the station (some alerts carry no stop ids)
    line     - the alert applies to a line that serves the station
    """
    station_id = station["id"]
    stop_ids = {station_id} | {p["stop_id"] for p in station["platforms"]}
    route_keys = set(station_routes.get(station_id, ()))
    route_keys |= {
        (route_lookup.get(route_id) or {}).get("route_short_name")
        for route_id in list(route_keys)
    }
    route_keys.discard(None)

    name_pattern = (
        re.compile(r"\b" + re.escape(station["name"]) + r"\b", re.I)
        if station["name"] else None
    )

    matched = []
    for alert in alerts:
        if alert["_stop_ids"] & stop_ids:
            scope = "station"
        elif name_pattern and name_pattern.search(alert["_text"]):
            scope = "mentioned"
        elif alert["_route_ids"] & route_keys:
            scope = "line"
        else:
            continue

        matched.append({
            **{k: v for k, v in alert.items() if not k.startswith("_")},
            "scope": scope,
        })

    scope_order = {"station": 0, "mentioned": 1, "line": 2}
    matched.sort(key=lambda a: (
        not a["active"], scope_order[a["scope"]], a["starts_at"] or 0
    ))
    return matched


def _stations_unavailable():
    ensure_static_loaded_async()

    if station_lookup:
        return None

    if not API_KEY:
        message = "Station information needs NSW_OPEN_DATA_API_KEY to be set."
    else:
        message = static_error or "Station data is still loading. Try again in a moment."

    return jsonify({"status": "loading", "message": message}), 503


# ---------------------------------------------------------------------------
# OpenStreetMap / OpenRailwayMap enrichment for stations
# ---------------------------------------------------------------------------

def _osm_list(value):
    if value is None:
        return []
    values = value if isinstance(value, (list, tuple)) else [value]
    result = []
    for item in values:
        for part in str(item).split(";"):
            part = part.strip()
            if part and part not in result:
                result.append(part)
    return result


def _osm_type_word(value):
    code = str(value or "").strip().lower()
    return {
        "n": "node", "node": "node",
        "w": "way", "way": "way",
        "r": "relation", "relation": "relation",
    }.get(code)


def _osm_distance_to_station(lat, lon, station_lat, station_lon):
    """Distance in km, tolerating ORM's swapped lat/lon fields for AU."""
    try:
        lat, lon = float(lat), float(lon)
        station_lat, station_lon = float(station_lat), float(station_lon)
    except (TypeError, ValueError):
        return None
    direct = _point_distance_km((lat, lon), (station_lat, station_lon))
    swapped = _point_distance_km((lon, lat), (station_lat, station_lon))
    return min(direct, swapped)


def _osm_wiki_photo(wikipedia, images):
    """Find a representative photo from OSM image tags or Wikipedia."""
    for image in _osm_list(images):
        if image.lower().startswith(("http://", "https://")):
            return image
        filename = image[5:] if image.lower().startswith("file:") else image
        if filename:
            return (
                "https://commons.wikimedia.org/wiki/Special:FilePath/"
                + quote(filename, safe="")
                + "?width=800"
            )
    if not images and not wikipedia:
        return None
    headers = {"User-Agent": f"OpenRailsNSW/{APP_VERSION} (station photos)"}
    for entry in _osm_list(wikipedia):
        if ":" in entry:
            lang, title = entry.split(":", 1)
            lang = re.sub(r"[^a-zA-Z-]", "", lang).lower() or "en"
        else:
            lang, title = "en", entry
        title = title.replace("_", " ").strip()
        if not title:
            continue
        try:
            response = requests.get(
                f"https://{lang}.wikipedia.org/w/api.php",
                params={
                    "action": "query",
                    "titles": title,
                    "prop": "pageimages",
                    "piprop": "thumbnail",
                    "pithumbsize": 640,
                    "format": "json",
                    "redirects": 1,
                },
                headers=headers,
                timeout=5,
            )
            response.raise_for_status()
            pages = ((response.json() or {}).get("query") or {}).get("pages") or {}
            for page in pages.values():
                thumb = (page or {}).get("thumbnail") or {}
                source = thumb.get("source")
                if source:
                    return str(source).split("?", 1)[0]
        except Exception:
            continue
    return None


def _normalize_osm_station(osm_type, osm_id, raw=None, tags=None, source="OpenStreetMap"):
    raw = raw or {}
    tags = {str(k): str(v) for k, v in (tags or {}).items()}
    osm_type = _osm_type_word(osm_type) or str(osm_type or "node").lower()
    osm_id = str(osm_id)

    feature = raw.get("feature") or (
        "station" if tags.get("railway") in ("station", "halt") else "station"
    )
    state = raw.get("state") or "present"
    station_type = raw.get("station") or tags.get("station")
    if not station_type and (
        tags.get("train") == "yes" or tags.get("railway") == "station"
    ):
        station_type = "train"
    railway = raw.get("railway") or tags.get("railway") or feature

    operator = _osm_list(raw.get("operator")) or _osm_list(tags.get("operator"))
    owner = _osm_list(raw.get("owner")) or _osm_list(tags.get("owner"))
    network = _osm_list(raw.get("network")) or _osm_list(tags.get("network"))
    wikidata = _osm_list(raw.get("wikidata")) or _osm_list(tags.get("wikidata"))
    wikipedia = _osm_list(raw.get("wikipedia")) or _osm_list(tags.get("wikipedia"))
    wikimedia_commons = (
        _osm_list(raw.get("wikimedia_commons"))
        or _osm_list(tags.get("wikimedia_commons"))
    )
    images = _osm_list(raw.get("image")) or _osm_list(tags.get("image"))
    mapillary = _osm_list(raw.get("mapillary")) or _osm_list(tags.get("mapillary"))

    references = raw.get("references") if isinstance(raw.get("references"), dict) else {}
    references = {str(k): str(v) for k, v in references.items() if v not in (None, "")}
    railway_ref = raw.get("railway_ref") or tags.get("railway:ref")
    uic_ref = raw.get("uic_ref") or tags.get("uic_ref")
    if railway_ref and "railway-ref" not in references:
        references["railway-ref"] = str(railway_ref)
    if tags.get("ref") and "ref" not in references:
        references["ref"] = tags["ref"]
    if uic_ref and "uic" not in references:
        references["uic"] = str(uic_ref)

    note = "; ".join(_osm_list(raw.get("note"))) or tags.get("note")
    description = (
        "; ".join(_osm_list(raw.get("description"))) or tags.get("description")
    )

    clean_tags = dict(tags)
    if not clean_tags:
        if railway:
            clean_tags["railway"] = str(railway)
        if station_type:
            clean_tags["station"] = str(station_type)
        for key, values in (
            ("operator", operator), ("owner", owner), ("network", network),
            ("wikidata", wikidata), ("wikipedia", wikipedia),
            ("wikimedia_commons", wikimedia_commons), ("image", images),
        ):
            if values:
                clean_tags[key] = "; ".join(values)
        if railway_ref:
            clean_tags["railway:ref"] = str(railway_ref)
        if uic_ref:
            clean_tags["uic_ref"] = str(uic_ref)
        if note:
            clean_tags["note"] = str(note)
        if description:
            clean_tags["description"] = str(description)

    return {
        "osm_type": osm_type,
        "osm_type_code": osm_type[0].upper(),
        "osm_id": osm_id,
        "name": raw.get("name") or tags.get("name"),
        "localized_name": (
            raw.get("localized_name") or raw.get("name") or tags.get("name")
        ),
        "feature": feature,
        "state": state,
        "station": station_type,
        "railway": railway,
        "railway_ref": railway_ref,
        "uic_ref": uic_ref,
        "references": references,
        "operator": operator,
        "owner": owner,
        "network": network,
        "wikidata": wikidata,
        "wikipedia": wikipedia,
        "wikimedia_commons": wikimedia_commons,
        "image": images,
        "mapillary": mapillary,
        "note": note,
        "description": description,
        "tags": clean_tags,
        "source": source,
        "view_url": f"https://www.openstreetmap.org/{osm_type}/{osm_id}",
        "edit_url": (
            f"https://www.openstreetmap.org/edit?editor=id&{osm_type}={osm_id}"
        ),
    }


def _openrailwaymap_station(station):
    try:
        response = requests.get(
            ORM_FACILITY_URL,
            params={"name": station["name"], "limit": 200, "lang": "en"},
            headers={
                "User-Agent": f"OpenRailsNSW/{APP_VERSION} (station enrichment)",
                "Referer": "https://openrailwaymap.app/",
            },
            timeout=8,
        )
        response.raise_for_status()
        candidates = response.json() or []
    except Exception:
        return None
    if not isinstance(candidates, list):
        return None

    best = None
    best_score = None
    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        ids = candidate.get("osm_ids") or []
        types = candidate.get("osm_types") or []
        if not ids or not types:
            continue
        distance = _osm_distance_to_station(
            candidate.get("latitude"), candidate.get("longitude"),
            station.get("latitude"), station.get("longitude"),
        )
        if distance is None or distance > 5.0:
            continue
        score = distance * 1000.0
        if candidate.get("feature") != "station":
            score += 2500.0
        if candidate.get("state") not in (None, "present"):
            score += 3000.0
        station_type = candidate.get("station")
        if station_type == "train":
            score -= 250.0
        elif station_type in ("light_rail", "tram", "subway"):
            score += 3000.0
        if best_score is None or score < best_score:
            best_score = score
            best = (types[0], ids[0], candidate)
    if not best:
        return None
    osm_type, osm_id, raw = best
    return _normalize_osm_station(
        osm_type, osm_id, raw=raw, source="OpenRailwayMap / OpenStreetMap"
    )


def _openrailwaymap_station_routes(record):
    """Route relation labels and colours for a station from OpenRailwayMap."""
    if not isinstance(record, dict):
        return []
    osm_type = _osm_type_word(record.get("osm_type")) or str(
        record.get("osm_type") or ""
    ).lower()
    osm_id = str(record.get("osm_id") or "").strip()
    if not osm_type or not osm_id:
        return []
    station_type = str(record.get("station") or "train").strip().lower()
    feature = str(record.get("feature") or "station").strip().lower()
    candidates = []
    for token in (station_type, "train"):
        candidate = f"{osm_type}-{osm_id}-{token}-{token}-{feature}"
        if candidate not in candidates:
            candidates.append(candidate)
    for feature_id in candidates:
        try:
            response = requests.get(
                f"{ORM_FEATURE_URL}/{quote(feature_id, safe='')}",
                params={"lang": "en"},
                headers={
                    "User-Agent": f"OpenRailsNSW/{APP_VERSION} (station routes)",
                    "Referer": "https://openrailwaymap.app/",
                },
                timeout=8,
            )
            if response.status_code == 404:
                continue
            response.raise_for_status()
            payload = response.json() or {}
        except Exception:
            return []
        properties = payload.get("properties") if isinstance(payload, dict) else None
        raw_routes = (
            properties.get("station_routes") if isinstance(properties, dict) else None
        )
        if not isinstance(raw_routes, list):
            return []
        routes = []
        for item in raw_routes:
            if not isinstance(item, dict):
                continue
            label = str(item.get("label") or "").strip()
            if not label:
                continue
            color = str(item.get("color") or "").strip()
            if not re.match(r"^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$", color, re.I):
                color = ""
            routes.append({
                "label": label,
                "color": color,
                "route_id": str(item.get("route_id") or ""),
            })
        return routes
    return []


def _overpass_station(station):
    """Lookup station tags from OpenStreetMap via Overpass."""
    try:
        lat = float(station["latitude"])
        lon = float(station["longitude"])
    except (TypeError, ValueError):
        return None
    query = (
        '[out:json][timeout:18];'
        f'(nwr["railway"~"station|halt"](around:800,{lat:.6f},{lon:.6f}););'
        'out tags center;'
    )
    headers = {"User-Agent": f"OpenRailsNSW/{APP_VERSION} (station enrichment)"}
    payload = None
    for endpoint in OVERPASS_ENDPOINTS:
        try:
            response = requests.get(
                endpoint, params={"data": query}, headers=headers, timeout=20
            )
            response.raise_for_status()
            payload = response.json()
            break
        except Exception:
            continue
    if not isinstance(payload, dict):
        return None

    station_name = str(station.get("name") or "").strip().casefold()
    best = None
    best_score = None
    for element in payload.get("elements") or []:
        if not isinstance(element, dict):
            continue
        tags = element.get("tags") or {}
        if not tags:
            continue
        center = element.get("center") or {}
        element_lat = element.get("lat", center.get("lat"))
        element_lon = element.get("lon", center.get("lon"))
        distance = _osm_distance_to_station(
            element_lat, element_lon, station.get("latitude"), station.get("longitude")
        )
        if distance is None or distance > 2.0:
            continue
        score = distance * 1000.0
        name = str(tags.get("name") or "").strip().casefold()
        if name == station_name:
            score -= 400.0
        elif station_name and (station_name in name or name in station_name):
            score -= 150.0
        else:
            score += 500.0
        railway_value = str(tags.get("railway") or "")
        station_value = str(tags.get("station") or "")
        if railway_value == "halt":
            score += 350.0
        if station_value in ("light_rail", "tram", "subway"):
            score += 3000.0
        if railway_value not in ("station", "halt"):
            score += 3000.0
        if best_score is None or score < best_score:
            best_score = score
            best = element
    if not best:
        return None
    return _normalize_osm_station(
        best.get("type"), best.get("id"), tags=best.get("tags") or {},
        source="OpenStreetMap (Overpass)",
    )


def _station_osm_payload(station, force=False):
    cached = _station_osm_cache.get(station["id"])
    now = time.time()
    if cached and not force:
        ttl = STATION_OSM_TTL_SECONDS if cached.get("osm") else 600
        if now - cached.get("fetched_at", 0) < ttl:
            return cached

    record = _openrailwaymap_station(station)
    if not record:
        record = _overpass_station(station)
    if record:
        record["photo"] = _osm_wiki_photo(
            record.get("wikipedia"), record.get("image")
        )
        record["station_routes"] = _openrailwaymap_station_routes(record)
    entry = {
        "fetched_at": now,
        "osm": record,
        "status": "ok" if record else "unavailable",
    }
    with _station_osm_lock:
        _station_osm_cache[station["id"]] = entry
    return entry


# ---------------------------------------------------------------------------
# Visit analytics (privacy-friendly, first party)
#
# A page view is counted when someone loads the app. Each visitor gets a short
# salted hash of their IP + user agent; raw addresses are never stored. The
# totals are exposed publicly through /api/stats so the README badge and the
# site footer can display a live count.
# ---------------------------------------------------------------------------

_analytics_lock = threading.Lock()
_analytics_ready = False
_visitor_salt = None


def _analytics_connect():
    conn = sqlite3.connect(ANALYTICS_DB, timeout=10)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def _ensure_analytics():
    global _analytics_ready, _visitor_salt
    if _analytics_ready:
        return
    with _analytics_lock:
        if _analytics_ready:
            return
        ANALYTICS_DB.parent.mkdir(parents=True, exist_ok=True)
        conn = _analytics_connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS visitors (
                    visitor TEXT PRIMARY KEY,
                    first_seen INTEGER NOT NULL,
                    last_seen INTEGER NOT NULL,
                    visits INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS daily (
                    day TEXT PRIMARY KEY,
                    visits INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS daily_visitors (
                    day TEXT NOT NULL,
                    visitor TEXT NOT NULL,
                    PRIMARY KEY (day, visitor)
                );
                """
            )
            row = conn.execute(
                "SELECT value FROM meta WHERE key = 'visitor_salt'"
            ).fetchone()
            if row is None:
                _visitor_salt = secrets.token_hex(16)
                conn.execute(
                    "INSERT INTO meta(key, value) VALUES('visitor_salt', ?)",
                    (_visitor_salt,),
                )
            else:
                _visitor_salt = row[0]
            conn.commit()
        finally:
            conn.close()
        _analytics_ready = True


def _client_ip():
    # Tailscale Funnel and other reverse proxies pass the real address here.
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _visitor_id():
    _ensure_analytics()
    user_agent = request.headers.get("User-Agent", "")
    raw = f"{_visitor_salt}|{_client_ip()}|{user_agent}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def record_visit():
    _ensure_analytics()
    now = int(time.time())
    day = datetime.fromtimestamp(now, LOCAL_TIMEZONE).strftime("%Y-%m-%d")
    visitor = _visitor_id()

    with _analytics_lock:
        conn = _analytics_connect()
        try:
            conn.execute(
                """
                INSERT INTO visitors(visitor, first_seen, last_seen, visits)
                VALUES(?, ?, ?, 1)
                ON CONFLICT(visitor) DO UPDATE SET
                    last_seen = excluded.last_seen,
                    visits = visitors.visits + 1
                """,
                (visitor, now, now),
            )
            conn.execute(
                """
                INSERT INTO daily(day, visits) VALUES(?, 1)
                ON CONFLICT(day) DO UPDATE SET visits = daily.visits + 1
                """,
                (day,),
            )
            conn.execute(
                "INSERT OR IGNORE INTO daily_visitors(day, visitor) VALUES(?, ?)",
                (day, visitor),
            )
            conn.commit()
        finally:
            conn.close()


def analytics_stats():
    _ensure_analytics()
    now = int(time.time())
    day = datetime.fromtimestamp(now, LOCAL_TIMEZONE).strftime("%Y-%m-%d")

    with _analytics_lock:
        conn = _analytics_connect()
        try:
            views = conn.execute(
                "SELECT COALESCE(SUM(visits), 0) FROM visitors"
            ).fetchone()[0]
            visitors = conn.execute(
                "SELECT COUNT(*) FROM visitors"
            ).fetchone()[0]
            first_seen = conn.execute(
                "SELECT MIN(first_seen) FROM visitors"
            ).fetchone()[0]
            today_row = conn.execute(
                "SELECT visits FROM daily WHERE day = ?", (day,)
            ).fetchone()
            today_views = today_row[0] if today_row else 0
            today_visitors = conn.execute(
                "SELECT COUNT(*) FROM daily_visitors WHERE day = ?", (day,)
            ).fetchone()[0]
        finally:
            conn.close()

    return {
        "views": int(views),
        "visitors": int(visitors),
        "today_views": int(today_views),
        "today_visitors": int(today_visitors),
        "tracking_since": (
            datetime.fromtimestamp(first_seen, LOCAL_TIMEZONE).isoformat()
            if first_seen else None
        ),
        "day": day,
    }


# ---------------------------------------------------------------------------
# Heritage and rare events
# ---------------------------------------------------------------------------

_events_lock = threading.Lock()
_events_ready = False


def _events_connect():
    conn = sqlite3.connect(EVENTS_DB, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def _ensure_events():
    global _events_ready
    if _events_ready:
        return
    with _events_lock:
        if _events_ready:
            return
        EVENTS_DB.parent.mkdir(parents=True, exist_ok=True)
        conn = _events_connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    banner TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    url TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'event',
                    source TEXT,
                    image_url TEXT,
                    location TEXT,
                    date_text TEXT,
                    starts_at INTEGER,
                    ends_at INTEGER,
                    status TEXT NOT NULL DEFAULT 'draft',
                    ai INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    published_at INTEGER,
                    created_by TEXT,
                    fleet TEXT,
                    fleet_code TEXT,
                    fleet_family TEXT,
                    fleet_rarity TEXT,
                    interest_score INTEGER,
                    interest_label TEXT,
                    vehicle_ref TEXT,
                    source_kind TEXT,
                    external_id TEXT,
                    content_hash TEXT,
                    raw_text TEXT,
                    run_state TEXT NOT NULL DEFAULT 'scheduled',
                    duration_minutes INTEGER,
                    rating INTEGER,
                    rating_source TEXT,
                    time_text TEXT,
                    updated_at INTEGER,
                    cancelled_reason TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_events_status
                    ON events(status, published_at);
                CREATE TABLE IF NOT EXISTS event_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_id INTEGER NOT NULL,
                    changed_at INTEGER NOT NULL,
                    changed_by TEXT,
                    action TEXT NOT NULL,
                    reason TEXT,
                    details TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_event_history_event
                    ON event_history(event_id, changed_at);
                """
            )
            columns = {
                row[1] for row in conn.execute("PRAGMA table_info(events)")
            }
            for name, kind in (
                ("fleet", "TEXT"),
                ("fleet_code", "TEXT"),
                ("fleet_family", "TEXT"),
                ("fleet_rarity", "TEXT"),
                ("interest_score", "INTEGER"),
                ("interest_label", "TEXT"),
                ("vehicle_ref", "TEXT"),
                ("source_kind", "TEXT"),
                ("external_id", "TEXT"),
                ("content_hash", "TEXT"),
                ("raw_text", "TEXT"),
                ("run_state", "TEXT NOT NULL DEFAULT 'scheduled'"),
                ("duration_minutes", "INTEGER"),
                ("rating", "INTEGER"),
                ("rating_source", "TEXT"),
                ("time_text", "TEXT"),
                ("updated_at", "INTEGER"),
                ("cancelled_reason", "TEXT"),
            ):
                if name not in columns:
                    conn.execute(f"ALTER TABLE events ADD COLUMN {name} {kind}")
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_events_external "
                "ON events(external_id) WHERE external_id IS NOT NULL"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_events_hash "
                "ON events(content_hash)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_events_run_state "
                "ON events(status, run_state, starts_at)"
            )
            conn.commit()
        finally:
            conn.close()
        _events_ready = True


def _event_dict(row):
    if row is None:
        return None
    data = {key: row[key] for key in row.keys()}
    data["ai"] = bool(data.get("ai"))

    # Run phase is derived so old rows and bot-created rows behave the same.
    now = int(time.time())
    state = (data.get("run_state") or "scheduled").lower()
    start = data.get("starts_at")
    end = data.get("ends_at")
    if state in ("cancelled", "completed"):
        phase = state
    elif start and now < int(start):
        phase = "scheduled"
    elif start and (not end or now <= int(end)):
        phase = "running"
    elif end and now > int(end):
        phase = "past"
    else:
        phase = "scheduled"
    data["phase"] = phase
    data["active"] = (
        data.get("status") == "published"
        and phase in ("scheduled", "running")
    )

    # The run rating falls back to the fleet interest score until edited.
    rating = data.get("rating")
    if rating is None and data.get("interest_score") is not None:
        rating = data["interest_score"]
        source = data.get("rating_source") or "auto"
    else:
        source = data.get("rating_source") or ("manual" if rating is not None else None)
    data["rating_effective"] = rating
    data["rating_source_effective"] = source

    if data.get("duration_minutes") is None and start and end:
        data["duration_minutes"] = max(0, int(round((int(end) - int(start)) / 60)))
    return data


def _get_event(event_id):
    _ensure_events()
    with _events_lock:
        conn = _events_connect()
        try:
            row = conn.execute(
                "SELECT * FROM events WHERE id = ?", (event_id,)
            ).fetchone()
        finally:
            conn.close()
    return _event_dict(row)


def _event_by_external(external_id):
    if not external_id:
        return None
    _ensure_events()
    with _events_lock:
        conn = _events_connect()
        try:
            row = conn.execute(
                "SELECT * FROM events WHERE external_id = ?", (external_id,)
            ).fetchone()
        finally:
            conn.close()
    return _event_dict(row)


def _recent_event_by_hash(content_hash, window_seconds=7 * 24 * 3600):
    if not content_hash:
        return None
    cutoff = int(time.time()) - window_seconds
    _ensure_events()
    with _events_lock:
        conn = _events_connect()
        try:
            row = conn.execute(
                "SELECT * FROM events WHERE content_hash = ? AND created_at >= ? "
                "ORDER BY id DESC LIMIT 1",
                (content_hash, cutoff),
            ).fetchone()
        finally:
            conn.close()
    return _event_dict(row)


def _list_events(status=None, limit=50):
    _ensure_events()
    sql = "SELECT * FROM events"
    params = []
    if status:
        sql += " WHERE status = ?"
        params.append(status)
    sql += " ORDER BY COALESCE(published_at, created_at) DESC, id DESC LIMIT ?"
    params.append(limit)
    with _events_lock:
        conn = _events_connect()
        try:
            rows = conn.execute(sql, params).fetchall()
        finally:
            conn.close()
    return [_event_dict(row) for row in rows]


def _create_event(fields, status="draft", created_by="admin"):
    _ensure_events()
    now = int(time.time())
    published_at = now if status == "published" else None

    def _stamp(value):
        try:
            return int(value) if value not in (None, "") else None
        except (TypeError, ValueError):
            return None

    with _events_lock:
        conn = _events_connect()
        try:
            cur = conn.execute(
                """
                INSERT INTO events(
                    title, banner, summary, url, category, source, image_url,
                    location, date_text, starts_at, ends_at, status, ai,
                    created_at, published_at, created_by, fleet, fleet_code,
                    fleet_family, fleet_rarity, interest_score, interest_label,
                    vehicle_ref, source_kind, external_id, content_hash, raw_text,
                    run_state, duration_minutes, rating, rating_source, time_text,
                    updated_at, cancelled_reason
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    fields["title"],
                    fields["banner"],
                    fields["summary"],
                    fields["url"],
                    fields.get("category", "event"),
                    fields.get("source"),
                    fields.get("image_url"),
                    fields.get("location"),
                    fields.get("date_text"),
                    _stamp(fields.get("starts_at")),
                    _stamp(fields.get("ends_at")),
                    status,
                    1 if fields.get("ai") else 0,
                    now,
                    published_at,
                    created_by,
                    fields.get("fleet"),
                    fields.get("fleet_code"),
                    fields.get("fleet_family"),
                    fields.get("fleet_rarity"),
                    _stamp(fields.get("interest_score")),
                    fields.get("interest_label"),
                    fields.get("vehicle_ref"),
                    fields.get("source_kind"),
                    fields.get("external_id"),
                    fields.get("content_hash"),
                    fields.get("raw_text"),
                    fields.get("run_state") or "scheduled",
                    _stamp(fields.get("duration_minutes")),
                    _stamp(fields.get("rating")),
                    fields.get("rating_source"),
                    fields.get("time_text"),
                    now,
                    fields.get("cancelled_reason"),
                ),
            )
            conn.commit()
            event_id = cur.lastrowid
        finally:
            conn.close()
    return _get_event(event_id)


def _set_event_status(event_id, status):
    _ensure_events()
    published_at = int(time.time()) if status == "published" else None
    with _events_lock:
        conn = _events_connect()
        try:
            if status == "published":
                cur = conn.execute(
                    "UPDATE events SET status = ?, published_at = ? WHERE id = ?",
                    (status, published_at, event_id),
                )
            else:
                cur = conn.execute(
                    "UPDATE events SET status = ? WHERE id = ?",
                    (status, event_id),
                )
            conn.commit()
            changed = cur.rowcount
        finally:
            conn.close()
    return _get_event(event_id) if changed else None


def _update_event(event_id, updates):
    _ensure_events()
    allowed = {
        "title", "banner", "summary", "category", "location", "date_text",
        "fleet", "fleet_code", "fleet_family", "fleet_rarity",
        "interest_score", "interest_label", "vehicle_ref",
        "starts_at", "ends_at", "duration_minutes", "rating",
        "rating_source", "time_text", "run_state", "cancelled_reason",
    }
    updates = {key: value for key, value in updates.items() if key in allowed}
    if not updates:
        return _get_event(event_id)
    updates["updated_at"] = int(time.time())
    assignments = ", ".join(f"{key} = ?" for key in updates)
    with _events_lock:
        conn = _events_connect()
        try:
            cur = conn.execute(
                f"UPDATE events SET {assignments} WHERE id = ?",
                (*updates.values(), event_id),
            )
            conn.commit()
            changed = cur.rowcount
        finally:
            conn.close()
    return _get_event(event_id) if changed else None


def _record_event_change(event_id, action, changed_by=None, reason=None, details=None):
    """Append an audit entry so every date/info change keeps its reason."""
    _ensure_events()
    with _events_lock:
        conn = _events_connect()
        try:
            conn.execute(
                "INSERT INTO event_history(event_id, changed_at, changed_by, action, reason, details) "
                "VALUES(?, ?, ?, ?, ?, ?)",
                (
                    event_id,
                    int(time.time()),
                    (changed_by or "admin")[:80],
                    (action or "update")[:40],
                    (reason or "")[:600] or None,
                    json.dumps(details, ensure_ascii=False)[:4000] if details else None,
                ),
            )
            conn.commit()
        finally:
            conn.close()


def _event_history(event_id, limit=60):
    _ensure_events()
    with _events_lock:
        conn = _events_connect()
        try:
            rows = conn.execute(
                "SELECT * FROM event_history WHERE event_id = ? "
                "ORDER BY changed_at DESC, id DESC LIMIT ?",
                (event_id, max(1, min(int(limit or 60), 200))),
            ).fetchall()
        finally:
            conn.close()
    history = []
    for row in rows:
        item = {key: row[key] for key in row.keys()}
        if item.get("details"):
            try:
                item["details"] = json.loads(item["details"])
            except (TypeError, ValueError):
                pass
        history.append(item)
    return history


def _delete_event(event_id):
    _ensure_events()
    with _events_lock:
        conn = _events_connect()
        try:
            conn.execute("DELETE FROM event_history WHERE event_id = ?", (event_id,))
            cur = conn.execute("DELETE FROM events WHERE id = ?", (event_id,))
            conn.commit()
            changed = cur.rowcount
        finally:
            conn.close()
    return bool(changed)


class _ArticleParser(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "form", "nav", "footer", "aside"}
    MAIN = {"article", "main"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.main_depth = 0
        self.in_title = False
        self.title_parts = []
        self.meta = {}
        self.all_parts = []
        self.main_parts = []
        self.image_url = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in self.SKIP:
            self.skip += 1
        if tag in self.MAIN:
            if self.main_depth == 0:
                self.main_parts = []
            self.main_depth += 1
        if tag == "title":
            self.in_title = True
        elif tag == "meta":
            name = (attrs.get("name") or attrs.get("property") or "").lower()
            if name in ("description", "og:description", "twitter:description", "og:title"):
                self.meta[name] = attrs.get("content", "")
            if name in ("og:image", "twitter:image") and attrs.get("content"):
                self.image_url = attrs["content"]

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        if tag in self.MAIN and self.main_depth:
            self.main_depth -= 1
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.skip:
            return
        if self.in_title:
            self.title_parts.append(data)
            return
        text = " ".join(data.split())
        if text:
            self.all_parts.append(text)
            if self.main_depth:
                self.main_parts.append(text)


def _validate_fetch_url(url):
    if not url or len(url) > 2048:
        raise ValueError("Enter a valid http or https link.")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Only http and https links are supported.")
    try:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    except ValueError as exc:
        raise ValueError("That link has an invalid port.") from exc
    try:
        infos = socket.getaddrinfo(
            parsed.hostname, port, type=socket.SOCK_STREAM
        )
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve {parsed.hostname}.") from exc
    for info in infos:
        raw = info[4][0].split("%")[0]
        address = ipaddress.ip_address(raw)
        if (address.is_private or address.is_loopback or address.is_link_local
                or address.is_multicast or address.is_reserved
                or address.is_unspecified):
            raise ValueError("Private and local addresses are not allowed.")
    return parsed


def _fetch_article(url):
    _validate_fetch_url(url)
    try:
        response = requests.get(
            url,
            headers={
                "User-Agent": (
                    f"Mozilla/5.0 (compatible; OpenRailsNSW/{APP_VERSION}; "
                    "+https://github.com/tx-bers/OpenRailsNSW)"
                )
            },
            timeout=25,
            stream=True,
        )
        response.raise_for_status()
    except requests.RequestException as exc:
        raise ValueError(f"Could not fetch that link: {exc}") from exc

    _validate_fetch_url(response.url)

    chunks = []
    total = 0
    for chunk in response.iter_content(65536):
        total += len(chunk)
        if total > ARTICLE_MAX_BYTES:
            break
        chunks.append(chunk)

    raw = b"".join(chunks)
    encoding = response.encoding or "utf-8"
    try:
        page = raw.decode(encoding, errors="replace")
    except LookupError:
        page = raw.decode("utf-8", errors="replace")

    parser = _ArticleParser()
    parser.feed(page)
    main_text = "\n".join(parser.main_parts)
    all_text = "\n".join(parser.all_parts)
    text = main_text if len(main_text) > 400 else all_text

    lines = []
    seen = set()
    for line in text.splitlines():
        line = " ".join(line.split())
        if len(line) < 3 or line in seen:
            continue
        seen.add(line)
        lines.append(line)
    text = "\n".join(lines)[:ARTICLE_MAX_CHARS]

    if not text:
        raise ValueError("That page did not contain readable text.")

    title = " ".join(parser.title_parts).strip()
    description = (
        parser.meta.get("og:description")
        or parser.meta.get("description")
        or parser.meta.get("twitter:description")
        or ""
    )
    return {
        "url": response.url,
        "title": title,
        "description": description,
        "text": text,
        "image_url": parser.image_url,
        "source": urlparse(response.url).netloc.replace("www.", ""),
    }


def _json_object(text):
    if not text:
        return None
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def _ollama_summary(prompt):
    response = requests.post(
        f"{OLLAMA_URL}/api/generate",
        json={
            "model": OLLAMA_MODEL,
            "prompt": prompt,
            "stream": False,
            "format": "json",
            "options": {"num_predict": 260, "temperature": 0.3},
        },
        timeout=90,
    )
    response.raise_for_status()
    return response.json().get("response", "")


def _gemini_summary(prompt):
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        return None
    model = os.getenv("GEMINI_MODEL", "gemini-flash-lite-latest").strip()
    response = requests.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        params={"key": key},
        json={
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "response_mime_type": "application/json",
                "temperature": 0.3,
                "maxOutputTokens": 500,
            },
        },
        timeout=45,
    )
    if response.status_code != 200:
        return None
    try:
        return response.json()["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError, TypeError):
        return None


def _openai_summary(base_url, key, model, prompt):
    if not key:
        return None
    response = requests.post(
        base_url.rstrip("/") + "/chat/completions",
        headers={"Authorization": f"Bearer {key}"},
        json={
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.3,
            "max_tokens": 500,
        },
        timeout=45,
    )
    if response.status_code != 200:
        return None
    try:
        return response.json()["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        return None


def _provider_error(response):
    try:
        data = response.json()
    except ValueError:
        data = None
    if isinstance(data, dict):
        error = data.get("error")
        if isinstance(error, dict):
            message = error.get("message")
        elif isinstance(error, str):
            message = error
        else:
            message = None
        message = message or data.get("message")
        if message:
            return str(message)[:300]
    return None


def _test_ai_provider(provider, model, key, base_url):
    """Make one tiny request with a visitor-supplied AI key.

    The key is used for this request only. Nothing is written to disk or logs.
    """
    provider = str(provider or "").strip().lower()
    model = _clean(model, 120)
    key = str(key or "").strip()
    if provider not in ("openai", "gemini", "openrouter", "custom"):
        raise ValueError("Choose a supported AI provider.")
    if not model:
        raise ValueError("A model name is required.")
    if not AI_KEY_PATTERN.fullmatch(key):
        raise ValueError("That does not look like a valid API key.")

    if provider == "custom":
        base_url = str(base_url or "").strip().rstrip("/")
        if base_url.endswith("/chat/completions"):
            base_url = base_url[: -len("/chat/completions")]
        if not base_url:
            raise ValueError("A custom endpoint is required.")
        _validate_fetch_url(base_url + "/chat/completions")
    else:
        base_url = AI_PROVIDER_ENDPOINTS[provider]

    label = {
        "openai": "OpenAI",
        "gemini": "Gemini",
        "openrouter": "OpenRouter",
        "custom": "the custom provider",
    }[provider]

    try:
        if provider == "gemini":
            response = requests.post(
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"{quote(model, safe='')}:generateContent",
                params={"key": key},
                json={
                    "contents": [
                        {"parts": [{"text": "Reply with the single word OK."}]}
                    ],
                    "generationConfig": {
                        "maxOutputTokens": 5,
                        "temperature": 0,
                    },
                },
                timeout=25,
            )
        else:
            response = requests.post(
                base_url + "/chat/completions",
                headers={
                    "Authorization": f"Bearer {key}",
                    "User-Agent": f"OpenRailsNSW/{APP_VERSION}",
                },
                json={
                    "model": model,
                    "messages": [
                        {"role": "user", "content": "Reply with the single word OK."}
                    ],
                    "max_tokens": 5,
                    "temperature": 0,
                },
                timeout=25,
            )
    except requests.RequestException as exc:
        return jsonify({
            "ok": False,
            "message": f"Could not reach {label}: {exc}",
        }), 502

    if response.status_code == 200:
        return jsonify({
            "ok": True,
            "message": f"{label} accepted the key and model '{model}'.",
            "status": 200,
        })

    detail = _provider_error(response)
    message = {
        401: f"{label} rejected the key (401 Unauthorised).",
        403: f"{label} refused access (403 Forbidden).",
        404: f"{label} could not find the model '{model}' (404).",
        429: f"The key works, but {label} is rate-limiting requests (429).",
    }.get(response.status_code)
    if not message:
        message = f"{label} returned HTTP {response.status_code}."
    if detail and response.status_code not in (401, 403, 429):
        message += " " + detail
    return jsonify({
        "ok": False,
        "message": message,
        "status": response.status_code,
    })


def _clean(value, limit):
    return " ".join(str(value or "").split())[:limit].strip()


# Fleet interest taxonomy. Each entry is the fleet name, its family, the rarity
# tier, the interest adjective and a 1-10 score used by the website. The scores
# for the example fleets are fixed: V set 8/10, C set 10/10 and 3801 6/10.
FLEET_TAXONOMY = {
    "AM": {
        "name": "Metro AM", "family": "Metro",
        "rarity": "Common", "flair": "standard", "score": 2,
    },
    "A": {
        "name": "Waratah (A)", "family": "Suburban 3/4",
        "rarity": "Common", "flair": "standard", "score": 2,
    },
    "B": {
        "name": "Waratah Series 2 (B)", "family": "Suburban 3/4",
        "rarity": "Common", "flair": "fine", "score": 3,
    },
    "M": {
        "name": "Millennium (M)", "family": "Suburban 3/4",
        "rarity": "Rare", "flair": "neat", "score": 5,
    },
    "T": {
        "name": "Tangara (T)", "family": "Suburban 3/4",
        "rarity": "Uncommon", "flair": "neat", "score": 5,
    },
    "C": {
        "name": "C set", "family": "Suburban 2",
        "rarity": "Mythic", "flair": "legendary", "score": 10,
    },
    "K": {
        "name": "K set", "family": "Suburban 2",
        "rarity": "Legendary", "flair": "awesome", "score": 8,
    },
    "S": {
        "name": "S set", "family": "Suburban 2",
        "rarity": "Very rare", "flair": "cool", "score": 7,
    },
    "D": {
        "name": "Mariyung (D)", "family": "Intercity electric",
        "rarity": "Uncommon", "flair": "fine", "score": 4,
    },
    "H": {
        "name": "OSCAR (H)", "family": "Intercity electric",
        "rarity": "Rare", "flair": "fine", "score": 5,
    },
    "V": {
        "name": "V set", "family": "Intercity electric",
        "rarity": "Legendary", "flair": "awesome", "score": 8,
    },
    "J": {
        "name": "Hunter (J)", "family": "Intercity diesel",
        "rarity": "Rare", "flair": "cool", "score": 6,
    },
    "N": {
        "name": "Endeavour (N)", "family": "Intercity diesel",
        "rarity": "Rare", "flair": "neat", "score": 5,
    },
    "P": {
        "name": "Xplorer (P)", "family": "Regional",
        "rarity": "Rare", "flair": "cool", "score": 6,
    },
    "X": {
        "name": "XPT (X)", "family": "Regional",
        "rarity": "Uncommon", "flair": "cool", "score": 5,
    },
    "R": {
        "name": "New Regional Fleet (R)", "family": "Regional",
        "rarity": "Very rare", "flair": "awesome", "score": 8,
    },
    "INDIAN_PACIFIC": {
        "name": "Indian Pacific", "family": "Misc",
        "rarity": "Legendary", "flair": "cool", "score": 8,
    },
    "HERITAGE": {
        "name": "Heritage", "family": "Misc",
        "rarity": "Very rare", "flair": "legendary", "score": 9,
    },
    "TRACK_INSPECTION": {
        "name": "Track inspection", "family": "Misc",
        "rarity": "Non-timetabled", "flair": "legendary", "score": 8,
    },
    "FREIGHT": {
        "name": "Freight", "family": "Misc",
        "rarity": "Uncommon", "flair": "cool", "score": 5,
    },
    "3801": {
        "name": "3801", "family": "Steam",
        "rarity": "Heritage", "flair": "cool", "score": 6,
    },
}

# Most specific first: 3801 before heritage, set codes before generic words.
_FLEET_PATTERNS = (
    ("3801", r"\b3801\b"),
    ("INDIAN_PACIFIC", r"\bindian\s+pacific\b"),
    ("TRACK_INSPECTION", r"\btrack\s+inspection\b|\btrack\s+geometry\b"
                         r"|\bnon[- ]timetabled\b"),
    ("V", r"\bv\s*sets?\b|\bvset\b"),
    ("C", r"\bc\s*sets?\b|\bcset\b"),
    ("K", r"\bk\s*sets?\b|\bkset\b"),
    ("S", r"\bs\s*sets?\b|\bsset\b"),
    ("B", r"\bwaratah\s+series\s+2\b|\bb\s*sets?\b|\bbset\b"),
    ("A", r"\bwaratah\b|\ba\s*sets?\b|\baset\b"),
    ("M", r"\bmillennium\b|\bm\s*sets?\b|\bmset\b"),
    ("T", r"\btangara\b|\bt\s*sets?\b|\btset\b"),
    ("D", r"\bmariyung\b|\bd\s*sets?\b|\bdset\b"),
    ("H", r"\boscar\b|\bh\s*sets?\b|\bhset\b"),
    ("J", r"\bhunter\b|\bj\s*sets?\b|\bjset\b"),
    ("N", r"\bendeavour\b|\bn\s*sets?\b|\bnset\b"),
    ("P", r"\bxplorer\b|\bp\s*sets?\b|\bpset\b"),
    ("X", r"\bxpt\b|\bx\s*sets?\b|\bxset\b"),
    ("R", r"\bnew regional fleet\b|\br\s*sets?\b|\brset\b"),
    ("AM", r"\bam\s*sets?\b|\bamset\b|\balstom\s+metropolis\b"
             r"|\bmetro\s+train\b"),
    ("FREIGHT", r"\bfreight\b|\bcontainer\s+train\b|\bintermodal\b"),
    ("HERITAGE", r"\bheritage\b|\bred\s+rattler\b|\bblue\s+goose\b"
                  r"|\bsteam\s+locomotives?\b|\bvintage\s+train\b"),
)


def _detect_fleet(text):
    """Return a FLEET_TAXONOMY key, or None, for the first notable fleet."""
    haystack = str(text or "")
    if not haystack.strip():
        return None
    for key, pattern in _FLEET_PATTERNS:
        if re.search(pattern, haystack, re.I):
            return key
    return None


def _fleet_fields(key):
    entry = FLEET_TAXONOMY.get(key)
    if not entry:
        return {}
    return {
        "fleet": entry["name"],
        "fleet_code": key,
        "fleet_family": entry["family"],
        "fleet_rarity": entry["rarity"],
        "interest_label": entry["flair"],
        "interest_score": entry["score"],
        "vehicle_ref": entry["name"],
    }


def _fleet_prompt_lines():
    """Compact taxonomy text for the AI prompt."""
    lines = []
    for key, entry in FLEET_TAXONOMY.items():
        lines.append(
            f"- {entry['name']} ({key}): {entry['family']}, "
            f"{entry['rarity']}-{entry['flair']}, {entry['score']}/10"
        )
    return "\n".join(lines)


def _content_hash(text):
    compact = " ".join(str(text or "").lower().split())
    return hashlib.sha256(compact.encode("utf-8", "ignore")).hexdigest()[:40]


_NOTABLE_TRAINS = (
    (r"\bV sets?\b", "V set"),
    (r"\bS sets?\b", "S set"),
    (r"\bK sets?\b", "K set"),
    (r"\bC sets?\b", "C set"),
    (r"\bRed Rattler\b", "Red Rattler"),
    (r"\bBlue Goose\b", "Blue Goose"),
    (r"\bsteam locomotives?\b", "steam locomotive"),
    (r"\bheritage electric trains?\b", "heritage electric trains"),
)


def _notable_trains(text):
    found = []
    for pattern, label in _NOTABLE_TRAINS:
        if re.search(pattern, text, re.I) and label not in found:
            found.append(label)
    if "V set" in found and "Blue Goose" in found:
        found.remove("V set")
        found[found.index("Blue Goose")] = "V set 'Blue Goose'"
    elif "Blue Goose" in found:
        found[found.index("Blue Goose")] = "V set 'Blue Goose'"
    if (
        re.search(
            r"V set[^.]{0,80}since (its )?retirement"
            r"|since (its )?retirement[^.]{0,80}V set",
            text,
            re.I,
        )
        and "V set 'Blue Goose'" in found
    ):
        found[found.index("V set 'Blue Goose'")] = (
            "V set 'Blue Goose' first run since retirement"
        )
    return found


def _normalise_event(data, article, ai):
    def mention_key(label):
        return label.split("'")[0].strip().lower()

    title = (
        _clean(data.get("title"), 120)
        or _clean(article.get("title"), 120)
        or "Rail event"
    )
    title = re.sub(
        r"\s*[|–—]\s*Transport for NSW.*$", "", title, flags=re.I
    ).strip()
    summary = (
        _clean(data.get("summary"), 600)
        or _clean(article.get("description"), 600)
        or _clean(article.get("text"), 320)
    )
    banner = _clean(data.get("banner"), EVENT_TEXT_LIMIT)
    if not banner:
        banner = f"{title}. {summary}"[:EVENT_TEXT_LIMIT].strip()

    # Small local models often miss the most interesting detail. If the article
    # names heritage trains, guarantee they appear in the banner and summary.
    notable = _notable_trains(article.get("text", ""))
    if notable and not all(
        mention_key(item) in banner.lower() for item in notable
    ):
        parts = [title, ", ".join(notable)]
        date_text = _clean(data.get("date_text"), 120)
        location = _clean(data.get("location"), 120)
        if date_text:
            parts.append(date_text)
        if location:
            parts.append(location)
        banner = " · ".join(parts)[:EVENT_TEXT_LIMIT].strip()

    missing = [
        item for item in notable
        if mention_key(item) not in summary.lower()
    ]
    if missing:
        summary = (
            summary.rstrip() + " Heritage trains include " + ", ".join(missing) + "."
        )[:600]

    category = _clean(data.get("category"), 20).lower()
    if category not in ("heritage", "rare", "event"):
        category = "heritage"
    if category == "event" and (
        notable
        or re.search(
            r"heritage|centenary|anniversary|vintage train|rail history",
            article.get("text", ""),
            re.I,
        )
    ):
        category = "heritage"
    return {
        "title": title,
        "banner": banner,
        "summary": summary,
        "url": article.get("url") or "",
        "category": category,
        "source": article.get("source"),
        "image_url": article.get("image_url"),
        "location": _clean(data.get("location"), 120),
        "date_text": _clean(data.get("date_text"), 120),
        "ai": ai,
    }


def _ai_summary_json(prompt):
    """Ask the local model first, then the configured cloud providers.

    Returns a ``(data, provider_name)`` pair. ``data`` is ``None`` when every
    provider failed or returned something that was not a JSON object.
    """
    providers = [
        ("local", lambda: _ollama_summary(prompt)),
        ("gemini", lambda: _gemini_summary(prompt)),
        (
            "groq",
            lambda: _openai_summary(
                "https://api.groq.com/openai/v1",
                os.getenv("GROQ_API_KEY", "").strip(),
                os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip(),
                prompt,
            ),
        ),
        (
            "openrouter",
            lambda: _openai_summary(
                "https://openrouter.ai/api/v1",
                os.getenv("OPENROUTER_API_KEY", "").strip(),
                os.getenv(
                    "OPENROUTER_MODEL",
                    "meta-llama/llama-3.3-70b-instruct:free",
                ).strip(),
                prompt,
            ),
        ),
    ]

    for name, call in providers:
        try:
            raw = call()
        except Exception as exc:
            print(f"Event summary provider {name} failed: {exc}")
            continue
        data = _json_object(raw)
        if data and (data.get("title") or data.get("summary")):
            print(f"Event summary generated with {name}")
            return data, name
    return None, None


def _pull_prompt(article):
    text = str(article.get("text") or "")[:6000]
    hint_key = article.get("fleet_hint")
    hint = FLEET_TAXONOMY.get(hint_key)
    hint_line = ""
    if hint:
        hint_line = (
            f"\nKeyword scan matched: {hint['name']} ({hint['family']}, "
            f"{hint['rarity']}-{hint['flair']}, {hint['score']}/10). "
            "Prefer this unless the post clearly names something rarer.\n"
        )
    return f"""You read posts forwarded into a Sydney rail-spotting channel and turn
them into short event notices for a live train map.

Reply with strict JSON only, no markdown:
{{"title": "...", "banner": "...", "summary": "...", "category": "heritage|rare|event", "location": "...", "date_text": "...", "fleet_key": "V|C|K|S|A|B|M|T|D|H|J|N|P|X|R|AM|3801|INDIAN_PACIFIC|HERITAGE|TRACK_INSPECTION|FREIGHT|null", "interest_score": 1, "interest_label": "standard|fine|neat|cool|awesome|legendary"}}

Fleet interest taxonomy (family, rarity-flair, score):
{_fleet_prompt_lines()}
{hint_line}
Rules:
- "title": clear event title, max 80 characters. Remove site names and "Forwarded from".
- "banner": one scrolling-banner line, max 160 characters. Start with the fleet
  or event name, then the most interesting detail, then the score like "8/10".
- "summary": two sentences, max 70 words. Include what, when and where.
- Pick exactly one fleet_key: the most interesting fleet named in the post. Use
  the taxonomy's rarity, flair and score for that fleet.
- Never name a fleet, operator or event that is not already in the post. If the
  post only mentions 3801, do not mention Indian Pacific, V set, heritage trains
  or any other fleet.
- If no fleet is recognisable, use fleet_key null and interest_score 4 with
  interest_label "neat".
- Do not invent train types, dates, locations or scores.
- Use category "heritage" for heritage trains and named steam locomotives,
  "rare" for rare fleet sightings and "event" for everything else.

Post text:
{text}
"""


def _summarise_article(article):
    if article.get("kind") == "pull":
        prompt = _pull_prompt(article)
    else:
        prompt = f"""You write short notices for a live Sydney train map.

Summarise the article below for a heritage or rare-train event. Reply with strict JSON only:
{{"title": "...", "banner": "...", "summary": "...", "category": "heritage|rare|event", "location": "...", "date_text": "..."}}

Rules:
- "title": clear event title, max 80 characters. Remove any site-name suffix.
- "banner": one scrolling-banner line, max 140 characters. Start with the event name, then the most interesting detail (named heritage/rare trains, dates, location).
- "summary": two sentences, max 70 words. Include what, when and where.
- If the article names specific trains or fleet types (for example V set, S set, steam locomotive, Red Rattler), include those names.
- "location" and "date_text": copy facts from the article, or null.
- Use only facts in the article. Do not invent train types, dates or locations.
- If it is not a heritage or rare rail event, still summarise it and use category "event".

Article title: {article.get('title', '')}
Article description: {article.get('description', '')}
Article URL: {article.get('url', '')}

Article text:
{article.get('text', '')}
"""

    data, _provider = _ai_summary_json(prompt)
    if data:
        return _normalise_event(data, article, ai=True), data

    print("Event summary fell back to page metadata")
    return _normalise_event({}, article, ai=False), {}


def _text_title(text, limit=120):
    lines = [part.strip() for part in str(text or "").splitlines() if part.strip()]
    cleaned = []
    for line in lines:
        line = re.sub(r"^(forwarded( from [^:]+)?|fwd)\s*:?\s*", "", line, flags=re.I)
        if line and not re.match(r"^https?://\S+$", line):
            cleaned.append(line)
    candidate = cleaned[0] if cleaned else " ".join(str(text or "").split())
    if len(candidate) > limit:
        candidate = candidate[:limit].rsplit(" ", 1)[0].rstrip(" ,.;:-")
    return candidate or "Rail sighting"


_STOPWORDS = {
    "about", "after", "again", "against", "along", "also", "another", "around",
    "because", "before", "being", "between", "both", "could", "doing", "down",
    "during", "each", "from", "further", "have", "having", "here", "into",
    "just", "more", "most", "much", "must", "only", "other", "over", "same",
    "should", "some", "such", "than", "that", "their", "them", "then", "there",
    "these", "they", "this", "those", "through", "under", "until", "very",
    "were", "what", "when", "where", "which", "while", "will", "with", "would",
    "your", "today", "tomorrow", "saturday", "sunday", "monday", "tuesday",
    "wednesday", "thursday", "friday", "special", "heading", "running",
}


def _title_supported(title, raw_text):
    title = _clean(title, 160)
    if not title or title.lower() in (
        "rail event", "rail sighting", "heritage event", "steam heritage run",
        "heritage run", "special train", "train sighting",
    ):
        return False
    lower = title.lower()
    for tail in (
        "heritage run", "heritage tour", "special run", "special tour",
        "rail tour", "steam run",
    ):
        if lower.endswith(tail):
            core = lower[: -len(tail)].strip(" ·-")
            if not core or re.fullmatch(r"(3801|[a-z]\s*sets?|steam|heritage)", core):
                return False
    tokens = [
        token for token in re.findall(r"[a-z0-9]+", lower)
        if len(token) >= 4 and token not in _STOPWORDS
    ]
    if not tokens:
        return True  # e.g. "C set" - short but specific
    raw_lower = str(raw_text or "").lower()
    hits = sum(1 for token in tokens if token in raw_lower)
    return hits >= max(1, len(tokens) // 2)


def _extractive_summary(text, limit=600):
    compact = " ".join(str(text or "").split())
    if not compact:
        return ""
    sentences = re.split(r"(?<=[.!?])\s+", compact)
    chosen = []
    words = 0
    for sentence in sentences:
        count = len(sentence.split())
        if chosen and (words + count > 65 or len(" ".join(chosen)) + len(sentence) > limit - 20):
            break
        chosen.append(sentence)
        words += count
    if not chosen:
        chosen = [compact[:limit]]
    return " ".join(chosen)[:limit].strip()


def _summary_supported(summary, raw_text, fleet_name):
    summary = _clean(summary, 600)
    if len(summary) < 25:
        return False
    raw_lower = str(raw_text or "").lower()
    fleet_lower = str(fleet_name or "").lower()
    for entry in FLEET_TAXONOMY.values():
        name = entry["name"].lower()
        if name in summary.lower() and name not in raw_lower and name not in fleet_lower:
            return False
    return True


def _pull_banner(fields, raw_text, score, label):
    fleet = fields.get("fleet") or ""
    title = fields.get("title") or _text_title(raw_text, 90)
    detail = _clean(fields.get("banner"), EVENT_TEXT_LIMIT)

    stripped = re.sub(r"\b\d{1,2}\s*/\s*10\b", "", detail).strip(" ·-")
    if len(stripped) < 35:
        detail = title
    if fleet and detail.lower().startswith(fleet.lower()):
        detail = detail[len(fleet):].lstrip(" ·-")
    if detail and detail[0].islower():
        detail = detail[0].upper() + detail[1:]

    parts = []
    if fleet:
        parts.append(fleet)
    rating = f"{score}/10" + (f" {label}" if label else "")
    parts.append(rating)
    if detail:
        parts.append(detail)
    banner = " · ".join(parts)
    if len(banner) > EVENT_TEXT_LIMIT:
        banner = banner[:EVENT_TEXT_LIMIT].rsplit(" ", 1)[0].rstrip(" ·-")
    return banner


def _ingest_fields(article):
    """Summarise a pull and attach deterministic fleet and interest metadata."""
    fields, ai_data = _summarise_article(article)

    raw_text = article.get("text") or ""
    fleet_key = _detect_fleet(raw_text)
    if not fleet_key:
        candidate = str(ai_data.get("fleet_key") or "").strip().upper()
        if candidate in FLEET_TAXONOMY:
            fleet_key = candidate

    score = None
    label = ""
    if fleet_key:
        rating = _fleet_fields(fleet_key)
        fields.update(rating)
        score = rating.get("interest_score")
        label = rating.get("interest_label") or ""
    else:
        try:
            score = int(ai_data.get("interest_score"))
        except (TypeError, ValueError):
            score = None
        if score is not None:
            score = max(1, min(10, score))
        label = _clean(ai_data.get("interest_label"), 20).lower()
        if not label:
            label = "neat"

    if score is None:
        score = 4
    fields["interest_score"] = score
    fields["interest_label"] = label

    if not _title_supported(fields.get("title"), raw_text):
        fields["title"] = _text_title(raw_text)

    if not _summary_supported(fields.get("summary"), raw_text, fields.get("fleet")):
        fields["summary"] = _extractive_summary(raw_text, 600)

    family = fields.get("fleet_family") or ""
    code = fields.get("fleet_code") or ""
    if family == "Misc" and code in ("INDIAN_PACIFIC", "HERITAGE"):
        category = "heritage"
    elif code == "3801" or family == "Steam":
        category = "heritage"
    elif score >= 6:
        category = "rare"
    else:
        category = fields.get("category") or "event"
    fields["category"] = category

    fields["banner"] = _pull_banner(fields, raw_text, score, label)
    fields["ai"] = bool(ai_data) or bool(fields.get("ai"))
    return fields


_MONTHS = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
    "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9, "oct": 10,
    "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}
_WEEKDAYS = (
    "monday", "tuesday", "wednesday", "thursday",
    "friday", "saturday", "sunday",
)


def _local_today():
    return datetime.now(LOCAL_TIMEZONE).date()


def _parse_date_value(value):
    """Accept ISO dates, common day/month forms and relative day names."""
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(int(value), LOCAL_TIMEZONE).date()

    raw = str(value).strip()
    text = raw.lower()
    today = _local_today()
    if text in ("today", "now", "tonight"):
        return today
    if text in ("tomorrow", "tmr", "tmrw"):
        return today + timedelta(days=1)
    if text in ("yesterday",):
        return today - timedelta(days=1)

    # Weekday names mean the next occurrence of that day (today included).
    for index, name in enumerate(_WEEKDAYS):
        if text in (name, name[:3]):
            return today + timedelta(days=(index - today.weekday()) % 7)

    for fmt in (
        "%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%Y/%m/%d", "%Y%m%d",
        "%d %b %Y", "%d %B %Y", "%b %d %Y", "%B %d %Y",
        "%d %b", "%d %B", "%b %d", "%B %d",
    ):
        try:
            parsed = datetime.strptime(raw, fmt)
            if "%Y" not in fmt and "%y" not in fmt:
                parsed = parsed.replace(year=today.year)
            return parsed.date()
        except ValueError:
            continue

    # "Saturday 19 Dec", "19th of December 2026", etc.
    day_match = re.search(r"(\d{1,2})(?:st|nd|rd|th)?", text)
    if day_match:
        day = int(day_match.group(1))
        month = None
        for word in re.findall(r"[a-z]+", text):
            if word in _MONTHS:
                month = _MONTHS[word]
                break
        if month:
            year_match = re.search(r"\b(20\d{2})\b", text)
            year = int(year_match.group(1)) if year_match else today.year
            try:
                candidate = datetime(year, month, day).date()
                if "%Y" not in text and candidate < today - timedelta(days=180):
                    candidate = datetime(year + 1, month, day).date()
                return candidate
            except ValueError:
                return None
    return None


def _parse_time_value(value):
    """Parse '14:30', '2:30pm', '1430' or '3pm' into (hour, minute)."""
    if value in (None, ""):
        return None
    text = str(value).strip().lower().replace(".", "")
    if re.fullmatch(r"\d{3,4}", text):
        text = f"{int(text[:-2]):02d}:{text[-2:]}"
    match = re.fullmatch(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", text)
    if not match:
        return None
    hour = int(match.group(1))
    minute = int(match.group(2) or 0)
    suffix = match.group(3)
    if suffix == "pm" and hour < 12:
        hour += 12
    elif suffix == "am" and hour == 12:
        hour = 0
    if 0 <= hour <= 23 and 0 <= minute <= 59:
        return hour, minute
    return None


def _parse_duration_minutes(value):
    """Parse '45', '45m', '1h30', '1:30' or '2 hours' into minutes."""
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        return max(0, int(round(value)))

    text = str(value).strip().lower()
    if not text:
        return None
    if re.fullmatch(r"\d{1,2}:\d{2}", text):
        hours, minutes = text.split(":")
        return int(hours) * 60 + int(minutes)
    if text.isdigit():
        return int(text)

    # "1h30", "1h 30m", "2hr15"
    combined = re.fullmatch(
        r"(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(\d+)?\s*(?:m|ins?|inutes?)?",
        text,
    )
    if combined:
        return max(
            0,
            int(round(float(combined.group(1)) * 60)) + int(combined.group(2) or 0),
        )

    hours = 0
    minutes = 0
    hour_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b", text)
    minute_match = re.search(r"(\d+)\s*(?:m|min|mins|minute|minutes)\b", text)
    if hour_match:
        hours = float(hour_match.group(1))
    if minute_match:
        minutes = int(minute_match.group(1))
    if hour_match or minute_match:
        return max(0, int(round(hours * 60)) + minutes)

    numbers = re.findall(r"\d+", text)
    if numbers:
        return int(numbers[0])
    return None


def _parse_epoch(value):
    if value in (None, ""):
        return None
    try:
        return int(float(value))
    except (TypeError, ValueError):
        pass
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=LOCAL_TIMEZONE)
        return int(parsed.timestamp())
    except (TypeError, ValueError):
        return None


def _compose_epoch(day, hour, minute):
    return int(
        datetime(
            day.year, day.month, day.day, hour, minute, tzinfo=LOCAL_TIMEZONE
        ).timestamp()
    )


def _format_run_date(epoch):
    if not epoch:
        return ""
    return datetime.fromtimestamp(int(epoch), LOCAL_TIMEZONE).strftime("%a %d %b %Y")


def _format_run_time(epoch):
    if not epoch:
        return ""
    return datetime.fromtimestamp(int(epoch), LOCAL_TIMEZONE).strftime("%H:%M")


def _apply_run_details(event, payload, changed_by="admin", reason=None):
    """Merge date/start/duration/end/rating fields into a run.

    Missing values are inferred in the order a person expects: date + start
    gives an absolute time; duration or end fills the other side; a date-only
    edit keeps the time of day. Returns the refreshed event or raises
    ``ValueError`` when nothing usable was supplied.
    """
    if not event:
        raise ValueError("Unknown run.")

    payload = payload or {}
    date_value = payload.get("date")
    if date_value in (None, ""):
        date_value = payload.get("date_text")
    start_value = (
        payload.get("start_time")
        if payload.get("start_time") not in (None, "")
        else payload.get("start")
    )
    end_value = (
        payload.get("end_time")
        if payload.get("end_time") not in (None, "")
        else payload.get("end")
    )
    duration_value = (
        payload.get("duration")
        if payload.get("duration") not in (None, "")
        else payload.get("duration_minutes")
    )

    day = _parse_date_value(date_value)
    start = _parse_time_value(start_value)
    end = _parse_time_value(end_value)
    duration = _parse_duration_minutes(duration_value)

    base_start = _parse_epoch(event.get("starts_at"))
    base_end = _parse_epoch(event.get("ends_at"))
    before = {
        key: event.get(key)
        for key in (
            "date_text", "time_text", "starts_at", "ends_at",
            "duration_minutes", "rating", "rating_source", "run_state",
            "cancelled_reason", "title", "summary",
        )
    }

    existing_day = (
        datetime.fromtimestamp(base_start, LOCAL_TIMEZONE).date()
        if base_start else None
    )
    target_day = day or existing_day or _local_today()
    updates = {}

    if day is not None:
        updates["date_text"] = _format_run_date(
            _compose_epoch(day, 0, 0) + 12 * 3600
        )

    new_start = base_start
    if start is not None:
        new_start = _compose_epoch(target_day, start[0], start[1])
        updates["starts_at"] = new_start
        updates["time_text"] = f"{start[0]:02d}:{start[1]:02d}"
    elif day is not None and base_start:
        old = datetime.fromtimestamp(base_start, LOCAL_TIMEZONE)
        new_start = _compose_epoch(day, old.hour, old.minute)
        updates["starts_at"] = new_start

    if end is not None and new_start is not None:
        end_epoch = _compose_epoch(target_day, end[0], end[1])
        if end_epoch <= new_start:
            end_epoch += 86400
        updates["ends_at"] = end_epoch
        updates["duration_minutes"] = max(0, int(round((end_epoch - new_start) / 60)))
    elif duration is not None and new_start is not None:
        updates["ends_at"] = new_start + duration * 60
        updates["duration_minutes"] = duration
    elif new_start is not None and base_end:
        # Keep the old length when only the date or start changed.
        span = max(0, base_end - base_start) if base_start else 0
        if span:
            updates["ends_at"] = new_start + span
            updates["duration_minutes"] = max(0, int(round(span / 60)))
    elif new_start is not None and not base_end:
        default = duration if duration is not None else 60
        updates["ends_at"] = new_start + default * 60
        updates["duration_minutes"] = default

    rating_value = payload.get("rating")
    if rating_value not in (None, ""):
        text = str(rating_value).strip().lower()
        if text in ("auto", "self", "ai", "fleet"):
            base_rating = event.get("interest_score")
            updates["rating"] = int(base_rating) if base_rating else None
            updates["rating_source"] = "auto" if base_rating else None
        else:
            try:
                score = int(float(text))
            except (TypeError, ValueError):
                score = None
            if score is not None:
                updates["rating"] = max(1, min(10, score))
                updates["rating_source"] = "manual"

    state = str(payload.get("run_state") or "").strip().lower()
    if state in ("scheduled", "running", "completed", "cancelled"):
        updates["run_state"] = state
        if state == "cancelled":
            updates["cancelled_reason"] = (
                _clean(payload.get("cancelled_reason") or reason, 600) or None
            )

    if not updates:
        raise ValueError("No run details were supplied.")

    updated = _update_event(event["id"], updates)
    after = {key: updated.get(key) for key in before}
    _record_event_change(
        event["id"], "details", changed_by, reason,
        {"before": before, "after": after},
    )
    return updated


def _public_event(event):
    """Trim an event row to the fields the public pages need."""
    keys = (
        "id", "title", "banner", "summary", "url", "category", "source",
        "image_url", "location", "date_text", "published_at", "starts_at",
        "ends_at", "fleet", "fleet_code", "fleet_family", "fleet_rarity",
        "interest_score", "interest_label", "vehicle_ref", "source_kind",
        "run_state", "duration_minutes", "rating", "rating_source",
        "time_text", "cancelled_reason", "phase", "active",
        "rating_effective", "rating_source_effective", "status", "ai",
        "created_at",
    )
    return {key: event.get(key) for key in keys}


def _run_admin_allowed():
    """True for a logged-in browser session or the loopback bot token."""
    if session.get("admin") is True:
        return True
    if not EVENTS_ADMIN_TOKEN:
        return False
    if (request.remote_addr or "") not in ("127.0.0.1", "::1"):
        return False
    supplied = request.headers.get("X-Admin-Token", "").strip()
    if not supplied:
        auth = request.headers.get("Authorization", "")
        if auth.lower().startswith("bearer "):
            supplied = auth[7:].strip()
    return bool(supplied) and secrets.compare_digest(supplied, EVENTS_ADMIN_TOKEN)


def _run_admin_required():
    if _run_admin_allowed():
        return None
    return jsonify({
        "status": "unauthorised",
        "message": "Sign in to manage runs.",
    }), 401


def _admin_required():
    if not EVENTS_ADMIN_TOKEN:
        return jsonify({
            "status": "unavailable",
            "message": "Event admin is not configured. Set EVENTS_ADMIN_TOKEN in .env.",
        }), 503
    # Bot routes are for the Telegram and Discord bots running on this host.
    proxy_headers = ("X-Forwarded-For", "X-Real-IP", "Forwarded")
    if any(request.headers.get(name, "").strip() for name in proxy_headers):
        return jsonify({
            "status": "forbidden",
            "message": "Event admin is only available from the server.",
        }), 403
    if (request.remote_addr or "") not in ("127.0.0.1", "::1"):
        return jsonify({
            "status": "forbidden",
            "message": "Event admin is only available from the server.",
        }), 403
    supplied = request.headers.get("X-Admin-Token", "").strip()
    if not supplied:
        auth = request.headers.get("Authorization", "")
        if auth.lower().startswith("bearer "):
            supplied = auth[7:].strip()
    if not secrets.compare_digest(supplied, EVENTS_ADMIN_TOKEN):
        return jsonify({
            "status": "unauthorised",
            "message": "A valid admin token is required.",
        }), 401
    return None


_admin_login_hits = {}
_admin_login_lock = threading.Lock()


def _admin_login_allowed(ip):
    now = time.time()
    with _admin_login_lock:
        hits = [
            stamp for stamp in _admin_login_hits.get(ip, [])
            if now - stamp < 300
        ]
        if len(hits) >= 10:
            _admin_login_hits[ip] = hits
            return False
        hits.append(now)
        _admin_login_hits[ip] = hits
        return True


_key_test_hits = {}
_key_test_lock = threading.Lock()


def _key_test_allowed(ip):
    now = time.time()
    with _key_test_lock:
        hits = [
            stamp for stamp in _key_test_hits.get(ip, [])
            if now - stamp < KEY_TEST_WINDOW
        ]
        if len(hits) >= KEY_TEST_MAX:
            _key_test_hits[ip] = hits
            return False
        hits.append(now)
        _key_test_hits[ip] = hits
        return True


_ai_test_hits = {}
_ai_test_lock = threading.Lock()


def _ai_test_allowed(ip):
    now = time.time()
    with _ai_test_lock:
        hits = [
            stamp for stamp in _ai_test_hits.get(ip, [])
            if now - stamp < AI_TEST_WINDOW
        ]
        if len(hits) >= AI_TEST_MAX:
            _ai_test_hits[ip] = hits
            return False
        hits.append(now)
        _ai_test_hits[ip] = hits
        return True


_vehicle_refresh_hits = {}
_vehicle_refresh_lock = threading.Lock()
VEHICLE_REFRESH_WINDOW = 20
VEHICLE_REFRESH_MAX = 3


def _vehicle_refresh_allowed(ip):
    now = time.time()
    with _vehicle_refresh_lock:
        hits = [
            stamp for stamp in _vehicle_refresh_hits.get(ip, [])
            if now - stamp < VEHICLE_REFRESH_WINDOW
        ]
        if len(hits) >= VEHICLE_REFRESH_MAX:
            _vehicle_refresh_hits[ip] = hits
            return False
        hits.append(now)
        _vehicle_refresh_hits[ip] = hits
        return True


_ai_ask_hits = {}
_ai_ask_lock = threading.Lock()


def _ai_ask_allowed(ip):
    now = time.time()
    with _ai_ask_lock:
        hits = [
            stamp for stamp in _ai_ask_hits.get(ip, [])
            if now - stamp < AI_ASK_WINDOW
        ]
        if len(hits) >= AI_ASK_MAX:
            _ai_ask_hits[ip] = hits
            return False
        hits.append(now)
        _ai_ask_hits[ip] = hits
        return True


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.before_request
def _count_page_view():
    if request.method == "GET" and request.path in (
        "/", "/index.html", "/timetable", "/events"
    ):
        try:
            record_visit()
        except Exception as exc:
            print(f"Visit analytics unavailable: {exc}")


@app.get("/")
def index():
    return send_from_directory("static", "index.html")


@app.get("/settings")
def settings_page():
    return send_from_directory("static", "settings.html")


@app.get("/timetable")
def timetable_page():
    return send_from_directory("static", "timetable.html")


@app.get("/events")
def events_page():
    return send_from_directory("static", "events.html")


@app.get("/api/vehicles")
def vehicles():
    force = str(request.args.get("refresh") or "").lower() in ("1", "true", "yes")
    if force and not _vehicle_refresh_allowed(request.remote_addr or "unknown"):
        return jsonify({
            "status": "error",
            "message": "Please wait 20 seconds before refreshing again.",
        }), 429
    data = get_vehicle_data(force=force)
    return jsonify({**data, "refresh_seconds": REFRESH_SECONDS})


@app.get("/api/infrastructure")
def infrastructure():
    """Maintenance-centre polygons and level crossings from OSM/TfNSW."""
    try:
        mtime = INFRASTRUCTURE_FILE.stat().st_mtime
    except OSError:
        return jsonify({
            "status": "unavailable",
            "message": "Infrastructure data is not available.",
        }), 503

    with _infrastructure_lock:
        if _infrastructure_cache["mtime"] != mtime or _infrastructure_cache["body"] is None:
            try:
                body = INFRASTRUCTURE_FILE.read_bytes()
                json.loads(body)
            except (OSError, ValueError) as exc:
                print(f"Infrastructure data unavailable: {exc}")
                return jsonify({
                    "status": "error",
                    "message": "Infrastructure data could not be read.",
                }), 503
            _infrastructure_cache["mtime"] = mtime
            _infrastructure_cache["body"] = body
        body = _infrastructure_cache["body"]

    response = app.response_class(body, mimetype="application/json")
    response.headers["Cache-Control"] = "public, max-age=3600"
    return response


@app.get("/api/map/lines")
def map_lines():
    """Simplified live-track route geometry grouped by line and operator."""
    ensure_static_loaded_async()
    if not route_lookup:
        return jsonify({
            "status": "loading",
            "message": "Route geometry is still loading. Try again in a moment.",
        }), 503

    now = time.time()
    with _map_lines_lock:
        if (
            _map_lines_cache["body"] is None
            or now - _map_lines_cache["loaded_at"] > 3600
        ):
            try:
                payload = _build_map_lines_payload()
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            except Exception as exc:
                print(f"Map route geometry unavailable: {exc}")
                return jsonify({
                    "status": "error",
                    "message": "Route geometry could not be built.",
                }), 503
            _map_lines_cache["loaded_at"] = now
            _map_lines_cache["body"] = body
        body = _map_lines_cache["body"]

    response = app.response_class(body, mimetype="application/json")
    response.headers["Cache-Control"] = "public, max-age=1800"
    return response


@app.get("/api/journey")
def journey():
    """Route geometry and endpoints for a tracked trip."""
    ensure_static_loaded_async()

    trip_id = str(request.args.get("trip_id") or "").strip()[:200]
    if not trip_id:
        return jsonify({"status": "bad_request", "message": "trip_id is required."}), 400

    trip_info = trip_lookup.get(trip_id)
    if not trip_info:
        if not trip_lookup:
            return jsonify({
                "status": "loading",
                "message": static_error or "Timetable data is still loading.",
            }), 503
        return jsonify({
            "status": "not_found",
            "message": "That trip is not in the current timetable.",
        }), 404

    route_id = trip_info.get("route_id")
    route_info = route_lookup.get(route_id, {})
    agency_id = route_info.get("agency_id")
    origin, final_destination = _trip_endpoints(trip_id)
    shape_id = trip_info.get("shape_id")
    origin_point, destination_point = _trip_endpoint_points(trip_id)
    points = _shape_slice(shape_id, origin_point, destination_point)
    geometry = "shape" if points else "stops"
    if not points:
        points = _trip_stop_points(trip_id)

    response = jsonify({
        "status": "ok",
        "trip_id": trip_id,
        "shape_id": shape_id,
        "geometry": geometry,
        "route_id": route_id,
        "route_name": (
            route_info.get("route_short_name")
            or route_info.get("route_long_name")
            or route_id
        ),
        "route_long_name": route_info.get("route_long_name"),
        "route_color": _hex_colour(route_info.get("route_color")),
        "agency_name": agency_lookup.get(agency_id) or agency_id,
        "origin": origin,
        "destination": final_destination or trip_info.get("trip_headsign"),
        "headsign": trip_info.get("trip_headsign"),
        "points": points,
    })
    response.headers["Cache-Control"] = "public, max-age=3600"
    return response


@app.get("/api/status")
def status():
    data = get_vehicle_data()
    return jsonify({
        "status": data["status"],
        "message": data["message"],
        "updated_at": data["updated_at"],
        "feed_configured": bool(FEED_URL),
        "stations_loaded": bool(station_lookup),
        "version": APP_VERSION,
        "refresh_seconds": REFRESH_SECONDS
    })


@app.get("/api/stats")
def stats():
    data = analytics_stats()
    data["version"] = APP_VERSION
    data["name"] = "OpenRailsNSW"
    response = jsonify(data)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/stats/badge")
def stats_badge():
    data = analytics_stats()
    metric = request.args.get("metric", "visitors")

    if metric == "views":
        label, value = "website views", data["views"]
    elif metric == "today":
        label, value = "visitors today", data["today_visitors"]
    else:
        label, value = "website visitors", data["visitors"]

    response = jsonify({
        "schemaVersion": 1,
        "label": label,
        "message": f"{value:,}",
        "color": "2ea44f" if value else "9e9e9e",
        "cacheSeconds": 300,
    })
    response.headers["Cache-Control"] = "public, max-age=300"
    return response


@app.post("/api/admin/login")
def admin_login():
    if not EVENTS_ADMIN_TOKEN:
        return jsonify({
            "status": "unavailable",
            "message": "Admin sign-in is not configured.",
        }), 503
    ip = _client_ip()
    if not _admin_login_allowed(ip):
        return jsonify({
            "status": "rate_limited",
            "message": "Too many sign-in attempts. Try again in a few minutes.",
        }), 429
    payload = request.get_json(silent=True) or {}
    token = str(payload.get("token") or "").strip()
    if not token or not secrets.compare_digest(token, EVENTS_ADMIN_TOKEN):
        return jsonify({
            "status": "unauthorised",
            "message": "That admin token is not valid.",
        }), 401
    session.permanent = True
    session["admin"] = True
    session["admin_at"] = int(time.time())
    return jsonify({"ok": True, "admin": True})


@app.post("/api/admin/logout")
def admin_logout():
    session.clear()
    return jsonify({"ok": True, "admin": False})


@app.get("/api/admin/session")
def admin_session():
    response = jsonify({
        "admin": bool(session.get("admin")),
        "configured": bool(EVENTS_ADMIN_TOKEN),
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/timetable")
def timetable():
    """Scheduled trips for a local date, with TripLists-style filters."""
    ensure_static_loaded_async()
    day = _parse_date_value(request.args.get("date")) or _local_today()

    if not trip_lookup or not trip_schedules or (not calendar_lookup and not calendar_exceptions):
        return jsonify({
            "status": "loading",
            "message": static_error or "Timetable data is still loading.",
            "date": day.isoformat(),
        }), 503

    runs = _timetable_for_date(day)
    now = int(time.time())
    q = _clean(request.args.get("q"), 80).lower()
    run_query = _clean(request.args.get("run"), 16).lower()
    fleet = _clean(request.args.get("fleet") or request.args.get("set"), 8).upper()
    route_id = _clean(request.args.get("route"), 100)
    line_group = _clean(request.args.get("line"), 24).upper()
    station_id = _clean(request.args.get("station"), 40)
    stopping_only = str(request.args.get("stopping") or "").lower() in ("1", "true", "yes")
    raw_cars = _clean(request.args.get("cars"), 4)
    cars = int(raw_cars) if raw_cars.isdigit() else None
    notable_only = str(request.args.get("notable") or "").lower() in ("1", "true", "yes")

    from_value = _parse_time_value(request.args.get("from"))
    to_value = _parse_time_value(request.args.get("to"))
    if str(request.args.get("now") or "").lower() in ("1", "true", "yes") and day == _local_today():
        local_now = datetime.now(LOCAL_TIMEZONE)
        now_seconds = local_now.hour * 3600 + local_now.minute * 60
        if from_value is None or (
            from_value[0] * 3600 + from_value[1] * 60 < now_seconds
        ):
            from_value = (local_now.hour, local_now.minute)
    from_seconds = (
        from_value[0] * 3600 + from_value[1] * 60 if from_value else None
    )
    to_seconds = to_value[0] * 3600 + to_value[1] * 60 if to_value else None

    filtered = []
    for run in runs:
        local = datetime.fromtimestamp(run["departure"], LOCAL_TIMEZONE)
        seconds = local.hour * 3600 + local.minute * 60
        if from_seconds is not None and seconds < from_seconds:
            continue
        if to_seconds is not None and seconds > to_seconds:
            continue
        if fleet and (run.get("fleet_code") or "") != fleet:
            continue
        if route_id and run.get("route_id") != route_id:
            continue
        if line_group and _line_group(
            run.get("route_id"), run.get("route_name")
        ).upper() != line_group:
            continue
        if cars is not None and run.get("carriages") != cars:
            continue
        if run_query:
            run_number = str(run.get("run_number") or "").lower()
            if not run_number.startswith(run_query):
                continue
        if station_id:
            schedule = trip_schedules.get(run["trip_id"])
            if not schedule or not _schedule_serves_station(
                schedule, station_id, stopping_only
            ):
                continue
        if notable_only and not run.get("notable"):
            continue
        if q:
            haystack = " ".join(str(run.get(key) or "") for key in (
                "trip_id", "run_number", "route_id", "route_name",
                "route_long_name", "origin", "destination", "headsign",
                "fleet", "set_name", "fleet_code", "carriages",
                "service_type",
            )).lower()
            if q not in haystack:
                continue
        filtered.append(run)

    try:
        offset = max(0, int(request.args.get("offset") or 0))
    except (TypeError, ValueError):
        offset = 0
    try:
        limit = max(1, min(600, int(request.args.get("limit") or 250)))
    except (TypeError, ValueError):
        limit = 250

    line_options = []
    seen_lines = set()
    for run in runs:
        key = run.get("route_id") or ""
        if key in seen_lines:
            continue
        seen_lines.add(key)
        line_options.append({
            "route_id": key,
            "name": run.get("route_name") or key,
            "color": run.get("route_color"),
        })
    line_options.sort(key=lambda item: str(item["name"]).lower())

    group_map = {}
    for run in runs:
        group_id = _line_group(run.get("route_id"), run.get("route_name"))
        entry = group_map.get(group_id)
        if entry is None:
            entry = {
                "id": group_id,
                "name": _line_group_name(group_id, run.get("route_name")),
                "color": run.get("route_color"),
                "count": 0,
            }
            group_map[group_id] = entry
        entry["count"] += 1
    group_order = {key: index for index, key in enumerate(LINE_GROUP_ORDER)}
    line_group_options = sorted(
        group_map.values(),
        key=lambda item: (
            group_order.get(item["id"], 999),
            str(item["name"]).lower(),
        ),
    )

    fleet_counts = {}
    for run in runs:
        code = run.get("fleet_code") or ""
        if code:
            fleet_counts[code] = fleet_counts.get(code, 0) + 1
    fleet_options = []
    seen_fleets = set()
    for run in runs:
        code = run.get("fleet_code") or ""
        if not code or code in seen_fleets:
            continue
        seen_fleets.add(code)
        fleet_options.append({
            "code": code,
            "name": run.get("fleet") or code,
            "count": fleet_counts.get(code, 0),
        })
    fleet_options.sort(key=lambda item: item["name"].lower())

    carriage_options = sorted({
        int(run["carriages"]) for run in runs
        if isinstance(run.get("carriages"), int) and run["carriages"] > 0
    })

    response = jsonify({
        "status": "ok",
        "date": day.isoformat(),
        "today": _local_today().isoformat(),
        "server_time": now,
        "day_total": len(runs),
        "total": len(filtered),
        "offset": offset,
        "limit": limit,
        "items": filtered[offset:offset + limit],
        "lines": line_options,
        "line_groups": line_group_options,
        "fleets": fleet_options,
        "carriages": carriage_options,
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/timetable/trip/<path:trip_id>")
def timetable_trip(trip_id):
    """Full calling pattern for one scheduled trip, with platform and dwell."""
    ensure_static_loaded_async()
    day = _parse_date_value(request.args.get("date")) or _local_today()
    if not trip_lookup or not trip_schedules or (not calendar_lookup and not calendar_exceptions):
        return jsonify({
            "status": "loading",
            "message": static_error or "Timetable data is still loading.",
        }), 503

    schedule = trip_schedules.get(trip_id)
    if not trip_lookup.get(trip_id) or not schedule:
        return jsonify({
            "status": "not_found",
            "message": "Unknown trip.",
        }), 404

    midnight = int(
        datetime.combine(day, datetime.min.time(), tzinfo=LOCAL_TIMEZONE).timestamp()
    )
    service_id = (trip_lookup.get(trip_id) or {}).get("service_id") or ""
    run = _run_summary(trip_id, service_id, schedule, midnight)
    if run is None:
        return jsonify({
            "status": "not_found",
            "message": "This trip has no scheduled times.",
        }), 404

    stop_ids, arrivals, departures, flags = _schedule_parts(schedule)
    calling_points = []
    stop_count = 0
    passing_count = 0
    for index, stop_id in enumerate(stop_ids):
        station_id = stop_to_station.get(stop_id)
        station = station_lookup.get(station_id) if station_id else None
        stop_info = stop_lookup.get(stop_id) or {}
        name = get_clean_stop_name(stop_id, stop_info)
        if station:
            name = station["name"]
        arrival = arrivals[index] if index < len(arrivals) else -1
        departure = departures[index] if index < len(departures) else -1
        flag = flags[index] if index < len(flags) else 0
        if flag == 3:
            stop_type = "pass"
            passing_count += 1
        elif flag == 2:
            stop_type = "pickup"
            stop_count += 1
        elif flag == 1:
            stop_type = "dropoff"
            stop_count += 1
        else:
            stop_type = "stop"
            stop_count += 1
        dwell_seconds = (
            max(0, departure - arrival)
            if arrival >= 0 and departure >= 0
            else 0
        )
        calling_points.append({
            "sequence": index + 1,
            "station_id": station_id,
            "name": _station_display_name(name) or name or stop_id,
            "platform": platform_labels.get(stop_id),
            "arrival": midnight + arrival if arrival >= 0 else None,
            "departure": midnight + departure if departure >= 0 else None,
            "dwell_seconds": dwell_seconds,
            "stop_type": stop_type,
            "is_stop": stop_type != "pass",
        })

    response = jsonify({
        "status": "ok",
        "date": day.isoformat(),
        "server_time": int(time.time()),
        "trip": run,
        "calling_points": calling_points,
        "stop_count": stop_count,
        "passing_count": passing_count,
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/runs")
def runs_list():
    """Active runs for the events page, or a filtered run history."""
    state = str(request.args.get("state") or "active").strip().lower()
    try:
        limit = max(1, min(500, int(request.args.get("limit") or 200)))
    except (TypeError, ValueError):
        limit = 200

    if state == "all":
        events = _list_events(limit=limit)
    else:
        events = _list_events("published", limit=limit)

    now = int(time.time())
    selected = []
    for event in events:
        phase = event.get("phase")
        run_state = (event.get("run_state") or "scheduled").lower()
        if state == "active":
            if not event.get("active"):
                continue
        elif state == "past":
            if run_state not in ("completed",) and phase != "past":
                continue
        elif state == "cancelled":
            if run_state != "cancelled":
                continue
        selected.append(event)

    selected.sort(key=lambda item: (
        item.get("starts_at") is None,
        item.get("starts_at") or 0,
        -int(item.get("id") or 0),
    ))

    response = jsonify({
        "runs": [_public_event(event) for event in selected],
        "count": len(selected),
        "state": state,
        "server_time": now,
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/runs/<int:event_id>")
def run_detail(event_id):
    event = _get_event(event_id)
    if not event:
        return jsonify({
            "status": "not_found",
            "message": "Unknown run.",
        }), 404
    if event.get("status") != "published" and not _run_admin_allowed():
        return jsonify({
            "status": "not_found",
            "message": "Unknown run.",
        }), 404
    return jsonify({
        "run": event,
        "history": _event_history(event_id),
    })


def _run_actor():
    return "website" if session.get("admin") else "bot"


@app.post("/api/runs/<int:event_id>/details")
def run_details(event_id):
    denied = _run_admin_required()
    if denied:
        return denied
    event = _get_event(event_id)
    if not event:
        return jsonify({"status": "not_found", "message": "Unknown run."}), 404

    payload = request.get_json(silent=True) or {}
    reason = _clean(payload.get("reason"), 600) or None
    try:
        updated = _apply_run_details(
            event, payload, changed_by=_run_actor(), reason=reason
        )
    except ValueError as exc:
        return jsonify({"status": "error", "message": str(exc)}), 400
    return jsonify({"run": updated})


@app.post("/api/events/<int:event_id>/details")
def event_run_details(event_id):
    """Alias used by the Discord bot when a post is first pulled."""
    return run_details(event_id)


@app.patch("/api/runs/<int:event_id>")
def run_update(event_id):
    denied = _run_admin_required()
    if denied:
        return denied
    event = _get_event(event_id)
    if not event:
        return jsonify({"status": "not_found", "message": "Unknown run."}), 404

    payload = request.get_json(silent=True) or {}
    reason = _clean(payload.get("reason"), 600)
    if not reason:
        return jsonify({
            "status": "error",
            "message": "Add a short reason for the change.",
        }), 400

    updates = {}
    for field, limit in (
        ("title", 120), ("summary", 600), ("banner", EVENT_TEXT_LIMIT),
        ("location", 120), ("category", 20),
    ):
        if field in payload:
            value = _clean(payload.get(field), limit)
            if field in ("title", "banner", "summary") and not value:
                continue
            updates[field] = value
    if "category" in updates and updates["category"] not in ("heritage", "rare", "event"):
        updates["category"] = "event"

    detail_keys = {
        "date", "date_text", "start", "start_time", "duration",
        "duration_minutes", "end", "end_time", "rating", "run_state",
    }
    detail_payload = {key: payload[key] for key in detail_keys if key in payload}

    if not updates and not detail_payload:
        return jsonify({
            "status": "error",
            "message": "No editable fields were supplied.",
        }), 400

    if detail_payload:
        try:
            event = _apply_run_details(
                event, detail_payload, changed_by=_run_actor(), reason=reason
            )
        except ValueError as exc:
            return jsonify({"status": "error", "message": str(exc)}), 400

    if updates:
        before = {key: event.get(key) for key in updates}
        event = _update_event(event_id, updates)
        _record_event_change(
            event_id, "edit", _run_actor(), reason,
            {"before": before, "after": {key: event.get(key) for key in updates}},
        )

    return jsonify({"run": event})


@app.post("/api/runs/<int:event_id>/cancel")
def run_cancel(event_id):
    denied = _run_admin_required()
    if denied:
        return denied
    event = _get_event(event_id)
    if not event:
        return jsonify({"status": "not_found", "message": "Unknown run."}), 404

    payload = request.get_json(silent=True) or {}
    reason = _clean(payload.get("reason"), 600)
    if not reason:
        return jsonify({
            "status": "error",
            "message": "Add a reason so people know why it was cancelled.",
        }), 400

    updated = _update_event(event_id, {
        "run_state": "cancelled",
        "cancelled_reason": reason,
    })
    _record_event_change(
        event_id, "cancel", _run_actor(), reason,
        {"before": {"run_state": event.get("run_state")}, "after": {"run_state": "cancelled"}},
    )
    return jsonify({"run": updated})


@app.post("/api/runs/<int:event_id>/end")
def run_end(event_id):
    denied = _run_admin_required()
    if denied:
        return denied
    event = _get_event(event_id)
    if not event:
        return jsonify({"status": "not_found", "message": "Unknown run."}), 404

    payload = request.get_json(silent=True) or {}
    reason = _clean(payload.get("reason"), 600) or "Run ended"
    now = int(time.time())
    start = _parse_epoch(event.get("starts_at"))
    end = _parse_epoch(event.get("ends_at"))

    end_value = payload.get("end_time") or payload.get("end")
    if end_value not in (None, ""):
        parsed_end = _parse_time_value(end_value)
        if not parsed_end:
            return jsonify({
                "status": "error",
                "message": "Use a valid end time such as 14:30.",
            }), 400
        day = (
            datetime.fromtimestamp(start, LOCAL_TIMEZONE).date()
            if start else _local_today()
        )
        end = _compose_epoch(day, parsed_end[0], parsed_end[1])
        if start and end <= start:
            end += 86400
    else:
        end = now

    updates = {"run_state": "completed", "ends_at": end}
    if start:
        if end > start:
            updates["duration_minutes"] = max(0, int(round((end - start) / 60)))
        elif event.get("duration_minutes") is not None:
            updates["duration_minutes"] = int(event["duration_minutes"])
        else:
            updates["duration_minutes"] = 0
    updated = _update_event(event_id, updates)
    _record_event_change(
        event_id, "end", _run_actor(), reason,
        {"before": {"run_state": event.get("run_state"), "ends_at": event.get("ends_at")},
         "after": {"run_state": "completed", "ends_at": end}},
    )
    return jsonify({"run": updated})


@app.post("/api/runs/<int:event_id>/reactivate")
def run_reactivate(event_id):
    denied = _run_admin_required()
    if denied:
        return denied
    event = _get_event(event_id)
    if not event:
        return jsonify({"status": "not_found", "message": "Unknown run."}), 404

    payload = request.get_json(silent=True) or {}
    reason = _clean(payload.get("reason"), 600) or "Run reactivated"
    now = int(time.time())
    updates = {"run_state": "scheduled", "cancelled_reason": None}
    end = _parse_epoch(event.get("ends_at"))
    if end is not None and end <= now:
        updates["ends_at"] = None
        updates["duration_minutes"] = None
    updated = _update_event(event_id, updates)
    _record_event_change(
        event_id, "reactivate", _run_actor(), reason,
        {"before": {"run_state": event.get("run_state")}, "after": {"run_state": "scheduled"}},
    )
    return jsonify({"run": updated})


@app.delete("/api/runs/<int:event_id>")
def run_delete(event_id):
    denied = _run_admin_required()
    if denied:
        return denied
    if not _delete_event(event_id):
        return jsonify({"status": "not_found", "message": "Unknown run."}), 404
    return jsonify({"status": "deleted", "id": event_id})


@app.get("/api/events")
def events():
    now = int(time.time())
    items = [
        event for event in _list_events("published", limit=50)
        if not event.get("ends_at") or event["ends_at"] >= now - 3600
    ]
    try:
        shown_limit = max(1, min(50, int(request.args.get("limit") or 10)))
    except (TypeError, ValueError):
        shown_limit = 10
    public = [_public_event(event) for event in items[:shown_limit]]
    response = jsonify({
        "events": public,
        "count": len(items),
        "shown": len(public),
        "server_time": now,
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/events/admin")
def events_admin():
    denied = _admin_required()
    if denied:
        return denied
    items = _list_events(limit=100)
    response = jsonify({"events": items, "count": len(items)})
    response.headers["Cache-Control"] = "no-store"
    return response


@app.post("/api/events/draft")
def event_draft():
    denied = _admin_required()
    if denied:
        return denied

    payload = request.get_json(silent=True) or {}
    url = str(payload.get("url") or "").strip()
    if not url:
        return jsonify({
            "status": "error",
            "message": "A link is required.",
        }), 400

    try:
        article = _fetch_article(url)
        fields, _ai_data = _summarise_article(article)
    except ValueError as exc:
        return jsonify({"status": "error", "message": str(exc)}), 400
    except Exception as exc:
        print(f"Event draft failed: {exc}")
        return jsonify({
            "status": "error",
            "message": "Could not summarise that link.",
        }), 502

    event = _create_event(fields, status="draft", created_by="admin")
    return jsonify({"event": event}), 201


@app.post("/api/events/ingest")
def event_ingest():
    """Publish a pulled post (Discord, Facebook text, manual paste).

    The Discord bot posts forwarded messages and pasted text here. The endpoint
    uses the same local-first AI chain as article drafts, then attaches a
    deterministic fleet rating so scores stay stable across model versions.
    """
    denied = _admin_required()
    if denied:
        return denied

    payload = request.get_json(silent=True) or {}
    text = str(payload.get("text") or "").strip()[:8000]
    title_hint = _clean(payload.get("title"), 160)
    if not text and not title_hint:
        return jsonify({
            "status": "error",
            "message": "text or title is required.",
        }), 400

    external_id = _clean(payload.get("external_id"), 200) or None
    if external_id:
        existing = _event_by_external(external_id)
        if existing:
            return jsonify({
                "event": existing,
                "duplicate": True,
                "reason": "external_id",
            }), 200

    content_hash = _content_hash(text or title_hint)
    existing = _recent_event_by_hash(content_hash)
    if existing:
        return jsonify({
            "event": existing,
            "duplicate": True,
            "reason": "content",
        }), 200

    source_kind = _clean(payload.get("source_kind"), 30).lower() or "discord"
    url = str(payload.get("url") or "").strip()
    if url and not re.match(r"^https?://", url, re.I):
        url = ""
    url = url[:1000]
    image_url = str(payload.get("image_url") or "").strip()
    if image_url and not re.match(r"^https?://", image_url, re.I):
        image_url = ""
    image_url = image_url[:2000] or None

    article = {
        "title": title_hint or text.splitlines()[0][:120],
        "description": "",
        "text": text or title_hint,
        "url": url,
        "source": _clean(payload.get("source"), 120)
        or ("Discord" if source_kind == "discord" else source_kind.title()),
        "image_url": image_url,
        "kind": "pull",
        "fleet_hint": _detect_fleet(text or title_hint),
    }

    try:
        fields = _ingest_fields(article)
    except Exception as exc:
        print(f"Event ingest failed: {exc}")
        return jsonify({
            "status": "error",
            "message": "Could not summarise that post.",
        }), 502

    fields.update({
        "source_kind": source_kind,
        "external_id": external_id,
        "content_hash": content_hash,
        "raw_text": text[:4000],
    })
    if not fields.get("location"):
        fields["location"] = _clean(payload.get("location"), 120)
    if not fields.get("date_text"):
        fields["date_text"] = _clean(payload.get("date_text"), 120)

    status = "draft" if payload.get("status") == "draft" else "published"
    try:
        event = _create_event(fields, status=status, created_by=source_kind)
    except sqlite3.IntegrityError:
        existing = _event_by_external(external_id)
        if existing:
            return jsonify({
                "event": existing,
                "duplicate": True,
                "reason": "external_id",
            }), 200
        raise

    _record_event_change(
        event["id"], "created", source_kind, None,
        {"title": event.get("title"), "fleet": event.get("fleet")},
    )

    # A bot may include the prompt answers in the same call.
    if any(key in payload for key in (
        "date", "start", "start_time", "duration", "duration_minutes",
        "end", "end_time", "rating",
    )):
        try:
            event = _apply_run_details(
                event, payload, changed_by=source_kind, reason=None
            )
        except ValueError:
            pass

    return jsonify({"event": event}), 201


@app.post("/api/events")
def event_create():
    denied = _admin_required()
    if denied:
        return denied

    payload = request.get_json(silent=True) or {}
    title = _clean(payload.get("title"), 120)
    summary = _clean(payload.get("summary"), 600)
    url = str(payload.get("url") or "").strip()
    if not title or not summary or not url:
        return jsonify({
            "status": "error",
            "message": "title, summary and url are required.",
        }), 400
    try:
        _validate_fetch_url(url)
    except ValueError as exc:
        return jsonify({"status": "error", "message": str(exc)}), 400

    banner = _clean(payload.get("banner"), EVENT_TEXT_LIMIT)
    fields = {
        "title": title,
        "banner": banner or f"{title}. {summary}"[:EVENT_TEXT_LIMIT],
        "summary": summary,
        "url": url,
        "category": _clean(payload.get("category"), 20).lower() or "event",
        "source": _clean(payload.get("source"), 120),
        "image_url": payload.get("image_url"),
        "location": _clean(payload.get("location"), 120),
        "date_text": _clean(payload.get("date_text"), 120),
        "starts_at": payload.get("starts_at"),
        "ends_at": payload.get("ends_at"),
        "ai": bool(payload.get("ai")),
    }
    status = "published" if payload.get("status") == "published" else "draft"
    event = _create_event(fields, status=status, created_by="manual")
    return jsonify({"event": event}), 201


@app.post("/api/events/<int:event_id>/publish")
def event_publish(event_id):
    denied = _admin_required()
    if denied:
        return denied
    event = _set_event_status(event_id, "published")
    if not event:
        return jsonify({
            "status": "not_found",
            "message": "Unknown event.",
        }), 404
    return jsonify({"event": event})


@app.post("/api/events/<int:event_id>/archive")
def event_archive(event_id):
    denied = _admin_required()
    if denied:
        return denied
    event = _set_event_status(event_id, "archived")
    if not event:
        return jsonify({
            "status": "not_found",
            "message": "Unknown event.",
        }), 404
    return jsonify({"event": event})


@app.patch("/api/events/<int:event_id>")
def event_update(event_id):
    denied = _admin_required()
    if denied:
        return denied

    payload = request.get_json(silent=True) or {}
    updates = {}
    for field, limit in (
        ("title", 120),
        ("banner", EVENT_TEXT_LIMIT),
        ("summary", 600),
        ("category", 20),
        ("location", 120),
        ("date_text", 120),
    ):
        if field in payload:
            value = _clean(payload.get(field), limit)
            if field in ("title", "banner", "summary") and not value:
                continue
            updates[field] = value
    if "category" in updates and updates["category"] not in ("heritage", "rare", "event"):
        updates["category"] = "event"

    for field, limit in (
        ("fleet", 80),
        ("fleet_code", 30),
        ("fleet_family", 60),
        ("fleet_rarity", 40),
        ("interest_label", 30),
        ("vehicle_ref", 80),
    ):
        if field in payload:
            updates[field] = _clean(payload.get(field), limit)
    if "interest_score" in payload:
        try:
            score = int(payload.get("interest_score"))
        except (TypeError, ValueError):
            score = None
        if score is not None:
            updates["interest_score"] = max(1, min(10, score))

    if not updates:
        return jsonify({
            "status": "error",
            "message": "No editable fields were supplied.",
        }), 400

    event = _update_event(event_id, updates)
    if not event:
        return jsonify({
            "status": "not_found",
            "message": "Unknown event.",
        }), 404
    return jsonify({"event": event})


@app.delete("/api/events/<int:event_id>")
def event_delete(event_id):
    denied = _admin_required()
    if denied:
        return denied
    if not _delete_event(event_id):
        return jsonify({
            "status": "not_found",
            "message": "Unknown event.",
        }), 404
    return jsonify({"status": "deleted", "id": event_id})


@app.post("/api/key/test")
def key_test():
    ip = _client_ip()
    if not _key_test_allowed(ip):
        return jsonify({
            "ok": False,
            "message": "Too many key tests. Try again in a minute.",
        }), 429

    payload = request.get_json(silent=True) or {}
    key = str(payload.get("key") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._\-]{8,200}", key):
        return jsonify({
            "ok": False,
            "message": "That does not look like a valid API key.",
        }), 400

    headers = {"User-Agent": f"OpenRailsNSW/{APP_VERSION}"}
    headers[API_KEY_HEADER] = f"{API_KEY_PREFIX}{key}"
    try:
        response = requests.get(
            FEED_URL,
            headers=headers,
            timeout=min(REQUEST_TIMEOUT, 15),
        )
    except requests.RequestException as exc:
        return jsonify({
            "ok": False,
            "message": f"Could not reach Transport for NSW: {exc}",
        }), 502

    if response.status_code == 200:
        return jsonify({
            "ok": True,
            "message": "Key works — Transport for NSW accepted it.",
            "status": 200,
        })

    message = {
        401: "Transport for NSW rejected the key (401 Unauthorised).",
        403: "Transport for NSW refused access to the feed (403 Forbidden).",
        429: "The key is valid but is being rate-limited (429).",
    }.get(
        response.status_code,
        f"Transport for NSW returned HTTP {response.status_code}.",
    )
    return jsonify({
        "ok": False,
        "message": message,
        "status": response.status_code,
    })


@app.post("/api/ai/test")
def ai_test():
    ip = _client_ip()
    if not _ai_test_allowed(ip):
        return jsonify({
            "ok": False,
            "message": "Too many AI connection tests. Try again in a minute.",
        }), 429

    payload = request.get_json(silent=True) or {}
    try:
        return _test_ai_provider(
            payload.get("provider"),
            payload.get("model"),
            payload.get("key"),
            payload.get("base_url"),
        )
    except ValueError as exc:
        return jsonify({"ok": False, "message": str(exc)}), 400


@app.post("/api/ai/ask")
def ai_ask():
    """One-off AI request using a visitor-supplied key.

    Used for approximate information when a train has stopped reporting. The
    key is used for this request only and is never written to disk or logs.
    """
    ip = _client_ip()
    if not _ai_ask_allowed(ip):
        return jsonify({
            "ok": False,
            "message": "Too many AI requests. Try again in a minute.",
        }), 429

    payload = request.get_json(silent=True) or {}
    provider = str(payload.get("provider") or "").strip().lower()
    model = _clean(payload.get("model"), 120)
    key = str(payload.get("key") or "").strip()
    base_url = str(payload.get("base_url") or "").strip()
    prompt = str(payload.get("prompt") or "").strip()

    if provider not in ("openai", "gemini", "openrouter", "custom"):
        return jsonify({"ok": False, "message": "Choose a supported AI provider."}), 400
    if not model:
        return jsonify({"ok": False, "message": "A model name is required."}), 400
    if not AI_KEY_PATTERN.fullmatch(key):
        return jsonify({
            "ok": False,
            "message": "That does not look like a valid API key.",
        }), 400
    if not prompt:
        return jsonify({"ok": False, "message": "A prompt is required."}), 400
    if len(prompt) > AI_ASK_MAX_CHARS:
        return jsonify({"ok": False, "message": "That prompt is too long."}), 400

    label = {
        "openai": "OpenAI",
        "gemini": "Gemini",
        "openrouter": "OpenRouter",
        "custom": "the custom provider",
    }[provider]

    try:
        if provider == "gemini":
            endpoint = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"{quote(model, safe='')}:generateContent"
            )
            response = requests.post(
                endpoint,
                params={"key": key},
                json={
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {
                        "temperature": 0.3,
                        "maxOutputTokens": 380,
                    },
                },
                timeout=45,
            )
        else:
            if provider == "custom":
                base_url = base_url.rstrip("/")
                if base_url.endswith("/chat/completions"):
                    base_url = base_url[: -len("/chat/completions")]
                if not base_url:
                    return jsonify({
                        "ok": False,
                        "message": "A custom endpoint is required.",
                    }), 400
                _validate_fetch_url(base_url + "/chat/completions")
            else:
                base_url = AI_PROVIDER_ENDPOINTS[provider]

            response = requests.post(
                base_url + "/chat/completions",
                headers={
                    "Authorization": f"Bearer {key}",
                    "User-Agent": f"OpenRailsNSW/{APP_VERSION}",
                },
                json={
                    "model": model,
                    "messages": [
                        {
                            "role": "system",
                            "content": (
                                "You write short, cautious updates for a public "
                                "rail tracking map. Reply in plain text only."
                            ),
                        },
                        {"role": "user", "content": prompt},
                    ],
                    "temperature": 0.3,
                    "max_tokens": 380,
                },
                timeout=45,
            )
    except ValueError as exc:
        return jsonify({"ok": False, "message": str(exc)}), 400
    except requests.RequestException as exc:
        return jsonify({
            "ok": False,
            "message": f"Could not reach {label}: {exc}",
        }), 502

    if response.status_code != 200:
        detail = _provider_error(response)
        message = {
            401: f"{label} rejected the key (401 Unauthorised).",
            403: f"{label} refused access (403 Forbidden).",
            404: f"{label} could not find the model '{model}' (404).",
            429: f"{label} is rate-limiting requests (429).",
        }.get(response.status_code, f"{label} returned HTTP {response.status_code}.")
        if detail and response.status_code not in (401, 403, 429):
            message += " " + detail
        return jsonify({"ok": False, "message": message}), 502

    try:
        data = response.json()
        if provider == "gemini":
            text = data["candidates"][0]["content"]["parts"][0]["text"]
        else:
            text = data["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        text = ""

    text = str(text or "").strip()
    if not text:
        return jsonify({
            "ok": False,
            "message": f"{label} returned an empty response.",
        }), 502

    return jsonify({"ok": True, "text": text[:3000], "provider": label})


@app.get("/api/stations")
def stations():
    unavailable = _stations_unavailable()
    if unavailable:
        return unavailable

    items = []
    for station in station_lookup.values():
        if station["latitude"] is None or station["longitude"] is None:
            continue
        # Skip stops that no train in the timetable calls at.
        if station_routes and station["id"] not in station_routes:
            continue
        items.append({
            "id": station["id"],
            "name": station["name"],
            "latitude": station["latitude"],
            "longitude": station["longitude"],
            "lines": [line["short_name"] for line in lines_for_station(station["id"])],
            "platforms": len(station.get("platforms") or []),
        })

    items.sort(key=lambda item: item["name"])

    response = jsonify({"stations": items, "count": len(items)})
    response.headers["Cache-Control"] = "public, max-age=600"
    return response


@app.get("/api/stations/<station_id>")
def station_detail(station_id):
    unavailable = _stations_unavailable()
    if unavailable:
        return unavailable

    station = station_lookup.get(station_id)
    if station is None:
        return jsonify({
            "status": "not_found",
            "message": f"Unknown station '{station_id}'."
        }), 404

    try:
        limit = min(max(int(request.args.get("limit", 20)), 1), 60)
    except ValueError:
        limit = 20

    arrivals_state = get_arrivals_state()
    alerts_state = get_alerts_state()
    now = int(time.time())

    arrivals = []
    for item in arrivals_state["by_station"].get(station_id, []):
        if item["time"] < now - 30:
            continue
        delay = item["delay_seconds"]
        arrivals.append({
            **item,
            "due_seconds": item["time"] - now,
            "scheduled_time": item["time"] - delay if delay is not None else None,
        })
        if len(arrivals) >= limit:
            break

    passing = []
    for item in arrivals_state["passing_by_station"].get(station_id, []):
        if item["time"] < now - 60:
            continue
        delay = item["delay_seconds"]
        passing.append({
            **item,
            "due_seconds": item["time"] - now,
            "scheduled_time": item["time"] - delay if delay is not None else None,
        })
        if len(passing) >= PASSING_LIMIT:
            break

    return jsonify({
        "station": {
            "id": station["id"],
            "name": station["name"],
            "latitude": station["latitude"],
            "longitude": station["longitude"],
            "accessible": station["wheelchair"],
            "platforms": station["platforms"],
        },
        "lines": lines_for_station(station_id),
        "arrivals": arrivals,
        "passing": passing,
        "alerts": alerts_for_station(station, alerts_state["alerts"]),
        "realtime": {
            "server_time": now,
            "arrivals_error": arrivals_state["error"],
            "arrivals_updated_at": arrivals_state["updated_at"],
            "alerts_error": alerts_state["error"],
            "alerts_updated_at": alerts_state["updated_at"],
        },
        "osm_endpoint": f"/api/stations/{station_id}/osm",
    })


@app.get("/api/stations/<station_id>/summary")
def station_summary(station_id):
    """Last, current and next train at a station for the summary endpoint."""
    unavailable = _stations_unavailable()
    if unavailable:
        return unavailable

    station = station_lookup.get(station_id)
    if station is None:
        return jsonify({
            "status": "not_found",
            "message": f"Unknown station '{station_id}'.",
        }), 404

    arrivals_state = get_arrivals_state()
    now = int(time.time())
    movements = build_station_movements(station_id, now)

    response = jsonify({
        "station": {
            "id": station["id"],
            "name": station["name"],
            "latitude": station["latitude"],
            "longitude": station["longitude"],
        },
        "lines": [line["short_name"] for line in lines_for_station(station_id)],
        "last": movements["last"],
        "current": movements["current"],
        "next": movements["next"],
        "realtime": {
            "server_time": now,
            "arrivals_error": arrivals_state["error"],
            "arrivals_updated_at": arrivals_state["updated_at"],
        },
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/stations/<station_id>/osm")
def station_osm(station_id):
    """Cached OpenStreetMap / OpenRailwayMap details for a station."""
    unavailable = _stations_unavailable()
    if unavailable:
        return unavailable

    station = station_lookup.get(station_id)
    if station is None:
        return jsonify({
            "status": "not_found",
            "message": f"Unknown station '{station_id}'.",
        }), 404

    cached_before = _station_osm_cache.get(station_id)
    refresh = request.args.get("refresh", "").strip().lower() in ("1", "true", "yes")
    entry = _station_osm_payload(station, force=refresh)
    record = entry.get("osm")

    response = jsonify({
        "status": entry.get("status", "ok" if record else "unavailable"),
        "station_id": station_id,
        "osm": record,
        "cached": bool(
            cached_before and cached_before is entry
        ),
    })
    response.headers["Cache-Control"] = (
        "public, max-age=600" if record else "no-store"
    )
    return response


@app.get("/api/info")
def api_info():
    return jsonify({
        "name": "OpenRailsNSW",
        "description": "Independent live Sydney rail tracking project.",
        "version": APP_VERSION,
        "status_endpoint": "/api/status",
        "vehicles_endpoint": "/api/vehicles",
        "stations_endpoint": "/api/stations",
        "stats_endpoint": "/api/stats",
        "infrastructure_endpoint": "/api/infrastructure",
        "map_lines_endpoint": "/api/map/lines",
        "station_osm_endpoint": "/api/stations/<station_id>/osm",
        "station_summary_endpoint": "/api/stations/<station_id>/summary",
        "github": "https://github.com/tx-bers/OpenRailsNSW",
"documentation": {
    "api": "https://github.com/tx-bers/OpenRailsNSW/blob/main/API.md",
    "contributors": "https://github.com/tx-bers/OpenRailsNSW/blob/main/CONTRIBUTING.md",
    "ai": "https://github.com/tx-bers/OpenRailsNSW/blob/main/llms.txt"
},
        "data_source": "Transport for NSW GTFS Realtime",
        "refresh_seconds": REFRESH_SECONDS
    })


# Load the timetable in the background at startup so the first station request
# does not have to wait for it.
if API_KEY:
    threading.Thread(target=_background_static_load, daemon=True).start()


if __name__ == "__main__":
    print("\nOpenRailsNSW is starting...")
    print("http://127.0.0.1:5000")
    print("Press Ctrl+C to stop.\n")
    app.run(
        host="127.0.0.1",
        port=int(os.getenv("PORT", "5000")),
        debug=False
    )
