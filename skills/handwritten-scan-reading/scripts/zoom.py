#!/usr/bin/env python3
"""Zoom into unclear or key fields: crop boxes (original pixels) enlarged, in three tones.

Use it for every unclear or key place (name, date, age, number, class word, digits): zoom x3-x4 or
more, look at orig, gray and contrast, and compare letter and digit shapes with the same scribe's
hand elsewhere on the page. File names carry original-pixel coordinates and the scale:
  zoom-x300-y1410-w260-h70-s4-orig.png  (also -gray, -contrast)
Enlarging is capped so the result stays within the vision limits; the effective scale is reported.

Examples:
  python3 zoom.py scan.jpg work/R-001/zoom --box 300,1410,260,70 --scale 4
  python3 zoom.py scan.jpg work/R-001/zoom --box 300,1410,260,70 --box 120,1410,90,60 --scale 3 --pad 20
  # one crop per reader field, named by field id, for the review page:
  python3 zoom.py scan.jpg work/R-001/fields --fields-json reader-R-001.json --scale 3 --pad 30 --tones orig
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _img  # noqa: E402


def effective_scale(w, h, scale, max_side, max_tokens):
    s = scale
    while s > 1.0 and not _img.fits(round(w * s), round(h * s), max_side, max_tokens):
        s -= 0.05
    return max(1.0, round(s, 2))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("outdir")
    ap.add_argument("--box", action="append", default=[], metavar="x,y,w,h", help="box in original pixels (repeatable)")
    ap.add_argument("--fields-json", help="reader output JSON with fields[].crop = [x,y,w,h]; writes <outdir>/<field id>.jpg per field")
    ap.add_argument("--scale", type=float, default=4.0, help="enlargement factor (default %(default)s)")
    ap.add_argument("--pad", type=int, default=20, help="context pixels added on every side (default %(default)s)")
    ap.add_argument("--tones", default="orig,gray,contrast", help="comma list of orig,gray,contrast (default all)")
    ap.add_argument("--max-side", type=int, default=_img.DEFAULT_MAX_SIDE)
    ap.add_argument("--max-tokens", type=int, default=_img.DEFAULT_MAX_TOKENS)
    a = ap.parse_args()
    tones = [t.strip() for t in a.tones.split(",") if t.strip()]
    for t in tones:
        if t not in ("orig", "gray", "contrast"):
            _img.die("unknown tone %r" % t)
    out = []
    try:
        _img.need_engine()
        src = os.path.abspath(a.image)
        W, H = _img.size(src)
        os.makedirs(a.outdir, exist_ok=True)
        jobs = []
        for t in a.box:
            jobs.append((None, _img.parse_box(t)))
        if a.fields_json:
            with open(a.fields_json, encoding="utf-8") as f:
                d = json.load(f)
            flds = d.get("fields") if isinstance(d, dict) else d
            if flds is None and isinstance(d, dict):  # review-data style
                flds = [x for r in d.get("records", []) for x in r.get("fields", [])]
            for fld in flds or []:
                if fld.get("crop"):
                    jobs.append((_img.check_id(fld.get("id"), "field id"), tuple(int(v) for v in fld["crop"])))
        if not jobs:
            raise _img.ToolError("give --box or --fields-json")
        for fid, box in jobs:
            box = _img.pad_box(_img.clamp_box(box, W, H), a.pad, W, H)
            s = effective_scale(box[2], box[3], a.scale, a.max_side, a.max_tokens)
            rec = {"field": fid, "box": list(box), "scale_requested": a.scale, "scale": s, "files": []}
            for tone in tones:
                if fid:
                    name = "%s.jpg" % fid if len(tones) == 1 else "%s-%s.jpg" % (fid, tone)
                else:
                    name = "zoom-x%d-y%d-w%d-h%d-s%s-%s.png" % (box[0], box[1], box[2], box[3], ("%g" % s), tone)
                _img.render(src, box, _img.safe_join(a.outdir, name, "output name"), tone, s)
                rec["files"].append(name)
            if s < a.scale:
                rec["note"] = "scale reduced to stay within the vision limits"
            out.append(rec)
        with open(os.path.join(a.outdir, "zoom-manifest.json"), "w", encoding="utf-8") as f:
            json.dump({"original_sha256": _img.sha256(src), "engine": _img.engine_name(), "zooms": out}, f, indent=1)
    except _img.ToolError as e:
        _img.die(str(e))
    for r in out:
        print("%s box %s scale %g -> %s%s" % (r["field"] or "-", r["box"], r["scale"], ", ".join(r["files"]), "  (scale capped)" if r.get("note") else ""))


if __name__ == "__main__":
    main()
