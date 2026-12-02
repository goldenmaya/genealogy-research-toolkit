#!/usr/bin/env python3
"""Sum token usage and price per subagent (and per model) from Claude Code transcript JSONL files.

Transcripts live in  ~/.claude/projects/<project-dir>/<session-id>/subagents/agent-*.jsonl  (the main
session is ~/.claude/projects/<project-dir>/<session-id>.jsonl). Usage is deduplicated by message.id
(the same message is written several times, once per content block; the largest value of each counter
is kept). Prices come from prices.json (dated) and are looked up per ACTUAL model of each message;
a model without a price is reported with tokens only and a warning, never priced with a default.
Cost is the API list price, not a share of a subscription limit.

Examples:
  python3 cost_from_transcripts.py ~/.claude/projects/<project-dir>/<session-id>/subagents
  python3 cost_from_transcripts.py agent-abc.jsonl agent-def.jsonl --json > cost.json
  python3 cost_from_transcripts.py <dir> --label-from-meta --csv
  python3 cost_from_transcripts.py <dir> --price claude-fable-5-2=8,10,16,0.8,40
"""
import argparse
import csv
import glob
import io
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FIELDS = ("input", "cache_write_5m", "cache_write_1h", "cache_read", "output")


def load_prices(path, overrides):
    with open(path, encoding="utf-8") as f:
        t = json.load(f)
    models = list(t["models"])
    for ov in overrides:
        try:
            name, vals = ov.split("=", 1)
            v = [float(x) for x in vals.split(",")]
            if len(v) != 5:
                raise ValueError
        except ValueError:
            sys.exit("error: --price expects model=input,cache_write_5m,cache_write_1h,cache_read,output  (got %r)" % ov)
        models.insert(0, dict(zip(("match",) + FIELDS, (name,) + tuple(v)), note="command-line override"))
    return t.get("date", "?"), models


def price_for(model, models):
    """Longest matching prefix wins; date suffixes such as -20261001 are ignored by prefix matching."""
    best = None
    for m in models:
        if model.startswith(m["match"]) and (best is None or len(m["match"]) > len(best["match"])):
            best = m
    return best


def collect(files):
    msgs = {}  # id -> dict(model, counters, file)
    for fp in files:
        try:
            fh = open(fp, encoding="utf-8")
        except OSError as e:
            sys.stderr.write("warning: cannot read %s: %s\n" % (fp, e))
            continue
        with fh:
            for line in fh:
                if '"usage"' not in line:
                    continue
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                m = o.get("message")
                if not isinstance(m, dict) or not isinstance(m.get("usage"), dict) or not m.get("id"):
                    continue
                if m.get("model") in (None, "<synthetic>"):
                    continue
                u = m["usage"]
                cc = u.get("cache_creation") or {}
                w5 = cc.get("ephemeral_5m_input_tokens")
                w1 = cc.get("ephemeral_1h_input_tokens")
                total_w = u.get("cache_creation_input_tokens") or 0
                if w5 is None and w1 is None:
                    w5, w1 = total_w, 0
                c = {"input": u.get("input_tokens") or 0, "cache_write_5m": w5 or 0, "cache_write_1h": w1 or 0,
                     "cache_read": u.get("cache_read_input_tokens") or 0, "output": u.get("output_tokens") or 0}
                cur = msgs.setdefault(m["id"], {"model": m["model"], "file": fp, "c": {k: 0 for k in FIELDS}})
                for k in FIELDS:
                    cur["c"][k] = max(cur["c"][k], c[k])
    return msgs


def expand(paths):
    files = []
    for p in paths:
        p = os.path.expanduser(p)
        if os.path.isdir(p):
            files += sorted(glob.glob(os.path.join(p, "**", "*.jsonl"), recursive=True))
        elif os.path.isfile(p):
            files.append(p)
        else:
            sys.exit("error: not found: %s" % p)
    if not files:
        sys.exit("error: no .jsonl transcripts found")
    return files


def label_of(fp, use_meta):
    base = os.path.basename(fp)[:-6]
    meta = fp[:-6] + ".meta.json"
    if use_meta and os.path.exists(meta):
        try:
            with open(meta, encoding="utf-8") as f:
                m = json.load(f)
            return "%s | %s" % (base, m.get("description") or m.get("agentType") or "")
        except ValueError:
            pass
    return base


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+", help="transcript .jsonl files or directories (searched recursively)")
    ap.add_argument("--prices", default=os.path.join(HERE, "prices.json"), help="price table JSON (default: prices.json next to this script)")
    ap.add_argument("--price", action="append", default=[], metavar="MODEL=in,cw5m,cw1h,cr,out", help="override or add a price (USD per 1M tokens)")
    ap.add_argument("--label-from-meta", action="store_true", help="append the description from agent-*.meta.json to each label")
    ap.add_argument("--json", action="store_true", help="print JSON")
    ap.add_argument("--csv", action="store_true", help="print CSV")
    a = ap.parse_args()
    date, models = load_prices(a.prices, a.price)
    files = expand(a.paths)
    msgs = collect(files)
    if not msgs:
        sys.exit("error: no usage records found in %d file(s)" % len(files))
    rows, warn = {}, {}
    for mid, v in msgs.items():
        key = (v["file"], v["model"])
        r = rows.setdefault(key, {"label": label_of(v["file"], a.label_from_meta), "model": v["model"], "messages": 0,
                                  **{k: 0 for k in FIELDS}, "cost_usd": 0.0, "priced": True})
        r["messages"] += 1
        for k in FIELDS:
            r[k] += v["c"][k]
    for r in rows.values():
        p = price_for(r["model"], models)
        if p is None or any(p.get(k) is None for k in FIELDS):
            r["priced"], r["cost_usd"] = False, None
            warn[r["model"]] = "no price for model %r in %s (date %s): tokens only. Use --price or edit the table." % (r["model"], os.path.basename(a.prices), date)
        else:
            r["cost_usd"] = round(sum(r[k] * p[k] for k in FIELDS) / 1e6, 4)
            if "assumed" in (p.get("note") or ""):
                warn.setdefault("~" + p["match"], "note for %s: %s" % (p["match"], p["note"]))
    out = sorted(rows.values(), key=lambda r: (r["label"], r["model"]))
    priced = [r["cost_usd"] for r in out if r["priced"]]
    summary = {"price_table_date": date, "files": len(files), "unique_messages": len(msgs), "rows": out,
               "total_usd_priced_rows": round(sum(priced), 4), "unpriced_rows": sum(1 for r in out if not r["priced"]),
               "warnings": sorted(warn.values())}
    if a.json:
        print(json.dumps(summary, indent=1))
    elif a.csv:
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["label", "model", "messages", *FIELDS, "cost_usd"])
        for r in out:
            w.writerow([r["label"], r["model"], r["messages"], *[r[k] for k in FIELDS], "" if r["cost_usd"] is None else r["cost_usd"]])
        print(buf.getvalue(), end="")
    else:
        print("%-44s %-20s %5s %9s %10s %9s %11s %9s %9s" % ("label", "model", "msgs", "input", "cw 5m", "cw 1h", "cache read", "output", "USD"))
        for r in out:
            print("%-44s %-20s %5d %9d %10d %9d %11d %9d %9s" % (
                r["label"][:44], r["model"][:20], r["messages"], r["input"], r["cache_write_5m"], r["cache_write_1h"],
                r["cache_read"], r["output"], "n/a" if r["cost_usd"] is None else "%.2f" % r["cost_usd"]))
        print("total (priced rows): %.2f USD; unique messages: %d; price table date %s" % (summary["total_usd_priced_rows"], len(msgs), date))
    for w in summary["warnings"]:
        sys.stderr.write("WARNING: %s\n" % w)
    if summary["unpriced_rows"]:
        sys.stderr.write("WARNING: %d row(s) have no price; the total excludes them.\n" % summary["unpriced_rows"])


if __name__ == "__main__":
    main()
