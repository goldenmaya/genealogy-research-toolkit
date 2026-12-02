#!/usr/bin/env python3
"""Build the owner's review page from reader data (schema toolkit-review/1).

  python3 build_review.py data.json --img-dir <folder with images> --out site/
  python3 build_review.py data.json --img-dir imgs --out site/ --source-md reader-R-001.md

Result: site/index.html (data embedded, works from file://), site/data.json, and copies of every
image the data refers to. Decisions are kept in the browser (localStorage) and exported/imported as JSON.
See references/review-page.md for the schema.

MANDATORY BINDING VALIDATOR. The build FAILS (exit 1, nothing written) unless every field's reading,
status and notes demonstrably come from that field's own source row. Checks per field:
  B1  `source_row` present (the verbatim row or section the values were taken from)
  B2  the row contains the field id (every id of `fids` for a combined line)
  B3  every token of `reading` (alternatives allowed) occurs in the row
  B4  the field name occurs in the row
  B5  `status` agrees with the status word found in the row (a different status word = error)
  B6  tokens of `detail`/`memo` occur in the row (or in an explicit `note_source_row`)
  B7  notes do not mention another field's subject of the same record (list intended cross-references
      in `cross_refs: ["f03"]` to allow them)
  B8  no two fields share the same source row; field ids are unique per record
With --source-md the row is looked up by id in a Markdown table of the reader output, must be unique
and well-formed, and must equal `source_row` if that is also given. There is no flag to skip validation.
"""
import argparse
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import _img  # noqa: E402
STATUSES = ("confident", "single", "disputed", "illegible", "reference")
DEFAULT_STATUS_WORDS = {
    "confident": ["confident"], "single": ["single"], "disputed": ["disputed", "contested"],
    "illegible": ["illegible", "unreadable"], "reference": ["reference"],
}
TOKEN_RE = re.compile(r"[^\W_]+", re.UNICODE)


def norm(s):
    return re.sub(r"\s+", " ", str(s or "")).strip().casefold()


def tokens(s, minlen=1):
    """Word/digit tokens of s without uncertainty markers; alternatives {a|b} all count."""
    s = str(s or "").replace("…", " ")
    return [t.casefold() for t in TOKEN_RE.findall(s) if len(t) >= minlen]


def row_tokens(row):
    return set(tokens(row))


def split_row(line):
    """Split a Markdown table row on '|', but not inside {a|b} alternatives and not on '\\|'."""
    cells, cur, depth, i = [], [], 0, 0
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    while i < len(line):
        ch = line[i]
        if ch == "\\" and i + 1 < len(line) and line[i + 1] == "|":
            cur.append("|")
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}" and depth:
            depth -= 1
        if ch == "|" and depth == 0:
            cells.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
        i += 1
    cells.append("".join(cur).strip())
    return cells


def parse_md_tables(text):
    """Strict parser: {id: (row_text, {column: cell})}. Raises ValueError on malformed or duplicate rows."""
    rows, header, seen = {}, None, {}
    for ln, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if not s.startswith("|"):
            header = None
            continue
        cells = split_row(s)
        if all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
            continue
        if header is None:
            header = [c.casefold() for c in cells]
            continue
        if len(cells) != len(header):
            raise ValueError("line %d: row has %d cells, header has %d (an unescaped '|' in a cell?): %s"
                             % (ln, len(cells), len(header), s[:80]))
        rid = cells[0]
        if rid in rows:
            raise ValueError("line %d: duplicate row id %r (first seen at line %d)" % (ln, rid, seen[rid]))
        rows[rid] = (s, dict(zip(header, cells)))
        seen[rid] = ln
    return rows


def validate(d, source_rows, status_words):
    errors, warnings = [], []
    seen_rows = {}
    for r in d["records"]:
        rid = r["id"]
        ids = [f["id"] for f in r["fields"]]
        for i in set(ids):
            if ids.count(i) > 1:
                errors.append("%s: B8 duplicate field id %s" % (rid, i))
        names = {}
        for f in r["fields"]:
            names[f["id"]] = norm(f["name"])
        for f in r["fields"]:
            w = "%s/%s (%s)" % (rid, f["id"], f["name"])
            row = f.get("source_row")
            fids = f.get("fids") or [f["id"]]
            if source_rows is not None:
                found = [source_rows.get(i) for i in fids]
                if any(x is None for x in found):
                    errors.append("%s: B1 no row with id %s in --source-md" % (w, [i for i, x in zip(fids, found) if x is None]))
                    continue
                md_row = " ".join(x[0] for x in found)
                if row and norm(row) != norm(md_row):
                    errors.append("%s: B1 `source_row` differs from the row in --source-md" % w)
                row = md_row
                f["source_row"] = md_row
            if not row or not str(row).strip():
                errors.append("%s: B1 missing `source_row` (verbatim row or section this field was taken from)" % w)
                continue
            rt = row_tokens(row)
            nrow = norm(row)
            for i in fids:  # B2
                if i.casefold() not in rt:
                    errors.append("%s: B2 source row does not contain the field id %r" % (w, i))
            if norm(row) in seen_rows and seen_rows[norm(row)] != (rid, f["id"]):  # B8
                errors.append("%s: B8 shares its source row with %s/%s" % (w, *seen_rows[norm(row)]))
            seen_rows.setdefault(norm(row), (rid, f["id"]))
            missing = sorted({t for t in tokens(f["reading"]) if t not in rt})  # B3
            if missing:
                errors.append("%s: B3 reading %r has tokens not in its source row: %s" % (w, f["reading"], missing))
            nt = [t for t in tokens(f["name"]) if len(t) >= 2]  # B4
            if nt and norm(f["name"]) not in nrow and not any(t in rt for t in nt):
                errors.append("%s: B4 field name %r not found in its source row" % (w, f["name"]))
            hits = {s for s, ws in status_words.items() if any(re.search(r"(?<!\w)%s(?!\w)" % re.escape(x.casefold()), nrow) for x in ws)}  # B5
            if hits and f["status"] not in hits:
                errors.append("%s: B5 status %r but the source row says %s" % (w, f["status"], sorted(hits)))
            elif not hits:
                warnings.append("%s: B5 no status word found in the source row (cannot confirm status %r)" % (w, f["status"]))
            note_text = " ".join(str(f.get(k) or "") for k in ("detail", "memo"))
            note_pool = rt | row_tokens(f.get("note_source_row") or "")
            nmiss = sorted({t for t in tokens(note_text, 4) if t not in note_pool})  # B6
            if note_text.strip() and len(nmiss) > 0.1 * max(1, len(tokens(note_text, 4))):
                errors.append("%s: B6 notes contain tokens not in this field's own source row (wrong field's notes?): %s" % (w, nmiss[:8]))
            allowed = set(f.get("cross_refs") or [])  # B7
            own = norm(f["name"]) + " " + norm(f.get("group") or "")
            nn = norm(note_text)
            for oid, oname in names.items():
                if oid == f["id"] or oid in allowed or oid in fids or not oname or len(oname) < 3:
                    continue
                if oname == norm(f["name"]) or oname in own:
                    continue
                if re.search(r"(?<!\w)%s(?!\w)" % re.escape(oname), nn):
                    errors.append("%s: B7 notes mention another field's subject %r (%s); fix the binding or list %r in `cross_refs`"
                                  % (w, oname, oid, oid))
    return errors, warnings


def check_schema(d, img_dir, errors):
    def need(o, ks, where):
        for k in ks:
            if k not in o or o[k] in (None, ""):
                errors.append("%s: missing %s" % (where, k))
    need(d, ["schema", "pageTitle", "records"], "root")
    if d.get("schema") != 1:
        errors.append("root: schema must be 1 (toolkit-review/1)")
    imgs, rids = set(), set()

    def add_img(v, where):
        if isinstance(v, str) and v:
            imgs.add(v)
        else:
            errors.append("%s: image path must be a non-empty string, got %r" % (where, v))
    for r in d.get("records", []):
        w = r.get("id", "?")
        need(r, ["id", "tab", "title", "fields"], w)
        if r.get("id") in rids:
            errors.append("duplicate record id " + w)
        rids.add(r.get("id"))
        try:
            _img.check_id(r.get("id"), "record id")
        except _img.ToolError as e:
            errors.append(str(e))
        if r.get("overview"):
            add_img(r["overview"].get("img"), w + "/overview")
        for c in r.get("crops", []):
            add_img(c.get("img"), w + "/crops")
        for f in r.get("fields", []):
            ww = "%s/%s" % (w, f.get("id"))
            need(f, ["id", "name", "reading", "status"], ww)
            for i in (f.get("fids") or [f.get("id")]):
                try:
                    _img.check_id(i, "field id")
                except _img.ToolError as e:
                    errors.append("%s: %s" % (ww, e))
            if f.get("status") not in STATUSES:
                errors.append("%s: status %r not in %s" % (ww, f.get("status"), list(STATUSES)))
            if f.get("img"):
                add_img(f["img"], ww)
            else:
                errors.append(ww + ": missing field crop `img`")
    for i in sorted(x for x in imgs if x):
        try:
            p = _img.safe_join(img_dir, i, "image path")
        except _img.ToolError as e:
            errors.append(str(e))
            continue
        if not os.path.isfile(p):
            errors.append("image file not found: " + i)
    return imgs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("data", help="review data JSON (schema toolkit-review/1)")
    ap.add_argument("--img-dir", default=".", help="folder with the images the data refers to (default: current dir)")
    ap.add_argument("--out", default="site", help="output folder (default %(default)s)")
    ap.add_argument("--template", default=os.path.join(HERE, "templates", "review", "index.html"))
    ap.add_argument("--source-md", help="reader output Markdown; rows are looked up by id and bound strictly")
    ap.add_argument("--status-words", help="JSON file {status: [words]} extending the status words recognised in source rows (e.g. other languages)")
    ap.add_argument("--validate-only", action="store_true", help="run the validators and write nothing")
    a = ap.parse_args()
    try:
        with open(a.data, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError) as e:
        sys.exit("error: cannot read %s: %s" % (a.data, e))
    errors, warnings = [], []
    imgs = check_schema(d, a.img_dir, errors)
    if errors:
        print("\n".join("ERROR " + e for e in errors))
        sys.exit(1)
    words = {k: list(v) for k, v in DEFAULT_STATUS_WORDS.items()}
    for k, v in (d.get("statusWords") or {}).items():
        words.setdefault(k, []).extend(v)
    if a.status_words:
        with open(a.status_words, encoding="utf-8") as f:
            for k, v in json.load(f).items():
                words.setdefault(k, []).extend(v)
    src = None
    if a.source_md:
        try:
            with open(a.source_md, encoding="utf-8") as f:
                src = parse_md_tables(f.read())
        except (OSError, ValueError) as e:
            sys.exit("error: --source-md: %s" % e)
    errors, warnings = validate(d, src, words)
    for w in warnings:
        print("WARN  " + w)
    if errors:
        print("\n".join("ERROR " + e for e in errors))
        print("\nbuild FAILED: %d binding error(s). Fix the data; there is no override." % len(errors))
        sys.exit(1)
    if a.validate_only:
        print("binding validation OK (%d warning(s))" % len(warnings))
        return
    os.makedirs(a.out, exist_ok=True)
    if os.path.abspath(a.img_dir) != os.path.abspath(a.out):
        for i in imgs:
            if not i:
                continue
            try:
                src_p = _img.safe_join(a.img_dir, i, "image path")
                dst = _img.safe_join(a.out, i, "image path")
            except _img.ToolError as e:
                sys.exit("error: " + str(e))
            os.makedirs(os.path.dirname(dst) or a.out, exist_ok=True)
            shutil.copy2(src_p, dst)
    with open(a.template, encoding="utf-8") as f:
        html = f.read()
    blob = json.dumps(d, ensure_ascii=False).replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    html = html.replace("__PAGE_TITLE__", re.sub(r"[<>&]", "", d["pageTitle"])).replace("__DATA_JSON__", blob)
    with open(os.path.join(a.out, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)
    with open(os.path.join(a.out, "data.json"), "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    nf = sum(len(r["fields"]) for r in d["records"])
    print("built %s/index.html: %d record(s), %d field card(s), %d image(s); binding validation OK, %d warning(s)"
          % (a.out, len(d["records"]), nf, len([i for i in imgs if i]), len(warnings)))


if __name__ == "__main__":
    main()
