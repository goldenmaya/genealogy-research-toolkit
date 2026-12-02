#!/usr/bin/env python3
"""Write a "passport" for a scan: SHA-256, size in bytes, format, pixel size, EXIF orientation.

The passport proves later that every crop and reading came from this exact file.
The original file is never modified. By default the file name is NOT recorded
(use a neutral --id instead); add --keep-name to store it.

Example:
  python3 scan_passport.py scan.jpg --id R-001 --source "reading room, scan 35" --out work/R-001/passport.json
"""
import argparse
import datetime
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _img  # noqa: E402

MAGIC = [(b"\xff\xd8\xff", "jpeg"), (b"\x89PNG\r\n\x1a\n", "png"), (b"II*\x00", "tiff"), (b"MM\x00*", "tiff"),
         (b"GIF8", "gif"), (b"%PDF", "pdf"), (b"RIFF", "webp-or-riff"), (b"\x00\x00\x00\x0cjP", "jpeg2000")]


def detect_format(path):
    with open(path, "rb") as f:
        head = f.read(16)
    for sig, name in MAGIC:
        if head.startswith(sig):
            return name
    return "unknown"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image", help="path to the scan (never modified)")
    ap.add_argument("--id", default="", help="neutral identifier for this scan, e.g. R-001")
    ap.add_argument("--source", default="", help="free-text provenance note (keep private data out)")
    ap.add_argument("--keep-name", action="store_true", help="record the file base name in the passport")
    ap.add_argument("--out", help="write JSON here (default: print to stdout)")
    a = ap.parse_args()
    try:
        if not os.path.isfile(a.image):
            raise _img.ToolError("file not found: %s" % a.image)
        p = {
            "id": a.id or None,
            "sha256": _img.sha256(a.image),
            "size_bytes": os.path.getsize(a.image),
            "format": detect_format(a.image),
            "width_px": None, "height_px": None, "exif_orientation": None,
            "source_note": a.source or None,
            "created_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "image_engine": _img.engine_name(),
        }
        if a.keep_name:
            p["file_name"] = os.path.basename(a.image)
        if p["format"] != "pdf":
            try:
                p["width_px"], p["height_px"] = _img.size(a.image)
                p["exif_orientation"] = _img.exif_orientation(a.image)
            except _img.ToolError as e:
                p["size_warning"] = str(e)
        if p["exif_orientation"] not in (None, 1):
            p["orientation_warning"] = ("EXIF orientation is %s: all coordinates in this toolkit are raw raster "
                                        "pixels and ignore EXIF; check that the displayed view is not rotated"
                                        % p["exif_orientation"])
    except _img.ToolError as e:
        _img.die(str(e))
    text = json.dumps(p, indent=1, ensure_ascii=False)
    if a.out:
        os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
        print("wrote %s (sha256 %s)" % (a.out, p["sha256"][:12]))
    else:
        print(text)


if __name__ == "__main__":
    main()
