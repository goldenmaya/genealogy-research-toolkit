#!/usr/bin/env python3
"""Generate the synthetic example: a placeholder "scan" (ruled table with scribbles and 7-segment
numbers), a reader output in Markdown and JSON, and review data. No real document is involved.

  python3 make_example.py            # writes into ./synthetic
"""
import json
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "skills", "handwritten-scan-reading", "scripts"))
import _img  # noqa: E402

OUT = os.path.join(HERE, "synthetic")
W, H = 1600, 700
INK = (40, 40, 60)
PAPER = (236, 230, 214)


def scribble(rng, x, y, w, h, words):
    """Wavy polylines that look like a word; returns draw commands for magick/Pillow-neutral rects."""
    rects = []
    cx = x
    for _ in range(words):
        n = rng.randint(4, 7)
        for i in range(n):
            px = cx + i * 9
            py = y + h // 2 + int(10 * ((i % 3) - 1)) + rng.randint(-3, 3)
            rects.append((px, py - rng.randint(6, 16), px + 3, py + rng.randint(2, 10), INK))
        cx += n * 9 + 16
    return rects


def main():
    os.makedirs(OUT, exist_ok=True)
    rng = random.Random(7)
    base = os.path.join(OUT, "blank.png")
    _img.need_engine()
    # blank page
    import subprocess
    if _img.HAVE_PIL:
        from PIL import Image
        Image.new("RGB", (W, H), PAPER).save(base)
    else:
        subprocess.run([_img._MAGICK, "-size", "%dx%d" % (W, H), "xc:rgb(%d,%d,%d)" % PAPER, base], check=True)
    cols = [60, 200, 420, 760, 900, 1250, 1540]
    rects, outlines = [], []
    for cx in cols:
        rects.append((cx, 80, cx + 2, 640, (90, 90, 90)))
    for ry in (80, 160, 360, 640):
        rects.append((60, ry, 1540, ry + 2, (90, 90, 90)))
    # printed header placeholders
    for i in range(len(cols) - 1):
        rects += [(cols[i] + 12, 110, cols[i] + 70 + 20 * i, 118, (110, 110, 110))]
    # record row: number, date, name, age, status words, note
    fields = [
        ("f01", "Record number", "12", (70, 210, 120, 60), "digits", "12"),
        ("f02", "Day", "7", (210, 210, 100, 60), "digits", "7"),
        ("f03", "Given name", "Alpha", (430, 210, 300, 60), "word", None),
        ("f04", "Age", "35", (770, 210, 100, 60), "digits", "35"),
        ("f05", "Class", "[...]", (910, 210, 300, 60), "word", None),
        ("f06", "Witness note", "Beta?", (1260, 210, 260, 60), "word", None),
    ]
    for fid, name, reading, (x, y, w, h), kind, digits in fields:
        if digits:
            rects += _img.text_rects(digits, x + 10, y + 8, 44, INK)
        else:
            rects += scribble(rng, x + 8, y, w - 16, h, 1)
    _img.draw_filled_rects(base, os.path.join(OUT, "placeholder-scan.png"), rects, outlines)
    os.remove(base)

    status = {"f01": "confident", "f02": "confident", "f03": "single", "f04": "disputed", "f05": "illegible", "f06": "single"}
    key = {"f01": True, "f02": False, "f03": True, "f04": True, "f05": False, "f06": False}
    reading = {"f01": "12", "f02": "7", "f03": "Alpha?", "f04": "{3|2}5", "f05": "[...]", "f06": "Beta?"}
    note = {"f01": "", "f02": "", "f03": "second letter unclear", "f04": "first digit open at the top, compared with the 3 in the date column",
            "f05": "ink faded, nothing to read", "f06": "last letter uncertain"}
    rows = ["| id | field | group | literal | status | key | crop x,y,w,h | zoomed | note |", "|---|---|---|---|---|---|---|---|---|"]
    jf = []
    for fid, name, _r, box, kind, _d in fields:
        rows.append("| %s | %s | row | %s | %s | %s | %s | x4 | %s |" % (
            fid, name, reading[fid], status[fid], "yes" if key[fid] else "no", ",".join(map(str, box)), note[fid]))
        jf.append({"id": fid, "name": name, "group": "row", "reading": reading[fid], "status": status[fid],
                   "key": key[fid], "crop": list(box), "kind": "field", "detail": note[fid], "model": "example-model"})
    md = ["# Reading, ID X-001", "Model: example-model (synthetic data). SHA-256: see passport.json", "", "## Fields", *rows, ""]
    with open(os.path.join(OUT, "reader-X-001.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(md))
    with open(os.path.join(OUT, "reader-X-001.json"), "w", encoding="utf-8") as f:
        json.dump({"id": "X-001", "model": "example-model", "fields": jf}, f, indent=1)
    # review data: every field carries its own verbatim source row
    mdrows = {l.split("|")[1].strip(): l.strip() for l in rows[2:]}
    rf = []
    for x in jf:
        y = dict(x)
        y["img"] = "fields/%s.jpg" % x["id"]
        y["source_row"] = mdrows[x["id"]]
        y.pop("crop")
        rf.append(y)
    data = {
        "schema": 1, "pageTitle": "Example review", "heading": "Example review (synthetic data)",
        "collection": "example", "readerModel": "example-model",
        "costNote": "Synthetic numbers for the example only.",
        "records": [{
            "id": "X-001", "tab": "Example record", "title": "Example record 12",
            "model": "example-model",
            "ctx": {"doc": "Placeholder table scan (synthetic).", "entry": "Row 12.",
                    "why": "Show how the review page works.",
                    "question": "What is written in each cell of row 12?"},
            "overview": {"img": "placeholder-scan.png", "caption": "Whole placeholder page."},
            "crops": [{"img": "placeholder-scan.png", "caption": "Record row with its header."}],
            "fields": rf,
            "cost": {"rows": [
                {"kind": "reader", "label": "In-context reader", "model": "example-model", "inp": 60, "cw5m": 150000, "cw1h": 0, "cr": 2500000, "out": 30000, "cost": 1.9},
                {"kind": "prep", "label": "Locate draft", "model": "example-model-small", "inp": 6, "cw5m": 35000, "cw1h": 0, "cr": 110000, "out": 1300, "cost": 0.1}]},
        }],
    }
    with open(os.path.join(OUT, "review-data.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    print("wrote", OUT)


if __name__ == "__main__":
    main()
