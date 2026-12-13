"""Split saved Danish SIRI-ET snapshots into local rail-only preview files.

Input may be a mixed-operator snapshot from the Transitous Danish source.
No network access, production credentials or Kafka writes.
"""
import argparse
from datetime import datetime
from pathlib import Path
import xml.etree.ElementTree as ET

OUTPUT = Path(__file__).resolve().parents[1] / "data" / "regional"
SIRI = "{http://www.siri.org.uk/siri}"
DATASETS = {"NT": "787", "DSB Vores Tog": "789", "Skånetrafiken": "800"}


def split(path):
    # Keep one journey in memory at a time. Drop unrelated bus traffic.
    frames = {}
    timestamp = None
    with path.open("rb") as source:
        for _, element in ET.iterparse(source):
            element.tag = element.tag.removeprefix(SIRI)
            if element.tag == "ResponseTimestamp" and timestamp is None and element.text:
                timestamp = element.text
            if element.tag != "EstimatedVehicleJourney":
                continue
            dataset = DATASETS.get(element.findtext("OperatorRef"))
            if not dataset or (dataset == "787" and element.findtext("ProductCategoryRef") != "065"):
                element.clear()
                continue
            frames.setdefault(dataset, ET.Element("EstimatedJourneyVersionFrame")).append(element)
    if not timestamp:
        raise ValueError(f"{path}: missing response timestamp")
    instant = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    if instant.tzinfo is None:
        raise ValueError(f"{path}: missing timezone")
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for dataset, frame in frames.items():
        root = ET.Element("Siri", xmlns=SIRI[1:-1])
        service = ET.SubElement(root, "ServiceDelivery")
        ET.SubElement(service, "ResponseTimestamp").text = timestamp
        ET.SubElement(service, "EstimatedTimetableDelivery").append(frame)
        dest = OUTPUT / f"{dataset}-{int(instant.timestamp()*1000)}.xml"
        ET.ElementTree(root).write(dest, encoding="utf-8", xml_declaration=True)
        print(timestamp, dataset, len(frame), "journeys")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshots", type=Path, nargs="+")
    for snapshot in parser.parse_args().snapshots:
        split(snapshot)
