#!/usr/bin/env python3
"""Move ELAR scans from the browser's download folder into a case folder and
write a manifest.

The in-page downloader (elar_inpage.js) hands every stitched scan to the
browser's normal download, so the files land in the user's download folder
(for example ~/Downloads). This script:

  1. finds files named <stem><NNNN>.jpg (NNNN = the number in the site's
     file name; on the first site tested the first file was _0000, so the
     number equals the viewer index; pass --first when the first file's
     number is not 0), including browser duplicates such as "<name> (1).jpg";
  2. checks that each one is a complete, decodable-looking JPEG and reads its
     pixel size from the JPEG header;
  3. moves the good ones into the case folder (name sanitized for the file
     system, non-Latin letters kept); a file already in the case folder that is
     broken or below --min-long / --min-side is replaced by a good new download
     of the same index; a valid file there is kept unless --overwrite is given,
     and the new downloads skipped that way are reported as skipped_existing;
     with --overwrite a candidate identical to the file in the case folder
     (same SHA-256) or older than it is never installed;
     after an index is settled in this pack (a new file installed, or with
     --overwrite the file in the case folder kept), the other copies of it in
     the download folder (older browser duplicates, stale or broken copies) are
     moved into <downloads>/_duplicates/ so that no later run can pick them;
     the broken ones among them are listed as invalid_set_aside; the downloads
     of an index in skipped_existing stay where they are, for a later
     --overwrite;
  4. reports which indices are missing, invalid or unexpected;
  5. writes manifest.json (source, case title, declared and received counts,
     zoom level, per-file size, bytes and SHA-256, UTC time).

Standard library only. Exit codes: 0 complete, 1 incomplete or invalid
files, 2 argument or file system error (reported in one line, no traceback).

Example:
  python3 elar_pack.py --downloads "<Chrome's download folder>" --stem "ABC_" --count 201 \
      --dest "~/Documents/Archive/<case title>" --title "<case title>" \
      --source "<URL of the case's file list>" --level 13 --min-long 6000
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import os
import re
import shutil
import sys
import unicodedata
from pathlib import Path

_FORBIDDEN = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_DUP_SUFFIX = re.compile(r"^(?P<base>.*?)(?: \((?P<n>\d+)\))?(?P<ext>\.jpe?g)$", re.IGNORECASE)


def sanitize_name(name: str, max_len: int = 150) -> str:
    """Make a single path component safe on macOS, Windows and Linux.

    Keeps letters of any script (Cyrillic included), digits, spaces and
    common punctuation; replaces reserved characters with '_', collapses
    whitespace, strips leading/trailing dots and spaces, NFC-normalizes.
    """
    s = unicodedata.normalize("NFC", str(name))
    s = re.sub(r"\s+", " ", s)
    s = _FORBIDDEN.sub("_", s).strip(" .")
    if not s:
        s = "_"
    if s.upper().split(".")[0] in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
                                   *(f"LPT{i}" for i in range(1, 10))}:
        s = "_" + s
    if len(s) > max_len:
        s = s[:max_len].rstrip(" .")
    return s


def parse_index(filename: str, stem: str, pad: int = 4) -> tuple[int, int] | None:
    """Return (index, duplicate_number) for '<stem>NNNN.jpg' or
    '<stem>NNNN (k).jpg'; None when the name does not belong to the case."""
    fn = unicodedata.normalize("NFC", filename)
    stem = unicodedata.normalize("NFC", stem)
    m = _DUP_SUFFIX.match(fn)
    if not m:
        return None
    base = m.group("base")
    if not base.startswith(stem):
        return None
    digits = base[len(stem):]
    if not re.fullmatch(r"\d{%d,}" % pad, digits):
        return None
    return int(digits), int(m.group("n") or 0)


def jpeg_info(path: Path) -> dict:
    """Validate a JPEG file structurally and return its size.

    Checks the SOI marker, walks the marker segments to the SOF header and
    requires the EOI marker at the end of the file (after trailing zero
    padding, if any). Raises ValueError when the file is not a complete JPEG.
    """
    data = path.read_bytes()
    if len(data) < 4 or data[0:2] != b"\xff\xd8":
        raise ValueError("not a JPEG (no SOI marker)")
    if data.rstrip(b"\x00")[-2:] != b"\xff\xd9":
        raise ValueError("truncated JPEG (no EOI marker)")
    i = 2
    n = len(data)
    while i + 9 < n:
        if data[i] != 0xFF:
            i += 1
            continue
        m = data[i + 1]
        if m == 0xFF:
            i += 1
            continue
        if m in (0xD8, 0x01) or 0xD0 <= m <= 0xD7:
            i += 2
            continue
        seg_len = (data[i + 2] << 8) | data[i + 3]
        if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
            h = (data[i + 5] << 8) | data[i + 6]
            w = (data[i + 7] << 8) | data[i + 8]
            if not w or not h:
                raise ValueError("zero image size")
            return {"width": w, "height": h, "bytes": n, "sha256": hashlib.sha256(data).hexdigest()}
        if seg_len < 2:
            raise ValueError("corrupt marker segment")
        i += 2 + seg_len
    raise ValueError("no SOF header")


def collect(downloads: Path, stem: str, pad: int) -> dict[int, list[tuple[int, Path]]]:
    """Map index -> [(duplicate_number, path), ...] for matching files."""
    found: dict[int, list[tuple[int, Path]]] = {}
    for p in sorted(downloads.iterdir()):
        if not p.is_file():
            continue
        r = parse_index(p.name, stem, pad)
        if r is None:
            continue
        idx, dup = r
        found.setdefault(idx, []).append((dup, p))
    return found


def completeness(indices, count: int, first: int = 0) -> dict:
    """Missing and unexpected indices for an expected range first..first+count-1."""
    expected = set(range(first, first + count))
    have = set(indices)
    return {"missing": sorted(expected - have), "unexpected": sorted(have - expected)}


def build_manifest(*, source: str, title: str, level, declared: int, files: list[dict],
                   missing: list[int], invalid: list[dict], now: str | None = None) -> dict:
    sizes = sorted({(f["width"], f["height"]) for f in files})
    return {
        "tool": "elar-archive/elar_pack.py",
        "created_utc": now or _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": source,
        "title": title,
        "deep_zoom_level": level,
        "declared_files": declared,
        "received_files": len(files),
        "complete": not missing and not invalid and len(files) == declared,
        "missing_indices": missing,
        "invalid": invalid,
        "pixel_sizes": [f"{w}x{h}" for w, h in sizes],
        "total_bytes": sum(f["bytes"] for f in files),
        "files": files,
    }


def _check(info: dict, min_side: int, min_long: int = 0) -> str | None:
    """Reason why a structurally valid JPEG is still rejected, or None.

    min_long checks the longer side: ELAR normalizes every file's long side to
    the same value, so it suits single pages and two-page spreads alike.
    """
    if min_long and max(info["width"], info["height"]) < min_long:
        return f"too small {info['width']}x{info['height']} (long side under {min_long})"
    if min_side and min(info["width"], info["height"]) < min_side:
        return f"too small {info['width']}x{info['height']} (short side under {min_side})"
    return None


def _place(src: Path, target: Path) -> None:
    """Move src to target, replacing target atomically if it exists.

    The file is first moved next to the target (this may copy across volumes),
    then renamed over it, so a failed copy never destroys the old file.
    """
    tmp = target.with_name(target.name + ".part")
    shutil.move(str(src), str(tmp))
    os.replace(tmp, target)


DUPLICATES_DIR = "_duplicates"


def _set_aside(p: Path, downloads: Path) -> str:
    """Move a download-folder copy that must not be used into <downloads>/_duplicates/.

    Never overwrites: a name already taken there gets " (dup k)" before the extension.
    Returns the name under _duplicates/.
    """
    d = downloads / DUPLICATES_DIR
    d.mkdir(exist_ok=True)
    target = d / p.name
    k = 1
    while target.exists():
        target = d / f"{p.stem} (dup {k}){p.suffix}"
        k += 1
    shutil.move(str(p), str(target))
    return target.name


def pack(downloads: Path, dest: Path, stem: str, count: int, *, first: int = 0, pad: int = 4,
         source: str = "", title: str = "", level=None, min_side: int = 0, min_long: int = 0,
         dry_run: bool = False, overwrite: bool = False) -> dict:
    if not dry_run:
        dest.mkdir(parents=True, exist_ok=True)
    found = collect(downloads, stem, pad)
    invalid: list[dict] = []
    moved: dict[int, dict] = {}
    bad_dest: set[int] = set()   # indices whose file in dest is broken or too small
    skipped: list[int] = []      # valid downloads not used: a valid file is already in dest (no --overwrite)
    set_aside: list[str] = []    # copies moved into <downloads>/_duplicates/
    stale: list[int] = []        # --overwrite: a valid copy skipped as identical to or older than the dest file
    invalid_aside: list[dict] = []   # broken or too-small download copies of an index settled with a good file

    # Files already in the destination count as received (re-runs, top-ups),
    # under the same checks as new downloads.
    if dest.is_dir():
        for p in sorted(dest.iterdir()):
            r = parse_index(p.name, stem, pad) if p.is_file() else None
            if not r or r[1] != 0:
                continue
            try:
                info = jpeg_info(p)
                reason = _check(info, min_side, min_long)
            except (ValueError, OSError) as e:
                info, reason = None, str(e) or type(e).__name__
            if reason:
                invalid.append({"index": r[0], "name": p.name, "error": reason, "where": "dest"})
                bad_dest.add(r[0])
            else:
                moved[r[0]] = {"index": r[0], "name": p.name, **info}

    for idx, cands in sorted(found.items()):
        if idx in moved and not overwrite:
            skipped.append(idx)
            continue
        existing = moved.get(idx)           # a valid file already in the case folder (only with --overwrite here)
        existing_mtime = None
        if existing is not None:
            try:
                existing_mtime = (dest / existing["name"]).stat().st_mtime
            except OSError:
                existing_mtime = None
        placed = None                       # path of the candidate installed for this index
        settled = existing is not None      # the index has a good file: leftover copies are set aside
        skipped_valid = False               # a valid candidate was skipped as identical or older (--overwrite)
        cand_invalid: list[dict] = []       # broken or too-small candidates of this index
        # Newest valid candidate wins (browser duplicates carry " (k)").
        for dup, p in sorted(cands, key=lambda c: (c[1].stat().st_mtime, c[0]), reverse=True):
            try:
                info = jpeg_info(p)
                reason = _check(info, min_side, min_long)
            except (ValueError, OSError) as e:
                info, reason = None, str(e) or type(e).__name__
            if reason:
                cand_invalid.append({"index": idx, "name": p.name, "error": reason, "where": "downloads"})
                continue
            if existing is not None:
                # --overwrite never installs the same bytes again or a copy older than the file in the case folder.
                if info["sha256"] == existing["sha256"]:
                    skipped_valid = True
                    continue
                if existing_mtime is not None and p.stat().st_mtime < existing_mtime:
                    skipped_valid = True
                    continue
            target_name = sanitize_name(f"{stem}{idx:0{pad}d}.jpg")
            target = dest / target_name
            if not dry_run:
                # Replace only a file known to be broken or too small, or with --overwrite.
                if target.exists() and not (overwrite or idx in bad_dest):
                    invalid.append({"index": idx, "name": p.name, "where": "downloads",
                                    "error": f"{target_name} already exists in the case folder; not replaced "
                                             "(use --overwrite)"})
                    break
                try:
                    _place(p, target)
                except OSError as e:
                    invalid.append({"index": idx, "name": p.name, "where": "move",
                                    "error": f"cannot move into the case folder: {e.strerror or e}"})
                    break
            moved[idx] = {"index": idx, "name": target_name, **info}
            placed, settled = p, True
            break
        if existing is not None and placed is None and skipped_valid:
            stale.append(idx)
        # Broken candidates: a problem only while the index has no good file.
        (invalid_aside if settled else invalid).extend(cand_invalid)
        # The other copies of a settled index must never be picked by a later run.
        if settled and not dry_run:
            for _, p in cands:
                if p != placed and p.exists():
                    try:
                        set_aside.append(_set_aside(p, downloads))
                    except OSError as e:
                        invalid.append({"index": idx, "name": p.name, "where": "downloads",
                                        "error": f"cannot move aside into {DUPLICATES_DIR}/: {e.strerror or e}"})

    # A broken file in the case folder is no longer a problem once a good download replaced it.
    invalid = [i for i in invalid if not (i["where"] == "dest" and i["index"] in moved)]
    comp = completeness(moved.keys(), count, first)
    files = [moved[i] for i in sorted(moved)]
    manifest = build_manifest(source=source, title=title, level=level, declared=count, files=files,
                              missing=comp["missing"], invalid=invalid)
    manifest["skipped_existing"] = skipped
    if set_aside:
        manifest["duplicates_set_aside"] = sorted(set_aside)
    if stale:
        manifest["overwrite_skipped_stale"] = stale
    if invalid_aside:
        manifest["invalid_set_aside"] = invalid_aside
    if comp["unexpected"]:
        manifest["unexpected_indices"] = comp["unexpected"]
    if not dry_run:
        tmp = dest / "manifest.json.tmp"
        tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, dest / "manifest.json")
    return manifest


class _Parser(argparse.ArgumentParser):
    """Argument errors as one line on stderr (no usage dump), exit 2."""

    def error(self, message):
        sys.stderr.write(f"error: {message}\n")
        sys.exit(2)


def main(argv=None) -> int:
    ap = _Parser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--downloads", default=str(Path.home() / "Downloads"),
                    help="browser download folder: the download_directory printed by elar_check_chrome.py "
                         "(default ~/Downloads)")
    ap.add_argument("--dest", required=True, help="case folder (created if missing); last component is sanitized")
    ap.add_argument("--stem", required=True, help="file name before the zero-padded index, e.g. 'ABC_'")
    ap.add_argument("--count", type=int, required=True, help="number of files the site declares")
    ap.add_argument("--first", type=int, default=0,
                    help="number in the first file's name (default 0, as observed on the first site tested)")
    ap.add_argument("--pad", type=int, default=4, help="digits in the index (default 4)")
    ap.add_argument("--title", default="", help="case title for the manifest")
    ap.add_argument("--source", default="", help="URL of the case's file list for the manifest")
    ap.add_argument("--level", type=int, default=None, help="Deep Zoom level that was saved")
    ap.add_argument("--min-side", type=int, default=0, help="reject images whose shorter side is smaller")
    ap.add_argument("--min-long", type=int, default=0,
                    help="reject images whose longer side is smaller (recommended: ELAR normalizes the long side, "
                         "so one value fits single pages and spreads)")
    ap.add_argument("--dry-run", action="store_true", help="report only: create, move and write nothing")
    ap.add_argument("--overwrite", action="store_true",
                    help="replace valid files already in the case folder with new downloads (never with a copy "
                         "identical to or older than the file there)")
    a = ap.parse_args(argv)
    if a.count <= 0:
        ap.error("--count must be positive")
    dl = Path(os.path.expanduser(a.downloads))
    if not dl.is_dir():
        ap.error(f"no such folder: {dl}")
    dest_raw = Path(os.path.expanduser(a.dest))
    dest = dest_raw.parent / sanitize_name(dest_raw.name)
    try:
        m = pack(dl, dest, a.stem, a.count, first=a.first, pad=a.pad, source=a.source, title=a.title,
                 level=a.level, min_side=a.min_side, min_long=a.min_long, dry_run=a.dry_run,
                 overwrite=a.overwrite)
    except OSError as e:
        print(f"error: {e.strerror or type(e).__name__}: {e.filename or ''}", file=sys.stderr)
        return 2
    keys = ("declared_files", "received_files", "complete", "missing_indices", "pixel_sizes", "total_bytes",
            "skipped_existing", "unexpected_indices", "duplicates_set_aside", "overwrite_skipped_stale",
            "invalid_set_aside")
    print(json.dumps({k: m[k] for k in keys if k in m}, ensure_ascii=False))
    if m["skipped_existing"]:
        print("note: skipped_existing lists new downloads not used because a valid file is already in the case "
              "folder; they stay in the download folder; after re-downloading files on purpose, pack again with "
              "--overwrite")
    if m["invalid"]:
        print(json.dumps({"invalid": m["invalid"]}, ensure_ascii=False))
    print(f"dest: {dest}")
    return 0 if m["complete"] else 1


if __name__ == "__main__":
    sys.exit(main())
