#!/usr/bin/env python3
"""Fetch OpenStreetMap + Transport for NSW data and write static/infrastructure.json.

Usage:
    python scripts/fetch_infrastructure.py

The script queries the Overpass API for maintenance-centre polygons and level-crossing
nodes, fetches parent railway ways for those nodes (in chunks), downloads the TfNSW public
road level-crossings dataset, and builds the GeoJSON bundle served by /api/infrastructure.
Requires only the Python standard library. Overpass can be slow or rate-limited; the script
tries the French and German Overpass instances and prints progress as it goes.
"""

import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "static" / "infrastructure.json"

BBOX = (-35.0, 149.4, -32.0, 151.9)  # south, west, north, east
BBOX_TEXT = ",".join(str(v) for v in BBOX)

OVERPASS_ENDPOINTS = [
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]
TFNSW_URL = (
    "https://opendata.transport.nsw.gov.au/data/dataset/"
    "0647e183-24d9-4914-8420-a8ac4bde62a3/resource/"
    "1b347345-1d23-4833-95eb-c7a44be5d27a/download/level_crossings.geojson"
)
USER_AGENT = "OpenRailsNSW-infrastructure/0.9"

MAINTENANCE_WAY_IDS = [
    603993821,   # Auburn Maintenance Centre
    405098953,   # Broadmeadow railcar maintenance centre
    1062581045,  # Clyde Maintenance Facility (construction)
    1443165618,  # Eveleigh Precinct
    603996528,   # Flemington Maintenance Centre
    15677120,    # Hornsby Maintenance Centre
    1164324769,  # Kangy Angy Maintenance Facility
    194575549,   # Lithgow Maintenance Centre
    1443165623,  # Macdonaldtown Yard
    413046519,   # Mortdale Maintenance Centre
    107902504,   # XPT Service Centre
    1108494495,  # Sydney Trains Maintenance Centre
    1441551607,  # Sydney Trains Network Maintenance Centre
    1042089023,  # Orchard Hills Metro Stabling and Maintenance Facility
    706622618,   # Lilyfield Light Rail Heavy Maintenance Depot
    654369142,   # Newcastle Light Rail Stabling and Maintenance Facility
    23241320,    # Xplorer-Endeavour Service Centre
    23241332,    # OSCAR Maintenance Centre
]

INACTIVE_USAGE = {"tourism"}
CROSSING_CHUNK_SIZE = 80


# ---------------------------------------------------------------------------
# Fetching
# ---------------------------------------------------------------------------

def overpass(query, timeout=170, tries=3):
    last = None
    for _attempt in range(tries):
        for endpoint in OVERPASS_ENDPOINTS:
            try:
                data = urllib.parse.urlencode({"data": query}).encode()
                req = urllib.request.Request(endpoint, data=data, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    body = resp.read()
                    if body.lstrip().startswith(b"{"):
                        return json.loads(body)
                    last = (endpoint, body[:150])
            except Exception as exc:  # noqa: BLE001 - report the last endpoint error
                last = (endpoint, repr(exc)[:150])
        time.sleep(3)
    print(f"Overpass query failed: {last}", file=sys.stderr)
    return {"elements": []}


def fetch_maintenance():
    print("Fetching maintenance-centre polygons...", flush=True)
    q = f"""
[out:json][timeout:120];
way(id:{','.join(str(w) for w in MAINTENANCE_WAY_IDS)});
out tags geom;
"""
    result = overpass(q)
    print("  ways:", len(result.get("elements", [])), flush=True)
    return result


def fetch_crossing_nodes():
    print("Fetching level-crossing nodes...", flush=True)
    q = f"""
[out:json][timeout:160];
(
  node["railway"="level_crossing"]({BBOX_TEXT});
  node["railway"="crossing"]({BBOX_TEXT});
  node["railway"="railway_crossing"]({BBOX_TEXT});
);
out;
"""
    result = overpass(q)
    print("  nodes:", len(result.get("elements", [])), flush=True)
    return result


def fetch_parent_ways(raw_nodes):
    targets = [
        n for n in raw_nodes.get("elements", [])
        if (n.get("tags") or {}).get("railway") in ("level_crossing", "crossing")
    ]
    print(f"Fetching parent ways for {len(targets)} crossing nodes...", flush=True)
    ways = {}
    chunks = [targets[i:i + CROSSING_CHUNK_SIZE] for i in range(0, len(targets), CROSSING_CHUNK_SIZE)]
    for idx, chunk in enumerate(chunks):
        ids = ",".join(str(n["id"]) for n in chunk)
        q = f"""
[out:json][timeout:60];
node(id:{ids})->.n;
way(bn.n)[railway]->.w;
.w out body;
"""
        result = overpass(q)
        found = [el for el in result.get("elements", []) if el.get("type") == "way"]
        for way in found:
            ways[way["id"]] = way
        print(f"  chunk {idx + 1}/{len(chunks)}: ways {len(found)} (unique {len(ways)})", flush=True)

    membership = {n["id"]: [] for n in targets}
    for wid, way in ways.items():
        for nid in way.get("nodes", []):
            if nid in membership:
                membership[nid].append(wid)
    return {"ways": ways, "membership": membership}


def fetch_tfnsw():
    print("Downloading Transport for NSW level crossings...", flush=True)
    req = urllib.request.Request(TFNSW_URL, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp:
        body = resp.read()
    data = json.loads(body.decode("utf-8-sig"))
    print("  features:", len(data.get("features", [])), flush=True)
    return data


# ---------------------------------------------------------------------------
# Text + geometry helpers
# ---------------------------------------------------------------------------

def clean_text(value):
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in ("none", "null", "nan"):
        return None
    return text


def norm_ref(value):
    text = clean_text(value)
    if not text:
        return None
    text = text.strip()
    if text.lower().endswith(".0"):
        text = text[:-2]
    return text


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def in_bbox(lat, lon):
    return BBOX[0] <= lat <= BBOX[2] and BBOX[1] <= lon <= BBOX[3]


def clean_osm_crossing_name(name):
    text = clean_text(name)
    if not text:
        return None
    text = re.sub(r"\s+Rail Level Crossing$", "", text, flags=re.I)
    text = re.sub(r"\s+(Rail\s+)?Level Crossing$", "", text, flags=re.I)
    text = re.sub(r"\s+Rail Crossing$", "", text, flags=re.I)
    text = text.strip(" -/")
    return text or None


def tfnsw_clean_field(value):
    text = clean_text(value)
    if not text or text.upper() in ("NO ROAD", "NO ROADS", "NONE", "N/A", "UNKNOWN", "NULL"):
        return None
    return text


def way_tags(way):
    return way.get("tags", {}) or {}


def is_active_way(way):
    tags = way_tags(way)
    if tags.get("railway") != "rail":
        return False
    if tags.get("railway:preserved") == "yes":
        return False
    if (tags.get("usage") or "").lower() in INACTIVE_USAGE:
        return False
    for key in ("disused", "abandoned", "razed", "proposed", "construction"):
        if tags.get(key) or tags.get(f"{key}:railway"):
            return False
    return True


YARD_LINE_RE = re.compile(
    r"\b(yard|siding|depot|stabling|maintenance|storage|arrival|arrivals|departure|berth|cripple)\b",
    re.I,
)


def is_yard_crossing(active_ws, line_name):
    """True when the crossing is inside a rail yard, siding or similar track."""
    services = {(way_tags(w).get("service") or "").lower() for w in active_ws}
    usages = {(way_tags(w).get("usage") or "").lower() for w in active_ws}
    if "yard" in services or "yard" in usages:
        return True
    if line_name == "Rail yard":
        return True
    return bool(line_name and YARD_LINE_RE.search(line_name))


def line_name_for(active_ws):
    if not active_ws:
        return None
    main_ws = [
        w for w in active_ws
        if (way_tags(w).get("usage") or "").lower() in ("main", "branch")
    ]
    for group, strict in ((main_ws, False), (active_ws, True)):
        names = Counter()
        for way in group:
            tags = way_tags(way)
            name = clean_text(tags.get("name"))
            if not name:
                continue
            if strict and re.match(
                r"^(No\.?\s*\d+|Road\s*\d+|\d+\s*Road|Storage Road|Arrival Road|"
                r"Departure Road|Depot Road|Maintenance Road|Berth\b|Siding\b)",
                name,
                flags=re.I,
            ):
                continue
            names[name] += 1
        if names:
            # Prefer the most common name, tie-break alphabetically for determinism.
            return sorted(names.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
    services = {(way_tags(w).get("service") or "") for w in active_ws}
    usages = {(way_tags(w).get("usage") or "") for w in active_ws}
    if "yard" in services or "yard" in usages:
        return "Rail yard"
    if usages & {"industrial", "freight", "test"}:
        return "Industrial rail line"
    return None


def operator_for(active_ws, node_tags):
    operators = Counter()
    for value in [node_tags.get("operator")] + [way_tags(w).get("operator") for w in active_ws]:
        text = clean_text(value)
        if text:
            operators[text] += 1
    if not operators:
        return None
    return sorted(operators.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]


def osm_protection(tags):
    barrier = (clean_text(tags.get("crossing:barrier")) or "").lower()
    light = (clean_text(tags.get("crossing:light")) or "").lower()
    bell = (clean_text(tags.get("crossing:bell")) or "").lower()
    saltire = (clean_text(tags.get("crossing:saltire")) or "").lower()
    parts = []
    if barrier == "no":
        parts.append("No boom gates")
    elif barrier in ("yes", "full"):
        parts.append("Full boom gates")
    elif barrier == "half":
        parts.append("Half boom gates")
    elif barrier == "double_half":
        parts.append("Double half boom gates")
    elif barrier == "gate":
        parts.append("Gate")
    if light == "yes":
        parts.append("Flashing lights")
    if bell == "yes":
        parts.append("Bell")
    if saltire == "yes":
        parts.append("Saltire")
    return ", ".join(parts) or None


def tfnsw_protection(props):
    raw = clean_text(props.get("CONTROLS")) or clean_text(props.get("CONTROL_CATEGORY"))
    if not raw:
        return None
    text = raw
    text = re.sub(r"^(Active|Passive) control\s*[-–]\s*", "", text, flags=re.I)
    text = re.sub(r"\s*\(DUPLICATED\)\s*", "", text, flags=re.I).strip()
    low = text.lower()
    if "half boom" in low or ("half" in low and "boom" in low):
        return "Half boom gates + flashing lights"
    if "boom" in low and "light" in low:
        return "Boom gates + flashing lights"
    if "boom" in low:
        return "Boom gates"
    if "primary flashing lights" in low or low == "flashing lights":
        return "Flashing lights"
    if "stop signs" in low:
        return "Stop signs"
    if "give way" in low:
        return "Give way signs"
    if "rail operated gates" in low or "rail-operated gates" in low:
        return "Rail-operated gates"
    return text[:1].upper() + text[1:]


# ---------------------------------------------------------------------------
# Feature builders
# ---------------------------------------------------------------------------

def build_maintenance_features(raw):
    overrides = {
        603993821: {"name": "Auburn Maintenance Centre", "operator": "Downer Rail", "category": "Rail maintenance centre"},
        405098953: {"name": "Broadmeadow Railcar Maintenance Centre", "category": "Railcar maintenance centre"},
        1062581045: {"name": "Clyde Maintenance Facility", "status": "Under construction", "category": "Metro maintenance facility"},
        1443165618: {"name": "Eveleigh Precinct", "operator": "Sydney Trains", "category": "Maintenance precinct"},
        603996528: {"name": "Flemington Maintenance Centre", "category": "Rail maintenance centre"},
        15677120: {"name": "Hornsby Maintenance Centre", "category": "Rail maintenance centre"},
        1164324769: {"name": "Kangy Angy Maintenance Facility", "category": "NSW TrainLink maintenance facility"},
        706622618: {"name": "Lilyfield Light Rail Heavy Maintenance Depot", "category": "Light rail maintenance depot"},
        194575549: {"name": "Lithgow Maintenance Centre", "category": "Rail maintenance centre"},
        1443165623: {"name": "Macdonaldtown Yard", "category": "Maintenance yard"},
        413046519: {"name": "Mortdale Maintenance Centre", "category": "Rail maintenance centre"},
        654369142: {"name": "Newcastle Light Rail Stabling and Maintenance Facility", "category": "Light rail depot"},
        1042089023: {"name": "Orchard Hills Metro Stabling and Maintenance Facility", "operator": "Sydney Metro", "status": "Under construction (opening 2026)", "category": "Metro stabling + maintenance"},
        23241332: {"name": "OSCAR Maintenance Centre", "category": "Train maintenance centre"},
        1108494495: {"name": "Sydney Trains Maintenance Centre", "operator": "Sydney Trains", "category": "Rail maintenance centre"},
        1441551607: {"name": "Sydney Trains Network Maintenance Centre", "category": "Network maintenance centre"},
        107902504: {"name": "XPT Service Centre", "operator": "NSW TrainLink", "category": "NSW TrainLink service centre"},
        23241320: {"name": "Xplorer-Endeavour Service Centre", "category": "NSW TrainLink service centre"},
    }

    def norm_operator(value):
        text = clean_text(value)
        if not text:
            return None
        if text.lower() == "nsw trainlink":
            return "NSW TrainLink"
        return text

    features = []
    for el in raw.get("elements", []):
        if el.get("type") != "way":
            continue
        wid = el["id"]
        tags = el.get("tags", {})
        geom = el.get("geometry") or []
        if len(geom) < 4:
            print("skip maintenance way without polygon geometry", wid)
            continue
        ring = [[round(p["lon"], 7), round(p["lat"], 7)] for p in geom]
        if ring[0] != ring[-1]:
            ring.append(ring[0][:])
        if len(ring) < 4:
            print("skip degenerate maintenance way", wid)
            continue

        override = overrides.get(wid, {})
        name = override.get("name") or clean_text(tags.get("name")) or f"Maintenance site {wid}"
        operator = override.get("operator") or norm_operator(tags.get("operator"))
        status = override.get("status")
        if not status:
            is_construction = (
                tags.get("building") == "construction"
                or tags.get("landuse") == "construction"
                or tags.get("construction")
            )
            status = "Under construction" if is_construction else "In service"
        category = override.get("category")
        if not category:
            if tags.get("depot") == "light_rail":
                category = "Light rail maintenance depot"
            elif operator and "metro" in operator.lower():
                category = "Metro stabling + maintenance"
            elif "yard" in (tags.get("railway") or ""):
                category = "Maintenance yard"
            else:
                category = "Maintenance facility"

        wikipedia = clean_text(tags.get("wikipedia"))
        if wikipedia and ":" in wikipedia:
            wikipedia = wikipedia.split(":", 1)[1]

        props = {
            "id": f"way/{wid}",
            "name": name,
            "osm_name": clean_text(tags.get("name")),
            "category": category,
            "operator": operator,
            "status": status,
            "osm_type": "way",
            "osm_id": str(wid),
        }
        if clean_text(tags.get("wikidata")):
            props["wikidata"] = clean_text(tags.get("wikidata"))
        if wikipedia:
            props["wikipedia"] = wikipedia
        if clean_text(tags.get("opening_date")):
            props["opening_date"] = clean_text(tags.get("opening_date"))
        props = {k: v for k, v in props.items() if v not in (None, "")}

        features.append({
            "type": "Feature",
            "id": f"maintenance/{wid}",
            "properties": props,
            "geometry": {"type": "Polygon", "coordinates": [ring]},
        })

    features.sort(key=lambda f: (f["properties"]["name"].lower(), f["properties"]["osm_id"]))
    return features


def build_crossing_features(raw_nodes, raw_parents, tfnsw_data):
    raw_nodes = raw_nodes.get("elements", [])
    ways = {int(k): v for k, v in (raw_parents.get("ways") or {}).items()}
    membership = {int(k): v for k, v in (raw_parents.get("membership") or {}).items()}

    included = []
    stats = Counter()

    for node in raw_nodes:
        tags = node.get("tags", {}) or {}
        osm_railway = tags.get("railway")
        if osm_railway not in ("level_crossing", "crossing"):
            stats["ignored_tag"] += 1
            continue
        nid = node["id"]
        parent_ids = membership.get(nid) or []
        ws = [ways[w] for w in parent_ids if w in ways]
        active_ws = [w for w in ws if is_active_way(w)]

        if ws and not active_ws:
            stats["inactive_or_heritage_parent"] += 1
            continue
        if not ws:
            if osm_railway == "level_crossing":
                stats["no_parent_level_crossing_kept"] += 1
            else:
                stats["no_parent_crossing_skipped"] += 1
                continue

        kind = "pedestrian" if osm_railway == "crossing" else "road"
        if osm_railway == "level_crossing":
            highway = (clean_text(tags.get("highway")) or "").lower()
            if highway in ("footway", "path", "cycleway", "pedestrian", "steps"):
                kind = "pedestrian"

        road = clean_osm_crossing_name(clean_text(tags.get("name")))
        line_name = line_name_for(active_ws)
        props = {
            "id": f"node/{nid}",
            "kind": kind,
            "name": road,
            "road": road,
            "line": line_name,
            "operator": operator_for(active_ws, tags),
            "protection": osm_protection(tags),
            "barrier": clean_text(tags.get("crossing:barrier")),
            "light": clean_text(tags.get("crossing:light")),
            "bell": clean_text(tags.get("crossing:bell")),
            "activation": clean_text(tags.get("crossing:activation")),
            "access": clean_text(tags.get("access")),
            "inventory_ref": norm_ref(tags.get("ref:operator_inventory")),
            "osm_type": "node",
            "osm_id": str(nid),
            "source": "osm",
        }
        if clean_text(tags.get("local_ref")):
            props["local_ref"] = clean_text(tags.get("local_ref"))
        if is_yard_crossing(active_ws, line_name):
            props["yard"] = True

        included.append({
            "lat": node["lat"],
            "lon": node["lon"],
            "props": props,
            "node_id": nid,
            "active_ways": active_ws,
        })

    stats["osm_included"] = len(included)

    tfnsw_points = []
    seen_numbers = set()
    for feature in tfnsw_data.get("features", []):
        geom = feature.get("geometry") or {}
        if geom.get("type") != "Point":
            continue
        lon, lat = geom.get("coordinates", [None, None])[:2]
        if lat is None or lon is None or not in_bbox(lat, lon):
            continue
        p = feature.get("properties") or {}
        number = norm_ref(p.get("CROSSING_NUMBER"))
        if number and number in seen_numbers:
            stats["tfnsw_duplicate_number_skipped"] += 1
            continue
        if number:
            seen_numbers.add(number)
        tfnsw_points.append({"lat": lat, "lon": lon, "props": p, "number": number})

    stats["tfnsw_in_bbox"] = len(tfnsw_points)

    # Match TfNSW records to OSM nodes; exact inventory refs first, then road nodes by distance.
    pairs = []
    for ti, tp in enumerate(tfnsw_points):
        tprops = tp["props"]
        t_number = tp["number"]
        t_road = (tfnsw_clean_field(tprops.get("ROAD_NAME")) or "").lower()
        for oi, item in enumerate(included):
            d = haversine_m(tp["lat"], tp["lon"], item["lat"], item["lon"])
            if d > 500:
                continue
            ref_match = bool(t_number and item["props"].get("inventory_ref") == t_number)
            same_road = bool(t_road and (item["props"].get("road") or "").lower() == t_road and d <= 80)
            if not (ref_match or same_road or d <= 45):
                continue
            priority = 0 if ref_match else (1 if same_road else 2)
            kind_rank = 0 if item["props"]["kind"] == "road" else 1
            pairs.append((priority, kind_rank, round(d, 1), ti, oi))
    pairs.sort()

    matched_t = {}
    matched_o = {}
    for priority, _kind_rank, d, ti, oi in pairs:
        if ti in matched_t or oi in matched_o:
            continue
        if priority == 2 and d > 45:
            continue
        matched_t[ti] = oi
        matched_o[oi] = ti

    def merge_tfnsw_into(props, tp):
        p = tp["props"]
        road = tfnsw_clean_field(p.get("ROAD_NAME"))
        line = clean_text(p.get("LINE_SECTION"))
        protection = tfnsw_protection(p)
        owner = tfnsw_clean_field(p.get("RAIL_OWNER"))
        if road:
            props["name"] = road
            props["road"] = road
        if line:
            props["line"] = line
        if protection:
            props["protection"] = protection
        if not props.get("operator") and owner:
            props["operator"] = owner
        if tp["number"]:
            props["tfnsw_number"] = tp["number"]
        props["tfnsw_section"] = line
        if clean_text(p.get("SUBURB")):
            props["locality"] = clean_text(p.get("SUBURB"))
        props["source"] = "osm+tfnsw"

    for ti, oi in matched_t.items():
        merge_tfnsw_into(included[oi]["props"], tfnsw_points[ti])

    # Borrow road/line context for nearby pedestrian/unnamed OSM nodes (e.g. Richmond).
    borrowed = 0
    for oi, item in enumerate(included):
        if oi in matched_o:
            continue
        best = None
        for tp in tfnsw_points:
            d = haversine_m(tp["lat"], tp["lon"], item["lat"], item["lon"])
            if d <= 22 and (best is None or d < best[0]):
                best = (d, tp)
        if not best:
            continue
        p = best[1]["props"]
        road = tfnsw_clean_field(p.get("ROAD_NAME"))
        line = clean_text(p.get("LINE_SECTION"))
        props = item["props"]
        changed = False
        if road and not props.get("name"):
            props["name"] = road
            props["road"] = road
            changed = True
        if not props.get("road") and road:
            props["road"] = road
            changed = True
        if line and not props.get("line"):
            props["line"] = line
            changed = True
        if not props.get("protection"):
            protection = tfnsw_protection(p)
            if protection:
                props["protection"] = protection
                changed = True
        if changed:
            borrowed += 1
    stats["osm_context_borrowed_from_tfnsw"] = borrowed

    crossing_features = []
    for item in included:
        props = {k: v for k, v in item["props"].items() if v not in (None, "")}
        crossing_features.append({
            "type": "Feature",
            "id": props["id"],
            "properties": props,
            "geometry": {
                "type": "Point",
                "coordinates": [round(item["lon"], 6), round(item["lat"], 6)],
            },
        })

    # Add TfNSW road crossings not present in OSM to guarantee dataset coverage.
    added_tfnsw = 0
    for ti, tp in enumerate(tfnsw_points):
        if ti in matched_t:
            continue
        p = tp["props"]
        props = {
            "id": f"tfnsw/{tp['number'] or p.get('OBJECTID') or ti}",
            "kind": "road",
            "name": tfnsw_clean_field(p.get("ROAD_NAME")),
            "road": tfnsw_clean_field(p.get("ROAD_NAME")),
            "line": clean_text(p.get("LINE_SECTION")),
            "operator": tfnsw_clean_field(p.get("RAIL_OWNER")),
            "protection": tfnsw_protection(p),
            "tfnsw_number": tp["number"],
            "tfnsw_section": clean_text(p.get("LINE_SECTION")),
            "source": "tfnsw",
        }
        if clean_text(p.get("SUBURB")):
            props["locality"] = clean_text(p.get("SUBURB"))
        props = {k: v for k, v in props.items() if v not in (None, "")}
        crossing_features.append({
            "type": "Feature",
            "id": props["id"],
            "properties": props,
            "geometry": {
                "type": "Point",
                "coordinates": [round(tp["lon"], 6), round(tp["lat"], 6)],
            },
        })
        added_tfnsw += 1

    crossing_features.sort(key=lambda f: (
        0 if f["properties"].get("kind") == "road" else 1,
        (f["properties"].get("name") or "").lower(),
        f["id"],
    ))

    stats["tfnsw_matched_to_osm"] = len(matched_t)
    stats["tfnsw_added_unmatched"] = added_tfnsw
    stats["total_crossings"] = len(crossing_features)
    stats["road_crossings"] = sum(1 for f in crossing_features if f["properties"].get("kind") == "road")
    stats["pedestrian_crossings"] = sum(1 for f in crossing_features if f["properties"].get("kind") == "pedestrian")
    stats["by_source"] = dict(Counter(f["properties"].get("source") for f in crossing_features))

    # Verify every TfNSW record in the area is represented, either by crossing number or
    # by an output feature within 50 m (a few coordinates differ by a geocoding offset).
    missing = 0
    for tp in tfnsw_points:
        number = tp["number"]
        represented = bool(number and any(f["properties"].get("tfnsw_number") == number for f in crossing_features))
        if not represented:
            represented = any(
                haversine_m(tp["lat"], tp["lon"], f["geometry"]["coordinates"][1], f["geometry"]["coordinates"][0]) <= 50
                for f in crossing_features
            )
        if not represented:
            missing += 1
    stats["tfnsw_unrepresented_after_build"] = missing

    return crossing_features, stats


def main():
    maint_raw = fetch_maintenance()
    crossing_nodes = fetch_crossing_nodes()
    parent_ways = fetch_parent_ways(crossing_nodes)
    tfnsw = fetch_tfnsw()

    maintenance_features = build_maintenance_features(maint_raw)
    crossing_features, stats = build_crossing_features(crossing_nodes, parent_ways, tfnsw)

    payload = {
        "version": 1,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "attribution": (
            "Maintenance-centre polygons and level crossings © OpenStreetMap contributors (ODbL). "
            "TfNSW level-crossing attributes © Transport for NSW Open Data (CC BY 4.0)."
        ),
        "sources": [
            {
                "name": "OpenStreetMap (Overpass API)",
                "url": "https://www.openstreetmap.org/copyright",
            },
            {
                "name": "Transport for NSW - NSW level crossings on public roads",
                "url": "https://opendata.transport.nsw.gov.au/data/dataset/nsw-level-crossings-on-public-roads",
            },
        ],
        "scope": {
            "bbox": list(BBOX),
            "description": (
                "Sydney Trains, NSW TrainLink and connecting rail corridors from Newcastle and the "
                "Hunter to Lithgow, the Southern Highlands and the South Coast; active heavy-rail "
                "road and pedestrian crossings, including rail-yard crossings, with TfNSW "
                "public-road crossings merged in."
            ),
            "excludes": (
                "Light rail/tram street crossings, disused or proposed lines, miniature railways, "
                "and most heritage-only lines unless listed in the TfNSW public-road dataset."
            ),
        },
        "stats": {
            "maintenance_centres": len(maintenance_features),
            **dict(sorted(stats.items())),
        },
        "maintenance_centres": {
            "type": "FeatureCollection",
            "features": maintenance_features,
        },
        "level_crossings": {
            "type": "FeatureCollection",
            "features": crossing_features,
        },
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    print(f"wrote {OUT_PATH} ({OUT_PATH.stat().st_size} bytes)")
    print(f"maintenance centres: {len(maintenance_features)}")
    for key, value in sorted(stats.items()):
        print(f"  {key} = {value}")
    if stats.get("tfnsw_unrepresented_after_build"):
        print("warning: some TfNSW crossings are not represented", file=sys.stderr)


if __name__ == "__main__":
    main()
