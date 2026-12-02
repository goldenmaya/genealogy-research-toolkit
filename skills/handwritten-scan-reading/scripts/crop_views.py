#!/usr/bin/env python3
"""Prepare reading views of a scan: overview, record crop, header crop, in three tones.

Output directory layout:
  overview.jpg            whole scan fitted to the vision limits (structure only, never for reading key fields)
  orig/ gray/ contrast/   the same tiles in three tones (contrast = CLAHE with ImageMagick, autocontrast with Pillow)
  manifest.json           SHA-256 of the original, limits, every tile with coordinates and a self-check result

Regions come from --record / --header (original pixels, x,y,w,h). --margin enlarges --record on all
sides (set it to at least one text line). A region that exceeds the limits is cut into overlapping tiles;
a record should still be read whole whenever it fits. Without --record/--header the whole scan is tiled.
Tile file names carry original-pixel coordinates: record-x120-y1171-w1568-h900.jpg.

Self-check: every written tile is compared with the same area of the original (mean abs diff <= 3.0
and five 32x32 patches <= 8.0 on a 0..255 scale, JPEG q95 tolerance). Exit code 1 if any tile fails.

Examples:
  python3 crop_views.py scan.jpg work/R-001 --record 100,1200,2400,320 --header 100,300,2400,200 --margin 60
  python3 crop_views.py scan.jpg work/R-001            # tile the whole scan
  python3 crop_views.py scan.jpg work/R-001 --max-side 1568 --max-tokens 1568   # standard-tier limits
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _img  # noqa: E402

TONES = ("orig", "gray", "contrast")


def self_check(src, box, tile_path):
    x, y, w, h = box
    whole = _img.mean_abs_diff(tile_path, src, b_box=box)
    pw, ph = min(32, w), min(32, h)
    spots = [(0, 0), (w - pw, 0), (0, h - ph), (w - pw, h - ph), ((w - pw) // 2, (h - ph) // 2)]
    patch = max(_img.mean_abs_diff(tile_path, src, a_box=(a, b, pw, ph), b_box=(x + a, y + b, pw, ph)) for a, b in spots)
    return {"mean_abs_diff": round(whole, 2), "max_patch_diff": round(patch, 2), "ok": whole <= 3.0 and patch <= 8.0}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("outdir")
    ap.add_argument("--record", action="append", default=[], metavar="x,y,w,h", help="record box (repeatable)")
    ap.add_argument("--header", action="append", default=[], metavar="x,y,w,h", help="column header / section or month heading box (repeatable)")
    ap.add_argument("--margin", type=int, default=60, help="pixels added around each --record (default %(default)s; use >= one text line)")
    ap.add_argument("--max-side", type=int, default=_img.DEFAULT_MAX_SIDE, help="long-side limit in px (default %(default)s; 1568 for the standard tier)")
    ap.add_argument("--max-tokens", type=int, default=_img.DEFAULT_MAX_TOKENS, help="visual-token limit, ceil(w/28)*ceil(h/28) (default %(default)s; 1568 for the standard tier)")
    ap.add_argument("--overlap", type=float, default=0.15, help="tile overlap fraction when a region is cut (default %(default)s)")
    ap.add_argument("--quality", type=int, default=95, help="JPEG quality (default %(default)s)")
    ap.add_argument("--no-overview", action="store_true")
    a = ap.parse_args()
    try:
        _img.need_engine()
        src = os.path.abspath(a.image)
        W, H = _img.size(src)
        os.makedirs(a.outdir, exist_ok=True)
        for t in TONES:
            os.makedirs(os.path.join(a.outdir, t), exist_ok=True)
        regions = []
        for t in a.record:
            b = _img.parse_box(t)
            regions.append(("record", b, _img.pad_box(b, a.margin, W, H)))
        for t in a.header:
            b = _img.parse_box(t)
            regions.append(("header", b, _img.clamp_box(b, W, H)))
        if not regions:
            regions.append(("full", (0, 0, W, H), (0, 0, W, H)))
        manifest = {
            "original_sha256": _img.sha256(src), "original_size_px": [W, H],
            "exif_orientation": _img.exif_orientation(src), "engine": _img.engine_name(),
            "limits": {"max_side_px": a.max_side, "max_tokens": a.max_tokens, "overlap": a.overlap},
            "axes": "x to the right, y down from the top edge of the original raster; EXIF orientation not applied",
            "contrast_method": "CLAHE 25x25%+128+3 on gray (ImageMagick)" if _img._MAGICK else "autocontrast cutoff 2 on gray (Pillow)",
            "overview": None, "tiles": [],
        }
        if a.no_overview:
            pass
        else:
            ow, oh = _img.downscale_to_limits(src, os.path.join(a.outdir, "overview.jpg"), a.max_side, a.max_tokens)
            manifest["overview"] = {"file": "overview.jpg", "size_px": [ow, oh], "note": "structure only; not for reading key fields"}
        n_over = 0
        counters = {}
        for kind, requested, box in regions:
            counters[kind] = counters.get(kind, 0) + 1
            tag = kind if (len([r for r in regions if r[0] == kind]) == 1) else "%s%d" % (kind, counters[kind])
            tiles = _img.plan_tiles(box[2], box[3], a.max_side, a.max_tokens, a.overlap)
            for (dx, dy, tw, th) in tiles:
                tb = (box[0] + dx, box[1] + dy, tw, th)
                name = "%s-x%d-y%d-w%d-h%d.jpg" % (tag, tb[0], tb[1], tb[2], tb[3])
                for tone in TONES:
                    _img.render(src, tb, os.path.join(a.outdir, tone, name), tone, 1.0, a.quality)
                chk = self_check(src, tb, os.path.join(a.outdir, "orig", name))
                manifest["tiles"].append({
                    "file": name, "region": kind, "box": list(tb), "tokens": _img.tokens(tb[2], tb[3]),
                    "requested_box": list(requested), "split_region": len(tiles) > 1, "check": chk})
                if len(tiles) > 1:
                    n_over += 1
        manifest["autocheck_all_ok"] = all(t["check"]["ok"] for t in manifest["tiles"])
        with open(os.path.join(a.outdir, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=1, ensure_ascii=False)
    except _img.ToolError as e:
        _img.die(str(e))
    print("%s: %dx%d, %d tile(s), self-check %s%s" % (
        manifest["engine"], W, H, len(manifest["tiles"]), "OK" if manifest["autocheck_all_ok"] else "FAILED",
        "; WARNING: EXIF orientation %s" % manifest["exif_orientation"] if manifest["exif_orientation"] not in (None, 1) else ""))
    if n_over:
        print("note: a region was split into tiles; read each record whole in one tile where possible")
    sys.exit(0 if manifest["autocheck_all_ok"] else 1)


if __name__ == "__main__":
    main()
