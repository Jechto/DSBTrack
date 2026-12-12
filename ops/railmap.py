"""Refresh the static map snapshot from Banedanmark's public ArcGIS layers."""
import json
import re
from collections import defaultdict
from math import cos, radians
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

OUT = Path(__file__).resolve().parents[1] / "web" / "map"


def fetch(layer, fields, folder="OD"):
    url = f"https://gis.bane.dk/server/rest/services/{folder}/{layer}_OD/FeatureServer/0/query?"
    count = json.load(urlopen(url + "where=1%3D1&returnCountOnly=true&f=json", timeout=60))["count"]
    rows = []
    seen = set()
    while len(rows) < count:
        params = dict(where="1=1", outFields="OBJECTID," + fields, outSR=4326,
                      orderByFields="OBJECTID", geometryPrecision=6, f="geojson",
                      resultOffset=len(rows), resultRecordCount=1000)
        batch = json.load(urlopen(url + urlencode(params), timeout=90))["features"]
        if not batch:
            raise ValueError(f"Incomplete layer {layer}")
        for feature in batch:
            props = feature["properties"]
            seen.add(props["OBJECTID"])
            geom = feature["geometry"]
            if geom:
                rows.append([*(props[k] for k in fields.split(",")), geom["coordinates"]])
            else:
                rows.append(None)
    if len(seen) != count:
        raise ValueError(f"Layer changed while fetching {layer}")
    print(layer, count, rows[0].__str__()[:180], flush=True)
    return [r for r in rows if r]


def block_markers(tracks):
    # Index short rail segments in 0.001 degree cells. Signal posts sit beside the rails.
    grid = defaultdict(list)
    for number, kind, status, _, category, points in tracks:
        if status != "I drift":
            continue
        for a, b in zip(points, points[1:]):
            for x in range(int(min(a[0], b[0])*1000), int(max(a[0], b[0])*1000)+1):
                for y in range(int(min(a[1], b[1])*1000), int(max(a[1], b[1])*1000)+1):
                    grid[x, y].append((number, a, b))

    def snap(point, track):
        lon, lat = point
        scale = cos(radians(lat))
        best, result = float("inf"), None
        for x in range(int(lon*1000)-1, int(lon*1000)+2):
            for y in range(int(lat*1000)-1, int(lat*1000)+2):
                for number, a, b in grid[x, y]:
                    if track and number != track:
                        continue
                    dx, dy = (b[0]-a[0])*scale, b[1]-a[1]
                    t = ((lon-a[0])*scale*dx + (lat-a[1])*dy) / (dx*dx + dy*dy or 1)
                    t = max(0, min(1, t))
                    px, py = a[0]+t*dx/scale, a[1]+t*dy
                    distance = ((px-lon)*scale)**2 + (py-lat)**2
                    if distance < best and distance < (10/111320)**2:
                        best, result = distance, [round(px, 7), round(py, 7)]
        return result

    signals = fetch("SIGNALER", "TYPE,NUMMER,SPORNR,STATUS_TEXT,STRK_NAVN,KM")
    for kind, number, track, status, place, km, point in signals:
        if status != "I drift" or kind not in {"AM", "AM/DS", "I", "U", "VI", "VU"}:
            continue
        pos = snap(point, track)
        if pos:
            yield [kind, number, track, place, km, pos]
    for desc, status, place, point in fetch("SIK_AFSMRK", "DESCRIPT,STATUS_TEXT,STRK_NAVN", "ORG"):
        if status not in (None, "I drift") or not re.match(r"^(?:ETCS-stopmærke|(?:Lille )?afsnitsmærke)", desc or "", re.I):
            continue
        match = re.search(r"\b(?:Sp:|spor )\s*([\w.]+)", desc, re.I)
        track = match[1] if match else None
        pos = snap(point, track)
        if pos:
            yield ["ETCS", desc, track, place, None, pos]


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    snapshot = dict(stations=fetch("STATIONER", "NAVN,FORKORTELSE"),
                    platforms=fetch("FOR_PERRONER", "BGV_NR"),
                    tracks=fetch("BASISSPOR", "SPORNUMMER,SPORTYPETEKST,SPORSTATUS,RELEASE,SPORKATEGORITEKST"))
    snapshot["markers"] = list(block_markers(snapshot["tracks"]))
    (OUT / "rail.json").write_text(json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False), encoding="utf8")
