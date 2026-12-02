#!/usr/bin/env python3
"""Draw numbered boxes on a scan so the locate step can be checked by eye.

A model-produced bounding box (for example a Sonnet draft) is only a draft:
open the output and confirm every box covers the whole record, including the
signature column and the margin, before reading. Labels are drawn as 7-segment
digits, so no font library is needed. Boxes are in pixels of the ORIGINAL scan.

Examples:
  python3 draw_boxes.py scan.jpg overview-boxes.jpg --box 100,1200,2400,320 --box 100,300,2400,200
  python3 draw_boxes.py scan.jpg overview-boxes.jpg --boxes-json boxes.json
boxes.json: [{"box": [x, y, w, h], "label": "record"}, ...]  or  [[x, y, w, h], ...]
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _img  # noqa: E402

COLORS = [(220, 30, 30), (30, 90, 220), (20, 150, 60), (220, 130, 0), (150, 40, 190)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("out", help="output image (.jpg/.png)")
    ap.add_argument("--box", action="append", default=[], metavar="x,y,w,h", help="box in original pixels (repeatable)")
    ap.add_argument("--boxes-json", help="JSON file with boxes")
    ap.add_argument("--max-side", type=int, default=_img.DEFAULT_MAX_SIDE, help="preview long side limit (default %(default)s)")
    ap.add_argument("--max-tokens", type=int, default=_img.DEFAULT_MAX_TOKENS, help="preview visual-token limit (default %(default)s)")
    ap.add_argument("--full-size", action="store_true", help="keep original size instead of fitting the limits")
    a = ap.parse_args()
    try:
        _img.need_engine()
        W, H = _img.size(a.image)
        boxes = []
        for t in a.box:
            boxes.append(_img.parse_box(t))
        if a.boxes_json:
            with open(a.boxes_json, encoding="utf-8") as f:
                for it in json.load(f):
                    boxes.append(_img.parse_box(",".join(str(v) for v in (it["box"] if isinstance(it, dict) else it))))
        if not boxes:
            raise _img.ToolError("give at least one --box or --boxes-json")
        boxes = [_img.clamp_box(b, W, H) for b in boxes]
        lw = max(3, round(max(W, H) / 500))
        th = max(24, round(max(W, H) / 70))
        outlines, rects = [], []
        for i, (x, y, w, h) in enumerate(boxes, 1):
            col = COLORS[(i - 1) % len(COLORS)]
            outlines.append((x, y, w, h, lw, col))
            lx, ly = x + lw + 2, max(0, y - th - 4)
            label = _img.text_rects(str(i), lx, ly, th, col)
            rects += [(lx - 4, ly - 3, lx + (th // 2 + 6) * len(str(i)) + 6, ly + th + 3, (255, 255, 255))] + label
        tmp = a.out + ".full.tmp.png"
        _img.draw_filled_rects(a.image, tmp, rects, outlines)
        try:
            if a.full_size:
                os.replace(tmp, a.out)
            else:
                _img.downscale_to_limits(tmp, a.out, a.max_side, a.max_tokens)
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
    except _img.ToolError as e:
        _img.die(str(e))
    print("wrote %s with %d box(es); numbers: %s" % (a.out, len(boxes), "; ".join("%d=%s" % (i, list(b)) for i, b in enumerate(boxes, 1))))


if __name__ == "__main__":
    main()
