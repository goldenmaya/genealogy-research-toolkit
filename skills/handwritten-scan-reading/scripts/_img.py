"""Shared image helpers for the toolkit scripts (not a CLI).

Backends, in order: Pillow (if installed), ImageMagick (`magick` or `convert`),
macOS `sips` (size only). All coordinates are pixels of the ORIGINAL raster,
x to the right, y down from the top edge, EXIF orientation is NOT applied.
"""
import hashlib
import math
import os
import re
import shutil
import subprocess
import sys

DEFAULT_MAX_SIDE = 2576      # high-resolution tier (Claude 4.7+ incl. Opus 5.5)
DEFAULT_MAX_TOKENS = 4784    # visual tokens, cost = ceil(w/28) * ceil(h/28)
PATCH = 28

try:  # optional
    from PIL import Image, ImageChops, ImageDraw, ImageOps, ImageStat
    HAVE_PIL = True
except ImportError:  # pragma: no cover
    Image = None
    HAVE_PIL = False

_MAGICK = shutil.which("magick") or shutil.which("convert")


class ToolError(Exception):
    """Expected, user-facing error (bad input, missing tool)."""


def die(msg):
    sys.stderr.write("error: %s\n" % msg)
    sys.exit(2)


def engine_name():
    if HAVE_PIL:
        return "Pillow"
    if _MAGICK:
        return "ImageMagick"
    return "none"


def need_engine():
    if not (HAVE_PIL or _MAGICK):
        raise ToolError("no image backend: install Pillow (pip install Pillow) or ImageMagick (`magick`)")


def _run(args):
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode != 0:
        raise ToolError("command failed: %s\n%s" % (" ".join(args[:4]), r.stderr.strip()[:400]))
    return r.stdout


SAFE_ID = re.compile(r"^[A-Za-z0-9._-]+$")


def check_id(value, what="id"):
    """Ids from JSON become file names: only letters, digits, dot, underscore, hyphen; no '.'/'..' alone."""
    if not isinstance(value, str) or not SAFE_ID.match(value) or value in (".", ".."):
        raise ToolError("unsafe %s %r (allowed: letters, digits, '.', '_', '-')" % (what, value))
    return value


def safe_join(base, rel, what="path"):
    """Join a relative path from untrusted JSON onto `base`.

    Rejects absolute paths, drive letters, backslashes, NUL, '..' components, and anything whose
    realpath leaves realpath(base) (symlinks included). Returns the joined path.
    """
    if not isinstance(rel, str) or not rel or "\0" in rel or "\\" in rel:
        raise ToolError("unsafe %s %r" % (what, rel))
    if os.path.isabs(rel) or re.match(r"^[A-Za-z]:", rel):
        raise ToolError("unsafe %s %r: absolute paths are not allowed" % (what, rel))
    if ".." in rel.split("/"):
        raise ToolError("unsafe %s %r: '..' is not allowed" % (what, rel))
    joined = os.path.join(base, rel)
    rb, rp = os.path.realpath(base), os.path.realpath(joined)
    if rp != rb and not rp.startswith(rb + os.sep):
        raise ToolError("unsafe %s %r: resolves outside %s" % (what, rel, base))
    return joined


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def tokens(w, h):
    """Visual tokens of a w x h image on the high-resolution tier."""
    return math.ceil(w / PATCH) * math.ceil(h / PATCH)


def fits(w, h, max_side=DEFAULT_MAX_SIDE, max_tokens=DEFAULT_MAX_TOKENS):
    return max(w, h) <= max_side and tokens(w, h) <= max_tokens


def parse_box(text):
    """'x,y,w,h' -> (x, y, w, h) ints. An optional ':label' suffix is returned by parse_labeled_box."""
    try:
        v = [int(round(float(p))) for p in text.split(",")]
    except ValueError:
        raise ToolError("bad box %r, expected x,y,w,h in pixels" % text)
    if len(v) != 4 or v[2] <= 0 or v[3] <= 0:
        raise ToolError("bad box %r, expected x,y,w,h with positive w and h" % text)
    return tuple(v)


def parse_labeled_box(text):
    if ":" in text:
        box, label = text.split(":", 1)
    else:
        box, label = text, ""
    return parse_box(box), label


def clamp_box(box, W, H):
    x, y, w, h = box
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(W, x + w), min(H, y + h)
    if x1 <= x0 or y1 <= y0:
        raise ToolError("box %s lies outside the image %dx%d" % (list(box), W, H))
    return (x0, y0, x1 - x0, y1 - y0)


def pad_box(box, pad, W, H):
    x, y, w, h = box
    return clamp_box((x - pad, y - pad, w + 2 * pad, h + 2 * pad), W, H)


def size(path):
    """(width, height) of the raw raster."""
    if not os.path.isfile(path):
        raise ToolError("file not found: %s" % path)
    if HAVE_PIL:
        try:
            with Image.open(path) as im:
                return im.size
        except Exception as e:
            raise ToolError("cannot open image %s: %s" % (path, e))
    if _MAGICK:
        out = _run([_MAGICK, "identify", "-format", "%w %h", path + "[0]"]).split()
        return int(out[0]), int(out[1])
    if os.path.exists("/usr/bin/sips"):
        o = _run(["/usr/bin/sips", "-g", "pixelWidth", "-g", "pixelHeight", path])
        v = {l.split(":")[0].strip(): int(l.split(":")[1]) for l in o.splitlines() if "pixel" in l}
        return v["pixelWidth"], v["pixelHeight"]
    raise ToolError("no image backend available")


def exif_orientation(path):
    """EXIF orientation tag (1 = normal) or None if unknown."""
    try:
        if HAVE_PIL:
            with Image.open(path) as im:
                return im.getexif().get(0x0112, 1)
        if _MAGICK:
            o = _run([_MAGICK, "identify", "-format", "%[orientation]", path + "[0]"]).strip()
            return {"TopLeft": 1, "TopRight": 2, "BottomRight": 3, "BottomLeft": 4, "LeftTop": 5,
                    "RightTop": 6, "RightBottom": 7, "LeftBottom": 8}.get(o, 1 if o in ("", "Undefined") else None)
    except ToolError:
        return None
    return None


def render(src, box, dst, mode="orig", scale=1.0, quality=95, max_side=None):
    """Crop `box` (original pixels) from src and write dst.

    mode: orig | gray | contrast. scale>1 enlarges with Lanczos.
    contrast = CLAHE on gray (ImageMagick) or autocontrast (Pillow-only).
    Returns (out_w, out_h).
    """
    need_engine()
    x, y, w, h = box
    ow, oh = max(1, round(w * scale)), max(1, round(h * scale))
    if HAVE_PIL and (mode != "contrast" or not _MAGICK):
        with Image.open(src) as im:
            c = im.convert("RGB").crop((x, y, x + w, y + h))
        if mode in ("gray", "contrast"):
            c = ImageOps.grayscale(c)
        if mode == "contrast":
            c = ImageOps.autocontrast(c, cutoff=2)
        if (ow, oh) != (w, h):
            c = c.resize((ow, oh), Image.LANCZOS)
        if dst.lower().endswith((".jpg", ".jpeg")):
            c.convert("RGB" if mode == "orig" else "L").save(dst, quality=quality)
        else:
            c.save(dst)
        return ow, oh
    if not _MAGICK:
        raise ToolError("contrast view needs ImageMagick or Pillow")
    args = [_MAGICK, src + "[0]", "-crop", "%dx%d+%d+%d" % (w, h, x, y), "+repage"]
    if mode in ("gray", "contrast"):
        args += ["-colorspace", "Gray"]
    if (ow, oh) != (w, h):
        args += ["-filter", "Lanczos", "-resize", "%dx%d!" % (ow, oh)]
    if mode == "contrast":
        args += ["-clahe", "25x25%+128+3"]
    args += ["-quality", str(quality), dst]
    _run(args)
    return ow, oh


def downscale_to_limits(src, dst, max_side, max_tokens, quality=90):
    """Whole-image preview that fits the limits. Returns (w, h)."""
    W, H = size(src)
    s = 1.0
    while True:
        w, h = max(1, round(W * s)), max(1, round(H * s))
        if fits(w, h, max_side, max_tokens):
            break
        s *= 0.97
    render(src, (0, 0, W, H), dst, "orig", scale=s, quality=quality)
    return w, h


def mean_abs_diff(a_path, b_path, b_box=None, a_box=None):
    """Mean absolute difference (0..255) between region a_box of image A and b_box of image B."""
    need_engine()
    if HAVE_PIL:
        with Image.open(a_path) as a, Image.open(b_path) as b:
            A = a.convert("RGB")
            B = b.convert("RGB")
            if a_box:
                x, y, w, h = a_box
                A = A.crop((x, y, x + w, y + h))
            if b_box:
                x, y, w, h = b_box
                B = B.crop((x, y, x + w, y + h))
            if A.size != B.size:
                return 255.0
            return sum(ImageStat.Stat(ImageChops.difference(A, B)).mean) / 3
    def sel(p, box):
        if not box:
            return [p + "[0]"]
        x, y, w, h = box
        return [p + "[0]", "-crop", "%dx%d+%d+%d" % (w, h, x, y), "+repage"]
    args = [_MAGICK, "(", *sel(a_path, a_box), ")", "(", *sel(b_path, b_box), ")",
            "-compose", "difference", "-composite", "-colorspace", "Gray",
            "-format", "%[fx:mean*255]", "info:"]
    try:
        return float(_run(args).strip())
    except ValueError:
        return 255.0


def plan_axis(total, tile, overlap):
    """Start offsets covering `total` with tiles of size `tile` and overlap fraction."""
    if tile >= total:
        return [0]
    n = math.ceil((total - tile) / (tile * (1 - overlap))) + 1
    return [round(i * (total - tile) / (n - 1)) for i in range(n)]


def plan_tiles(w, h, max_side=DEFAULT_MAX_SIDE, max_tokens=DEFAULT_MAX_TOKENS, overlap=0.15):
    """Tiles (dx, dy, tw, th) relative to a w x h region, each within the limits."""
    if fits(w, h, max_side, max_tokens):
        return [(0, 0, w, h)]
    tw = min(w, max_side)
    cols = math.ceil(tw / PATCH)
    th = min(h, max_side, (max_tokens // cols) * PATCH)
    if th < PATCH:
        raise ToolError("limits too small for this region")
    xs = plan_axis(w, tw, overlap)
    ys = plan_axis(h, th, overlap)
    return [(x, y, tw, th) for y in ys for x in xs]


def draw_filled_rects(src_path, dst, rects, outlines, quality=90):
    """Draw outlines (x,y,w,h,width,(r,g,b)) and filled rects (x0,y0,x1,y1,(r,g,b)) onto an image."""
    need_engine()
    if HAVE_PIL:
        with Image.open(src_path) as im:
            im = im.convert("RGB")
        d = ImageDraw.Draw(im)
        for (x, y, w, h, lw, col) in outlines:
            d.rectangle((x, y, x + w, y + h), outline=col, width=lw)
        for (x0, y0, x1, y1, col) in rects:
            d.rectangle((x0, y0, x1, y1), fill=col)
        im.save(dst, quality=quality)
        return
    args = [_MAGICK, src_path + "[0]"]
    for (x, y, w, h, lw, col) in outlines:
        args += ["-fill", "none", "-stroke", "rgb(%d,%d,%d)" % col, "-strokewidth", str(lw),
                 "-draw", "rectangle %d,%d %d,%d" % (x, y, x + w, y + h)]
    args += ["-stroke", "none"]
    for (x0, y0, x1, y1, col) in rects:
        args += ["-fill", "rgb(%d,%d,%d)" % col, "-draw", "rectangle %d,%d %d,%d" % (x0, y0, x1, y1)]
    args += ["-quality", str(quality), dst]
    _run(args)


# 7-segment digits drawn with rectangles: works without any font library.
_SEG = {
    "0": "abcdef", "1": "bc", "2": "abdeg", "3": "abcdg", "4": "bcfg",
    "5": "acdfg", "6": "acdefg", "7": "abc", "8": "abcdefg", "9": "abcdfg",
}


def digit_rects(ch, x, y, hgt, col):
    """Rectangles that draw one digit with its top-left at (x, y) and height hgt."""
    wid = hgt // 2
    t = max(2, hgt // 8)
    half = hgt // 2
    seg = {
        "a": (x, y, x + wid, y + t),
        "b": (x + wid - t, y, x + wid, y + half),
        "c": (x + wid - t, y + half, x + wid, y + hgt),
        "d": (x, y + hgt - t, x + wid, y + hgt),
        "e": (x, y + half, x + t, y + hgt),
        "f": (x, y, x + t, y + half),
        "g": (x, y + half - t // 2, x + wid, y + half + (t + 1) // 2),
    }
    return [seg[s] + (col,) for s in _SEG.get(ch, "")], wid + t


def text_rects(txt, x, y, hgt, col):
    out = []
    for ch in txt:
        r, adv = digit_rects(ch, x, y, hgt, col)
        out += r
        x += adv + max(2, hgt // 6)
    return out
