"""Build the map's passenger departure index from Rejseplanen GTFS (Python 3.10+)."""
import csv
import gzip
import io
import json
import re
import sys
import zipfile
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from urllib.request import urlretrieve

MAP = Path(__file__).resolve().parents[1] / "web" / "map"
URL = "https://www.rejseplanen.info/labs/GTFS.zip"


def day(value):
    return date(int(value[:4]), int(value[4:6]), int(value[6:]))


def key(name):
    name = re.split(r" St\.| \(", name)[0]
    return name.lower().replace("aa", "å").replace(" ", "").replace("-", "")


def build(archive):
    def rows(name):
        with archive.open(name + ".txt") as source:
            yield from csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig"))

    routes, modes = {}, {}
    bus_colours = "RØD BLÅ GRØN LILLA ORANGE GUL BRUN PINK TURKIS SORT AQUA".split()
    for r in rows("routes"):
        line = r["route_short_name"]
        if r["agency_id"] == "203" and line.upper() in bus_colours:
            line = "Togbus " + line.capitalize()
        elif r["route_type"] not in ("0", "1", "2", "109") and line != "Togbus":
            continue
        routes[r["route_id"]] = line
        if r["route_type"] in ("0", "1"):
            modes[line] = "metro" if r["route_type"] == "1" else "tram"
    trips = {t["trip_id"]: (t["service_id"], routes[t["route_id"]],
                             t["trip_short_name"].lstrip("0"), t["trip_headsign"], t["shape_id"])
             for t in rows("trips") if t["route_id"] in routes}
    calendars = defaultdict(set)
    weekdays = "monday tuesday wednesday thursday friday saturday sunday".split()
    for r in rows("calendar"):
        d, end = day(r["start_date"]), day(r["end_date"])
        while d <= end:
            if r[weekdays[d.weekday()]] == "1":
                calendars[r["service_id"]].add(d)
            d += timedelta(days=1)
    for r in rows("calendar_dates"):
        dates = calendars[r["service_id"]]
        (dates.add if r["exception_type"] == "1" else dates.discard)(day(r["date"]))

    stations = json.loads((MAP / "rail.json").read_text(encoding="utf8"))["stations"]
    stops = {s["stop_id"]: s for s in rows("stops")}
    def minutes(value):
        h, m, _ = map(int, value.split(":"))
        return h*60+m

    journeys = defaultdict(list)
    stop_index = {}
    for r in rows("stop_times"):
        trip = r["trip_id"]
        if trip not in trips or (r["pickup_type"] == r["drop_off_type"] == "1"):
            continue
        sid = r["stop_id"]
        stop_index.setdefault(sid, len(stop_index))
        journeys[trip].append((int(r["stop_sequence"]), sid, r["arrival_time"],
                               r["departure_time"], r["pickup_type"], r["stop_headsign"]))

    boards = defaultdict(list)
    used = set()
    locations, paths, names, shape_ids = [], [], {}, []
    for sid in stop_index:
        stop = stops[sid]
        x, y = float(stop["stop_lon"]), float(stop["stop_lat"])
        locations.append([stop["stop_name"], x, y, sid.lstrip("0")])
        def distance(s):
            lon, lat = s[2]
            return ((lon-x)*63000)**2 + ((lat-y)*111320)**2
        candidates = [s for s in stations if distance(s) < 800**2]
        same = [s for s in candidates if key(s[0]) == key(stop["stop_name"])]
        matches = same or [s for s in candidates if distance(s) < 180**2]
        if not matches:
            continue
        name = min(matches, key=distance)[0]
        names[sid] = name
        if not same:
            print("Nearby match:", stop["stop_name"], name)
    urban_stops, urban_shapes, metro = {}, {}, {}
    for trip, calls in journeys.items():
        service, line, number, dest, shape_id = trips[trip]
        if not calendars[service]:
            continue
        calls.sort()
        path = []
        mode = modes.get(line)
        if mode:
            number = ""  # Local trip IDs cannot be matched to DSB train delay reports.
        if mode and shape_id:
            urban_shapes[shape_id] = mode
        for i, (_, sid, arrival, departure, pickup, headsign) in enumerate(calls):
            path.append([stop_index[sid], minutes(arrival) if arrival else None,
                         minutes(departure) if departure else None])
            # Some stops (including Aalborg Lufthavn) have a timetable but
            # no station point in the infrastructure snapshot.
            if not mode and sid not in names and sid.lstrip("0").startswith("860") and not line.startswith("Togbus"):
                label = stops[sid]["stop_name"].removesuffix(" St.")
                names[sid] = label
                urban_stops.setdefault(label, ["rail", stop_index[sid]])
            if mode and (mode == "metro" or sid not in names):
                label = re.sub(r"\s*\((?:Metro|(?:Odense )?Letbane)\)$", "", stops[sid]["stop_name"])
                label = label.removesuffix(" St.") + (" (Metro)" if mode == "metro" else " (Letbane)")
                names[sid] = label
                urban_stops.setdefault(label, [mode, stop_index[sid]])
            if mode == "metro":
                continue
            if sid not in names or i == len(calls)-1 or pickup == "1" or not departure:
                continue
            used.add(service)
            boards[names[sid]].append([minutes(departure), service, line, number,
                                       headsign or dest, len(paths), i])
        if mode == "metro":
            # Share the relative timetable across thousands of runs of the same pattern.
            used.add(service)
            start = path[0][2]
            relative = tuple((sid, a-start, d-start, headsign or dest, pickup != "1")
                             for (sid, a, d), (_, _, _, _, pickup, headsign) in zip(path, calls))
            metro.setdefault((line, dest, shape_id, relative), []).append([service, start])
            continue
        paths.append(path)
        shape_ids.append(shape_id)
    # Many trips share one polyline. Keep a single ordered copy of each route.
    shapes = {sid: [] for sid in set(shape_ids).union(urban_shapes) if sid}
    for r in rows("shapes"):
        sid = r["shape_id"]
        if sid in shapes:
            shapes[sid].append((int(r["shape_pt_sequence"]), float(r["shape_pt_lon"]),
                                float(r["shape_pt_lat"])))
    for sid, points in shapes.items():
        line = []
        for _, x, y in sorted(points):
            if not line or line[-1] != (x, y):
                line.append((x, y))
        shapes[sid] = line
    dates = set().union(*(calendars[s] for s in used))
    first, end = min(dates), max(dates)
    bits = {s: "".join("1" if first+timedelta(days=i) in calendars[s] else "0"
                       for i in range((end-first).days+1)) for s in sorted(used)}
    print(first, end, len(boards), "stations", sum(map(len, boards.values())), "calls")
    print("Unmatched:", sorted({s[0] for s in stations} - boards.keys()))
    return dict(first=str(first), last=str(end), calendars=bits, boards=boards,
                locations=locations, paths=paths, shapeIds=shape_ids, shapes=shapes,
                urbanStops=urban_stops, urbanShapes=urban_shapes,
                stationNames=[names.get(sid) for sid in stop_index],
                metro=[[*pattern, runs] for pattern, runs in metro.items()])


if __name__ == "__main__":
    path = Path(sys.argv[1]) if len(sys.argv)>1 else Path("data/schedule.zip")
    if len(sys.argv)==1:
        path.parent.mkdir(exist_ok=True)
        urlretrieve(URL, path)
    with zipfile.ZipFile(path) as archive:
        payload = build(archive)
    content = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    (MAP / "departures.json.gz").write_bytes(gzip.compress(content, mtime=0))
