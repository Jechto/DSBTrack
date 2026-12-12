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

    routes = {}
    bus_colours = "RØD BLÅ GRØN LILLA ORANGE GUL BRUN PINK TURKIS SORT AQUA".split()
    for r in rows("routes"):
        line = r["route_short_name"]
        if r["agency_id"] == "203" and line.upper() in bus_colours:
            line = "Togbus " + line.capitalize()
        elif r["route_type"] not in ("0", "2", "109") and line != "Togbus":
            continue
        routes[r["route_id"]] = line
    trips = {t["trip_id"]: (t["service_id"], routes[t["route_id"]],
                             t["trip_short_name"].lstrip("0"), t["trip_headsign"])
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
    by_stop = defaultdict(list)
    # The final call is arrival-only even on trips with an unspecified pickup rule.
    last = {}
    for r in rows("stop_times"):
        trip = r["trip_id"]
        if trip not in trips:
            continue
        seq = int(r["stop_sequence"])
        last[trip] = max(seq, last.get(trip, -1))
        if r["pickup_type"] == "1" or not r["departure_time"]:
            continue
        h, m, _ = map(int, r["departure_time"].split(":"))
        by_stop[r["stop_id"]].append((trip, seq, h*60+m, r["stop_headsign"]))

    boards = defaultdict(list)
    used = set()
    for sid, calls in by_stop.items():
        stop = stops[sid]
        x, y = float(stop["stop_lon"]), float(stop["stop_lat"])
        def distance(s):
            lon, lat = s[2]
            return ((lon-x)*63000)**2 + ((lat-y)*111320)**2
        candidates = [s for s in stations if distance(s) < 800**2]
        same = [s for s in candidates if key(s[0]) == key(stop["stop_name"])]
        matches = same or [s for s in candidates if distance(s) < 180**2]
        if not matches:
            continue
        name = min(matches, key=distance)[0]
        if not same:
            print("Nearby match:", stop["stop_name"], name)
        for trip, seq, minute, headsign in calls:
            service, line, number, dest = trips[trip]
            if seq == last[trip] or not calendars[service]:
                continue
            used.add(service)
            boards[name].append([minute, service, line, number, headsign or dest])
    dates = set().union(*(calendars[s] for s in used))
    first, end = min(dates), max(dates)
    bits = {s: "".join("1" if first+timedelta(days=i) in calendars[s] else "0"
                       for i in range((end-first).days+1)) for s in sorted(used)}
    print(first, end, len(boards), "stations", sum(map(len, boards.values())), "calls")
    print("Unmatched:", sorted({s[0] for s in stations} - boards.keys()))
    return dict(first=str(first), last=str(end), calendars=bits, boards=boards)


if __name__ == "__main__":
    path = Path(sys.argv[1]) if len(sys.argv)>1 else Path("data/schedule.zip")
    if len(sys.argv)==1:
        path.parent.mkdir(exist_ok=True)
        urlretrieve(URL, path)
    with zipfile.ZipFile(path) as archive:
        payload = build(archive)
    content = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    (MAP / "departures.json.gz").write_bytes(gzip.compress(content, mtime=0))
